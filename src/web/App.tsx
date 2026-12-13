import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { WorkerPoolContextProvider } from '@pierre/diffs/react';
import {
  formatReviewNotes,
  getUnsentComments,
} from '../shared/commentFormat.js';
import {
  GLOBAL_COMMENT_FILE_PATH,
  GLOBAL_COMMENT_REPO_ID,
  type CommentSide,
  type DiffFileSummary,
  type DiffScope,
  type FocusedFileViewMode,
  type ReviewComment,
  type StreamMode,
  type WorkspaceListItem,
  type WorkspaceReviewResponse,
} from '../shared/types.js';
import {
  createComment,
  deleteComment,
  fetchFileContent,
  fetchFileDiff,
  fetchWorkspaceReview,
  fetchWorkspaces,
  setFileViewed,
  updateComment,
} from './api.js';
import { DiffCanvas } from './components/DiffCanvas.js';
import { QuickOpenModal } from './components/QuickOpenModal.js';
import { RightDrawer, type RightDrawerTab } from './components/RightDrawer.js';
import { Sidebar } from './components/Sidebar.js';
import { TabStrip } from './components/TabStrip.js';
import { TopBar } from './components/TopBar.js';
import { createDiffWorker } from './diffWorker.js';
import { useReviewPreferences } from './preferences.js';

function getInitialWsFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get('ws') || '';
}

function getInitialScopeFromUrl(): DiffScope {
  const params = new URLSearchParams(window.location.search);
  return params.get('scope') === 'uncommitted' ? 'uncommitted' : 'branch';
}

function getInitialViewFromUrl(): StreamMode | null {
  const params = new URLSearchParams(window.location.search);
  const view = params.get('view');
  if (view === 'guide' || view === 'all') return view;
  return null;
}

export const App: React.FC = () => {
  const { prefs, setTheme, updateDiff, updateList } = useReviewPreferences();

  const [workspaces, setWorkspaces] = useState<WorkspaceListItem[]>([]);
  const [wsPath, setWsPath] = useState<string>(getInitialWsFromUrl);
  const [scope, setScope] = useState<DiffScope>(getInitialScopeFromUrl);
  const [onlyUnviewed, setOnlyUnviewed] = useState(false);

  const [review, setReview] = useState<WorkspaceReviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Layout panels
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [rightDrawerTab, setRightDrawerTab] = useState<RightDrawerTab>('comments');
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);

  // Decoupled stream mode vs focused file tabs
  const initialViewParamRef = useRef<StreamMode | null>(getInitialViewFromUrl());
  const initializedViewWsRef = useRef<string | null>(null);
  const [streamMode, setStreamMode] = useState<StreamMode>(
    () => initialViewParamRef.current ?? 'all',
  );
  const [focusedFileId, setFocusedFileId] = useState<string | null>(null);
  const [openFileTabs, setOpenFileTabs] = useState<string[]>([]);
  const [activeFileId, setActiveFileId] = useState<string | null>(null);

  const [collapsedCards, setCollapsedCards] = useState<Record<string, boolean>>({});
  const [collapsedChapters, setCollapsedChapters] = useState<Record<string, boolean>>({});
  const [collapseUndoStack, setCollapseUndoStack] = useState<string[]>([]);
  const [focusedViewModes, setFocusedViewModes] = useState<
    Record<string, FocusedFileViewMode>
  >({});
  const [fileCommentNonces, setFileCommentNonces] = useState<Record<string, number>>(
    {},
  );
  const [fileContentCache, setFileContentCache] = useState<
    Record<string, { newText?: string | null; oldText?: string | null }>
  >({});

  const [jumpState, setJumpState] = useState<{
    nonce: number;
    target: { kind: 'file' | 'chapter'; id: string } | null;
  }>({ nonce: 0, target: null });

  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(
    null,
  );

  const loadSeqRef = useRef(0);
  const lastGuideVersionRef = useRef<string | null>(null);
  const fileRefs = useRef<Map<string, HTMLElement>>(new Map());
  const canvasContainerRef = useRef<HTMLElement | null>(null);
  const manuallyUnviewedRef = useRef<Set<string>>(new Set());
  const autoMarkInFlightRef = useRef<Set<string>>(new Set());

  const showToast = useCallback((text: string, isError = false) => {
    setToast({ text, isError });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 3000);
  }, []);

  const syncUrl = useCallback(
    (nextWs: string, nextScope: DiffScope, nextView?: StreamMode) => {
      const url = new URL(window.location.href);
      if (nextWs) url.searchParams.set('ws', nextWs);
      else url.searchParams.delete('ws');
      url.searchParams.set('scope', nextScope);
      if (nextView) url.searchParams.set('view', nextView);
      window.history.replaceState(null, '', url.toString());
    },
    [],
  );

  const loadWorkspaces = useCallback(async () => {
    try {
      const res = await fetchWorkspaces();
      setWorkspaces(res.workspaces);
      setWsPath((current) => {
        if (current) return current;
        if (res.defaultWorkspace) {
          syncUrl(res.defaultWorkspace, scope);
          return res.defaultWorkspace;
        }
        return current;
      });
    } catch {
      // Non-fatal
    }
  }, [scope, syncUrl]);

  const loadReview = useCallback(
    async (targetWs: string, targetScope: DiffScope) => {
      if (!targetWs) return;
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const data = await fetchWorkspaceReview(targetWs, targetScope);
        if (seq !== loadSeqRef.current) return;

        setReview(data);
        setFileContentCache({});
        setCollapsedCards({});
        setCollapseUndoStack([]);
        manuallyUnviewedRef.current.clear();
        autoMarkInFlightRef.current.clear();

        // Sync canonical workspaceRoot if symlink/alias was passed
        const canonicalWs = data.workspaceRoot || data.workspace.rootPath;
        if (canonicalWs && canonicalWs !== targetWs) {
          setWsPath(canonicalWs);
        }

        // Reset chapter collapse state when guide snapshot/version changes
        const guideVer = data.guide
          ? `${data.guide.snapshotDigest}:${data.guide.updatedAt}`
          : null;
        if (guideVer !== lastGuideVersionRef.current) {
          lastGuideVersionRef.current = guideVer;
          setCollapsedChapters({});
        }

        // Auto-select Guide ONLY on initial workspace load when URL had no ?view param and a guide exists
        let resolvedViewForUrl: StreamMode | undefined;
        if (initializedViewWsRef.current !== canonicalWs) {
          initializedViewWsRef.current = canonicalWs;
          if (initialViewParamRef.current) {
            resolvedViewForUrl = initialViewParamRef.current;
            setStreamMode(initialViewParamRef.current);
            initialViewParamRef.current = null;
          } else {
            const autoMode: StreamMode = data.guide ? 'guide' : 'all';
            resolvedViewForUrl = autoMode;
            setStreamMode(autoMode);
          }
        }
        syncUrl(canonicalWs, targetScope, resolvedViewForUrl);

        const validIds = new Set(data.repos.flatMap((r) => r.files.map((f) => f.id)));
        setOpenFileTabs((prev) => prev.filter((id) => validIds.has(id)));
        setFocusedFileId((prev) => (prev && validIds.has(prev) ? prev : null));

        const firstFile = data.repos.flatMap((r) => r.files)[0];
        setActiveFileId((prev) =>
          prev && validIds.has(prev) ? prev : (firstFile?.id ?? null),
        );
        document.title = `${data.workspace.displayName} · GuideDiff`;
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setError(err instanceof Error ? err.message : '加载工作区差异失败');
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [syncUrl],
  );

  useEffect(() => {
    loadWorkspaces();
  }, [loadWorkspaces]);

  useEffect(() => {
    if (wsPath) {
      void loadReview(wsPath, scope);
    }
  }, [wsPath, scope, loadReview]);

  const effectiveWs = review?.workspaceRoot || review?.workspace.rootPath || wsPath;
  const mutationsDisabled =
    !review || (loading && (review.scope !== scope || effectiveWs !== wsPath));

  const allFiles = useMemo<DiffFileSummary[]>(() => {
    if (!review) return [];
    return review.repos.flatMap((r) => r.files);
  }, [review]);

  const fileById = useMemo(() => {
    const map = new Map<string, DiffFileSummary>();
    for (const f of allFiles) map.set(f.id, f);
    return map;
  }, [allFiles]);

  // Visible files in the exact visual order of the active stream (chapter order in Guide mode)
  const orderedVisibleFiles = useMemo<DiffFileSummary[]>(() => {
    if (!review) return [];
    if (streamMode === 'guide' && review.guide) {
      const out: DiffFileSummary[] = [];
      for (const sec of review.guide.sections) {
        if (collapsedChapters[sec.id]) continue;
        for (const gf of sec.files) {
          const live = fileById.get(gf.id);
          if (!live) continue;
          if (onlyUnviewed && live.viewedStatus === 'viewed') continue;
          out.push(live);
        }
      }
      for (const uf of review.guide.unplacedFiles) {
        const live = fileById.get(uf.id);
        if (!live) continue;
        if (onlyUnviewed && live.viewedStatus === 'viewed') continue;
        out.push(live);
      }
      for (const id of review.guide.addedFiles) {
        const live = fileById.get(id);
        if (!live) continue;
        if (onlyUnviewed && live.viewedStatus === 'viewed') continue;
        out.push(live);
      }
      return out;
    }
    return allFiles.filter((f) => !(onlyUnviewed && f.viewedStatus === 'viewed'));
  }, [review, streamMode, collapsedChapters, fileById, allFiles, onlyUnviewed]);

  const unsentComments = useMemo(
    () => getUnsentComments(review?.comments ?? []),
    [review?.comments],
  );

  const registerFileRef = useCallback(
    (fileId: string, el: HTMLElement | null) => {
      if (el) fileRefs.current.set(fileId, el);
      else fileRefs.current.delete(fileId);
    },
    [],
  );

  const updateViewedStateLocal = useCallback(
    (
      file: DiffFileSummary,
      nextViewed: boolean,
      viewedStatus: DiffFileSummary['viewedStatus'],
      viewedAt?: string,
    ) => {
      setReview((prev) => {
        if (!prev) return prev;
        let viewedDelta = 0;
        let changedDelta = 0;

        const nextRepos = prev.repos.map((r) => {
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
          ...prev,
          repos: nextRepos,
          summary: {
            ...prev.summary,
            viewedFiles: Math.max(0, prev.summary.viewedFiles + viewedDelta),
            changedSinceViewedFiles: Math.max(
              0,
              prev.summary.changedSinceViewedFiles + changedDelta,
            ),
          },
        };
      });
    },
    [],
  );

  const handleToggleViewed = useCallback(
    async (file: DiffFileSummary) => {
      if (!review || !effectiveWs || mutationsDisabled) return;
      const reqSeq = loadSeqRef.current;
      const nextViewed = file.viewedStatus !== 'viewed';
      if (nextViewed) {
        manuallyUnviewedRef.current.delete(file.id);
      } else {
        manuallyUnviewedRef.current.add(file.id);
      }

      try {
        const res = await setFileViewed({
          ws: effectiveWs,
          scope: review.scope,
          repoId: file.repoId,
          filePath: file.path,
          fingerprint: file.fingerprint,
          viewed: nextViewed,
        });
        if (reqSeq !== loadSeqRef.current) return;
        updateViewedStateLocal(file, nextViewed, res.viewedStatus, res.viewedAt);

        if (focusedFileId === null) {
          setCollapsedCards((prev) => ({ ...prev, [file.id]: nextViewed }));
          if (nextViewed) {
            setCollapseUndoStack((prev) => [
              ...prev.filter((id) => id !== file.id),
              file.id,
            ]);
          }
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '更新已阅状态失败', true);
      }
    },
    [
      review,
      effectiveWs,
      mutationsDisabled,
      focusedFileId,
      updateViewedStateLocal,
      showToast,
    ],
  );

  const handleAutoMarkViewedFile = useCallback(
    async (file: DiffFileSummary) => {
      if (!prefs.list.autoMarkViewed || !review || !effectiveWs || mutationsDisabled) {
        return;
      }
      if (file.viewedStatus === 'viewed') return;
      if (manuallyUnviewedRef.current.has(file.id)) return;
      if (autoMarkInFlightRef.current.has(file.id)) return;

      const reqSeq = loadSeqRef.current;
      autoMarkInFlightRef.current.add(file.id);
      try {
        const res = await setFileViewed({
          ws: effectiveWs,
          scope: review.scope,
          repoId: file.repoId,
          filePath: file.path,
          fingerprint: file.fingerprint,
          viewed: true,
        });
        if (reqSeq !== loadSeqRef.current) return;
        updateViewedStateLocal(file, true, res.viewedStatus, res.viewedAt);
      } catch {
        // Silent for background auto-mark
      } finally {
        autoMarkInFlightRef.current.delete(file.id);
      }
    },
    [
      prefs.list.autoMarkViewed,
      review,
      effectiveWs,
      mutationsDisabled,
      updateViewedStateLocal,
    ],
  );

  const maybeAutoMarkLeavingFocused = useCallback(
    (nextFocusedId: string | null) => {
      if (
        prefs.list.autoMarkViewed &&
        focusedFileId !== null &&
        focusedFileId !== nextFocusedId
      ) {
        const prevFile = fileById.get(focusedFileId);
        if (prevFile && prevFile.patchLoaded && !prevFile.isBinary) {
          void handleAutoMarkViewedFile(prevFile);
        }
      }
    },
    [prefs.list.autoMarkViewed, focusedFileId, fileById, handleAutoMarkViewedFile],
  );

  const handleSelectStreamMode = useCallback(
    (nextMode: StreamMode) => {
      maybeAutoMarkLeavingFocused(null);
      setStreamMode(nextMode);
      setFocusedFileId(null);
      if (effectiveWs) syncUrl(effectiveWs, scope, nextMode);
    },
    [maybeAutoMarkLeavingFocused, effectiveWs, scope, syncUrl],
  );

  const handleOpenFocusedTab = useCallback(
    (fileId: string) => {
      maybeAutoMarkLeavingFocused(fileId);
      setActiveFileId(fileId);
      setOpenFileTabs((prev) => (prev.includes(fileId) ? prev : [...prev, fileId]));
      setFocusedFileId(fileId);
      setCollapsedCards((prev) => ({ ...prev, [fileId]: false }));
    },
    [maybeAutoMarkLeavingFocused],
  );

  const handleSelectFocusedTab = useCallback(
    (fileId: string) => {
      maybeAutoMarkLeavingFocused(fileId);
      setFocusedFileId(fileId);
      setActiveFileId(fileId);
    },
    [maybeAutoMarkLeavingFocused],
  );

  const handleCloseFocusedTab = useCallback(
    (fileId: string) => {
      setOpenFileTabs((prev) => {
        const idx = prev.indexOf(fileId);
        const next = prev.filter((id) => id !== fileId);
        if (focusedFileId === fileId) {
          const fallback = next[Math.max(0, idx - 1)] ?? null;
          setFocusedFileId(fallback);
          if (fallback) setActiveFileId(fallback);
        }
        return next;
      });
    },
    [focusedFileId],
  );

  const scrollToFileInCurrentStream = useCallback((fileId: string) => {
    setActiveFileId(fileId);
    setFocusedFileId(null);
    setCollapsedCards((prev) => ({ ...prev, [fileId]: false }));
    setJumpState((prev) => ({
      nonce: prev.nonce + 1,
      target: { kind: 'file', id: fileId },
    }));
  }, []);

  const handleJumpToChapter = useCallback(
    (chapterId: string) => {
      setStreamMode('guide');
      setFocusedFileId(null);
      setCollapsedChapters((prev) => ({ ...prev, [chapterId]: false }));
      if (effectiveWs) syncUrl(effectiveWs, scope, 'guide');
      setJumpState((prev) => ({
        nonce: prev.nonce + 1,
        target: { kind: 'chapter', id: chapterId },
      }));
    },
    [effectiveWs, scope, syncUrl],
  );

  const handleSelectFileInGuide = useCallback(
    (fileId: string) => {
      // Ensure the chapter containing this file is expanded
      if (review?.guide) {
        const owner = review.guide.sections.find((s) =>
          s.files.some((f) => f.id === fileId),
        );
        if (owner) {
          setCollapsedChapters((prev) =>
            prev[owner.id] ? { ...prev, [owner.id]: false } : prev,
          );
        }
      }
      setStreamMode('guide');
      setFocusedFileId(null);
      setActiveFileId(fileId);
      setCollapsedCards((prev) => ({ ...prev, [fileId]: false }));
      if (effectiveWs) syncUrl(effectiveWs, scope, 'guide');
      setJumpState((prev) => ({
        nonce: prev.nonce + 1,
        target: { kind: 'file', id: fileId },
      }));
    },
    [review?.guide, effectiveWs, scope, syncUrl],
  );

  const handleToggleCollapseCard = useCallback((fileId: string) => {
    setCollapsedCards((prev) => {
      const currentlyCollapsed = prev[fileId] ?? false;
      const nextCollapsed = !currentlyCollapsed;
      if (nextCollapsed) {
        setCollapseUndoStack((s) => [...s.filter((id) => id !== fileId), fileId]);
      }
      return { ...prev, [fileId]: nextCollapsed };
    });
  }, []);

  const handleToggleChapterCollapse = useCallback((chapterId: string) => {
    setCollapsedChapters((prev) => ({ ...prev, [chapterId]: !prev[chapterId] }));
  }, []);

  const allCollapsed = useMemo(() => {
    if (orderedVisibleFiles.length === 0) return false;
    return orderedVisibleFiles.every((f) => {
      const defaultCol = f.viewedStatus === 'viewed' || f.category === 'generated';
      return collapsedCards[f.id] ?? defaultCol;
    });
  }, [orderedVisibleFiles, collapsedCards]);

  const handleToggleCollapseAll = useCallback(() => {
    const nextState = !allCollapsed;
    const nextMap: Record<string, boolean> = {};
    for (const f of allFiles) {
      nextMap[f.id] = nextState;
    }
    setCollapsedCards(nextMap);
  }, [allCollapsed, allFiles]);

  const handleLoadLazyDiff = useCallback(
    async (file: DiffFileSummary) => {
      if (!effectiveWs || !review) return;
      const reqSeq = loadSeqRef.current;
      try {
        const res = await fetchFileDiff(
          effectiveWs,
          file.repoId,
          file.path,
          review.scope,
          file.oldPath,
        );
        if (reqSeq !== loadSeqRef.current) return;

        // Keep summary fingerprint authoritative — NEVER overwrite f.fingerprint with detail hash!
        if (res.fingerprint && res.fingerprint !== file.fingerprint) {
          showToast('该文件在磁盘上已有新改动，建议按 R 刷新以同步最新指纹');
        }

        setReview((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            repos: prev.repos.map((r) =>
              r.id !== file.repoId
                ? r
                : {
                    ...r,
                    files: r.files.map((f) =>
                      f.id !== file.id
                        ? f
                        : {
                            ...f,
                            patchLoaded: true,
                            isBinary: res.isBinary,
                            rawPatch: res.rawPatch,
                            hunks: res.hunks,
                          },
                    ),
                  },
            ),
          };
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : '加载差异失败', true);
      }
    },
    [effectiveWs, review, showToast],
  );

  const handleLoadFileContentSide = useCallback(
    async (file: DiffFileSummary, side: CommentSide): Promise<string | null> => {
      if (!effectiveWs || !review) return null;
      const cached = fileContentCache[file.id];
      if (side === 'new' && cached?.newText !== undefined) return cached.newText;
      if (side === 'old' && cached?.oldText !== undefined) return cached.oldText;

      if (side === 'new' && file.status === 'deleted') {
        setFileContentCache((prev) => ({
          ...prev,
          [file.id]: { ...prev[file.id], newText: null },
        }));
        return null;
      }
      if (side === 'old' && (file.status === 'added' || file.status === 'untracked')) {
        setFileContentCache((prev) => ({
          ...prev,
          [file.id]: { ...prev[file.id], oldText: null },
        }));
        return null;
      }

      const reqSeq = loadSeqRef.current;
      try {
        const res = await fetchFileContent(
          effectiveWs,
          file.repoId,
          file.path,
          review.scope,
          side,
          file.oldPath,
        );
        if (reqSeq !== loadSeqRef.current) return null;
        const text = res.lines.length > 0 ? res.lines.join('\n') : null;
        setFileContentCache((prev) => ({
          ...prev,
          [file.id]: {
            ...prev[file.id],
            ...(side === 'new' ? { newText: text } : { oldText: text }),
          },
        }));
        return text;
      } catch {
        if (reqSeq !== loadSeqRef.current) return null;
        setFileContentCache((prev) => ({
          ...prev,
          [file.id]: {
            ...prev[file.id],
            ...(side === 'new' ? { newText: null } : { oldText: null }),
          },
        }));
        return null;
      }
    },
    [effectiveWs, review, fileContentCache],
  );

  const handleLoadBothSides = useCallback(
    async (file: DiffFileSummary) => {
      const [oldText, newText] = await Promise.all([
        handleLoadFileContentSide(file, 'old'),
        handleLoadFileContentSide(file, 'new'),
      ]);
      return { oldText, newText };
    },
    [handleLoadFileContentSide],
  );

  const handleCreateComment = useCallback(
    async (
      file: DiffFileSummary,
      params: {
        side: CommentSide;
        startLine: number;
        endLine: number;
        codeSnippet: string;
        body: string;
      },
    ) => {
      if (!effectiveWs || !review || mutationsDisabled) return;
      const reqSeq = loadSeqRef.current;
      const res = await createComment({
        ws: effectiveWs,
        scope: review.scope,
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
      if (reqSeq !== loadSeqRef.current) return;
      setReview((prev) => (prev ? { ...prev, comments: res.comments } : prev));
      showToast('备注已保存');
    },
    [effectiveWs, review, mutationsDisabled, showToast],
  );

  const handleCreateGlobalComment = useCallback(
    async (body: string) => {
      if (!effectiveWs || !review || mutationsDisabled) return;
      const reqSeq = loadSeqRef.current;
      const res = await createComment({
        ws: effectiveWs,
        scope: review.scope,
        repoId: GLOBAL_COMMENT_REPO_ID,
        repoName: review.workspace.displayName || 'workspace',
        filePath: GLOBAL_COMMENT_FILE_PATH,
        prefixedPath: GLOBAL_COMMENT_FILE_PATH,
        side: 'new',
        startLine: 0,
        endLine: 0,
        body,
      });
      if (reqSeq !== loadSeqRef.current) return;
      setReview((prev) => (prev ? { ...prev, comments: res.comments } : prev));
      showToast('全局备注已保存');
    },
    [effectiveWs, review, mutationsDisabled, showToast],
  );

  const handleEditComment = useCallback(
    async (commentId: string, body: string) => {
      if (!effectiveWs || mutationsDisabled) return;
      const reqSeq = loadSeqRef.current;
      const res = await updateComment({ ws: effectiveWs, commentId, body });
      if (reqSeq !== loadSeqRef.current) return;
      setReview((prev) => (prev ? { ...prev, comments: res.comments } : prev));
      showToast('备注已更新');
    },
    [effectiveWs, mutationsDisabled, showToast],
  );

  const handleDeleteComment = useCallback(
    async (commentId: string) => {
      if (!effectiveWs || mutationsDisabled) return;
      const reqSeq = loadSeqRef.current;
      const res = await deleteComment({ ws: effectiveWs, commentId });
      if (reqSeq !== loadSeqRef.current) return;
      setReview((prev) => (prev ? { ...prev, comments: res.comments } : prev));
      showToast('备注已删除');
    },
    [effectiveWs, mutationsDisabled, showToast],
  );

  const copyTextToClipboard = useCallback(
    async (text: string) => {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        showToast('已复制到剪贴板');
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showToast('已复制到剪贴板');
      }
    },
    [showToast],
  );

  const handleJumpToComment = useCallback(
    (comment: ReviewComment) => {
      const targetId = `${comment.repoId}:${comment.filePath}`;
      if (!fileById.has(targetId)) return;
      handleOpenFocusedTab(targetId);
      setFocusedViewModes((prev) => ({ ...prev, [targetId]: 'diff' }));
    },
    [fileById, handleOpenFocusedTab],
  );

  const handleTriggerFileComment = useCallback((fileId: string) => {
    setFileCommentNonces((prev) => ({ ...prev, [fileId]: (prev[fileId] ?? 0) + 1 }));
  }, []);

  // Scope hunk navigation strictly to the active DiffCanvas container
  const handleNavigateHunk = useCallback((direction: 1 | -1) => {
    const scopeRoot = canvasContainerRef.current ?? document;
    const hosts = Array.from(scopeRoot.querySelectorAll('diffs-container'));
    const targets: HTMLElement[] = [];
    for (const host of hosts) {
      const sr = host.shadowRoot;
      if (!sr) continue;
      const lines = sr.querySelectorAll<HTMLElement>(
        '[data-line-type="change-addition"][data-line], [data-line-type="change-deletion"][data-line]',
      );
      let prevIdx = -10;
      for (const el of lines) {
        const raw = Number.parseInt(el.getAttribute('data-line') || '0', 10);
        if (Math.abs(raw - prevIdx) > 2) {
          targets.push(el);
        }
        prevIdx = raw;
      }
    }
    if (targets.length === 0) return;
    const viewportMid = 120;
    let chosen: HTMLElement | undefined;
    if (direction > 0) {
      chosen = targets.find((el) => el.getBoundingClientRect().top > viewportMid + 12);
      if (!chosen) chosen = targets[0];
    } else {
      for (let i = targets.length - 1; i >= 0; i -= 1) {
        if (targets[i].getBoundingClientRect().top < viewportMid - 12) {
          chosen = targets[i];
          break;
        }
      }
      if (!chosen) chosen = targets[targets.length - 1];
    }
    chosen?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  // Comprehensive keyboard shortcut handler
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const keyLower = e.key.toLowerCase();

      if (mod && !e.altKey) {
        if (keyLower === 'p') {
          e.preventDefault();
          setQuickOpenOpen((v) => !v);
          return;
        }
        if (keyLower === 'b') {
          e.preventDefault();
          setSidebarOpen((v) => !v);
          return;
        }
        if (e.key === '.') {
          e.preventDefault();
          setRightDrawerOpen((v) => !v);
          return;
        }
        if (e.shiftKey && keyLower === 'y') {
          if (review && unsentComments.length > 0) {
            e.preventDefault();
            const text = formatReviewNotes(unsentComments, {
              isMultiRepo: review.workspace.mode === 'multi-repo',
              workspaceName: review.workspace.displayName,
            });
            void copyTextToClipboard(text);
          }
          return;
        }
      }

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (mod || e.altKey) return;

      if (e.key === 'Escape') {
        if (quickOpenOpen) setQuickOpenOpen(false);
        return;
      }

      const navigateFile = (delta: 1 | -1) => {
        if (orderedVisibleFiles.length === 0) return;
        const currentId = focusedFileId ?? activeFileId;
        const curIdx = orderedVisibleFiles.findIndex((f) => f.id === currentId);
        const nextIdx =
          delta > 0
            ? curIdx < 0
              ? 0
              : Math.min(orderedVisibleFiles.length - 1, curIdx + 1)
            : curIdx <= 0
              ? 0
              : curIdx - 1;
        const nextFile = orderedVisibleFiles[nextIdx];
        if (!nextFile) return;
        if (focusedFileId === null) {
          scrollToFileInCurrentStream(nextFile.id);
        } else {
          handleOpenFocusedTab(nextFile.id);
        }
      };

      if (e.key === 'j' || e.key === ']') {
        e.preventDefault();
        navigateFile(1);
      } else if (e.key === 'k' || e.key === '[') {
        e.preventDefault();
        navigateFile(-1);
      } else if (e.key === 'n') {
        e.preventDefault();
        handleNavigateHunk(1);
      } else if (e.key === 'N') {
        e.preventDefault();
        handleNavigateHunk(-1);
      } else if (e.key === 'v') {
        const curId = focusedFileId ?? activeFileId;
        const current = curId ? fileById.get(curId) : undefined;
        if (current) {
          e.preventDefault();
          void handleToggleViewed(current);
        }
      } else if (e.key === 'x') {
        if (focusedFileId === null && activeFileId) {
          e.preventDefault();
          handleToggleCollapseCard(activeFileId);
        }
      } else if (e.key === 'z') {
        if (focusedFileId === null && collapseUndoStack.length > 0) {
          e.preventDefault();
          const lastId = collapseUndoStack[collapseUndoStack.length - 1];
          setCollapseUndoStack((prev) => prev.slice(0, -1));
          setCollapsedCards((prev) => ({ ...prev, [lastId]: false }));
          scrollToFileInCurrentStream(lastId);
        }
      } else if (e.key === 'c') {
        const curId = focusedFileId ?? activeFileId;
        if (curId) {
          e.preventDefault();
          setCollapsedCards((prev) => ({ ...prev, [curId]: false }));
          handleTriggerFileComment(curId);
        }
      } else if (e.key === 'r') {
        e.preventDefault();
        if (wsPath) void loadReview(wsPath, scope);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    review,
    unsentComments,
    quickOpenOpen,
    orderedVisibleFiles,
    focusedFileId,
    activeFileId,
    fileById,
    collapseUndoStack,
    wsPath,
    scope,
    scrollToFileInCurrentStream,
    handleOpenFocusedTab,
    handleNavigateHunk,
    handleToggleViewed,
    handleToggleCollapseCard,
    handleTriggerFileComment,
    copyTextToClipboard,
    loadReview,
  ]);

  const poolOptions = useMemo(
    () => ({
      workerFactory: createDiffWorker,
      poolSize: 2,
      mainThreadMaxCharacters: 4000,
    }),
    [],
  );

  const highlighterOptions = useMemo(
    () => ({
      theme: { dark: 'pierre-dark', light: 'pierre-light' } as const,
      lineDiffType: prefs.diff.lineDiffType,
      langs: [
        'typescript',
        'tsx',
        'javascript',
        'jsx',
        'json',
        'css',
        'markdown',
        'yaml',
        'bash',
      ],
    }),
    [prefs.diff.lineDiffType],
  );

  const handleDelivered = (updatedComments: ReviewComment[], message: string) => {
    setReview((prev) => (prev ? { ...prev, comments: updatedComments } : prev));
    showToast(message);
  };

  return (
    <WorkerPoolContextProvider
      poolOptions={poolOptions}
      highlighterOptions={highlighterOptions}
    >
      <div className="app-shell">
        <TopBar
          workspaces={workspaces}
          currentWsPath={effectiveWs}
          topology={review?.workspace}
          summary={review?.summary}
          loading={loading}
          sidebarOpen={sidebarOpen}
          rightDrawerOpen={rightDrawerOpen}
          allCollapsed={allCollapsed}
          totalComments={review?.comments.length ?? 0}
          unsentCount={unsentComments.length}
          orcaAvailable={review?.orcaAvailable ?? false}
          theme={prefs.theme}
          diffOptions={prefs.diff}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleRightDrawer={() => setRightDrawerOpen((v) => !v)}
          onOpenDeliveryDrawer={() => {
            setRightDrawerTab('deliver');
            setRightDrawerOpen(true);
          }}
          onOpenQuickOpen={() => setQuickOpenOpen(true)}
          onSelectWorkspace={(nextWs) => {
            initializedViewWsRef.current = null;
            initialViewParamRef.current = null;
            setWsPath(nextWs);
            setOpenFileTabs([]);
            setFocusedFileId(null);
            syncUrl(nextWs, scope);
          }}
          onToggleCollapseAll={handleToggleCollapseAll}
          onRefresh={() => wsPath && void loadReview(wsPath, scope)}
          onSetTheme={setTheme}
          onUpdateDiffOptions={updateDiff}
        />

        {error ? (
          <div className="empty-state">
            <h3 className="error-title">无法加载工作区</h3>
            <p className="mono-error">{error}</p>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={() => wsPath && void loadReview(wsPath, scope)}
            >
              重试
            </button>
          </div>
        ) : !review ? (
          <div className="empty-state">
            <h3>{loading ? '正在分析工作区差异...' : '请选择一个工作区开始评审'}</h3>
            <p>支持单仓 Git 仓库 / Worktree 与多仓工作区（含 .orca-task-folder.json 与子目录自动扫描）。</p>
          </div>
        ) : (
          <div className="workspace-body">
            {sidebarOpen && (
              <Sidebar
                topology={review.workspace}
                repos={review.repos}
                comments={review.comments}
                summary={review.summary}
                scope={scope}
                streamMode={streamMode}
                guide={review.guide}
                orcaAvailable={review.orcaAvailable}
                activeFileId={activeFileId}
                onlyUnviewed={onlyUnviewed}
                mutationsDisabled={mutationsDisabled}
                listOptions={prefs.list}
                collapsedChapters={collapsedChapters}
                onChangeScope={(nextScope) => {
                  setScope(nextScope);
                  syncUrl(effectiveWs, nextScope, streamMode);
                }}
                onToggleOnlyUnviewed={() => setOnlyUnviewed((v) => !v)}
                onUpdateListOptions={updateList}
                onSelectFile={handleOpenFocusedTab}
                onSelectFileInGuide={handleSelectFileInGuide}
                onToggleChapterCollapse={handleToggleChapterCollapse}
                onJumpToChapter={handleJumpToChapter}
                onSwitchToAllChanges={() => handleSelectStreamMode('all')}
                onToggleViewed={handleToggleViewed}
              />
            )}

            <div className="main-pane">
              <TabStrip
                streamMode={streamMode}
                focusedFileId={focusedFileId}
                openFileTabs={openFileTabs}
                guideSectionCount={review.guide ? review.guide.sections.length : null}
                guideIsStale={review.guide?.isStale}
                fileById={fileById}
                isMultiRepo={review.workspace.mode === 'multi-repo'}
                onSelectStreamMode={handleSelectStreamMode}
                onSelectFocusedTab={handleSelectFocusedTab}
                onCloseFocusedTab={handleCloseFocusedTab}
              />

              <DiffCanvas
                workspaceRoot={effectiveWs}
                scope={review.scope}
                topology={review.workspace}
                repos={review.repos}
                comments={review.comments}
                guide={review.guide}
                orcaAvailable={review.orcaAvailable}
                cliBin={review.cliBin}
                scanErrors={review.scanErrors}
                streamMode={streamMode}
                focusedFileId={focusedFileId}
                activeFileId={activeFileId}
                onlyUnviewed={onlyUnviewed}
                mutationsDisabled={mutationsDisabled}
                theme={prefs.theme}
                diffOptions={prefs.diff}
                autoMarkViewed={prefs.list.autoMarkViewed}
                collapsedCards={collapsedCards}
                collapsedChapters={collapsedChapters}
                focusedViewModes={focusedViewModes}
                fileCommentNonces={fileCommentNonces}
                fileContentCache={fileContentCache}
                jumpNonce={jumpState.nonce}
                jumpTarget={jumpState.target}
                canvasContainerRef={canvasContainerRef}
                onToggleCollapse={handleToggleCollapseCard}
                onToggleChapterCollapse={handleToggleChapterCollapse}
                onOpenFocusedTab={handleOpenFocusedTab}
                onChangeFocusedViewMode={(fileId, mode) =>
                  setFocusedViewModes((prev) => ({ ...prev, [fileId]: mode }))
                }
                onToggleViewed={handleToggleViewed}
                onAutoMarkViewedFile={handleAutoMarkViewedFile}
                onTriggerFileComment={handleTriggerFileComment}
                onLoadLazyDiff={handleLoadLazyDiff}
                onLoadFileContentSide={handleLoadFileContentSide}
                onLoadBothSides={handleLoadBothSides}
                onCreateComment={handleCreateComment}
                onEditComment={handleEditComment}
                onDeleteComment={handleDeleteComment}
                onCopyText={copyTextToClipboard}
                onRefresh={() => wsPath && void loadReview(wsPath, scope)}
                registerFileRef={registerFileRef}
                onActiveFileVisible={(id) => setActiveFileId(id)}
              />
            </div>

            <RightDrawer
              open={rightDrawerOpen}
              activeTab={rightDrawerTab}
              wsPath={effectiveWs}
              scope={review.scope}
              topology={review.workspace}
              guide={review.guide}
              orcaAvailable={review.orcaAvailable}
              cliBin={review.cliBin}
              comments={review.comments}
              onChangeTab={setRightDrawerTab}
              onClose={() => setRightDrawerOpen(false)}
              onJumpToComment={handleJumpToComment}
              onCreateGlobalComment={handleCreateGlobalComment}
              onEditComment={handleEditComment}
              onDeleteComment={handleDeleteComment}
              onCopyFormatted={copyTextToClipboard}
              onDelivered={handleDelivered}
            />
          </div>
        )}

        {review && (
          <QuickOpenModal
            open={quickOpenOpen}
            files={allFiles}
            isMultiRepo={review.workspace.mode === 'multi-repo'}
            onClose={() => setQuickOpenOpen(false)}
            onSelectFile={handleOpenFocusedTab}
          />
        )}

        {toast && (
          <div className={`toast ${toast.isError ? 'error' : ''}`}>
            {toast.text}
          </div>
        )}
      </div>
    </WorkerPoolContextProvider>
  );
};
