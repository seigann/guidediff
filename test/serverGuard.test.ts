import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LOOPBACK_HOST,
  type RunningReviewServer,
  startReviewServer,
  validateLoopbackHostHeader,
  validateMutatingRequestHeaders,
  validateStrictSameOriginHeaders,
} from '../src/server/index.js';
import { StateStore } from '../src/server/stateStore.js';
import type { DeliveryTargetRequest, OrcaTargetsResponse } from '../src/shared/types.js';

let running: RunningReviewServer | null = null;
const tempDirs: string[] = [];

afterEach(async () => {
  if (running) {
    await running.close();
    running = null;
  }
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function makeDummyGitWorkspace(prefix = 'ord-ws-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  await fs.writeFile(path.join(dir, '.git'), 'gitdir: /tmp/fake-gitdir\n', 'utf8');
  return dir;
}

function rawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: LOOPBACK_HOST,
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe('Loopback & Host/Origin CSRF guard', () => {
  it('validates Host and Origin headers accurately', () => {
    expect(validateLoopbackHostHeader({ host: '127.0.0.1:19430' }).allowed).toBe(true);
    expect(validateLoopbackHostHeader({ host: 'evil.example.com:19430' }).allowed).toBe(false);

    expect(
      validateMutatingRequestHeaders({
        host: '127.0.0.1:19430',
        origin: 'http://127.0.0.1:19430',
      }).allowed,
    ).toBe(true);

    expect(
      validateMutatingRequestHeaders({
        host: 'localhost:19430',
        origin: 'http://localhost:19431',
      }).allowed,
    ).toBe(true);

    expect(
      validateMutatingRequestHeaders({
        host: 'evil.example.com:19430',
      }).allowed,
    ).toBe(false);

    expect(
      validateMutatingRequestHeaders({
        host: '127.0.0.1:19430',
        origin: 'https://attacker.evil',
      }).allowed,
    ).toBe(false);

    expect(
      validateMutatingRequestHeaders({
        host: '127.0.0.1:19430',
        'sec-fetch-site': 'cross-site',
      }).allowed,
    ).toBe(false);

    // Strict same-origin guard requires exact scheme://host:port match
    expect(
      validateStrictSameOriginHeaders(
        { host: '127.0.0.1:19438', origin: 'http://127.0.0.1:19438' },
        19438,
      ).allowed,
    ).toBe(true);
    expect(validateStrictSameOriginHeaders({ host: '127.0.0.1:19438' }, 19438).allowed).toBe(false);
    expect(
      validateStrictSameOriginHeaders(
        { host: '127.0.0.1:19438', origin: 'http://127.0.0.1:19430' },
        19438,
      ).allowed,
    ).toBe(false);
    expect(
      validateStrictSameOriginHeaders(
        { host: '127.0.0.1:19438', origin: 'http://localhost:19438' },
        19438,
      ).allowed,
    ).toBe(false);
    expect(
      validateStrictSameOriginHeaders(
        { host: '127.0.0.1:19438', origin: 'https://127.0.0.1:19438' },
        19438,
      ).allowed,
    ).toBe(false);
  });

  it('binds strictly to 127.0.0.1, reports v0.5.0, enforces Host on read routes, and rejects cross-origin writes with 403', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ord-srv-'));
    tempDirs.push(stateDir);
    const wsDir = await makeDummyGitWorkspace();

    running = await startReviewServer({ port: 0, stateDir });
    expect(running.host).toBe('127.0.0.1');

    // Health returns v0.5.0
    const health = await rawHttpRequest({
      port: running.port,
      method: 'GET',
      path: '/api/health',
      headers: { Host: `127.0.0.1:${running.port}` },
    });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body).version).toBe('0.5.0');

    // Non-loopback Host rejected on GET /api/* routes too
    const badReadHost = await rawHttpRequest({
      port: running.port,
      method: 'GET',
      path: '/api/health',
      headers: { Host: 'rebind.evil.test:19430' },
    });
    expect(badReadHost.status).toBe(403);

    // HTTP PUT /api/guide and DELETE /api/guide must NOT exist
    const putGuide = await rawHttpRequest({
      port: running.port,
      method: 'PUT',
      path: '/api/guide',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: `http://127.0.0.1:${running.port}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(putGuide.status).toBe(404);

    const deleteGuide = await rawHttpRequest({
      port: running.port,
      method: 'DELETE',
      path: '/api/guide',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: `http://127.0.0.1:${running.port}`,
      },
    });
    expect(deleteGuide.status).toBe(404);

    // Rejected non-loopback Origin on POST
    const badOrigin = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/state/viewed',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: 'https://evil.test',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect(badOrigin.status).toBe(403);

    // Rejected non-loopback Host on DELETE
    const badHost = await rawHttpRequest({
      port: running.port,
      method: 'DELETE',
      path: '/api/comments/cmt_1?ws=/tmp',
      headers: {
        Host: '192.168.1.50:19430',
      },
    });
    expect(badHost.status).toBe(403);

    // Non-git directory rejected with 400 on /api/state/viewed
    const nonGitPost = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/state/viewed',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: `http://127.0.0.1:${running.port}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ws: stateDir,
        scope: 'branch',
        repoId: 'r1',
        filePath: 'a.ts',
        fingerprint: 'abc123',
        viewed: true,
      }),
    });
    expect(nonGitPost.status).toBe(400);

    // Allowed loopback POST with valid git workspace
    const goodPost = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/state/viewed',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: `http://127.0.0.1:${running.port}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ws: wsDir,
        scope: 'branch',
        repoId: 'r1',
        filePath: 'a.ts',
        fingerprint: 'abc123',
        viewed: true,
      }),
    });
    expect(goodPost.status).toBe(200);
    expect(JSON.parse(goodPost.body).viewedStatus).toBe('viewed');
  });

  it('validates POST /api/guide/request Origin, Content-Type, body limits, server-side targets, and POSIX escaping', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ord-srv-guide-'));
    tempDirs.push(stateDir);
    // Create a workspace whose directory name contains a single quote (apostrophe)
    const wsBase = await fs.mkdtemp(path.join(os.tmpdir(), 'ord-quote-'));
    tempDirs.push(wsBase);
    const quotedWs = path.join(wsBase, "repo's-worktree");
    await fs.mkdir(quotedWs, { recursive: true });
    await fs.writeFile(path.join(quotedWs, '.git'), 'gitdir: /tmp/fake\n', 'utf8');

    const deliveredCalls: Array<{
      target: DeliveryTargetRequest;
      message: string;
      subject: string;
    }> = [];

    const mockTargets: OrcaTargetsResponse = {
      orcaAvailable: true,
      sessions: [
        {
          orcaSessionId: 'orca_session_id:sess-active-1',
          kind: 'terminal',
          agent: 'codex',
          state: 'idle',
          title: 'Active Worker',
          matchesWorkspace: true,
        },
      ],
      bots: [
        { id: 'bot-1', name: 'reviewer-bot', agent: 'claude', paused: false },
        { id: 'bot-2', name: 'paused-bot', agent: 'codex', paused: true },
      ],
    };

    running = await startReviewServer({
      port: 0,
      stateDir,
      cliBin: 'guidediff',
      listOrcaTargetsFn: async () => mockTargets,
      deliverToOrcaTargetFn: async (call) => {
        deliveredCalls.push(call);
        return { ok: true, receipt: { id: 'msg_1' } };
      },
    });

    const exactOrigin = `http://127.0.0.1:${running.port}`;

    // 1. Wrong port Origin -> 403
    const wrongPortOrigin = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/guide/request',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: `http://127.0.0.1:${running.port + 1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        workspace: quotedWs,
        scope: 'branch',
        targetType: 'session',
        targetId: 'sess-active-1',
      }),
    });
    expect(wrongPortOrigin.status).toBe(403);

    // 2. Wrong Content-Type -> 415
    const wrongCt = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/guide/request',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: exactOrigin,
        'Content-Type': 'text/plain',
      },
      body: JSON.stringify({
        workspace: quotedWs,
        scope: 'branch',
        targetType: 'session',
        targetId: 'sess-active-1',
      }),
    });
    expect(wrongCt.status).toBe(415);

    // 3. Malformed JSON -> 400
    const badJson = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/guide/request',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: exactOrigin,
        'Content-Type': 'application/json',
      },
      body: '{invalid-json',
    });
    expect(badJson.status).toBe(400);

    // 4. Oversized body (> 64 KiB) -> 413
    const oversized = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/guide/request',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: exactOrigin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ workspace: 'x'.repeat(70 * 1024) }),
    });
    expect(oversized.status).toBe(413);

    // 5. Invalid scope -> 400 (never silently falls back to branch)
    const badScope = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/guide/request',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: exactOrigin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        workspace: quotedWs,
        scope: 'all',
        targetType: 'session',
        targetId: 'sess-active-1',
      }),
    });
    expect(badScope.status).toBe(400);

    // 6. Unknown target -> 404
    const unknownTarget = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/guide/request',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: exactOrigin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        workspace: quotedWs,
        scope: 'branch',
        targetType: 'session',
        targetId: 'does-not-exist',
      }),
    });
    expect(unknownTarget.status).toBe(404);

    // 7. Paused bot -> 409
    const pausedBot = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/guide/request',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: exactOrigin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        workspace: quotedWs,
        scope: 'branch',
        targetType: 'bot',
        targetId: 'paused-bot',
      }),
    });
    expect(pausedBot.status).toBe(409);

    // 8. Valid session request -> uses server-resolved kind='terminal' & POSIX-escaped workspace path
    const okRes = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/guide/request',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: exactOrigin,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        workspace: quotedWs,
        scope: 'uncommitted',
        targetType: 'session',
        targetId: 'sess-active-1',
      }),
    });
    expect(okRes.status).toBe(200);
    expect(deliveredCalls).toHaveLength(1);
    expect(deliveredCalls[0].target).toMatchObject({
      type: 'session',
      orcaSessionId: 'orca_session_id:sess-active-1',
      kind: 'terminal',
    });
    const canonicalQuoted = await fs.realpath(quotedWs);
    const expectedEscaped = `'${canonicalQuoted.replace(/'/g, `'\\''`)}'`;
    expect(deliveredCalls[0].message).toContain(
      `guidediff guide brief --workspace ${expectedEscaped} --scope uncommitted`,
    );
    expect(deliveredCalls[0].message).toContain(
      `guidediff guide put --workspace ${expectedEscaped} --scope uncommitted --file <tmp-guide.json>`,
    );
  });

  it('enforces strict same-origin, server-side target lookup, and paired guide sync footer on POST /api/deliver', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ord-srv-deliver-'));
    tempDirs.push(stateDir);
    const wsBase = await fs.mkdtemp(path.join(os.tmpdir(), 'ord-deliver-ws-'));
    tempDirs.push(wsBase);
    const quotedWs = path.join(wsBase, "pair's-workspace");
    await fs.mkdir(quotedWs, { recursive: true });
    await fs.writeFile(path.join(quotedWs, '.git'), 'gitdir: /tmp/fake\n', 'utf8');

    const store = new StateStore(stateDir);
    const { comment: c1 } = await store.addComment({
      workspacePath: quotedWs,
      scope: 'branch',
      repoId: "pair's-workspace",
      repoName: "pair's-workspace",
      filePath: 'src/a.ts',
      prefixedPath: 'src/a.ts',
      side: 'new',
      startLine: 10,
      endLine: 10,
      body: 'Unpaired round note',
    });

    const deliveredCalls: Array<{
      target: DeliveryTargetRequest;
      message: string;
      subject: string;
    }> = [];

    let orcaAvailable = true;
    const mockTargets = (): OrcaTargetsResponse => ({
      orcaAvailable,
      sessions: [
        {
          orcaSessionId: 'sess-real-terminal',
          kind: 'terminal',
          agent: 'codex',
          state: 'idle',
          title: 'Real Terminal Worker',
          matchesWorkspace: true,
        },
      ],
      bots: [
        { id: 'bot-1', name: 'reviewer-bot', agent: 'claude', paused: false },
        { id: 'bot-2', name: 'paused-bot', agent: 'codex', paused: true },
      ],
    });

    running = await startReviewServer({
      port: 0,
      stateDir,
      cliBin: 'guidediff',
      listOrcaTargetsFn: async () => mockTargets(),
      deliverToOrcaTargetFn: async (call) => {
        deliveredCalls.push(call);
        return { ok: true, receipt: { id: 'msg_del_1' } };
      },
    });

    const exactOrigin = `http://127.0.0.1:${running.port}`;
    const validHeaders = {
      Host: `127.0.0.1:${running.port}`,
      Origin: exactOrigin,
      'Content-Type': 'application/json',
    };

    // 1. Cross-port Origin -> 403
    const crossPort = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: `http://127.0.0.1:${running.port + 1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ws: quotedWs,
        scope: 'branch',
        commentIds: [c1.id],
        target: {
          type: 'session',
          orcaSessionId: 'sess-real-terminal',
          kind: 'chat',
          label: 'spoof',
        },
      }),
    });
    expect(crossPort.status).toBe(403);

    // 2. Missing Origin -> 403
    const missingOrigin = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ws: quotedWs }),
    });
    expect(missingOrigin.status).toBe(403);

    // 3. Wrong Content-Type -> 415
    const wrongCt = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: {
        Host: `127.0.0.1:${running.port}`,
        Origin: exactOrigin,
        'Content-Type': 'text/plain',
      },
      body: JSON.stringify({ ws: quotedWs }),
    });
    expect(wrongCt.status).toBe(415);

    // 4. Invalid scope -> 400
    const badScope = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: validHeaders,
      body: JSON.stringify({
        ws: quotedWs,
        scope: 'invalid',
        commentIds: [c1.id],
        target: {
          type: 'session',
          orcaSessionId: 'sess-real-terminal',
          kind: 'chat',
          label: 'spoof',
        },
      }),
    });
    expect(badScope.status).toBe(400);

    // 5. Unknown session -> 404
    const unknownSess = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: validHeaders,
      body: JSON.stringify({
        ws: quotedWs,
        scope: 'branch',
        commentIds: [c1.id],
        target: { type: 'session', orcaSessionId: 'does-not-exist', kind: 'chat', label: 'spoof' },
      }),
    });
    expect(unknownSess.status).toBe(404);

    // 6. Paused bot -> 409
    const pausedBot = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: validHeaders,
      body: JSON.stringify({
        ws: quotedWs,
        scope: 'branch',
        commentIds: [c1.id],
        target: { type: 'bot', botName: 'paused-bot', chatMode: 'home', label: 'paused' },
      }),
    });
    expect(pausedBot.status).toBe(409);

    // 7. Orca unavailable -> 503
    orcaAvailable = false;
    const orcaDown = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: validHeaders,
      body: JSON.stringify({
        ws: quotedWs,
        scope: 'branch',
        commentIds: [c1.id],
        target: {
          type: 'session',
          orcaSessionId: 'sess-real-terminal',
          kind: 'chat',
          label: 'spoof',
        },
      }),
    });
    expect(orcaDown.status).toBe(503);
    orcaAvailable = true;

    // 8. Unpaired valid delivery: server overrides spoofed kind/label and omits guide sync footer
    const unpairedOk = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: validHeaders,
      body: JSON.stringify({
        ws: quotedWs,
        scope: 'branch',
        commentIds: [c1.id],
        target: {
          type: 'session',
          orcaSessionId: 'orca_session_id:sess-real-terminal',
          kind: 'chat', // spoofed; authoritative kind is 'terminal'
          label: 'spoofed-label',
        },
      }),
    });
    expect(unpairedOk.status).toBe(200);
    expect(deliveredCalls).toHaveLength(1);
    expect(deliveredCalls[0].target).toEqual({
      type: 'session',
      orcaSessionId: 'sess-real-terminal',
      kind: 'terminal',
      label: 'codex · Real Terminal Worker',
    });
    expect(deliveredCalls[0].message).toContain('Unpaired round note');
    expect(deliveredCalls[0].message).not.toContain('[guidediff-pair]');
    expect(deliveredCalls[0].message).not.toContain('guide brief');

    // 9. Paired workspace: store Guide for branch scope, add new note, verify sync footer appended with POSIX escaping
    await store.saveGuide(quotedWs, 'branch', {
      title: 'Paired Guide',
      intent: 'Test paired footer.',
      snapshotDigest: 'd1',
      updatedAt: new Date().toISOString(),
      ownerSessionId: 'orca_session_id:sess-real-terminal',
      sections: [],
      unplacedFiles: [],
    });
    const { comment: c2 } = await store.addComment({
      workspacePath: quotedWs,
      scope: 'branch',
      repoId: "pair's-workspace",
      repoName: "pair's-workspace",
      filePath: 'src/b.ts',
      prefixedPath: 'src/b.ts',
      side: 'new',
      startLine: 20,
      endLine: 20,
      body: 'Paired round note',
    });

    const pairedOk = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: validHeaders,
      body: JSON.stringify({
        ws: quotedWs,
        scope: 'branch',
        commentIds: [c2.id],
        target: {
          type: 'session',
          orcaSessionId: 'sess-real-terminal',
          kind: 'chat',
          label: 'ignored',
        },
      }),
    });
    expect(pairedOk.status).toBe(200);
    expect(deliveredCalls).toHaveLength(2);
    const canonicalQuoted = await fs.realpath(quotedWs);
    const expectedEscaped = `'${canonicalQuoted.replace(/'/g, `'\\''`)}'`;
    expect(deliveredCalls[1].message).toContain('Paired round note');
    expect(deliveredCalls[1].message).toContain('[guidediff-pair]');
    expect(deliveredCalls[1].message).toContain(
      `guidediff guide brief --workspace ${expectedEscaped} --scope branch`,
    );
    expect(deliveredCalls[1].message).toContain(
      `guidediff guide put --workspace ${expectedEscaped} --scope branch --file <tmp-guide.json>`,
    );
  });

  it('degrades gracefully with 0 errors when Orca CLI is unavailable (GUIDEDIFF_DISABLE_ORCA=1)', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-no-orca-state-'));
    tempDirs.push(stateDir);
    const wsDir = await makeDummyGitWorkspace('gd-no-orca-ws-');
    const canonicalWs = await fs.realpath(wsDir);

    const store = new StateStore(stateDir);
    await store.recordRecentWorkspace(canonicalWs, 'recent-demo');

    let worktreeCalls = 0;
    const prevDisable = process.env.GUIDEDIFF_DISABLE_ORCA;
    process.env.GUIDEDIFF_DISABLE_ORCA = '1';

    try {
      running = await startReviewServer({
        port: 0,
        stateDir,
        cliBin: 'guidediff',
        listOrcaWorktreesFn: async () => {
          worktreeCalls += 1;
          return [];
        },
      });

      const hostHeader = `127.0.0.1:${running.port}`;
      const originHeader = `http://${hostHeader}`;

      // 1. /api/health reports orcaAvailable: false and cliBin
      const healthRes = await rawHttpRequest({
        port: running.port,
        method: 'GET',
        path: '/api/health',
        headers: { Host: hostHeader },
      });
      expect(healthRes.status).toBe(200);
      expect(JSON.parse(healthRes.body)).toMatchObject({
        ok: true,
        orcaAvailable: false,
        cliBin: 'guidediff',
      });

      // 2. /api/workspaces skips Orca worktree list and returns recent-workspaces.json cleanly
      const wsRes = await rawHttpRequest({
        port: running.port,
        method: 'GET',
        path: '/api/workspaces',
        headers: { Host: hostHeader },
      });
      expect(wsRes.status).toBe(200);
      expect(worktreeCalls).toBe(0);
      const wsBody = JSON.parse(wsRes.body);
      expect(wsBody.workspaces).toHaveLength(1);
      expect(wsBody.workspaces[0]).toMatchObject({
        path: canonicalWs,
        source: 'recent',
      });

      // 3. /api/orca/targets returns HTTP 200 with { orcaAvailable: false, sessions: [], bots: [] }
      const targetsRes = await rawHttpRequest({
        port: running.port,
        method: 'GET',
        path: `/api/orca/targets?ws=${encodeURIComponent(canonicalWs)}`,
        headers: { Host: hostHeader },
      });
      expect(targetsRes.status).toBe(200);
      expect(JSON.parse(targetsRes.body)).toEqual({
        orcaAvailable: false,
        sessions: [],
        bots: [],
      });

      // 4. /api/review includes orcaAvailable: false and cliBin
      const reviewRes = await rawHttpRequest({
        port: running.port,
        method: 'GET',
        path: `/api/review?ws=${encodeURIComponent(canonicalWs)}&scope=branch`,
        headers: { Host: hostHeader },
      });
      expect(reviewRes.status).toBe(200);
      const reviewBody = JSON.parse(reviewRes.body);
      expect(reviewBody.orcaAvailable).toBe(false);
      expect(reviewBody.cliBin).toBe('guidediff');

      // 5. POST /api/guide/request returns HTTP 503 when Orca is unavailable
      const guideReqRes = await rawHttpRequest({
        port: running.port,
        method: 'POST',
        path: '/api/guide/request',
        headers: {
          Host: hostHeader,
          Origin: originHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workspace: canonicalWs,
          scope: 'branch',
          targetType: 'session',
          targetId: 'any-sess',
        }),
      });
      expect(guideReqRes.status).toBe(503);
    } finally {
      if (prevDisable === undefined) delete process.env.GUIDEDIFF_DISABLE_ORCA;
      else process.env.GUIDEDIFF_DISABLE_ORCA = prevDisable;
    }
  });

  it('rejects concurrent POST /api/deliver requests for the same workspace with HTTP 409 and releases lock after completion', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ord-srv-deliver-lock-'));
    tempDirs.push(stateDir);
    const wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ord-ws-deliver-lock-'));
    tempDirs.push(wsDir);
    await fs.writeFile(path.join(wsDir, '.git'), 'gitdir: /tmp/fake\n', 'utf8');

    const mockTargets: OrcaTargetsResponse = {
      orcaAvailable: true,
      sessions: [
        {
          orcaSessionId: 'orca_session_id:sess-lock-1',
          kind: 'chat',
          agent: 'codex',
          state: 'idle',
          title: 'Lock Test Session',
          matchesWorkspace: true,
        },
      ],
      bots: [],
    };

    let releaseFirstDelivery!: () => void;
    let firstDeliveryStarted!: () => void;
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstDeliveryStarted = resolve;
    });
    let deliverCalls = 0;

    running = await startReviewServer({
      port: 0,
      stateDir,
      listOrcaTargetsFn: async () => mockTargets,
      deliverToOrcaTargetFn: async () => {
        deliverCalls += 1;
        if (deliverCalls === 1) {
          firstDeliveryStarted();
          await new Promise<void>((resolve) => {
            releaseFirstDelivery = resolve;
          });
        }
        return { ok: true, receipt: { id: `rcpt_${deliverCalls}` } };
      },
    });

    const hostHeader = `127.0.0.1:${running.port}`;
    const originHeader = `http://${hostHeader}`;
    const postHeaders = {
      Host: hostHeader,
      Origin: originHeader,
      'Content-Type': 'application/json',
    };

    // Create two unsent comments
    const c1 = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/comments',
      headers: postHeaders,
      body: JSON.stringify({
        ws: wsDir,
        scope: 'branch',
        repoId: 'demo',
        filePath: 'src/app.ts',
        side: 'new',
        startLine: 1,
        endLine: 1,
        body: 'First comment',
      }),
    });
    expect(c1.status).toBe(201);
    const c1Id = JSON.parse(c1.body).comment.id as string;

    const deliverPayload = JSON.stringify({
      ws: wsDir,
      scope: 'branch',
      target: { type: 'session', orcaSessionId: 'orca_session_id:sess-lock-1' },
      commentIds: [c1Id],
    });

    // Start first delivery (blocks on deferred promise)
    const firstReq = rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: postHeaders,
      body: deliverPayload,
    });

    await firstStartedPromise;

    // Concurrent second delivery for the same workspace must be rejected with 409 Conflict
    const secondRes = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: postHeaders,
      body: deliverPayload,
    });
    expect(secondRes.status).toBe(409);
    expect(deliverCalls).toBe(1);

    // Finish first delivery
    releaseFirstDelivery();
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(200);
    expect(deliverCalls).toBe(1);

    // Lock must be released: a new comment can now be delivered
    const c2 = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/comments',
      headers: postHeaders,
      body: JSON.stringify({
        ws: wsDir,
        scope: 'branch',
        repoId: 'demo',
        filePath: 'src/app.ts',
        side: 'new',
        startLine: 2,
        endLine: 2,
        body: 'Second comment',
      }),
    });
    expect(c2.status).toBe(201);
    const c2Id = JSON.parse(c2.body).comment.id as string;

    const thirdRes = await rawHttpRequest({
      port: running.port,
      method: 'POST',
      path: '/api/deliver',
      headers: postHeaders,
      body: JSON.stringify({
        ws: wsDir,
        scope: 'branch',
        target: { type: 'session', orcaSessionId: 'orca_session_id:sess-lock-1' },
        commentIds: [c2Id],
      }),
    });
    expect(thirdRes.status).toBe(200);
    expect(deliverCalls).toBe(2);
  });
});
