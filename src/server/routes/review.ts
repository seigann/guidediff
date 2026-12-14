import type http from 'node:http';
import { readJsonBody, sendError, sendJson } from '../http/security.js';
import {
  createCommentSchema,
  parseRequestBody,
  parseScope,
  updateCommentSchema,
  viewedSchema,
} from '../schemas.js';
import { resolveCanonicalWorkspaceRoot } from '../workspace.js';
import type { ReviewRouteContext } from './context.js';

export async function handleReviewRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  method: string,
  ctx: ReviewRouteContext,
): Promise<boolean> {
  const { pathname } = url;

  if (pathname === '/api/state/viewed' && method === 'POST') {
    const raw = await readJsonBody(req);
    const body = parseRequestBody(viewedSchema, raw);
    const canonicalWs = await resolveCanonicalWorkspaceRoot(body.ws);
    const scope = parseScope(body.scope);
    const result = await ctx.stateStore.setViewed({
      workspacePath: canonicalWs,
      scope,
      repoId: body.repoId,
      filePath: body.filePath,
      fingerprint: body.fingerprint,
      viewed: body.viewed,
    });
    sendJson(res, 200, {
      ok: true,
      viewedStatus: body.viewed ? 'viewed' : 'unviewed',
      viewedAt: result.viewedAt,
    });
    return true;
  }

  if (pathname === '/api/comments' && method === 'POST') {
    const raw = await readJsonBody(req);
    const body = parseRequestBody(createCommentSchema, raw);
    const canonicalWs = await resolveCanonicalWorkspaceRoot(body.ws);
    const saved = await ctx.stateStore.addComment({
      workspacePath: canonicalWs,
      scope: parseScope(body.scope),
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
    return true;
  }

  const commentIdMatch = pathname.match(/^\/api\/comments\/([^/]+)$/);
  if (commentIdMatch && (method === 'PUT' || method === 'PATCH')) {
    const commentId = decodeURIComponent(commentIdMatch[1]);
    const raw = await readJsonBody(req);
    const body = parseRequestBody(updateCommentSchema, raw);
    const canonicalWs = await resolveCanonicalWorkspaceRoot(body.ws);
    const updated = await ctx.stateStore.updateComment({
      workspacePath: canonicalWs,
      commentId,
      body: body.body,
    });
    if (!updated.comment) {
      sendError(res, 404, 'Comment not found');
      return true;
    }
    sendJson(res, 200, updated);
    return true;
  }

  if (commentIdMatch && method === 'DELETE') {
    const commentId = decodeURIComponent(commentIdMatch[1]);
    const wsParam = url.searchParams.get('ws');
    if (!wsParam) {
      sendError(res, 400, 'Missing required query parameter: ws');
      return true;
    }
    const canonicalWs = await resolveCanonicalWorkspaceRoot(wsParam);
    const deleted = await ctx.stateStore.deleteComment({
      workspacePath: canonicalWs,
      commentId,
    });
    sendJson(res, 200, deleted);
    return true;
  }

  return false;
}
