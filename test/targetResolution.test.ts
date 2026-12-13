import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isTargetKeyStillValid,
  resolveDefaultTarget,
} from '../src/shared/targetResolution.js';
import {
  doesSessionMatchWorkspace,
  isOrcaCliAvailable,
  resolveOrcaCli,
  worktreeIdMatchesWorkspacePath,
} from '../src/server/orcaCli.js';
import type { OrcaBotTarget, OrcaSessionTarget } from '../src/shared/types.js';

function makeSession(
  id: string,
  overrides: Partial<OrcaSessionTarget> = {},
): OrcaSessionTarget {
  return {
    orcaSessionId: id,
    kind: 'chat',
    agent: 'antigravity',
    state: 'idle',
    title: `Session ${id}`,
    matchesWorkspace: false,
    ...overrides,
  };
}

const sampleBots: OrcaBotTarget[] = [
  { id: 'bot-1', name: 'dev-bot', agent: 'claude', paused: false },
  { id: 'bot-2', name: 'paused-bot', agent: 'codex', paused: true },
];

describe('resolveDefaultTarget (unified 3-tier resolution)', () => {
  it('P1: locks onto online paired ownerSessionId and pins it to index 0 even with multiple workspace matches', () => {
    const sessions = [
      makeSession('ws-sess-1', { matchesWorkspace: true }),
      makeSession('ws-sess-2', { matchesWorkspace: true }),
      ...Array.from({ length: 10 }, (_, idx) => makeSession(`other-${idx}`)),
      makeSession('3bfe1414-531c-45d5-adf8-9a88c7000f72', { matchesWorkspace: false }),
    ];

    const res = resolveDefaultTarget(
      { sessions, bots: sampleBots },
      'orca_session_id:3bfe1414-531c-45d5-adf8-9a88c7000f72',
    );

    expect(res.source).toBe('paired');
    expect(res.selectedKey).toBe('session:3bfe1414-531c-45d5-adf8-9a88c7000f72');
    expect(res.pairedSessionId).toBe('3bfe1414-531c-45d5-adf8-9a88c7000f72');
    expect(res.pairedSessionOffline).toBe(false);
    expect(res.matchedWorkspaceSessionCount).toBe(2);
    expect(res.orderedSessions[0].orcaSessionId).toBe(
      '3bfe1414-531c-45d5-adf8-9a88c7000f72',
    );
    expect(res.orderedSessions).toHaveLength(sessions.length);
  });

  it('P1 offline -> falls back to P2 when exactly 1 active session matches workspace', () => {
    const sessions = [
      makeSession('other-1', { matchesWorkspace: false }),
      makeSession('ws-only', { matchesWorkspace: true }),
    ];

    const res = resolveDefaultTarget(
      { sessions, bots: sampleBots },
      'orca_session_id:dead-session-uuid',
    );

    expect(res.pairedSessionOffline).toBe(true);
    expect(res.pairedSessionId).toBeNull();
    expect(res.source).toBe('workspace-unique');
    expect(res.selectedKey).toBe('session:ws-only');
  });

  it('P1 offline -> falls back to P3 (empty selection) when 0 or >=2 workspace sessions match', () => {
    const zeroMatch = resolveDefaultTarget(
      { sessions: [makeSession('other-1')], bots: sampleBots },
      'orca_session_id:dead-session-uuid',
    );
    expect(zeroMatch.pairedSessionOffline).toBe(true);
    expect(zeroMatch.source).toBe('manual');
    expect(zeroMatch.selectedKey).toBe('');

    const multiMatch = resolveDefaultTarget(
      {
        sessions: [
          makeSession('ws-1', { matchesWorkspace: true }),
          makeSession('ws-2', { matchesWorkspace: true }),
        ],
        bots: sampleBots,
      },
      'orca_session_id:dead-session-uuid',
    );
    expect(multiMatch.pairedSessionOffline).toBe(true);
    expect(multiMatch.source).toBe('manual');
    expect(multiMatch.selectedKey).toBe('');
    expect(multiMatch.matchedWorkspaceSessionCount).toBe(2);
  });

  it('P2: pre-selects the single workspace-matched session in Unpaired mode', () => {
    const res = resolveDefaultTarget(
      {
        sessions: [
          makeSession('other-1', { matchesWorkspace: false }),
          makeSession('ws-unique', { matchesWorkspace: true }),
        ],
        bots: sampleBots,
      },
      null,
    );

    expect(res.source).toBe('workspace-unique');
    expect(res.selectedKey).toBe('session:ws-unique');
    expect(res.pairedSessionOffline).toBe(false);
    expect(res.matchedWorkspaceSessionCount).toBe(1);
  });

  it('P3: leaves selection empty when 0 or >=2 workspace sessions match (never falls back to bots[0])', () => {
    const zeroRes = resolveDefaultTarget(
      { sessions: [makeSession('unrelated')], bots: sampleBots },
      null,
    );
    expect(zeroRes.source).toBe('manual');
    expect(zeroRes.selectedKey).toBe('');
    expect(zeroRes.matchedWorkspaceSessionCount).toBe(0);

    const multiRes = resolveDefaultTarget(
      {
        sessions: [
          makeSession('ws-a', { matchesWorkspace: true }),
          makeSession('ws-b', { matchesWorkspace: true }),
        ],
        bots: sampleBots,
      },
      null,
    );
    expect(multiRes.source).toBe('manual');
    expect(multiRes.selectedKey).toBe('');
    expect(multiRes.matchedWorkspaceSessionCount).toBe(2);
  });

  it('isTargetKeyStillValid rejects paused bots and offline sessions', () => {
    const targets = {
      sessions: [makeSession('live-1')],
      bots: sampleBots,
    };
    expect(isTargetKeyStillValid(targets, 'session:live-1')).toBe(true);
    expect(isTargetKeyStillValid(targets, 'session:gone-1')).toBe(false);
    expect(isTargetKeyStillValid(targets, 'bot:dev-bot')).toBe(true);
    expect(isTargetKeyStillValid(targets, 'bot:paused-bot')).toBe(false);
    expect(isTargetKeyStillValid(targets, '')).toBe(false);
  });
});

describe('orcaCli worktree path boundary matching & dynamic resolution', () => {
  it('matches exact embedded path after :: and rejects sibling prefix collisions', () => {
    expect(
      worktreeIdMatchesWorkspacePath(
        'repo-uuid::/workspace/tasks/iter-1',
        '/workspace/tasks/iter-1',
      ),
    ).toBe(true);
    expect(
      worktreeIdMatchesWorkspacePath(
        'repo-uuid::/workspace/tasks/iter-10',
        '/workspace/tasks/iter-1',
      ),
    ).toBe(false);
    expect(
      worktreeIdMatchesWorkspacePath(
        'repo-uuid::/workspace/tasks/iter-1/sub',
        '/workspace/tasks/iter-1',
      ),
    ).toBe(false);

    expect(
      doesSessionMatchWorkspace(
        { worktreeId: 'repo-uuid::/workspace/tasks/iter-10' },
        '/workspace/tasks/iter-1',
        new Set(),
      ),
    ).toBe(false);
    expect(
      doesSessionMatchWorkspace(
        { worktreeId: 'repo-uuid::/workspace/tasks/iter-1' },
        '/workspace/tasks/iter-1',
        new Set(),
      ),
    ).toBe(true);
  });

  it('resolves Orca CLI dynamically from os.homedir(), never bare orca on Linux, and reports availability cleanly', async () => {
    const prevCmd = process.env.ORCA_CLI_COMMAND;
    const prevDisable = process.env.GUIDEDIFF_DISABLE_ORCA;
    const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-orca-home-'));
    try {
      delete process.env.ORCA_CLI_COMMAND;
      delete process.env.GUIDEDIFF_DISABLE_ORCA;

      const linuxResolved = resolveOrcaCli('linux', fakeHome);
      expect(linuxResolved).toBe(path.join(fakeHome, '.orca', 'cli', 'bin', 'orca'));
      expect(linuxResolved).not.toBe('orca');
      expect(isOrcaCliAvailable('linux', fakeHome)).toBe(false);

      // Create an executable stub under fakeHome/.orca/cli/bin/orca
      const stubDir = path.join(fakeHome, '.orca', 'cli', 'bin');
      const stubFile = path.join(stubDir, 'orca');
      await fs.mkdir(stubDir, { recursive: true });
      await fs.writeFile(stubFile, '#!/bin/sh\necho "{}"\n', { mode: 0o755 });
      expect(isOrcaCliAvailable('linux', fakeHome)).toBe(true);

      // GUIDEDIFF_DISABLE_ORCA=1 forces unavailable even when binary exists
      process.env.GUIDEDIFF_DISABLE_ORCA = '1';
      expect(isOrcaCliAvailable('linux', fakeHome)).toBe(false);
      delete process.env.GUIDEDIFF_DISABLE_ORCA;

      // Non-existent ORCA_CLI_COMMAND gracefully reports unavailable
      process.env.ORCA_CLI_COMMAND = '/nonexistent/path/to/orca';
      expect(resolveOrcaCli('linux', fakeHome)).toBe('/nonexistent/path/to/orca');
      expect(isOrcaCliAvailable('linux', fakeHome)).toBe(false);
    } finally {
      if (prevCmd === undefined) delete process.env.ORCA_CLI_COMMAND;
      else process.env.ORCA_CLI_COMMAND = prevCmd;
      if (prevDisable === undefined) delete process.env.GUIDEDIFF_DISABLE_ORCA;
      else process.env.GUIDEDIFF_DISABLE_ORCA = prevDisable;
      await fs.rm(fakeHome, { recursive: true, force: true });
    }
  });
});
