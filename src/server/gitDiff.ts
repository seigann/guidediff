import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { promises as fs, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildUntrackedFilePatch,
  categorizeFilePath,
  parseUnifiedDiff,
} from '../shared/diffParser.js';
import type {
  CommentSide,
  DiffFileSummary,
  DiffScope,
  FileCategory,
  FileChangeStatus,
  FileContentResponse,
  FileDiffResponse,
  RepoDiffSummary,
  RepoMember,
  ViewedRecord,
  ViewedStatus,
} from '../shared/types.js';
import { makeViewedKey } from './stateStore.js';

const execFileAsync = promisify(execFile);

const BASE_REF_CANDIDATES = [
  'origin/release',
  'release',
  'origin/main',
  'main',
  'origin/master',
  'master',
];

const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const LARGE_DIFF_LINE_THRESHOLD = 1000;
const MAX_UNTRACKED_EAGER_BYTES = 256 * 1024;
const MAX_FILE_CONTENT_BYTES = 2 * 1024 * 1024;
const MAX_FILE_CONTENT_LINES = 20000;

async function runGit(repoPath: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['--no-optional-locks', '-C', repoPath, ...args], {
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  return stdout;
}

async function tryRunGit(repoPath: string, args: string[]): Promise<string | null> {
  try {
    return await runGit(repoPath, args);
  } catch {
    return null;
  }
}

function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function hashGitCommandStdout(repoPath: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['--no-optional-locks', '-C', repoPath, ...args], {
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const hash = crypto.createHash('sha256');
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      hash.update(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(hash.digest('hex'));
      } else {
        reject(new Error(stderr || `git exited with code ${code}`));
      }
    });
  });
}

export interface ResolvedBaseRef {
  baseRef: string | null;
  mergeBase: string | null;
  headSha: string | null;
  mergedIntoBase: boolean;
}

export async function resolveBaseRef(
  repoPath: string,
  currentBranch: string,
): Promise<ResolvedBaseRef> {
  const headOut = await tryRunGit(repoPath, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const headSha = headOut?.trim() || null;
  if (!headSha) {
    return { baseRef: null, mergeBase: null, headSha: null, mergedIntoBase: false };
  }

  for (const ref of BASE_REF_CANDIDATES) {
    // If we are literally on local `release`/`main`/`master`, prefer `origin/<branch>` first
    // (which comes earlier in BASE_REF_CANDIDATES anyway).
    const refShaOut = await tryRunGit(repoPath, ['rev-parse', '--verify', '--quiet', ref]);
    if (!refShaOut) continue;

    const mbOut = await tryRunGit(repoPath, ['merge-base', 'HEAD', ref]);
    const mb = mbOut?.trim();
    if (!mb) continue;

    if (mb !== headSha) {
      return { baseRef: ref, mergeBase: mb, headSha, mergedIntoBase: false };
    }

    // mb === headSha means HEAD is an ancestor of `ref`.
    // Check whether HEAD lies on `ref`'s first-parent mainline (truly 0 commits on branch)
    // OR whether the feature branch was already merged into `ref` via a merge commit!
    if (ref !== currentBranch) {
      const firstParentsOut = await tryRunGit(repoPath, [
        'rev-list',
        '--first-parent',
        '-n',
        '300',
        ref,
      ]);
      const firstParents = new Set(
        (firstParentsOut || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      );

      if (!firstParents.has(headSha)) {
        // Branch was already merged into remote base `ref`!
        // 1. Check local counterpart (e.g. `release` when `ref` is `origin/release`)
        if (ref.startsWith('origin/')) {
          const localCounterpart = ref.slice('origin/'.length);
          const localExists = await tryRunGit(repoPath, [
            'rev-parse',
            '--verify',
            '--quiet',
            localCounterpart,
          ]);
          if (localExists) {
            const localMb = (
              await tryRunGit(repoPath, ['merge-base', 'HEAD', localCounterpart])
            )?.trim();
            if (localMb && localMb !== headSha) {
              return {
                baseRef: localCounterpart,
                mergeBase: localMb,
                headSha,
                mergedIntoBase: true,
              };
            }
          }
        }

        // 2. Fallback: find the first-parent merge commit on `ref` that merged HEAD
        const mergeChainOut = await tryRunGit(repoPath, [
          'rev-list',
          '--ancestry-path',
          '--merges',
          '--first-parent',
          `HEAD..${ref}`,
        ]);
        const mergeCommits = (mergeChainOut || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        const earliestMerge = mergeCommits[mergeCommits.length - 1];
        if (earliestMerge) {
          const forkMb = (
            await tryRunGit(repoPath, ['merge-base', 'HEAD', `${earliestMerge}^1`])
          )?.trim();
          if (forkMb && forkMb !== headSha) {
            return {
              baseRef: ref,
              mergeBase: forkMb,
              headSha,
              mergedIntoBase: true,
            };
          }
        }
      }
    }

    return { baseRef: ref, mergeBase: mb, headSha, mergedIntoBase: false };
  }

  return { baseRef: null, mergeBase: headSha, headSha, mergedIntoBase: false };
}

interface GitFileStat {
  path: string;
  oldPath?: string;
  status: FileChangeStatus;
  additions: number;
  deletions: number;
  isBinary: boolean;
}

function mapGitStatusCode(code: string): FileChangeStatus {
  const ch = code.charAt(0).toUpperCase();
  switch (ch) {
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    default:
      return 'modified';
  }
}

function parseNameStatusZ(
  raw: string,
): Map<string, { status: FileChangeStatus; oldPath?: string }> {
  const map = new Map<string, { status: FileChangeStatus; oldPath?: string }>();
  if (!raw) return map;
  const tokens = raw.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const statusToken = tokens[i];
    if (!statusToken) {
      i += 1;
      continue;
    }
    const status = mapGitStatusCode(statusToken);
    if (status === 'renamed' || status === 'copied') {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      if (newPath) {
        map.set(newPath, { status, oldPath });
      }
      i += 3;
    } else {
      const filePath = tokens[i + 1];
      if (filePath) {
        map.set(filePath, { status });
      }
      i += 2;
    }
  }
  return map;
}

function parseNumstatZ(
  raw: string,
  statusMap: Map<string, { status: FileChangeStatus; oldPath?: string }>,
): GitFileStat[] {
  const stats: GitFileStat[] = [];
  if (!raw) return stats;
  const tokens = raw.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (!token) {
      i += 1;
      continue;
    }
    const parts = token.split('\t');
    if (parts.length < 3) {
      i += 1;
      continue;
    }
    const addRaw = parts[0];
    const delRaw = parts[1];
    const pathPart = parts.slice(2).join('\t');
    const isBinary = addRaw === '-' || delRaw === '-';
    const additions = isBinary ? 0 : Number.parseInt(addRaw, 10) || 0;
    const deletions = isBinary ? 0 : Number.parseInt(delRaw, 10) || 0;

    let filePath = pathPart;
    let oldPath: string | undefined;

    // With -z, renames emit: "<add>\t<del>\t\0<oldPath>\0<newPath>\0"
    if (pathPart === '') {
      oldPath = tokens[i + 1];
      filePath = tokens[i + 2] || '';
      i += 3;
    } else {
      i += 1;
    }

    if (!filePath) continue;
    const st = statusMap.get(filePath);
    stats.push({
      path: filePath,
      oldPath: oldPath ?? st?.oldPath,
      status: st?.status ?? 'modified',
      additions,
      deletions,
      isBinary,
    });
  }
  return stats;
}

function computeViewedStatus(
  record: ViewedRecord | undefined,
  fingerprint: string,
): { viewedStatus: ViewedStatus; viewedAt?: string } {
  if (!record) return { viewedStatus: 'unviewed' };
  if (record.fingerprint === fingerprint) {
    return { viewedStatus: 'viewed', viewedAt: record.viewedAt };
  }
  return { viewedStatus: 'changed-since-viewed', viewedAt: record.viewedAt };
}

function categorySortOrder(cat: FileCategory): number {
  if (cat === 'code') return 0;
  if (cat === 'test') return 1;
  return 2;
}

function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function assertSafeRepoPath(repoPath: string, relPath: string): string {
  const resolvedRepo = path.resolve(repoPath);
  const resolvedTarget = path.resolve(resolvedRepo, relPath);
  if (resolvedTarget !== resolvedRepo && !resolvedTarget.startsWith(resolvedRepo + path.sep)) {
    throw new Error(`Invalid path outside repository: ${relPath}`);
  }
  return resolvedTarget;
}

type SafeDiskEntry =
  | { kind: 'missing' }
  | { kind: 'skip' }
  | { kind: 'symlink'; target: string; buf: Buffer; size: number }
  | { kind: 'file'; buf: Buffer; size: number; truncated: boolean };

function isWithinRealRoot(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(realRoot + path.sep);
}

/**
 * Safely inspect and read a working-tree entry strictly inside `repoPath`.
 * - Never follows symlinks to read target file contents (returns the link target string via
 *   `fs.readlink`, matching Git's symlink blob model without opening external files).
 * - Verifies `realpath` containment for both parent directory and regular files so symlinked
 *   intermediate directories cannot escape the repository boundary.
 */
async function readSafeRepoDiskEntry(
  repoPath: string,
  relPath: string,
  options?: { maxBytes?: number },
): Promise<SafeDiskEntry> {
  const fullPath = assertSafeRepoPath(repoPath, relPath);
  const realRepo = await fs.realpath(repoPath);

  let realParent: string;
  try {
    realParent = await fs.realpath(path.dirname(fullPath));
  } catch {
    return { kind: 'missing' };
  }
  if (!isWithinRealRoot(realRepo, realParent)) {
    throw new Error(`Invalid path outside repository: ${relPath}`);
  }

  let lstat: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    lstat = await fs.lstat(fullPath);
  } catch {
    return { kind: 'missing' };
  }

  if (lstat.isSymbolicLink()) {
    const target = await fs.readlink(fullPath);
    const buf = Buffer.from(target, 'utf8');
    return { kind: 'symlink', target, buf, size: buf.length };
  }

  if (!lstat.isFile()) {
    return { kind: 'skip' };
  }

  const realTarget = await fs.realpath(fullPath);
  if (!isWithinRealRoot(realRepo, realTarget)) {
    throw new Error(`Invalid path outside repository: ${relPath}`);
  }

  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const fd = await fs.open(realTarget, openFlags);
  try {
    const fdStat = await fd.stat();
    if (!fdStat.isFile()) {
      return { kind: 'skip' };
    }
    const maxBytes = options?.maxBytes;
    if (maxBytes !== undefined && fdStat.size > maxBytes) {
      const buf = Buffer.alloc(maxBytes);
      const { bytesRead } = await fd.read(buf, 0, maxBytes, 0);
      return {
        kind: 'file',
        buf: buf.subarray(0, bytesRead),
        size: fdStat.size,
        truncated: true,
      };
    }
    const buf = await fd.readFile();
    return { kind: 'file', buf, size: fdStat.size, truncated: false };
  } finally {
    await fd.close();
  }
}

async function getDiffTargetForScope(
  repoPath: string,
  scope: DiffScope,
  currentBranch: string,
): Promise<{
  diffTarget: string;
  baseRef: string | null;
  mergeBase: string | null;
  mergedIntoBase: boolean;
  committedCount: number;
}> {
  if (scope === 'branch') {
    const resolved = await resolveBaseRef(repoPath, currentBranch);
    if (!resolved.headSha) {
      return {
        diffTarget: EMPTY_TREE_SHA,
        baseRef: null,
        mergeBase: null,
        mergedIntoBase: false,
        committedCount: 0,
      };
    }
    const diffTarget = resolved.mergeBase || resolved.headSha;
    let committedCount = 0;
    if (resolved.mergeBase && resolved.mergeBase !== resolved.headSha) {
      const cntOut = await tryRunGit(repoPath, [
        'rev-list',
        '--count',
        `${resolved.mergeBase}..HEAD`,
      ]);
      committedCount = Number.parseInt((cntOut || '0').trim(), 10) || 0;
    }
    return {
      diffTarget,
      baseRef: resolved.baseRef,
      mergeBase: resolved.mergeBase,
      mergedIntoBase: resolved.mergedIntoBase,
      committedCount,
    };
  }

  // scope === 'uncommitted'
  const headOut = await tryRunGit(repoPath, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const headSha = headOut?.trim() || null;
  return {
    diffTarget: headSha ? 'HEAD' : EMPTY_TREE_SHA,
    baseRef: 'HEAD',
    mergeBase: headSha,
    mergedIntoBase: false,
    committedCount: 0,
  };
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

export async function getRepoDiffSummary(params: {
  member: RepoMember;
  isMultiRepo: boolean;
  scope: DiffScope;
  viewedMap: Record<string, ViewedRecord>;
}): Promise<RepoDiffSummary> {
  const { member, isMultiRepo, scope, viewedMap } = params;
  const repoPath = member.checkoutPath;

  try {
    if (!(await pathExists(path.join(repoPath, '.git')))) {
      throw new Error(`Not a Git repository: ${repoPath}`);
    }

    const [branchOut, porcelainOut, untrackedOut] = await Promise.all([
      tryRunGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
      runGit(repoPath, ['status', '--porcelain=v1', '-z']),
      runGit(repoPath, ['ls-files', '--others', '--exclude-standard', '-z']),
    ]);

    const currentBranch = (branchOut || member.branch || 'HEAD').trim();
    const uncommittedEntries = (porcelainOut || '').split('\0').filter((entry) => entry.length > 0);
    // Note: in porcelain -z, renamed entries emit an extra NUL-separated source path
    let uncommittedCount = 0;
    for (let i = 0; i < uncommittedEntries.length; i += 1) {
      const e = uncommittedEntries[i];
      uncommittedCount += 1;
      if (e.length >= 2 && (e[0] === 'R' || e[0] === 'C' || e[1] === 'R' || e[1] === 'C')) {
        i += 1;
      }
    }

    const { diffTarget, baseRef, mergeBase, mergedIntoBase, committedCount } =
      await getDiffTargetForScope(repoPath, scope, currentBranch);

    const [nameStatusRaw, numstatRaw] = await Promise.all([
      runGit(repoPath, ['diff', '--no-color', '-M', '--name-status', '-z', diffTarget]),
      runGit(repoPath, ['diff', '--no-color', '-M', '--numstat', '-z', diffTarget]),
    ]);

    const statusMap = parseNameStatusZ(nameStatusRaw);
    const trackedStats = parseNumstatZ(numstatRaw, statusMap);

    const eagerPaths: string[] = [];
    const lazyFiles: Array<{
      stat: GitFileStat;
      category: FileCategory;
      lazyReason: 'generated' | 'large' | 'binary';
    }> = [];
    const eagerMetaMap = new Map<string, { stat: GitFileStat; category: FileCategory }>();

    for (const stat of trackedStats) {
      const category = categorizeFilePath(stat.path);
      const totalLines = stat.additions + stat.deletions;
      if (stat.isBinary) {
        lazyFiles.push({ stat, category, lazyReason: 'binary' });
      } else if (category === 'generated') {
        lazyFiles.push({ stat, category, lazyReason: 'generated' });
      } else if (totalLines > LARGE_DIFF_LINE_THRESHOLD) {
        lazyFiles.push({ stat, category, lazyReason: 'large' });
      } else {
        eagerPaths.push(stat.path);
        eagerMetaMap.set(stat.path, { stat, category });
      }
    }

    const files: DiffFileSummary[] = [];
    const scanErrors: string[] = [];

    // 1. Fetch eager diffs in batches (include oldPath for renamed files so git diff -M resolves them cleanly)
    const parsedByPath = new Map<string, ReturnType<typeof parseUnifiedDiff>[number]>();
    const BATCH_SIZE = 100;
    for (let i = 0; i < eagerPaths.length; i += BATCH_SIZE) {
      const batch = eagerPaths.slice(i, i + BATCH_SIZE);
      const pathspecs = new Set<string>();
      for (const p of batch) {
        const meta = eagerMetaMap.get(p);
        if (meta?.stat.oldPath && meta.stat.oldPath !== p) {
          pathspecs.add(meta.stat.oldPath);
        }
        pathspecs.add(p);
      }
      const diffText = await runGit(repoPath, [
        'diff',
        '--no-color',
        '-M',
        diffTarget,
        '--',
        ...Array.from(pathspecs),
      ]);
      const parsed = parseUnifiedDiff(diffText);
      for (const p of parsed) {
        const key = p.newPath && p.newPath !== '/dev/null' ? p.newPath : p.oldPath;
        if (key) parsedByPath.set(key, p);
      }
    }

    for (const p of eagerPaths) {
      const meta = eagerMetaMap.get(p)!;
      const parsed = parsedByPath.get(p);
      const rawPatch = parsed?.rawPatch ?? `${meta.stat.status}:${p}`;
      const fingerprint = sha256Hex(rawPatch);
      const viewedKey = makeViewedKey(scope, member.id, p);
      const { viewedStatus, viewedAt } = computeViewedStatus(viewedMap[viewedKey], fingerprint);
      const prefixedPath = isMultiRepo ? `${member.displayName}/${p}` : p;

      files.push({
        id: `${member.id}:${p}`,
        repoId: member.id,
        repoName: member.displayName,
        path: p,
        oldPath: meta.stat.oldPath,
        prefixedPath,
        status: meta.stat.status,
        category: meta.category,
        additions: meta.stat.additions,
        deletions: meta.stat.deletions,
        isBinary: parsed?.isBinary ?? meta.stat.isBinary,
        fingerprint,
        patchLoaded: true,
        rawPatch: parsed?.rawPatch ?? rawPatch,
        hunks: parsed?.hunks ?? [],
        viewedStatus,
        viewedAt,
      });
    }

    // 2. Hash lazy diffs without buffering full patches into JSON response
    const lazyResults = await Promise.all(
      lazyFiles.map(async ({ stat, category, lazyReason }) => {
        const pathspecs =
          stat.oldPath && stat.oldPath !== stat.path ? [stat.oldPath, stat.path] : [stat.path];
        let fingerprint: string;
        try {
          fingerprint = await hashGitCommandStdout(repoPath, [
            'diff',
            '--no-color',
            '-M',
            diffTarget,
            '--',
            ...pathspecs,
          ]);
        } catch (err) {
          scanErrors.push(
            `Failed to hash diff for "${stat.path}": ${err instanceof Error ? err.message : String(err)}`,
          );
          fingerprint = sha256Hex(
            `${stat.status}:${stat.path}:${stat.additions}:${stat.deletions}`,
          );
        }
        const viewedKey = makeViewedKey(scope, member.id, stat.path);
        const { viewedStatus, viewedAt } = computeViewedStatus(viewedMap[viewedKey], fingerprint);
        const prefixedPath = isMultiRepo ? `${member.displayName}/${stat.path}` : stat.path;

        return {
          id: `${member.id}:${stat.path}`,
          repoId: member.id,
          repoName: member.displayName,
          path: stat.path,
          oldPath: stat.oldPath,
          prefixedPath,
          status: stat.status,
          category,
          additions: stat.additions,
          deletions: stat.deletions,
          isBinary: stat.isBinary,
          fingerprint,
          patchLoaded: false,
          lazyReason,
          viewedStatus,
          viewedAt,
        } satisfies DiffFileSummary;
      }),
    );
    files.push(...lazyResults);

    // 3. Process untracked files (read-only; preserve exact paths without .trim())
    const filesIndexByPath = new Map<string, number>();
    for (let idx = 0; idx < files.length; idx += 1) {
      filesIndexByPath.set(files[idx].path, idx);
    }

    const untrackedPaths = (untrackedOut || '').split('\0').filter((s) => s.length > 0);

    for (const relPath of untrackedPaths) {
      try {
        const diskEntry = await readSafeRepoDiskEntry(repoPath, relPath);
        if (diskEntry.kind !== 'file' && diskEntry.kind !== 'symlink') continue;

        const category = categorizeFilePath(relPath);
        const prefixedPath = isMultiRepo ? `${member.displayName}/${relPath}` : relPath;
        const buf = diskEntry.buf;
        const binary = diskEntry.kind === 'file' && isBinaryBuffer(buf);
        // Uniform raw-byte fingerprint across summary and detail for all untracked files
        const rawByteFingerprint = sha256Hex(buf);
        const existingIdx = filesIndexByPath.get(relPath);
        const isRecreated = existingIdx !== undefined;
        const existingEntry = isRecreated ? files[existingIdx] : undefined;
        const fingerprint = isRecreated
          ? sha256Hex(`recreated:${existingEntry!.fingerprint}:${rawByteFingerprint}`)
          : rawByteFingerprint;

        const viewedKey = makeViewedKey(scope, member.id, relPath);
        const { viewedStatus, viewedAt } = computeViewedStatus(viewedMap[viewedKey], fingerprint);

        let entry: DiffFileSummary;
        if (binary) {
          entry = {
            id: `${member.id}:${relPath}`,
            repoId: member.id,
            repoName: member.displayName,
            path: relPath,
            prefixedPath,
            status: isRecreated ? 'modified' : 'untracked',
            category,
            additions: 0,
            deletions: existingEntry?.deletions ?? 0,
            isBinary: true,
            fingerprint,
            patchLoaded: false,
            lazyReason: 'binary',
            viewedStatus,
            viewedAt,
          };
        } else if (diskEntry.size > MAX_UNTRACKED_EAGER_BYTES || category === 'generated') {
          const lineCount = buf.toString('utf8').split('\n').length;
          entry = {
            id: `${member.id}:${relPath}`,
            repoId: member.id,
            repoName: member.displayName,
            path: relPath,
            prefixedPath,
            status: isRecreated ? 'modified' : 'untracked',
            category,
            additions: lineCount,
            deletions: existingEntry?.deletions ?? 0,
            isBinary: false,
            fingerprint,
            patchLoaded: false,
            lazyReason: category === 'generated' ? 'generated' : 'large',
            viewedStatus,
            viewedAt,
          };
        } else {
          const text = buf.toString('utf8');
          const built = buildUntrackedFilePatch(relPath, text);
          const isLarge = built.additions > LARGE_DIFF_LINE_THRESHOLD;
          entry = {
            id: `${member.id}:${relPath}`,
            repoId: member.id,
            repoName: member.displayName,
            path: relPath,
            prefixedPath,
            status: isRecreated ? 'modified' : 'untracked',
            category,
            additions: built.additions,
            deletions: existingEntry?.deletions ?? 0,
            isBinary: false,
            fingerprint,
            patchLoaded: !isLarge,
            lazyReason: isLarge ? 'large' : undefined,
            rawPatch: isLarge ? undefined : built.patch,
            hunks: isLarge ? undefined : built.hunks,
            viewedStatus,
            viewedAt,
          };
        }

        if (isRecreated) {
          // Normalize staged-delete + untracked-recreate into a single reviewable entry
          files[existingIdx] = entry;
        } else {
          filesIndexByPath.set(relPath, files.length);
          files.push(entry);
        }
      } catch (err) {
        scanErrors.push(
          `Failed to read untracked file "${relPath}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    files.sort((a, b) => {
      const catDiff = categorySortOrder(a.category) - categorySortOrder(b.category);
      if (catDiff !== 0) return catDiff;
      return a.path.localeCompare(b.path);
    });

    const additions = files.reduce((sum, f) => sum + f.additions, 0);
    const deletions = files.reduce((sum, f) => sum + f.deletions, 0);

    return {
      id: member.id,
      displayName: member.displayName,
      checkoutPath: repoPath,
      relativePath: member.relativePath,
      currentBranch,
      baseRef,
      mergeBase,
      mergedIntoBase,
      committedCount,
      uncommittedCount,
      totalChangedFiles: files.length,
      additions,
      deletions,
      files,
      ...(scanErrors.length > 0 ? { scanErrors } : {}),
    };
  } catch (err) {
    return {
      id: member.id,
      displayName: member.displayName,
      checkoutPath: repoPath,
      relativePath: member.relativePath,
      currentBranch: member.branch || 'unknown',
      baseRef: null,
      mergeBase: null,
      committedCount: 0,
      uncommittedCount: 0,
      totalChangedFiles: 0,
      additions: 0,
      deletions: 0,
      files: [],
      error: err instanceof Error ? err.message : 'Failed to inspect repository',
    };
  }
}

export async function getSingleFileDiff(params: {
  member: RepoMember;
  scope: DiffScope;
  filePath: string;
  oldPath?: string;
}): Promise<FileDiffResponse> {
  const { member, scope, filePath, oldPath } = params;
  const repoPath = member.checkoutPath;
  assertSafeRepoPath(repoPath, filePath);
  if (oldPath && oldPath !== filePath) {
    assertSafeRepoPath(repoPath, oldPath);
  }

  const branchOut = await tryRunGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const currentBranch = (branchOut || member.branch || 'HEAD').trim();
  const { diffTarget } = await getDiffTargetForScope(repoPath, scope, currentBranch);

  const pathspecs = oldPath && oldPath !== filePath ? [oldPath, filePath] : [filePath];

  // Check if file is tracked or has git diff
  const diffText = await runGit(repoPath, [
    'diff',
    '--no-color',
    '-M',
    diffTarget,
    '--',
    ...pathspecs,
  ]);

  if (diffText.trim()) {
    const parsed = parseUnifiedDiff(diffText);
    const matched =
      parsed.find((p) => p.newPath === filePath || p.oldPath === filePath) ?? parsed[0];
    return {
      fileId: `${member.id}:${filePath}`,
      repoId: member.id,
      path: filePath,
      fingerprint: sha256Hex(diffText),
      isBinary: matched?.isBinary ?? false,
      rawPatch: matched?.rawPatch ?? diffText,
      hunks: matched?.hunks ?? [],
    };
  }

  // Otherwise check untracked file on disk (read-only) with uniform raw-byte fingerprint
  const diskEntry = await readSafeRepoDiskEntry(repoPath, filePath);
  if (diskEntry.kind !== 'file' && diskEntry.kind !== 'symlink') {
    throw new Error(`File not found or unreadable in repository: ${filePath}`);
  }
  const buf = diskEntry.buf;
  const rawByteFingerprint = sha256Hex(buf);
  if (diskEntry.kind === 'file' && isBinaryBuffer(buf)) {
    return {
      fileId: `${member.id}:${filePath}`,
      repoId: member.id,
      path: filePath,
      fingerprint: rawByteFingerprint,
      isBinary: true,
      hunks: [],
    };
  }
  const built = buildUntrackedFilePatch(filePath, buf.toString('utf8'));
  return {
    fileId: `${member.id}:${filePath}`,
    repoId: member.id,
    path: filePath,
    fingerprint: rawByteFingerprint,
    isBinary: false,
    rawPatch: built.patch,
    hunks: built.hunks,
  };
}

export async function getFileContent(params: {
  member: RepoMember;
  scope: DiffScope;
  filePath: string;
  side: CommentSide;
  oldPath?: string;
}): Promise<FileContentResponse> {
  const { member, scope, filePath, side, oldPath } = params;
  const repoPath = member.checkoutPath;
  assertSafeRepoPath(repoPath, filePath);

  if (side === 'new') {
    const diskEntry = await readSafeRepoDiskEntry(repoPath, filePath, {
      maxBytes: MAX_FILE_CONTENT_BYTES,
    });
    if (diskEntry.kind !== 'file' && diskEntry.kind !== 'symlink') {
      return {
        repoId: member.id,
        path: filePath,
        side,
        totalLines: 0,
        truncated: false,
        lines: [],
      };
    }

    const buf = diskEntry.buf;
    const byteTruncated = diskEntry.kind === 'file' && diskEntry.truncated;
    if (diskEntry.kind === 'file' && isBinaryBuffer(buf)) {
      return {
        repoId: member.id,
        path: filePath,
        side,
        totalLines: 0,
        truncated: byteTruncated,
        lines: [],
      };
    }
    const allLines = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n');
    const lineTruncated = allLines.length > MAX_FILE_CONTENT_LINES;
    return {
      repoId: member.id,
      path: filePath,
      side,
      totalLines: allLines.length,
      truncated: byteTruncated || lineTruncated,
      lines: lineTruncated ? allLines.slice(0, MAX_FILE_CONTENT_LINES) : allLines,
    };
  }

  // side === 'old'
  const branchOut = await tryRunGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const currentBranch = (branchOut || member.branch || 'HEAD').trim();
  const { diffTarget } = await getDiffTargetForScope(repoPath, scope, currentBranch);
  const targetPath = oldPath || filePath;
  assertSafeRepoPath(repoPath, targetPath);

  const text = await tryRunGit(repoPath, ['show', `${diffTarget}:${targetPath}`]);
  if (text === null) {
    return {
      repoId: member.id,
      path: targetPath,
      side,
      totalLines: 0,
      truncated: false,
      lines: [],
    };
  }
  const buf = Buffer.from(text, 'utf8');
  if (isBinaryBuffer(buf)) {
    return {
      repoId: member.id,
      path: targetPath,
      side,
      totalLines: 0,
      truncated: false,
      lines: [],
    };
  }
  const allLines = text.replace(/\r\n/g, '\n').split('\n');
  const truncated = allLines.length > MAX_FILE_CONTENT_LINES;
  return {
    repoId: member.id,
    path: targetPath,
    side,
    totalLines: allLines.length,
    truncated,
    lines: truncated ? allLines.slice(0, MAX_FILE_CONTENT_LINES) : allLines,
  };
}
