import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { getFileContent, getRepoDiffSummary, getSingleFileDiff } from '../src/server/gitDiff.js';
import { makeViewedKey, StateStore } from '../src/server/stateStore.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  return stdout.trim();
}

async function createSampleRepo(): Promise<string> {
  const repo = await makeTempDir('ord-git-repo-');
  await git(repo, ['init', '-b', 'main']);
  await fs.mkdir(path.join(repo, 'src'), { recursive: true });
  await fs.writeFile(
    path.join(repo, 'src', 'app.ts'),
    'export const version = 1;\nexport function greet() {\n  return "hi";\n}\n',
    'utf8',
  );
  await fs.writeFile(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8');
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '-m', 'initial commit']);

  // Create feature branch with 1 committed change + 1 uncommitted change + 1 untracked test file
  await git(repo, ['checkout', '-b', 'feat/review-test']);

  await fs.writeFile(
    path.join(repo, 'src', 'committed.ts'),
    'export const committed = true;\n',
    'utf8',
  );
  await git(repo, ['add', 'src/committed.ts']);
  await git(repo, ['commit', '-m', 'add committed file']);

  await fs.writeFile(
    path.join(repo, 'src', 'app.ts'),
    'export const version = 2;\nexport function greet() {\n  return "hello";\n}\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(repo, 'pnpm-lock.yaml'),
    'lockfileVersion: 9.0\nimporters:\n  .:\n    dependencies: {}\n',
    'utf8',
  );
  await fs.mkdir(path.join(repo, 'src', '__test__'), { recursive: true });
  await fs.writeFile(
    path.join(repo, 'src', '__test__', 'app.test.ts'),
    'import { version } from "../app";\nconsole.log(version);\n',
    'utf8',
  );

  return repo;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('gitDiff engine', () => {
  it('aggregates merge-base committed + uncommitted + untracked changes in branch scope without mutating repo', async () => {
    const repo = await createSampleRepo();
    const statusBefore = await git(repo, ['status', '--porcelain']);

    const branchSummary = await getRepoDiffSummary({
      member: {
        id: 'sample',
        displayName: 'sample',
        checkoutPath: repo,
        relativePath: 'sample',
      },
      isMultiRepo: true,
      scope: 'branch',
      viewedMap: {},
    });

    expect(branchSummary.currentBranch).toBe('feat/review-test');
    expect(branchSummary.baseRef).toBe('main');
    expect(branchSummary.committedCount).toBe(1);
    expect(branchSummary.uncommittedCount).toBe(3);

    const byPath = new Map(branchSummary.files.map((f) => [f.path, f]));
    expect(byPath.has('src/committed.ts')).toBe(true);
    expect(byPath.has('src/app.ts')).toBe(true);
    expect(byPath.has('src/__test__/app.test.ts')).toBe(true);
    expect(byPath.has('pnpm-lock.yaml')).toBe(true);

    expect(byPath.get('src/committed.ts')?.category).toBe('code');
    expect(byPath.get('src/committed.ts')?.patchLoaded).toBe(true);
    expect(byPath.get('src/__test__/app.test.ts')?.category).toBe('test');
    expect(byPath.get('src/__test__/app.test.ts')?.status).toBe('untracked');
    expect(byPath.get('pnpm-lock.yaml')?.category).toBe('generated');
    expect(byPath.get('pnpm-lock.yaml')?.patchLoaded).toBe(false);
    expect(byPath.get('pnpm-lock.yaml')?.lazyReason).toBe('generated');

    // Lazy load pnpm-lock.yaml on demand
    const lazyDiff = await getSingleFileDiff({
      member: {
        id: 'sample',
        displayName: 'sample',
        checkoutPath: repo,
        relativePath: 'sample',
      },
      scope: 'branch',
      filePath: 'pnpm-lock.yaml',
    });
    expect(lazyDiff.hunks.length).toBeGreaterThan(0);

    // Fetch full file content for in-page expansion (both new and old base revisions)
    const content = await getFileContent({
      member: {
        id: 'sample',
        displayName: 'sample',
        checkoutPath: repo,
        relativePath: 'sample',
      },
      scope: 'branch',
      filePath: 'src/app.ts',
      side: 'new',
    });
    expect(content.lines[0]).toBe('export const version = 2;');

    const oldContent = await getFileContent({
      member: {
        id: 'sample',
        displayName: 'sample',
        checkoutPath: repo,
        relativePath: 'sample',
      },
      scope: 'branch',
      filePath: 'src/app.ts',
      side: 'old',
    });
    expect(oldContent.lines[0]).toBe('export const version = 1;');

    // Missing base revision for newly added/untracked file returns empty gracefully (no throw)
    const missingOld = await getFileContent({
      member: {
        id: 'sample',
        displayName: 'sample',
        checkoutPath: repo,
        relativePath: 'sample',
      },
      scope: 'branch',
      filePath: 'src/__test__/app.test.ts',
      side: 'old',
    });
    expect(missingOld.lines).toEqual([]);
    expect(missingOld.totalLines).toBe(0);

    // Eager files carry rawPatch for @pierre/diffs rendering
    expect(byPath.get('src/app.ts')?.rawPatch).toContain('diff --git');
    expect(lazyDiff.rawPatch).toContain('diff --git');

    // Uncommitted scope only shows uncommitted + untracked (NOT src/committed.ts)
    const uncommittedSummary = await getRepoDiffSummary({
      member: {
        id: 'sample',
        displayName: 'sample',
        checkoutPath: repo,
        relativePath: 'sample',
      },
      isMultiRepo: true,
      scope: 'uncommitted',
      viewedMap: {},
    });
    const uncPaths = uncommittedSummary.files.map((f) => f.path);
    expect(uncPaths).not.toContain('src/committed.ts');
    expect(uncPaths).toContain('src/app.ts');
    expect(uncPaths).toContain('src/__test__/app.test.ts');

    // Strictly read-only verification
    const statusAfter = await git(repo, ['status', '--porcelain']);
    expect(statusAfter).toBe(statusBefore);
  });

  it('invalidates Viewed fingerprint and reports changed-since-viewed when file changes', async () => {
    const repo = await createSampleRepo();
    const stateDir = await makeTempDir('ord-state-');
    const store = new StateStore(stateDir);
    const member = {
      id: 'sample',
      displayName: 'sample',
      checkoutPath: repo,
      relativePath: '',
    };

    const first = await getRepoDiffSummary({
      member,
      isMultiRepo: false,
      scope: 'branch',
      viewedMap: {},
    });
    const appFile1 = first.files.find((f) => f.path === 'src/app.ts')!;
    expect(appFile1.viewedStatus).toBe('unviewed');

    // Mark viewed with current fingerprint
    await store.setViewed({
      workspacePath: repo,
      scope: 'branch',
      repoId: member.id,
      filePath: appFile1.path,
      fingerprint: appFile1.fingerprint,
      viewed: true,
    });

    const state1 = await store.getWorkspaceState(repo);
    expect(state1.viewed[makeViewedKey('branch', member.id, 'src/app.ts')]).toBeDefined();

    // Re-read with no modification -> viewed
    const second = await getRepoDiffSummary({
      member,
      isMultiRepo: false,
      scope: 'branch',
      viewedMap: state1.viewed,
    });
    expect(second.files.find((f) => f.path === 'src/app.ts')?.viewedStatus).toBe('viewed');

    // Modify file -> fingerprint changes -> changed-since-viewed
    await fs.writeFile(
      path.join(repo, 'src', 'app.ts'),
      'export const version = 3;\nexport function greet() {\n  return "hello again";\n}\n',
      'utf8',
    );
    const third = await getRepoDiffSummary({
      member,
      isMultiRepo: false,
      scope: 'branch',
      viewedMap: state1.viewed,
    });
    const appFile3 = third.files.find((f) => f.path === 'src/app.ts')!;
    expect(appFile3.fingerprint).not.toBe(appFile1.fingerprint);
    expect(appFile3.viewedStatus).toBe('changed-since-viewed');
  });

  it('recovers branch commits against local release when feature branch was already merged into origin/release', async () => {
    const repo = await makeTempDir('ord-git-merged-');
    await git(repo, ['init', '-b', 'release']);
    await fs.writeFile(path.join(repo, 'base.txt'), 'base\n', 'utf8');
    await git(repo, ['add', '.']);
    await git(repo, ['commit', '-m', 'base release']);

    // Feature branch adds 2 commits
    await git(repo, ['checkout', '-b', 'iter-feature']);
    await fs.writeFile(path.join(repo, 'f1.txt'), 'one\n', 'utf8');
    await git(repo, ['add', 'f1.txt']);
    await git(repo, ['commit', '-m', 'feat 1']);
    await fs.writeFile(path.join(repo, 'f2.txt'), 'two\n', 'utf8');
    await git(repo, ['add', 'f2.txt']);
    await git(repo, ['commit', '-m', 'feat 2']);

    // Simulate origin/release having merged iter-feature via a merge commit while local release stayed behind
    const featureSha = await git(repo, ['rev-parse', 'HEAD']);
    await git(repo, ['checkout', '-b', 'tmp-origin-release', 'release']);
    await git(repo, ['merge', '--no-ff', 'iter-feature', '-m', 'Merge PR']);
    const mergedSha = await git(repo, ['rev-parse', 'HEAD']);
    await git(repo, ['update-ref', 'refs/remotes/origin/release', mergedSha]);
    await git(repo, ['checkout', 'iter-feature']);
    await git(repo, ['branch', '-D', 'tmp-origin-release']);
    expect(await git(repo, ['rev-parse', 'HEAD'])).toBe(featureSha);

    const summary = await getRepoDiffSummary({
      member: {
        id: 'merged-repo',
        displayName: 'merged-repo',
        checkoutPath: repo,
        relativePath: 'merged-repo',
      },
      isMultiRepo: true,
      scope: 'branch',
      viewedMap: {},
    });

    expect(summary.baseRef).toBe('release');
    expect(summary.mergedIntoBase).toBe(true);
    expect(summary.committedCount).toBe(2);
    expect(summary.files.map((f) => f.path).sort()).toEqual(['f1.txt', 'f2.txt']);
  });

  it('never follows untracked symlinks or symlinked directories to read external files outside the repo', async () => {
    const repo = await createSampleRepo();
    const externalDir = await makeTempDir('ord-external-secret-');
    const secretText = 'EXTERNAL_SECRET_PAYLOAD_DO_NOT_LEAK_987654';
    const externalFile = path.join(externalDir, 'secret.txt');
    await fs.writeFile(externalFile, `${secretText}\n`, 'utf8');

    // Create an untracked symlink pointing to a file outside the repo
    await fs.symlink(externalFile, path.join(repo, 'leak-link.txt'));
    // Create an untracked symlinked directory pointing outside the repo
    await fs.symlink(externalDir, path.join(repo, 'outside-dir'));

    const member = {
      id: 'sample',
      displayName: 'sample',
      checkoutPath: repo,
      relativePath: 'sample',
    };

    const summary = await getRepoDiffSummary({
      member,
      isMultiRepo: false,
      scope: 'branch',
      viewedMap: {},
    });

    const serializedSummary = JSON.stringify(summary);
    expect(serializedSummary).not.toContain(secretText);

    const singleDiff = await getSingleFileDiff({
      member,
      scope: 'branch',
      filePath: 'leak-link.txt',
    });
    expect(JSON.stringify(singleDiff)).not.toContain(secretText);

    const content = await getFileContent({
      member,
      scope: 'branch',
      filePath: 'leak-link.txt',
      side: 'new',
    });
    expect(content.lines.join('\n')).not.toContain(secretText);

    await expect(
      getSingleFileDiff({
        member,
        scope: 'branch',
        filePath: 'outside-dir/secret.txt',
      }),
    ).rejects.toThrow(/Invalid path outside repository/);

    await expect(
      getFileContent({
        member,
        scope: 'branch',
        filePath: 'outside-dir/secret.txt',
        side: 'new',
      }),
    ).rejects.toThrow(/Invalid path outside repository/);
  });
});
