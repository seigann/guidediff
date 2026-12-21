import type http from 'node:http';
import { isCommentUnsent, isGlobalComment } from '../../shared/commentFormat.js';
import { FILE_OUTSIDE_SCOPE } from '../../shared/commentLifecycle.js';
import { getCommentFileFingerprint } from '../commentFingerprint.js';
import { HttpError, readJsonBody, sendError, sendJson } from '../http/security.js';
import {
  commentBatchSchema,
  createCommentSchema,
  parseRequestBody,
  parseScope,
  updateCommentSchema,
  viewedSchema,
} from '../schemas.js';
import { detectWorkspaceTopology, resolveCanonicalWorkspaceRoot } from '../workspace.js';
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

  if (
    method === 'POST' &&
    (pathname === '/api/comments/resolve-batch' || pathname === '/api/comments/clear-history')
  ) {
    const body = parseRequestBody(
      commentBatchSchema,
      await readJsonBody(req, {
        requireJsonContentType: true,
      }),
    );
    const workspacePath = await resolveCanonicalWorkspaceRoot(body.ws);
    const action = pathname.endsWith('/resolve-batch') ? 'resolve-batch' : 'clear-history';
    const comments = await ctx.stateStore.changeCommentsInBatch({ ...body, workspacePath, action });
    sendJson(res, 200, { comments });
    return true;
  }

  const commentIdMatch = pathname.match(/^\/api\/comments\/([^/]+)$/);
  if (commentIdMatch && (method === 'PUT' || method === 'PATCH')) {
    const commentId = decodeURIComponent(commentIdMatch[1]);
    const raw = await readJsonBody(req);
    const body = parseRequestBody(updateCommentSchema, raw);
    if ('action' in body && method !== 'PATCH')
      throw new HttpError(405, 'Comment actions require PATCH');
    const canonicalWs = await resolveCanonicalWorkspaceRoot(body.ws);
    const base = {
      workspacePath: canonicalWs,
      commentId,
      scope: body.scope,
      expectedVersion: body.expectedVersion,
    };
    let acknowledgedFingerprint: string | undefined;
    if ('action' in body && body.action === 'acknowledge-change') {
      const state = await ctx.stateStore.getWorkspaceState(canonicalWs);
      const comment = state.comments.find((c) => c.id === commentId && c.scope === body.scope);
      if (!comment) throw new HttpError(404, 'Comment not found');
      if (
        comment.status === 'resolved' ||
        comment.updatedAt !== body.expectedVersion ||
        !comment.sentFileFingerprint ||
        isGlobalComment(comment) ||
        isCommentUnsent(comment)
      ) {
        throw new HttpError(409, 'Comment changed. Refresh and try again.');
      }
      const topology = await detectWorkspaceTopology(canonicalWs);
      const fingerprint = await getCommentFileFingerprint(topology, comment);
      if (
        body.expectedFileFingerprint !== undefined &&
        body.expectedFileFingerprint !== fingerprint
      ) {
        throw new HttpError(409, 'The selected file changed. Refresh and try again.');
      }
      acknowledgedFingerprint = fingerprint ?? FILE_OUTSIDE_SCOPE;
    }
    const updated = await ctx.stateStore.updateComment(
      'body' in body
        ? { ...base, body: body.body }
        : { ...base, action: body.action, acknowledgedFingerprint },
    );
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
