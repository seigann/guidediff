import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RunningReviewServer, startReviewServer } from '../src/server/index.js';
import { scanDiffLines } from '../src/server/search.js';
import { literalMatcher, type SearchResponse } from '../src/shared/codeSearch.js';
import type { WorkspaceReviewResponse } from '../src/shared/types.js';

const run = promisify(execFile);
const tempDirs: string[] = [];
let server: RunningReviewServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const temporary of tempDirs.splice(0))
    await fs.rm(temporary, { recursive: true, force: true });
});

async function fixture() {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'guidediff-search-'));
  tempDirs.push(temporary);
  const ws = path.join(temporary, 'review');
  await run('git', ['init', '-b', 'main', ws]);
  const git = (...args: string[]) => run('git', ['-C', ws, ...args]);
  await fs.writeFile(path.join(ws, 'ambiguous:label.ts'), 'before needle\nordinary context\n');
  await fs.writeFile(path.join(ws, 'removed.ts'), 'needle on deleted side\n');
  await fs.writeFile(path.join(ws, 'same.ts'), 'needle outside changed set\n');
  await fs.writeFile(path.join(ws, 'before.ts'), 'needle for rename\nsteady line\nthird line\n');
  await fs.writeFile(path.join(ws, 'recreated.ts'), 'needle old file\n');
  await git('add', '.');
  await git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-m',
    'fixture',
  );
  await fs.writeFile(
    path.join(ws, 'ambiguous:label.ts'),
    'after needle\nordinary context\n++ needle resembles file header\n',
  );
  await git('rm', 'removed.ts', 'recreated.ts');
  await git('mv', 'before.ts', 'after.ts');
  await fs.writeFile(
    path.join(ws, 'after.ts'),
    'needle for rename\nsteady line\nthird line changed\n',
  );
  await fs.writeFile(path.join(ws, 'recreated.ts'), 'needle new untracked side\n');
  const outside = path.join(temporary, 'outside.txt');
  await fs.writeFile(outside, 'needle must not cross the workspace boundary\n');
  await fs.symlink(outside, path.join(ws, 'symbolic.txt'));
  await fs.writeFile(path.join(ws, 'binary.dat'), Buffer.from('needle\0binary'));
  await fs.writeFile(path.join(ws, 'long.txt'), 'x'.repeat(18_000) + 'needle\nneedle after long\n');
  await fs.writeFile(path.join(ws, 'many.txt'), 'needle\n'.repeat(65));
  server = await startReviewServer({
    port: 0,
    stateDir: path.join(temporary, 'state'),
    defaultWorkspace: ws,
    isOrcaAvailableFn: () => false,
  });
  const url = (extra: Record<string, string> = {}) =>
    server!.url +
    '/api/search?' +
    new URLSearchParams({
      ws,
      scope: 'branch',
      q: 'needle',
      ...extra,
    });
  return { ws, temporary, url };
}

describe('controlled code search', () => {
  it('uses exact change-list IDs including colons and delivers side-specific coordinates', async () => {
    const { ws, url } = await fixture();
    const review = (await (
      await fetch(server!.url + '/api/review?' + new URLSearchParams({ ws }))
    ).json()) as WorkspaceReviewResponse;
    const fileId = 'review:ambiguous:label.ts';
    const response = await fetch(url({ fileId, snapshotDigest: review.searchSnapshotDigest! }));
    expect(response.status).toBe(200);
    const result = (await response.json()) as SearchResponse;
    expect(result.snapshotDigest).toBe(review.searchSnapshotDigest);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].matches).toMatchObject([
      { fileId, oldLine: 1, newLine: null, matchSide: 'old', lineText: 'before needle' },
      { fileId, oldLine: null, newLine: 1, matchSide: 'new', lineText: 'after needle' },
      {
        fileId,
        oldLine: null,
        newLine: 3,
        matchSide: 'new',
        lineText: '++ needle resembles file header',
      },
    ]);
    const context = (await (await fetch(url({ fileId, q: 'context' }))).json()) as SearchResponse;
    expect(context.groups[0].matches[0]).toMatchObject({
      oldLine: 2,
      newLine: 2,
      matchSide: 'context',
    });
    expect((await fetch(url({ fileId: 'review:same.ts' }))).status).toBe(404);
    expect((await fetch(url({ fileId: 'review:../outside.txt' }))).status).toBe(404);
    expect((await fetch(url({ scope: 'other' }))).status).toBe(400);
    expect((await fetch(url({ limit: '501' }))).status).toBe(400);
    expect((await fetch(url({ q: '   ' }))).status).toBe(400);
    expect((await fetch(url({ q: 'x'.repeat(201) }))).status).toBe(400);
    const literal = (await (await fetch(url({ fileId, q: '.*[a-z]' }))).json()) as SearchResponse;
    expect(literal.totalMatches).toBe(0);
    await fs.writeFile(path.join(ws, 'ambiguous:label.ts'), 'another needle\n');
    expect((await fetch(url({ fileId, snapshotDigest: result.snapshotDigest }))).status).toBe(409);
  });

  it('skips unsafe and overlong input while searching both modes and caps hits per file', async () => {
    const { url } = await fixture();
    for (const mode of ['files', 'diff']) {
      const response = await fetch(url({ mode }));
      expect(response.status).toBe(200);
      const result = (await response.json()) as SearchResponse;
      expect(result.skippedFileCount).toBeGreaterThanOrEqual(3);
      expect(result.truncated).toBe(true);
      expect(result.groups.find((group) => group.path === 'binary.dat')).toBeUndefined();
      expect(result.groups.find((group) => group.path === 'symbolic.txt')).toBeUndefined();
      expect(result.groups.find((group) => group.path === 'long.txt')?.matches).toMatchObject([
        { newLine: 2, lineText: 'needle after long' },
      ]);
      expect(result.groups.find((group) => group.path === 'many.txt')?.matches).toHaveLength(50);
      expect(result.groups.find((group) => group.path === 'removed.ts')?.matches).toMatchObject([
        { oldLine: 1, newLine: null, matchSide: 'old' },
      ]);
      expect(result.groups.find((group) => group.path === 'after.ts')).toBeDefined();
      expect(result.groups.find((group) => group.path === 'before.ts')).toBeUndefined();
      expect(result.groups.filter((group) => group.path === 'recreated.ts')).toHaveLength(1);
      expect(
        result.groups
          .find((group) => group.path === 'recreated.ts')
          ?.matches.map((hit) => hit.matchSide),
      ).toEqual(mode === 'diff' ? ['old', 'new'] : ['new']);
    }
  });

  it('counts diff body markers and chunk-split long lines without interpreting them as headers', async () => {
    const patch =
      [
        'diff --git a/file b/file',
        '--- a/file',
        '+++ b/file',
        '@@ -8,4 +9,4 @@',
        '--- looks like a header',
        '+++ looks like a header',
        '-' + 'x'.repeat(18_000),
        '+' + 'x'.repeat(18_000),
        ' context line',
        '\\ No newline at end of file',
        '-last old',
        '+last new',
      ].join('\n') + '\n';
    const chunks: Buffer[] = [];
    for (let i = 0; i < patch.length; i += 257) chunks.push(Buffer.from(patch.slice(i, i + 257)));
    const found: unknown[] = [];
    const result = await scanDiffLines(Readable.from(chunks), (line, coordinates) => {
      found.push({ line, ...coordinates });
    });
    expect(result.skipped).toBe(true);
    expect(found).toEqual([
      { line: '-- looks like a header', oldLine: 8, newLine: null },
      { line: '++ looks like a header', oldLine: null, newLine: 9 },
      { line: 'context line', oldLine: 10, newLine: 11 },
      { line: 'last old', oldLine: 11, newLine: null },
      { line: 'last new', oldLine: null, newLine: 12 },
    ]);
    expect([...literalMatcher('İx', false)('needle İX literal')]).toEqual([{ start: 7, end: 9 }]);
  });

  it('kills the streaming Git child when the HTTP client closes during a search', async () => {
    const { temporary, url } = await fixture();
    const bin = path.join(temporary, 'bin');
    await fs.mkdir(bin);
    const marker = path.join(temporary, 'child-pid');
    const originalPath = process.env.PATH ?? '';
    const { stdout } = await run('which', ['git']);
    const real = stdout.trim();
    await fs.writeFile(
      path.join(bin, 'git'),
      [
        '#!' + process.execPath,
        'const { writeFileSync } = require("node:fs");',
        'const { spawnSync } = require("node:child_process");',
        'const args = process.argv.slice(2);',
        'if (args.includes("--patch")) {',
        '  writeFileSync(' + JSON.stringify(marker) + ', String(process.pid));',
        '  setInterval(() => {}, 1000);',
        '} else {',
        '  const result = spawnSync(' + JSON.stringify(real) + ', args, { stdio: "inherit" });',
        '  process.exit(result.status ?? 1);',
        '}',
      ].join('\n'),
      { mode: 0o755 },
    );
    process.env.PATH = bin + path.delimiter + originalPath;
    const request = http.get(url({ fileId: 'review:ambiguous:label.ts' }));
    request.on('error', () => undefined);
    let pid = 0;
    try {
      await vi.waitFor(async () => {
        pid = Number(await fs.readFile(marker, 'utf8'));
        expect(pid).toBeGreaterThan(0);
      });
      request.destroy();
      await vi.waitFor(() => {
        expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
      });
    } finally {
      request.destroy();
      process.env.PATH = originalPath;
      if (pid) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* already exited */
        }
      }
    }
    expect((await fetch(url({ fileId: 'review:ambiguous:label.ts' }))).status).toBe(200);
  });
});
