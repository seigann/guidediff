import { parsePatchFiles } from '@pierre/diffs';
import { createContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  type CommentAnchor,
  type CommentLifecycle,
  deriveCommentLifecycle,
} from '../../shared/commentLifecycle.js';
import type {
  CommentSide,
  DiffFileSummary,
  DiffScope,
  ReviewComment,
  WorkspaceReviewResponse,
} from '../../shared/types.js';
import { fetchFileContent } from '../api.js';
import { patchLines } from '../components/diff/annotationMapper.js';
import { createDiffLoadQueue } from '../store/diffLoadQueue.js';

export const CommentLifecycleContext = createContext<ReadonlyMap<string, CommentLifecycle>>(
  new Map(),
);

function readPatch(file: DiffFileSummary) {
  if (!file.rawPatch) return;
  try {
    const patch = parsePatchFiles(file.rawPatch)[0]?.files[0];
    if (!patch) return;
    return {
      patch,
      old: new Map(Array.from(patchLines(patch, 'old'), ({ number, text }) => [number, text])),
      new: new Map(Array.from(patchLines(patch, 'new'), ({ number, text }) => [number, text])),
    };
  } catch {
    return;
  }
}

const patches = new WeakMap<DiffFileSummary, ReturnType<typeof readPatch>>();

function getPatch(file: DiffFileSummary) {
  if (!patches.has(file)) patches.set(file, readPatch(file));
  return patches.get(file);
}

type LineEvidence = Map<number, string | null>;
interface AnchorRead {
  file: DiffFileSummary;
  side: CommentSide;
  lines: Set<number>;
}

function getAnchor(
  file: DiffFileSummary,
  side: CommentSide,
  start: number,
  end: number,
  full?: LineEvidence,
): CommentAnchor {
  const data = getPatch(file);
  const sideIsAbsent =
    side === 'new'
      ? file.status === 'deleted'
      : file.status === 'added' || file.status === 'untracked';
  const inPatch = data?.patch.hunks.some((hunk) => {
    const first = side === 'old' ? hunk.deletionStart : hunk.additionStart;
    const count = side === 'old' ? hunk.deletionCount : hunk.additionCount;
    return start >= first && end < first + count;
  });
  return {
    inPatch: sideIsAbsent ? false : inPatch,
    line: (number) => {
      const text = data?.[side].get(number);
      if (text !== undefined) return text;
      if (sideIsAbsent) return null;
      return full?.get(number);
    },
  };
}

export function useCommentLifecycle(review: WorkspaceReviewResponse | null, scope: DiffScope) {
  const [fullContent, setFullContent] = useState<{
    version: string;
    files: Map<string, LineEvidence>;
  }>();
  const version = JSON.stringify([review?.workspaceRoot, review?.generatedAt, scope]);
  const readerRef = useRef<{
    version: string;
    requested: Map<string, Set<number>>;
    load: ReturnType<typeof createDiffLoadQueue>;
    controller: AbortController;
  }>(null);
  useEffect(() => {
    const controller = new AbortController();
    readerRef.current = { version, requested: new Map(), load: createDiffLoadQueue(), controller };
    return () => controller.abort();
  }, [version]);

  const derived = useMemo(() => {
    const byId = new Map<string, CommentLifecycle>();
    const active: ReviewComment[] = [];
    const scoped: ReviewComment[] = [];
    const toRead = new Map<string, AnchorRead>();
    if (!review || review.scope !== scope) return { active, scoped, byId, toRead };
    const repos = new Map(
      review.repos.map((repo) => [
        repo.id,
        { repo, files: new Map(repo.files.map((file) => [file.path, file])) },
      ]),
    );
    for (const comment of review.comments) {
      const record = repos.get(comment.repoId);
      const repoScanned = Boolean(record && !record.repo.error && !record.repo.scanErrors?.length);
      const file = record?.files.get(comment.filePath);
      const key = JSON.stringify([file?.id, file?.fingerprint, comment.side]);
      const full = fullContent?.version === version ? fullContent.files.get(key) : undefined;
      const anchor =
        file?.patchLoaded && repoScanned && comment.startLine > 0
          ? getAnchor(file, comment.side, comment.startLine, comment.endLine, full)
          : undefined;
      const state = deriveCommentLifecycle({ comment, scope, repoScanned, file, anchor });
      if (!state) continue;
      byId.set(comment.id, state);
      scoped.push(comment);
      if (state.phase !== 'history') active.push(comment);
      if (state.unknown && file && anchor && comment.codeSnippet) {
        for (const [offset, text] of comment.codeSnippet.split('\n').entries()) {
          const line = comment.startLine + offset;
          if (line > comment.endLine || !text.startsWith(String(line) + ': ')) break;
          if (anchor.line(line) !== undefined) continue;
          let request = toRead.get(key);
          if (!request) {
            request = { file, side: comment.side, lines: new Set() };
            toRead.set(key, request);
          }
          request.lines.add(line);
        }
      }
    }
    return { active, scoped, byId, toRead };
  }, [review, scope, fullContent, version]);

  const workspace = review?.workspaceRoot;
  useEffect(() => {
    const reader = readerRef.current;
    if (!workspace || !reader || reader.version !== version) return;
    for (const [key, { file, side, lines }] of derived.toRead) {
      const requested = reader.requested.get(key) ?? new Set<number>();
      const needed = [...lines].filter((line) => !requested.has(line));
      if (!needed.length) continue;
      for (const line of needed) requested.add(line);
      reader.requested.set(key, requested);
      const signal = reader.controller.signal;
      void reader.load(async () => {
        try {
          const content = await fetchFileContent(
            workspace,
            file.repoId,
            file.path,
            scope,
            side,
            file.oldPath,
            {
              fingerprint: file.fingerprint,
              signal,
            },
          );
          if (signal.aborted || content.available === false || content.truncated) return;
          // Retain only the commented lines, and omit the extra element from the terminal LF.
          const count = content.lines.length - (content.lines.at(-1) === '' ? 1 : 0);
          setFullContent((prev) => {
            const files = new Map(prev?.version === reader.version ? prev.files : undefined);
            const evidence = new Map(files.get(key));
            for (const line of needed)
              evidence.set(line, line <= count ? (content.lines[line - 1] ?? null) : null);
            files.set(key, evidence);
            return { version: reader.version, files };
          });
        } catch {
          // A failed or stale read leaves the comment in place until a successful refresh.
        }
      }, signal);
    }
  }, [derived.toRead, version, scope, workspace]);

  return derived;
}
