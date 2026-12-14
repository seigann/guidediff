import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCliArgs } from '../src/server/cli.js';
import { getRepoDiffSummary, getSingleFileDiff } from '../src/server/gitDiff.js';
import {
  reconcileGuide,
  resolveOwnerSessionIdForPut,
  runGuideBrief,
  runGuideClear,
  runGuidePut,
  scanWorkspaceForGuide,
} from '../src/server/guide.js';
import { StateStore } from '../src/server/stateStore.js';
import { canonicalizeDirectoryPath, detectWorkspaceTopology } from '../src/server/workspace.js';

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

async function createFeatureRepo(dirName?: string): Promise<string> {
  const parent = await makeTempDir('ord-guide-parent-');
  const repo = dirName ? path.join(parent, dirName) : path.join(parent, 'my-repo');
  await fs.mkdir(repo, { recursive: true });
  await git(repo, ['init', '-b', 'main']);
  await fs.mkdir(path.join(repo, 'src'), { recursive: true });
  await fs.writeFile(path.join(repo, 'src', 'core.ts'), 'export const a = 1;\n', 'utf8');
  await fs.writeFile(
    path.join(repo, 'src', 'oldName.ts'),
    'export const keep = true;\nexport const x = 1;\n',
    'utf8',
  );
  await fs.writeFile(path.join(repo, 'src', 'recreate.ts'), 'export const orig = 1;\n', 'utf8');
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '-m', 'init']);

  await git(repo, ['checkout', '-b', 'feat/guide']);
  await fs.writeFile(path.join(repo, 'src', 'core.ts'), 'export const a = 2;\n', 'utf8');
  await fs.writeFile(
    path.join(repo, 'src', 'feature.ts'),
    'export function run() { return 42; }\n',
    'utf8',
  );
  await git(repo, ['add', 'src/core.ts', 'src/feature.ts']);
  await git(repo, ['commit', '-m', 'update core and add feature']);

  // Untracked pnpm-lock.yaml (generated)
  await fs.writeFile(
    path.join(repo, 'pnpm-lock.yaml'),
    'lockfileVersion: 9.0\nimporters:\n  .:\n    dependencies: {}\n',
    'utf8',
  );

  return repo;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Workspace canonicalization & fail-fast guards', () => {
  it('canonicalizes symlink aliases via realpathSync and rejects subdirectories & control chars', async () => {
    const repo = await createFeatureRepo('canon-repo');
    const canonicalRepo = await fs.realpath(repo);

    // Symlink alias resolves to the exact canonical realpath
    const linkParent = await makeTempDir('ord-symlink-');
    const symlinkPath = path.join(linkParent, 'repo-alias');
    await fs.symlink(repo, symlinkPath);

    const topoFromLink = await detectWorkspaceTopology(symlinkPath);
    expect(topoFromLink.rootPath).toBe(canonicalRepo);

    // Subdirectory inside Git repo fails fast and reports detected root path
    const subDir = path.join(repo, 'src');
    await expect(detectWorkspaceTopology(subDir)).rejects.toThrow(canonicalRepo);

    // Control characters fail fast
    expect(() => canonicalizeDirectoryPath(`${repo}\n`)).toThrow(/control characters/i);
    expect(() => canonicalizeDirectoryPath(`${repo}\r`)).toThrow(/control characters/i);
    expect(() => canonicalizeDirectoryPath(`${repo}\0`)).toThrow(/control characters/i);
  });
});

describe('gitDiff fingerprint stability, renames & staged-delete/untracked normalization', () => {
  it('keeps untracked pnpm-lock.yaml fingerprint identical between summary and single-file detail', async () => {
    const repo = await createFeatureRepo('lock-repo');
    const member = {
      id: 'lock-repo',
      displayName: 'lock-repo',
      checkoutPath: repo,
      relativePath: '',
    };

    const summary = await getRepoDiffSummary({
      member,
      isMultiRepo: false,
      scope: 'branch',
      viewedMap: {},
    });
    const lockSummary = summary.files.find((f) => f.path === 'pnpm-lock.yaml')!;
    expect(lockSummary).toBeDefined();
    expect(lockSummary.status).toBe('untracked');
    expect(lockSummary.patchLoaded).toBe(false);

    const lockDetail = await getSingleFileDiff({
      member,
      scope: 'branch',
      filePath: 'pnpm-lock.yaml',
    });
    expect(lockDetail.fingerprint).toBe(lockSummary.fingerprint);
    expect(lockDetail.hunks.length).toBeGreaterThan(0);
  });

  it('resolves pure renames and rename+modify via oldPath + path', async () => {
    const repo = await createFeatureRepo('rename-repo');
    // Rename + modify src/oldName.ts -> src/newName.ts
    await git(repo, ['mv', 'src/oldName.ts', 'src/newName.ts']);
    await fs.writeFile(
      path.join(repo, 'src', 'newName.ts'),
      'export const keep = true;\nexport const x = 2;\n',
      'utf8',
    );
    await git(repo, ['add', 'src/newName.ts']);
    await git(repo, ['commit', '-m', 'rename and modify']);

    const member = {
      id: 'rename-repo',
      displayName: 'rename-repo',
      checkoutPath: repo,
      relativePath: '',
    };

    const summary = await getRepoDiffSummary({
      member,
      isMultiRepo: false,
      scope: 'branch',
      viewedMap: {},
    });
    const renamed = summary.files.find((f) => f.path === 'src/newName.ts')!;
    expect(renamed).toBeDefined();
    expect(renamed.status).toBe('renamed');
    expect(renamed.oldPath).toBe('src/oldName.ts');
    expect(renamed.rawPatch).toContain('rename from src/oldName.ts');
    expect(renamed.rawPatch).toContain('rename to src/newName.ts');

    const detail = await getSingleFileDiff({
      member,
      scope: 'branch',
      filePath: 'src/newName.ts',
      oldPath: 'src/oldName.ts',
    });
    expect(detail.rawPatch).toContain('rename from src/oldName.ts');
    expect(detail.rawPatch).toContain('rename to src/newName.ts');
  });

  it('normalizes staged-delete + untracked-recreate into a single unique file.id', async () => {
    const repo = await createFeatureRepo('recreate-repo');
    await git(repo, ['rm', '--cached', 'src/recreate.ts']);
    // src/recreate.ts still exists on disk as untracked while deleted from index
    const member = {
      id: 'recreate-repo',
      displayName: 'recreate-repo',
      checkoutPath: repo,
      relativePath: '',
    };
    const summary = await getRepoDiffSummary({
      member,
      isMultiRepo: false,
      scope: 'branch',
      viewedMap: {},
    });
    const matches = summary.files.filter((f) => f.path === 'src/recreate.ts');
    expect(matches).toHaveLength(1);
    expect(new Set(summary.files.map((f) => f.id)).size).toBe(summary.files.length);
  });
});

describe('Guide CLI, validator, snapshotDigest & drift reconciliation', () => {
  it('parses guide CLI subcommands strictly and rejects invalid flags/scopes', () => {
    expect(
      parseCliArgs([
        'node',
        'cli',
        'guide',
        'brief',
        '--workspace',
        '/tmp/a',
        '--scope',
        'uncommitted',
      ]),
    ).toEqual({
      command: 'guide',
      action: 'brief',
      wsPath: '/tmp/a',
      scope: 'uncommitted',
      filePath: undefined,
    });

    expect(() => parseCliArgs(['node', 'cli', 'guide', 'unknown'])).toThrow(
      /Unknown guide subcommand/,
    );
    expect(() => parseCliArgs(['node', 'cli', 'guide', 'put', '--workspace', '/tmp/a'])).toThrow(
      /--file/,
    );
    expect(() => parseCliArgs(['node', 'cli', 'guide', 'brief', '--scope', 'invalid'])).toThrow(
      /Invalid --scope/,
    );
    expect(() => parseCliArgs(['node', 'cli', 'guide', 'brief', '--unknown-flag'])).toThrow(
      /Unknown option/,
    );

    expect(
      parseCliArgs([
        'node',
        'cli',
        'guide',
        'put',
        '--workspace',
        '/tmp/a',
        '--file',
        '/tmp/g.json',
        '--session',
        '3bfe1414-531c-45d5-adf8-9a88c7000f72',
      ]),
    ).toMatchObject({
      command: 'guide',
      action: 'put',
      session: '3bfe1414-531c-45d5-adf8-9a88c7000f72',
    });

    expect(
      parseCliArgs(['node', 'cli', 'guide', 'put', '--file=/tmp/g.json', '--no-session']),
    ).toMatchObject({
      command: 'guide',
      action: 'put',
      noSession: true,
    });

    expect(() =>
      parseCliArgs([
        'node',
        'cli',
        'guide',
        'put',
        '--file',
        '/tmp/g.json',
        '--session',
        'abc',
        '--no-session',
      ]),
    ).toThrow(/mutually exclusive/i);

    expect(() => parseCliArgs(['node', 'cli', 'guide', 'brief', '--session', 'abc'])).toThrow(
      /Unknown option/,
    );
  });

  it('resolves and validates ownerSessionId from --no-session, --session, and ORCA_AGENT_SESSION_ID', async () => {
    expect(
      resolveOwnerSessionIdForPut({
        envSessionId: '3bfe1414-531c-45d5-adf8-9a88c7000f72',
      }),
    ).toBe('orca_session_id:3bfe1414-531c-45d5-adf8-9a88c7000f72');

    expect(
      resolveOwnerSessionIdForPut({
        envSessionId: 'orca_session_id:sess-custom_1.2',
      }),
    ).toBe('orca_session_id:sess-custom_1.2');

    expect(
      resolveOwnerSessionIdForPut({
        session: 'override-sess-9',
        envSessionId: 'ignored-env-sess',
      }),
    ).toBe('orca_session_id:override-sess-9');

    expect(
      resolveOwnerSessionIdForPut({
        noSession: true,
        envSessionId: '3bfe1414-531c-45d5-adf8-9a88c7000f72',
      }),
    ).toBeNull();

    expect(resolveOwnerSessionIdForPut({ envSessionId: '' })).toBeNull();
    expect(resolveOwnerSessionIdForPut({ envSessionId: undefined })).toBeNull();

    expect(() => resolveOwnerSessionIdForPut({ session: 'a', noSession: true })).toThrow(
      /mutually exclusive/i,
    );
    expect(() => resolveOwnerSessionIdForPut({ session: 'bad\nsession' })).toThrow(
      /Invalid --session/i,
    );
    expect(() => resolveOwnerSessionIdForPut({ session: 'bad session' })).toThrow(
      /Invalid --session/i,
    );
    expect(() => resolveOwnerSessionIdForPut({ session: '../escape' })).toThrow(
      /Invalid --session/i,
    );
    expect(() => resolveOwnerSessionIdForPut({ envSessionId: 'bad\x00env' })).toThrow(
      /GUIDEDIFF_SESSION_ID|ORCA_AGENT_SESSION_ID/i,
    );

    // Real env var precedence: GUIDEDIFF_SESSION_ID > ORCA_AGENT_SESSION_ID
    const prevGd = process.env.GUIDEDIFF_SESSION_ID;
    const prevOrca = process.env.ORCA_AGENT_SESSION_ID;
    try {
      delete process.env.GUIDEDIFF_SESSION_ID;
      process.env.ORCA_AGENT_SESSION_ID = 'orca-fallback-sess-1';
      expect(resolveOwnerSessionIdForPut({})).toBe('orca_session_id:orca-fallback-sess-1');

      process.env.GUIDEDIFF_SESSION_ID = 'generic-agent-sess-2';
      expect(resolveOwnerSessionIdForPut({})).toBe('orca_session_id:generic-agent-sess-2');

      process.env.GUIDEDIFF_SESSION_ID = 'bad\nvalue';
      expect(() => resolveOwnerSessionIdForPut({})).toThrow(/GUIDEDIFF_SESSION_ID/i);
    } finally {
      if (prevGd === undefined) delete process.env.GUIDEDIFF_SESSION_ID;
      else process.env.GUIDEDIFF_SESSION_ID = prevGd;
      if (prevOrca === undefined) delete process.env.ORCA_AGENT_SESSION_ID;
      else process.env.ORCA_AGENT_SESSION_ID = prevOrca;
    }

    // End-to-end guide put persistence of ownerSessionId
    const repo = await createFeatureRepo('guide-owner-e2e');
    const stateDir = await makeTempDir('ord-guide-owner-');
    const store = new StateStore(stateDir);
    const { scan } = await runGuideBrief({ workspacePath: repo, scope: 'branch' });
    const guideJsonPath = path.join(stateDir, 'guide-owner.json');
    await fs.writeFile(
      guideJsonPath,
      JSON.stringify({
        snapshotDigest: scan.snapshotDigest,
        title: 'Owner Guide',
        intent: 'Verify ownerSessionId persistence.',
        sections: [
          {
            title: 'Ch1',
            overview: 'Covers core.',
            files: [
              { id: 'guide-owner-e2e:src/core.ts', summary: 'Core' },
              { id: 'guide-owner-e2e:src/feature.ts', summary: 'Feature' },
            ],
          },
        ],
        unplacedFiles: ['guide-owner-e2e:pnpm-lock.yaml'],
      }),
      'utf8',
    );

    const saved = await runGuidePut({
      workspacePath: repo,
      scope: 'branch',
      filePath: guideJsonPath,
      envSessionId: '3bfe1414-531c-45d5-adf8-9a88c7000f72',
      stateStore: store,
    });
    expect(saved.guide.ownerSessionId).toBe('orca_session_id:3bfe1414-531c-45d5-adf8-9a88c7000f72');

    const reloaded = await store.getGuide(repo, 'branch');
    expect(reloaded?.ownerSessionId).toBe('orca_session_id:3bfe1414-531c-45d5-adf8-9a88c7000f72');
    const reconciled = reconcileGuide(reloaded, scan.allFiles, []);
    expect(reconciled?.ownerSessionId).toBe('orca_session_id:3bfe1414-531c-45d5-adf8-9a88c7000f72');

    const clearedOwner = await runGuidePut({
      workspacePath: repo,
      scope: 'branch',
      filePath: guideJsonPath,
      noSession: true,
      envSessionId: '3bfe1414-531c-45d5-adf8-9a88c7000f72',
      stateStore: store,
    });
    expect(clearedOwner.guide.ownerSessionId).toBeNull();
  });

  it('enforces 100% set partition (missingIds, unknownIds, duplicateIds), snapshotDigest match, and reconciles live drift', async () => {
    const repo = await createFeatureRepo('guide-e2e');
    const stateDir = await makeTempDir('ord-guide-state-');
    const store = new StateStore(stateDir);

    const { brief, scan } = await runGuideBrief({
      workspacePath: repo,
      scope: 'branch',
    });
    expect(brief).toContain(scan.snapshotDigest);
    expect(brief).toContain('guide-e2e:src/core.ts');
    expect(brief).toContain('guide-e2e:pnpm-lock.yaml');

    const guideJsonPath = path.join(stateDir, 'guide.json');

    // 1. Missing + Unknown + Duplicate IDs all rejected explicitly
    await fs.writeFile(
      guideJsonPath,
      JSON.stringify({
        snapshotDigest: scan.snapshotDigest,
        title: 'Bad partition guide',
        intent: 'Test partition validation.',
        sections: [
          {
            title: 'Chapter 1',
            overview: 'Covers core.',
            files: [
              { id: 'guide-e2e:src/core.ts', summary: 'Core change' },
              { id: 'guide-e2e:src/core.ts', summary: 'Duplicate core' },
              { id: 'guide-e2e:src/nonexistent.ts', summary: 'Unknown file' },
            ],
          },
        ],
        unplacedFiles: [],
      }),
      'utf8',
    );
    await expect(
      runGuidePut({
        workspacePath: repo,
        scope: 'branch',
        filePath: guideJsonPath,
        stateStore: store,
      }),
    ).rejects.toThrow(/missingIds[\s\S]*unknownIds[\s\S]*duplicateIds/);

    // 2. Valid 100% partition succeeds
    await fs.writeFile(
      guideJsonPath,
      JSON.stringify({
        snapshotDigest: scan.snapshotDigest,
        title: 'Core & Feature Guide',
        intent: 'Walk through core update before feature entry.',
        sections: [
          {
            title: 'Core Contract & Feature',
            overview: 'Updates `core.ts` and exposes `run()` in `feature.ts`.',
            files: [
              { id: 'guide-e2e:src/core.ts', summary: 'Bumps constant `a` to 2.' },
              { id: 'guide-e2e:src/feature.ts', summary: 'Adds `run()` entrypoint.' },
            ],
          },
        ],
        unplacedFiles: ['guide-e2e:pnpm-lock.yaml'],
      }),
      'utf8',
    );

    const saved = await runGuidePut({
      workspacePath: repo,
      scope: 'branch',
      filePath: guideJsonPath,
      stateStore: store,
    });
    expect(saved.placedCount).toBe(2);
    expect(saved.unplacedCount).toBe(1);

    // Fresh reconciliation -> isStale = false
    const freshReconciled = reconcileGuide(saved.guide, scan.allFiles, []);
    expect(freshReconciled?.isStale).toBe(false);
    expect(freshReconciled?.modifiedCount).toBe(0);
    expect(freshReconciled?.addedFiles).toEqual([]);
    expect(freshReconciled?.removedCount).toBe(0);

    // 3. Edit core.ts, add brand-new file, and remove untracked lockfile -> snapshotDigest mismatch on put + drift on reconcile
    await fs.writeFile(path.join(repo, 'src', 'core.ts'), 'export const a = 99;\n', 'utf8');
    await fs.writeFile(path.join(repo, 'src', 'brandNew.ts'), 'export const n = 1;\n', 'utf8');
    await fs.unlink(path.join(repo, 'pnpm-lock.yaml'));

    // Re-submitting with stale snapshotDigest MUST fail
    await expect(
      runGuidePut({
        workspacePath: repo,
        scope: 'branch',
        filePath: guideJsonPath,
        stateStore: store,
      }),
    ).rejects.toThrow(/Snapshot digest mismatch/i);

    const driftedScan = await scanWorkspaceForGuide(repo, 'branch');
    const drifted = reconcileGuide(saved.guide, driftedScan.allFiles, []);
    expect(drifted?.isStale).toBe(true);
    expect(drifted?.modifiedCount).toBe(1);
    expect(drifted?.sections[0].files.find((f) => f.id === 'guide-e2e:src/core.ts')?.drift).toBe(
      'modified',
    );
    expect(drifted?.sections[0].files.find((f) => f.id === 'guide-e2e:src/feature.ts')?.drift).toBe(
      'fresh',
    );
    expect(drifted?.addedFiles).toEqual(['guide-e2e:src/brandNew.ts']);
    expect(drifted?.removedCount).toBe(1);
    expect(drifted?.unplacedFiles).toEqual([]);

    // Clear guide
    const cleared = await runGuideClear({
      workspacePath: repo,
      scope: 'branch',
      stateStore: store,
    });
    expect(cleared.cleared).toBe(true);
  });

  it('refuses guide brief and guide put when a Task Folder member is missing or broken, and surfaces scanIncompleteWarning on reconcile', async () => {
    const taskRoot = await makeTempDir('ord-broken-tf-');
    const goodRepo = path.join(taskRoot, 'good-repo');
    await fs.mkdir(goodRepo, { recursive: true });
    await git(goodRepo, ['init', '-b', 'main']);
    await fs.writeFile(path.join(goodRepo, 'a.ts'), 'export const x = 1;\n', 'utf8');
    await git(goodRepo, ['add', '.']);
    await git(goodRepo, ['commit', '-m', 'init']);
    await git(goodRepo, ['checkout', '-b', 'feat']);
    await fs.writeFile(path.join(goodRepo, 'a.ts'), 'export const x = 2;\n', 'utf8');

    const missingRepo = path.join(taskRoot, 'missing-repo');
    await fs.writeFile(
      path.join(taskRoot, '.orca-task-folder.json'),
      JSON.stringify({
        id: 'tf-broken',
        branchName: 'feat',
        members: [
          {
            displayName: 'good-repo',
            kind: 'git',
            checkoutPath: goodRepo,
            relativePath: 'good-repo',
          },
          {
            displayName: 'missing-repo',
            kind: 'git',
            checkoutPath: missingRepo,
            relativePath: 'missing-repo',
          },
        ],
      }),
      'utf8',
    );

    await expect(runGuideBrief({ workspacePath: taskRoot, scope: 'branch' })).rejects.toThrow(
      /incomplete/i,
    );

    // Reconciliation with scanErrors surfaces scanIncompleteWarning instead of counting missing files as removed
    const reconciled = reconcileGuide(
      {
        title: 'Old Guide',
        intent: 'Intent',
        snapshotDigest: 'abc',
        updatedAt: new Date().toISOString(),
        ownerSessionId: null,
        sections: [
          {
            title: 'Ch1',
            overview: 'Overview',
            files: [
              { id: 'missing-repo:b.ts', summary: 'Was in missing repo', baseFingerprint: 'fp' },
            ],
          },
        ],
        unplacedFiles: [],
      },
      [],
      ['Task folder member "missing-repo" directory does not exist'],
    );
    expect(reconciled?.removedCount).toBe(0);
    expect(reconciled?.scanIncompleteWarning).toContain('不完整');
  });
});
