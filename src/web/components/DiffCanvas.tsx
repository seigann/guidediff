import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileCog,
  GitBranch,
  Sparkles,
} from 'lucide-react';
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
import type { DiffDisplayOptions } from '../preferences.js';
import { DiffMinimap } from './DiffMinimap.js';
import { FileHeaderBar } from './FileHeaderBar.js';
import { GuideRequestPanel } from './GuideRequestPanel.js';
import { PierreDiffView } from './PierreDiffView.js';
import { SafeGuideProse } from './SafeGuideProse.js';

interface DiffCanvasProps {
  workspaceRoot: string;
  scope: DiffScope;
  topology: WorkspaceTopology;
  repos: RepoDiffSummary[];
  comments: ReviewComment[];
  guide: ReconciledReviewGuide | null;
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
  collapsedChapters: Record<string, boolean>;
  focusedViewModes: Record<string, FocusedFileViewMode>;
  fileCommentNonces: Record<string, number>;
  fileContentCache: Record<string, { newText?: string | null; oldText?: string | null }>;
  jumpNonce: number;
  jumpTarget: { kind: 'file' | 'chapter'; id: string } | null;
  canvasContainerRef?: React.RefObject<HTMLElement | null>;
  onToggleCollapse: (fileId: string) => void;
  onToggleChapterCollapse: (chapterId: string) => void;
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

const LAZY_REASON_LABEL: Record<string, string> = {
  generated: '自动生成 / 锁文件（默认按需加载以保持首屏极速）',
  large: '超大差异文件（>1000 行，按需加载）',
  binary: '二进制文件',
};

function formatChapterNum(index: number): string {
  return String(index).padStart(2, '0');
}

export const DiffCanvas: React.FC<DiffCanvasProps> = ({
  workspaceRoot,
  scope,
  topology,
  repos,
  comments,
  guide,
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
  collapsedChapters,
  focusedViewModes,
  fileCommentNonces,
  fileContentCache,
  jumpNonce,
  jumpTarget,
  canvasContainerRef,
  onToggleCollapse,
  onToggleChapterCollapse,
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

  const streamKey = `${workspaceRoot}::${scope}::${streamMode}`;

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

  const visibleStreamFiles = useMemo(() => {
    const out: DiffFileSummary[] = [];
    if (streamMode === 'guide' && guide) {
      for (const sec of guide.sections) {
        if (collapsedChapters[sec.id]) continue;
        for (const gf of sec.files) {
          const live = allFilesById.get(gf.id);
          if (!live) continue;
          if (onlyUnviewed && live.viewedStatus === 'viewed') continue;
          out.push(live);
        }
      }
      for (const uf of guide.unplacedFiles) {
        const live = allFilesById.get(uf.id);
        if (!live) continue;
        if (onlyUnviewed && live.viewedStatus === 'viewed') continue;
        out.push(live);
      }
      for (const id of guide.addedFiles) {
        const live = allFilesById.get(id);
        if (!live) continue;
        if (onlyUnviewed && live.viewedStatus === 'viewed') continue;
        out.push(live);
      }
      return out;
    }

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
    collapsedChapters,
    allFilesById,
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

  // Preserve & restore per-(workspace, scope, streamMode) scroll positions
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
      const node =
        jumpTarget.kind === 'chapter'
          ? chapterNodesRef.current.get(jumpTarget.id)
          : sectionNodesRef.current.get(jumpTarget.id);
      node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, [jumpTarget, jumpNonce, focusedFileId]);

  const focusedFile = focusedFileId ? allFilesById.get(focusedFileId) ?? null : null;
  const focusedMode: FocusedFileViewMode = focusedFile
    ? focusedViewModes[focusedFile.id] ?? 'diff'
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

  // Omit DiffMinimap in Guide mode per Post-Red-Team spec
  const showMinimap =
    focusedFile === null &&
    streamMode === 'all' &&
    diffOptions.minimap !== 'off' &&
    (diffOptions.minimap === 'always' || visibleStreamFiles.length >= 2);

  const renderFileBody = (file: DiffFileSummary, viewMode: FocusedFileViewMode) => {
    const fileComments = commentsByFile.get(file.id) ?? [];
    const cached = fileContentCache[file.id];
    const sideKey = `${file.id}:${viewMode === 'original' ? 'old' : 'new'}`;

    if (viewMode === 'diff' && !file.patchLoaded) {
      return (
        <div className="diff-placeholder">
          <span>
            {LAZY_REASON_LABEL[file.lazyReason || 'generated'] || '按需加载差异'}
          </span>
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
              {loadingDiffId === file.id ? '加载中...' : '加载差异'}
            </button>
          )}
        </div>
      );
    }

    if (file.isBinary) {
      return (
        <div className="diff-placeholder">
          <span>二进制文件，不显示文本差异</span>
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
      <article
        key={file.id}
        ref={(el) => handleRegisterRef(file.id, el)}
        className={`file-section ${isActive ? 'active' : ''}`}
        data-testid={`file-section-${file.id}`}
      >
        <FileHeaderBar
          file={file}
          mode="stream"
          isCollapsed={isCollapsed}
          isActive={isActive}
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

        {guideMeta && (guideMeta.summary || guideMeta.drift === 'modified') && (
          <div
            className="guide-file-summary-strip"
            data-testid={`guide-file-summary-${file.id}`}
          >
            {guideMeta.summary && (
              <span className="guide-file-summary-text">{guideMeta.summary}</span>
            )}
            {guideMeta.drift === 'modified' && (
              <span className="chip-amber guide-drift-pill">导读后有新改动</span>
            )}
          </div>
        )}

        {!isCollapsed && renderFileBody(file, 'diff')}
      </article>
    );
  };

  if (activeRepos.length === 0) {
    return (
      <main
        className="diff-canvas-wrap"
        ref={canvasContainerRef as React.RefObject<HTMLElement>}
      >
        <div className="empty-state">
          <h3>当前范围下没有代码改动</h3>
          <p>可尝试在左侧栏切换「对比基线全量 / 仅未提交」或切换顶部工作区。</p>
        </div>
      </main>
    );
  }

  // Focused Single-File Tab view
  if (focusedFile) {
    const fileComments = commentsByFile.get(focusedFile.id) ?? [];
    return (
      <main
        className="diff-canvas-wrap"
        data-testid="focused-file-pane"
        ref={canvasContainerRef as React.RefObject<HTMLElement>}
      >
        <div className="focused-scroll">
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
          {renderFileBody(focusedFile, focusedMode)}
        </div>
      </main>
    );
  }

  // Guide Mode Stream
  if (streamMode === 'guide') {
    if (!guide) {
      return (
        <main
          className="diff-canvas-wrap"
          data-testid="guide-pane"
          ref={canvasContainerRef as React.RefObject<HTMLElement>}
        >
          <div className="stream-scroll guide-empty-scroll">
            <div className="guide-empty-card" data-testid="guide-empty-card">
              <div className="guide-empty-card-head">
                <div className="guide-empty-icon">
                  <BookOpen size={20} className="accent-icon" />
                </div>
                <div>
                  <h2>跨仓分章导读（Guide）</h2>
                  <p>
                    由当前掌握任务上下文的{orcaAvailable ? ' Orca 会话' : ' Coding Agent '}
                    按概念与因果顺序将本次改动拆分为 1–8 章（核心契约 → 跨仓集成与测试 →
                    低信噪比配置），与 All changes 100% 共用已阅状态与行级批注。
                  </p>
                </div>
              </div>

              {scanErrors && scanErrors.length > 0 && (
                <div className="alert-box amber">
                  检测到工作区扫描存在不完整项（{scanErrors.join('; ')}），请先修复后再写入导读。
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

    const driftParts: string[] = [];
    if (guide.modifiedCount > 0) driftParts.push(`${guide.modifiedCount} 个文件有新改动`);
    if (guide.addedFiles.length > 0) driftParts.push(`${guide.addedFiles.length} 个新增文件`);
    if (guide.removedCount > 0) driftParts.push(`${guide.removedCount} 个文件已撤回`);

    const unplacedVisible = guide.unplacedFiles
      .map((uf) => {
        const file = allFilesById.get(uf.id);
        return file ? { file, drift: uf.drift } : null;
      })
      .filter((x): x is { file: DiffFileSummary; drift: GuideFileDrift } => x !== null)
      .filter((x) => !(onlyUnviewed && x.file.viewedStatus === 'viewed'));

    const addedVisible = guide.addedFiles
      .map((id) => allFilesById.get(id))
      .filter((f): f is DiffFileSummary => f !== undefined)
      .filter((f) => !(onlyUnviewed && f.viewedStatus === 'viewed'));

    return (
      <main
        className="diff-canvas-wrap"
        data-testid="guide-pane"
        ref={canvasContainerRef as React.RefObject<HTMLElement>}
      >
        <div
          ref={streamScrollRef}
          className="stream-scroll guide-stream-scroll"
          onScroll={handleStreamScroll}
        >
          <header className="guide-header-banner" data-testid="guide-header-banner">
            <div className="guide-header-top">
              <h1 className="guide-title">{guide.title}</h1>
              <span className="guide-meta-pill">
                {guide.sections.length} 章 · 更新于{' '}
                {new Date(guide.updatedAt).toLocaleString()}
              </span>
            </div>
            <p className="guide-intent">{guide.intent}</p>
          </header>

          {guide.scanIncompleteWarning && (
            <div className="guide-banner-alert amber" data-testid="guide-scan-incomplete-banner">
              <AlertTriangle size={14} />
              <span>{guide.scanIncompleteWarning}</span>
            </div>
          )}

          {guide.isStale && (
            <div className="guide-stale-banner" data-testid="guide-stale-banner">
              <div className="guide-stale-row">
                <div className="guide-stale-info">
                  <AlertTriangle size={14} className="warning-icon" />
                  <span>
                    导读生成后代码有变化：{driftParts.join('、')}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => setStalePanelOpen((v) => !v)}
                  data-testid="toggle-stale-request-btn"
                >
                  {stalePanelOpen
                    ? '收起更新面板'
                    : orcaAvailable
                      ? '通知 Orca 会话更新导读'
                      : '复制导读更新提示词'}
                </button>
              </div>
              {stalePanelOpen && (
                <div className="guide-stale-panel-wrap">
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
            </div>
          )}

          {guide.sections.map((section) => {
            const liveEntries = section.files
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

            const viewedInChapter = liveEntries.filter(
              (item) => item.file.viewedStatus === 'viewed',
            ).length;
            const visibleEntries = onlyUnviewed
              ? liveEntries.filter((item) => item.file.viewedStatus !== 'viewed')
              : liveEntries;
            const isChapterCollapsed = Boolean(collapsedChapters[section.id]);

            return (
              <section
                key={section.id}
                ref={(el) => handleRegisterChapterRef(section.id, el)}
                className="guide-chapter-section"
                data-testid={`guide-chapter-${section.id}`}
              >
                <div className="guide-chapter-card">
                  <div className="guide-chapter-card-header">
                    <div className="guide-chapter-card-title-row">
                      <span className="guide-chapter-card-num">
                        {formatChapterNum(section.index)}
                      </span>
                      <h2 className="guide-chapter-card-title">{section.title}</h2>
                      <span
                        className="guide-chapter-card-progress"
                        data-testid={`guide-chapter-progress-${section.id}`}
                      >
                        {viewedInChapter}/{liveEntries.length}
                      </span>
                      {section.modifiedCount > 0 && (
                        <span className="chip-amber">
                          {section.modifiedCount} 有新改动
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => onToggleChapterCollapse(section.id)}
                      data-testid={`guide-chapter-collapse-${section.id}`}
                    >
                      {isChapterCollapsed ? (
                        <>
                          <ChevronRight size={12} />
                          展开本章
                        </>
                      ) : (
                        <>
                          <ChevronDown size={12} />
                          折叠本章
                        </>
                      )}
                    </button>
                  </div>

                  {!isChapterCollapsed && <SafeGuideProse content={section.overview} />}
                </div>

                {!isChapterCollapsed &&
                  (visibleEntries.length === 0 ? (
                    <div className="guide-chapter-empty-note">
                      {liveEntries.length === 0
                        ? '本章关联的文件在当前对比范围内已无改动。'
                        : '本章所有文件均已标为已阅。'}
                    </div>
                  ) : (
                    visibleEntries.map(({ file, summary, drift }) =>
                      renderStreamFileCard(file, { summary, drift }),
                    )
                  ))}
              </section>
            );
          })}

          {unplacedVisible.length > 0 && (
            <section
              ref={(el) => handleRegisterChapterRef('__unplaced__', el)}
              className="guide-chapter-section trailing"
              data-testid="guide-unplaced-section"
            >
              <div className="guide-trailing-header">
                <FileCog size={14} className="muted-icon" />
                <h3>其它未归章文件</h3>
                <span className="chip-subtle">{unplacedVisible.length}</span>
                <span className="guide-trailing-hint">
                  低信噪比 / 锁文件 / 自动生成产物
                </span>
              </div>
              {unplacedVisible.map(({ file, drift }) =>
                renderStreamFileCard(file, drift === 'modified' ? { drift } : undefined),
              )}
            </section>
          )}

          {addedVisible.length > 0 && (
            <section
              ref={(el) => handleRegisterChapterRef('__added__', el)}
              className="guide-chapter-section trailing added"
              data-testid="guide-added-section"
            >
              <div className="guide-trailing-header added">
                <Sparkles size={14} className="warning-icon" />
                <h3>导读后新增变更</h3>
                <span className="chip-amber">{addedVisible.length}</span>
                <span className="guide-trailing-hint">
                  导读生成后新增的变更文件，确保 100% 变更可见
                </span>
              </div>
              {addedVisible.map((file) => renderStreamFileCard(file))}
            </section>
          )}
        </div>
      </main>
    );
  }

  // Pinned "All changes" continuous multi-repo stream
  return (
    <main
      className="diff-canvas-wrap"
      data-testid="all-changes-pane"
      ref={canvasContainerRef as React.RefObject<HTMLElement>}
    >
      <div
        ref={streamScrollRef}
        className="stream-scroll"
        onScroll={handleStreamScroll}
      >
        {activeRepos.map((repo) => {
          const visibleFiles = onlyUnviewed
            ? repo.files.filter((f) => f.viewedStatus !== 'viewed')
            : repo.files;
          if (visibleFiles.length === 0) return null;
          const repoCollapsed = Boolean(collapsedRepos[repo.id]);

          return (
            <section key={repo.id} className="repo-stream-group">
              {topology.mode === 'multi-repo' && (
                <button
                  type="button"
                  className="repo-stream-banner"
                  onClick={() =>
                    setCollapsedRepos((prev) => ({
                      ...prev,
                      [repo.id]: !prev[repo.id],
                    }))
                  }
                  data-testid={`repo-banner-${repo.id}`}
                >
                  <div className="repo-banner-left">
                    {repoCollapsed ? (
                      <ChevronRight size={13} className="muted-icon" />
                    ) : (
                      <ChevronDown size={13} className="muted-icon" />
                    )}
                    <GitBranch size={13} className="accent-icon" />
                    <span className="repo-banner-name">{repo.displayName}</span>
                    <span className="repo-banner-branch">
                      {repo.currentBranch}
                      {repo.baseRef ? ` ← ${repo.baseRef}` : ''}
                    </span>
                    {repo.mergedIntoBase && (
                      <span className="chip-success">已合入远端基线</span>
                    )}
                    {repo.committedCount > 0 && (
                      <span className="chip-accent">{repo.committedCount} commits</span>
                    )}
                    {repo.uncommittedCount > 0 && (
                      <span className="chip-amber">{repo.uncommittedCount} 未提交</span>
                    )}
                  </div>
                  <div className="repo-banner-right">
                    <span>{repo.totalChangedFiles} 文件</span>
                    <span className="stat-add">+{repo.additions}</span>
                    <span className="stat-del">−{repo.deletions}</span>
                  </div>
                </button>
              )}

              {!repoCollapsed && visibleFiles.map((file) => renderStreamFileCard(file))}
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
