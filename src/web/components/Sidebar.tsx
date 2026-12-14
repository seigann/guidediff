import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  FileCog,
  FileText,
  FlaskConical,
  Folder,
  FolderOpen,
  GitBranch,
  MoreHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  buildCompactedFileTree,
  collectFolderKeys,
  formatCompactFolderLabel,
  groupFilesByCategory,
  scoreFileSearch,
  splitPathParts,
  type FileTreeNode,
} from '../../shared/fileTree.js';
import type {
  DiffFileSummary,
  DiffScope,
  FileCategory,
  GuideFileDrift,
  ReconciledReviewGuide,
  RepoDiffSummary,
  ReviewComment,
  SidebarGroupBy,
  StreamMode,
  WorkspaceTopology,
} from '../../shared/types.js';
import { cleanChapterTitle } from '../commentTags.js';
import type { GuideReadingMode, SidebarListOptions } from '../preferences.js';

interface SidebarProps {
  topology: WorkspaceTopology;
  repos: RepoDiffSummary[];
  comments: ReviewComment[];
  scope: DiffScope;
  streamMode: StreamMode;
  guide: ReconciledReviewGuide | null;
  guideReadingMode: GuideReadingMode;
  activeChapterId: string | null;
  orcaAvailable?: boolean;
  activeFileId: string | null;
  onlyUnviewed: boolean;
  mutationsDisabled?: boolean;
  listOptions: SidebarListOptions;
  expandedTreeChapters: Record<string, boolean>;
  onChangeScope: (scope: DiffScope) => void;
  onToggleOnlyUnviewed: () => void;
  onUpdateListOptions: (patch: Partial<SidebarListOptions>) => void;
  onSelectFile: (fileId: string) => void;
  onSelectFileInGuide: (fileId: string, chapterId?: string) => void;
  onClickGuideChapter: (chapterId: string) => void;
  onToggleGuideChapterTree: (chapterId: string) => void;
  onSwitchToAllChanges: () => void;
  onToggleViewed: (file: DiffFileSummary) => void;
}

const STATUS_LETTER: Record<DiffFileSummary['status'], string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  untracked: 'A',
};

export const Sidebar: React.FC<SidebarProps> = ({
  topology,
  repos,
  comments,
  scope,
  streamMode,
  guide,
  guideReadingMode,
  activeChapterId,
  orcaAvailable = true,
  activeFileId,
  onlyUnviewed,
  mutationsDisabled = false,
  listOptions,
  expandedTreeChapters,
  onChangeScope,
  onToggleOnlyUnviewed,
  onUpdateListOptions,
  onSelectFile,
  onSelectFileInGuide,
  onClickGuideChapter,
  onToggleGuideChapterTree,
  onSwitchToAllChanges,
  onToggleViewed,
}) => {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState('');
  const [listMenuOpen, setListMenuOpen] = useState(false);
  const [collapsedRepos, setCollapsedRepos] = useState<Record<string, boolean>>({});
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>(
    {},
  );
  const [zeroReposOpen, setZeroReposOpen] = useState(false);

  const listMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!listMenuOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (listMenuRef.current && !listMenuRef.current.contains(e.target as Node)) {
        setListMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setListMenuOpen(false);
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKey);
    };
  }, [listMenuOpen]);

  const commentCountByFile = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      const key = `${c.repoId}:${c.filePath}`;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [comments]);

  const fileById = useMemo(() => {
    const map = new Map<string, DiffFileSummary>();
    for (const r of repos) {
      for (const f of r.files) map.set(f.id, f);
    }
    return map;
  }, [repos]);

  const activeRepos = useMemo(
    () => repos.filter((r) => r.totalChangedFiles > 0),
    [repos],
  );
  const zeroRepos = useMemo(
    () => repos.filter((r) => r.totalChangedFiles === 0),
    [repos],
  );

  // Build compacted trees per repo (for All changes mode)
  const repoTrees = useMemo(() => {
    const q = searchQuery.trim();
    return activeRepos.map((repo) => {
      const filtered = repo.files.filter((f) => {
        if (onlyUnviewed && f.viewedStatus === 'viewed') return false;
        if (q && scoreFileSearch(f, q) === null) return false;
        return true;
      });

      const byCat = groupFilesByCategory(filtered);
      return {
        repo,
        filtered,
        flatTree: buildCompactedFileTree(filtered, `${repo.id}:all`),
        categoryTrees: {
          code: {
            files: byCat.code,
            nodes: buildCompactedFileTree(byCat.code, `${repo.id}:code`),
          },
          test: {
            files: byCat.test,
            nodes: buildCompactedFileTree(byCat.test, `${repo.id}:test`),
          },
          generated: {
            files: byCat.generated,
            nodes: buildCompactedFileTree(byCat.generated, `${repo.id}:generated`),
          },
        },
      };
    });
  }, [activeRepos, onlyUnviewed, searchQuery]);

  // Build Guide outline items (filtered by onlyUnviewed & searchQuery)
  const guideOutline = useMemo(() => {
    if (!guide) return null;
    const q = searchQuery.trim();
    const qLower = q.toLowerCase();

    const matchesEntry = (
      file: DiffFileSummary,
      summaryText?: string,
      secTitle?: string,
    ) => {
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
      const viewedCount = liveItems.filter(
        (item) => item.file.viewedStatus === 'viewed',
      ).length;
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

  const allFolderKeys = useMemo(() => {
    const keys: string[] = [];
    for (const entry of repoTrees) {
      if (listOptions.groupBy === 'tree') {
        keys.push(...collectFolderKeys(entry.flatTree));
      } else {
        keys.push(...collectFolderKeys(entry.categoryTrees.code.nodes));
        keys.push(...collectFolderKeys(entry.categoryTrees.test.nodes));
        keys.push(...collectFolderKeys(entry.categoryTrees.generated.nodes));
      }
    }
    return keys;
  }, [repoTrees, listOptions.groupBy]);

  const handleCollapseAllFolders = () => {
    const next: Record<string, boolean> = {};
    for (const k of allFolderKeys) next[k] = true;
    setCollapsedFolders(next);
    setListMenuOpen(false);
  };

  const handleExpandAllFolders = () => {
    setCollapsedFolders({});
    setListMenuOpen(false);
  };

  const isCategoryCollapsed = (repoId: string, cat: FileCategory): boolean => {
    const key = `${repoId}:${cat}`;
    if (key in collapsedCategories) return Boolean(collapsedCategories[key]);
    if (cat === 'generated' && !searchQuery.trim()) return true;
    return false;
  };

  const toggleCategory = (repoId: string, cat: FileCategory) => {
    const key = `${repoId}:${cat}`;
    setCollapsedCategories((prev) => ({
      ...prev,
      [key]: !isCategoryCollapsed(repoId, cat),
    }));
  };

  const toggleFolder = (folderKey: string) => {
    setCollapsedFolders((prev) => ({ ...prev, [folderKey]: !prev[folderKey] }));
  };

  const renderGuideFileRow = (
    file: DiffFileSummary,
    chapterId: string,
    options: { drift?: GuideFileDrift; showRepoHint?: boolean } = {},
  ) => {
    const isActive = activeFileId === file.id;
    const isViewed = file.viewedStatus === 'viewed';
    const isDrifted =
      options.drift === 'modified' || file.viewedStatus === 'changed-since-viewed';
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

  const renderTreeNodes = (nodes: FileTreeNode[], depth: number): React.ReactNode => {
    return nodes.map((node) => {
      const marginLeft = 10 + depth * 12;

      if (node.kind === 'folder') {
        const isCollapsed = Boolean(collapsedFolders[node.key]);
        const compactLabel = formatCompactFolderLabel(
          node.label,
          Math.max(14, 24 - depth * 2),
        );
        const allViewed = node.fileCount > 0 && node.viewedCount === node.fileCount;

        return (
          <div key={node.key}>
            <button
              type="button"
              className={`vs-tree-folder ${allViewed ? 'viewed' : ''}`}
              style={{ marginLeft }}
              onClick={() => toggleFolder(node.key)}
              title={node.fullPath}
              data-testid={`tree-folder-${node.fullPath}`}
            >
              <span className="vs-tree-chev">
                {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
              </span>
              {isCollapsed ? (
                <Folder size={13} className="vs-folder-ico" />
              ) : (
                <FolderOpen size={13} className="vs-folder-ico" />
              )}
              <span className="vs-tree-ch-label">{compactLabel}</span>
              <span className="vs-tree-right">
                <span className="vs-tree-stat">
                  {node.additions > 0 && `+${node.additions}`}
                  {node.additions > 0 && node.deletions > 0 ? ' ' : ''}
                  {node.deletions > 0 && `−${node.deletions}`}
                </span>
              </span>
            </button>
            {!isCollapsed && renderTreeNodes(node.children, depth + 1)}
          </div>
        );
      }

      const file = node.file;
      const isActive = activeFileId === file.id;
      const isViewed = file.viewedStatus === 'viewed';
      const isChangedSinceViewed = file.viewedStatus === 'changed-since-viewed';
      const noteCount = commentCountByFile.get(file.id) ?? 0;
      const statLabel =
        file.deletions > 0 ? `+${file.additions} −${file.deletions}` : `+${file.additions}`;
      const statusChar = STATUS_LETTER[file.status];

      return (
        <div
          key={file.id}
          role="treeitem"
          aria-selected={isActive}
          tabIndex={0}
          className={`vs-tree-file vs-all-tree-file ${isActive ? 'selected' : ''} ${isViewed ? 'viewed' : ''}`}
          style={{ marginLeft }}
          onClick={() => onSelectFile(file.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectFile(file.id);
            }
          }}
          title={file.prefixedPath}
          data-testid={`sidebar-file-${file.id}`}
        >
          <span className="vs-file-ico">
            <FileText size={13} strokeWidth={1.45} />
          </span>
          <span
            className={`vs-tree-fname ${isChangedSinceViewed && !isViewed ? 'drifted' : ''}`}
          >
            {node.name}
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
              className={`vs-git-letter-btn ${isViewed ? 'ok' : `status-${file.status}`}`}
              disabled={mutationsDisabled}
              title={
                isViewed ? t('sidebar.viewedClickUnmark') : t('sidebar.markViewedTitle')
              }
              onClick={(e) => {
                e.stopPropagation();
                onToggleViewed(file);
              }}
              data-testid={`sidebar-viewed-${file.id}`}
            >
              {isViewed ? '✓' : statusChar}
            </button>
          </span>
        </div>
      );
    });
  };

  const renderCategorySection = (
    repoId: string,
    cat: FileCategory,
    label: string,
    icon: React.ReactNode,
    files: DiffFileSummary[],
    nodes: FileTreeNode[],
  ) => {
    if (files.length === 0) return null;
    const collapsed = isCategoryCollapsed(repoId, cat);
    const viewedCount = files.filter((f) => f.viewedStatus === 'viewed').length;

    return (
      <div key={`${repoId}:${cat}`} className="vs-cat-block">
        <button
          type="button"
          className={`vs-tree-ch vs-cat-row ${collapsed ? 'closed' : ''}`}
          onClick={() => toggleCategory(repoId, cat)}
          data-testid={`cat-toggle-${repoId}-${cat}`}
        >
          <span className="vs-tree-chev">
            <ChevronDown size={12} />
          </span>
          {icon}
          <span className="vs-tree-ch-label">{label}</span>
          <span className="vs-tree-count">
            {viewedCount}/{files.length}
          </span>
        </button>
        {!collapsed && renderTreeNodes(nodes, 1)}
      </div>
    );
  };

  const hasSearch = searchQuery.trim().length > 0;

  return (
    <aside className="vs-sidebar" data-testid="sidebar">
      <div className="vs-sb-top">
        <div
          className="vs-scope-tabs"
          role="group"
          aria-label={t('sidebar.scopeAriaLabel')}
        >
          <button
            type="button"
            className={scope === 'branch' ? 'active' : ''}
            onClick={() => onChangeScope('branch')}
            data-testid="scope-branch-btn"
          >
            {t('sidebar.scopeBranch')}
          </button>
          <button
            type="button"
            className={scope === 'uncommitted' ? 'active' : ''}
            onClick={() => onChangeScope('uncommitted')}
            data-testid="scope-uncommitted-btn"
          >
            {t('sidebar.scopeUncommitted')}
          </button>
        </div>

        <div className="vs-search-row">
          <div className="vs-search-wrap">
            <input
              type="text"
              className="vs-search-input"
              placeholder={t('sidebar.filterPlaceholder')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              data-testid="sidebar-search-input"
            />
            {searchQuery && (
              <button
                type="button"
                className="vs-search-clear"
                onClick={() => setSearchQuery('')}
                aria-label={t('sidebar.clearSearch')}
              >
                <X size={11} />
              </button>
            )}
          </div>

          <div className="popover-anchor" ref={listMenuRef}>
            <button
              type="button"
              className={`vs-icon-btn vs-sb-more-btn ${listMenuOpen ? 'active' : ''}`}
              onClick={() => setListMenuOpen((v) => !v)}
              title={t('sidebar.listOptionsTitle')}
              aria-label={t('sidebar.listOptionsTitle')}
              aria-expanded={listMenuOpen}
              data-testid="list-options-btn"
            >
              <MoreHorizontal size={14} />
            </button>

            {listMenuOpen && (
              <div
                className="popover list-options-popover"
                data-testid="list-options-popover"
              >
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    onToggleOnlyUnviewed();
                    setListMenuOpen(false);
                  }}
                >
                  <span>{t('sidebar.hideViewed')}</span>
                  {onlyUnviewed && <Check size={13} className="accent-icon" />}
                </button>

                <button
                  type="button"
                  className="menu-item"
                  onClick={() =>
                    onUpdateListOptions({
                      autoMarkViewed: !listOptions.autoMarkViewed,
                    })
                  }
                  data-testid="auto-mark-viewed-toggle"
                >
                  <span>{t('sidebar.autoMarkViewed')}</span>
                  {listOptions.autoMarkViewed && (
                    <Check size={13} className="accent-icon" />
                  )}
                </button>

                {streamMode === 'all' && (
                  <>
                    <div className="popover-divider" />
                    <button
                      type="button"
                      className="menu-item"
                      onClick={handleCollapseAllFolders}
                    >
                      <span>{t('sidebar.collapseAllFolders')}</span>
                    </button>
                    <button
                      type="button"
                      className="menu-item"
                      onClick={handleExpandAllFolders}
                    >
                      <span>{t('sidebar.expandAllFolders')}</span>
                    </button>
                    <div className="popover-divider" />
                    <div className="menu-section-label">
                      {t('sidebar.groupByHeading')}
                    </div>
                    {(
                      [
                        ['kind', t('sidebar.groupByKind')],
                        ['tree', t('sidebar.groupByTree')],
                      ] as Array<[SidebarGroupBy, string]>
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className="menu-item"
                        onClick={() => onUpdateListOptions({ groupBy: val })}
                        data-testid={`group-by-${val}`}
                      >
                        <span>{label}</span>
                        {listOptions.groupBy === val && (
                          <Check size={13} className="accent-icon" />
                        )}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div
        className="vs-tree"
        role="tree"
        aria-label={
          streamMode === 'guide'
            ? t('sidebar.guideOutlineAria')
            : t('sidebar.fileTreeAria')
        }
      >
        {streamMode === 'guide' ? (
          !guideOutline ? (
            <div className="guide-sidebar-empty" data-testid="guide-sidebar-empty">
              <BookOpen size={18} className="muted-icon" />
              <p>{t('sidebar.noGuideTitle')}</p>
              <span>
                {orcaAvailable
                  ? t('sidebar.noGuideOrcaHint')
                  : t('sidebar.noGuideAgentHint')}
              </span>
              <button
                type="button"
                className="btn btn-xs"
                onClick={onSwitchToAllChanges}
              >
                {t('sidebar.switchToAllChanges')}
              </button>
            </div>
          ) : (
            <div data-testid="guide-sidebar-outline">
              {guideOutline.chapters.map(
                ({ section, totalLive, viewedCount, visibleItems, isMixedRepos }) => {
                  if (hasSearch && visibleItems.length === 0) return null;
                  if (onlyUnviewed && visibleItems.length === 0 && totalLive > 0) {
                    return null;
                  }

                  const cleanTitle = cleanChapterTitle(section.title);
                  const isActive = activeChapterId === section.id;
                  const isOpen = hasSearch
                    ? true
                    : Boolean(expandedTreeChapters[section.id]);

                  return (
                    <div
                      key={section.id}
                      data-testid={`guide-outline-chapter-${section.id}`}
                    >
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
                                showRepoHint:
                                  topology.mode === 'multi-repo' && isMixedRepos,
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
                      <span className="vs-tree-ch-label">
                        {t('sidebar.unplacedTitle')}
                      </span>
                      <span className="vs-tree-count">
                        {guideOutline.unplacedViewed}/{guideOutline.unplacedLive.length}
                      </span>
                    </div>
                    {(hasSearch || expandedTreeChapters.__unplaced__) && (
                      <div className="vs-tree-children">
                        {guideOutline.unplacedVisible.map(({ file, drift }) =>
                          renderGuideFileRow(file, '__unplaced__', {
                            drift,
                            showRepoHint:
                              topology.mode === 'multi-repo' &&
                              guideOutline.unplacedMixedRepos,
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
                      <span className="vs-tree-ch-label">
                        {t('sidebar.addedSinceGuideTitle')}
                      </span>
                      <span className="vs-tree-count">
                        {guideOutline.addedViewed}/{guideOutline.addedLive.length}
                      </span>
                    </div>
                    {(hasSearch || expandedTreeChapters.__added__) && (
                      <div className="vs-tree-children">
                        {guideOutline.addedVisible.map((file) =>
                          renderGuideFileRow(file, '__added__', {
                            showRepoHint:
                              topology.mode === 'multi-repo' &&
                              guideOutline.addedMixedRepos,
                          }),
                        )}
                      </div>
                    )}
                  </div>
                )}
            </div>
          )
        ) : topology.mode === 'single-repo' && repoTrees[0] ? (
          <>
            <div className="vs-branch-bar">
              <GitBranch size={11} className="muted-icon" />
              <span className="vs-branch-name">{repoTrees[0].repo.currentBranch}</span>
              {repoTrees[0].repo.baseRef && (
                <span className="vs-branch-base">← {repoTrees[0].repo.baseRef}</span>
              )}
            </div>
            {listOptions.groupBy === 'tree' ? (
              renderTreeNodes(repoTrees[0].flatTree, 0)
            ) : (
              <>
                {renderCategorySection(
                  repoTrees[0].repo.id,
                  'code',
                  t('sidebar.categoryCode'),
                  <Code2 size={12} className="muted-icon" />,
                  repoTrees[0].categoryTrees.code.files,
                  repoTrees[0].categoryTrees.code.nodes,
                )}
                {renderCategorySection(
                  repoTrees[0].repo.id,
                  'test',
                  t('sidebar.categoryTests'),
                  <FlaskConical size={12} className="muted-icon" />,
                  repoTrees[0].categoryTrees.test.files,
                  repoTrees[0].categoryTrees.test.nodes,
                )}
                {renderCategorySection(
                  repoTrees[0].repo.id,
                  'generated',
                  t('sidebar.categoryGenerated'),
                  <FileCog size={12} className="muted-icon" />,
                  repoTrees[0].categoryTrees.generated.files,
                  repoTrees[0].categoryTrees.generated.nodes,
                )}
              </>
            )}
          </>
        ) : (
          <>
            {repoTrees.map(({ repo, filtered, flatTree, categoryTrees }) => {
              const isCollapsed = Boolean(collapsedRepos[repo.id]);
              return (
                <div key={repo.id} className="vs-repo-group">
                  <button
                    type="button"
                    className={`vs-tree-ch vs-repo-row ${isCollapsed ? 'closed' : ''}`}
                    onClick={() =>
                      setCollapsedRepos((prev) => ({
                        ...prev,
                        [repo.id]: !prev[repo.id],
                      }))
                    }
                    data-testid={`sidebar-repo-${repo.id}`}
                  >
                    <span className="vs-tree-chev">
                      <ChevronDown size={12} />
                    </span>
                    <span className="vs-tree-ch-label vs-repo-label">
                      {repo.displayName}
                    </span>
                    <span className="vs-tree-count">{repo.totalChangedFiles}</span>
                  </button>

                  {!isCollapsed && (
                    <>
                      <div className="vs-branch-bar">
                        <span className="vs-branch-name">
                          {repo.currentBranch}
                          {repo.baseRef ? ` ← ${repo.baseRef}` : ''}
                        </span>
                      </div>

                      {filtered.length === 0 ? (
                        <div className="sidebar-empty-hint">
                          {searchQuery
                            ? t('sidebar.noMatchingFiles')
                            : t('sidebar.allViewedHint')}
                        </div>
                      ) : listOptions.groupBy === 'tree' ? (
                        renderTreeNodes(flatTree, 0)
                      ) : (
                        <>
                          {renderCategorySection(
                            repo.id,
                            'code',
                            t('sidebar.categoryCode'),
                            <Code2 size={12} className="muted-icon" />,
                            categoryTrees.code.files,
                            categoryTrees.code.nodes,
                          )}
                          {renderCategorySection(
                            repo.id,
                            'test',
                            t('sidebar.categoryTests'),
                            <FlaskConical size={12} className="muted-icon" />,
                            categoryTrees.test.files,
                            categoryTrees.test.nodes,
                          )}
                          {renderCategorySection(
                            repo.id,
                            'generated',
                            t('sidebar.categoryGenerated'),
                            <FileCog size={12} className="muted-icon" />,
                            categoryTrees.generated.files,
                            categoryTrees.generated.nodes,
                          )}
                        </>
                      )}
                    </>
                  )}
                </div>
              );
            })}

            {zeroRepos.length > 0 && (
              <div className="vs-zero-repos">
                <button
                  type="button"
                  className={`vs-tree-ch vs-cat-row ${zeroReposOpen ? '' : 'closed'}`}
                  onClick={() => setZeroReposOpen((v) => !v)}
                  data-testid="zero-repos-toggle"
                >
                  <span className="vs-tree-chev">
                    <ChevronDown size={12} />
                  </span>
                  <span className="vs-tree-ch-label">
                    {t('sidebar.unchangedRepos', { count: zeroRepos.length })}
                  </span>
                </button>
                {zeroReposOpen &&
                  zeroRepos.map((repo) => (
                    <div key={repo.id} className="vs-zero-repo-row">
                      <span>{repo.displayName}</span>
                      <span className="vs-zero-repo-branch">{repo.currentBranch}</span>
                    </div>
                  ))}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
