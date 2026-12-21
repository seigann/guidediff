import { categorizeFilePath } from '../shared/diffParser.js';
import {
  type CommentSide,
  type CommitDiffResponse,
  type CommitFileContentResponse,
  type CommitFileSummary,
  type CommitSummary,
  commitFileId,
  type DiffFileSummary,
  type FileDiffResponse,
  type RepoCommitHistory,
  type RepoMember,
  type WorkspaceCommitsResponse,
} from '../shared/types.js';
import { computeCanonicalFileFingerprint, type PatchLimit } from './canonicalDiff.js';
import {
  EMPTY_TREE_SHA,
  getDiffTargetForScope,
  isBinaryBuffer,
  LARGE_DIFF_LINE_THRESHOLD,
  MAX_DETAIL_PATCH,
  MAX_EAGER_FILES,
  MAX_EAGER_TOTAL_BYTES,
  MAX_EAGER_TOTAL_LINES,
  MAX_FILE_CONTENT_BYTES,
  MAX_FILE_CONTENT_LINES,
  mapGitStatusCode,
  parseNumstatZ,
  withGitOutput,
} from './gitDiff.js';
import {
  boundGitOutput,
  collectGitOutput,
  type GitByteBudget,
  GitOutputLimit,
} from './gitOutput.js';

const MiB = 1024 * 1024;
const REPO_LIMIT = 100;
const WORKSPACE_LIMIT = 200;
const FILE_LIMIT = 200;
const MAX_FIELD = 16 * 1024;
const DIFF_OPTIONS = ['--no-ext-diff', '--no-textconv', '--ignore-submodules=none', '-M'];

export const COMMIT_OID = /^[0-9a-f]{40}$/;

export class CommitUnavailable extends Error {
  constructor(
    readonly reason:
      | 'not-in-ahead-range'
      | 'truncated-window'
      | 'shallow-boundary'
      | 'file-not-found',
  ) {
    super(reason);
  }
}

function nulFields(onField: (field: string) => void): (chunk: Buffer) => void {
  let tail = Buffer.alloc(0);
  return (chunk) => {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(0, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      if (tail.length + part.length > MAX_FIELD) throw new GitOutputLimit();
      if (end === -1) {
        tail = Buffer.concat([tail, part]);
        break;
      }
      onField(tail.length ? Buffer.concat([tail, part]).toString('utf8') : part.toString('utf8'));
      tail = Buffer.alloc(0);
      start = end + 1;
    }
  };
}

function parseHistory(
  repoId: string,
  commits: CommitSummary[],
  rootCandidates: CommitSummary[],
): {
  feed: (chunk: Buffer) => void;
  finish: () => void;
} {
  let phase: 'record' | 'sha' | 'time' | 'parents' | 'subject' | 'path' | 'destination' = 'record';
  let commit: CommitSummary | undefined;
  let status: CommitFileSummary['status'] = 'modified';
  let oldPath: string | undefined;

  const finish = () => {
    if (commit) commits.push(commit);
    commit = undefined;
  };

  const addFile = (path: string) => {
    if (!commit) throw new Error('Missing Git commit header');
    if (commit.files.length < FILE_LIMIT) commit.files.push({ path, oldPath, status });
    else commit.filesTruncated = true;
    oldPath = undefined;
    phase = 'record';
  };

  return {
    finish,
    feed: nulFields((field) => {
      switch (phase) {
        case 'record':
          if (field === '') {
            finish();
            phase = 'sha';
          } else {
            status = mapGitStatusCode(field.trimStart());
            phase = 'path';
          }
          break;
        case 'sha':
          if (!COMMIT_OID.test(field)) throw new Error('Invalid Git commit header');
          commit = {
            sha: field,
            repoId,
            committedAtMs: 0,
            subject: '',
            files: [],
            filesTruncated: false,
          };
          phase = 'time';
          break;
        case 'time':
          if (commit) {
            const timestamp = Number(field) * 1000;
            if (Number.isFinite(timestamp) && Math.abs(timestamp) <= 8.64e15)
              commit.committedAtMs = timestamp;
          }
          phase = 'parents';
          break;
        case 'parents':
          if (!field && commit) rootCandidates.push(commit);
          phase = 'subject';
          break;
        case 'subject':
          if (commit) commit.subject = field;
          phase = 'record';
          break;
        case 'path':
          if (status === 'renamed' || status === 'copied') {
            oldPath = field;
            phase = 'destination';
          } else {
            addFile(field);
          }
          break;
        case 'destination':
          addFile(field);
          break;
      }
    }),
  };
}

function historyRange(result: RepoCommitHistory): string | null {
  return result.baseStatus === 'available' && result.mergeBase !== result.headOid
    ? `${result.mergeBase}..${result.headOid}`
    : null;
}

async function resolveHistory(
  member: RepoMember,
  signal: AbortSignal,
  budget?: GitByteBudget,
): Promise<RepoCommitHistory> {
  const repo = member.checkoutPath;
  const branch = (
    await collectGitOutput(
      repo,
      ['symbolic-ref', '-q', '--short', 'HEAD'],
      signal,
      budget ?? MAX_FIELD,
    ).catch((error: unknown) => {
      signal.throwIfAborted();
      if (error instanceof GitOutputLimit) throw error;
      return Buffer.from('HEAD');
    })
  )
    .toString()
    .trim();
  const { headOid, baseRef, mergeBase, mergedIntoBase } = await getDiffTargetForScope(
    repo,
    'branch',
    branch,
    signal,
    async (args) => {
      try {
        return (await collectGitOutput(repo, args, signal, budget ?? 4 * MiB)).toString('utf8');
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof GitOutputLimit) throw error;
        return null;
      }
    },
  );
  return {
    repoId: member.id,
    repoName: member.displayName,
    headOid,
    baseRef,
    mergeBase,
    mergedIntoBase,
    baseStatus: !headOid ? 'empty' : baseRef && mergeBase ? 'available' : 'unavailable',
    truncated: false,
    incomplete: false,
    commits: [],
  };
}

function firstParent(rawCommit: Buffer): string | undefined {
  const header = rawCommit.toString('utf8').split('\n\n', 1)[0];
  return /^parent ([0-9a-f]{40})$/m.exec(header)?.[1];
}

async function isMissingParent(
  git: (args: string[]) => Promise<Buffer>,
  parent: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    await git(['cat-file', '-e', `${parent}^{commit}`]);
    return false;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof GitOutputLimit) throw error;
    return true;
  }
}

export async function listWorkspaceCommits(
  members: RepoMember[],
  disconnect: AbortSignal,
): Promise<WorkspaceCommitsResponse> {
  const signal = AbortSignal.any([disconnect, AbortSignal.timeout(8000)]);
  const budget: GitByteBudget = { remaining: 4 * MiB };
  const limited = new AbortController();
  const scanSignal = AbortSignal.any([signal, limited.signal]);
  const repos = await Promise.all(
    members.map(async (member): Promise<RepoCommitHistory> => {
      let history: RepoCommitHistory = {
        repoId: member.id,
        repoName: member.displayName,
        headOid: null,
        baseRef: null,
        mergeBase: null,
        mergedIntoBase: false,
        baseStatus: 'unavailable',
        truncated: false,
        incomplete: false,
        commits: [],
      };
      const rootCandidates: CommitSummary[] = [];
      try {
        history = await resolveHistory(member, scanSignal, budget);
        const range = historyRange(history);
        if (!range) return history;
        const parser = parseHistory(member.id, history.commits, rootCandidates);
        await withGitOutput(
          member.checkoutPath,
          [
            'log',
            '--first-parent',
            '--diff-merges=first-parent',
            '--no-notes',
            '--no-show-signature',
            '--no-decorate',
            '--root',
            ...DIFF_OPTIONS,
            '-z',
            '-n',
            String(REPO_LIMIT + 1),
            '--format=%x00%H%x00%ct%x00%P%x00%s',
            '--name-status',
            range,
            '--',
          ],
          async (output) => {
            for await (const chunk of boundGitOutput(output, budget)) parser.feed(chunk);
          },
          scanSignal,
          true,
        );
        parser.finish();
        const git = (args: string[]) =>
          collectGitOutput(member.checkoutPath, args, scanSignal, budget);
        while (rootCandidates.length) {
          const entry = rootCandidates[0];
          const parent = firstParent(await git(['cat-file', '-p', entry.sha]));
          if (parent) {
            entry.files = [];
            entry.shallowBoundary = await isMissingParent(git, parent, scanSignal);
            entry.filesTruncated = !entry.shallowBoundary;
          }
          rootCandidates.shift();
        }
      } catch (error) {
        disconnect.throwIfAborted();
        if (budget.remaining < 0) limited.abort(new GitOutputLimit());
        for (const entry of rootCandidates) {
          entry.files = [];
          entry.filesTruncated = true;
        }
        history.incomplete = true;
        history.truncated = error instanceof GitOutputLimit || scanSignal.aborted;
      }
      if (history.commits.length > REPO_LIMIT) {
        history.commits.length = REPO_LIMIT;
        history.truncated = true;
      }
      return history;
    }),
  );
  const sorted = repos
    .flatMap((repo) => repo.commits)
    .sort((a, b) => b.committedAtMs - a.committedAtMs);
  const allowed = new Set(sorted.slice(0, WORKSPACE_LIMIT));
  for (const repo of repos) {
    const visible = repo.commits.filter((commit) => allowed.has(commit));
    repo.truncated ||= visible.length !== repo.commits.length;
    repo.commits = visible;
  }
  return {
    repos,
    truncated: repos.some((repo) => repo.truncated),
    incomplete: repos.some((repo) => repo.incomplete),
  };
}

interface CommitEntry extends CommitFileSummary {
  oldMode: string;
  newMode: string;
  oldOid: string;
  newOid: string;
}

async function authorizeCommit(
  member: RepoMember,
  sha: string,
  signal: AbortSignal,
): Promise<void> {
  const history = await resolveHistory(member, signal);
  const range = historyRange(history);
  if (!range || !COMMIT_OID.test(sha)) throw new CommitUnavailable('not-in-ahead-range');
  const found = new Error('Commit is on first-parent history');
  let oidBuffer = '';
  try {
    await withGitOutput(
      member.checkoutPath,
      ['rev-list', '--first-parent', range, '--'],
      async (output) => {
        for await (const chunk of boundGitOutput(output, { remaining: 4 * MiB })) {
          oidBuffer += chunk.toString('ascii');
          const lines = oidBuffer.split('\n');
          oidBuffer = lines.pop() ?? '';
          if (lines.includes(sha)) throw found;
        }
      },
      signal,
      true,
    );
  } catch (error) {
    if (error === found) return;
    if (error instanceof GitOutputLimit) throw new CommitUnavailable('truncated-window');
    throw error;
  }
  throw new CommitUnavailable('not-in-ahead-range');
}

async function commitEntries(member: RepoMember, sha: string, signal: AbortSignal) {
  await authorizeCommit(member, sha, signal);
  const git = (args: string[], bytes = 4 * MiB) =>
    collectGitOutput(member.checkoutPath, args, signal, bytes);
  const parentOid = firstParent(await git(['cat-file', '-p', sha]));
  if (parentOid && (await isMissingParent(git, parentOid, signal))) {
    throw new CommitUnavailable('shallow-boundary');
  }
  const parent = parentOid ?? EMPTY_TREE_SHA;
  const entries = parseRawEntries(
    (
      await git([
        'diff-tree',
        '--raw',
        '--no-abbrev',
        '--no-commit-id',
        '-r',
        '-z',
        ...DIFF_OPTIONS,
        parent,
        sha,
        '--',
      ])
    ).toString('utf8'),
  );
  return { git, parent, entries, signal };
}

function parseRawEntries(raw: string): Map<string, CommitEntry> {
  const tokens = raw.split('\0');
  const entries = new Map<string, CommitEntry>();
  for (let i = 0; i < tokens.length - 1; ) {
    const [oldMode, newMode, oldOid, newOid, code] = tokens[i++].slice(1).split(' ');
    const status = mapGitStatusCode(code);
    const oldPath = status === 'renamed' || status === 'copied' ? tokens[i++] : undefined;
    const path = tokens[i++];
    if (!path || entries.has(path)) throw new Error('Ambiguous commit path');
    entries.set(path, { path, oldPath, status, oldOid, newOid, oldMode, newMode });
  }
  return entries;
}

async function entryPatch(
  member: RepoMember,
  sha: string,
  snapshot: Awaited<ReturnType<typeof commitEntries>>,
  entry: CommitEntry,
  limit: PatchLimit,
): Promise<FileDiffResponse> {
  const paths = entry.oldPath ? [entry.oldPath, entry.path] : [entry.path];
  const identity = [
    entry.path,
    entry.oldPath ?? null,
    entry.status,
    entry.oldMode,
    entry.newMode,
    entry.oldOid,
    entry.newOid,
  ];
  const args = [
    'diff',
    '--no-color',
    '--no-relative',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--submodule=short',
    '--full-index',
    ...DIFF_OPTIONS,
  ];
  const treeArgs = [snapshot.parent, sha, '--', ...paths];
  const hasPathOverlap = [...snapshot.entries.values()].some(
    (other) =>
      other !== entry &&
      paths.some(
        (selected) =>
          other.path.startsWith(selected + '/') || other.oldPath?.startsWith(selected + '/'),
      ),
  );
  let result: Awaited<ReturnType<typeof computeCanonicalFileFingerprint>>;
  if (hasPathOverlap) {
    // Literal pathspecs still match directories. Pair Git's raw paths with its patch
    // records before selecting one from a file-to-directory replacement.
    const combined = (
      await snapshot.git(
        [...args, '--patch-with-raw', '--no-abbrev', '-z', ...treeArgs],
        limit.bytes,
      )
    ).toString('utf8');
    const boundary = combined.indexOf('\0\0');
    if (boundary < 0) throw new CommitUnavailable('file-not-found');
    const selected = [...parseRawEntries(combined.slice(0, boundary + 1)).values()];
    const index = selected.findIndex(
      (file) =>
        file.path === entry.path &&
        file.oldPath === entry.oldPath &&
        file.oldOid === entry.oldOid &&
        file.newOid === entry.newOid,
    );
    const groups: string[][] = [];
    for (const patch of combined.slice(boundary + 2).split(/(?=^diff --git )/m)) {
      const group = groups.at(-1);
      if (group && group[0].split('\n', 1)[0] === patch.split('\n', 1)[0]) group.push(patch);
      else groups.push([patch]);
    }
    if (index < 0 || selected.length !== groups.length)
      throw new CommitUnavailable('file-not-found');
    const bytes = Buffer.from(groups[index].join(''), 'utf8');
    result = await computeCanonicalFileFingerprint(
      (async function* () {
        yield bytes;
      })(),
      identity,
      { binary: false, patch: true, limit },
    );
  } else {
    result = await withGitOutput(
      member.checkoutPath,
      [...args, ...treeArgs],
      (output) =>
        computeCanonicalFileFingerprint(
          boundGitOutput(output, { remaining: limit.bytes }),
          identity,
          { binary: false, patch: true, limit },
        ),
      snapshot.signal,
      true,
    );
  }
  const rawPatch = result.text;
  const isBinary = /^Binary files .* differ$/m.test(rawPatch ?? '');
  return {
    fileId: commitFileId(member.id, sha, entry.path),
    repoId: member.id,
    path: entry.path,
    fingerprint: result.fingerprint,
    isBinary,
    rawPatch: isBinary ? undefined : rawPatch,
    patchLoaded: !isBinary && rawPatch !== undefined,
    lazyReason: isBinary ? 'binary' : rawPatch === undefined ? 'large' : undefined,
  };
}

function exactEntry(entries: Map<string, CommitEntry>, path: string): CommitEntry {
  const entry = entries.get(path);
  if (!entry) throw new CommitUnavailable('file-not-found');
  return entry;
}

export async function getCommitDiff(
  member: RepoMember,
  sha: string,
  isMultiRepo: boolean,
  signal: AbortSignal,
): Promise<CommitDiffResponse> {
  const snapshot = await commitEntries(member, sha, signal);
  const meta = (
    await snapshot.git([
      'show',
      '-s',
      '--no-notes',
      '--no-show-signature',
      '--format=%ct%x00%s%x00%b',
      sha,
      '--',
    ])
  ).toString('utf8');
  const [time, subject, body] = meta.split('\0');
  const statusMap = new Map([...snapshot.entries].map(([path, entry]) => [path, entry]));
  const stats = parseNumstatZ(
    (
      await snapshot.git([
        'diff-tree',
        '--numstat',
        '--no-commit-id',
        '-r',
        '-z',
        ...DIFF_OPTIONS,
        snapshot.parent,
        sha,
        '--',
      ])
    ).toString('utf8'),
    statusMap,
  );
  const statsByPath = new Map(stats.map((stat) => [stat.path, stat]));
  let eagerFiles = MAX_EAGER_FILES;
  let eagerLines = MAX_EAGER_TOTAL_LINES;
  let eagerBytes = MAX_EAGER_TOTAL_BYTES;
  const files: DiffFileSummary[] = [];
  for (const entry of snapshot.entries.values()) {
    const { path, oldPath, status, oldOid, newOid } = entry;
    const { additions = 0, deletions = 0, isBinary = false } = statsByPath.get(path) ?? {};
    const category = categorizeFilePath(path);
    const lines = additions + deletions;
    let lazyReason: DiffFileSummary['lazyReason'] = isBinary
      ? 'binary'
      : category === 'generated'
        ? 'generated'
        : lines > LARGE_DIFF_LINE_THRESHOLD
          ? 'large'
          : undefined;
    let patch: FileDiffResponse | undefined;
    if (!lazyReason) {
      if (eagerFiles && lines <= eagerLines && eagerBytes > 0) {
        eagerFiles -= 1;

        try {
          patch = await entryPatch(member, sha, snapshot, entry, {
            bytes: eagerBytes,
            lines: eagerLines,
          });
          eagerBytes -= Buffer.byteLength(patch.rawPatch ?? '');
          eagerLines -= patch.rawPatch?.match(/\n/g)?.length ?? 0;
        } catch (error) {
          if (!(error instanceof GitOutputLimit)) throw error;
          eagerBytes = 0;
        }
      }
      if (!patch?.patchLoaded) lazyReason = patch?.lazyReason ?? 'budget';
    }
    files.push({
      id: commitFileId(member.id, sha, path),
      repoId: member.id,
      repoName: member.displayName,
      path,
      oldPath,
      status,
      category,
      prefixedPath: isMultiRepo ? `${member.displayName}/${path}` : path,
      additions,
      deletions,
      isBinary,
      fingerprint: patch?.fingerprint ?? `${oldOid}:${newOid}`,
      viewedStatus: 'unviewed',
      patchLoaded: patch?.patchLoaded ?? false,
      lazyReason,
      rawPatch: patch?.rawPatch,
    });
  }
  return {
    sha,
    repoId: member.id,
    committedAtMs: Number(time) * 1000,
    subject,
    body: body.trimEnd(),
    files,
  };
}

export async function getCommitFileDiff(
  member: RepoMember,
  sha: string,
  path: string,
  signal: AbortSignal,
): Promise<FileDiffResponse> {
  const snapshot = await commitEntries(member, sha, signal);
  return entryPatch(member, sha, snapshot, exactEntry(snapshot.entries, path), MAX_DETAIL_PATCH);
}

export async function getCommitFileContent(
  member: RepoMember,
  sha: string,
  path: string,
  side: CommentSide,
  signal: AbortSignal,
): Promise<CommitFileContentResponse> {
  const snapshot = await commitEntries(member, sha, signal);
  const entry = exactEntry(snapshot.entries, path);
  const [mode, oid] =
    side === 'old' ? [entry.oldMode, entry.oldOid] : [entry.newMode, entry.newOid];
  if (mode === '160000') return { available: false, reason: 'submodule' };
  if (/^0+$/.test(oid)) return { available: false, reason: 'missing' };
  let blob: Buffer;
  try {
    blob = await snapshot.git(['cat-file', 'blob', oid], MAX_FILE_CONTENT_BYTES);
  } catch (error) {
    if (error instanceof GitOutputLimit) return { available: false, reason: 'limit' };
    throw error;
  }
  if (isBinaryBuffer(blob) || blob.includes(0)) return { available: false, reason: 'binary' };
  const lines = blob
    .toString('utf8')
    .replace(/\r\n/g, '\n')
    .split('\n', MAX_FILE_CONTENT_LINES + 1);
  if (lines.length > MAX_FILE_CONTENT_LINES) return { available: false, reason: 'limit' };
  return {
    available: true,
    repoId: member.id,
    path,
    side,
    lines,
    totalLines: lines.length,
    truncated: false,
  };
}
