import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  GitBranch,
} from 'lucide-react';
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
} from '../../shared/types.js';
import { cleanChapterTitle } from '../commentTags.js';
import type { DiffDisplayOptions, GuideReadingMode } from '../preferences.js';
import { DiffMinimap } from './DiffMinimap.js';
import { FileHeaderBar } from './FileHeaderBar.js';
import { GuideRequestPanel } from './GuideRequestPanel.js';
import { PierreDiffView, type FlashLineTarget } from './PierreDiffView.js';
import { SafeGuideProse, renderInlineProse } from './SafeGuideProse.js';

interface DiffCanvasProps {
  workspaceRoot: string;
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
  fileCommentNonces: Record<string, number>;
  fileContentCache: Record<string, { newText?: string | null; oldText?: string | null }>;
  jumpNonce: number;
  jumpTarget: { kind: 'file' | 'chapter'; id: string } | null;
  flashLineTarget: FlashLineTarget | null;
  canvasContainerRef?: React.RefObject<HTMLElement | null>;
  onChangeGuideReadingMode: (mode: GuideReadingMode) => void;
  onSelectChapter: (chapterId: string) => void;
  onToggleCollapse: (fileId: string) => void;
  onOpenFocusedTab: (fileId: string) => void;
  onChangeFocusedViewMode: (fileId: string, mode: FocusedFileViewMode) => void;
  onToggleViewed: (file: DiffFileSummary) => void;
  onAutoMarkViewedFile: (file: DiffFileSummary) => void;
  onTriggerFileComment: (fileId: string) => void;
  onLoadLazyDiff: (file: DiffFileSummary) => Promise<void>;
  onLoadFileContentSide: (
    file: DiffFileSummary,
    side: CommentSide,
  ) => Promise<string | null>;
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
  registerFileRef: (fileId: string, el: HTMLElement | null) => void;
  onActiveFileVisible?: (fileId: string) => void;
}

const LAZY_REASON_KEY = {
  generated: 'diffCanvas.lazyGenerated',
  large: 'diffCanvas.lazyLarge',
  binary: 'diffCanvas.lazyBinary',
} as const;

interface ChapterDisplayEntry {
  id: string;
  title: string;
  scopeHint?: string;
  overview?: string;
  files: Array<{
    file: DiffFileSummary;
    summary?: string;
    drift?: GuideFileDrift;
  }>;
  totalLive: number;
}

export const DiffCanvas: React.FC<DiffCanvasProps> = ({
  workspaceRoot,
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
  fileCommentNonces,
  fileContentCache,
  jumpNonce,
  jumpTarget,
  flashLineTarget,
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
  registerFileRef,
  onActiveFileVisible,
}) => {
  const { t } = useTranslation();
  const [loadingDiffId, setLoadingDiffId] = useState<string | null>(null);
  const [loadingSideKey, setLoadingSideKey] = useState<string | null>(null);
  const [collapsedRepos, setCollapsedRepos] = useState<Record<string, boolean>>({});
  const [stalePanelOpen, setStalePanelOpen] = useState(false);
  const [scrollMetrics, setScrollMetrics] = useState({ frac: 0, viewportFrac: 0.25 });

  const streamScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const sectionNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const chapterNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const suppressAutoMarkUntilRef = useRef<number>(0);
  const prevStreamKeyRef = useRef<string>('');
  const prevFocusedRef = useRef<string | null>(focusedFileId);

  const streamKey = `${workspaceRoot}::${scope}::${streamMode}::${guideReadingMode}::${activeChapterId ?? ''}`;

  const activeRepos = useMemo(
    () => repos.filter((r) => r.totalChangedFiles > 0),
    [repos],
  );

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

      const distinctRepos = Array.from(
        new Set(liveEntries.map((entry) => entry.file.repoName)),
      );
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
      if (collapsedRepos[r.id]) continue;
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

  // Reset stale panel open state when guide changes
  useEffect(() => {
    setStalePanelOpen(false);
  }, [workspaceRoot, scope, guide?.snapshotDigest, guide?.updatedAt]);

  // Preserve & restore per-stream scroll positions
  useEffect(() => {
    const wasFocused = prevFocusedRef.current !== null;
    const isNowStream = focusedFileId === null;
    const streamChanged = prevStreamKeyRef.current !== streamKey;

    prevFocusedRef.current = focusedFileId;
    prevStreamKeyRef.current = streamKey;

    if (isNowStream && (wasFocused || streamChanged)) {
      const savedTop = scrollPositionsRef.current.get(streamKey) ?? 0;
      suppressAutoMarkUntilRef.current = Date.now() + 700;
      requestAnimationFrame(() => {
        if (streamScrollRef.current) {
          streamScrollRef.current.scrollTop = savedTop;
        }
      });
    }
  }, [focusedFileId, streamKey]);

  // Handle programmatic chapter / file jumps with auto-mark suppression
  useEffect(() => {
    if (!jumpTarget || jumpNonce === 0 || focusedFileId !== null) return;
    suppressAutoMarkUntilRef.current = Date.now() + 900;
    requestAnimationFrame(() => {
      if (
        jumpTarget.kind === 'chapter' &&
        streamMode === 'guide' &&
        guideReadingMode === 'chapter'
      ) {
        if (streamScrollRef.current) streamScrollRef.current.scrollTop = 0;
        return;
      }
      const node =
        jumpTarget.kind === 'chapter'
          ? chapterNodesRef.current.get(jumpTarget.id)
          : sectionNodesRef.current.get(jumpTarget.id);
      node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, [jumpTarget, jumpNonce, focusedFileId, streamMode, guideReadingMode]);

  const focusedFile = focusedFileId ? (allFilesById.get(focusedFileId) ?? null) : null;
  const focusedMode: FocusedFileViewMode = focusedFile
    ? (focusedViewModes[focusedFile.id] ?? 'diff')
    : 'diff';

  // Auto-load Current or Original file content when user switches focused tab view mode
  useEffect(() => {
    if (!focusedFile) return;
    if (focusedMode === 'diff') {
      if (
        !focusedFile.patchLoaded &&
        !focusedFile.isBinary &&
        loadingDiffId !== focusedFile.id
      ) {
        setLoadingDiffId(focusedFile.id);
        onLoadLazyDiff(focusedFile).finally(() => setLoadingDiffId(null));
      }
      return;
    }

    const side: CommentSide = focusedMode === 'original' ? 'old' : 'new';
    const cached = fileContentCache[focusedFile.id];
    const hasSide =
      side === 'new' ? cached?.newText !== undefined : cached?.oldText !== undefined;
    if (hasSide) return;

    const key = `${focusedFile.id}:${side}`;
    setLoadingSideKey(key);
    onLoadFileContentSide(focusedFile, side).finally(() => {
      setLoadingSideKey((cur) => (cur === key ? null : cur));
    });
  }, [
    focusedFile,
    focusedMode,
    fileContentCache,
    loadingDiffId,
    onLoadLazyDiff,
    onLoadFileContentSide,
  ]);

  const handleStreamScroll = useCallback(() => {
    const el = streamScrollRef.current;
    if (!el) return;
    scrollPositionsRef.current.set(streamKey, el.scrollTop);

    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const frac = Math.max(0, Math.min(1, el.scrollTop / maxScroll));
    const viewportFrac = Math.max(
      0.05,
      Math.min(1, el.clientHeight / Math.max(1, el.scrollHeight)),
    );
    setScrollMetrics({ frac, viewportFrac });

    const containerTop = el.getBoundingClientRect().top;
    let firstVisibleId: string | null = null;
    const allowAutoMark =
      autoMarkViewed &&
      !mutationsDisabled &&
      Date.now() >= suppressAutoMarkUntilRef.current;

    for (const file of visibleStreamFiles) {
      const node = sectionNodesRef.current.get(file.id);
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      if (rect.bottom > containerTop + 40 && firstVisibleId === null) {
        firstVisibleId = file.id;
      }

      const effectivelyCollapsed =
        collapsedCards[file.id] ??
        (file.viewedStatus === 'viewed' || file.category === 'generated');
      const hasRenderableTextDiff =
        file.patchLoaded && !file.isBinary && (file.hunks?.length ?? 0) > 0;

      if (
        allowAutoMark &&
        file.viewedStatus === 'unviewed' &&
        !effectivelyCollapsed &&
        hasRenderableTextDiff &&
        rect.bottom < containerTop - 16
      ) {
        onAutoMarkViewedFile(file);
      }
    }

    if (firstVisibleId && onActiveFileVisible) {
      onActiveFileVisible(firstVisibleId);
    }
  }, [
    streamKey,
    visibleStreamFiles,
    autoMarkViewed,
    mutationsDisabled,
    collapsedCards,
    onAutoMarkViewedFile,
    onActiveFileVisible,
  ]);

  const handleMinimapScrub = useCallback((fraction: number) => {
    const el = streamScrollRef.current;
    if (!el) return;
    suppressAutoMarkUntilRef.current = Date.now() + 700;
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTo({ top: fraction * maxScroll, behavior: 'auto' });
  }, []);

  const handleMinimapJump = useCallback((fileId: string) => {
    suppressAutoMarkUntilRef.current = Date.now() + 900;
    const node = sectionNodesRef.current.get(fileId);
    node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const handleRegisterRef = useCallback(
    (fileId: string, el: HTMLElement | null) => {
      if (el) sectionNodesRef.current.set(fileId, el);
      else sectionNodesRef.current.delete(fileId);
      registerFileRef(fileId, el);
    },
    [registerFileRef],
  );

  const handleRegisterChapterRef = useCallback(
    (chapterId: string, el: HTMLElement | null) => {
      if (el) chapterNodesRef.current.set(chapterId, el);
      else chapterNodesRef.current.delete(chapterId);
    },
    [],
  );

  const showMinimap =
    focusedFile === null &&
    streamMode === 'all' &&
    diffOptions.minimap !== 'off' &&
    (diffOptions.minimap === 'always' || visibleStreamFiles.length >= 2);

  const renderFileBody = (file: DiffFileSummary, viewMode: FocusedFileViewMode) => {
    const fileComments = commentsByFile.get(file.id) ?? [];
    const cached = fileContentCache[file.id];
    const sideKey = `${file.id}:${viewMode === 'original' ? 'old' : 'new'}`;
    const fileFlash =
      flashLineTarget && flashLineTarget.fileId === file.id ? flashLineTarget : null;

    if (viewMode === 'diff' && !file.patchLoaded) {
      const lazyKey =
        file.lazyReason && file.lazyReason in LAZY_REASON_KEY
          ? LAZY_REASON_KEY[file.lazyReason as keyof typeof LAZY_REASON_KEY]
          : 'diffCanvas.lazyDefault';
      return (
        <div className="diff-placeholder">
          <span>{t(lazyKey)}</span>
          {!file.isBinary && (
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={loadingDiffId === file.id}
              onClick={async () => {
                setLoadingDiffId(file.id);
                try {
                  await onLoadLazyDiff(file);
                } finally {
                  setLoadingDiffId(null);
                }
              }}
              data-testid={`load-lazy-${file.id}`}
            >
              {loadingDiffId === file.id
                ? t('diffCanvas.loading')
                : t('diffCanvas.loadDiff')}
            </button>
          )}
        </div>
      );
    }

    if (file.isBinary) {
      return (
        <div className="diff-placeholder">
          <span>{t('diffCanvas.binaryNoTextDiff')}</span>
        </div>
      );
    }

    return (
      <PierreDiffView
        file={file}
        viewMode={viewMode}
        theme={theme}
        diffOptions={diffOptions}
        comments={fileComments}
        fileCommentNonce={fileCommentNonces[file.id] ?? 0}
        flashLineTarget={fileFlash}
        newFileText={cached?.newText}
        oldFileText={cached?.oldText}
        loadingFileText={loadingSideKey === sideKey}
        onLoadBothSides={onLoadBothSides}
        onCreateComment={(params) => onCreateComment(file, params)}
        onEditComment={onEditComment}
        onDeleteComment={onDeleteComment}
        onCopyText={onCopyText}
      />
    );
  };

  const renderStreamFileCard = (
    file: DiffFileSummary,
    guideMeta?: { summary?: string; drift?: GuideFileDrift },
  ) => {
    const isViewed = file.viewedStatus === 'viewed';
    const isCollapsed =
      collapsedCards[file.id] ?? (isViewed || file.category === 'generated');
    const isActive = activeFileId === file.id;
    const fileComments = commentsByFile.get(file.id) ?? [];

    return (
      <section
        key={file.id}
        ref={(el) => handleRegisterRef(file.id, el)}
        className={`vs-file-sec ${isCollapsed ? 'is-collapsed' : ''} ${isViewed ? 'is-viewed' : ''} ${isActive ? 'is-focused' : ''}`}
        data-testid={`file-section-${file.id}`}
      >
        <FileHeaderBar
          file={file}
          mode="stream"
          isCollapsed={isCollapsed}
          isActive={isActive}
          isDrifted={guideMeta?.drift === 'modified'}
          commentCount={fileComments.length}
          onToggleCollapse={() => onToggleCollapse(file.id)}
          onOpenFocusedTab={() => onOpenFocusedTab(file.id)}
          onToggleViewed={() => {
            if (!mutationsDisabled) onToggleViewed(file);
          }}
          onAddFileComment={() => {
            if (isCollapsed) onToggleCollapse(file.id);
            onTriggerFileComment(file.id);
          }}
        />

        {!isCollapsed && guideMeta?.summary && (
          <div
            className="vs-file-note"
            data-testid={`guide-file-summary-${file.id}`}
          >
            <div className="vs-file-note-inner">
              {renderInlineProse(guideMeta.summary)}
            </div>
          </div>
        )}

        {!isCollapsed && (
          <div className="vs-diff-area">{renderFileBody(file, 'diff')}</div>
        )}
      </section>
    );
  };

  if (activeRepos.length === 0) {
    return (
      <main
        className="vs-editor"
        ref={canvasContainerRef as React.RefObject<HTMLElement>}
      >
        <div className="empty-state">
          <h3>{t('diffCanvas.noChangesTitle')}</h3>
          <p>{t('diffCanvas.noChangesHint')}</p>
        </div>
      </main>
    );
  }

  // Focused Single-File Tab view
  if (focusedFile) {
    const fileComments = commentsByFile.get(focusedFile.id) ?? [];
    return (
      <main
        className="vs-editor vs-editor-focused"
        data-testid="focused-file-pane"
        ref={canvasContainerRef as React.RefObject<HTMLElement>}
      >
        <div className="vs-focused-scroll">
          <FileHeaderBar
            file={focusedFile}
            mode="focused"
            isActive
            focusedViewMode={focusedMode}
            commentCount={fileComments.length}
            onChangeFocusedViewMode={(m) =>
              onChangeFocusedViewMode(focusedFile.id, m)
            }
            onToggleViewed={() => {
              if (!mutationsDisabled) onToggleViewed(focusedFile);
            }}
            onAddFileComment={() => onTriggerFileComment(focusedFile.id)}
          />
          <div className="vs-diff-area">{renderFileBody(focusedFile, focusedMode)}</div>
        </div>
      </main>
    );
  }

  // Guide Mode Stream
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
                      <span className="vs-callout-lead">
                        {t('diffCanvas.scanIncompleteLead')}
                      </span>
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

    const totalDriftedCount =
      guide.modifiedCount + guide.addedFiles.length + guide.removedCount;
    const driftLabel =
      guide.modifiedCount > 0 &&
      guide.addedFiles.length === 0 &&
      guide.removedCount === 0
        ? t('diffCanvas.driftModified', { count: guide.modifiedCount })
        : t('diffCanvas.driftTotal', { count: totalDriftedCount });

    const renderChapterBlock = (ch: ChapterDisplayEntry) => (
      <div
        key={ch.id}
        ref={(el) => handleRegisterChapterRef(ch.id, el)}
        data-testid={`guide-chapter-${ch.id}`}
      >
        <div className="vs-chapter-header">
          <h2 className="vs-ch-heading">
            <span>{ch.title}</span>
            {ch.scopeHint && <span className="vs-ch-scope">{ch.scopeHint}</span>}
          </h2>
          {ch.overview && <SafeGuideProse content={ch.overview} />}
        </div>

        <div className="vs-files-wrap">
          {ch.files.length === 0 ? (
            <div className="vs-chapter-empty">
              {ch.totalLive === 0
                ? t('diffCanvas.chapterEmptyNoChanges')
                : t('diffCanvas.chapterEmptyAllViewed')}
            </div>
          ) : (
            ch.files.map(({ file, summary, drift }) =>
              renderStreamFileCard(file, { summary, drift }),
            )
          )}
        </div>
      </div>
    );

    const activeChapter = guideChapters[resolvedChapterIndex] ?? null;
    const prevChapter =
      resolvedChapterIndex > 0 ? guideChapters[resolvedChapterIndex - 1] : null;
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
        <div
          ref={streamScrollRef}
          className="vs-editor-scroll"
          onScroll={handleStreamScroll}
        >
          <header className="vs-guide-bar" data-testid="guide-header-banner">
            <div className="vs-guide-bar-top">
              <h1 className="vs-guide-bar-title">{guide.title}</h1>
              <div className="vs-guide-bar-actions">
                <div
                  className="vs-mode-seg"
                  role="group"
                  aria-label={t('diffCanvas.readingModeAria')}
                  data-testid="guide-reading-mode-switch"
                >
                  <button
                    type="button"
                    className={guideReadingMode === 'chapter' ? 'active' : ''}
                    onClick={() => onChangeGuideReadingMode('chapter')}
                    data-testid="reading-mode-chapter"
                  >
                    {t('diffCanvas.modeChapter')}
                  </button>
                  <button
                    type="button"
                    className={guideReadingMode === 'stream' ? 'active' : ''}
                    onClick={() => onChangeGuideReadingMode('stream')}
                    data-testid="reading-mode-stream"
                  >
                    {t('diffCanvas.modeStream')}
                  </button>
                </div>

                {guide.isStale && (
                  <button
                    type="button"
                    className="vs-drift-link"
                    onClick={() => setStalePanelOpen((v) => !v)}
                    title={t('diffCanvas.driftTooltip')}
                    data-testid="toggle-stale-request-btn"
                  >
                    ● {driftLabel} ·{' '}
                    {stalePanelOpen
                      ? t('diffCanvas.collapseSync')
                      : t('diffCanvas.syncGuide')}
                  </button>
                )}
              </div>
            </div>

            {guide.intent && (
              <p className="vs-guide-intent">{renderInlineProse(guide.intent)}</p>
            )}

            {guide.scanIncompleteWarning && (
              <div
                className="vs-callout warning vs-guide-bar-warn"
                data-testid="guide-scan-incomplete-banner"
              >
                <AlertTriangle size={14} className="vs-callout-ico" />
                <div className="vs-callout-content">
                  <p>{guide.scanIncompleteWarning}</p>
                </div>
              </div>
            )}

            {guide.isStale && stalePanelOpen && (
              <div
                className="vs-guide-sync-drawer"
                data-testid="guide-stale-banner"
              >
                <GuideRequestPanel
                  workspaceRoot={workspaceRoot}
                  scope={scope}
                  ownerSessionId={guide.ownerSessionId}
                  orcaAvailable={orcaAvailable}
                  cliBin={cliBin}
                  variant="stale"
                  disabled={mutationsDisabled}
                  onCopyText={onCopyText}
                  onRefresh={onRefresh}
                />
              </div>
            )}
          </header>

          {guideReadingMode === 'chapter' && activeChapter ? (
            <>
              {renderChapterBlock(activeChapter)}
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
            guideChapters.map((ch) => renderChapterBlock(ch))
          )}
        </div>
      </main>
    );
  }

  // Pinned "All changes" continuous multi-repo stream
  return (
    <main
      className="vs-editor vs-editor-all"
      data-testid="all-changes-pane"
      ref={canvasContainerRef as React.RefObject<HTMLElement>}
    >
      <div
        ref={streamScrollRef}
        className="vs-editor-scroll vs-all-scroll"
        onScroll={handleStreamScroll}
      >
        {activeRepos.map((repo) => {
          const visibleFiles = onlyUnviewed
            ? repo.files.filter((f) => f.viewedStatus !== 'viewed')
            : repo.files;
          if (visibleFiles.length === 0) return null;
          const repoCollapsed = Boolean(collapsedRepos[repo.id]);

          return (
            <section key={repo.id} className="vs-repo-stream-group">
              {topology.mode === 'multi-repo' && (
                <button
                  type="button"
                  className="vs-repo-banner"
                  onClick={() =>
                    setCollapsedRepos((prev) => ({
                      ...prev,
                      [repo.id]: !prev[repo.id],
                    }))
                  }
                  data-testid={`repo-banner-${repo.id}`}
                >
                  <div className="vs-repo-banner-left">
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
                      <span className="chip-success">
                        {t('diffCanvas.mergedIntoBase')}
                      </span>
                    )}
                    {repo.committedCount > 0 && (
                      <span className="chip-subtle">
                        {t('diffCanvas.commitsCount', { count: repo.committedCount })}
                      </span>
                    )}
                    {repo.uncommittedCount > 0 && (
                      <span className="chip-amber">
                        {t('diffCanvas.uncommittedCount', {
                          count: repo.uncommittedCount,
                        })}
                      </span>
                    )}
                  </div>
                  <div className="vs-repo-banner-right">
                    <span>
                      {t('diffCanvas.filesCount', { count: repo.totalChangedFiles })}
                    </span>
                    <span className="vs-add-txt">+{repo.additions}</span>
                    <span className="vs-del-txt">−{repo.deletions}</span>
                  </div>
                </button>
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
          activeFileId={activeFileId}
          scrollFraction={scrollMetrics.frac}
          viewportFraction={scrollMetrics.viewportFrac}
          onJumpToFile={handleMinimapJump}
          onScrub={handleMinimapScrub}
        />
      )}
    </main>
  );
};
