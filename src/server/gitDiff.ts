import { execFile, spawn } from 'node:child_process';
import { promises as fs, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildUntrackedFilePatch, categorizeFilePath } from '../shared/diffParser.js';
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
  StoredReviewGuide,
  ViewedRecord,
  ViewedStatus,
} from '../shared/types.js';
import { computeCanonicalFileFingerprint, type PatchLimit } from './canonicalDiff.js';
import { diffConcurrency } from './diffConcurrency.js';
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

export const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
export const LARGE_DIFF_LINE_THRESHOLD = 1000;
const MAX_EAGER_GUIDE_CHAPTERS = 3;
const SOURCE_EXTENSION =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|css|scss|sass|less|html|py|rb|go|rs|swift|kt|java|scala|cs|c|cc|cpp|h|hpp|m|mm|php|sh|bash|zsh|ps1|lua|r|sql)$/i;
const MAX_UNTRACKED_EAGER_BYTES = 256 * 1024;
export const MAX_FILE_CONTENT_BYTES = 2 * 1024 * 1024;
export const MAX_FILE_CONTENT_LINES = 20000;

export const MAX_EAGER_FILES = 40;
export const MAX_EAGER_TOTAL_LINES = 6000;
export const MAX_EAGER_TOTAL_BYTES = 1_500_000;
export const MAX_DETAIL_PATCH = { bytes: 2 * 1024 * 1024, lines: 20_000 };

const gitEnv = () => ({ ...process.env, GIT_OPTIONAL_LOCKS: '0' });
const gitArgs = (repoPath: string, args: string[]) => [
  '--no-optional-locks',
  '--literal-pathspecs',
  '-C',
  repoPath,
  ...args,
];

export async function runGit(
  repoPath: string,
  args: string[],
  signal?: AbortSignal,
): Promise<string> {
  if (signal) {
    return withGitOutput(
      repoPath,
      args,
      async (output) => {
        const parts: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of output) {
          bytes += chunk.length;
          if (bytes > 8 * 1024 * 1024) throw new Error('Git metadata exceeded the size limit');
          parts.push(chunk);
        }
        return Buffer.concat(parts, bytes).toString('utf8');
      },
      signal,
    );
  }
  return diffConcurrency.run(async () => {
    const { stdout } = await execFileAsync('git', gitArgs(repoPath, args), {
      maxBuffer: 64 * 1024 * 1024,
      env: gitEnv(),
    });
    return stdout;
  });
}

async function tryRunGit(
  repoPath: string,
  args: string[],
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    return await runGit(repoPath, args, signal);
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

export async function withGitOutput<T>(
  repoPath: string,
  args: string[],
  read: (stdout: AsyncIterable<Buffer>) => Promise<T>,
  signal?: AbortSignal,
  objectsOnly = false,
) {
  return diffConcurrency.run(async () => {
    signal?.throwIfAborted();
    const child = spawn(
      'git',
      gitArgs(repoPath, objectsOnly ? ['--no-replace-objects', ...args] : args),
      {
        env: objectsOnly ? { ...gitEnv(), GIT_NO_LAZY_FETCH: '1' } : gitEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        signal,
        killSignal: 'SIGKILL',
      },
    );
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8').slice(0, 4096 - stderr.length);
    });
    let spawnError: Error | undefined;
    const closed = new Promise<number | null>((resolve) => {
      child.on('error', (err) => {
        spawnError = err;
      });
      child.on('close', resolve);
    });
    try {
      const result = await read(child.stdout);
      if (child.exitCode === null && child.signalCode === null && !child.stdout.readableEnded) {
        child.kill('SIGKILL');
        await closed;
        signal?.throwIfAborted();
        return result;
      }
      const code = await closed;
      signal?.throwIfAborted();
      if (spawnError) throw spawnError;
      if (code !== 0) throw new Error(stderr || `git exited with code ${code}`);
      return result;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
    }
  }, signal);
}

async function streamGitPatch(
  repoPath: string,
  args: string[],
  identity: readonly unknown[],
  binary: boolean,
  limit?: PatchLimit,
  signal?: AbortSignal,
) {
  return withGitOutput(
    repoPath,
    args,
    (stdout) => computeCanonicalFileFingerprint(stdout, identity, { binary, patch: true, limit }),
    signal,
  );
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
  signal?: AbortSignal,
  read = (args: string[]) => tryRunGit(repoPath, args, signal),
): Promise<ResolvedBaseRef> {
  const headOut = await read(['rev-parse', '--verify', '--quiet', 'HEAD']);
  const headSha = headOut?.trim() || null;
  if (!headSha) {
    return { baseRef: null, mergeBase: null, headSha: null, mergedIntoBase: false };
  }

  for (const ref of BASE_REF_CANDIDATES) {
    // If we are literally on local `release`/`main`/`master`, prefer `origin/<branch>` first
    // (which comes earlier in BASE_REF_CANDIDATES anyway).
    const refShaOut = await read(['rev-parse', '--verify', '--quiet', ref]);
    if (!refShaOut) continue;

    const mbOut = await read(['merge-base', headSha, refShaOut.trim()]);
    const mb = mbOut?.trim();
    if (!mb) continue;

    if (mb !== headSha) {
      return { baseRef: ref, mergeBase: mb, headSha, mergedIntoBase: false };
    }

    // mb === headSha means HEAD is an ancestor of `ref`.
    // Check whether HEAD lies on `ref`'s first-parent mainline (truly 0 commits on branch)
    // OR whether the feature branch was already merged into `ref` via a merge commit!
    const refOid = refShaOut.trim();
    if (ref !== currentBranch && refOid !== headSha) {
      const branchRange = `${headSha}..${refOid}`;
      const firstParentTail = (await read(['rev-list', '--first-parent', branchRange]))
        ?.trimEnd()
        .split('\n')
        .at(-1);
      const firstParentBase = firstParentTail
        ? (await read(['rev-parse', '--verify', '--quiet', `${firstParentTail}^1`]))?.trim()
        : undefined;
      if (firstParentBase !== headSha) {
        // Branch was already merged into remote base `ref`!
        // 1. Check local counterpart (e.g. `release` when `ref` is `origin/release`)
        if (ref.startsWith('origin/')) {
          const localCounterpart = ref.slice('origin/'.length);
          const localExists = await read(['rev-parse', '--verify', '--quiet', localCounterpart]);
          if (localExists) {
            const localMb = (await read(['merge-base', headSha, localExists.trim()]))?.trim();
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
        const mergeChainOut = await read([
          'rev-list',
          '--ancestry-path',
          '--merges',
          '--first-parent',
          branchRange,
        ]);
        const mergeCommits = (mergeChainOut || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        const earliestMerge = mergeCommits[mergeCommits.length - 1];
        if (earliestMerge) {
          const forkMb = (await read(['merge-base', headSha, `${earliestMerge}^1`]))?.trim();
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

export function mapGitStatusCode(code: string): FileChangeStatus {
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

export function parseNumstatZ(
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

export function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function assertSafeRepoPath(repoPath: string, relPath: string): string {
  const resolvedRepo = path.resolve(repoPath);
  const resolvedTarget = path.resolve(resolvedRepo, relPath);
  if (resolvedTarget !== resolvedRepo && !resolvedTarget.startsWith(resolvedRepo + path.sep)) {
    throw new Error(`Invalid path outside repository: ${relPath}`);
  }
  return resolvedTarget;
}

type SafeDiskLocation =
  | { kind: 'missing' | 'skip' }
  | { kind: 'symlink'; target: string; buf: Buffer; size: number }
  | { kind: 'file'; realTarget: string; size: number };

export function isWithinRealRoot(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(realRoot + path.sep);
}

/** Inspect the path before opening any file. For a symlink, use its Git blob value. */
async function inspectRepoDiskEntry(repoPath: string, relPath: string): Promise<SafeDiskLocation> {
  const fullPath = assertSafeRepoPath(repoPath, relPath);
  const realRepo = await fs.realpath(repoPath);
  const realParent = await fs.realpath(path.dirname(fullPath)).catch(() => null);
  if (!realParent) return { kind: 'missing' };
  if (!isWithinRealRoot(realRepo, realParent)) {
    throw new Error(`Invalid path outside repository: ${relPath}`);
  }
  const lstat = await fs.lstat(fullPath).catch(() => null);
  if (!lstat) return { kind: 'missing' };
  if (lstat.isSymbolicLink()) {
    const target = await fs.readlink(fullPath);
    const buf = Buffer.from(target, 'utf8');
    return { kind: 'symlink', target, buf, size: buf.length };
  }
  if (!lstat.isFile()) return { kind: 'skip' };

  const realTarget = await fs.realpath(fullPath);
  if (!isWithinRealRoot(realRepo, realTarget)) {
    throw new Error(`Invalid path outside repository: ${relPath}`);
  }
  return { kind: 'file', realTarget, size: lstat.size };
}

export function openRepoFile(realTarget: string) {
  return fs.open(
    realTarget,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  );
}

async function readSafeRepoDiskEntry(repoPath: string, relPath: string, maxBytes: number) {
  const entry = await inspectRepoDiskEntry(repoPath, relPath);
  if (entry.kind !== 'file') return entry;
  const fd = await openRepoFile(entry.realTarget);
  try {
    const stat = await fd.stat();
    if (!stat.isFile()) return { kind: 'skip' as const };
    const buf = Buffer.alloc(Math.min(stat.size, maxBytes));
    const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
    return {
      kind: 'file' as const,
      buf: buf.subarray(0, bytesRead),
      truncated: stat.size > maxBytes,
    };
  } finally {
    await fd.close();
  }
}

export async function getDiffTargetForScope(
  repoPath: string,
  scope: DiffScope,
  currentBranch: string,
  signal?: AbortSignal,
  read = (args: string[]) => tryRunGit(repoPath, args, signal),
): Promise<{
  headOid: string | null;
  diffTarget: string;
  baseRef: string | null;
  mergeBase: string | null;
  mergedIntoBase: boolean;
  committedCount: number;
}> {
  if (scope === 'branch') {
    const resolved = await resolveBaseRef(repoPath, currentBranch, signal, read);
    if (!resolved.headSha) {
      return {
        headOid: null,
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
      const cntOut = await read([
        'rev-list',
        '--first-parent',
        '--count',
        `${resolved.mergeBase}..${resolved.headSha}`,
      ]);
      committedCount = Number.parseInt((cntOut || '0').trim(), 10) || 0;
    }
    return {
      headOid: resolved.headSha,
      diffTarget,
      baseRef: resolved.baseRef,
      mergeBase: resolved.mergeBase,
      mergedIntoBase: resolved.mergedIntoBase,
      committedCount,
    };
  }

  // scope === 'uncommitted'
  const headOut = await read(['rev-parse', '--verify', '--quiet', 'HEAD']);
  const headSha = headOut?.trim() || null;
  return {
    headOid: headSha,
    diffTarget: headSha ?? EMPTY_TREE_SHA,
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

type UntrackedEntry = Extract<SafeDiskLocation, { kind: 'file' | 'symlink' }>;
type LazyReason = NonNullable<DiffFileSummary['lazyReason']>;

interface FileMeta {
  path: string;
  tracked?: GitFileStat;
  untracked?: UntrackedEntry;
}

export function diffArgs(target: string, ...args: string[]) {
  return [
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '-M',
    ...args,
    target,
  ];
}

async function trackedStats(repoPath: string, target: string, paths: string[] = []) {
  const [names, stats] = await Promise.all([
    runGit(repoPath, [...diffArgs(target, '--name-status', '-z'), '--', ...paths]),
    runGit(repoPath, [...diffArgs(target, '--numstat', '-z'), '--', ...paths]),
  ]);
  return parseNumstatZ(stats, parseNameStatusZ(names));
}

function pathMessage(filePath: string, err: unknown) {
  return `Failed to scan "${filePath}": ${err instanceof Error ? err.message : String(err)}`;
}

async function scanRepo(member: RepoMember, scope: DiffScope) {
  const repoPath = member.checkoutPath;
  const repo: RepoDiffSummary = {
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
  };

  try {
    if (!(await pathExists(path.join(repoPath, '.git')))) {
      throw new Error(`Not a Git repository: ${repoPath}`);
    }
    const [branchOut, porcelain, untracked] = await Promise.all([
      tryRunGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
      runGit(repoPath, ['status', '--porcelain=v1', '-z']),
      runGit(repoPath, ['ls-files', '--others', '--exclude-standard', '-z', '--']),
    ]);
    const currentBranch = (branchOut || member.branch || 'HEAD').trim();
    const entries = porcelain.split('\0').filter(Boolean);
    let uncommittedCount = 0;
    for (let i = 0; i < entries.length; i += 1) {
      uncommittedCount += 1;
      if (/[RC]/.test(entries[i].slice(0, 2))) i += 1;
    }

    const { diffTarget, ...refs } = await getDiffTargetForScope(repoPath, scope, currentBranch);
    Object.assign(repo, refs, { currentBranch, uncommittedCount });
    const files = new Map<string, FileMeta>();
    for (const stat of await trackedStats(repoPath, diffTarget)) {
      files.set(stat.path, { path: stat.path, tracked: stat });
    }

    await Promise.all(
      untracked
        .split('\0')
        .filter(Boolean)
        .map(async (filePath) => {
          try {
            const entry = await diffConcurrency.run(() => inspectRepoDiskEntry(repoPath, filePath));
            if (entry.kind === 'file' || entry.kind === 'symlink') {
              files.set(filePath, {
                path: filePath,
                tracked: files.get(filePath)?.tracked,
                untracked: entry,
              });
            }
          } catch (err) {
            repo.scanErrors ??= [];
            repo.scanErrors.push(pathMessage(filePath, err));
          }
        }),
    );
    return { repo, diffTarget, files: [...files.values()] };
  } catch (err) {
    repo.error = err instanceof Error ? err.message : 'Failed to inspect repository';
    return { repo, diffTarget: '', files: [] };
  }
}

async function readUntracked(
  entry: UntrackedEntry,
  identity: readonly unknown[],
  limit?: PatchLimit,
  signal?: AbortSignal,
) {
  return diffConcurrency.run(async () => {
    signal?.throwIfAborted();
    if (entry.kind === 'symlink') {
      const result = await computeCanonicalFileFingerprint(
        (async function* () {
          yield entry.buf;
        })(),
        [...identity, 'symlink'],
        {
          binary: false,
          patch: false,
          limit,
        },
      );
      return { ...result, binary: false };
    }
    const fd = await openRepoFile(entry.realTarget);
    try {
      if (!(await fd.stat()).isFile()) throw new Error('File type changed while scanning');
      const probe = Buffer.alloc(8192);
      const { bytesRead } = await fd.read(probe, 0, probe.length, 0);
      const binary = isBinaryBuffer(probe.subarray(0, bytesRead));
      const stream = fd.createReadStream({ autoClose: false, start: 0, signal });
      const result = await computeCanonicalFileFingerprint(stream, [...identity, binary], {
        binary,
        patch: false,
        limit: binary ? undefined : limit,
      });
      return { ...result, binary };
    } finally {
      await fd.close();
    }
  });
}

function classifyLazy(meta: FileMeta, category: FileCategory): LazyReason | undefined {
  if (meta.tracked?.isBinary) return 'binary';
  if (category === 'generated') return 'generated';
  if (
    (meta.tracked?.additions ?? 0) + (meta.tracked?.deletions ?? 0) > LARGE_DIFF_LINE_THRESHOLD ||
    (meta.untracked?.size ?? 0) > MAX_UNTRACKED_EAGER_BYTES
  )
    return 'large';
  return undefined;
}

async function readFileDiff(
  repo: string,
  target: string,
  meta: FileMeta,
  limit?: PatchLimit,
  signal?: AbortSignal,
) {
  const { tracked, untracked, path: filePath } = meta;
  const identity = [filePath, tracked?.oldPath ?? null, tracked?.status ?? 'untracked'];
  const paths =
    tracked?.oldPath && tracked.oldPath !== filePath ? [tracked.oldPath, filePath] : [filePath];
  const trackedDiff = tracked
    ? await streamGitPatch(
        repo,
        [...diffArgs(target, '--full-index'), '--', ...paths],
        identity,
        tracked.isBinary,
        tracked.isBinary ? undefined : limit,
        signal,
      )
    : undefined;

  const disk =
    untracked &&
    (await readUntracked(
      untracked,
      [...identity, trackedDiff?.fingerprint ?? null],
      limit,
      signal,
    ));
  const isBinary = Boolean(disk?.binary || tracked?.isBinary);
  const additions = disk ? disk.lines : (tracked?.additions ?? 0);
  let rawPatch = isBinary ? undefined : trackedDiff?.text;

  if (disk && !isBinary) {
    rawPatch =
      disk.text === undefined || (trackedDiff && !trackedDiff.text)
        ? undefined
        : buildUntrackedFilePatch(filePath, disk.text);
    if (rawPatch && trackedDiff?.text) {
      // A staged delete followed by an untracked recreation is a single replacement.
      const deleted = trackedDiff.text.match(/^@@ [^\n]*\n([\s\S]*)/m)?.[1] ?? '';
      const inserted = rawPatch.match(/^@@ [^\n]*\n([\s\S]*)/m)?.[1] ?? '';
      const deletions = tracked?.deletions ?? 0;
      rawPatch =
        `diff --git a/${filePath} b/${filePath}
--- a/${filePath}
+++ b/${filePath}
` +
        `@@ -${deletions ? 1 : 0},${deletions} +${additions ? 1 : 0},${additions} @@
` +
        deleted +
        inserted;
    }
  }

  const bytes = rawPatch === undefined ? 0 : Buffer.byteLength(rawPatch);
  const lines = rawPatch?.match(/\n/g)?.length ?? 0;
  return {
    exceedsDetail:
      (trackedDiff?.bytes ?? 0) + (disk?.bytes ?? 0) > MAX_DETAIL_PATCH.bytes ||
      (trackedDiff?.lines ?? 0) + (disk?.lines ?? 0) > MAX_DETAIL_PATCH.lines,
    fingerprint: disk?.fingerprint ?? trackedDiff!.fingerprint,
    additions,
    deletions: tracked?.deletions ?? 0,
    isBinary,
    rawPatch: limit && bytes <= limit.bytes && lines <= limit.lines ? rawPatch : undefined,
    bytes,
    lines,
  };
}

export async function getWorkspaceDiffSummaries(params: {
  members: RepoMember[];
  isMultiRepo: boolean;
  scope: DiffScope;
  viewedMap: Record<string, ViewedRecord>;
  guide?: StoredReviewGuide | null;
}): Promise<RepoDiffSummary[]> {
  const { members, isMultiRepo, scope, viewedMap, guide } = params;
  const scanned = await Promise.all(members.map((member) => scanRepo(member, scope)));
  const guidePriority = new Map<string, number>();
  guide?.sections.slice(0, MAX_EAGER_GUIDE_CHAPTERS).forEach((section, position) => {
    if (!Array.isArray(section?.files)) return;
    for (const file of section.files) {
      if (typeof file?.id !== 'string') continue;
      if (!guidePriority.has(file.id)) guidePriority.set(file.id, position);
    }
  });
  const files = scanned.flatMap(({ repo, diffTarget, files }) =>
    files.map((meta) => ({
      repo,
      diffTarget,
      meta,
      category: categorizeFilePath(meta.path),
      id: `${repo.id}:${meta.path}`,
    })),
  );
  const stableOrder = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);
  const sourcePriority = (item: (typeof files)[number]) =>
    item.category === 'test' || (item.category === 'code' && SOURCE_EXTENSION.test(item.meta.path))
      ? 0
      : 1;
  files.sort(
    (a, b) =>
      (guidePriority.get(a.id) ?? Infinity) - (guidePriority.get(b.id) ?? Infinity) ||
      sourcePriority(a) - sourcePriority(b) ||
      stableOrder(a.repo.id, b.repo.id) ||
      stableOrder(a.meta.path, b.meta.path),
  );

  let remainingFiles = MAX_EAGER_FILES;
  const budget = { bytes: MAX_EAGER_TOTAL_BYTES, lines: MAX_EAGER_TOTAL_LINES };
  async function materialize(item: (typeof files)[number], reason?: LazyReason) {
    const { repo, diffTarget, meta, category, id } = item;
    const limit = reason
      ? undefined
      : {
          bytes: Math.min(budget.bytes, MAX_DETAIL_PATCH.bytes),
          lines: Math.min(budget.lines, MAX_DETAIL_PATCH.lines),
        };
    try {
      const diff = await readFileDiff(repo.checkoutPath, diffTarget, meta, limit);
      const { additions, deletions, isBinary, fingerprint } = diff;
      const lazyReason = isBinary
        ? 'binary'
        : reason === 'generated'
          ? reason
          : diff.exceedsDetail || additions + deletions > LARGE_DIFF_LINE_THRESHOLD
            ? 'large'
            : (reason ?? (diff.rawPatch === undefined ? 'budget' : undefined));
      const patchLoaded = lazyReason === undefined;
      if (patchLoaded) {
        remainingFiles -= 1;
        budget.bytes -= diff.bytes;
        budget.lines -= diff.lines;
      }
      repo.files.push({
        id,
        repoId: repo.id,
        repoName: repo.displayName,
        path: meta.path,
        oldPath: meta.tracked?.oldPath,
        prefixedPath: isMultiRepo ? `${repo.displayName}/${meta.path}` : meta.path,
        status: meta.untracked ? (meta.tracked ? 'modified' : 'untracked') : meta.tracked!.status,
        category,
        additions,
        deletions,
        isBinary,
        fingerprint,
        patchLoaded,
        lazyReason,
        rawPatch: patchLoaded ? diff.rawPatch : undefined,
        ...computeViewedStatus(viewedMap[makeViewedKey(scope, repo.id, meta.path)], fingerprint),
      });
    } catch (err) {
      repo.scanErrors ??= [];
      repo.scanErrors.push(pathMessage(meta.path, err));
    }
  }

  const lazy = [];
  for (const item of files) {
    const reason =
      classifyLazy(item.meta, item.category) ??
      (remainingFiles && budget.bytes && budget.lines ? undefined : 'budget');
    if (reason) lazy.push(materialize(item, reason));
    else await materialize(item);
  }
  await Promise.all(lazy);

  return scanned.map(({ repo }) => {
    repo.files.sort(
      (a, b) =>
        categorySortOrder(a.category) - categorySortOrder(b.category) ||
        a.path.localeCompare(b.path),
    );
    repo.totalChangedFiles = repo.files.length;
    repo.additions = repo.files.reduce((sum, file) => sum + file.additions, 0);
    repo.deletions = repo.files.reduce((sum, file) => sum + file.deletions, 0);
    return repo;
  });
}

export async function getRepoDiffSummary(params: {
  member: RepoMember;
  isMultiRepo: boolean;
  scope: DiffScope;
  viewedMap: Record<string, ViewedRecord>;
}): Promise<RepoDiffSummary> {
  const [repo] = await getWorkspaceDiffSummaries({ ...params, members: [params.member] });
  return repo;
}

interface SingleDiffParams {
  member: RepoMember;
  scope: DiffScope;
  filePath: string;
  oldPath?: string;
  signal?: AbortSignal;
}

async function readSingleFileDiff(params: SingleDiffParams, limit?: PatchLimit) {
  const { member, scope, filePath, oldPath, signal } = params;
  const repo = member.checkoutPath;
  assertSafeRepoPath(repo, filePath);
  if (oldPath) assertSafeRepoPath(repo, oldPath);
  const branch = await tryRunGit(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const { diffTarget } = await getDiffTargetForScope(
    repo,
    scope,
    (branch || member.branch || 'HEAD').trim(),
  );
  signal?.throwIfAborted();

  const paths = oldPath && oldPath !== filePath ? [oldPath, filePath] : [filePath];
  const [stats, untrackedPaths] = await Promise.all([
    trackedStats(repo, diffTarget, paths),
    runGit(repo, ['ls-files', '--others', '--exclude-standard', '-z', '--', filePath]),
  ]);
  let tracked = stats.find((stat) => stat.path === filePath);
  if (tracked?.status === 'added' || tracked?.oldPath) {
    // A path-filtered rename search can miss a source or pair a different one.
    const names = await runGit(repo, [...diffArgs(diffTarget, '--name-status', '-z'), '--']);
    const original = parseNameStatusZ(names).get(filePath);
    if (original && original.oldPath !== tracked.oldPath) {
      const exactPaths = original.oldPath ? [original.oldPath, filePath] : [filePath];
      tracked = (await trackedStats(repo, diffTarget, exactPaths)).find(
        (stat) => stat.path === filePath,
      );
    }
  }
  // Check containment even if Git excluded the path (for example under a symbolic directory).
  const disk =
    !tracked || untrackedPaths.split('\0').includes(filePath)
      ? await diffConcurrency.run(() => inspectRepoDiskEntry(repo, filePath))
      : undefined;
  const untracked =
    untrackedPaths.split('\0').includes(filePath) &&
    (disk?.kind === 'file' || disk?.kind === 'symlink')
      ? disk
      : undefined;
  if (!tracked && !untracked) return null;

  return readFileDiff(repo, diffTarget, { path: filePath, tracked, untracked }, limit, signal);
}

export async function getCurrentFileFingerprint(params: SingleDiffParams): Promise<string | null> {
  return (await readSingleFileDiff(params))?.fingerprint ?? null;
}

export async function getSingleFileDiff(params: SingleDiffParams): Promise<FileDiffResponse> {
  const { member, filePath } = params;
  const diff = await readSingleFileDiff(params, MAX_DETAIL_PATCH);
  if (!diff) throw new Error('File not found or unreadable in repository: ' + filePath);
  const { fingerprint, isBinary, rawPatch } = diff;
  return {
    fileId: `${member.id}:${filePath}`,
    repoId: member.id,
    path: filePath,
    fingerprint,
    isBinary,
    rawPatch,
    patchLoaded: rawPatch !== undefined,
    lazyReason: isBinary ? 'binary' : rawPatch === undefined ? 'large' : undefined,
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
    const diskEntry = await readSafeRepoDiskEntry(repoPath, filePath, MAX_FILE_CONTENT_BYTES);
    if (diskEntry.kind !== 'file' && diskEntry.kind !== 'symlink') {
      return {
        repoId: member.id,
        path: filePath,
        side,
        totalLines: 0,
        truncated: false,
        available: diskEntry.kind === 'missing',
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
        available: false,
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
      available: false,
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
      available: false,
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
