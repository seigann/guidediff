import { promises as fs } from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

export function resolveDefaultStaticDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Works from dist/server/http/staticAssets.js -> dist/web
  // and src/server/http/staticAssets.ts -> <repo>/dist/web
  const candidateFromDist = path.resolve(here, '..', '..', 'web');
  const candidateFromSrc = path.resolve(here, '..', '..', '..', 'dist', 'web');
  return here.includes(`${path.sep}dist${path.sep}`) ? candidateFromDist : candidateFromSrc;
}

export async function serveStaticAsset(
  res: http.ServerResponse,
  method: string,
  pathname: string,
  staticDir: string,
): Promise<void> {
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405);
    res.end();
    return;
  }

  const relAsset = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolvedStaticRoot = path.resolve(staticDir);
  let filePath = path.resolve(resolvedStaticRoot, relAsset);

  if (filePath !== resolvedStaticRoot && !filePath.startsWith(`${resolvedStaticRoot}${path.sep}`)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let exists = await fs
    .stat(filePath)
    .then((s) => s.isFile())
    .catch(() => false);

  if (!exists) {
    filePath = path.join(resolvedStaticRoot, 'index.html');
    exists = await fs
      .stat(filePath)
      .then((s) => s.isFile())
      .catch(() => false);
  }

  if (!exists) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('UI bundle not built. Run `pnpm build` first.');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const data = await fs.readFile(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
  });
  res.end(method === 'HEAD' ? undefined : data);
}
