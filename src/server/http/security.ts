import type http from 'node:http';

export const LOOPBACK_HOST = '127.0.0.1';
export const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const LOOPBACK_HOST_HEADER_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

export interface CsrfCheckResult {
  allowed: boolean;
  reason?: string;
}

export function validateLoopbackHostHeader(headers: http.IncomingHttpHeaders): CsrfCheckResult {
  const host = typeof headers.host === 'string' ? headers.host.trim() : '';
  if (!host || !LOOPBACK_HOST_HEADER_RE.test(host)) {
    return {
      allowed: false,
      reason: `Rejected non-loopback Host header: ${host || '(missing)'}`,
    };
  }
  return { allowed: true };
}

/**
 * Guard mutating HTTP requests (POST/PUT/PATCH/DELETE) against DNS rebinding
 * and cross-origin CSRF. Only loopback Host and Origin are permitted.
 */
export function validateMutatingRequestHeaders(headers: http.IncomingHttpHeaders): CsrfCheckResult {
  const hostCheck = validateLoopbackHostHeader(headers);
  if (!hostCheck.allowed) return hostCheck;

  const secFetchSite =
    typeof headers['sec-fetch-site'] === 'string'
      ? headers['sec-fetch-site'].trim().toLowerCase()
      : '';
  if (secFetchSite === 'cross-site') {
    return {
      allowed: false,
      reason: 'Rejected cross-site Sec-Fetch-Site header',
    };
  }

  const origin = typeof headers.origin === 'string' ? headers.origin.trim() : '';
  if (origin) {
    try {
      const parsed = new URL(origin);
      const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
      const isLoopback =
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '[::1]' ||
        parsed.hostname === '::1';
      if (!isHttp || !isLoopback) {
        return {
          allowed: false,
          reason: `Rejected non-loopback Origin header: ${origin}`,
        };
      }
    } catch {
      return {
        allowed: false,
        reason: `Rejected invalid Origin header: ${origin}`,
      };
    }
  }

  return { allowed: true };
}

/**
 * Strict same-origin guard for endpoints that wake external Orca sessions/bots
 * (such as POST /api/guide/request and POST /api/deliver). Requires loopback Host,
 * non-cross-site Sec-Fetch-Site, and an exact matching Origin `http://<host>:<port>`.
 */
export function validateStrictSameOriginHeaders(
  headers: http.IncomingHttpHeaders,
  expectedPort?: number,
): CsrfCheckResult {
  const hostCheck = validateLoopbackHostHeader(headers);
  if (!hostCheck.allowed) return hostCheck;

  const host = (headers.host as string).trim();
  if (expectedPort) {
    const portMatch = host.match(/:(\d+)$/);
    const hostPort = portMatch ? Number.parseInt(portMatch[1], 10) : 80;
    if (hostPort !== expectedPort) {
      return {
        allowed: false,
        reason: `Rejected Host port mismatch: ${host}`,
      };
    }
  }

  const secFetchSite =
    typeof headers['sec-fetch-site'] === 'string'
      ? headers['sec-fetch-site'].trim().toLowerCase()
      : '';
  if (secFetchSite === 'cross-site') {
    return {
      allowed: false,
      reason: 'Rejected cross-site Sec-Fetch-Site header',
    };
  }

  const origin = typeof headers.origin === 'string' ? headers.origin.trim() : '';
  if (!origin) {
    return {
      allowed: false,
      reason: 'Missing required same-origin Origin header',
    };
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return {
      allowed: false,
      reason: `Rejected invalid Origin header: ${origin}`,
    };
  }

  if (parsedOrigin.protocol !== 'http:') {
    return {
      allowed: false,
      reason: `Rejected non-http Origin scheme: ${origin}`,
    };
  }

  const expectedOrigin = `http://${host.toLowerCase()}`;
  if (parsedOrigin.origin.toLowerCase() !== expectedOrigin) {
    return {
      allowed: false,
      reason: `Rejected mismatched Origin header: ${origin} (expected ${expectedOrigin})`,
    };
  }

  return { allowed: true };
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

export function sendError(res: http.ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message });
}

export async function readJsonBody<T = Record<string, unknown>>(
  req: http.IncomingMessage,
  options: {
    maxBytes?: number;
    requireJsonContentType?: boolean;
    allowEmpty?: boolean;
  } = {},
): Promise<T> {
  const { maxBytes = 2 * 1024 * 1024, requireJsonContentType = false, allowEmpty = true } = options;

  if (requireJsonContentType) {
    const rawCt =
      typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : '';
    const mediaType = rawCt.split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      throw new HttpError(415, 'Content-Type must be application/json');
    }
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpError(413, `Request body exceeds ${maxBytes} bytes limit`);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    if (!allowEmpty) {
      throw new HttpError(400, 'Request body is required');
    }
    return {} as T;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Malformed JSON request body');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'JSON request body must be an object');
  }

  return parsed as T;
}
