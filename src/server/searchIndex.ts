import { createHash } from 'node:crypto';
import { setMaxListeners } from 'node:events';
import { promises as fs } from 'node:fs';
import type {
  DiffScope,
  FileChangeStatus,
  RepoMember,
  WorkspaceTopology,
} from '../shared/types.js';
import { diffConcurrency } from './diffConcurrency.js';
import {
  assertSafeRepoPath,
  diffArgs,
  getDiffTargetForScope,
  mapGitStatusCode,
  runGit,
} from './gitDiff.js';

export interface SearchFile {
  id: string;
  member: RepoMember;
  target: string;
  path: string;
  oldPath?: string;
  status: FileChangeStatus;
  previousMode?: string;
  tracked: boolean;
  untracked: boolean;
}

interface IndexedFile {
  file: SearchFile;
  stamp: string;
}

interface SearchIndex {
  snapshotDigest: string;
  files: ReadonlyMap<string, SearchFile>;
}

const cache = new Map<string, SearchIndex>();
const inFlight = new Map<
  string,
  {
    promise: Promise<SearchIndex>;
    controller: AbortController;
    consumers: number;
  }
>();

async function scanMember(member: RepoMember, scope: DiffScope, signal: AbortSignal) {
  const repo = member.checkoutPath;
  const branch = await runGit(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], signal).catch(() => {
    signal.throwIfAborted();
    return member.branch ?? 'HEAD';
  });
  const { diffTarget } = await getDiffTargetForScope(repo, scope, branch.trim(), signal);
  const [raw, untracked] = await Promise.all([
    runGit(repo, [...diffArgs(diffTarget, '--raw', '--no-abbrev', '-z'), '--'], signal),
    runGit(repo, ['ls-files', '--others', '--exclude-standard', '-z', '--'], signal),
  ]);
  const entries = new Map<string, IndexedFile>();
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length && tokens[i]; ) {
    const metadata = tokens[i++];
    const previousMode = metadata.split(' ')[0].slice(1);
    const status = mapGitStatusCode(metadata.split(' ').at(-1) ?? '');
    const firstPath = tokens[i++];
    const oldPath = status === 'renamed' || status === 'copied' ? firstPath : undefined;
    const path = oldPath ? tokens[i++] : firstPath;
    const id = member.id + ':' + path;
    entries.set(path, {
      file: {
        id,
        member,
        target: diffTarget,
        path,
        oldPath,
        status,
        previousMode,
        tracked: true,
        untracked: false,
      },
      stamp: metadata,
    });
  }
  for (const path of untracked.split('\0').filter(Boolean)) {
    const entry = entries.get(path);
    if (entry) {
      entry.file.untracked = true;
      entry.file.status = 'modified';
    } else {
      entries.set(path, {
        file: {
          id: member.id + ':' + path,
          member,
          target: diffTarget,
          path,
          status: 'untracked',
          tracked: false,
          untracked: true,
        },
        stamp: '',
      });
    }
  }

  const files = [...entries.values()];
  // Use a small number of feeders so a large index does not queue every lstat at once.
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, files.length) }, async () => {
      for (let entry = files[next++]; entry; entry = files[next++]) {
        signal.throwIfAborted();
        const fullPath = assertSafeRepoPath(repo, entry.file.path);
        const stats = await diffConcurrency.run(
          () => fs.lstat(fullPath, { bigint: true }).catch(() => null),
          signal,
        );
        if (stats) {
          entry.stamp += [
            stats.dev,
            stats.ino,
            stats.mode,
            stats.size,
            stats.mtimeNs,
            stats.ctimeNs,
          ].join(':');
        } else {
          entry.stamp += ':missing';
        }
      }
    }),
  );
  return { id: member.id, repo, diffTarget, files };
}

async function scanIndex(topology: WorkspaceTopology, scope: DiffScope, signal: AbortSignal) {
  const repos = await Promise.all(
    topology.members.map(async (member) => {
      try {
        return await scanMember(member, scope, signal);
      } catch {
        signal.throwIfAborted();
        return { id: member.id, repo: member.checkoutPath, diffTarget: null, files: [] };
      }
    }),
  );
  repos.sort((a, b) => a.id.localeCompare(b.id) || a.repo.localeCompare(b.repo));
  const hash = createHash('sha256').update(JSON.stringify([topology.rootPath, scope]));
  const files = new Map<string, SearchFile>();
  const ambiguous = new Set<string>();
  for (const repo of repos) {
    hash.update(JSON.stringify([repo.id, repo.repo, repo.diffTarget]));
    repo.files.sort((a, b) => (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));
    for (const { file, stamp } of repo.files) {
      hash.update(JSON.stringify([file.id, file.oldPath, file.status, file.untracked, stamp]));
      if (files.has(file.id)) ambiguous.add(file.id);
      files.set(file.id, file);
    }
  }
  for (const id of ambiguous) files.delete(id);

  const snapshotDigest = hash.digest('hex');
  const existing = cache.get(snapshotDigest);
  cache.delete(snapshotDigest);
  const index = existing ?? { snapshotDigest, files };
  cache.set(snapshotDigest, index);
  if (cache.size > 8) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  return index;
}

export async function getSearchIndex(
  topology: WorkspaceTopology,
  scope: DiffScope,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const key = JSON.stringify([
    topology.rootPath,
    scope,
    topology.members.map((m) => [m.id, m.checkoutPath]),
  ]);
  let flight = inFlight.get(key);
  if (!flight || flight.controller.signal.aborted) {
    const controller = new AbortController();
    setMaxListeners(0, controller.signal);
    const promise = scanIndex(topology, scope, controller.signal).finally(() => {
      if (inFlight.get(key)?.controller === controller) inFlight.delete(key);
    });
    flight = { promise, controller, consumers: 0 };
    inFlight.set(key, flight);
  }
  flight.consumers += 1;
  const shared = flight;
  let abort: (() => void) | undefined;
  const canceled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([shared.promise, canceled]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    shared.consumers -= 1;
    if (!shared.consumers && signal.aborted) {
      shared.controller.abort(signal.reason);
      await shared.promise.catch(() => undefined);
    }
  }
}
