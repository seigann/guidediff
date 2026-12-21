import { promises as fs } from 'node:fs';
import {
  literalMatcher,
  type SearchGroup,
  type SearchMatch,
  type SearchMode,
  type SearchResponse,
} from '../shared/codeSearch.js';
import type { DiffScope, WorkspaceTopology } from '../shared/types.js';
import { diffConcurrency } from './diffConcurrency.js';
import {
  assertSafeRepoPath,
  diffArgs,
  isWithinRealRoot,
  MAX_FILE_CONTENT_BYTES,
  MAX_FILE_CONTENT_LINES,
  openRepoFile,
  withGitOutput,
} from './gitDiff.js';
import { HttpError } from './http/security.js';
import { getSearchIndex, type SearchFile } from './searchIndex.js';

const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_LINE_BYTES = 16 * 1024;
const MAX_FILE_MATCHES = 50;

interface ByteBudget {
  remaining: number;
  exhausted: boolean;
}
interface Coordinates {
  oldLine: number | null;
  newLine: number | null;
}

async function* boundedLines(chunks: AsyncIterable<Buffer>, budget?: ByteBudget) {
  let parts: Buffer[] = [];
  let length = 0;
  let prefix: number | undefined;
  const append = (piece: Buffer) => {
    if (length === 0) prefix = piece[0];
    length += piece.length;
    if (length <= MAX_LINE_BYTES) parts.push(piece);
    else parts = [];
  };
  const line = () => {
    const first = prefix;
    const text =
      length > MAX_LINE_BYTES
        ? undefined
        : Buffer.concat(parts, length).toString('utf8').replace(/\r$/, '');
    parts = [];
    length = 0;
    prefix = undefined;
    return { prefix: first, text };
  };

  for await (const chunk of chunks) {
    const end = Math.min(chunk.length, budget?.remaining ?? chunk.length);
    if (budget) {
      budget.remaining -= end;
      if (end < chunk.length) budget.exhausted = true;
    }
    let offset = 0;
    while (offset < end) {
      const lf = chunk.indexOf(10, offset);
      if (lf < 0 || lf >= end) {
        append(chunk.subarray(offset, end));
        break;
      }
      append(chunk.subarray(offset, lf));
      yield line();
      offset = lf + 1;
    }
    if (budget?.exhausted) return;
  }
  if (length) yield line();
}

export async function scanDiffLines(
  chunks: AsyncIterable<Buffer>,
  visit: (text: string, coordinates: Coordinates) => boolean | void,
  budget?: ByteBudget,
) {
  let oldRemaining = 0;
  let newRemaining = 0;
  let oldLine = 0;
  let newLine = 0;
  let skipped = false;
  let binary = false;
  for await (const { text, prefix } of boundedLines(chunks, budget)) {
    if (oldRemaining === 0 && newRemaining === 0) {
      if (text === undefined) skipped = true;
      if (text?.startsWith('Binary files ') || text === 'GIT binary patch') {
        binary = true;
        break;
      }
      const hunk = text?.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[3]);
        oldRemaining = Number(hunk[2] ?? 1);
        newRemaining = Number(hunk[4] ?? 1);
      }
      continue;
    }
    const marker = text?.charCodeAt(0) ?? prefix;
    if (marker === 92) continue;
    const old = marker === 45 || marker === 32;
    const next = marker === 43 || marker === 32;
    if ((!old && !next) || (old && oldRemaining === 0) || (next && newRemaining === 0)) {
      skipped = true;
      break;
    }
    const coordinates = { oldLine: old ? oldLine++ : null, newLine: next ? newLine++ : null };
    if (old) oldRemaining -= 1;
    if (next) newRemaining -= 1;
    if (text === undefined) skipped = true;
    else if (text.includes('\0')) {
      binary = true;
      break;
    } else if (visit(text.slice(1), coordinates) === false) break;
  }
  return { skipped, binary };
}

function charge(budget: ByteBudget, size: number) {
  if (size > budget.remaining) {
    budget.exhausted = true;
    return false;
  }
  budget.remaining -= size;
  return true;
}

async function readSafeSearchFile(file: SearchFile, budget: ByteBudget, signal: AbortSignal) {
  return diffConcurrency.run(async () => {
    const root = await fs.realpath(file.member.checkoutPath);
    const candidate = assertSafeRepoPath(root, file.path);
    const stat = await fs.lstat(candidate);
    if (!stat.isFile() || stat.size > MAX_FILE_CONTENT_BYTES || !charge(budget, stat.size)) return;
    const real = await fs.realpath(candidate);
    if (!isWithinRealRoot(root, real)) return;
    signal.throwIfAborted();
    // Use the original path with O_NOFOLLOW, keeping the leaf type check
    // effective even if the file is replaced between lstat and open.
    const fd = await openRepoFile(candidate);
    try {
      const opened = await fd.stat();
      if (
        !opened.isFile() ||
        opened.dev !== stat.dev ||
        opened.ino !== stat.ino ||
        opened.size !== stat.size
      )
        return;
      const parts: Buffer[] = [];
      let read = 0;
      for await (const chunk of fd.createReadStream({ autoClose: false, signal, end: stat.size })) {
        read += chunk.length;
        if (read > stat.size) return;
        parts.push(chunk);
      }
      if (read !== stat.size) return;
      const buffer = Buffer.concat(parts, read);
      return buffer.includes(0) ? undefined : buffer;
    } finally {
      await fd.close();
    }
  }, signal);
}

async function readOriginal(file: SearchFile, budget: ByteBudget, signal: AbortSignal) {
  if (!/^100[0-7]{3}$/.test(file.previousMode ?? '')) return;
  const ref = file.target + ':' + (file.oldPath ?? file.path);
  return withGitOutput(
    file.member.checkoutPath,
    ['cat-file', 'blob', ref, '--'],
    async (stdout) => {
      const parts: Buffer[] = [];
      let read = 0;
      for await (const chunk of stdout) {
        read += chunk.length;
        if (!charge(budget, chunk.length) || read > MAX_FILE_CONTENT_BYTES || chunk.includes(0))
          return;
        parts.push(chunk);
      }
      return Buffer.concat(parts, read);
    },
    signal,
  );
}

async function* bufferChunks(buffer: Buffer) {
  yield buffer;
}

function excerpt(text: string, start: number, end: number) {
  const offset = Math.max(0, Math.min(start - 20, text.length - 240));
  return {
    lineText: text.slice(offset, offset + 240),
    lineOffset: offset,
    matchStart: start - offset,
    matchEnd: Math.min(end - offset, 240),
  };
}

export interface SearchQuery {
  scope: DiffScope;
  q: string;
  mode: SearchMode;
  caseSensitive: boolean;
  fileId?: string;
  limit: number;
  snapshotDigest?: string;
}

export async function searchWorkspace(
  topology: WorkspaceTopology,
  query: SearchQuery,
  signal: AbortSignal,
): Promise<SearchResponse> {
  const index = await getSearchIndex(topology, query.scope, signal);
  const { snapshotDigest } = index;
  const match = query.fileId === undefined ? undefined : index.files.get(query.fileId);
  if (query.fileId !== undefined && !match)
    throw new HttpError(404, 'File is outside the current change list');
  if (query.snapshotDigest && query.snapshotDigest !== snapshotDigest) {
    throw new HttpError(409, 'The review snapshot changed. Refresh and search again.');
  }

  const budget = { remaining: MAX_TOTAL_BYTES, exhausted: false };
  const groups: SearchGroup[] = [];
  const find = literalMatcher(query.q, query.caseSensitive);
  let totalMatches = 0;
  let searchedFileCount = 0;
  let skippedFileCount = 0;
  let truncated = false;

  for (const file of match ? [match] : index.files.values()) {
    signal.throwIfAborted();
    if (budget.exhausted || totalMatches >= query.limit) {
      truncated = true;
      break;
    }
    const hits: SearchMatch[] = [];
    const limit = Math.min(MAX_FILE_MATCHES, query.limit - totalMatches);
    const visit = (text: string, coordinates: Coordinates) => {
      for (const { start, end } of find(text)) {
        if (hits.length >= limit) {
          truncated = true;
          return false;
        }
        hits.push({
          fileId: file.id,
          ...coordinates,
          matchSide:
            coordinates.oldLine === null ? 'new' : coordinates.newLine === null ? 'old' : 'context',
          ...excerpt(text, start, end),
        });
      }
    };
    let skipped = false;
    let searched = false;
    let fullFileTooLarge = false;

    try {
      if (query.mode === 'diff' && file.tracked) {
        if (file.previousMode && !['000000', '100644', '100755'].includes(file.previousMode)) {
          skipped = true;
        } else {
          if (file.status !== 'deleted' && !file.untracked) {
            await diffConcurrency.run(async () => {
              const root = await fs.realpath(file.member.checkoutPath);
              const candidate = assertSafeRepoPath(root, file.path);
              const stat = await fs.lstat(candidate);
              if (!stat.isFile() || !isWithinRealRoot(root, await fs.realpath(candidate))) {
                throw new Error('Diff target is not a regular file inside the repository');
              }
            }, signal);
          }
          const paths = file.oldPath ? [file.oldPath, file.path] : [file.path];
          const result = await withGitOutput(
            file.member.checkoutPath,
            [...diffArgs(file.target, '--patch'), '--', ...paths],
            (stdout) => scanDiffLines(stdout, visit, budget),
            signal,
          );
          searched = !result.binary;
          skipped = result.binary || result.skipped;
          if (result.binary) hits.length = 0;
        }
      }
      if (query.mode === 'files' || file.untracked) {
        const old = query.mode === 'files' && file.status === 'deleted';
        const buffer = old
          ? await readOriginal(file, budget, signal)
          : await readSafeSearchFile(file, budget, signal);
        if (!buffer) {
          skipped = true;
        } else {
          searched = true;
          let number = 0;
          let capped = false;
          for await (const { text } of boundedLines(bufferChunks(buffer))) {
            number += 1;
            if (text === undefined) {
              skipped = true;
              continue;
            }
            if (
              !capped &&
              visit(text, {
                oldLine: old ? number : null,
                newLine: old ? null : number,
              }) === false
            )
              capped = true;
          }
          fullFileTooLarge = number > MAX_FILE_CONTENT_LINES;
        }
      }
    } catch {
      signal.throwIfAborted();
      skipped = true;
    }
    if (searched) searchedFileCount += 1;
    if (skipped) {
      skippedFileCount += 1;
      truncated = true;
    }
    if (hits.length) {
      totalMatches += hits.length;
      groups.push({
        fileId: file.id,
        path:
          topology.mode === 'multi-repo' ? file.member.displayName + '/' + file.path : file.path,
        fullFileTooLarge,
        matches: hits,
      });
    }
  }

  if ((await getSearchIndex(topology, query.scope, signal)).snapshotDigest !== snapshotDigest) {
    throw new HttpError(409, 'The review snapshot changed. Refresh and search again.');
  }
  return {
    snapshotDigest,
    truncated: truncated || budget.exhausted,
    totalMatches,
    searchedFileCount,
    skippedFileCount,
    groups,
  };
}
