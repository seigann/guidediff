import type { StoreApi } from 'zustand';
import { FILE_CATEGORY_ORDER, groupFilesByCategory } from '../../shared/fileTree.js';
import type {
  CommentSide,
  CommitDiffResponse,
  CommitSummary,
  DiffFileSummary,
  FocusedFileViewMode,
  WorkspaceCommitsResponse,
} from '../../shared/types.js';
import {
  fetchCommitDiff,
  fetchCommitFileContent,
  fetchCommitFileDiff,
  fetchWorkspaceCommits,
  fetchWorkspaceReview,
} from '../api.js';
import type { FlashLineTarget } from '../components/diff/types.js';
import i18n from '../i18n.js';
import type { FileContentPair, JumpState, ReviewStoreState } from './reviewStore.js';

export interface CommitPreview {
  id: string;
  requestSeq: number;
  commit: CommitSummary;
  detail: CommitDiffResponse | null;
  error: string | null;
  activeFileId: string | null;
  focusedFileId: string | null;
  focusedViewModes: Record<string, FocusedFileViewMode>;
  fileContentCache: Record<string, FileContentPair>;
  contentErrors: Record<string, string>;
  diffErrors: Record<string, string>;
  collapsedCards: Record<string, boolean>;
  collapseUndoStack: string[];
  jumpState: JumpState;
  findTarget: FlashLineTarget | null;
  pinnedExpanded: Record<string, boolean>;
}

export interface CommitState {
  commitListOpen: boolean;
  commitListLoading: boolean;
  commitListError: boolean;
  commitHistory: WorkspaceCommitsResponse | null;
  commitRepoFilter: string | null;
  commitWipFiles: DiffFileSummary[];
  commitWipActive: boolean;
  commitPreview: CommitPreview | null;
}

export function initialCommitState(wip: boolean): CommitState {
  return {
    commitListOpen: wip,
    commitListLoading: false,
    commitListError: false,
    commitHistory: null,
    commitRepoFilter: null,
    commitWipFiles: [],
    commitWipActive: wip,
    commitPreview: null,
  };
}

export function orderedCommits(history: WorkspaceCommitsResponse | null): CommitSummary[] {
  return (history?.repos.flatMap((repo) => repo.commits) ?? []).sort(
    (a, b) => b.committedAtMs - a.committedAtMs,
  );
}

export function commitId(commit: CommitSummary): string {
  return JSON.stringify([commit.repoId, commit.sha]);
}

export function commitTreeRowState(
  active: boolean,
  expanded: boolean | undefined,
  activeFileId: string | null,
) {
  const open = expanded ?? active;
  return { open, focusedFileId: active && open ? activeFileId : null };
}

export function findBranchFile(
  files: DiffFileSummary[],
  source: DiffFileSummary,
): DiffFileSummary | undefined {
  const repoFiles = files.filter(
    (file) => file.repoId === source.repoId && file.status !== 'deleted',
  );
  const exact = repoFiles.find((file) => file.path === source.path);
  if (exact) return exact;
  const renamed = repoFiles.filter(
    (file) =>
      file.status === 'renamed' &&
      (file.oldPath === source.path ||
        (source.oldPath !== undefined && file.oldPath === source.oldPath)),
  );
  return renamed.length === 1 ? renamed[0] : undefined;
}

export interface CommitActions {
  enterCommits: (repoId?: string) => Promise<void>;
  exitCommits: () => void;
  refreshCurrent: () => Promise<void>;
  activateWip: () => void;
  queueWipFile: (id: string) => void;
  applyPendingFile: () => void;
  activateCommit: (commit: CommitSummary, fileId?: string) => Promise<void>;
  setCommitRepoFilter: (repoId: string | null) => void;
  updateCommitPreview: (update: (preview: CommitPreview) => Partial<CommitPreview>) => void;
  selectCommitFile: (fileId: string, focused?: boolean) => void;
  loadCommitFileDiff: (file: DiffFileSummary, signal?: AbortSignal) => Promise<void>;
  loadCommitFileContent: (file: DiffFileSummary, side: CommentSide) => Promise<string | null>;
  loadCommitBothSides: (
    file: DiffFileSummary,
  ) => Promise<{ oldText: string | null; newText: string | null }>;
  jumpFromCommit: () => Promise<void>;
}

export function createCommitActions(
  set: StoreApi<ReviewStoreState>['setState'],
  get: StoreApi<ReviewStoreState>['getState'],
): CommitActions {
  let listRequest: AbortController | undefined;
  let previewRequest: AbortController | undefined;
  let requestSeq = 0;
  let pendingFile:
    | { ws: string; scope: 'branch'; source: DiffFileSummary }
    | { ws: string; scope: 'uncommitted'; id: string }
    | undefined;
  const contentRequests = new Map<string, Promise<string | null>>();

  const updatePreview = (
    update: (preview: CommitPreview) => Partial<CommitPreview>,
    seq?: number,
  ) => {
    const preview = get().commitPreview;
    if (preview && (seq === undefined || preview.requestSeq === seq)) {
      set({ commitPreview: { ...preview, ...update(preview) } });
    }
  };

  const abortPreview = () => {
    previewRequest?.abort();
    previewRequest = undefined;
    contentRequests.clear();
  };

  const exitCommits = () => {
    pendingFile = undefined;
    listRequest?.abort();
    abortPreview();
    set({
      commitListOpen: false,
      commitListLoading: false,
      commitWipActive: false,
      commitPreview: null,
    });
  };

  const activateWip = () => {
    const state = get();
    if (state.commitWipActive && state.scope === 'uncommitted' && state.commitPreview === null) {
      if (state.error && !state.loading) void state.loadReview(state.wsPath, state.scope);
      return;
    }
    abortPreview();
    set({ commitPreview: null, commitListOpen: true, commitWipActive: true });
    state.changeScope('uncommitted');
    state.selectStreamMode('all', false);
  };

  const loadCommit = async (commit: CommitSummary, fileId?: string) => {
    pendingFile = undefined;
    abortPreview();
    const request = new AbortController();
    previewRequest = request;
    const seq = ++requestSeq;
    const id = commitId(commit);
    const current = get().commitPreview;
    const previous = current?.id === id ? current : null;
    set({
      commitWipActive: false,
      commitPreview: {
        id,
        requestSeq: seq,
        commit,
        detail: null,
        error: null,
        activeFileId: null,
        focusedFileId: null,
        focusedViewModes: previous?.focusedViewModes ?? {},
        fileContentCache: {},
        contentErrors: {},
        diffErrors: {},
        collapsedCards: previous?.collapsedCards ?? {},
        collapseUndoStack: previous?.collapseUndoStack ?? [],
        jumpState: { nonce: 0, target: null },
        findTarget: null,
        pinnedExpanded: previous?.pinnedExpanded ?? {},
      },
    });
    try {
      const response = await fetchCommitDiff(
        get().wsPath,
        commit.repoId,
        commit.sha,
        request.signal,
      );
      const groups = groupFilesByCategory(response.files);
      const detail = { ...response, files: FILE_CATEGORY_ORDER.flatMap((key) => groups[key]) };
      const activeFileId =
        previous && detail.files.some((file) => file.id === previous.activeFileId)
          ? previous.activeFileId
          : (detail.files[0]?.id ?? null);
      const focusedFileId =
        previous && detail.files.some((file) => file.id === previous.focusedFileId)
          ? previous.focusedFileId
          : null;
      updatePreview(() => ({ detail, activeFileId, focusedFileId }), seq);
      if (
        fileId &&
        get().commitPreview?.requestSeq === seq &&
        detail.files.some((file) => file.id === fileId)
      ) {
        get().selectCommitFile(fileId);
      }
    } catch (error) {
      if (request.signal.aborted) return;
      const reason = error instanceof Error && 'reason' in error ? error.reason : undefined;
      updatePreview(
        () => ({
          error:
            reason === 'shallow-boundary'
              ? i18n.t('commits.shallow')
              : i18n.t('commits.detailError'),
        }),
        seq,
      );
    }
  };

  const activateCommit = async (commit: CommitSummary, fileId?: string) => {
    const current = get().commitPreview;
    if (fileId === undefined && current?.id === commitId(commit) && current.error === null) return;
    await loadCommit(commit, fileId);
  };

  const loadList = async (preferredRepo?: string) => {
    const before = get();
    if (!before.wsPath) return;
    listRequest?.abort();
    const request = new AbortController();
    listRequest = request;
    set({
      commitListOpen: true,
      commitListLoading: true,
      commitListError: false,
      ...(!before.commitListOpen || preferredRepo
        ? { commitRepoFilter: preferredRepo ?? null }
        : {}),
    });
    try {
      const [history, wipReview] = await Promise.all([
        fetchWorkspaceCommits(before.wsPath, request.signal),
        before.review?.scope === 'uncommitted' && !before.commitListOpen
          ? Promise.resolve(before.review)
          : fetchWorkspaceReview(before.wsPath, 'uncommitted', request.signal),
      ]);
      if (request.signal.aborted || get().wsPath !== before.wsPath) return;
      const wip = wipReview.repos.flatMap((repo) => repo.files);
      set({ commitHistory: history, commitWipFiles: wip });
      const current = get();
      const commits = orderedCommits(history);
      const selected = current.commitPreview;
      if (selected && !preferredRepo) {
        const match = commits.find((commit) => commitId(commit) === selected.id);
        if (match) {
          if (selected.requestSeq === before.commitPreview?.requestSeq) await loadCommit(match);
          return;
        }
        const repo = history.repos.find((entry) => entry.repoId === selected.commit.repoId);
        let outsideWindow = Boolean(repo?.truncated);
        if (outsideWindow) {
          // A bounded list alone cannot distinguish a rewritten branch from a displaced selection.
          try {
            await fetchCommitDiff(
              before.wsPath,
              selected.commit.repoId,
              selected.commit.sha,
              request.signal,
            );
          } catch (error) {
            const reason = error instanceof Error && 'reason' in error ? error.reason : undefined;
            outsideWindow = reason !== 'not-in-ahead-range';
          }
          if (request.signal.aborted || get().commitPreview?.requestSeq !== selected.requestSeq)
            return;
        }
        current.showToast(
          i18n.t(outsideWindow ? 'commits.outsideWindow' : 'commits.changedHistory'),
        );
        abortPreview();
        set({ commitPreview: null });
      }
      if (current.commitWipActive && !preferredRepo) return;
      const filter = current.commitRepoFilter;
      const newest = commits.find((commit) => !filter || commit.repoId === filter);
      if (!preferredRepo && wip.some((file) => !filter || file.repoId === filter)) activateWip();
      else if (newest) await activateCommit(newest);
      else if (wip.some((file) => !filter || file.repoId === filter)) activateWip();
      else {
        abortPreview();
        set({ commitPreview: null, commitWipActive: false });
      }
    } catch {
      if (!request.signal.aborted) set({ commitListError: true });
    } finally {
      if (!request.signal.aborted) set({ commitListLoading: false });
    }
  };

  const loadCommitFileContent: CommitActions['loadCommitFileContent'] = (file, side) => {
    const { commitPreview: preview, wsPath } = get();
    const request = previewRequest;
    if (!preview?.detail?.files.some((entry) => entry.id === file.id) || !request)
      return Promise.resolve(null);
    const key = side === 'new' ? 'newText' : 'oldText';
    const errorKey = `${file.id}:${side}`;
    if (preview.contentErrors[errorKey])
      return Promise.reject(new Error(preview.contentErrors[errorKey]));
    const cached = preview.fileContentCache[file.id]?.[key];
    if (cached !== undefined) return Promise.resolve(cached);
    const requestKey = JSON.stringify([preview.requestSeq, file.id, side]);
    const pending = contentRequests.get(requestKey);
    if (pending) return pending;
    const promise = fetchCommitFileContent(
      wsPath,
      file.repoId,
      preview.commit.sha,
      file.path,
      side,
      request.signal,
    )
      .then((response) => {
        request.signal.throwIfAborted();
        if (!response.available && response.reason !== 'missing') throw new Error(response.reason);
        const text = response.available ? response.lines.join('\n') : null;
        updatePreview(
          (state) => ({
            fileContentCache: {
              ...state.fileContentCache,
              [file.id]: { ...state.fileContentCache[file.id], [key]: text },
            },
          }),
          preview.requestSeq,
        );
        return text;
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) {
          updatePreview(
            (state) => ({
              contentErrors: { ...state.contentErrors, [errorKey]: i18n.t('commits.contentError') },
            }),
            preview.requestSeq,
          );
        }
        throw error;
      })
      .finally(() => contentRequests.delete(requestKey));
    contentRequests.set(requestKey, promise);
    return promise;
  };

  return {
    enterCommits: loadList,
    exitCommits,
    activateWip,
    activateCommit,
    setCommitRepoFilter: (repoId) => set({ commitRepoFilter: repoId }),
    updateCommitPreview: updatePreview,
    selectCommitFile: (fileId, focused = false) =>
      updatePreview((preview) => ({
        activeFileId: fileId,
        focusedFileId: focused ? fileId : null,
        collapsedCards: { ...preview.collapsedCards, [fileId]: false },
        jumpState: { nonce: preview.jumpState.nonce + 1, target: { kind: 'file', id: fileId } },
      })),
    refreshCurrent: async () => {
      const state = get();
      if (state.commitListOpen) {
        if (state.commitWipActive) await state.loadReview(state.wsPath, state.scope);
        if (get().commitListOpen) await loadList();
      } else {
        await state.loadReview(state.wsPath, state.scope);
      }
    },
    loadCommitFileDiff: async (file, surfaceSignal) => {
      const { commitPreview: preview, wsPath } = get();
      const request = previewRequest;
      if (!preview?.detail?.files.some((entry) => entry.id === file.id) || !request) return;
      const signal = surfaceSignal
        ? AbortSignal.any([request.signal, surfaceSignal])
        : request.signal;
      try {
        const patch = await fetchCommitFileDiff(
          wsPath,
          file.repoId,
          preview.commit.sha,
          file.path,
          signal,
        );
        signal.throwIfAborted();
        updatePreview(
          (state) => ({
            detail: state.detail && {
              ...state.detail,
              files: state.detail.files.map((entry) =>
                entry.id === file.id
                  ? {
                      ...entry,
                      isBinary: patch.isBinary,
                      rawPatch: patch.rawPatch,
                      fingerprint: patch.fingerprint,
                      lazyReason: patch.lazyReason,
                      patchLoaded: patch.patchLoaded,
                    }
                  : entry,
              ),
            },
          }),
          preview.requestSeq,
        );
      } catch {
        if (!signal.aborted) {
          updatePreview(
            (state) => ({
              diffErrors: { ...state.diffErrors, [file.id]: i18n.t('commits.detailError') },
            }),
            preview.requestSeq,
          );
        }
      }
    },
    loadCommitFileContent,
    loadCommitBothSides: async (file) => {
      try {
        const [oldText, newText] = await Promise.all([
          loadCommitFileContent(file, 'old'),
          loadCommitFileContent(file, 'new'),
        ]);
        return { oldText, newText };
      } catch (error) {
        if (get().commitPreview?.detail?.files.some((entry) => entry.id === file.id)) {
          get().showToast(i18n.t('commits.contentError'), true);
        }
        throw error;
      }
    },
    queueWipFile: (id) => {
      pendingFile = { ws: get().wsPath, scope: 'uncommitted', id };
      get().applyPendingFile();
    },
    applyPendingFile: () => {
      const state = get();
      if (
        !pendingFile ||
        pendingFile.ws !== state.wsPath ||
        pendingFile.scope !== state.review?.scope ||
        pendingFile.scope !== state.scope ||
        state.review.workspaceRoot !== state.wsPath
      )
        return;
      const files = state.review.repos.flatMap((repo) => repo.files);
      const file =
        pendingFile.scope === 'branch'
          ? findBranchFile(files, pendingFile.source)
          : files.find(
              (entry) => pendingFile?.scope === 'uncommitted' && entry.id === pendingFile.id,
            );
      pendingFile = undefined;
      if (!file) {
        state.showToast(i18n.t('commits.noBranchFile'));
        return;
      }
      if (file.viewedStatus === 'viewed' && state.onlyUnviewed) state.toggleOnlyUnviewed();
      state.scrollToFileInCurrentStream(file.id);
    },
    jumpFromCommit: async () => {
      const state = get();
      const preview = state.commitPreview;
      const source = preview?.detail?.files.find((file) => file.id === preview.activeFileId);
      exitCommits();
      set({ jumpState: { nonce: state.jumpState.nonce, target: null }, flashLineTarget: null });
      if (source) pendingFile = { ws: state.wsPath, scope: 'branch', source };
      state.changeScope('branch');
      state.selectStreamMode('all', false);
      get().applyPendingFile();
    },
  };
}
