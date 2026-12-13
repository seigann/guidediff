import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectWorkspaceTopology } from '../src/server/workspace.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('detectWorkspaceTopology', () => {
  it('parses .orca-task-folder.json multi-repo workspaces', async () => {
    const root = await makeTempDir('gd-ws-task-');
    const repoA = path.join(root, 'ui-core');
    const repoB = path.join(root, 'web-app');
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });

    await fs.writeFile(
      path.join(root, '.orca-task-folder.json'),
      JSON.stringify({
        id: 'tf-123',
        taskRootPath: root,
        branchName: 'feat-table-actions',
        members: [
          {
            displayName: 'ui-core',
            kind: 'git',
            checkoutPath: repoA,
            relativePath: 'ui-core',
            branch: 'feat-table-actions',
          },
          {
            displayName: 'web-app',
            kind: 'git',
            checkoutPath: repoB,
            relativePath: 'web-app',
            branch: 'feat-table-actions',
          },
        ],
      }),
      'utf8',
    );

    const topo = await detectWorkspaceTopology(root);
    expect(topo.mode).toBe('multi-repo');
    expect(topo.source).toBe('orca-task-folder');
    expect(topo.branchName).toBe('feat-table-actions');
    expect(topo.members).toHaveLength(2);
    expect(topo.members.map((m) => m.displayName)).toEqual([
      'ui-core',
      'web-app',
    ]);
  });

  it('detects single-repo worktrees cleanly without nested multi-repo clutter', async () => {
    const root = await makeTempDir('ord-ws-single-');
    // Worktrees have a `.git` file rather than a directory
    await fs.writeFile(path.join(root, '.git'), 'gitdir: /tmp/fake-gitdir\n');

    const topo = await detectWorkspaceTopology(root);
    expect(topo.mode).toBe('single-repo');
    expect(topo.source).toBe('single-git');
    expect(topo.members).toHaveLength(1);
    expect(topo.members[0].checkoutPath).toBe(root);
    expect(topo.members[0].relativePath).toBe('');
  });

  it('falls back to scanning immediate child .git repos while ignoring build/dependency dirs', async () => {
    const root = await makeTempDir('ord-ws-scan-');
    for (const dir of ['alpha', 'beta', 'node_modules', '.turbo', 'dist', 'build']) {
      await fs.mkdir(path.join(root, dir, '.git'), { recursive: true });
    }
    await fs.mkdir(path.join(root, 'plain-folder'), { recursive: true });

    const topo = await detectWorkspaceTopology(root);
    expect(topo.mode).toBe('multi-repo');
    expect(topo.source).toBe('child-scan');
    expect(topo.members.map((m) => m.displayName)).toEqual(['alpha', 'beta']);
  });
});
