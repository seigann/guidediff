import type http from 'node:http';
import path from 'node:path';
import {
  APP_VERSION,
  type CommentSide,
  type WorkspaceListItem,
  type WorkspaceReviewResponse,
} from '../../shared/types.js';
import {
  CommitUnavailable,
  getCommitDiff,
  getCommitFileContent,
  getCommitFileDiff,
  listWorkspaceCommits,
} from '../commits.js';
import {
  getCurrentFileFingerprint,
  getFileContent,
  getSingleFileDiff,
  getWorkspaceDiffSummaries,
} from '../gitDiff.js';
import { GitOutputLimit } from '../gitOutput.js';
import { collectWorkspaceScanErrors, reconcileGuide } from '../guide.js';
import { LOOPBACK_HOST, sendError, sendJson } from '../http/security.js';
import {
  commitContentQuerySchema,
  commitFileQuerySchema,
  commitQuerySchema,
  parseRequestBody,
  parseScope,
  searchQuerySchema,
} from '../schemas.js';
import { searchWorkspace } from '../search.js';
import { getSearchIndex } from '../searchIndex.js';
import { detectWorkspaceTopology } from '../workspace.js';
import type { ReviewRouteContext } from './context.js';

export async function handleWorkspaceRoutes(
  _req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  method: string,
  ctx: ReviewRouteContext,
): Promise<boolean> {
  const { pathname } = url;

  if (pathname === '/api/health' && method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      version: APP_VERSION,
      host: LOOPBACK_HOST,
      defaultWorkspace: ctx.defaultWorkspace ?? null,
      orcaAvailable: ctx.checkOrcaAvailable(),
      cliBin: ctx.getCliBin(),
    });
    return true;
  }

  if (pathname === '/api/workspaces' && method === 'GET') {
    const [orcaList, recentList] = await Promise.all([
      ctx.checkOrcaAvailable() ? ctx.getWorktrees() : Promise.resolve([]),
      ctx.stateStore.listRecentWorkspaces(),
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
      defaultWorkspace: ctx.defaultWorkspace ?? workspaces[0]?.path ?? null,
    });
    return true;
  }

  if (pathname === '/api/search' && method === 'GET') {
    const { ws, ...query } = parseRequestBody(
      searchQuerySchema,
      Object.fromEntries(url.searchParams),
    );
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('Search timed out')), 8000);
    const close = () => {
      if (!res.writableFinished) controller.abort();
    };
    res.on('close', close);
    try {
      const topology = await detectWorkspaceTopology(ws);
      const result = await searchWorkspace(topology, query, controller.signal);
      if (!res.destroyed) sendJson(res, 200, result);
    } catch (err) {
      if (!res.destroyed) {
        if (controller.signal.aborted) sendError(res, 408, 'Search timed out');
        else throw err;
      }
    } finally {
      clearTimeout(timeout);
      res.off('close', close);
    }
    return true;
  }

  if (pathname === '/api/review' && method === 'GET') {
    const wsParam = url.searchParams.get('ws') || ctx.defaultWorkspace;
    if (!wsParam) {
      sendError(res, 400, 'Missing required query parameter: ws');
      return true;
    }
    const scope = parseScope(url.searchParams.get('scope'));
    const topology = await detectWorkspaceTopology(wsParam);
    await ctx.stateStore.recordRecentWorkspace(topology.rootPath, topology.displayName);

    const [wsState, storedGuide] = await Promise.all([
      ctx.stateStore.getWorkspaceState(topology.rootPath),
      ctx.stateStore.getGuide(topology.rootPath, scope),
    ]);
    const isMultiRepo = topology.mode === 'multi-repo';

    const index = getSearchIndex(topology, scope, AbortSignal.timeout(8000)).catch(() => undefined);
    const repos = await getWorkspaceDiffSummaries({
      members: topology.members,
      isMultiRepo,
      scope,
      viewedMap: wsState.viewed,
      guide: storedGuide,
    });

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
      searchSnapshotDigest: (await index)?.snapshotDigest,
      orcaAvailable: ctx.checkOrcaAvailable(),
      cliBin: ctx.getCliBin(),
      repos,
      comments: wsState.comments.filter((comment) => comment.scope === scope),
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
      ...(scanErrors.length > 0 ? { scanIncomplete: true, scanErrors } : {}),
    };

    sendJson(res, 200, response);
    return true;
  }

  if (
    method === 'GET' &&
    (pathname === '/api/commits' ||
      pathname === '/api/commit-diff' ||
      pathname === '/api/commit-file-diff' ||
      pathname === '/api/commit-file-content')
  ) {
    const ws = url.searchParams.get('ws') || ctx.defaultWorkspace;
    if (!ws) {
      sendError(res, 400, 'Missing required query parameter: ws');
      return true;
    }
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });
    try {
      const topology = await detectWorkspaceTopology(ws);
      ac.signal.throwIfAborted();
      if (pathname === '/api/commits') {
        const history = await listWorkspaceCommits(topology.members, ac.signal);
        sendJson(res, 200, history);
        return true;
      }
      const rawQuery = Object.fromEntries(url.searchParams);
      const { repoId, sha } = parseRequestBody(commitQuerySchema, rawQuery);
      const members = topology.members.filter((member) => member.id === repoId);
      if (members.length !== 1) {
        sendError(res, 404, 'Repository unavailable in workspace');
        return true;
      }
      const [member] = members;
      const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(8000)]);
      const data = await (async () => {
        if (pathname === '/api/commit-diff') {
          return getCommitDiff(member, sha, topology.mode === 'multi-repo', signal);
        }
        if (pathname === '/api/commit-file-content') {
          const { path, side } = parseRequestBody(commitContentQuerySchema, rawQuery);
          return getCommitFileContent(member, sha, path, side, signal);
        }
        const { path } = parseRequestBody(commitFileQuerySchema, rawQuery);
        return getCommitFileDiff(member, sha, path, signal);
      })();
      if (!ac.signal.aborted) sendJson(res, 200, data);
    } catch (error) {
      if (ac.signal.aborted) return true;
      if (error instanceof CommitUnavailable) {
        const shallowBoundary = error.reason === 'shallow-boundary';
        sendJson(res, shallowBoundary ? 409 : 404, {
          error: error.message,
          reason: error.reason,
          shallowBoundary,
        });
      } else if (error instanceof GitOutputLimit) {
        sendError(res, 413, error.message);
      } else if (error instanceof Error && error.name === 'TimeoutError') {
        sendError(res, 504, 'Commit lookup timed out');
      } else {
        throw error;
      }
    }
    return true;
  }

  if (pathname === '/api/file-diff' && method === 'GET') {
    const wsParam = url.searchParams.get('ws') || ctx.defaultWorkspace;
    const repoId = url.searchParams.get('repo');
    const filePath = url.searchParams.get('path');
    const oldPath = url.searchParams.get('oldPath') || undefined;
    const scope = parseScope(url.searchParams.get('scope'));
    if (!wsParam || !repoId || !filePath) {
      sendError(res, 400, 'Missing required params: ws, repo, path');
      return true;
    }
    const topology = await detectWorkspaceTopology(wsParam);
    const member = topology.members.find((m) => m.id === repoId);
    if (!member) {
      sendError(res, 404, `Repo not found in workspace: ${repoId}`);
      return true;
    }
    const controller = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    try {
      const diff = await getSingleFileDiff({
        member,
        scope,
        filePath,
        oldPath,
        signal: controller.signal,
      });
      sendJson(res, 200, diff);
    } catch (err) {
      if (!controller.signal.aborted) throw err;
    }
    return true;
  }

  if (pathname === '/api/file-content' && method === 'GET') {
    const wsParam = url.searchParams.get('ws') || ctx.defaultWorkspace;
    const repoId = url.searchParams.get('repo');
    const filePath = url.searchParams.get('path');
    const oldPath = url.searchParams.get('oldPath') || undefined;
    const scope = parseScope(url.searchParams.get('scope'));
    const side: CommentSide = url.searchParams.get('side') === 'old' ? 'old' : 'new';
    if (!wsParam || !repoId || !filePath) {
      sendError(res, 400, 'Missing required params: ws, repo, path');
      return true;
    }
    const topology = await detectWorkspaceTopology(wsParam);
    const member = topology.members.find((m) => m.id === repoId);
    if (!member) {
      sendError(res, 404, `Repo not found in workspace: ${repoId}`);
      return true;
    }
    const expectedFingerprint = url.searchParams.get('fingerprint');
    const file = { member, scope, filePath, oldPath };
    const stillCurrent = async () =>
      expectedFingerprint === null ||
      (await getCurrentFileFingerprint(file)) === expectedFingerprint;
    if (!(await stillCurrent())) {
      sendError(res, 409, 'The selected file changed. Refresh and try again.');
      return true;
    }
    const content = await getFileContent({ ...file, side });
    if (!(await stillCurrent())) {
      sendError(res, 409, 'The selected file changed. Refresh and try again.');
      return true;
    }
    sendJson(res, 200, content);
    return true;
  }

  return false;
}
