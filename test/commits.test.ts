import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCommitDiff, listWorkspaceCommits } from '../src/server/commits.js';
import { diffConcurrency } from '../src/server/diffConcurrency.js';
import { getRepoDiffSummary } from '../src/server/gitDiff.js';
import { startReviewServer } from '../src/server/index.js';
import type {
  CommitDiffResponse,
  RepoMember,
  WorkspaceCommitsResponse,
} from '../src/shared/types.js';

const run = promisify(execFile);
const tempDirs: string[] = [];
const signal = new AbortController().signal;

async function directory() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'guidediff-commits-'));
  tempDirs.push(dir);
  return dir;
}

async function git(repo: string, ...args: string[]) {
  const { stdout } = await run('git', ['--literal-pathspecs', '-C', repo, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  return stdout.trimEnd();
}

function member(repo: string): RepoMember {
  const id = path.basename(repo);
  return { id, displayName: id, checkoutPath: repo, relativePath: id };
}

async function repoWithBase() {
  const repo = await directory();
  await git(repo, 'init', '-b', 'main');
  await fs.writeFile(path.join(repo, 'base.txt'), 'base\n');
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-m', 'base');
  await git(repo, 'switch', '-c', 'feature');
  return repo;
}

async function commitFile(repo: string, name: string, contents: string | Buffer, subject: string) {
  await fs.writeFile(path.join(repo, name), contents);
  await git(repo, 'add', '--', name);
  await git(repo, 'commit', '-m', subject);
  return git(repo, 'rev-parse', 'HEAD');
}

async function serve(repo: string) {
  const server = await startReviewServer({
    port: 0,
    stateDir: await directory(),
    isOrcaAvailableFn: () => false,
  });
  const api = (route: string, query: Record<string, string> = {}) =>
    fetch(`${server.url}/api/${route}?${new URLSearchParams({ ws: repo, ...query })}`);
  return { api, server };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('first-parent commit review', () => {
  it('matches merge ^1 and the review count, excludes side-only commits and supports detached HEAD', async () => {
    const repo = await repoWithBase();
    const branch = await commitFile(repo, 'base.txt', 'feature\n', 'first');
    await git(repo, 'switch', '-c', 'side', 'main');
    const side = await commitFile(repo, 'side.txt', 'side\n', 'side only');
    await git(repo, 'switch', 'feature');
    await git(repo, 'merge', '--no-ff', '-m', 'merge side', 'side');
    const merge = await git(repo, 'rev-parse', 'HEAD');
    await git(repo, 'switch', '--detach');
    const { api, server } = await serve(repo);
    try {
      const result: WorkspaceCommitsResponse = await (await api('commits')).json();
      const [history] = result.repos;
      expect(history).toMatchObject({
        headOid: merge,
        baseRef: 'main',
        baseStatus: 'available',
        incomplete: false,
      });
      expect(history.commits.map((commit) => commit.sha)).toEqual([merge, branch]);
      expect(history.commits[0].files).toEqual([{ path: 'side.txt', status: 'added' }]);
      expect(history.commits[0].committedAtMs).toBe(
        Number(await git(repo, 'show', '-s', '--format=%ct', merge)) * 1000,
      );
      const repoId = history.repoId;
      const detail: CommitDiffResponse = await (
        await api('commit-diff', { repoId, sha: merge })
      ).json();
      expect(detail.files.map((file) => file.path)).toEqual(['side.txt']);
      expect(detail.files[0].id).toBe(`commit:${repoId}:${merge}:side.txt`);
      const review = await getRepoDiffSummary({
        member: member(repo),
        scope: 'branch',
        isMultiRepo: false,
        viewedMap: {},
      });
      expect(review.committedCount).toBe(history.commits.length);
      expect((await api('commit-diff', { repoId, sha: side })).status).toBe(404);
      expect((await api('commit-diff', { repoId, sha: side.slice(0, 7) })).status).toBe(400);
      await git(repo, 'tag', 'allowed', merge);
      expect((await api('commit-diff', { repoId, sha: 'allowed' })).status).toBe(400);
      expect((await api('commit-diff', { repoId: 'elsewhere', sha: merge })).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('shows the real root with log.showRoot=false and labels a shallow parent boundary', async () => {
    const repo = await repoWithBase();
    await git(repo, 'switch', '--orphan', 'independent');
    const root = await commitFile(repo, 'root.txt', 'root\n', 'real root');
    const middle = await commitFile(repo, 'later.txt', 'later\n', 'middle');
    await git(repo, 'merge', '--no-ff', '--allow-unrelated-histories', '-m', 'join roots', 'main');
    await git(repo, 'config', 'log.showRoot', 'false');
    const full = await listWorkspaceCommits([member(repo)], signal);
    expect(full.repos[0].commits.find((entry) => entry.sha === root)?.files).toEqual([
      { path: 'root.txt', status: 'added', oldPath: undefined },
    ]);
    expect((await getCommitDiff(member(repo), root, false, signal)).files[0].status).toBe('added');
    const shallow = await directory();
    await git(shallow, 'clone', '--depth', '2', '--branch', 'independent', `file://${repo}`, '.');
    await git(shallow, 'branch', 'main', 'HEAD^2');
    const { api, server } = await serve(shallow);
    try {
      const response: WorkspaceCommitsResponse = await (await api('commits')).json();
      const [history] = response.repos;
      expect(history.commits.find((commit) => commit.sha === middle)).toMatchObject({
        shallowBoundary: true,
        files: [],
      });
      const detail = await api('commit-diff', { repoId: history.repoId, sha: middle });
      expect(detail.status).toBe(409);
      expect(await detail.json()).toMatchObject({
        shallowBoundary: true,
        reason: 'shallow-boundary',
      });
    } finally {
      await server.close();
    }
  });

  it('preserves ahead history with zero net diff and recovers the fork after a merge into main', async () => {
    const repo = await repoWithBase();
    const base = await git(repo, 'rev-parse', 'main');
    await commitFile(repo, 'base.txt', 'feature\n', 'change');
    await commitFile(repo, 'base.txt', 'base\n', 'unwind');
    await git(repo, 'commit', '--allow-empty', '-m', 'empty commit');
    expect(
      (await listWorkspaceCommits([member(repo)], signal)).repos[0].commits.map(
        (commit) => commit.subject,
      ),
    ).toEqual(['empty commit', 'unwind', 'change']);
    const review = await getRepoDiffSummary({
      member: member(repo),
      scope: 'branch',
      isMultiRepo: false,
      viewedMap: {},
    });
    expect(review.totalChangedFiles).toBe(0);
    expect(review.committedCount).toBe(3);
    await git(repo, 'switch', 'main');
    await git(repo, 'merge', '--no-ff', '-m', 'integrate', 'feature');
    await git(repo, 'switch', 'feature');
    expect((await listWorkspaceCommits([member(repo)], signal)).repos[0]).toMatchObject({
      mergedIntoBase: true,
      mergeBase: base,
      commits: expect.arrayContaining([expect.objectContaining({ subject: 'change' })]),
    });
  });

  it('does not treat an old first-parent ancestor as a merged feature branch', async () => {
    const repo = await repoWithBase();
    const feature = await commitFile(repo, 'base.txt', 'linear\n', 'intermediate ancestor');
    const tree = await git(repo, 'rev-parse', 'HEAD^{tree}');
    let tip = feature;
    for (let count = 0; count < 305; count++) {
      tip = await git(repo, 'commit-tree', tree, '-p', tip, '-m', `upstream ${count}`);
    }
    await git(repo, 'update-ref', 'refs/remotes/origin/main', tip);
    expect((await listWorkspaceCommits([member(repo)], signal)).repos[0]).toMatchObject({
      baseRef: 'origin/main',
      mergeBase: feature,
      mergedIntoBase: false,
      commits: [],
    });
  });

  it('distinguishes empty repos from detached commits with no comparison base', async () => {
    const repo = await directory();
    await git(repo, 'init', '-b', 'other');
    expect((await listWorkspaceCommits([member(repo)], signal)).repos[0]).toMatchObject({
      baseStatus: 'empty',
      commits: [],
    });
    await commitFile(repo, 'base.txt', 'base\n', 'first');
    await git(repo, 'switch', '--detach');
    expect((await listWorkspaceCommits([member(repo)], signal)).repos[0]).toMatchObject({
      baseStatus: 'unavailable',
      commits: [],
    });
  });

  it('uses exact Git paths and trusted blob sides for rename, binary, symlink and submodule', async () => {
    const repo = await repoWithBase();
    const former = ':old\t\n name.txt';
    const changed = ' weird\t\n path.txt ';
    await commitFile(repo, former, 'rename text\n', 'source');
    await git(repo, 'mv', '--', former, changed);
    await fs.symlink('/etc/hostname', path.join(repo, 'link'));
    await fs.writeFile(path.join(repo, 'binary'), Buffer.from([1, 0, 2]));
    await fs.writeFile(path.join(repo, 'huge'), 'x'.repeat(2 * 1024 * 1024 + 1));
    await fs.writeFile(path.join(repo, 'many-lines'), 'a\n'.repeat(20001));
    await git(repo, 'add', '.');
    const base = await git(repo, 'rev-parse', 'main');
    await git(repo, 'update-index', '--add', '--cacheinfo', `160000,${base},module`);
    await git(repo, 'commit', '-m', 'rename', '-m', 'the body');
    const sha = await git(repo, 'rev-parse', 'HEAD');
    await fs.writeFile(path.join(repo, changed), 'disk-only\n');
    const repoId = member(repo).id;
    const { api, server } = await serve(repo);
    try {
      const details: CommitDiffResponse = await (await api('commit-diff', { sha, repoId })).json();
      expect(details.body).toBe('the body');
      expect(details.files.find((file) => file.path === changed)).toMatchObject({
        status: 'renamed',
        oldPath: former,
      });
      const list: WorkspaceCommitsResponse = await (await api('commits')).json();
      expect(list.repos[0].commits[0]).not.toHaveProperty('body');
      const query = { sha, repoId, path: changed, oldPath: 'base.txt' };
      const patch = await (await api('commit-file-diff', query)).json();
      expect(patch.rawPatch).toContain('rename from');
      for (const side of ['old', 'new']) {
        const result = await (await api('commit-file-content', { ...query, side })).json();
        expect(result).toMatchObject({ available: true, lines: ['rename text', ''] });
      }
      for (const [file, reason] of [
        ['module', 'submodule'],
        ['binary', 'binary'],
        ['huge', 'limit'],
        ['many-lines', 'limit'],
      ]) {
        expect(
          await (await api('commit-file-content', { sha, repoId, path: file, side: 'new' })).json(),
        ).toEqual({ available: false, reason });
      }
      expect(
        await (await api('commit-file-content', { sha, repoId, path: 'link', side: 'new' })).json(),
      ).toMatchObject({ lines: ['/etc/hostname'] });
      expect(
        await (await api('commit-file-content', { sha, repoId, path: 'link', side: 'old' })).json(),
      ).toMatchObject({ available: false, reason: 'missing' });
      for (const file of ['.', '/', 'base.txt', changed.trim(), former]) {
        expect(
          (await api('commit-file-content', { sha, repoId, path: file, side: 'new' })).status,
        ).toBe(404);
      }
    } finally {
      await server.close();
    }
  });

  it('keeps file and directory replacement patches separate', async () => {
    const repo = await repoWithBase();
    await commitFile(repo, 'target', 'old file\n', 'original file');
    await fs.unlink(path.join(repo, 'target'));
    await fs.mkdir(path.join(repo, 'target'));
    await fs.writeFile(path.join(repo, 'target', 'child'), 'new directory child\n');
    await git(repo, 'add', '-A');
    await git(repo, 'commit', '-m', 'replace with a directory');
    const sha = await git(repo, 'rev-parse', 'HEAD');
    const { api, server } = await serve(repo);
    try {
      const repoId = member(repo).id;
      const removed = await api('commit-file-diff', { repoId, sha, path: 'target' });
      expect(removed.status).toBe(200);
      const removedPatch = (await removed.json()).rawPatch;
      expect(removedPatch).toContain('-old file');
      expect(removedPatch).not.toContain('new directory child');
      const child = await api('commit-file-diff', { repoId, sha, path: 'target/child' });
      expect(child.status).toBe(200);
      const childPatch = (await child.json()).rawPatch;
      expect(childPatch).toContain('+new directory child');
      expect(childPatch).not.toContain('old file');
    } finally {
      await server.close();
    }
  });

  it('caps each history and summary, then retains the newest 200 across repos', async () => {
    const repo = await repoWithBase();
    for (let count = 0; count < 201; count++) {
      await fs.writeFile(path.join(repo, `file-${count}`), 'test');
    }
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-m', 'many files');
    let parent = await git(repo, 'rev-parse', 'HEAD');
    const tree = await git(repo, 'rev-parse', 'HEAD^{tree}');
    for (let count = 0; count < 100; count++) {
      parent = await git(repo, 'commit-tree', tree, '-p', parent, '-m', `ahead ${count}`);
    }
    await git(repo, 'branch', 'ahead', parent);
    const summary = await listWorkspaceCommits([member(repo)], signal);
    expect(summary.repos[0].commits[0].files).toHaveLength(200);
    expect(summary.repos[0].commits[0].filesTruncated).toBe(true);
    const detail = await getCommitDiff(
      member(repo),
      summary.repos[0].commits[0].sha,
      false,
      signal,
    );
    expect(detail.files).toHaveLength(201);
    expect(detail.files.filter((entry) => entry.patchLoaded)).toHaveLength(40);
    await git(repo, 'switch', 'ahead');
    const clones = await Promise.all([directory(), directory()]);
    await Promise.all(
      clones.map(async (dir) => {
        await git(dir, 'clone', '--branch', 'ahead', repo, '.');
        await git(dir, 'branch', 'main', 'origin/main');
      }),
    );
    const result = await listWorkspaceCommits([repo, ...clones].map(member), signal);
    expect(result.truncated).toBe(true);
    expect(result.incomplete).toBe(false);
    expect(result.repos.flatMap((entry) => entry.commits)).toHaveLength(200);
    expect(result.repos.every((entry) => entry.commits.length <= 100)).toBe(true);
  });

  it('cancels queued commit work without starting a seventh task', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const active = Array.from({ length: 6 }, () => diffConcurrency.run(() => held, signal));
    const disconnect = new AbortController();
    const work = vi.fn(async () => {});
    const queued = diffConcurrency.run(work, disconnect.signal);
    try {
      disconnect.abort();
      await expect(queued).rejects.toThrow();
    } finally {
      release();
      await Promise.all(active);
    }
    expect(work).not.toHaveBeenCalled();
    await diffConcurrency.run(work, signal);
    expect(work).toHaveBeenCalledOnce();
  });

  it.each(['disconnect', 'field', 'bytes', 'timeout'] as const)(
    'reaps a Git subprocess after %s',
    async (mode) => {
      const repo = await repoWithBase();
      await commitFile(repo, 'added', 'added\n', 'ahead');
      const dir = await directory();
      const pidPath = path.join(dir, 'pid');
      const realGit = (await run('which', ['git'])).stdout.trim();
      const proxy = path.join(dir, 'git');
      await fs.writeFile(
        proxy,
        `#!/bin/sh
for arg; do
  if [ "$arg" = log ]; then
    exec "${process.execPath}" -e 'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); if (process.argv[2] === "field") process.stdout.write(Buffer.alloc(65536, 97)); if (process.argv[2] === "bytes") { const nul = String.fromCharCode(0); process.stdout.write([ "", "a".repeat(40), "1", "b".repeat(40), "subject", "" ].join(nul)); const block = ("M" + nul + "a".repeat(1020) + nul).repeat(64); for (let i = 0; i < 80; i++) process.stdout.write(block); } setInterval(() => {}, 1000)' "${pidPath}" "${mode}"
  fi
done
exec "${realGit}" "$@"
`,
        { mode: 0o755 },
      );
      vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
      const { server } = await serve(repo);
      try {
        const request = http.get(`${server.url}/api/commits?${new URLSearchParams({ ws: repo })}`);
        request.on('error', () => {});
        const response = new Promise<WorkspaceCommitsResponse>((resolve) => {
          request.on('response', async (res) => {
            const chunks: Buffer[] = [];
            for await (const chunk of res) chunks.push(chunk);
            resolve(JSON.parse(Buffer.concat(chunks).toString()));
          });
        });
        let pid = 0;
        await vi.waitFor(async () => {
          pid = Number(await fs.readFile(pidPath, 'utf8'));
          expect(pid).toBeGreaterThan(0);
        });
        if (mode === 'disconnect') request.destroy();
        else expect(await response).toMatchObject({ incomplete: true, truncated: true });
        await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
      } finally {
        await server.close();
      }
    },
    12000,
  );
});
