import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  getStateRootDir,
  makeViewedKey,
  resolveInstalledCliBin,
  StateStore,
} from '../src/server/stateStore.js';
import type { StoredReviewGuide } from '../src/shared/types.js';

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

describe('StateStore physical separation & per-workspace write queue', () => {
  it('honors GUIDEDIFF_STATE_DIR env override and defaults under os.homedir()', () => {
    const prev = process.env.GUIDEDIFF_STATE_DIR;
    try {
      delete process.env.GUIDEDIFF_STATE_DIR;
      expect(getStateRootDir()).toBe(
        path.join(os.homedir(), '.local', 'state', 'guidediff'),
      );
      process.env.GUIDEDIFF_STATE_DIR = '/tmp/gd-custom-state-dir';
      expect(getStateRootDir()).toBe('/tmp/gd-custom-state-dir');
    } finally {
      if (prev === undefined) delete process.env.GUIDEDIFF_STATE_DIR;
      else process.env.GUIDEDIFF_STATE_DIR = prev;
    }
  });

  it('resolves installed CLI bin dynamically via GUIDEDIFF_CLI_BIN, ~/.local/bin/guidediff, or guidediff fallback', async () => {
    const prev = process.env.GUIDEDIFF_CLI_BIN;
    const fakeHome = await makeTempDir('gd-home-');
    try {
      delete process.env.GUIDEDIFF_CLI_BIN;
      expect(resolveInstalledCliBin(fakeHome)).toBe('guidediff');

      const localBinDir = path.join(fakeHome, '.local', 'bin');
      const localBin = path.join(localBinDir, 'guidediff');
      await fs.mkdir(localBinDir, { recursive: true });
      await fs.writeFile(localBin, '#!/bin/sh\n', 'utf8');
      expect(resolveInstalledCliBin(fakeHome)).toBe(localBin);

      process.env.GUIDEDIFF_CLI_BIN = '/custom/bin/guidediff';
      expect(resolveInstalledCliBin(fakeHome)).toBe('/custom/bin/guidediff');
    } finally {
      if (prev === undefined) delete process.env.GUIDEDIFF_CLI_BIN;
      else process.env.GUIDEDIFF_CLI_BIN = prev;
    }
  });

  it('stores Guides physically separate from viewed/comments and serializes concurrent mutations without lost updates', async () => {
    const stateDir = await makeTempDir('ord-state-concurrent-');
    const wsDir = await makeTempDir('ord-ws-concurrent-');
    const store = new StateStore(stateDir);

    const sampleGuide: StoredReviewGuide = {
      title: 'Concurrent Guide',
      intent: 'Verify zero clobbering between guide writes and viewed/comment mutations.',
      snapshotDigest: 'digest-1',
      updatedAt: new Date().toISOString(),
      ownerSessionId: 'orca_session_id:sess-concurrent-1',
      sections: [
        {
          title: 'Core',
          overview: 'Core changes.',
          files: [{ id: 'repo:a.ts', summary: 'File a', baseFingerprint: 'fp-a' }],
        },
      ],
      unplacedFiles: [],
    };

    // Fire 10 concurrent setViewed + 5 concurrent addComment + guide save simultaneously
    await Promise.all([
      ...Array.from({ length: 10 }, (_, idx) =>
        store.setViewed({
          workspacePath: wsDir,
          scope: 'branch',
          repoId: 'repo',
          filePath: `file-${idx}.ts`,
          fingerprint: `fp-${idx}`,
          viewed: true,
        }),
      ),
      ...Array.from({ length: 5 }, (_, idx) =>
        store.addComment({
          workspacePath: wsDir,
          scope: 'branch',
          repoId: 'repo',
          repoName: 'repo',
          filePath: `file-${idx}.ts`,
          prefixedPath: `repo/file-${idx}.ts`,
          side: 'new',
          startLine: idx + 1,
          endLine: idx + 1,
          body: `Comment ${idx}`,
        }),
      ),
      store.saveGuide(wsDir, 'branch', sampleGuide),
    ]);

    const wsState = await store.getWorkspaceState(wsDir);
    expect(Object.keys(wsState.viewed)).toHaveLength(10);
    for (let i = 0; i < 10; i += 1) {
      expect(wsState.viewed[makeViewedKey('branch', 'repo', `file-${i}.ts`)]).toBeDefined();
    }
    expect(wsState.comments).toHaveLength(5);

    const loadedGuide = await store.getGuide(wsDir, 'branch');
    expect(loadedGuide?.title).toBe('Concurrent Guide');
    expect(loadedGuide?.ownerSessionId).toBe('orca_session_id:sess-concurrent-1');
    expect(await store.getGuide(wsDir, 'uncommitted')).toBeNull();

    // Verify physical separation on disk
    const workspaceFiles = await fs.readdir(path.join(stateDir, 'workspaces'));
    const guideFiles = await fs.readdir(path.join(stateDir, 'guides'));
    expect(workspaceFiles).toHaveLength(1);
    expect(guideFiles).toHaveLength(1);
    expect(guideFiles[0]).toMatch(/\.branch\.json$/);

    // Clearing guide must not touch viewed or comments
    expect(await store.clearGuide(wsDir, 'branch')).toBe(true);
    expect(await store.clearGuide(wsDir, 'branch')).toBe(false);
    expect(await store.getGuide(wsDir, 'branch')).toBeNull();

    const afterClear = await store.getWorkspaceState(wsDir);
    expect(Object.keys(afterClear.viewed)).toHaveLength(10);
    expect(afterClear.comments).toHaveLength(5);
  });

  it('normalizes legacy v0.3.0 guides without ownerSessionId (or invalid values) to null', async () => {
    const stateDir = await makeTempDir('ord-state-legacy-');
    const wsDir = await makeTempDir('ord-ws-legacy-');
    const store = new StateStore(stateDir);

    // Save once to locate the exact guide file path, then overwrite with v0.3.0 JSON lacking ownerSessionId
    await store.saveGuide(wsDir, 'branch', {
      title: 'Seed',
      intent: 'Seed',
      snapshotDigest: 'd0',
      updatedAt: new Date().toISOString(),
      ownerSessionId: null,
      sections: [],
      unplacedFiles: [],
    });

    const guideFiles = await fs.readdir(path.join(stateDir, 'guides'));
    const targetFile = path.join(stateDir, 'guides', guideFiles[0]);

    // 1. Legacy v0.3.0 shape (missing ownerSessionId)
    await fs.writeFile(
      targetFile,
      JSON.stringify({
        title: 'Legacy v0.3 Guide',
        intent: 'No ownerSessionId field',
        snapshotDigest: 'digest-legacy',
        updatedAt: '2026-01-01T00:00:00.000Z',
        sections: [],
        unplacedFiles: [],
      }),
      'utf8',
    );
    const legacy = await store.getGuide(wsDir, 'branch');
    expect(legacy?.title).toBe('Legacy v0.3 Guide');
    expect(legacy?.ownerSessionId).toBeNull();

    // 2. Malformed ownerSessionId normalized safely to null
    await fs.writeFile(
      targetFile,
      JSON.stringify({
        title: 'Malformed Owner',
        intent: 'Invalid chars',
        snapshotDigest: 'digest-bad',
        updatedAt: '2026-01-01T00:00:00.000Z',
        ownerSessionId: 'bad\nowner',
        sections: [],
        unplacedFiles: [],
      }),
      'utf8',
    );
    const sanitized = await store.getGuide(wsDir, 'branch');
    expect(sanitized?.ownerSessionId).toBeNull();
  });
});
