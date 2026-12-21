import type http from 'node:http';
import {
  computeCommentSnapshot,
  formatReviewNotes,
  isCommentUnsent,
} from '../../shared/commentFormat.js';
import {
  buildGuideRequestInstruction,
  buildGuideSyncFooter,
  stripSessionPrefix,
} from '../../shared/guideFormat.js';
import type {
  DeliverResponse,
  DeliveryTargetRequest,
  GuideRequestResponse,
  OrcaTargetsResponse,
} from '../../shared/types.js';
import { getCommentFileFingerprint } from '../commentFingerprint.js';
import {
  HttpError,
  readJsonBody,
  sendError,
  sendJson,
  validateStrictSameOriginHeaders,
} from '../http/security.js';
import { deliverRequestSchema, guideRequestSchema, parseRequestBody } from '../schemas.js';
import { detectWorkspaceTopology } from '../workspace.js';
import type { ReviewRouteContext } from './context.js';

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
      throw new HttpError(404, `Selected Orca session not found or no longer active: ${targetId}`);
    }
    return {
      type: 'session',
      orcaSessionId: session.orcaSessionId,
      kind: session.kind,
      label: `${session.agent} · ${session.title}`,
    };
  }

  const requestedBot = targetId.trim();
  const bot = targets.bots.find((b) => b.id === requestedBot || b.name === requestedBot);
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
    label: resolvedMode === 'new' ? `bot:${bot.name} (新建专题会话)` : `bot:${bot.name} (主会话)`,
  };
}

export async function handleOrcaRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  method: string,
  ctx: ReviewRouteContext,
): Promise<boolean> {
  const { pathname } = url;

  if (pathname === '/api/orca/targets' && method === 'GET') {
    if (!ctx.checkOrcaAvailable() && !ctx.hasCustomTargetsFn) {
      sendJson(res, 200, {
        orcaAvailable: false,
        sessions: [],
        bots: [],
      } satisfies OrcaTargetsResponse);
      return true;
    }
    const wsParam = url.searchParams.get('ws') || ctx.defaultWorkspace || process.cwd();
    const topology = await detectWorkspaceTopology(wsParam).catch(() => undefined);
    const canonicalWs = topology?.rootPath ?? wsParam;
    const targets = await ctx.getTargets(canonicalWs, topology);
    sendJson(res, 200, targets);
    return true;
  }

  if (pathname === '/api/guide/request' && method === 'POST') {
    const strictCheck = validateStrictSameOriginHeaders(req.headers, ctx.getActualPort());
    if (!strictCheck.allowed) {
      sendError(res, 403, strictCheck.reason || 'Forbidden');
      return true;
    }

    const raw = await readJsonBody(req, {
      requireJsonContentType: true,
      maxBytes: 64 * 1024,
      allowEmpty: false,
    });
    const body = parseRequestBody(guideRequestSchema, raw);

    const topology = await detectWorkspaceTopology(body.workspace);
    const targets = await ctx.getTargets(topology.rootPath, topology);
    const resolvedTarget = resolveAuthoritativeTarget({
      targets,
      targetType: body.targetType,
      targetId: body.targetId,
      chatMode: body.targetType === 'bot' ? body.chatMode : undefined,
    });

    const instruction = buildGuideRequestInstruction(
      topology.rootPath,
      body.scope,
      ctx.getCliBin(),
    );
    const subject = `Review Guide Request (${topology.displayName}, ${body.scope})`;
    const delivery = await ctx.deliver({
      target: resolvedTarget,
      message: instruction,
      subject,
    });

    if (!delivery.ok) {
      sendError(res, 502, delivery.error || 'Failed to deliver guide request to Orca target');
      return true;
    }

    const response: GuideRequestResponse = {
      ok: true,
      targetLabel: resolvedTarget.label,
      workspaceRoot: topology.rootPath,
      scope: body.scope,
      receipt: delivery.receipt,
    };
    sendJson(res, 200, response);
    return true;
  }

  if (pathname === '/api/deliver' && method === 'POST') {
    const strictCheck = validateStrictSameOriginHeaders(req.headers, ctx.getActualPort());
    if (!strictCheck.allowed) {
      sendError(res, 403, strictCheck.reason || 'Forbidden');
      return true;
    }

    const raw = await readJsonBody(req, {
      requireJsonContentType: true,
      allowEmpty: false,
    });
    const body = parseRequestBody(deliverRequestSchema, raw);

    const targetType = body.target.type;
    const targetId =
      body.target.type === 'session' ? body.target.orcaSessionId : body.target.botName;
    const botChatMode = body.target.type === 'bot' ? body.target.chatMode : undefined;

    const topology = await detectWorkspaceTopology(body.ws);
    const lockKey = topology.rootPath;
    if (ctx.inFlightDeliveries.has(lockKey)) {
      sendError(res, 409, 'A comment delivery is already in progress for this workspace');
      return true;
    }

    ctx.inFlightDeliveries.add(lockKey);
    try {
      const wsState = await ctx.stateStore.getWorkspaceState(topology.rootPath);
      const resolvedScope = body.scope ?? 'branch';
      const requestedIds = new Set(body.commentIds);
      const candidates = wsState.comments.filter(
        (comment) =>
          comment.scope === resolvedScope &&
          comment.status !== 'resolved' &&
          (!requestedIds.size || requestedIds.has(comment.id)) &&
          (body.resend ? Boolean(comment.body.trim()) : isCommentUnsent(comment)),
      );

      if (
        body.expectedVersions &&
        (candidates.length !== Object.keys(body.expectedVersions).length ||
          candidates.some((c) => body.expectedVersions?.[c.id] !== c.updatedAt))
      ) {
        throw new HttpError(409, 'Selected comments changed. Refresh and try again.');
      }
      if (candidates.length === 0) {
        sendError(res, 400, 'No unsent comments selected for delivery');
        return true;
      }

      const [targets, existingGuide] = await Promise.all([
        ctx.getTargets(topology.rootPath, topology),
        ctx.stateStore.getGuide(topology.rootPath, resolvedScope),
      ]);

      const resolvedTarget = resolveAuthoritativeTarget({
        targets,
        targetType,
        targetId,
        chatMode: botChatMode,
      });

      const fileFingerprints = new Map<string, Promise<string | null>>();
      const frozen = await Promise.all(
        candidates.map(async (comment) => {
          const key = JSON.stringify([comment.repoId, comment.filePath]);
          let file = fileFingerprints.get(key);
          if (!file) {
            file = getCommentFileFingerprint(topology, comment);
            fileFingerprints.set(key, file);
          }
          const fingerprint = await file;
          const expected = body.expectedFileFingerprints?.[comment.id];
          if (expected !== undefined && expected !== fingerprint) {
            throw new HttpError(409, 'A selected file changed. Refresh and try again.');
          }
          return {
            id: comment.id,
            frozenSnapshot: computeCommentSnapshot(comment),
            frozenFileFingerprint: fingerprint ?? undefined,
          };
        }),
      );

      // Fingerprinting and target lookup can wait on I/O. Revalidate the selected
      // comments immediately before dispatching the message built from this snapshot.
      const latest = await ctx.stateStore.getWorkspaceState(topology.rootPath);
      const byId = new Map(latest.comments.map((c) => [c.id, c]));
      if (
        candidates.some((candidate) => {
          const current = byId.get(candidate.id);
          return (
            !current ||
            current.scope !== resolvedScope ||
            current.status === 'resolved' ||
            current.updatedAt !== candidate.updatedAt
          );
        })
      ) {
        throw new HttpError(409, 'Selected comments changed. Refresh and try again.');
      }

      const formattedMessage = formatReviewNotes(candidates, {
        isMultiRepo: topology.mode === 'multi-repo',
        workspaceName: topology.displayName,
        headerNote: body.headerNote,
        footerNote: existingGuide
          ? buildGuideSyncFooter(topology.rootPath, resolvedScope, ctx.getCliBin())
          : undefined,
      });

      const subject =
        body.subject?.trim() ||
        `Code Review Notes (${topology.displayName}, ${candidates.length} notes)`;

      const delivery = await ctx.deliver({
        target: resolvedTarget,
        message: formattedMessage,
        subject,
      });

      if (!delivery.ok) {
        sendError(res, 502, delivery.error || 'Failed to deliver notes to Orca target');
        return true;
      }

      const updatedComments = await ctx.stateStore.markCommentsSent({
        workspacePath: topology.rootPath,
        frozenComments: frozen,
        scope: resolvedScope,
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
      return true;
    } finally {
      ctx.inFlightDeliveries.delete(lockKey);
    }
  }

  return false;
}
