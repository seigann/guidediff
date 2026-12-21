import { create } from 'zustand';
import { isGlobalComment } from '../../shared/commentFormat.js';
import {
  type CommentAction,
  type CommentBatchAction,
  type CommentSide,
  type DeliveryTargetRequest,
  type DiffFileSummary,
  type DiffScope,
  type FocusedFileViewMode,
  GLOBAL_COMMENT_FILE_PATH,
  GLOBAL_COMMENT_REPO_ID,
  type ReviewComment,
  type StreamMode,
  type WorkspaceListItem,
  type WorkspaceReviewResponse,
} from '../../shared/types.js';
import {
  ApiError,
  changeCommentBatch,
  createComment,
  deleteComment,
  deliverNotes,
  fetchFileContent,
  fetchFileDiff,
  fetchWorkspaceReview,
  fetchWorkspaces,
  setFileViewed,
  updateComment,
} from '../api.js';
import type { FlashLineTarget } from '../components/diff/types.js';
import type { RightDrawerTab } from '../components/drawer/types.js';
import { readInitialUrlState, syncReviewUrl } from '../hooks/useUrlSync.js';
import i18n from '../i18n.js';
import type { GuideReadingMode } from '../preferences.js';

import { diffDraftKey, useDiffDraftStore } from './diffDraftStore.js';
import { createDiffLoadQueue } from './diffLoadQueue.js';

export type DiffSurface = 'stream' | 'focused';

import {
  type CommitActions,
  type CommitState,
  createCommitActions,
  initialCommitState,
} from './commitPreview.js';

export interface JumpState {
  nonce: number;
  target: { kind: 'file' | 'chapter'; id: string } | null;
}

export interface ToastMessage {
  text: string;
  isError?: boolean;
}

export interface FileContentPair {
  newText?: string | null;
  oldText?: string | null;
}

export interface DeliverPendingCommentsParams {
  ws: string;
  scope: DiffScope;
  target: DeliveryTargetRequest;
  commentIds: string[];
  expectedVersions?: Record<string, string>;
  headerNote?: string;
}

export interface DeliverPendingCommentsResult {
  ok: boolean;
  skipped?: boolean;
  stale?: boolean;
  error?: string;
}

export function makeDeliveryKey(wsPath: string, scope: DiffScope): string {
  return `${wsPath}::${scope}`;
}

interface ReviewStoreInternal {
  loadSeq: number;
  lastGuideVersion: string | null;
  initializedViewWs: string | null;
  initialViewParam: StreamMode | null;
  renderedDiffs: Set<string>;
  manuallyUnviewedIds: Set<string>;
  autoMarkInFlightIds: Set<string>;
  toastTimerId: ReturnType<typeof setTimeout> | null;
}

export interface ReviewStoreState extends CommitState, CommitActions {
  workspaces: WorkspaceListItem[];
  wsPath: string;
  scope: DiffScope;
  onlyUnviewed: boolean;
  review: WorkspaceReviewResponse | null;
  loading: boolean;
  error: string | null;

  sidebarOpen: boolean;
  rightDrawerOpen: boolean;
  rightDrawerTab: RightDrawerTab;
  quickOpenOpen: boolean;

  streamMode: StreamMode;
  focusedFileId: string | null;
  openFileTabs: string[];
  activeFileId: string | null;

  activeChapterId: string | null;
  expandedTreeChapters: Record<string, boolean>;

  collapsedCards: Record<string, boolean>;
  collapseUndoStack: string[];
  focusedViewModes: Record<string, FocusedFileViewMode>;
  fileContentCache: Record<string, FileContentPair>;
  diffErrors: Record<string, string>;
  deliveringKeys: Record<string, boolean>;

  jumpState: JumpState;
  flashLineTarget: FlashLineTarget | null;
  toast: ToastMessage | null;

  _internal: ReviewStoreInternal;

  // Simple UI actions
  showToast: (text: string, isError?: boolean) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setRightDrawerOpen: (open: boolean) => void;
  toggleRightDrawer: () => void;
  setRightDrawerTab: (tab: RightDrawerTab) => void;
  setQuickOpenOpen: (open: boolean) => void;
  toggleQuickOpen: () => void;
  toggleOnlyUnviewed: () => void;
  setActiveFileId: (fileId: string | null) => void;
  setFocusedViewMode: (fileId: string, mode: FocusedFileViewMode) => void;
  triggerFileComment: (fileId: string) => void;

  // Workspace & data loading
  selectWorkspace: (nextWs: string) => void;
  changeScope: (nextScope: DiffScope) => void;
  loadWorkspaces: () => Promise<void>;
  loadReview: (targetWs: string, targetScope: DiffScope) => Promise<void>;

  // Navigation & stream/tab actions
  selectStreamMode: (nextMode: StreamMode, autoMarkViewed: boolean) => void;
  openFocusedTab: (fileId: string, autoMarkViewed: boolean) => void;
  selectFocusedTab: (fileId: string, autoMarkViewed: boolean) => void;
  closeFocusedTab: (fileId: string, autoMarkViewed?: boolean) => void;
  scrollToFileInCurrentStream: (fileId: string, autoMarkViewed?: boolean) => void;
  selectChapter: (
    chapterId: string,
    readingMode: GuideReadingMode,
    autoMarkViewed?: boolean,
  ) => void;
  clickGuideChapter: (
    chapterId: string,
    readingMode: GuideReadingMode,
    autoMarkViewed?: boolean,
  ) => void;
  toggleGuideChapterTree: (chapterId: string) => void;
  selectFileInGuide: (fileId: string, chapterId?: string, autoMarkViewed?: boolean) => void;

  // Card folding
  toggleCollapseCard: (fileId: string) => void;
  undoCollapseCard: () => void;
  toggleCollapseAll: (allCollapsed: boolean) => void;

  // Viewed state & file content
  toggleViewed: (file: DiffFileSummary) => Promise<void>;
  recordRenderedDiff: (file: DiffFileSummary, surface: DiffSurface, version: string) => void;
  autoMarkViewedFile: (
    file: DiffFileSummary,
    enabled: boolean,
    surface?: DiffSurface,
  ) => Promise<void>;
  loadLazyDiff: (file: DiffFileSummary, signal?: AbortSignal) => Promise<void>;
  loadFileContentSide: (file: DiffFileSummary, side: CommentSide) => Promise<string | null>;
  loadBothSides: (
    file: DiffFileSummary,
  ) => Promise<{ oldText: string | null; newText: string | null }>;

  // Comments
  createLineComment: (
    file: DiffFileSummary,
    params: {
      side: CommentSide;
      startLine: number;
      endLine: number;
      codeSnippet: string;
      body: string;
    },
  ) => Promise<void>;
  createGlobalComment: (body: string) => Promise<void>;
  editComment: (commentId: string, body: string) => Promise<void>;
  deleteComment: (commentId: string) => Promise<void>;
  changeComment: (comment: ReviewComment, action: CommentAction) => Promise<void>;
  changeComments: (comments: ReviewComment[], action: CommentBatchAction) => Promise<boolean>;
  deliverPendingComments: (
    params: DeliverPendingCommentsParams,
  ) => Promise<DeliverPendingCommentsResult>;
  jumpToComment: (comment: ReviewComment, autoMarkViewed?: boolean, fileOnly?: boolean) => void;

  resetStore: (initialUrl?: {
    wsPath?: string;
    scope?: DiffScope;
    initialView?: StreamMode | null;
  }) => void;
}

function createInitialData(overrides?: {
  wsPath?: string;
  scope?: DiffScope;
  initialView?: StreamMode | null;
}) {
  const urlInit = overrides
    ? {
        wsPath: overrides.wsPath ?? '',
        scope: overrides.scope ?? 'branch',
        initialView: overrides.initialView ?? null,
      }
    : readInitialUrlState();

  return {
    ...initialCommitState(urlInit.scope === 'uncommitted'),
    workspaces: [] as WorkspaceListItem[],
    wsPath: urlInit.wsPath,
    scope: urlInit.scope,
    onlyUnviewed: false,
    review: null as WorkspaceReviewResponse | null,
    loading: false,
    error: null as string | null,

    sidebarOpen: true,
    rightDrawerOpen: false,
    rightDrawerTab: 'comments' as RightDrawerTab,
    quickOpenOpen: false,

    streamMode: (urlInit.initialView ?? 'all') as StreamMode,
    focusedFileId: null as string | null,
    openFileTabs: [] as string[],
    activeFileId: null as string | null,

    activeChapterId: null as string | null,
    expandedTreeChapters: {} as Record<string, boolean>,

    collapsedCards: {} as Record<string, boolean>,
    collapseUndoStack: [] as string[],
    focusedViewModes: {} as Record<string, FocusedFileViewMode>,
    fileContentCache: {} as Record<string, FileContentPair>,
    diffErrors: {} as Record<string, string>,
    deliveringKeys: {} as Record<string, boolean>,

    jumpState: { nonce: 0, target: null } as JumpState,
    flashLineTarget: null as FlashLineTarget | null,
    toast: null as ToastMessage | null,

    _internal: {
      loadSeq: 0,
      lastGuideVersion: null,
      initializedViewWs: null,
      initialViewParam: urlInit.initialView,
      renderedDiffs: new Set<string>(),
      manuallyUnviewedIds: new Set<string>(),
      autoMarkInFlightIds: new Set<string>(),
      toastTimerId: null,
    } satisfies ReviewStoreInternal,
  };
}

export function selectEffectiveWs(state: Pick<ReviewStoreState, 'review' | 'wsPath'>): string {
  return state.review?.workspaceRoot || state.review?.workspace.rootPath || state.wsPath;
}

export function selectMutationsDisabled(
  state: Pick<ReviewStoreState, 'review' | 'loading' | 'scope' | 'wsPath'>,
): boolean {
  const effectiveWs = selectEffectiveWs(state);
  return (
    !state.review ||
    (state.loading && (state.review.scope !== state.scope || effectiveWs !== state.wsPath))
  );
}

export function selectAllFiles(review: WorkspaceReviewResponse | null): DiffFileSummary[] {
  if (!review) return [];
  return review.repos.flatMap((r) => r.files);
}

export function selectFileById(allFiles: DiffFileSummary[]): Map<string, DiffFileSummary> {
  const map = new Map<string, DiffFileSummary>();
  for (const f of allFiles) map.set(f.id, f);
  return map;
}

export function selectNavigableGuideChapterIds(
  review: WorkspaceReviewResponse | null,
  fileById: Map<string, DiffFileSummary>,
): string[] {
  if (!review?.guide) return [];
  const ids = review.guide.sections.map((s) => s.id);
  if (review.guide.unplacedFiles.some((uf) => fileById.has(uf.id))) {
    ids.push('__unplaced__');
  }
  if (review.guide.addedFiles.some((id) => fileById.has(id))) {
    ids.push('__added__');
  }
  return ids;
}

export function findChapterIdForFile(
  review: WorkspaceReviewResponse | null,
  fileId: string,
): string | null {
  if (!review?.guide) return null;
  const owner = review.guide.sections.find((s) => s.files.some((f) => f.id === fileId));
  if (owner) return owner.id;
  if (review.guide.unplacedFiles.some((uf) => uf.id === fileId)) return '__unplaced__';
  if (review.guide.addedFiles.includes(fileId)) return '__added__';
  return null;
}

export function selectOrderedVisibleFiles(params: {
  review: WorkspaceReviewResponse | null;
  streamMode: StreamMode;
  guideReadingMode: GuideReadingMode;
  navigableGuideChapterIds: string[];
  activeChapterIndex: number;
  fileById: Map<string, DiffFileSummary>;
  allFiles: DiffFileSummary[];
  onlyUnviewed: boolean;
}): DiffFileSummary[] {
  const {
    review,
    streamMode,
    guideReadingMode,
    navigableGuideChapterIds,
    activeChapterIndex,
    fileById,
    allFiles,
    onlyUnviewed,
  } = params;
  if (!review) return [];
  if (streamMode === 'guide' && review.guide) {
    const targetChapterIds =
      guideReadingMode === 'chapter'
        ? [navigableGuideChapterIds[activeChapterIndex]].filter(Boolean)
        : navigableGuideChapterIds;

    const out: DiffFileSummary[] = [];
    for (const chId of targetChapterIds) {
      if (chId === '__unplaced__') {
        for (const uf of review.guide.unplacedFiles) {
          const live = fileById.get(uf.id);
          if (!live) continue;
          if (onlyUnviewed && live.viewedStatus === 'viewed') continue;
          out.push(live);
        }
      } else if (chId === '__added__') {
        for (const id of review.guide.addedFiles) {
          const live = fileById.get(id);
          if (!live) continue;
          if (onlyUnviewed && live.viewedStatus === 'viewed') continue;
          out.push(live);
        }
      } else {
        const sec = review.guide.sections.find((s) => s.id === chId);
        if (!sec) continue;
        for (const gf of sec.files) {
          const live = fileById.get(gf.id);
          if (!live) continue;
          if (onlyUnviewed && live.viewedStatus === 'viewed') continue;
          out.push(live);
        }
      }
    }
    return out;
  }
  return allFiles.filter((f) => !(onlyUnviewed && f.viewedStatus === 'viewed'));
}

function applyViewedStateLocal(
  review: WorkspaceReviewResponse | null,
  file: DiffFileSummary,
  nextViewed: boolean,
  viewedStatus: DiffFileSummary['viewedStatus'],
  viewedAt?: string,
): WorkspaceReviewResponse | null {
  if (!review) return review;
  let viewedDelta = 0;
  let changedDelta = 0;

  const nextRepos = review.repos.map((r) => {
    if (r.id !== file.repoId) return r;
    return {
      ...r,
      files: r.files.map((f) => {
        if (f.id !== file.id) return f;
        if (f.viewedStatus === 'viewed' && !nextViewed) viewedDelta -= 1;
        if (f.viewedStatus !== 'viewed' && nextViewed) viewedDelta += 1;
        if (f.viewedStatus === 'changed-since-viewed') changedDelta -= 1;
        return { ...f, viewedStatus, viewedAt };
      }),
    };
  });

  return {
    ...review,
    repos: nextRepos,
    summary: {
      ...review.summary,
      viewedFiles: Math.max(0, review.summary.viewedFiles + viewedDelta),
      changedSinceViewedFiles: Math.max(0, review.summary.changedSinceViewedFiles + changedDelta),
    },
  };
}

function mergeCommentUpdates(review: WorkspaceReviewResponse | null, updates: ReviewComment[]) {
  if (!review) return review;
  const byId = new Map(updates.map((comment) => [comment.id, comment]));
  return {
    ...review,
    comments: review.comments.map((comment) => {
      const next = byId.get(comment.id);
      return next && next.scope === comment.scope && next.updatedAt >= comment.updatedAt
        ? next
        : comment;
    }),
  };
}

function commentError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) return i18n.t('comments.versionChanged');
  return err instanceof Error ? err.message : i18n.t('comments.lifecycleError');
}

export const useReviewStore = create<ReviewStoreState>((set, get) => {
  const queueDiffLoad = createDiffLoadQueue();
  const evidenceKey = (state: ReviewStoreState, file: DiffFileSummary, surface: DiffSurface) =>
    JSON.stringify([
      state.review?.generatedAt,
      diffDraftKey(selectEffectiveWs(state), state.scope, file),
      surface,
    ]);
  const liveFile = (state: ReviewStoreState, file: DiffFileSummary) =>
    state.review?.repos
      .find((repo) => repo.id === file.repoId)
      ?.files.find((item) => item.id === file.id && item.fingerprint === file.fingerprint);

  const maybeAutoMarkLeavingFocused = (nextFocusedId: string | null, autoMarkViewed: boolean) => {
    const state = get();
    if (state.focusedFileId === null || state.focusedFileId === nextFocusedId) {
      return;
    }
    const prevFile = selectAllFiles(state.review).find((f) => f.id === state.focusedFileId);
    if (prevFile && prevFile.patchLoaded && !prevFile.isBinary) {
      void state.autoMarkViewedFile(prevFile, autoMarkViewed, 'focused');
      state._internal.renderedDiffs.delete(evidenceKey(state, prevFile, 'focused'));
    }
  };

  return {
    ...createInitialData(),

    ...createCommitActions(set, get),

    showToast: (text, isError = false) => {
      const internal = get()._internal;
      if (internal.toastTimerId !== null) {
        clearTimeout(internal.toastTimerId);
      }
      set({ toast: { text, isError } });
      internal.toastTimerId = setTimeout(() => {
        if (get().toast?.text === text) {
          set({ toast: null });
        }
      }, 3000);
    },

    setSidebarOpen: (open) => set({ sidebarOpen: open }),
    toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
    setRightDrawerOpen: (open) => set({ rightDrawerOpen: open }),
    toggleRightDrawer: () => set((s) => ({ rightDrawerOpen: !s.rightDrawerOpen })),
    setRightDrawerTab: (tab) => set({ rightDrawerTab: tab }),
    setQuickOpenOpen: (open) => set({ quickOpenOpen: open }),
    toggleQuickOpen: () => set((s) => ({ quickOpenOpen: !s.quickOpenOpen })),
    toggleOnlyUnviewed: () => set((s) => ({ onlyUnviewed: !s.onlyUnviewed })),
    setActiveFileId: (fileId) =>
      set((s) => (s.activeFileId === fileId ? s : { activeFileId: fileId })),
    setFocusedViewMode: (fileId, mode) =>
      set((s) => ({ focusedViewModes: { ...s.focusedViewModes, [fileId]: mode } })),
    triggerFileComment: (fileId) => {
      const state = get();
      const file = selectAllFiles(state.review).find((item) => item.id === fileId);
      if (file && state.review) {
        useDiffDraftStore
          .getState()
          .select(diffDraftKey(selectEffectiveWs(state), state.review.scope, file), {
            side: 'new',
            startLine: 0,
            endLine: 0,
            isFileLevel: true,
          });
      }
    },

    selectWorkspace: (nextWs) => {
      get().exitCommits();
      const { scope, _internal } = get();
      _internal.initializedViewWs = null;
      _internal.initialViewParam = null;
      set({
        ...initialCommitState(scope === 'uncommitted'),
        wsPath: nextWs,
        openFileTabs: [],
        focusedFileId: null,
        diffErrors: {},
      });
      syncReviewUrl(nextWs, scope);
    },

    changeScope: (nextScope) => {
      const state = get();
      const effectiveWs = selectEffectiveWs(state);
      set({ scope: nextScope, diffErrors: {} });
      syncReviewUrl(effectiveWs, nextScope, state.streamMode);
    },

    loadWorkspaces: async () => {
      try {
        const res = await fetchWorkspaces();
        const { wsPath, scope } = get();
        if (!wsPath && res.defaultWorkspace) {
          syncReviewUrl(res.defaultWorkspace, scope);
          set({ workspaces: res.workspaces, wsPath: res.defaultWorkspace });
        } else {
          set({ workspaces: res.workspaces });
        }
      } catch {
        // Non-fatal
      }
    },

    loadReview: async (targetWs, targetScope) => {
      if (!targetWs) return;
      const internal = get()._internal;
      const seq = ++internal.loadSeq;
      internal.renderedDiffs.clear();
      set({ loading: true, error: null });

      try {
        const data = await fetchWorkspaceReview(targetWs, targetScope);
        if (seq !== internal.loadSeq) return;

        internal.manuallyUnviewedIds.clear();
        internal.autoMarkInFlightIds.clear();

        const canonicalWs = data.workspaceRoot || data.workspace.rootPath;
        const guideVer = data.guide
          ? `${canonicalWs}:${targetScope}:${data.guide.snapshotDigest}:${data.guide.updatedAt}`
          : null;

        let nextChapterPatch: Partial<ReviewStoreState> = {};
        if (guideVer !== internal.lastGuideVersion) {
          internal.lastGuideVersion = guideVer;
          const firstSecId = data.guide?.sections[0]?.id ?? null;
          nextChapterPatch = {
            activeChapterId: firstSecId,
            expandedTreeChapters: firstSecId ? { [firstSecId]: true } : {},
          };
        }

        let resolvedViewForUrl: StreamMode | undefined;
        let nextStreamMode = get().streamMode;
        if (internal.initializedViewWs !== canonicalWs) {
          internal.initializedViewWs = canonicalWs;
          if (internal.initialViewParam) {
            resolvedViewForUrl = internal.initialViewParam;
            nextStreamMode = internal.initialViewParam;
            internal.initialViewParam = null;
          } else {
            const autoMode: StreamMode = data.guide && !get().commitWipActive ? 'guide' : 'all';
            resolvedViewForUrl = autoMode;
            nextStreamMode = autoMode;
          }
        }
        syncReviewUrl(canonicalWs, targetScope, resolvedViewForUrl);

        const allLiveFiles = data.repos.flatMap((r) => r.files);
        const validIds = new Set(allLiveFiles.map((f) => f.id));
        const firstFile = allLiveFiles[0];

        set((prev) => ({
          review: data,
          fileContentCache: {},
          diffErrors: {},
          collapsedCards: {},
          collapseUndoStack: [],
          wsPath: canonicalWs && canonicalWs !== targetWs ? canonicalWs : prev.wsPath,
          streamMode: nextStreamMode,
          openFileTabs: prev.openFileTabs.filter((id) => validIds.has(id)),
          focusedFileId:
            prev.focusedFileId && validIds.has(prev.focusedFileId) ? prev.focusedFileId : null,
          activeFileId:
            prev.activeFileId && validIds.has(prev.activeFileId)
              ? prev.activeFileId
              : (firstFile?.id ?? null),
          ...nextChapterPatch,
        }));

        get().applyPendingFile();

        if (typeof document !== 'undefined') {
          document.title = `${data.workspace.displayName} · GuideDiff`;
        }
      } catch (err) {
        if (seq !== internal.loadSeq) return;
        set({
          error: err instanceof Error ? err.message : i18n.t('app.loadWorkspaceError'),
        });
      } finally {
        if (seq === internal.loadSeq) {
          set({ loading: false });
        }
      }
    },

    selectStreamMode: (nextMode, autoMarkViewed) => {
      maybeAutoMarkLeavingFocused(null, autoMarkViewed);
      const state = get();
      const effectiveWs = selectEffectiveWs(state);
      set({ streamMode: nextMode, focusedFileId: null });
      if (effectiveWs) syncReviewUrl(effectiveWs, state.scope, nextMode);
    },

    openFocusedTab: (fileId, autoMarkViewed) => {
      maybeAutoMarkLeavingFocused(fileId, autoMarkViewed);
      set((s) => ({
        activeFileId: fileId,
        openFileTabs: s.openFileTabs.includes(fileId)
          ? s.openFileTabs
          : [...s.openFileTabs, fileId],
        focusedFileId: fileId,
        collapsedCards: { ...s.collapsedCards, [fileId]: false },
      }));
    },

    selectFocusedTab: (fileId, autoMarkViewed) => {
      maybeAutoMarkLeavingFocused(fileId, autoMarkViewed);
      set({ focusedFileId: fileId, activeFileId: fileId });
    },

    closeFocusedTab: (fileId, autoMarkViewed = false) => {
      if (get().focusedFileId === fileId) maybeAutoMarkLeavingFocused(null, autoMarkViewed);
      set((s) => {
        const idx = s.openFileTabs.indexOf(fileId);
        const nextTabs = s.openFileTabs.filter((id) => id !== fileId);
        if (s.focusedFileId !== fileId) {
          return { openFileTabs: nextTabs };
        }
        const fallback = nextTabs[Math.max(0, idx - 1)] ?? null;
        return {
          openFileTabs: nextTabs,
          focusedFileId: fallback,
          activeFileId: fallback ?? s.activeFileId,
        };
      });
    },

    scrollToFileInCurrentStream: (fileId, autoMarkViewed = false) => {
      maybeAutoMarkLeavingFocused(null, autoMarkViewed);
      set((s) => ({
        activeFileId: fileId,
        focusedFileId: null,
        collapsedCards: { ...s.collapsedCards, [fileId]: false },
        jumpState: {
          nonce: s.jumpState.nonce + 1,
          target: { kind: 'file', id: fileId },
        },
      }));
    },

    selectChapter: (chapterId, readingMode, autoMarkViewed = false) => {
      maybeAutoMarkLeavingFocused(null, autoMarkViewed);
      const state = get();
      const effectiveWs = selectEffectiveWs(state);
      set((s) => ({
        streamMode: 'guide',
        focusedFileId: null,
        activeChapterId: chapterId,
        expandedTreeChapters:
          readingMode === 'chapter'
            ? { [chapterId]: true }
            : { ...s.expandedTreeChapters, [chapterId]: true },
        jumpState: {
          nonce: s.jumpState.nonce + 1,
          target: { kind: 'chapter', id: chapterId },
        },
      }));
      if (effectiveWs) syncReviewUrl(effectiveWs, state.scope, 'guide');
    },

    clickGuideChapter: (chapterId, readingMode, autoMarkViewed = false) => {
      const state = get();
      if (readingMode === 'chapter') {
        if (state.activeChapterId === chapterId && state.focusedFileId === null) {
          set((s) => ({
            expandedTreeChapters: {
              ...s.expandedTreeChapters,
              [chapterId]: !s.expandedTreeChapters[chapterId],
            },
          }));
          return;
        }
        state.selectChapter(chapterId, readingMode, autoMarkViewed);
        return;
      }

      maybeAutoMarkLeavingFocused(null, autoMarkViewed);
      const effectiveWs = selectEffectiveWs(state);
      set((s) => ({
        activeChapterId: chapterId,
        expandedTreeChapters: { ...s.expandedTreeChapters, [chapterId]: true },
        streamMode: 'guide',
        focusedFileId: null,
        jumpState: {
          nonce: s.jumpState.nonce + 1,
          target: { kind: 'chapter', id: chapterId },
        },
      }));
      if (effectiveWs) syncReviewUrl(effectiveWs, state.scope, 'guide');
    },

    toggleGuideChapterTree: (chapterId) => {
      set((s) => ({
        expandedTreeChapters: {
          ...s.expandedTreeChapters,
          [chapterId]: !s.expandedTreeChapters[chapterId],
        },
      }));
    },

    selectFileInGuide: (fileId, chapterId, autoMarkViewed = false) => {
      maybeAutoMarkLeavingFocused(null, autoMarkViewed);
      const state = get();
      const targetChapter = chapterId ?? findChapterIdForFile(state.review, fileId);
      const effectiveWs = selectEffectiveWs(state);
      set((s) => ({
        ...(targetChapter
          ? {
              activeChapterId: targetChapter,
              expandedTreeChapters: {
                ...s.expandedTreeChapters,
                [targetChapter]: true,
              },
            }
          : {}),
        streamMode: 'guide',
        focusedFileId: null,
        activeFileId: fileId,
        collapsedCards: { ...s.collapsedCards, [fileId]: false },
        jumpState: {
          nonce: s.jumpState.nonce + 1,
          target: { kind: 'file', id: fileId },
        },
      }));
      if (effectiveWs) syncReviewUrl(effectiveWs, state.scope, 'guide');
    },

    toggleCollapseCard: (fileId) => {
      set((s) => {
        const nextCollapsed = !(s.collapsedCards[fileId] ?? false);
        return {
          collapsedCards: { ...s.collapsedCards, [fileId]: nextCollapsed },
          collapseUndoStack: nextCollapsed
            ? [...s.collapseUndoStack.filter((id) => id !== fileId), fileId]
            : s.collapseUndoStack,
        };
      });
    },

    undoCollapseCard: () => {
      const { focusedFileId, collapseUndoStack } = get();
      if (focusedFileId !== null || collapseUndoStack.length === 0) return;
      const lastId = collapseUndoStack[collapseUndoStack.length - 1];
      set((s) => ({
        collapseUndoStack: s.collapseUndoStack.slice(0, -1),
        collapsedCards: { ...s.collapsedCards, [lastId]: false },
        activeFileId: lastId,
        jumpState: {
          nonce: s.jumpState.nonce + 1,
          target: { kind: 'file', id: lastId },
        },
      }));
    },

    toggleCollapseAll: (allCollapsed) => {
      const nextState = !allCollapsed;
      const nextMap: Record<string, boolean> = {};
      for (const f of selectAllFiles(get().review)) {
        nextMap[f.id] = nextState;
      }
      set({ collapsedCards: nextMap });
    },

    toggleViewed: async (file) => {
      const state = get();
      const effectiveWs = selectEffectiveWs(state);
      if (!state.review || !effectiveWs || selectMutationsDisabled(state)) return;

      const reqSeq = state._internal.loadSeq;
      const nextViewed = file.viewedStatus !== 'viewed';
      if (nextViewed) state._internal.manuallyUnviewedIds.delete(file.id);
      else state._internal.manuallyUnviewedIds.add(file.id);

      try {
        const res = await setFileViewed({
          ws: effectiveWs,
          scope: state.review.scope,
          repoId: file.repoId,
          filePath: file.path,
          fingerprint: file.fingerprint,
          viewed: nextViewed,
        });
        if (reqSeq !== get()._internal.loadSeq) return;

        set((s) => ({
          review: applyViewedStateLocal(s.review, file, nextViewed, res.viewedStatus, res.viewedAt),
          ...(s.focusedFileId === null
            ? {
                collapsedCards: { ...s.collapsedCards, [file.id]: nextViewed },
                collapseUndoStack: nextViewed
                  ? [...s.collapseUndoStack.filter((id) => id !== file.id), file.id]
                  : s.collapseUndoStack,
              }
            : {}),
        }));
      } catch (err) {
        get().showToast(err instanceof Error ? err.message : i18n.t('app.updateViewedError'), true);
      }
    },

    recordRenderedDiff: (file, surface, version) => {
      const state = get();
      const current = liveFile(state, file);
      if (
        state.loading ||
        version !== state.review?.generatedAt ||
        !current?.patchLoaded ||
        !current.rawPatch ||
        current.isBinary ||
        (surface === 'focused' ? state.focusedFileId !== file.id : state.focusedFileId !== null)
      )
        return;
      state._internal.renderedDiffs.add(evidenceKey(state, file, surface));
    },

    autoMarkViewedFile: async (file, enabled, surface = 'stream') => {
      const state = get();
      const effectiveWs = selectEffectiveWs(state);
      if (
        !enabled ||
        !state.review ||
        state.loading ||
        state.scope !== state.review.scope ||
        !effectiveWs ||
        effectiveWs !== state.wsPath
      ) {
        return;
      }
      if (!state._internal.renderedDiffs.has(evidenceKey(state, file, surface))) return;
      const current = liveFile(state, file);
      if (!current?.patchLoaded || current.viewedStatus === 'viewed') return;
      if (state._internal.manuallyUnviewedIds.has(file.id)) return;

      const reqSeq = state._internal.loadSeq;
      const requestKey = JSON.stringify([reqSeq, file.id, file.fingerprint]);
      if (state._internal.autoMarkInFlightIds.has(requestKey)) return;
      state._internal.autoMarkInFlightIds.add(requestKey);
      try {
        const res = await setFileViewed({
          ws: effectiveWs,
          scope: state.review.scope,
          repoId: file.repoId,
          filePath: file.path,
          fingerprint: file.fingerprint,
          viewed: true,
        });
        if (reqSeq !== get()._internal.loadSeq) return;
        set((s) => ({
          review: applyViewedStateLocal(s.review, file, true, res.viewedStatus, res.viewedAt),
        }));
      } catch {
        // Silent for background auto-mark
      } finally {
        state._internal.autoMarkInFlightIds.delete(requestKey);
      }
    },

    loadLazyDiff: (file, signal) => {
      const state = get();
      const effectiveWs = selectEffectiveWs(state);
      const scope = state.review?.scope;
      if (!effectiveWs || !scope || scope !== state.scope) return Promise.resolve();

      const reqSeq = state._internal.loadSeq;
      const isCurrent = () => {
        const next = get();
        return (
          !signal?.aborted &&
          reqSeq === next._internal.loadSeq &&
          state.wsPath === next.wsPath &&
          scope === next.scope &&
          liveFile(next, file)
        );
      };

      return queueDiffLoad(async () => {
        const current = isCurrent();
        if (!current || current.patchLoaded) return;

        set((s) => {
          if (!(file.id in s.diffErrors)) return s;
          const { [file.id]: _removed, ...rest } = s.diffErrors;
          return { diffErrors: rest };
        });

        try {
          const res = await fetchFileDiff(
            effectiveWs,
            file.repoId,
            file.path,
            scope,
            file.oldPath,
            signal,
          );
          if (!isCurrent()) return;

          if (res.fingerprint !== file.fingerprint) {
            throw new Error(i18n.t('app.fileChangedOnDiskToast'));
          }
          if (!res.patchLoaded && !res.isBinary) {
            throw new Error(i18n.t('diffCanvas.diffLimit'));
          }

          set((s) => {
            if (!s.review) return s;
            const { [file.id]: _cleared, ...restErrors } = s.diffErrors;
            return {
              diffErrors: restErrors,
              review: {
                ...s.review,
                repos: s.review.repos.map((r) =>
                  r.id !== file.repoId
                    ? r
                    : {
                        ...r,
                        files: r.files.map((f) =>
                          f.id !== file.id || f.fingerprint !== file.fingerprint
                            ? f
                            : {
                                ...f,
                                patchLoaded: res.patchLoaded,
                                lazyReason: res.lazyReason,
                                isBinary: res.isBinary,
                                rawPatch: res.rawPatch,
                              },
                        ),
                      },
                ),
              },
            };
          });
        } catch (err) {
          if (!isCurrent()) return;
          const message = err instanceof Error ? err.message : i18n.t('app.loadDiffError');
          set((s) => ({
            diffErrors: { ...s.diffErrors, [file.id]: message },
          }));
          get().showToast(message, true);
        }
      }, signal);
    },

    loadFileContentSide: async (file, side) => {
      const state = get();
      const effectiveWs = selectEffectiveWs(state);
      if (!effectiveWs || !state.review) return null;

      const cached = state.fileContentCache[file.id];
      if (side === 'new' && cached?.newText !== undefined) return cached.newText;
      if (side === 'old' && cached?.oldText !== undefined) return cached.oldText;

      if (side === 'new' && file.status === 'deleted') {
        set((s) => ({
          fileContentCache: {
            ...s.fileContentCache,
            [file.id]: { ...s.fileContentCache[file.id], newText: null },
          },
        }));
        return null;
      }
      if (side === 'old' && (file.status === 'added' || file.status === 'untracked')) {
        set((s) => ({
          fileContentCache: {
            ...s.fileContentCache,
            [file.id]: { ...s.fileContentCache[file.id], oldText: null },
          },
        }));
        return null;
      }

      const reqSeq = state._internal.loadSeq;
      try {
        const res = await fetchFileContent(
          effectiveWs,
          file.repoId,
          file.path,
          state.review.scope,
          side,
          file.oldPath,
        );
        if (reqSeq !== get()._internal.loadSeq) return null;
        const text = res.lines.length > 0 ? res.lines.join('\n') : null;
        set((s) => ({
          fileContentCache: {
            ...s.fileContentCache,
            [file.id]: {
              ...s.fileContentCache[file.id],
              ...(side === 'new' ? { newText: text } : { oldText: text }),
            },
          },
        }));
        return text;
      } catch {
        if (reqSeq !== get()._internal.loadSeq) return null;
        set((s) => ({
          fileContentCache: {
            ...s.fileContentCache,
            [file.id]: {
              ...s.fileContentCache[file.id],
              ...(side === 'new' ? { newText: null } : { oldText: null }),
            },
          },
        }));
        return null;
      }
    },

    loadBothSides: async (file) => {
      const { loadFileContentSide } = get();
      const [oldText, newText] = await Promise.all([
        loadFileContentSide(file, 'old'),
        loadFileContentSide(file, 'new'),
      ]);
      return { oldText, newText };
    },

    createLineComment: async (file, params) => {
      const state = get();
      const effectiveWs = selectEffectiveWs(state);
      if (!effectiveWs || !state.review || selectMutationsDisabled(state)) return;
      const reqSeq = state._internal.loadSeq;
      const res = await createComment({
        ws: effectiveWs,
        scope: state.review.scope,
        repoId: file.repoId,
        repoName: file.repoName,
        filePath: file.path,
        prefixedPath: file.prefixedPath,
        side: params.side,
        startLine: params.startLine,
        endLine: params.endLine,
        codeSnippet: params.codeSnippet,
        body: params.body,
      });
      if (reqSeq !== get()._internal.loadSeq) return;
      set((s) => ({
        review: s.review
          ? { ...s.review, comments: [...s.review.comments, res.comment] }
          : s.review,
      }));
      get().showToast(i18n.t('app.commentAdded'));
    },

    createGlobalComment: async (body) => {
      const state = get();
      const effectiveWs = selectEffectiveWs(state);
      if (!effectiveWs || !state.review || selectMutationsDisabled(state)) return;
      const reqSeq = state._internal.loadSeq;
      const res = await createComment({
        ws: effectiveWs,
        scope: state.review.scope,
        repoId: GLOBAL_COMMENT_REPO_ID,
        repoName: state.review.workspace.displayName || 'workspace',
        filePath: GLOBAL_COMMENT_FILE_PATH,
        prefixedPath: GLOBAL_COMMENT_FILE_PATH,
        side: 'new',
        startLine: 0,
        endLine: 0,
        body,
      });
      if (reqSeq !== get()._internal.loadSeq) return;
      set((s) => ({
        review: s.review
          ? { ...s.review, comments: [...s.review.comments, res.comment] }
          : s.review,
      }));
      get().showToast(i18n.t('app.globalCommentAdded'));
    },

    editComment: async (commentId, body) => {
      const state = get();
      const ws = selectEffectiveWs(state);
      const scope = state.scope;
      const comment = state.review?.comments.find((c) => c.id === commentId && c.scope === scope);
      if (!ws || !comment || selectMutationsDisabled(state)) return;
      const reqSeq = state._internal.loadSeq;
      try {
        const res = await updateComment({
          ws,
          scope,
          commentId,
          expectedVersion: comment.updatedAt,
          body,
        });
        if (reqSeq !== get()._internal.loadSeq || scope !== get().scope) return;
        set((s) => ({ review: mergeCommentUpdates(s.review, [res.comment]) }));
        get().showToast(i18n.t('app.commentUpdated'));
      } catch (err) {
        get().showToast(commentError(err), true);
        throw err;
      }
    },

    deleteComment: async (commentId) => {
      const state = get();
      const effectiveWs = selectEffectiveWs(state);
      const comment = state.review?.comments.find(
        (c) => c.id === commentId && c.scope === state.scope,
      );
      if (!effectiveWs || !comment || selectMutationsDisabled(state)) return;
      const reqSeq = state._internal.loadSeq;
      try {
        const res = await deleteComment({ ws: effectiveWs, commentId });
        if (reqSeq !== get()._internal.loadSeq || !res.deleted) return;
        set((s) => ({
          review: s.review
            ? { ...s.review, comments: s.review.comments.filter((c) => c.id !== commentId) }
            : null,
        }));
        get().showToast(i18n.t('app.commentDeleted'));
      } catch (err) {
        get().showToast(commentError(err), true);
      }
    },

    changeComment: async (comment, action) => {
      const state = get();
      const ws = selectEffectiveWs(state);
      const scope = state.scope;
      if (!ws || comment.scope !== scope || selectMutationsDisabled(state)) return;
      const reqSeq = state._internal.loadSeq;
      const file = state.review?.repos
        .find((repo) => repo.id === comment.repoId)
        ?.files.find((candidate) => candidate.path === comment.filePath);
      try {
        const result = await updateComment({
          ws,
          scope,
          commentId: comment.id,
          expectedVersion: comment.updatedAt,
          action,
          ...(action === 'acknowledge-change'
            ? { expectedFileFingerprint: file?.fingerprint ?? null }
            : {}),
        });
        if (reqSeq !== get()._internal.loadSeq || scope !== get().scope) return;
        set((s) => ({ review: mergeCommentUpdates(s.review, [result.comment]) }));
      } catch (err) {
        if (reqSeq === get()._internal.loadSeq) get().showToast(commentError(err), true);
      }
    },

    changeComments: async (comments, action) => {
      const state = get();
      const ws = selectEffectiveWs(state);
      const scope = state.scope;
      if (
        !ws ||
        !comments.length ||
        comments.some((comment) => comment.scope !== scope) ||
        selectMutationsDisabled(state)
      )
        return false;
      const reqSeq = state._internal.loadSeq;
      const commentIds = new Set(comments.map((comment) => comment.id));
      try {
        const result = await changeCommentBatch(action, {
          ws,
          scope,
          commentIds: [...commentIds],
          expectedVersions: Object.fromEntries(
            comments.map((comment) => [comment.id, comment.updatedAt]),
          ),
        });
        if (reqSeq !== get()._internal.loadSeq || scope !== get().scope) return false;
        set((s) => ({
          review:
            action === 'clear-history' && s.review
              ? {
                  ...s.review,
                  comments: s.review.comments.filter((comment) => !commentIds.has(comment.id)),
                }
              : mergeCommentUpdates(
                  s.review,
                  result.comments.filter((comment) => commentIds.has(comment.id)),
                ),
        }));
        return true;
      } catch (err) {
        if (reqSeq === get()._internal.loadSeq) get().showToast(commentError(err), true);
        return false;
      }
    },

    deliverPendingComments: async (params) => {
      const key = makeDeliveryKey(params.ws, params.scope);
      if (get().deliveringKeys[key]) {
        return { ok: false, skipped: true };
      }

      set((s) => ({
        deliveringKeys: { ...s.deliveringKeys, [key]: true },
      }));

      try {
        const review = get().review;
        const requested = new Set(params.commentIds);
        const selected =
          review?.comments.filter((c) => c.scope === params.scope && requested.has(c.id)) ?? [];
        const expectedFileFingerprints = new Map<string, string | null>();
        for (const comment of selected) {
          if (isGlobalComment(comment)) continue;
          const repo = review?.repos.find((repo) => repo.id === comment.repoId);
          if (!repo || repo.error || repo.scanErrors?.length) continue;
          const file = repo.files.find((file) => file.path === comment.filePath);
          expectedFileFingerprints.set(comment.id, file?.fingerprint ?? null);
        }
        const res = await deliverNotes({
          ...params,
          expectedVersions:
            params.expectedVersions ?? Object.fromEntries(selected.map((c) => [c.id, c.updatedAt])),
          expectedFileFingerprints: Object.fromEntries(expectedFileFingerprints),
        });

        const current = get();
        const isStillOrigin =
          selectEffectiveWs(current) === params.ws && current.scope === params.scope;

        if (isStillOrigin) {
          set((s) => ({
            review: mergeCommentUpdates(
              s.review,
              res.comments.filter((c) => requested.has(c.id)),
            ),
          }));
          get().showToast(
            i18n.t('drawer.deliveredToast', {
              count: res.deliveredCount,
              target: res.targetLabel,
            }),
          );
        }

        return { ok: true, stale: !isStillOrigin };
      } catch (err) {
        const current = get();
        const isStillOrigin =
          selectEffectiveWs(current) === params.ws && current.scope === params.scope;
        const message = commentError(err);
        return { ok: false, stale: !isStillOrigin, error: message };
      } finally {
        set((s) => {
          const { [key]: _done, ...rest } = s.deliveringKeys;
          return { deliveringKeys: rest };
        });
      }
    },

    jumpToComment: (comment, autoMarkViewed = false, fileOnly = false) => {
      get().exitCommits();
      const state = get();
      if (comment.scope !== state.scope || comment.status === 'resolved') return;
      const targetId = `${comment.repoId}:${comment.filePath}`;
      const file = selectAllFiles(state.review).find((f) => f.id === targetId);
      if (!file) return;

      const chapterId = findChapterIdForFile(state.review, targetId);
      const inGuide = state.streamMode === 'guide' && state.review?.guide && chapterId;
      maybeAutoMarkLeavingFocused(inGuide ? null : targetId, autoMarkViewed);
      set((s) => {
        const next: Partial<ReviewStoreState> = {
          activeFileId: targetId,
          collapsedCards: { ...s.collapsedCards, [targetId]: false },
        };

        if (s.onlyUnviewed && file.viewedStatus === 'viewed') {
          next.onlyUnviewed = false;
        }

        if (s.streamMode === 'guide' && s.review?.guide && chapterId) {
          next.activeChapterId = chapterId;
          next.expandedTreeChapters = { ...s.expandedTreeChapters, [chapterId]: true };
          next.focusedFileId = null;
        } else if (s.focusedFileId !== null && s.focusedFileId !== targetId) {
          next.focusedFileId = null;
        } else if (s.focusedFileId === targetId) {
          next.focusedViewModes = { ...s.focusedViewModes, [targetId]: 'diff' };
        }

        if (!fileOnly && comment.endLine > 0) {
          next.flashLineTarget = {
            fileId: targetId,
            side: comment.side,
            line: comment.endLine,
            nonce: (s.flashLineTarget?.nonce ?? 0) + 1,
          };
        } else {
          next.jumpState = {
            nonce: s.jumpState.nonce + 1,
            target: { kind: 'file', id: targetId },
          };
        }

        return next;
      });
    },

    resetStore: (initialUrl) => {
      get().exitCommits();
      const prevTimer = get()._internal.toastTimerId;
      if (prevTimer !== null) clearTimeout(prevTimer);
      set(createInitialData(initialUrl));
    },
  };
});
