import { BookOpen, ChevronDown, ExternalLink, FileCog, FileText, Sparkles } from 'lucide-react';
import type React from 'react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { scoreFileSearch, splitPathParts } from '../../../shared/fileTree.js';
import type {
  DiffFileSummary,
  GuideFileDrift,
  ReconciledReviewGuide,
  WorkspaceTopology,
} from '../../../shared/types.js';
import { cleanChapterTitle } from '../../commentTags.js';
import type { GuideReadingMode } from '../../preferences.js';

interface ChapterListProps {
  topology: WorkspaceTopology;
  guide: ReconciledReviewGuide | null;
  guideReadingMode: GuideReadingMode;
  activeChapterId: string | null;
  orcaAvailable: boolean;
  activeFileId: string | null;
  onlyUnviewed: boolean;
  mutationsDisabled: boolean;
  searchQuery: string;
  fileById: Map<string, DiffFileSummary>;
  commentCountByFile: Map<string, number>;
  expandedTreeChapters: Record<string, boolean>;
  onSelectFile: (fileId: string) => void;
  onSelectFileInGuide: (fileId: string, chapterId?: string) => void;
  onClickGuideChapter: (chapterId: string) => void;
  onToggleGuideChapterTree: (chapterId: string) => void;
  onSwitchToAllChanges: () => void;
  onToggleViewed: (file: DiffFileSummary) => void;
}

export const ChapterList: React.FC<ChapterListProps> = ({
  topology,
  guide,
  guideReadingMode,
  activeChapterId,
  orcaAvailable,
  activeFileId,
  onlyUnviewed,
  mutationsDisabled,
  searchQuery,
  fileById,
  commentCountByFile,
  expandedTreeChapters,
  onSelectFile,
  onSelectFileInGuide,
  onClickGuideChapter,
  onToggleGuideChapterTree,
  onSwitchToAllChanges,
  onToggleViewed,
}) => {
  const { t } = useTranslation();
  const hasSearch = searchQuery.trim().length > 0;

  const guideOutline = useMemo(() => {
    if (!guide) return null;
    const q = searchQuery.trim();
    const qLower = q.toLowerCase();

    const matchesEntry = (file: DiffFileSummary, summaryText?: string, secTitle?: string) => {
      if (onlyUnviewed && file.viewedStatus === 'viewed') return false;
      if (!q) return true;
      if (scoreFileSearch(file, q) !== null) return true;
      if (summaryText && summaryText.toLowerCase().includes(qLower)) return true;
      if (secTitle && secTitle.toLowerCase().includes(qLower)) return true;
      return false;
    };

    const chapters = guide.sections.map((sec) => {
      const liveItems: Array<{
        file: DiffFileSummary;
        summary: string;
        drift: GuideFileDrift;
      }> = [];
      const distinctRepos = new Set<string>();
      for (const gf of sec.files) {
        const live = fileById.get(gf.id);
        if (live) {
          liveItems.push({ file: live, summary: gf.summary, drift: gf.drift });
          distinctRepos.add(live.repoId);
        }
      }
      const viewedCount = liveItems.filter((item) => item.file.viewedStatus === 'viewed').length;
      const visibleItems = liveItems.filter((item) =>
        matchesEntry(item.file, item.summary, sec.title),
      );
      return {
        section: sec,
        totalLive: liveItems.length,
        viewedCount,
        visibleItems,
        isMixedRepos: distinctRepos.size > 1,
      };
    });

    const unplacedLive = guide.unplacedFiles
      .map((uf) => {
        const file = fileById.get(uf.id);
        return file ? { file, drift: uf.drift } : null;
      })
      .filter((x): x is { file: DiffFileSummary; drift: GuideFileDrift } => x !== null);
    const unplacedRepos = new Set(unplacedLive.map((i) => i.file.repoId));
    const unplacedViewed = unplacedLive.filter(
      (item) => item.file.viewedStatus === 'viewed',
    ).length;
    const unplacedVisible = unplacedLive.filter((item) => matchesEntry(item.file));

    const addedLive = guide.addedFiles
      .map((id) => fileById.get(id))
      .filter((f): f is DiffFileSummary => f !== undefined);
    const addedRepos = new Set(addedLive.map((f) => f.repoId));
    const addedViewed = addedLive.filter((f) => f.viewedStatus === 'viewed').length;
    const addedVisible = addedLive.filter((f) => matchesEntry(f));

    return {
      chapters,
      unplacedLive,
      unplacedViewed,
      unplacedVisible,
      unplacedMixedRepos: unplacedRepos.size > 1,
      addedLive,
      addedViewed,
      addedVisible,
      addedMixedRepos: addedRepos.size > 1,
    };
  }, [guide, fileById, onlyUnviewed, searchQuery]);

  if (!guideOutline) {
    return (
      <div className="guide-sidebar-empty" data-testid="guide-sidebar-empty">
        <BookOpen size={18} className="muted-icon" />
        <p>{t('sidebar.noGuideTitle')}</p>
        <span>{orcaAvailable ? t('sidebar.noGuideOrcaHint') : t('sidebar.noGuideAgentHint')}</span>
        <button type="button" className="btn btn-xs" onClick={onSwitchToAllChanges}>
          {t('sidebar.switchToAllChanges')}
        </button>
      </div>
    );
  }

  const renderGuideFileRow = (
    file: DiffFileSummary,
    chapterId: string,
    options: { drift?: GuideFileDrift; showRepoHint?: boolean } = {},
  ) => {
    const isActive = activeFileId === file.id;
    const isViewed = file.viewedStatus === 'viewed';
    const isDrifted = options.drift === 'modified' || file.viewedStatus === 'changed-since-viewed';
    const noteCount = commentCountByFile.get(file.id) ?? 0;
    const { baseName } = splitPathParts(file.path);
    const statLabel =
      file.deletions > 0 ? `+${file.additions} −${file.deletions}` : `+${file.additions}`;

    return (
      <div
        key={file.id}
        role="treeitem"
        aria-selected={isActive}
        tabIndex={0}
        className={`vs-tree-file ${isViewed ? 'viewed' : ''} ${isActive ? 'selected' : ''}`}
        onClick={() => onSelectFileInGuide(file.id, chapterId)}
        onDoubleClick={() => onSelectFile(file.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectFileInGuide(file.id, chapterId);
          }
        }}
        title={file.prefixedPath}
        data-testid={`guide-sidebar-file-${file.id}`}
      >
        <span className="vs-file-ico">
          <FileText size={13} strokeWidth={1.45} />
        </span>

        {options.showRepoHint && (
          <span className="vs-tree-repo-hint" title={file.repoName}>
            {file.repoName}
          </span>
        )}

        <span className={`vs-tree-fname ${isDrifted && !isViewed ? 'drifted' : ''}`}>
          {baseName}
        </span>

        <span className="vs-tree-right">
          {noteCount > 0 ? (
            <span
              className="vs-tree-cmt-count"
              title={t('sidebar.commentCountTitle', { count: noteCount })}
            >
              {noteCount}
            </span>
          ) : (
            <span className="vs-tree-stat">{statLabel}</span>
          )}

          <button
            type="button"
            className="vs-tree-open-tab"
            title={t('sidebar.openFocusedTabTitle')}
            onClick={(e) => {
              e.stopPropagation();
              onSelectFile(file.id);
            }}
            data-testid={`guide-sidebar-open-tab-${file.id}`}
          >
            <ExternalLink size={11} />
          </button>

          <button
            type="button"
            className={`vs-git-letter-btn ${isViewed ? 'ok' : isDrifted ? 'mod' : ''}`}
            disabled={mutationsDisabled}
            title={
              isViewed
                ? t('sidebar.viewedClickUnmark')
                : isDrifted
                  ? t('sidebar.driftedClickMark')
                  : t('sidebar.markViewedTitle')
            }
            onClick={(e) => {
              e.stopPropagation();
              onToggleViewed(file);
            }}
            data-testid={`sidebar-viewed-${file.id}`}
          >
            {isViewed ? '✓' : isDrifted ? 'M' : ''}
          </button>
        </span>
      </div>
    );
  };

  return (
    <div data-testid="guide-sidebar-outline">
      {guideOutline.chapters.map(
        ({ section, totalLive, viewedCount, visibleItems, isMixedRepos }) => {
          if (hasSearch && visibleItems.length === 0) return null;
          if (onlyUnviewed && visibleItems.length === 0 && totalLive > 0) return null;

          const cleanTitle = cleanChapterTitle(section.title);
          const isActive = activeChapterId === section.id;
          const isOpen = hasSearch ? true : Boolean(expandedTreeChapters[section.id]);

          return (
            <div key={section.id} data-testid={`guide-outline-chapter-${section.id}`}>
              <div
                className={`vs-tree-ch ${isActive ? 'active' : ''} ${isOpen ? '' : 'closed'}`}
                onClick={() => onClickGuideChapter(section.id)}
                title={cleanTitle}
                data-testid={`guide-outline-jump-${section.id}`}
              >
                <span
                  className="vs-tree-chev"
                  onClick={(e) => {
                    if (guideReadingMode === 'stream' || isActive) {
                      e.stopPropagation();
                      onToggleGuideChapterTree(section.id);
                    }
                  }}
                >
                  <ChevronDown size={12} strokeWidth={1.6} />
                </span>
                <span className="vs-tree-ch-label">{cleanTitle}</span>
                <span className="vs-tree-count">
                  {viewedCount}/{totalLive}
                </span>
              </div>

              {isOpen && (
                <div className="vs-tree-children">
                  {visibleItems.length === 0 ? (
                    <div className="sidebar-empty-hint">
                      {totalLive === 0
                        ? t('sidebar.chapterEmptyRemoved')
                        : t('sidebar.allViewedHint')}
                    </div>
                  ) : (
                    visibleItems.map(({ file, drift }) =>
                      renderGuideFileRow(file, section.id, {
                        drift,
                        showRepoHint: topology.mode === 'multi-repo' && isMixedRepos,
                      }),
                    )
                  )}
                </div>
              )}
            </div>
          );
        },
      )}

      {guideOutline.unplacedLive.length > 0 &&
        (!hasSearch || guideOutline.unplacedVisible.length > 0) &&
        (!onlyUnviewed || guideOutline.unplacedVisible.length > 0) && (
          <div data-testid="guide-outline-unplaced">
            <div
              className={`vs-tree-ch ${activeChapterId === '__unplaced__' ? 'active' : ''} ${hasSearch || expandedTreeChapters.__unplaced__ ? '' : 'closed'}`}
              onClick={() => onClickGuideChapter('__unplaced__')}
              title={t('sidebar.unplacedTitle')}
            >
              <span
                className="vs-tree-chev"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleGuideChapterTree('__unplaced__');
                }}
              >
                <ChevronDown size={12} strokeWidth={1.6} />
              </span>
              <FileCog size={12} className="muted-icon" />
              <span className="vs-tree-ch-label">{t('sidebar.unplacedTitle')}</span>
              <span className="vs-tree-count">
                {guideOutline.unplacedViewed}/{guideOutline.unplacedLive.length}
              </span>
            </div>
            {(hasSearch || expandedTreeChapters.__unplaced__) && (
              <div className="vs-tree-children">
                {guideOutline.unplacedVisible.map(({ file, drift }) =>
                  renderGuideFileRow(file, '__unplaced__', {
                    drift,
                    showRepoHint: topology.mode === 'multi-repo' && guideOutline.unplacedMixedRepos,
                  }),
                )}
              </div>
            )}
          </div>
        )}

      {guideOutline.addedLive.length > 0 &&
        (!hasSearch || guideOutline.addedVisible.length > 0) &&
        (!onlyUnviewed || guideOutline.addedVisible.length > 0) && (
          <div data-testid="guide-outline-added">
            <div
              className={`vs-tree-ch ${activeChapterId === '__added__' ? 'active' : ''} ${hasSearch || expandedTreeChapters.__added__ ? '' : 'closed'}`}
              onClick={() => onClickGuideChapter('__added__')}
              title={t('sidebar.addedSinceGuideTitle')}
            >
              <span
                className="vs-tree-chev"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleGuideChapterTree('__added__');
                }}
              >
                <ChevronDown size={12} strokeWidth={1.6} />
              </span>
              <Sparkles size={12} className="vs-amber-ico" />
              <span className="vs-tree-ch-label">{t('sidebar.addedSinceGuideTitle')}</span>
              <span className="vs-tree-count">
                {guideOutline.addedViewed}/{guideOutline.addedLive.length}
              </span>
            </div>
            {(hasSearch || expandedTreeChapters.__added__) && (
              <div className="vs-tree-children">
                {guideOutline.addedVisible.map((file) =>
                  renderGuideFileRow(file, '__added__', {
                    showRepoHint: topology.mode === 'multi-repo' && guideOutline.addedMixedRepos,
                  }),
                )}
              </div>
            )}
          </div>
        )}
    </div>
  );
};
