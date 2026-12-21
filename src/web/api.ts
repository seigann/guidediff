import type { SearchMode, SearchResponse } from '../shared/codeSearch.js';
import type {
  CommentAction,
  CommentBatchAction,
  CommentSide,
  CommitDiffResponse,
  CommitFileContentResponse,
  DeliverRequest,
  DeliverResponse,
  DiffScope,
  FileContentResponse,
  FileDiffResponse,
  GuideRequestPayload,
  GuideRequestResponse,
  OrcaTargetsResponse,
  ReviewComment,
  WorkspaceCommitsResponse,
  WorkspaceListItem,
  WorkspaceReviewResponse,
} from '../shared/types.js';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; reason?: string } & T;
  if (!res.ok) {
    throw Object.assign(new ApiError(res.status, data.error || `Request failed (${res.status})`), {
      reason: data.reason,
    });
  }
  return data;
}

export function fetchWorkspaces(): Promise<{
  workspaces: WorkspaceListItem[];
  defaultWorkspace: string | null;
}> {
  return apiFetch('/api/workspaces');
}

export function fetchWorkspaceReview(
  ws: string,
  scope: DiffScope,
  signal?: AbortSignal,
): Promise<WorkspaceReviewResponse> {
  const q = new URLSearchParams({ ws, scope });
  return apiFetch(`/api/review?${q.toString()}`, { signal });
}

export function fetchFileDiff(
  ws: string,
  repo: string,
  filePath: string,
  scope: DiffScope,
  oldPath?: string,
  signal?: AbortSignal,
): Promise<FileDiffResponse> {
  const q = new URLSearchParams({ ws, repo, path: filePath, scope });
  if (oldPath) q.set('oldPath', oldPath);
  return apiFetch(`/api/file-diff?${q.toString()}`, { signal });
}

export function fetchFileContent(
  ws: string,
  repo: string,
  filePath: string,
  scope: DiffScope,
  side: CommentSide,
  oldPath?: string,
  options?: { fingerprint: string; signal: AbortSignal },
): Promise<FileContentResponse> {
  const q = new URLSearchParams({ ws, repo, path: filePath, scope, side });
  if (oldPath) q.set('oldPath', oldPath);
  if (options) q.set('fingerprint', options.fingerprint);
  return apiFetch(`/api/file-content?${q.toString()}`, { signal: options?.signal });
}

export function setFileViewed(params: {
  ws: string;
  scope: DiffScope;
  repoId: string;
  filePath: string;
  fingerprint: string;
  viewed: boolean;
}): Promise<{ ok: boolean; viewedStatus: 'viewed' | 'unviewed'; viewedAt?: string }> {
  return apiFetch('/api/state/viewed', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export function createComment(params: {
  ws: string;
  scope: DiffScope;
  repoId: string;
  repoName: string;
  filePath: string;
  prefixedPath: string;
  side: CommentSide;
  startLine: number;
  endLine: number;
  codeSnippet?: string;
  body: string;
}): Promise<{ comment: ReviewComment; comments: ReviewComment[] }> {
  return apiFetch('/api/comments', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export function updateComment({
  commentId,
  ...payload
}: {
  ws: string;
  scope: DiffScope;
  commentId: string;
  expectedVersion: string;
} & (
  | { body: string }
  | { action: CommentAction; expectedFileFingerprint?: string | null }
)): Promise<{ comment: ReviewComment; comments: ReviewComment[] }> {
  return apiFetch(`/api/comments/${encodeURIComponent(commentId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function changeCommentBatch(
  action: CommentBatchAction,
  params: {
    ws: string;
    scope: DiffScope;
    commentIds: string[];
    expectedVersions: Record<string, string>;
  },
): Promise<{ comments: ReviewComment[] }> {
  return apiFetch(`/api/comments/${action}`, {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export function deleteComment(params: {
  ws: string;
  commentId: string;
}): Promise<{ deleted: boolean; comments: ReviewComment[] }> {
  const q = new URLSearchParams({ ws: params.ws });
  return apiFetch(`/api/comments/${encodeURIComponent(params.commentId)}?${q.toString()}`, {
    method: 'DELETE',
  });
}

export function fetchOrcaTargets(ws: string): Promise<OrcaTargetsResponse> {
  const q = new URLSearchParams({ ws });
  return apiFetch(`/api/orca/targets?${q.toString()}`);
}

export function deliverNotes(req: DeliverRequest): Promise<DeliverResponse> {
  return apiFetch('/api/deliver', {
    method: 'POST',
    body: JSON.stringify(req),
  });
}

export function requestReviewGuide(req: GuideRequestPayload): Promise<GuideRequestResponse> {
  return apiFetch('/api/guide/request', {
    method: 'POST',
    body: JSON.stringify(req),
  });
}

export function fetchCodeSearch(
  params: {
    ws: string;
    scope: DiffScope;
    q: string;
    mode: SearchMode;
    caseSensitive: boolean;
    snapshotDigest: string;
    fileId?: string;
    limit?: number;
  },
  signal: AbortSignal,
): Promise<SearchResponse> {
  const { ws, scope, q, mode, caseSensitive, snapshotDigest, fileId, limit } = params;
  const query = new URLSearchParams({
    ws,
    scope,
    q,
    mode,
    caseSensitive: String(caseSensitive),
    snapshotDigest,
  });
  if (fileId !== undefined) query.set('fileId', fileId);
  if (limit !== undefined) query.set('limit', String(limit));
  return apiFetch('/api/search?' + query, { signal });
}

export function fetchWorkspaceCommits(ws: string, signal: AbortSignal) {
  return apiFetch<WorkspaceCommitsResponse>(`/api/commits?${new URLSearchParams({ ws })}`, {
    signal,
  });
}

export function fetchCommitDiff(ws: string, repoId: string, sha: string, signal: AbortSignal) {
  return apiFetch<CommitDiffResponse>(
    `/api/commit-diff?${new URLSearchParams({ ws, repoId, sha })}`,
    { signal },
  );
}

export function fetchCommitFileDiff(
  ws: string,
  repoId: string,
  sha: string,
  path: string,
  signal: AbortSignal,
) {
  return apiFetch<FileDiffResponse>(
    `/api/commit-file-diff?${new URLSearchParams({ ws, repoId, sha, path })}`,
    { signal },
  );
}

export function fetchCommitFileContent(
  ws: string,
  repoId: string,
  sha: string,
  path: string,
  side: CommentSide,
  signal: AbortSignal,
) {
  return apiFetch<CommitFileContentResponse>(
    `/api/commit-file-content?${new URLSearchParams({ ws, repoId, sha, path, side })}`,
    { signal },
  );
}
