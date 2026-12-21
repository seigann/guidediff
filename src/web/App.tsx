import { WorkerPoolContextProvider } from '@pierre/diffs/react';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { getUnsentComments } from '../shared/commentFormat.js';
import type { DiffFileSummary, RepoDiffSummary } from '../shared/types.js';
import { DiffCanvas } from './components/DiffCanvas.js';
import type { FlashLineTarget } from './components/diff/types.js';
import { PanelResizeHandle } from './components/PanelResizeHandle.js';
import { QuickOpenModal } from './components/QuickOpenModal.js';
import { RightDrawer } from './components/RightDrawer.js';
import { Sidebar } from './components/Sidebar.js';
import { StatusBar } from './components/StatusBar.js';
import { revealSearchMatch } from './components/search/revealSearchMatch.js';
import { SearchPanelTabs, WorkspaceSearch } from './components/search/WorkspaceSearch.js';
import { TopBar } from './components/TopBar.js';
import { createDiffWorker } from './diffWorker.js';
import { CommentLifecycleContext, useCommentLifecycle } from './hooks/useCommentLifecycle.js';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts.js';
import { useReviewPreferences } from './preferences.js';
import {
  selectAllFiles,
  selectEffectiveWs,
  selectFileById,
  selectMutationsDisabled,
  selectNavigableGuideChapterIds,
  selectOrderedVisibleFiles,
  useReviewStore,
} from './store/reviewStore.js';

export const App: React.FC = () => {
  const { t } = useTranslation();
  const { prefs, setTheme, setGuideReadingMode, updateDiff, updateList, setPanelWidth } =
    useReviewPreferences();

  const store = useReviewStore(
    useShallow((state) => ({
      commitPreview: state.commitPreview,
      commitListOpen: state.commitListOpen,
      commitWipActive: state.commitWipActive,
      commitHistory: state.commitHistory,
      commitListError: state.commitListError,
      commitListLoading: state.commitListLoading,
      enterCommits: state.enterCommits,
      exitCommits: state.exitCommits,
      jumpFromCommit: state.jumpFromCommit,
      selectCommitFile: state.selectCommitFile,
      updateCommitPreview: state.updateCommitPreview,
      refreshCurrent: state.refreshCurrent,
      loadCommitFileDiff: state.loadCommitFileDiff,
      loadCommitFileContent: state.loadCommitFileContent,
      loadCommitBothSides: state.loadCommitBothSides,
      activeChapterId: state.activeChapterId,
      activeFileId: state.activeFileId,
      changeScope: state.changeScope,
      clickGuideChapter: state.clickGuideChapter,
      closeFocusedTab: state.closeFocusedTab,
      collapsedCards: state.collapsedCards,
      createGlobalComment: state.createGlobalComment,
      createLineComment: state.createLineComment,
      deleteComment: state.deleteComment,
      deliverPendingComments: state.deliverPendingComments,
      diffErrors: state.diffErrors,
      editComment: state.editComment,
      error: state.error,
      expandedTreeChapters: state.expandedTreeChapters,
      fileContentCache: state.fileContentCache,
      flashLineTarget: state.flashLineTarget,
      focusedFileId: state.focusedFileId,
      focusedViewModes: state.focusedViewModes,
      jumpState: state.jumpState,
      jumpToComment: state.jumpToComment,
      loadBothSides: state.loadBothSides,
      loadFileContentSide: state.loadFileContentSide,
      loadLazyDiff: state.loadLazyDiff,
      loadReview: state.loadReview,
      loading: state.loading,
      onlyUnviewed: state.onlyUnviewed,
      openFileTabs: state.openFileTabs,
      openFocusedTab: state.openFocusedTab,
      quickOpenOpen: state.quickOpenOpen,
      review: state.review,
      rightDrawerOpen: state.rightDrawerOpen,
      rightDrawerTab: state.rightDrawerTab,
      scope: state.scope,
      selectChapter: state.selectChapter,
      selectFileInGuide: state.selectFileInGuide,
      selectFocusedTab: state.selectFocusedTab,
      selectStreamMode: state.selectStreamMode,
      selectWorkspace: state.selectWorkspace,
      setActiveFileId: state.setActiveFileId,
      setFocusedViewMode: state.setFocusedViewMode,
      setQuickOpenOpen: state.setQuickOpenOpen,
      setRightDrawerOpen: state.setRightDrawerOpen,
      setRightDrawerTab: state.setRightDrawerTab,
      sidebarOpen: state.sidebarOpen,
      streamMode: state.streamMode,
      toast: state.toast,
      toggleCollapseAll: state.toggleCollapseAll,
      toggleCollapseCard: state.toggleCollapseCard,
      toggleGuideChapterTree: state.toggleGuideChapterTree,
      toggleOnlyUnviewed: state.toggleOnlyUnviewed,
      toggleRightDrawer: state.toggleRightDrawer,
      toggleSidebar: state.toggleSidebar,
      toggleViewed: state.toggleViewed,
      triggerFileComment: state.triggerFileComment,
      workspaces: state.workspaces,
      wsPath: state.wsPath,
    })),
  );
  const preview = store.commitPreview;
  const readOnly = preview !== null;
  const canvasContainerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    void useReviewStore.getState().loadWorkspaces();
  }, []);

  useEffect(() => {
    if (store.wsPath) {
      void useReviewStore.getState().loadReview(store.wsPath, store.scope);
    }
  }, [store.wsPath, store.scope]);

  const needsCommitList =
    store.commitListOpen &&
    !store.commitHistory &&
    !store.commitListLoading &&
    !store.commitListError &&
    store.review !== null &&
    store.review.workspaceRoot === store.wsPath;
  useEffect(() => {
    if (needsCommitList) void useReviewStore.getState().enterCommits();
  }, [needsCommitList]);

  const effectiveWs = selectEffectiveWs(store);
  const mutationsDisabled = selectMutationsDisabled(store);

  const allFiles = useMemo(() => selectAllFiles(store.review), [store.review]);
  const fileById = useMemo(() => selectFileById(allFiles), [allFiles]);
  const navigableGuideChapterIds = useMemo(
    () => selectNavigableGuideChapterIds(store.review, fileById),
    [store.review, fileById],
  );

  const activeChapterIndex = useMemo(() => {
    if (navigableGuideChapterIds.length === 0 || !store.activeChapterId) return 0;
    const idx = navigableGuideChapterIds.indexOf(store.activeChapterId);
    return idx >= 0 ? idx : 0;
  }, [navigableGuideChapterIds, store.activeChapterId]);

  const workspaceVisibleFiles = useMemo(
    () =>
      selectOrderedVisibleFiles({
        review: store.review,
        streamMode: store.streamMode,
        guideReadingMode: prefs.guideReadingMode,
        navigableGuideChapterIds,
        activeChapterIndex,
        fileById,
        allFiles,
        onlyUnviewed: store.onlyUnviewed,
      }),
    [
      store.review,
      store.streamMode,
      prefs.guideReadingMode,
      navigableGuideChapterIds,
      activeChapterIndex,
      fileById,
      allFiles,
      store.onlyUnviewed,
    ],
  );

  const commitFiles = preview?.detail?.files;
  const noSelection = store.commitListOpen && !store.commitWipActive && !preview;
  const orderedVisibleFiles = preview
    ? (commitFiles ?? [])
    : noSelection
      ? []
      : workspaceVisibleFiles;
  const canvasFileById = useMemo(
    () => (commitFiles ? selectFileById(commitFiles) : fileById),
    [commitFiles, fileById],
  );
  const collapsedCards = preview?.collapsedCards ?? store.collapsedCards;
  const activeFileId = preview ? preview.activeFileId : store.activeFileId;
  const focusedFileId = preview ? preview.focusedFileId : store.focusedFileId;
  const allCollapsed =
    orderedVisibleFiles.length > 0 &&
    orderedVisibleFiles.every(
      (file) =>
        collapsedCards[file.id] ??
        (file.viewedStatus === 'viewed' || file.category === 'generated'),
    );

  const previewRepos = useMemo<RepoDiffSummary[]>(() => {
    if (!commitFiles?.length) return [];
    const file = commitFiles[0];
    return [
      {
        id: file.repoId,
        displayName: file.repoName,
        checkoutPath: '',
        relativePath: '',
        currentBranch: '',
        baseRef: null,
        mergeBase: null,
        committedCount: 0,
        uncommittedCount: 0,
        totalChangedFiles: commitFiles.length,
        additions: 0,
        deletions: 0,
        files: commitFiles,
      },
    ];
  }, [commitFiles]);

  const previewHeader = preview && (
    <div className="commit-preview-header" data-testid="commit-preview">
      <div className="commit-preview-title">
        <strong>{preview.commit.subject || t('commits.untitled')}</strong>
        <span>{preview.commit.repoId}</span>
        <code title={preview.commit.sha}>{preview.commit.sha.slice(0, 7)}</code>
      </div>
      {preview.detail?.body && <div className="commit-preview-body">{preview.detail.body}</div>}
      <div className="commit-preview-readonly">
        <span>{t('commits.readOnly')}</span>
        <button
          type="button"
          className="commit-preview-link"
          disabled={!preview.detail && !preview.error}
          onClick={() => void store.jumpFromCommit()}
        >
          {t('commits.writeComment')}
        </button>
      </div>
    </div>
  );

  const openCanvasFile = (fileId: string) => {
    if (preview) store.selectCommitFile(fileId, true);
    else store.openFocusedTab(fileId, prefs.list.autoMarkViewed);
  };

  const showBranch = () => {
    store.exitCommits();
    store.changeScope('branch');
    store.selectStreamMode('all', false);
  };

  const toggleCanvasCollapse = (fileId: string) => {
    if (!preview) {
      store.toggleCollapseCard(fileId);
      return;
    }
    store.updateCommitPreview((state) => {
      const file = canvasFileById.get(fileId);
      const collapsed = !(state.collapsedCards[fileId] ?? file?.category === 'generated');
      return {
        collapsedCards: { ...state.collapsedCards, [fileId]: collapsed },
        collapseUndoStack: collapsed
          ? [...state.collapseUndoStack.filter((id) => id !== fileId), fileId]
          : state.collapseUndoStack,
      };
    });
  };

  const lifecycle = useCommentLifecycle(mutationsDisabled ? null : store.review, store.scope);
  const unsentComments = useMemo(() => getUnsentComments(lifecycle.active), [lifecycle.active]);

  const copyTextToClipboard = useCallback(
    async (text: string) => {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        useReviewStore.getState().showToast(t('app.copiedToClipboard'));
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        useReviewStore.getState().showToast(t('app.copiedToClipboard'));
      }
    },
    [t],
  );

  const [codeSearchOpen, setCodeSearchOpen] = useState(false);
  const [searchFocus, setSearchFocus] = useState(0);
  const [findFocus, setFindFocus] = useState(0);

  const openSearch = useCallback((focused: boolean) => {
    if (focused) {
      const state = useReviewStore.getState();
      const currentPreview = state.commitPreview;
      if (currentPreview && !currentPreview.focusedFileId) {
        if (!currentPreview.activeFileId) return;
        state.selectCommitFile(currentPreview.activeFileId, true);
      }
      setFindFocus((previous) => previous + 1);
    } else {
      useReviewStore.getState().setSidebarOpen(true);
      setCodeSearchOpen(true);
      setSearchFocus((previous) => previous + 1);
    }
  }, []);
  const setFindTarget = useCallback((target: FlashLineTarget | null) => {
    const state = useReviewStore.getState();
    if (state.commitPreview) {
      state.updateCommitPreview(() => ({ findTarget: target }));
      return;
    }
    useReviewStore.setState((state) =>
      target || state.flashLineTarget?.search?.source === 'file'
        ? { flashLineTarget: target }
        : state,
    );
  }, []);
  const closeFind = useCallback(() => {
    setFindFocus(0);
    setFindTarget(null);
  }, [setFindTarget]);
  useEffect(() => {
    if (!focusedFileId) closeFind();
  }, [focusedFileId, closeFind]);
  const searchTabs = <SearchPanelTabs active={codeSearchOpen} onChange={setCodeSearchOpen} />;

  useKeyboardShortcuts({
    orderedVisibleFiles,
    fileById: canvasFileById,
    unsentComments,
    onToggleCollapse: toggleCanvasCollapse,
    autoMarkViewed: prefs.list.autoMarkViewed,
    canvasContainerRef,
    onCopyText: (text) => void copyTextToClipboard(text),
    onOpenSearch: openSearch,
    onCloseFind: closeFind,
  });

  const autoMarkViewedFile = useCallback(
    (file: DiffFileSummary) => {
      void useReviewStore.getState().autoMarkViewedFile(file, prefs.list.autoMarkViewed);
    },
    [prefs.list.autoMarkViewed],
  );

  const poolOptions = useMemo(
    () => ({
      workerFactory: createDiffWorker,
      poolSize: Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)),
    }),
    [],
  );

  const highlighterOptions = useMemo(
    () => ({
      theme: { dark: 'dark-plus', light: 'light-plus' } as const,
      lineDiffType: prefs.diff.lineDiffType,
      langs: ['typescript', 'tsx', 'javascript', 'jsx', 'json', 'css', 'markdown', 'yaml', 'bash'],
    }),
    [prefs.diff.lineDiffType],
  );

  const sidebarResizeHandle = (
    <PanelResizeHandle panel="sidebarWidth" width={prefs.sidebarWidth} onResize={setPanelWidth} />
  );

  const content = (
    <WorkerPoolContextProvider poolOptions={poolOptions} highlighterOptions={highlighterOptions}>
      <div className="vs-app" data-vs-theme={prefs.theme}>
        <TopBar
          workspaces={store.workspaces}
          currentWsPath={effectiveWs}
          topology={store.review?.workspace}
          loading={store.loading || store.commitListLoading}
          sidebarOpen={store.sidebarOpen}
          rightDrawerOpen={store.rightDrawerOpen}
          onlyUnviewed={!readOnly && store.onlyUnviewed}
          readOnly={readOnly}
          allCollapsed={allCollapsed}
          totalComments={lifecycle.active.length}
          unsentCount={unsentComments.length}
          orcaAvailable={store.review?.orcaAvailable ?? false}
          theme={prefs.theme}
          diffOptions={prefs.diff}
          streamMode={readOnly ? 'all' : store.streamMode}
          focusedFileId={focusedFileId}
          openFileTabs={preview ? (focusedFileId ? [focusedFileId] : []) : store.openFileTabs}
          guideSectionCount={store.review?.guide ? store.review.guide.sections.length : null}
          guideIsStale={store.review?.guide?.isStale}
          fileById={canvasFileById}
          onSelectStreamMode={(mode) => {
            if (preview && mode === 'all') {
              store.updateCommitPreview(() => ({ focusedFileId: null }));
              return;
            }
            if (mode === 'guide') store.exitCommits();
            store.selectStreamMode(mode, !readOnly && prefs.list.autoMarkViewed);
          }}
          onSelectFocusedTab={(id) => {
            if (!preview) store.selectFocusedTab(id, prefs.list.autoMarkViewed);
          }}
          onCloseFocusedTab={(id) => {
            if (preview) store.selectCommitFile(id);
            else store.closeFocusedTab(id, prefs.list.autoMarkViewed);
          }}
          onToggleSidebar={store.toggleSidebar}
          onToggleOnlyUnviewed={store.toggleOnlyUnviewed}
          onToggleRightDrawer={store.toggleRightDrawer}
          onOpenCodeSearch={() => openSearch(false)}
          onOpenQuickOpen={() => store.setQuickOpenOpen(true)}
          onSelectWorkspace={store.selectWorkspace}
          onToggleCollapseAll={() => {
            if (preview)
              store.updateCommitPreview(() => ({
                collapsedCards: Object.fromEntries(
                  orderedVisibleFiles.map((file) => [file.id, !allCollapsed]),
                ),
              }));
            else store.toggleCollapseAll(allCollapsed);
          }}
          onRefresh={() => void store.refreshCurrent()}
          onSetTheme={setTheme}
          onUpdateDiffOptions={updateDiff}
        />

        {store.error ? (
          <div className="vs-workbench sidebar-collapsed">
            <div className="vs-editor">
              <div className="empty-state">
                <h3 className="error-title">{t('app.cannotLoadWorkspace')}</h3>
                <p className="mono-error">{store.error}</p>
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={() => store.wsPath && void store.loadReview(store.wsPath, store.scope)}
                >
                  {t('app.retry')}
                </button>
              </div>
            </div>
          </div>
        ) : !store.review ? (
          <div className="vs-workbench sidebar-collapsed">
            <div className="vs-editor">
              <div className="empty-state">
                <h3>
                  {store.loading ? t('app.analyzingWorkspace') : t('app.selectWorkspacePrompt')}
                </h3>
                <p>{t('app.selectWorkspaceHint')}</p>
              </div>
            </div>
          </div>
        ) : (
          <div className={`vs-workbench ${store.sidebarOpen ? '' : 'sidebar-collapsed'}`}>
            {store.sidebarOpen &&
              (codeSearchOpen ? (
                <WorkspaceSearch
                  resizeHandle={sidebarResizeHandle}
                  tabs={searchTabs}
                  ws={effectiveWs}
                  scope={store.scope}
                  snapshotDigest={mutationsDisabled ? undefined : store.review.searchSnapshotDigest}
                  files={store.review.summary.totalFiles}
                  focusNonce={searchFocus}
                  onSelect={(...args) => {
                    store.exitCommits();
                    closeFind();
                    return revealSearchMatch(...args, prefs.list.autoMarkViewed);
                  }}
                />
              ) : (
                <Sidebar
                  resizeHandle={sidebarResizeHandle}
                  panelTabs={searchTabs}
                  topology={store.review.workspace}
                  repos={store.review.repos}
                  comments={lifecycle.active}
                  commitsOpen={store.commitListOpen}
                  onEnterCommits={() => {
                    if (!store.commitListOpen) void store.enterCommits();
                  }}
                  streamMode={store.streamMode}
                  guide={store.review.guide}
                  guideReadingMode={prefs.guideReadingMode}
                  activeChapterId={store.activeChapterId ?? navigableGuideChapterIds[0] ?? null}
                  orcaAvailable={store.review.orcaAvailable}
                  activeFileId={store.activeFileId}
                  onlyUnviewed={store.onlyUnviewed}
                  mutationsDisabled={mutationsDisabled}
                  listOptions={prefs.list}
                  expandedTreeChapters={store.expandedTreeChapters}
                  onChangeScope={showBranch}
                  onToggleOnlyUnviewed={store.toggleOnlyUnviewed}
                  onUpdateListOptions={updateList}
                  onSelectFile={(id) => store.openFocusedTab(id, prefs.list.autoMarkViewed)}
                  onSelectFileInGuide={(id, chapterId) =>
                    store.selectFileInGuide(id, chapterId, prefs.list.autoMarkViewed)
                  }
                  onClickGuideChapter={(id) =>
                    store.clickGuideChapter(id, prefs.guideReadingMode, prefs.list.autoMarkViewed)
                  }
                  onToggleGuideChapterTree={store.toggleGuideChapterTree}
                  onSwitchToAllChanges={() =>
                    store.selectStreamMode('all', prefs.list.autoMarkViewed)
                  }
                  onToggleViewed={(f) => void store.toggleViewed(f)}
                />
              ))}

            <DiffCanvas
              workspaceRoot={effectiveWs}
              scope={store.review.scope}
              topology={store.review.workspace}
              repos={readOnly ? previewRepos : noSelection ? [] : store.review.repos}
              readOnly={readOnly}
              previewId={preview?.id}
              previewHeader={previewHeader}
              emptyPreviewText={
                preview
                  ? (preview.error ??
                    (preview.detail ? t('commits.noFiles') : t('commits.loading')))
                  : noSelection
                    ? t(
                        store.commitListLoading
                          ? 'commits.loading'
                          : store.commitListError
                            ? 'commits.listError'
                            : 'commits.empty',
                      )
                    : undefined
              }
              contentErrors={preview?.contentErrors}
              onShowCommits={(repoId) => {
                setCodeSearchOpen(false);
                useReviewStore.getState().setSidebarOpen(true);
                void store.enterCommits(repoId);
              }}
              comments={readOnly ? [] : lifecycle.active}
              guide={readOnly ? null : store.review.guide}
              guideReadingMode={prefs.guideReadingMode}
              activeChapterId={store.activeChapterId ?? navigableGuideChapterIds[0] ?? null}
              orcaAvailable={store.review.orcaAvailable}
              cliBin={store.review.cliBin}
              scanErrors={store.review.scanErrors}
              streamMode={readOnly ? 'all' : store.streamMode}
              focusedFileId={focusedFileId}
              activeFileId={activeFileId}
              onlyUnviewed={!readOnly && store.onlyUnviewed}
              mutationsDisabled={mutationsDisabled}
              theme={prefs.theme}
              diffOptions={prefs.diff}
              autoMarkViewed={!readOnly && prefs.list.autoMarkViewed}
              collapsedCards={collapsedCards}
              focusedViewModes={preview?.focusedViewModes ?? store.focusedViewModes}
              reviewVersion={preview ? String(preview.requestSeq) : store.review.generatedAt}
              fileContentCache={preview?.fileContentCache ?? store.fileContentCache}
              diffErrors={preview?.diffErrors ?? store.diffErrors}
              jumpNonce={(preview?.jumpState ?? store.jumpState).nonce}
              jumpTarget={(preview?.jumpState ?? store.jumpState).target}
              flashLineTarget={preview ? preview.findTarget : store.flashLineTarget}
              findFocus={findFocus}
              onFindTarget={setFindTarget}
              onCloseFind={closeFind}
              previewPinnedExpanded={preview?.pinnedExpanded}
              onPinPreviewExpanded={(id) =>
                store.updateCommitPreview((state) => ({
                  pinnedExpanded: { ...state.pinnedExpanded, [id]: true },
                }))
              }
              canvasContainerRef={canvasContainerRef}
              onChangeGuideReadingMode={setGuideReadingMode}
              onSelectChapter={(id) =>
                store.selectChapter(id, prefs.guideReadingMode, prefs.list.autoMarkViewed)
              }
              onToggleCollapse={toggleCanvasCollapse}
              onOpenFocusedTab={openCanvasFile}
              onChangeFocusedViewMode={(id, mode) => {
                if (preview)
                  store.updateCommitPreview((state) => ({
                    focusedViewModes: { ...state.focusedViewModes, [id]: mode },
                  }));
                else store.setFocusedViewMode(id, mode);
              }}
              onToggleViewed={(f) => void store.toggleViewed(f)}
              onAutoMarkViewedFile={autoMarkViewedFile}
              onTriggerFileComment={store.triggerFileComment}
              onLoadLazyDiff={preview ? store.loadCommitFileDiff : store.loadLazyDiff}
              onLoadFileContentSide={
                preview ? store.loadCommitFileContent : store.loadFileContentSide
              }
              onLoadBothSides={preview ? store.loadCommitBothSides : store.loadBothSides}
              onCreateComment={store.createLineComment}
              onEditComment={store.editComment}
              onDeleteComment={store.deleteComment}
              onCopyText={(txt) => void copyTextToClipboard(txt)}
              onRefresh={() => void store.refreshCurrent()}
              onActiveFileVisible={(id) => {
                if (preview) {
                  if (id !== preview.activeFileId)
                    store.updateCommitPreview(() => ({ activeFileId: id }));
                } else if (id !== store.activeFileId) store.setActiveFileId(id);
              }}
            />

            <RightDrawer
              resizeHandle={
                <PanelResizeHandle
                  panel="drawerWidth"
                  width={prefs.drawerWidth}
                  onResize={setPanelWidth}
                />
              }
              open={store.rightDrawerOpen}
              activeTab={store.rightDrawerTab}
              wsPath={effectiveWs}
              scope={store.review.scope}
              topology={store.review.workspace}
              guide={store.review.guide}
              orcaAvailable={store.review.orcaAvailable}
              cliBin={store.review.cliBin}
              comments={lifecycle.scoped}
              onChangeTab={store.setRightDrawerTab}
              onClose={() => store.setRightDrawerOpen(false)}
              onJumpToComment={(comment) =>
                store.jumpToComment(
                  comment,
                  prefs.list.autoMarkViewed,
                  lifecycle.byId.get(comment.id)?.anchorStale,
                )
              }
              onCreateGlobalComment={store.createGlobalComment}
              onEditComment={store.editComment}
              onDeleteComment={store.deleteComment}
              onCopyFormatted={(txt) => void copyTextToClipboard(txt)}
              onDeliver={store.deliverPendingComments}
            />
          </div>
        )}

        <StatusBar
          topology={store.review?.workspace}
          summary={store.review?.summary}
          streamMode={store.streamMode}
          guide={store.review?.guide ?? null}
          guideReadingMode={prefs.guideReadingMode}
          activeChapterIndex={activeChapterIndex}
          totalChapters={navigableGuideChapterIds.length}
          diffStyle={prefs.diff.diffStyle}
          onToggleDiffStyle={() =>
            updateDiff({
              diffStyle: prefs.diff.diffStyle === 'split' ? 'unified' : 'split',
            })
          }
          onToggleGuideReadingMode={() =>
            setGuideReadingMode(prefs.guideReadingMode === 'chapter' ? 'stream' : 'chapter')
          }
        />

        {store.review && (
          <QuickOpenModal
            open={store.quickOpenOpen}
            files={readOnly || noSelection ? orderedVisibleFiles : allFiles}
            isMultiRepo={store.review.workspace.mode === 'multi-repo'}
            onClose={() => store.setQuickOpenOpen(false)}
            onSelectFile={openCanvasFile}
          />
        )}

        {store.toast && (
          <div className={`vs-toast show ${store.toast.isError ? 'error' : ''}`}>
            {store.toast.text}
          </div>
        )}
      </div>
    </WorkerPoolContextProvider>
  );

  return (
    <CommentLifecycleContext.Provider value={lifecycle.byId}>
      {content}
    </CommentLifecycleContext.Provider>
  );
};
