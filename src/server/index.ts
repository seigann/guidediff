import http from 'node:http';
import path from 'node:path';
import type {
  DeliveryTargetRequest,
  OrcaTargetsResponse,
  WorkspaceListItem,
  WorkspaceTopology,
} from '../shared/types.js';
import {
  type CsrfCheckResult,
  HttpError,
  LOOPBACK_HOST,
  MUTATING_METHODS,
  sendError,
  validateLoopbackHostHeader,
  validateMutatingRequestHeaders,
  validateStrictSameOriginHeaders,
} from './http/security.js';
import { resolveDefaultStaticDir, serveStaticAsset } from './http/staticAssets.js';
import {
  deliverToOrcaTarget,
  isOrcaCliAvailable,
  listOrcaTargets,
  listOrcaWorktrees,
} from './orcaCli.js';
import type { ReviewRouteContext } from './routes/context.js';
import { handleOrcaRoutes } from './routes/orca.js';
import { handleReviewRoutes } from './routes/review.js';
import { handleWorkspaceRoutes } from './routes/workspaces.js';
import { resolveInstalledCliBin, StateStore } from './stateStore.js';
import { WorkspacePathError } from './workspace.js';

export const DEFAULT_PORT = 19430;
export {
  type CsrfCheckResult,
  HttpError,
  LOOPBACK_HOST,
  resolveDefaultStaticDir,
  validateLoopbackHostHeader,
  validateMutatingRequestHeaders,
  validateStrictSameOriginHeaders,
};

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

export function createReviewHttpServer(options: ReviewServerOptions = {}): http.Server {
  const stateStore = new StateStore(options.stateDir);
  const staticDir = options.staticDir ?? resolveDefaultStaticDir();
  const defaultWorkspace = options.defaultWorkspace
    ? path.resolve(options.defaultWorkspace)
    : undefined;

  const routeCtx: ReviewRouteContext = {
    stateStore,
    defaultWorkspace,
    checkOrcaAvailable: options.isOrcaAvailableFn ?? isOrcaCliAvailable,
    getWorktrees: options.listOrcaWorktreesFn ?? listOrcaWorktrees,
    getTargets: options.listOrcaTargetsFn ?? listOrcaTargets,
    hasCustomTargetsFn: Boolean(options.listOrcaTargetsFn),
    deliver: options.deliverToOrcaTargetFn ?? deliverToOrcaTarget,
    getCliBin: () => options.cliBin ?? resolveInstalledCliBin(),
    getActualPort: () => {
      const addr = server.address();
      return typeof addr === 'object' && addr ? addr.port : undefined;
    },
    inFlightDeliveries: new Set<string>(),
  };

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', `http://${LOOPBACK_HOST}`);
    const { pathname } = url;

    // Enforce loopback Host check on ALL /api/* routes (reads + writes)
    if (pathname.startsWith('/api/')) {
      const hostCheck = validateLoopbackHostHeader(req.headers);
      if (!hostCheck.allowed) {
        sendError(res, 403, hostCheck.reason || 'Forbidden');
        return;
      }
    }

    // CSRF / Host / Origin check on all mutating requests
    if (MUTATING_METHODS.has(method)) {
      const check = validateMutatingRequestHeaders(req.headers);
      if (!check.allowed) {
        sendError(res, 403, check.reason || 'Forbidden');
        return;
      }
    }

    try {
      if (pathname.startsWith('/api/')) {
        if (await handleWorkspaceRoutes(req, res, url, method, routeCtx)) return;
        if (await handleReviewRoutes(req, res, url, method, routeCtx)) return;
        if (await handleOrcaRoutes(req, res, url, method, routeCtx)) return;
        sendError(res, 404, `Unknown API route: ${method} ${pathname}`);
        return;
      }

      await serveStaticAsset(res, method, pathname, staticDir);
    } catch (err) {
      if (err instanceof HttpError) {
        sendError(res, err.status, err.message);
        return;
      }
      if (err instanceof WorkspacePathError) {
        sendError(res, 400, err.message);
        return;
      }
      const message = err instanceof Error ? err.message : 'Internal server error';
      sendError(res, 500, message);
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
