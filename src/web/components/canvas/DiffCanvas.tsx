import { AlertTriangle, BookOpen, ChevronDown, ChevronRight, GitBranch } from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  CommentSide,
  DiffFileSummary,
  DiffScope,
  FocusedFileViewMode,
  GuideFileDrift,
  ReconciledReviewGuide,
  RepoDiffSummary,
  ReviewComment,
  StreamMode,
  ThemeMode,
  WorkspaceTopology,
} from '../../../shared/types.js';
import { cleanChapterTitle } from '../../commentTags.js';
import type { DiffDisplayOptions, GuideReadingMode } from '../../preferences.js';
import { diffDraftKey } from '../../store/diffDraftStore.js';
import type { FileContentPair } from '../../store/reviewStore.js';
import { DiffMinimap } from '../DiffMinimap.js';
import type { FlashLineTarget } from '../diff/types.js';
import { FileHeaderBar } from '../FileHeaderBar.js';
import { GuideRequestPanel } from '../GuideRequestPanel.js';
import { FileFindBar } from '../search/FileFindBar.js';
import { type ChapterDisplayEntry, ChapterSection } from './ChapterSection.js';
import { FileDiffBody, FileDiffCard } from './FileDiffCard.js';
import { GuideOverviewBanner } from './GuideOverviewBanner.js';
import { useCardWindow } from './useCardWindow.js';

interface DiffCanvasProps {
  workspaceRoot: string;
  readOnly?: boolean;
  previewId?: string;
  previewHeader?: React.ReactNode;
  emptyPreviewText?: string;
  contentErrors?: Record<string, string>;
  previewPinnedExpanded?: Record<string, boolean>;
  onPinPreviewExpanded?: (id: string) => void;
  onShowCommits?: (repoId: string) => void;
  scope: DiffScope;
  topology: WorkspaceTopology;
  repos: RepoDiffSummary[];
  comments: ReviewComment[];
  guide: ReconciledReviewGuide | null;
  guideReadingMode: GuideReadingMode;
  activeChapterId: string | null;
  orcaAvailable?: boolean;
  cliBin?: string;
  scanErrors?: string[];
  streamMode: StreamMode;
  focusedFileId: string | null;
  activeFileId: string | null;
  onlyUnviewed: boolean;
  mutationsDisabled?: boolean;
  theme: ThemeMode;
  diffOptions: DiffDisplayOptions;
  autoMarkViewed: boolean;
  collapsedCards: Record<string, boolean>;
  focusedViewModes: Record<string, FocusedFileViewMode>;
  reviewVersion: string;
  fileContentCache: Record<string, FileContentPair>;
  diffErrors: Record<string, string>;
  jumpNonce: number;
  jumpTarget: { kind: 'file' | 'chapter'; id: string } | null;
  flashLineTarget: FlashLineTarget | null;
  findFocus: number;
  onFindTarget: (target: FlashLineTarget | null) => void;
  onCloseFind: () => void;
  canvasContainerRef?: React.RefObject<HTMLElement | null>;
  onChangeGuideReadingMode: (mode: GuideReadingMode) => void;
  onSelectChapter: (chapterId: string) => void;
  onToggleCollapse: (fileId: string) => void;
  onOpenFocusedTab: (fileId: string) => void;
  onChangeFocusedViewMode: (fileId: string, mode: FocusedFileViewMode) => void;
  onToggleViewed: (file: DiffFileSummary) => void;
  onAutoMarkViewedFile: (file: DiffFileSummary) => void;
  onTriggerFileComment: (fileId: string) => void;
  onLoadLazyDiff: (file: DiffFileSummary, signal?: AbortSignal) => Promise<void>;
  onLoadFileContentSide: (file: DiffFileSummary, side: CommentSide) => Promise<string | null>;
  onLoadBothSides: (
    file: DiffFileSummary,
  ) => Promise<{ oldText: string | null; newText: string | null }>;
  onCreateComment: (
    file: DiffFileSummary,
    params: {
      side: CommentSide;
      startLine: number;
      endLine: number;
      codeSnippet: string;
      body: string;
    },
  ) => Promise<void>;
  onEditComment: (commentId: string, body: string) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
  onCopyText: (text: string) => void;
  onRefresh: () => void;
  onActiveFileVisible?: (fileId: string) => void;
}

export const DiffCanvas: React.FC<DiffCanvasProps> = ({
  workspaceRoot,
  readOnly,
  previewId,
  previewHeader,
  emptyPreviewText,
  contentErrors,
  previewPinnedExpanded,
  onPinPreviewExpanded,
  onShowCommits,
  scope,
  topology,
  repos,
  comments,
  guide,
  guideReadingMode,
  activeChapterId,
  orcaAvailable = true,
  cliBin,
  scanErrors,
  streamMode,
  focusedFileId,
  activeFileId,
  onlyUnviewed,
  mutationsDisabled = false,
  theme,
  diffOptions,
  autoMarkViewed,
  collapsedCards,
  focusedViewModes,
  reviewVersion,
  fileContentCache,
  diffErrors,
  jumpNonce,
  jumpTarget,
  flashLineTarget,
  findFocus,
  onFindTarget,
  onCloseFind,
  canvasContainerRef,
  onChangeGuideReadingMode,
  onSelectChapter,
  onToggleCollapse,
  onOpenFocusedTab,
  onChangeFocusedViewMode,
  onToggleViewed,
  onAutoMarkViewedFile,
  onTriggerFileComment,
  onLoadLazyDiff,
  onLoadFileContentSide,
  onLoadBothSides,
  onCreateComment,
  onEditComment,
  onDeleteComment,
  onCopyText,
  onRefresh,
  onActiveFileVisible,
}) => {
  const { t } = useTranslation();
  const [loadingSideKey, setLoadingSideKey] = useState<string | null>(null);
  const [collapsedRepos, setCollapsedRepos] = useState<Record<string, boolean>>({});
  const [stalePanelOpen, setStalePanelOpen] = useState(false);
  const [scrollMetrics, setScrollMetrics] = useState({ frac: 0, viewportFrac: 0.25 });

  const streamScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const chapterNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const suppressAutoMarkUntilRef = useRef<number>(0);
  const prevStreamKeyRef = useRef<string>('');
  const prevFocusedRef = useRef<string | null>(focusedFileId);

  const streamKey = previewId
    ? `${workspaceRoot}::commit::${previewId}`
    : `${workspaceRoot}::${scope}::${streamMode}::${guideReadingMode}::${activeChapterId ?? ''}`;

  const activeRepos = useMemo(
    () =>
      repos.filter(
        (repo) =>
          repo.totalChangedFiles > 0 ||
          (!readOnly &&
            topology.mode === 'multi-repo' &&
            streamMode === 'all' &&
            repo.committedCount > 0),
      ),
    [repos, readOnly, streamMode, topology.mode],
  );

  const streamReady = activeRepos.length > 0;
  const layoutKey = JSON.stringify([
    streamKey,
    reviewVersion,
    diffOptions.diffStyle,
    diffOptions.overflow,
    diffOptions.tabSize,
    diffOptions.expandUnchanged,
    diffOptions.showLineNumbers,
    diffOptions.diffIndicators,
  ]);
  const cardWindow = useCardWindow(
    streamScrollRef,
    layoutKey,
    streamKey,
    focusedFileId === null && streamReady,
  );
  const sectionNodesRef = cardWindow.nodes;
  const { positionRef, rememberAnchor } = cardWindow;
  const scrollFrame = useRef(0);

  const allFilesById = useMemo(() => {
    const map = new Map<string, DiffFileSummary>();
    for (const r of repos) {
      for (const f of r.files) map.set(f.id, f);
    }
    return map;
  }, [repos]);

  const guideChapters = useMemo<ChapterDisplayEntry[]>(() => {
    if (!guide) return [];
    const list: ChapterDisplayEntry[] = [];

    for (const sec of guide.sections) {
      const liveEntries = sec.files
        .map((gf) => {
          const file = allFilesById.get(gf.id);
          return file ? { file, summary: gf.summary, drift: gf.drift } : null;
        })
        .filter(
          (
            x,
          ): x is {
            file: DiffFileSummary;
            summary: string;
            drift: GuideFileDrift;
          } => x !== null,
        );

      const distinctRepos = Array.from(new Set(liveEntries.map((entry) => entry.file.repoName)));
      const visible = onlyUnviewed
        ? liveEntries.filter((entry) => entry.file.viewedStatus !== 'viewed')
        : liveEntries;

      list.push({
        id: sec.id,
        title: cleanChapterTitle(sec.title),
        scopeHint:
          topology.mode === 'multi-repo' && distinctRepos.length > 0
            ? distinctRepos.join(' + ')
            : undefined,
        overview: sec.overview,
        files: visible,
        totalLive: liveEntries.length,
      });
    }

    const unplacedLive = guide.unplacedFiles
      .map((uf) => {
        const file = allFilesById.get(uf.id);
        return file ? { file, drift: uf.drift } : null;
      })
      .filter((x): x is { file: DiffFileSummary; drift: GuideFileDrift } => x !== null);
    if (unplacedLive.length > 0) {
      const visible = onlyUnviewed
        ? unplacedLive.filter((x) => x.file.viewedStatus !== 'viewed')
        : unplacedLive;
      list.push({
        id: '__unplaced__',
        title: t('diffCanvas.unplacedTitle'),
        scopeHint: t('diffCanvas.unplacedHint'),
        files: visible,
        totalLive: unplacedLive.length,
      });
    }

    const addedLive = guide.addedFiles
      .map((id) => allFilesById.get(id))
      .filter((f): f is DiffFileSummary => f !== undefined)
      .map((file) => ({ file }));
    if (addedLive.length > 0) {
      const visible = onlyUnviewed
        ? addedLive.filter((x) => x.file.viewedStatus !== 'viewed')
        : addedLive;
      list.push({
        id: '__added__',
        title: t('diffCanvas.addedTitle'),
        scopeHint: t('diffCanvas.addedHint'),
        files: visible,
        totalLive: addedLive.length,
      });
    }

    return list;
  }, [guide, allFilesById, onlyUnviewed, topology.mode, t]);

  const resolvedChapterIndex = useMemo(() => {
    if (guideChapters.length === 0) return 0;
    if (!activeChapterId) return 0;
    const idx = guideChapters.findIndex((ch) => ch.id === activeChapterId);
    return idx >= 0 ? idx : 0;
  }, [guideChapters, activeChapterId]);

  const visibleStreamFiles = useMemo(() => {
    if (streamMode === 'guide' && guide) {
      if (guideReadingMode === 'chapter') {
        const active = guideChapters[resolvedChapterIndex];
        return active ? active.files.map((item) => item.file) : [];
      }
      return guideChapters.flatMap((ch) => ch.files.map((item) => item.file));
    }

    const out: DiffFileSummary[] = [];
    for (const r of activeRepos) {
      if (!readOnly && collapsedRepos[r.id]) continue;
      for (const f of r.files) {
        if (onlyUnviewed && f.viewedStatus === 'viewed') continue;
        out.push(f);
      }
    }
    return out;
  }, [
    streamMode,
    guide,
    guideReadingMode,
    guideChapters,
    resolvedChapterIndex,
    activeRepos,
    collapsedRepos,
    onlyUnviewed,
    readOnly,
  ]);

  const commentsByFile = useMemo(() => {
    const map = new Map<string, ReviewComment[]>();
    for (const c of comments) {
      const key = `${c.repoId}:${c.filePath}`;
      const list = map.get(key);
      if (list) list.push(c);
      else map.set(key, [c]);
    }
    return map;
  }, [comments]);

  useEffect(() => {
    setStalePanelOpen(false);
  }, [workspaceRoot, scope, guide?.snapshotDigest, guide?.updatedAt]);

  useEffect(() => {
    if (!streamReady) {
      prevStreamKeyRef.current = '';
      return;
    }
    const wasFocused = prevFocusedRef.current !== null;
    const isNowStream = focusedFileId === null;
    const streamChanged = prevStreamKeyRef.current !== streamKey;

    prevFocusedRef.current = focusedFileId;
    prevStreamKeyRef.current = streamKey;

    if (isNowStream && (wasFocused || streamChanged)) {
      const savedTop = scrollPositionsRef.current.get(streamKey) ?? 0;
      requestAnimationFrame(() => {
        const root = streamScrollRef.current;
        if (root && root.scrollTop !== savedTop) {
          suppressAutoMarkUntilRef.current = Date.now() + 700;
          root.scrollTop = savedTop;
        }
      });
    }
  }, [focusedFileId, streamKey, streamReady]);

  const jumpRepo =
    jumpTarget?.kind === 'file' ? allFilesById.get(jumpTarget.id)?.repoId : undefined;
  const preciseJump =
    jumpTarget?.kind === 'file' &&
    flashLineTarget?.fileId === jumpTarget.id &&
    flashLineTarget.search?.source === 'workspace';
  const jumpRepoClosed = Boolean(jumpRepo && collapsedRepos[jumpRepo]);
  useEffect(() => {
    if (!jumpTarget || jumpNonce === 0 || focusedFileId !== null) return;
    if (jumpRepo && jumpRepoClosed) {
      setCollapsedRepos((previous) => ({ ...previous, [jumpRepo]: false }));
      return;
    }
    suppressAutoMarkUntilRef.current = Date.now() + 900;
    let frame = 0;
    let retry = 0;
    let stable = 0;
    const scroll = streamScrollRef.current;

    const jump = (attempt: number) => {
      if (
        jumpTarget.kind === 'chapter' &&
        streamMode === 'guide' &&
        guideReadingMode === 'chapter'
      ) {
        if (scroll) scroll.scrollTop = 0;
        return;
      }
      const node =
        jumpTarget.kind === 'chapter'
          ? chapterNodesRef.current.get(jumpTarget.id)
          : sectionNodesRef.current.get(jumpTarget.id);
      if (!preciseJump) {
        node?.scrollIntoView({ behavior: readOnly ? 'instant' : 'smooth', block: 'start' });
        return;
      }
      if (!scroll) return;

      // Recheck the destination while neighboring lazy cards resize. The
      // numbered row takes over anchoring once Pierre has painted it.
      const viewport = scroll.getBoundingClientRect();
      const row = node
        ?.querySelector('diffs-container')
        ?.shadowRoot?.querySelector('[data-search-hit]');
      const rect = (row ?? node)?.getBoundingClientRect();
      const visible = Boolean(rect && rect.bottom > viewport.top && rect.top < viewport.bottom);
      if (attempt === 0 || !visible) {
        (row ?? node)?.scrollIntoView({ behavior: 'instant', block: row ? 'center' : 'start' });
        if (node) rememberAnchor(jumpTarget.id, scroll.scrollTop);
      }
      stable = row && visible ? stable + 1 : 0;
      if (stable < 3 && attempt < 25) retry = window.setTimeout(() => jump(attempt + 1), 50);
    };

    const cancel = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(retry);
    };
    if (preciseJump) {
      scroll?.addEventListener('wheel', cancel, { once: true, passive: true });
      scroll?.addEventListener('touchstart', cancel, { once: true, passive: true });
    }
    frame = requestAnimationFrame(() => jump(0));
    return () => {
      cancel();
      scroll?.removeEventListener('wheel', cancel);
      scroll?.removeEventListener('touchstart', cancel);
    };
  }, [
    jumpTarget,
    jumpNonce,
    focusedFileId,
    streamMode,
    guideReadingMode,
    jumpRepo,
    jumpRepoClosed,
    preciseJump,
    readOnly,
    sectionNodesRef,
    rememberAnchor,
  ]);

  const focusedFile = focusedFileId ? (allFilesById.get(focusedFileId) ?? null) : null;
  const focusedMode: FocusedFileViewMode = focusedFile
    ? (focusedViewModes[focusedFile.id] ?? 'diff')
    : 'diff';

  useEffect(() => {
    if (!focusedFile) return;
    if (focusedMode === 'diff') return;

    const side: CommentSide = focusedMode === 'original' ? 'old' : 'new';
    const cached = fileContentCache[focusedFile.id];
    const hasSide = side === 'new' ? cached?.newText !== undefined : cached?.oldText !== undefined;
    if (hasSide) return;

    const key = `${focusedFile.id}:${side}`;
    if (contentErrors?.[key]) return;
    setLoadingSideKey(key);
    void onLoadFileContentSide(focusedFile, side)
      .catch(() => null)
      .finally(() => {
        setLoadingSideKey((cur) => (cur === key ? null : cur));
      });
  }, [focusedFile, focusedMode, fileContentCache, onLoadFileContentSide, contentErrors]);

  const processStreamScroll = useCallback(() => {
    const el = streamScrollRef.current;
    if (!el) return;
    const top = el.scrollTop;
    scrollPositionsRef.current.set(streamKey, top);
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const frac = Math.max(0, Math.min(1, top / maxScroll));
    const viewportFrac = Math.min(1, el.clientHeight / Math.max(1, el.scrollHeight));
    setScrollMetrics((prev) =>
      prev.frac === frac && prev.viewportFrac === viewportFrac ? prev : { frac, viewportFrac },
    );

    let firstVisibleId: string | null = null;
    const allowAutoMark =
      autoMarkViewed && !mutationsDisabled && Date.now() >= suppressAutoMarkUntilRef.current;
    for (const file of visibleStreamFiles) {
      const position = positionRef.current.get(file.id);
      if (!position) continue;
      const bottom = position.top + position.height;
      if (bottom > top && position.top < top + el.clientHeight && firstVisibleId === null) {
        firstVisibleId = file.id;
      }
      if (
        allowAutoMark &&
        bottom < top - 16 &&
        file.viewedStatus !== 'viewed' &&
        file.patchLoaded
      ) {
        onAutoMarkViewedFile(file);
      }
    }
    rememberAnchor(firstVisibleId, top);
    if (firstVisibleId && (!readOnly || Date.now() >= suppressAutoMarkUntilRef.current))
      onActiveFileVisible?.(firstVisibleId);
  }, [
    streamKey,
    visibleStreamFiles,
    autoMarkViewed,
    mutationsDisabled,
    positionRef,
    rememberAnchor,
    onAutoMarkViewedFile,
    onActiveFileVisible,
    readOnly,
  ]);

  const handleStreamScroll = useCallback(() => {
    if (scrollFrame.current) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      processStreamScroll();
    });
  }, [processStreamScroll]);

  useEffect(() => {
    if (focusedFileId === null) handleStreamScroll();
    return () => {
      cancelAnimationFrame(scrollFrame.current);
      scrollFrame.current = 0;
    };
  }, [focusedFileId, handleStreamScroll, cardWindow.layout]);

  const handleRegisterChapterRef = useCallback((chapterId: string, el: HTMLElement | null) => {
    if (el) chapterNodesRef.current.set(chapterId, el);
    else chapterNodesRef.current.delete(chapterId);
  }, []);

  const showMinimap =
    focusedFile === null &&
    streamMode === 'all' &&
    diffOptions.minimap !== 'off' &&
    (diffOptions.minimap === 'always' || visibleStreamFiles.length >= 2);

  const renderStreamFileCard = (
    file: DiffFileSummary,
    guideMeta?: { summary?: string; drift?: GuideFileDrift },
  ) => {
    const isViewed = file.viewedStatus === 'viewed';
    const isCollapsed = collapsedCards[file.id] ?? (isViewed || file.category === 'generated');

    return (
      <FileDiffCard
        key={diffDraftKey(workspaceRoot, scope, file)}
        file={file}
        readOnly={readOnly}
        previewPinned={previewPinnedExpanded?.[file.id]}
        onPinPreviewExpanded={onPinPreviewExpanded}
        theme={theme}
        diffOptions={diffOptions}
        isCollapsed={isCollapsed}
        isActive={activeFileId === file.id}
        mutationsDisabled={mutationsDisabled}
        guideSummary={guideMeta?.summary}
        guideDrift={guideMeta?.drift}
        fileComments={commentsByFile.get(file.id) ?? []}
        draftKey={diffDraftKey(workspaceRoot, scope, file)}
        reviewVersion={reviewVersion}
        nearViewport={cardWindow.near.has(file.id)}
        placeholderHeight={cardWindow.placeholderHeight(file, diffOptions.diffStyle === 'split')}
        flashLineTarget={flashLineTarget}
        cachedContent={fileContentCache[file.id]}
        diffError={diffErrors[file.id]}
        loadingSideKey={loadingSideKey}
        registerRef={cardWindow.register}
        onToggleCollapse={onToggleCollapse}
        onOpenFocusedTab={onOpenFocusedTab}
        onToggleViewed={onToggleViewed}
        onTriggerFileComment={onTriggerFileComment}
        onLoadLazyDiff={onLoadLazyDiff}
        onLoadBothSides={onLoadBothSides}
        onCreateComment={onCreateComment}
        onEditComment={onEditComment}
        onDeleteComment={onDeleteComment}
        onCopyText={onCopyText}
      />
    );
  };

  if (activeRepos.length === 0) {
    return (
      <main
        className={`vs-editor ${readOnly ? 'commit-preview-editor' : ''}`}
        ref={canvasContainerRef as React.RefObject<HTMLElement>}
      >
        {previewHeader}
        <div className="empty-state">
          <h3>{emptyPreviewText ?? t('diffCanvas.noChangesTitle')}</h3>
          {!emptyPreviewText && <p>{t('diffCanvas.noChangesHint')}</p>}
        </div>
      </main>
    );
  }

  if (focusedFile) {
    const fileComments = commentsByFile.get(focusedFile.id) ?? [];
    return (
      <main
        className={`vs-editor vs-editor-focused ${readOnly ? 'commit-preview-editor' : ''}`}
        data-testid="focused-file-pane"
        ref={canvasContainerRef as React.RefObject<HTMLElement>}
      >
        {previewHeader}
        <div className="vs-focused-scroll">
          <FileHeaderBar
            file={focusedFile}
            readOnly={readOnly}
            mode="focused"
            isActive
            focusedViewMode={focusedMode}
            commentCount={fileComments.length}
            onChangeFocusedViewMode={(m) => onChangeFocusedViewMode(focusedFile.id, m)}
            onToggleViewed={() => {
              if (!mutationsDisabled) onToggleViewed(focusedFile);
            }}
            onAddFileComment={() => onTriggerFileComment(focusedFile.id)}
          />
          {findFocus > 0 && (
            <FileFindBar
              key={focusedFile.id}
              rootRef={canvasContainerRef}
              fileId={focusedFile.id}
              view={focusedMode}
              focusNonce={findFocus}
              onTarget={onFindTarget}
              onClose={onCloseFind}
            />
          )}
          <div className="vs-diff-area">
            <FileDiffBody
              file={focusedFile}
              readOnly={readOnly}
              onPinPreviewExpanded={onPinPreviewExpanded}
              contentError={
                contentErrors?.[`${focusedFile.id}:${focusedMode === 'original' ? 'old' : 'new'}`]
              }
              viewMode={focusedMode}
              theme={theme}
              diffOptions={diffOptions}
              fileComments={fileComments}
              key={diffDraftKey(workspaceRoot, scope, focusedFile)}
              draftKey={diffDraftKey(workspaceRoot, scope, focusedFile)}
              reviewVersion={reviewVersion}
              surface="focused"
              flashLineTarget={flashLineTarget}
              cachedContent={fileContentCache[focusedFile.id]}
              diffError={diffErrors[focusedFile.id]}
              loadingSideKey={loadingSideKey}
              onLoadLazyDiff={onLoadLazyDiff}
              onLoadBothSides={onLoadBothSides}
              onCreateComment={onCreateComment}
              onEditComment={onEditComment}
              onDeleteComment={onDeleteComment}
              onCopyText={onCopyText}
            />
          </div>
        </div>
      </main>
    );
  }

  if (streamMode === 'guide') {
    if (!guide) {
      return (
        <main
          className="vs-editor"
          data-testid="guide-pane"
          ref={canvasContainerRef as React.RefObject<HTMLElement>}
        >
          <div className="vs-editor-scroll guide-empty-scroll">
            <div className="guide-empty-card" data-testid="guide-empty-card">
              <div className="guide-empty-card-head">
                <div className="guide-empty-icon">
                  <BookOpen size={20} className="accent-icon" />
                </div>
                <div>
                  <h2>{t('diffCanvas.guideEmptyHeading')}</h2>
                  <p>
                    {orcaAvailable
                      ? t('diffCanvas.guideEmptyDescOrca')
                      : t('diffCanvas.guideEmptyDescAgent')}
                  </p>
                </div>
              </div>

              {scanErrors && scanErrors.length > 0 && (
                <div className="vs-callout warning">
                  <AlertTriangle size={15} className="vs-callout-ico" />
                  <div className="vs-callout-content">
                    <p>
                      <span className="vs-callout-lead">{t('diffCanvas.scanIncompleteLead')}</span>
                      {t('diffCanvas.scanIncompleteBody', {
                        errors: scanErrors.join('; '),
                      })}
                    </p>
                  </div>
                </div>
              )}

              <GuideRequestPanel
                workspaceRoot={workspaceRoot}
                scope={scope}
                ownerSessionId={null}
                orcaAvailable={orcaAvailable}
                cliBin={cliBin}
                variant="empty"
                disabled={mutationsDisabled}
                onCopyText={onCopyText}
                onRefresh={onRefresh}
              />
            </div>
          </div>
        </main>
      );
    }

    const activeChapter = guideChapters[resolvedChapterIndex] ?? null;
    const prevChapter = resolvedChapterIndex > 0 ? guideChapters[resolvedChapterIndex - 1] : null;
    const nextChapter =
      resolvedChapterIndex + 1 < guideChapters.length
        ? guideChapters[resolvedChapterIndex + 1]
        : null;

    return (
      <main
        className="vs-editor"
        data-testid="guide-pane"
        ref={canvasContainerRef as React.RefObject<HTMLElement>}
      >
        <div ref={streamScrollRef} className="vs-editor-scroll" onScroll={handleStreamScroll}>
          <GuideOverviewBanner
            workspaceRoot={workspaceRoot}
            scope={scope}
            guide={guide}
            guideReadingMode={guideReadingMode}
            orcaAvailable={orcaAvailable}
            cliBin={cliBin}
            mutationsDisabled={mutationsDisabled}
            stalePanelOpen={stalePanelOpen}
            onToggleStalePanel={() => setStalePanelOpen((v) => !v)}
            onChangeGuideReadingMode={onChangeGuideReadingMode}
            onCopyText={onCopyText}
            onRefresh={onRefresh}
          />

          {guideReadingMode === 'chapter' && activeChapter ? (
            <>
              <ChapterSection
                chapter={activeChapter}
                registerChapterRef={handleRegisterChapterRef}
                renderFileCard={renderStreamFileCard}
              />
              {guideChapters.length > 1 && (
                <div className="vs-pager" data-testid="guide-chapter-pager">
                  {prevChapter ? (
                    <button
                      type="button"
                      className="vs-pager-btn"
                      onClick={() => onSelectChapter(prevChapter.id)}
                      data-testid="pager-prev-btn"
                    >
                      <span className="vs-pager-meta">{t('diffCanvas.prevChapter')}</span>
                      <span>{prevChapter.title}</span>
                    </button>
                  ) : (
                    <span />
                  )}
                  {nextChapter && (
                    <button
                      type="button"
                      className="vs-pager-btn next"
                      onClick={() => onSelectChapter(nextChapter.id)}
                      data-testid="pager-next-btn"
                    >
                      <span>{nextChapter.title}</span>
                      <span className="vs-pager-meta">{t('diffCanvas.nextChapter')}</span>
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            guideChapters.map((ch) => (
              <ChapterSection
                key={ch.id}
                chapter={ch}
                registerChapterRef={handleRegisterChapterRef}
                renderFileCard={renderStreamFileCard}
              />
            ))
          )}
        </div>
      </main>
    );
  }

  return (
    <main
      className={`vs-editor vs-editor-all ${readOnly ? 'commit-preview-editor' : ''}`}
      data-testid="all-changes-pane"
      ref={canvasContainerRef as React.RefObject<HTMLElement>}
    >
      {previewHeader}
      <div
        ref={streamScrollRef}
        className="vs-editor-scroll vs-all-scroll"
        onScroll={handleStreamScroll}
        onWheel={
          readOnly
            ? () => {
                suppressAutoMarkUntilRef.current = 0;
              }
            : undefined
        }
        onPointerDown={
          readOnly
            ? (event) => {
                const node = (event.target as Element).closest('.vs-file-sec');
                if (!node) return;
                const file = visibleStreamFiles.find(
                  (entry) => sectionNodesRef.current.get(entry.id) === node,
                );
                if (file) onActiveFileVisible?.(file.id);
              }
            : undefined
        }
      >
        {activeRepos.map((repo) => {
          const visibleFiles = onlyUnviewed
            ? repo.files.filter((f) => f.viewedStatus !== 'viewed')
            : repo.files;
          if (
            visibleFiles.length === 0 &&
            (repo.totalChangedFiles > 0 || repo.committedCount === 0)
          )
            return null;
          const repoCollapsed = !readOnly && Boolean(collapsedRepos[repo.id]);

          return (
            <section key={repo.id} className="vs-repo-stream-group">
              {!readOnly && topology.mode === 'multi-repo' && (
                <div className="vs-repo-banner" data-testid={`repo-banner-${repo.id}`}>
                  <button
                    type="button"
                    className="vs-repo-banner-left vs-repo-fold"
                    aria-expanded={!repoCollapsed}
                    onClick={() =>
                      setCollapsedRepos((prev) => ({ ...prev, [repo.id]: !prev[repo.id] }))
                    }
                  >
                    {repoCollapsed ? (
                      <ChevronRight size={13} className="muted-icon" />
                    ) : (
                      <ChevronDown size={13} className="muted-icon" />
                    )}
                    <GitBranch size={13} className="accent-icon" />
                    <span className="vs-repo-banner-name">{repo.displayName}</span>
                    <span className="vs-repo-banner-branch">
                      {repo.currentBranch}
                      {repo.baseRef ? ` ← ${repo.baseRef}` : ''}
                    </span>
                    {repo.mergedIntoBase && (
                      <span className="chip-success">{t('diffCanvas.mergedIntoBase')}</span>
                    )}
                    {repo.uncommittedCount > 0 && (
                      <span className="chip-amber">
                        {t('diffCanvas.uncommittedCount', {
                          count: repo.uncommittedCount,
                        })}
                      </span>
                    )}
                  </button>
                  {repo.committedCount > 0 && (
                    <button
                      type="button"
                      className="chip-subtle vs-repo-commits"
                      onClick={() => onShowCommits?.(repo.id)}
                    >
                      {t('diffCanvas.commitsCount', { count: repo.committedCount })}
                    </button>
                  )}
                  <div className="vs-repo-banner-right">
                    <span>{t('diffCanvas.filesCount', { count: repo.totalChangedFiles })}</span>
                    <span className="vs-add-txt">+{repo.additions}</span>
                    <span className="vs-del-txt">−{repo.deletions}</span>
                  </div>
                </div>
              )}

              {!repoCollapsed && (
                <div className="vs-files-wrap vs-all-files-wrap">
                  {visibleFiles.map((file) => renderStreamFileCard(file))}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {showMinimap && (
        <DiffMinimap
          files={visibleStreamFiles}
          layout={cardWindow.layout}
          activeFileId={activeFileId}
          scrollFraction={scrollMetrics.frac}
          viewportFraction={scrollMetrics.viewportFrac}
          onJumpToFile={(fileId) => {
            suppressAutoMarkUntilRef.current = Date.now() + 900;
            sectionNodesRef.current.get(fileId)?.scrollIntoView({
              behavior: 'smooth',
              block: 'start',
            });
          }}
          onScrub={(fraction) => {
            const el = streamScrollRef.current;
            if (!el) return;
            suppressAutoMarkUntilRef.current = Date.now() + 700;
            const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
            el.scrollTo({ top: fraction * maxScroll, behavior: 'auto' });
          }}
        />
      )}
    </main>
  );
};
