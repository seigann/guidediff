import { WorkerPoolContextProvider } from '@pierre/diffs/react';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { getUnsentComments } from '../shared/commentFormat.js';
import type { DiffFileSummary } from '../shared/types.js';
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
  const canvasContainerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    void useReviewStore.getState().loadWorkspaces();
  }, []);

  useEffect(() => {
    if (store.wsPath) {
      void useReviewStore.getState().loadReview(store.wsPath, store.scope);
    }
  }, [store.wsPath, store.scope]);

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

  const orderedVisibleFiles = useMemo(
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

  const allCollapsed = useMemo(() => {
    if (orderedVisibleFiles.length === 0) return false;
    return orderedVisibleFiles.every((f) => {
      const defaultCol = f.viewedStatus === 'viewed' || f.category === 'generated';
      return store.collapsedCards[f.id] ?? defaultCol;
    });
  }, [orderedVisibleFiles, store.collapsedCards]);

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
    if (focused) setFindFocus((previous) => previous + 1);
    else {
      useReviewStore.getState().setSidebarOpen(true);
      setCodeSearchOpen(true);
      setSearchFocus((previous) => previous + 1);
    }
  }, []);
  const setFindTarget = useCallback((target: FlashLineTarget | null) => {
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
    if (!store.focusedFileId) closeFind();
  }, [store.focusedFileId, closeFind]);
  const searchTabs = <SearchPanelTabs active={codeSearchOpen} onChange={setCodeSearchOpen} />;

  useKeyboardShortcuts({
    orderedVisibleFiles,
    fileById,
    unsentComments,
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
          loading={store.loading}
          sidebarOpen={store.sidebarOpen}
          rightDrawerOpen={store.rightDrawerOpen}
          onlyUnviewed={store.onlyUnviewed}
          allCollapsed={allCollapsed}
          totalComments={lifecycle.active.length}
          unsentCount={unsentComments.length}
          orcaAvailable={store.review?.orcaAvailable ?? false}
          theme={prefs.theme}
          diffOptions={prefs.diff}
          streamMode={store.streamMode}
          focusedFileId={store.focusedFileId}
          openFileTabs={store.openFileTabs}
          guideSectionCount={store.review?.guide ? store.review.guide.sections.length : null}
          guideIsStale={store.review?.guide?.isStale}
          fileById={fileById}
          onSelectStreamMode={(m) => store.selectStreamMode(m, prefs.list.autoMarkViewed)}
          onSelectFocusedTab={(id) => store.selectFocusedTab(id, prefs.list.autoMarkViewed)}
          onCloseFocusedTab={(id) => store.closeFocusedTab(id, prefs.list.autoMarkViewed)}
          onToggleSidebar={store.toggleSidebar}
          onToggleOnlyUnviewed={store.toggleOnlyUnviewed}
          onToggleRightDrawer={store.toggleRightDrawer}
          onOpenCodeSearch={() => openSearch(false)}
          onOpenQuickOpen={() => store.setQuickOpenOpen(true)}
          onSelectWorkspace={store.selectWorkspace}
          onToggleCollapseAll={() => store.toggleCollapseAll(allCollapsed)}
          onRefresh={() => store.wsPath && void store.loadReview(store.wsPath, store.scope)}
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
                  scope={store.scope}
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
                  onChangeScope={store.changeScope}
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
              repos={store.review.repos}
              comments={lifecycle.active}
              guide={store.review.guide}
              guideReadingMode={prefs.guideReadingMode}
              activeChapterId={store.activeChapterId ?? navigableGuideChapterIds[0] ?? null}
              orcaAvailable={store.review.orcaAvailable}
              cliBin={store.review.cliBin}
              scanErrors={store.review.scanErrors}
              streamMode={store.streamMode}
              focusedFileId={store.focusedFileId}
              activeFileId={store.activeFileId}
              onlyUnviewed={store.onlyUnviewed}
              mutationsDisabled={mutationsDisabled}
              theme={prefs.theme}
              diffOptions={prefs.diff}
              autoMarkViewed={prefs.list.autoMarkViewed}
              collapsedCards={store.collapsedCards}
              focusedViewModes={store.focusedViewModes}
              reviewVersion={store.review.generatedAt}
              fileContentCache={store.fileContentCache}
              diffErrors={store.diffErrors}
              jumpNonce={store.jumpState.nonce}
              jumpTarget={store.jumpState.target}
              flashLineTarget={store.flashLineTarget}
              findFocus={findFocus}
              onFindTarget={setFindTarget}
              onCloseFind={closeFind}
              canvasContainerRef={canvasContainerRef}
              onChangeGuideReadingMode={setGuideReadingMode}
              onSelectChapter={(id) =>
                store.selectChapter(id, prefs.guideReadingMode, prefs.list.autoMarkViewed)
              }
              onToggleCollapse={store.toggleCollapseCard}
              onOpenFocusedTab={(id) => store.openFocusedTab(id, prefs.list.autoMarkViewed)}
              onChangeFocusedViewMode={store.setFocusedViewMode}
              onToggleViewed={(f) => void store.toggleViewed(f)}
              onAutoMarkViewedFile={autoMarkViewedFile}
              onTriggerFileComment={store.triggerFileComment}
              onLoadLazyDiff={store.loadLazyDiff}
              onLoadFileContentSide={store.loadFileContentSide}
              onLoadBothSides={store.loadBothSides}
              onCreateComment={store.createLineComment}
              onEditComment={store.editComment}
              onDeleteComment={store.deleteComment}
              onCopyText={(txt) => void copyTextToClipboard(txt)}
              onRefresh={() => store.wsPath && void store.loadReview(store.wsPath, store.scope)}
              onActiveFileVisible={store.setActiveFileId}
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
            files={allFiles}
            isMultiRepo={store.review.workspace.mode === 'multi-repo'}
            onClose={() => store.setQuickOpenOpen(false)}
            onSelectFile={(id) => store.openFocusedTab(id, prefs.list.autoMarkViewed)}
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
