import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatReviewNotes,
  getUnsentComments,
} from '../shared/commentFormat.js';
import {
  buildGuideRequestInstruction,
  buildGuideSyncFooter,
  stripSessionPrefix,
} from '../shared/guideFormat.js';
import {
  APP_VERSION,
  type CommentSide,
  type DeliverRequest,
  type DeliverResponse,
  type DeliveryTargetRequest,
  type DiffScope,
  type GuideRequestPayload,
  type GuideRequestResponse,
  type OrcaTargetsResponse,
  type WorkspaceListItem,
  type WorkspaceReviewResponse,
  type WorkspaceTopology,
} from '../shared/types.js';
import {
  getFileContent,
  getRepoDiffSummary,
  getSingleFileDiff,
} from './gitDiff.js';
import { collectWorkspaceScanErrors, reconcileGuide } from './guide.js';
import {
  deliverToOrcaTarget,
  isOrcaCliAvailable,
  listOrcaTargets,
  listOrcaWorktrees,
} from './orcaCli.js';
import { resolveInstalledCliBin, StateStore } from './stateStore.js';
import {
  detectWorkspaceTopology,
  resolveCanonicalWorkspaceRoot,
  WorkspacePathError,
} from './workspace.js';

export const DEFAULT_PORT = 19430;
export const LOOPBACK_HOST = '127.0.0.1';

const LOOPBACK_HOST_HEADER_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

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

export function validateLoopbackHostHeader(
  headers: http.IncomingHttpHeaders,
): CsrfCheckResult {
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
export function validateMutatingRequestHeaders(
  headers: http.IncomingHttpHeaders,
): CsrfCheckResult {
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
 * (such as POST /api/guide/request). Requires loopback Host, non-cross-site
 * Sec-Fetch-Site, and an exact matching Origin `http://<host>:<port>`.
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

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody<T = Record<string, unknown>>(
  req: http.IncomingMessage,
  options: {
    maxBytes?: number;
    requireJsonContentType?: boolean;
    allowEmpty?: boolean;
  } = {},
): Promise<T> {
  const {
    maxBytes = 2 * 1024 * 1024,
    requireJsonContentType = false,
    allowEmpty = true,
  } = options;

  if (requireJsonContentType) {
    const rawCt =
      typeof req.headers['content-type'] === 'string'
        ? req.headers['content-type']
        : '';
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

function parseScope(raw: string | null): DiffScope {
  return raw === 'uncommitted' ? 'uncommitted' : 'branch';
}

function parseStrictScopeParam(raw: unknown): DiffScope {
  if (raw === 'branch' || raw === 'uncommitted') {
    return raw;
  }
  throw new HttpError(
    400,
    `Invalid scope "${String(raw ?? '')}". Expected "branch" or "uncommitted".`,
  );
}

function resolveAuthoritativeTarget(params: {
  targets: OrcaTargetsResponse;
  targetType: 'session' | 'bot';
  targetId: string;
  chatMode?: 'home' | 'new';
}): DeliveryTargetRequest {
  const { targets, targetType, targetId, chatMode } = params;
  if (!targets.orcaAvailable) {
    throw new HttpError(503, targets.error || 'Local Orca runtime is unavailable');
  }

  if (targetType === 'session') {
    const requestedId = stripSessionPrefix(targetId.trim());
    const session = targets.sessions.find(
      (s) => stripSessionPrefix(s.orcaSessionId) === requestedId,
    );
    if (!session) {
      throw new HttpError(
        404,
        `Selected Orca session not found or no longer active: ${targetId}`,
      );
    }
    return {
      type: 'session',
      orcaSessionId: session.orcaSessionId,
      kind: session.kind,
      label: `${session.agent} · ${session.title}`,
    };
  }

  const requestedBot = targetId.trim();
  const bot = targets.bots.find(
    (b) => b.id === requestedBot || b.name === requestedBot,
  );
  if (!bot) {
    throw new HttpError(404, `Selected Orca bot not found: ${requestedBot}`);
  }
  if (bot.paused) {
    throw new HttpError(409, `Selected Orca bot "${bot.name}" is paused`);
  }
  const resolvedMode = chatMode ?? 'home';
  return {
    type: 'bot',
    botName: bot.name,
    chatMode: resolvedMode,
    label:
      resolvedMode === 'new'
        ? `bot:${bot.name} (新建专题会话)`
        : `bot:${bot.name} (主会话)`,
  };
}

export interface ReviewServerOptions {
  port?: number;
  defaultWorkspace?: string;
  staticDir?: string;
  stateDir?: string;
  cliBin?: string;
  /** Optional dependency injection hooks for tests */
  isOrcaAvailableFn?: () => boolean;
  listOrcaWorktreesFn?: () => Promise<WorkspaceListItem[]>;
  listOrcaTargetsFn?: (
    wsPath: string,
    topology?: WorkspaceTopology,
  ) => Promise<OrcaTargetsResponse>;
  deliverToOrcaTargetFn?: (params: {
    target: DeliveryTargetRequest;
    message: string;
    subject: string;
  }) => Promise<{ ok: boolean; receipt?: unknown; error?: string }>;
}

export interface RunningReviewServer {
  server: http.Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

export function resolveDefaultStaticDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Works from dist/server/index.js -> dist/web and src/server/index.ts -> ../../dist/web
  const candidateFromDist = path.resolve(here, '..', 'web');
  const candidateFromSrc = path.resolve(here, '..', '..', 'dist', 'web');
  return here.includes(`${path.sep}dist${path.sep}`)
    ? candidateFromDist
    : candidateFromSrc;
}

export function createReviewHttpServer(options: ReviewServerOptions = {}): http.Server {
  const stateStore = new StateStore(options.stateDir);
  const staticDir = options.staticDir ?? resolveDefaultStaticDir();
  const defaultWorkspace = options.defaultWorkspace
    ? path.resolve(options.defaultWorkspace)
    : undefined;
  const checkOrcaAvailable = options.isOrcaAvailableFn ?? isOrcaCliAvailable;
  const getWorktrees = options.listOrcaWorktreesFn ?? listOrcaWorktrees;
  const getTargets = options.listOrcaTargetsFn ?? listOrcaTargets;
  const deliver = options.deliverToOrcaTargetFn ?? deliverToOrcaTarget;
  const getCliBin = () => options.cliBin ?? resolveInstalledCliBin();

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', `http://${LOOPBACK_HOST}`);
    const pathname = url.pathname;

    // Enforce loopback Host check on ALL /api/* routes (reads + writes)
    if (pathname.startsWith('/api/')) {
      const hostCheck = validateLoopbackHostHeader(req.headers);
      if (!hostCheck.allowed) {
        sendJson(res, 403, { error: hostCheck.reason || 'Forbidden' });
        return;
      }
    }

    // CSRF / Host / Origin check on all mutating requests
    if (MUTATING_METHODS.has(method)) {
      const check = validateMutatingRequestHeaders(req.headers);
      if (!check.allowed) {
        sendJson(res, 403, { error: check.reason || 'Forbidden' });
        return;
      }
    }

    try {
      // --- API Routes ---
      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          host: LOOPBACK_HOST,
          defaultWorkspace: defaultWorkspace ?? null,
          orcaAvailable: checkOrcaAvailable(),
          cliBin: getCliBin(),
        });
        return;
      }

      if (pathname === '/api/workspaces' && method === 'GET') {
        const [orcaList, recentList] = await Promise.all([
          checkOrcaAvailable() ? getWorktrees() : Promise.resolve([]),
          stateStore.listRecentWorkspaces(),
        ]);
        const merged = new Map<string, WorkspaceListItem>();
        for (const item of orcaList) {
          merged.set(path.resolve(item.path), item);
        }
        for (const item of recentList) {
          const key = path.resolve(item.path);
          if (!merged.has(key)) {
            merged.set(key, item);
          }
        }
        const workspaces = Array.from(merged.values()).sort(
          (a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0),
        );
        sendJson(res, 200, {
          workspaces,
          defaultWorkspace: defaultWorkspace ?? workspaces[0]?.path ?? null,
        });
        return;
      }

      if (pathname === '/api/review' && method === 'GET') {
        const wsParam = url.searchParams.get('ws') || defaultWorkspace;
        if (!wsParam) {
          sendJson(res, 400, { error: 'Missing required query parameter: ws' });
          return;
        }
        const scope = parseScope(url.searchParams.get('scope'));
        const topology = await detectWorkspaceTopology(wsParam);
        await stateStore.recordRecentWorkspace(topology.rootPath, topology.displayName);

        const [wsState, storedGuide] = await Promise.all([
          stateStore.getWorkspaceState(topology.rootPath),
          stateStore.getGuide(topology.rootPath, scope),
        ]);
        const isMultiRepo = topology.mode === 'multi-repo';

        const repos = await Promise.all(
          topology.members.map((member) =>
            getRepoDiffSummary({
              member,
              isMultiRepo,
              scope,
              viewedMap: wsState.viewed,
            }),
          ),
        );

        // Sort: repos with changes first (preserve member order inside group), 0-change repos at bottom
        repos.sort((a, b) => {
          const aHas = a.totalChangedFiles > 0 ? 0 : 1;
          const bHas = b.totalChangedFiles > 0 ? 0 : 1;
          if (aHas !== bHas) return aHas - bHas;
          return 0;
        });

        let totalFiles = 0;
        let viewedFiles = 0;
        let changedSinceViewedFiles = 0;
        let totalAdditions = 0;
        let totalDeletions = 0;
        let activeRepoCount = 0;
        let zeroChangeRepoCount = 0;

        for (const repo of repos) {
          if (repo.totalChangedFiles > 0) activeRepoCount += 1;
          else zeroChangeRepoCount += 1;
          totalAdditions += repo.additions;
          totalDeletions += repo.deletions;
          for (const f of repo.files) {
            totalFiles += 1;
            if (f.viewedStatus === 'viewed') viewedFiles += 1;
            if (f.viewedStatus === 'changed-since-viewed') {
              changedSinceViewedFiles += 1;
            }
          }
        }

        const allLiveFiles = repos.flatMap((r) => r.files);
        const scanErrors = collectWorkspaceScanErrors(topology, repos);
        const guide = reconcileGuide(storedGuide, allLiveFiles, scanErrors);

        const response: WorkspaceReviewResponse = {
          workspaceRoot: topology.rootPath,
          workspace: topology,
          scope,
          generatedAt: new Date().toISOString(),
          orcaAvailable: checkOrcaAvailable(),
          cliBin: getCliBin(),
          repos,
          comments: wsState.comments,
          summary: {
            totalFiles,
            viewedFiles,
            changedSinceViewedFiles,
            totalAdditions,
            totalDeletions,
            activeRepoCount,
            zeroChangeRepoCount,
          },
          guide,
          ...(scanErrors.length > 0
            ? { scanIncomplete: true, scanErrors }
            : {}),
        };

        sendJson(res, 200, response);
        return;
      }

      if (pathname === '/api/file-diff' && method === 'GET') {
        const wsParam = url.searchParams.get('ws') || defaultWorkspace;
        const repoId = url.searchParams.get('repo');
        const filePath = url.searchParams.get('path');
        const oldPath = url.searchParams.get('oldPath') || undefined;
        const scope = parseScope(url.searchParams.get('scope'));
        if (!wsParam || !repoId || !filePath) {
          sendJson(res, 400, { error: 'Missing required params: ws, repo, path' });
          return;
        }
        const topology = await detectWorkspaceTopology(wsParam);
        const member = topology.members.find((m) => m.id === repoId);
        if (!member) {
          sendJson(res, 404, { error: `Repo not found in workspace: ${repoId}` });
          return;
        }
        const diff = await getSingleFileDiff({ member, scope, filePath, oldPath });
        sendJson(res, 200, diff);
        return;
      }

      if (pathname === '/api/file-content' && method === 'GET') {
        const wsParam = url.searchParams.get('ws') || defaultWorkspace;
        const repoId = url.searchParams.get('repo');
        const filePath = url.searchParams.get('path');
        const oldPath = url.searchParams.get('oldPath') || undefined;
        const scope = parseScope(url.searchParams.get('scope'));
        const side: CommentSide =
          url.searchParams.get('side') === 'old' ? 'old' : 'new';
        if (!wsParam || !repoId || !filePath) {
          sendJson(res, 400, { error: 'Missing required params: ws, repo, path' });
          return;
        }
        const topology = await detectWorkspaceTopology(wsParam);
        const member = topology.members.find((m) => m.id === repoId);
        if (!member) {
          sendJson(res, 404, { error: `Repo not found in workspace: ${repoId}` });
          return;
        }
        const content = await getFileContent({
          member,
          scope,
          filePath,
          side,
          oldPath,
        });
        sendJson(res, 200, content);
        return;
      }

      if (pathname === '/api/state/viewed' && method === 'POST') {
        const body = await readJsonBody<{
          ws?: string;
          scope?: DiffScope;
          repoId?: string;
          filePath?: string;
          fingerprint?: string;
          viewed?: boolean;
        }>(req);
        if (!body.ws || !body.repoId || !body.filePath || !body.fingerprint) {
          sendJson(res, 400, {
            error: 'Missing required fields: ws, repoId, filePath, fingerprint',
          });
          return;
        }
        const canonicalWs = await resolveCanonicalWorkspaceRoot(body.ws);
        const scope = parseScope(body.scope ?? null);
        const result = await stateStore.setViewed({
          workspacePath: canonicalWs,
          scope,
          repoId: body.repoId,
          filePath: body.filePath,
          fingerprint: body.fingerprint,
          viewed: Boolean(body.viewed),
        });
        sendJson(res, 200, {
          ok: true,
          viewedStatus: body.viewed ? 'viewed' : 'unviewed',
          viewedAt: result.viewedAt,
        });
        return;
      }

      if (pathname === '/api/comments' && method === 'POST') {
        const body = await readJsonBody<{
          ws?: string;
          scope?: DiffScope;
          repoId?: string;
          repoName?: string;
          filePath?: string;
          prefixedPath?: string;
          side?: CommentSide;
          startLine?: number;
          endLine?: number;
          codeSnippet?: string;
          body?: string;
        }>(req);
        if (
          !body.ws ||
          !body.repoId ||
          !body.filePath ||
          typeof body.startLine !== 'number' ||
          typeof body.endLine !== 'number' ||
          !body.body?.trim()
        ) {
          sendJson(res, 400, { error: 'Invalid comment payload' });
          return;
        }
        const canonicalWs = await resolveCanonicalWorkspaceRoot(body.ws);
        const saved = await stateStore.addComment({
          workspacePath: canonicalWs,
          scope: parseScope(body.scope ?? null),
          repoId: body.repoId,
          repoName: body.repoName || body.repoId,
          filePath: body.filePath,
          prefixedPath: body.prefixedPath || body.filePath,
          side: body.side === 'old' ? 'old' : 'new',
          startLine: body.startLine,
          endLine: body.endLine,
          codeSnippet: body.codeSnippet,
          body: body.body,
        });
        sendJson(res, 201, saved);
        return;
      }

      const commentIdMatch = pathname.match(/^\/api\/comments\/([^/]+)$/);
      if (commentIdMatch && method === 'PUT') {
        const commentId = decodeURIComponent(commentIdMatch[1]);
        const body = await readJsonBody<{ ws?: string; body?: string }>(req);
        if (!body.ws || !body.body?.trim()) {
          sendJson(res, 400, { error: 'Missing ws or body' });
          return;
        }
        const canonicalWs = await resolveCanonicalWorkspaceRoot(body.ws);
        const updated = await stateStore.updateComment({
          workspacePath: canonicalWs,
          commentId,
          body: body.body,
        });
        if (!updated.comment) {
          sendJson(res, 404, { error: 'Comment not found' });
          return;
        }
        sendJson(res, 200, updated);
        return;
      }

      if (commentIdMatch && method === 'DELETE') {
        const commentId = decodeURIComponent(commentIdMatch[1]);
        const wsParam = url.searchParams.get('ws');
        if (!wsParam) {
          sendJson(res, 400, { error: 'Missing required query parameter: ws' });
          return;
        }
        const canonicalWs = await resolveCanonicalWorkspaceRoot(wsParam);
        const deleted = await stateStore.deleteComment({
          workspacePath: canonicalWs,
          commentId,
        });
        sendJson(res, 200, deleted);
        return;
      }

      if (pathname === '/api/orca/targets' && method === 'GET') {
        if (!checkOrcaAvailable() && !options.listOrcaTargetsFn) {
          sendJson(res, 200, {
            orcaAvailable: false,
            sessions: [],
            bots: [],
          } satisfies OrcaTargetsResponse);
          return;
        }
        const wsParam = url.searchParams.get('ws') || defaultWorkspace || process.cwd();
        const topology = await detectWorkspaceTopology(wsParam).catch(() => undefined);
        const canonicalWs = topology?.rootPath ?? wsParam;
        const targets = await getTargets(canonicalWs, topology);
        sendJson(res, 200, targets);
        return;
      }

      if (pathname === '/api/guide/request' && method === 'POST') {
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : undefined;
        const strictCheck = validateStrictSameOriginHeaders(req.headers, actualPort);
        if (!strictCheck.allowed) {
          sendJson(res, 403, { error: strictCheck.reason || 'Forbidden' });
          return;
        }

        const body = await readJsonBody<Partial<GuideRequestPayload>>(req, {
          requireJsonContentType: true,
          maxBytes: 64 * 1024,
          allowEmpty: false,
        });

        if (typeof body.workspace !== 'string' || !body.workspace.trim()) {
          throw new HttpError(400, 'Missing required field: workspace');
        }
        const scope = parseStrictScopeParam(body.scope);
        if (body.targetType !== 'session' && body.targetType !== 'bot') {
          throw new HttpError(
            400,
            'Invalid targetType. Expected "session" or "bot".',
          );
        }
        if (typeof body.targetId !== 'string' || !body.targetId.trim()) {
          throw new HttpError(400, 'Missing required field: targetId');
        }
        if (
          body.targetType === 'bot' &&
          body.chatMode !== undefined &&
          body.chatMode !== 'home' &&
          body.chatMode !== 'new'
        ) {
          throw new HttpError(
            400,
            'Invalid chatMode for bot target. Expected "home" or "new".',
          );
        }

        const topology = await detectWorkspaceTopology(body.workspace);
        const targets = await getTargets(topology.rootPath, topology);
        const resolvedTarget = resolveAuthoritativeTarget({
          targets,
          targetType: body.targetType,
          targetId: body.targetId,
          chatMode: body.targetType === 'bot' ? body.chatMode : undefined,
        });

        const instruction = buildGuideRequestInstruction(
          topology.rootPath,
          scope,
          getCliBin(),
        );
        const subject = `Review Guide Request (${topology.displayName}, ${scope})`;
        const delivery = await deliver({
          target: resolvedTarget,
          message: instruction,
          subject,
        });

        if (!delivery.ok) {
          sendJson(res, 502, {
            error: delivery.error || 'Failed to deliver guide request to Orca target',
          });
          return;
        }

        const response: GuideRequestResponse = {
          ok: true,
          targetLabel: resolvedTarget.label,
          workspaceRoot: topology.rootPath,
          scope,
          receipt: delivery.receipt,
        };
        sendJson(res, 200, response);
        return;
      }

      if (pathname === '/api/deliver' && method === 'POST') {
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : undefined;
        const strictCheck = validateStrictSameOriginHeaders(req.headers, actualPort);
        if (!strictCheck.allowed) {
          sendJson(res, 403, { error: strictCheck.reason || 'Forbidden' });
          return;
        }

        const body = await readJsonBody<Partial<DeliverRequest>>(req, {
          requireJsonContentType: true,
          allowEmpty: false,
        });
        if (typeof body.ws !== 'string' || !body.ws.trim()) {
          throw new HttpError(400, 'Missing required field: ws');
        }
        if (!body.target || typeof body.target !== 'object') {
          throw new HttpError(400, 'Missing required field: target');
        }

        const explicitScope =
          body.scope !== undefined ? parseStrictScopeParam(body.scope) : undefined;

        const rawTarget = body.target as Partial<DeliveryTargetRequest>;
        let targetType: 'session' | 'bot';
        let targetId: string;
        let botChatMode: 'home' | 'new' | undefined;
        if (rawTarget.type === 'session') {
          if (
            typeof rawTarget.orcaSessionId !== 'string' ||
            !rawTarget.orcaSessionId.trim()
          ) {
            throw new HttpError(400, 'Missing required field: target.orcaSessionId');
          }
          targetType = 'session';
          targetId = rawTarget.orcaSessionId;
        } else if (rawTarget.type === 'bot') {
          if (typeof rawTarget.botName !== 'string' || !rawTarget.botName.trim()) {
            throw new HttpError(400, 'Missing required field: target.botName');
          }
          if (
            rawTarget.chatMode !== undefined &&
            rawTarget.chatMode !== 'home' &&
            rawTarget.chatMode !== 'new'
          ) {
            throw new HttpError(
              400,
              'Invalid chatMode for bot target. Expected "home" or "new".',
            );
          }
          targetType = 'bot';
          targetId = rawTarget.botName;
          botChatMode = rawTarget.chatMode;
        } else {
          throw new HttpError(
            400,
            'Invalid target.type. Expected "session" or "bot".',
          );
        }

        const topology = await detectWorkspaceTopology(body.ws);
        const wsState = await stateStore.getWorkspaceState(topology.rootPath);
        const requestedIds = new Set(Array.isArray(body.commentIds) ? body.commentIds : []);
        const candidates =
          requestedIds.size > 0
            ? wsState.comments.filter((c) => requestedIds.has(c.id))
            : getUnsentComments(wsState.comments);

        if (candidates.length === 0) {
          sendJson(res, 400, { error: 'No unsent comments selected for delivery' });
          return;
        }

        const candidateScopes = new Set(candidates.map((c) => c.scope));
        const resolvedScope: DiffScope =
          explicitScope ??
          (candidateScopes.size === 1 ? candidates[0].scope : 'branch');

        const [targets, existingGuide] = await Promise.all([
          getTargets(topology.rootPath, topology),
          stateStore.getGuide(topology.rootPath, resolvedScope),
        ]);

        const resolvedTarget = resolveAuthoritativeTarget({
          targets,
          targetType,
          targetId,
          chatMode: botChatMode,
        });

        const formattedMessage = formatReviewNotes(candidates, {
          isMultiRepo: topology.mode === 'multi-repo',
          workspaceName: topology.displayName,
          headerNote: body.headerNote,
          footerNote: existingGuide
            ? buildGuideSyncFooter(topology.rootPath, resolvedScope, getCliBin())
            : undefined,
        });

        const subject =
          body.subject?.trim() ||
          `Code Review Notes (${topology.displayName}, ${candidates.length} notes)`;

        const delivery = await deliver({
          target: resolvedTarget,
          message: formattedMessage,
          subject,
        });

        if (!delivery.ok) {
          sendJson(res, 502, {
            error: delivery.error || 'Failed to deliver notes to Orca target',
          });
          return;
        }

        const updatedComments = await stateStore.markCommentsSent({
          workspacePath: topology.rootPath,
          commentIds: candidates.map((c) => c.id),
          sentTo: resolvedTarget.label,
        });

        const response: DeliverResponse = {
          ok: true,
          deliveredCount: candidates.length,
          targetLabel: resolvedTarget.label,
          formattedMessage,
          comments: updatedComments,
          receipt: delivery.receipt,
        };
        sendJson(res, 200, response);
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
        return;
      }

      // --- Static UI Assets ---
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405);
        res.end();
        return;
      }

      const relAsset = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolvedStaticRoot = path.resolve(staticDir);
      let filePath = path.resolve(resolvedStaticRoot, relAsset);

      if (!filePath.startsWith(resolvedStaticRoot)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      let exists = await fs
        .stat(filePath)
        .then((s) => s.isFile())
        .catch(() => false);

      if (!exists) {
        // SPA fallback
        filePath = path.join(resolvedStaticRoot, 'index.html');
        exists = await fs
          .stat(filePath)
          .then((s) => s.isFile())
          .catch(() => false);
      }

      if (!exists) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('UI bundle not built. Run `npm run build` first.');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const data = await fs.readFile(filePath);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control':
          ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
      });
      res.end(method === 'HEAD' ? undefined : data);
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      if (err instanceof WorkspacePathError) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : 'Internal server error';
      sendJson(res, 500, { error: message });
    }
  });

  return server;
}

export async function startReviewServer(
  options: ReviewServerOptions = {},
): Promise<RunningReviewServer> {
  const port = options.port ?? DEFAULT_PORT;
  const server = createReviewHttpServer(options);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, LOOPBACK_HOST, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://${LOOPBACK_HOST}:${actualPort}`;

  return {
    server,
    host: LOOPBACK_HOST,
    port: actualPort,
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
