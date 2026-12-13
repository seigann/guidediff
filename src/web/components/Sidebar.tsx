import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  Eye,
  EyeOff,
  FileCog,
  FlaskConical,
  Folder,
  FolderOpen,
  GitBranch,
  MoreHorizontal,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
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
  WorkspaceReviewSummary,
  WorkspaceTopology,
} from '../../shared/types.js';
import type { SidebarListOptions } from '../preferences.js';

interface SidebarProps {
  topology: WorkspaceTopology;
  repos: RepoDiffSummary[];
  comments: ReviewComment[];
  summary?: WorkspaceReviewSummary;
  scope: DiffScope;
  streamMode: StreamMode;
  guide: ReconciledReviewGuide | null;
  orcaAvailable?: boolean;
  activeFileId: string | null;
  onlyUnviewed: boolean;
  mutationsDisabled?: boolean;
  listOptions: SidebarListOptions;
  collapsedChapters: Record<string, boolean>;
  onChangeScope: (scope: DiffScope) => void;
  onToggleOnlyUnviewed: () => void;
  onUpdateListOptions: (patch: Partial<SidebarListOptions>) => void;
  onSelectFile: (fileId: string) => void;
  onSelectFileInGuide: (fileId: string) => void;
  onToggleChapterCollapse: (chapterId: string) => void;
  onJumpToChapter: (chapterId: string) => void;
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

function getFileTypeBadge(fileName: string): { label: string; cls: string } {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.tsx')) return { label: 'TX', cls: 'ft-tsx' };
  if (lower.endsWith('.ts') || lower.endsWith('.mts')) return { label: 'TS', cls: 'ft-ts' };
  if (lower.endsWith('.jsx')) return { label: 'JX', cls: 'ft-js' };
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return { label: 'JS', cls: 'ft-js' };
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return { label: '{}', cls: 'ft-json' };
  if (lower.endsWith('.css') || lower.endsWith('.scss') || lower.endsWith('.less')) {
    return { label: '#', cls: 'ft-css' };
  }
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return { label: 'MD', cls: 'ft-md' };
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return { label: 'YM', cls: 'ft-yaml' };
  if (lower.endsWith('.py')) return { label: 'PY', cls: 'ft-py' };
  if (lower.endsWith('.go')) return { label: 'GO', cls: 'ft-go' };
  if (lower.endsWith('.rs')) return { label: 'RS', cls: 'ft-rs' };
  return { label: '·', cls: 'ft-generic' };
}

function formatChapterNum(index: number): string {
  return String(index).padStart(2, '0');
}

export const Sidebar: React.FC<SidebarProps> = ({
  topology,
  repos,
  comments,
  summary,
  scope,
  streamMode,
  guide,
  orcaAvailable = true,
  activeFileId,
  onlyUnviewed,
  mutationsDisabled = false,
  listOptions,
  collapsedChapters,
  onChangeScope,
  onToggleOnlyUnviewed,
  onUpdateListOptions,
  onSelectFile,
  onSelectFileInGuide,
  onToggleChapterCollapse,
  onJumpToChapter,
  onSwitchToAllChanges,
  onToggleViewed,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [listMenuOpen, setListMenuOpen] = useState(false);
  const [collapsedRepos, setCollapsedRepos] = useState<Record<string, boolean>>({});
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>(
    {},
  );
  const [zeroReposOpen, setZeroReposOpen] = useState(false);
  const [unplacedCollapsed, setUnplacedCollapsed] = useState(false);
  const [addedCollapsed, setAddedCollapsed] = useState(false);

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

    const matchesEntry = (file: DiffFileSummary, summaryText?: string, secTitle?: string) => {
      if (onlyUnviewed && file.viewedStatus === 'viewed') return false;
      if (!q) return true;
      if (scoreFileSearch(file, q) !== null) return true;
      if (summaryText && summaryText.toLowerCase().includes(qLower)) return true;
      if (secTitle && secTitle.toLowerCase().includes(qLower)) return true;
      return false;
    };

    const chapters = guide.sections.map((sec) => {
      const liveItems: Array<{ file: DiffFileSummary; summary: string; drift: GuideFileDrift }> = [];
      for (const gf of sec.files) {
        const live = fileById.get(gf.id);
        if (live) {
          liveItems.push({ file: live, summary: gf.summary, drift: gf.drift });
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
      };
    });

    const unplacedLive = guide.unplacedFiles
      .map((uf) => {
        const file = fileById.get(uf.id);
        return file ? { file, drift: uf.drift } : null;
      })
      .filter((x): x is { file: DiffFileSummary; drift: GuideFileDrift } => x !== null);
    const unplacedViewed = unplacedLive.filter(
      (item) => item.file.viewedStatus === 'viewed',
    ).length;
    const unplacedVisible = unplacedLive.filter((item) => matchesEntry(item.file));

    const addedLive = guide.addedFiles
      .map((id) => fileById.get(id))
      .filter((f): f is DiffFileSummary => f !== undefined);
    const addedViewed = addedLive.filter((f) => f.viewedStatus === 'viewed').length;
    const addedVisible = addedLive.filter((f) => matchesEntry(f));

    return {
      chapters,
      unplacedLive,
      unplacedViewed,
      unplacedVisible,
      addedLive,
      addedViewed,
      addedVisible,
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
    drift?: GuideFileDrift,
  ) => {
    const isActive = activeFileId === file.id;
    const isViewed = file.viewedStatus === 'viewed';
    const isChangedSinceViewed = file.viewedStatus === 'changed-since-viewed';
    const noteCount = commentCountByFile.get(file.id) ?? 0;
    const { baseName } = splitPathParts(file.path);

    return (
      <div
        key={file.id}
        role="treeitem"
        aria-selected={isActive}
        tabIndex={0}
        className={`tree-file-row guide-outline-file-row ${isActive ? 'active' : ''} ${isViewed ? 'viewed' : ''}`}
        onClick={() => onSelectFileInGuide(file.id)}
        onDoubleClick={() => onSelectFile(file.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectFileInGuide(file.id);
          }
        }}
        title={file.prefixedPath}
        data-testid={`guide-sidebar-file-${file.id}`}
      >
        {topology.mode === 'multi-repo' && (
          <span className="guide-repo-tag" title={file.repoName}>
            {file.repoId}
          </span>
        )}
        <span className="tree-file-name">{baseName}</span>

        <span className="tree-row-right">
          {drift === 'modified' && (
            <span className="guide-drift-badge" title="导读后有新改动">
              已改动
            </span>
          )}
          {isChangedSinceViewed && drift !== 'modified' && (
            <span className="changed-dot" title="审后有新改动" />
          )}
          {noteCount > 0 && (
            <span className="tree-comment-pill" title={`${noteCount} 条备注`}>
              {noteCount}
            </span>
          )}
          <span className="tree-file-deltas">
            {file.additions > 0 && <span className="stat-add">+{file.additions}</span>}
            {file.deletions > 0 && <span className="stat-del">−{file.deletions}</span>}
          </span>
          <button
            type="button"
            className="guide-open-tab-btn"
            title="在独立标签中打开"
            onClick={(e) => {
              e.stopPropagation();
              onSelectFile(file.id);
            }}
            data-testid={`guide-sidebar-open-tab-${file.id}`}
          >
            <ExternalLink size={10} />
          </button>
          <button
            type="button"
            className={`tree-viewed-btn ${isViewed ? 'checked' : ''}`}
            disabled={mutationsDisabled}
            title={isViewed ? '已阅（点击取消）' : '标记已阅 (V)'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleViewed(file);
            }}
            data-testid={`sidebar-viewed-${file.id}`}
          >
            {isViewed ? <Check size={10} /> : <span className="unviewed-dot" />}
          </button>
        </span>
      </div>
    );
  };

  const renderTreeNodes = (nodes: FileTreeNode[], depth: number): React.ReactNode => {
    return nodes.map((node) => {
      const padLeft = 8 + depth * 12;

      if (node.kind === 'folder') {
        const isCollapsed = Boolean(collapsedFolders[node.key]);
        const compactLabel = formatCompactFolderLabel(node.label, Math.max(14, 24 - depth * 2));
        const allViewed = node.fileCount > 0 && node.viewedCount === node.fileCount;

        return (
          <div key={node.key}>
            <button
              type="button"
              className={`tree-folder-row ${allViewed ? 'viewed' : ''}`}
              style={{ paddingLeft: padLeft }}
              onClick={() => toggleFolder(node.key)}
              title={node.fullPath}
              data-testid={`tree-folder-${node.fullPath}`}
            >
              <span className="tree-chevron">
                {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
              </span>
              {isCollapsed ? (
                <Folder size={12} className="tree-folder-icon" />
              ) : (
                <FolderOpen size={12} className="tree-folder-icon" />
              )}
              <span className="tree-folder-label">{compactLabel}</span>
              <span className="tree-row-stats">
                {node.additions > 0 && (
                  <span className="stat-add">+{node.additions}</span>
                )}
                {node.deletions > 0 && (
                  <span className="stat-del">−{node.deletions}</span>
                )}
                {!allViewed && <span className="unviewed-dot" />}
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
      const ft = getFileTypeBadge(node.name);

      return (
        <div
          key={file.id}
          role="treeitem"
          aria-selected={isActive}
          tabIndex={0}
          className={`tree-file-row ${isActive ? 'active' : ''} ${isViewed ? 'viewed' : ''}`}
          style={{ paddingLeft: padLeft }}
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
          <span className={`ft-badge ${ft.cls}`}>{ft.label}</span>
          <span className="tree-file-name">{node.name}</span>

          <span className="tree-row-right">
            {isChangedSinceViewed && (
              <span className="changed-dot" title="审后有新改动" />
            )}
            {noteCount > 0 && (
              <span className="tree-comment-pill" title={`${noteCount} 条备注`}>
                {noteCount}
              </span>
            )}
            <span className="tree-file-deltas">
              {file.additions > 0 && (
                <span className="stat-add">+{file.additions}</span>
              )}
              {file.deletions > 0 && (
                <span className="stat-del">−{file.deletions}</span>
              )}
            </span>
            <span className={`tree-status-char status-${file.status}`}>
              {STATUS_LETTER[file.status]}
            </span>
            <button
              type="button"
              className={`tree-viewed-btn ${isViewed ? 'checked' : ''}`}
              disabled={mutationsDisabled}
              title={isViewed ? '已阅（点击取消）' : '标记已阅 (V)'}
              onClick={(e) => {
                e.stopPropagation();
                onToggleViewed(file);
              }}
              data-testid={`sidebar-viewed-${file.id}`}
            >
              {isViewed ? <Check size={10} /> : <span className="unviewed-dot" />}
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
    const add = files.reduce((s, f) => s + f.additions, 0);
    const del = files.reduce((s, f) => s + f.deletions, 0);

    return (
      <div key={`${repoId}:${cat}`} className="tree-category-block">
        <button
          type="button"
          className="tree-category-header"
          onClick={() => toggleCategory(repoId, cat)}
          data-testid={`cat-toggle-${repoId}-${cat}`}
        >
          <span className="tree-cat-left">
            {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            {icon}
            <span>{label}</span>
          </span>
          <span className="tree-cat-right">
            <span className="tree-cat-progress">
              {viewedCount}/{files.length}
            </span>
            {add > 0 && <span className="stat-add">+{add}</span>}
            {del > 0 && <span className="stat-del">−{del}</span>}
          </span>
        </button>
        {!collapsed && renderTreeNodes(nodes, 1)}
      </div>
    );
  };

  const totalFiles = summary?.totalFiles ?? 0;
  const viewedFiles = summary?.viewedFiles ?? 0;
  const hasSearch = searchQuery.trim().length > 0;

  return (
    <aside className="sidebar" data-testid="sidebar">
      <div className="sidebar-top">
        <div className="sidebar-scope-row">
          <div className="mini-segmented full" role="group" aria-label="Diff 范围">
            <button
              type="button"
              className={`mini-seg-btn ${scope === 'branch' ? 'active' : ''}`}
              onClick={() => onChangeScope('branch')}
              data-testid="scope-branch-btn"
            >
              对比基线全量
            </button>
            <button
              type="button"
              className={`mini-seg-btn ${scope === 'uncommitted' ? 'active' : ''}`}
              onClick={() => onChangeScope('uncommitted')}
              data-testid="scope-uncommitted-btn"
            >
              仅未提交
            </button>
          </div>
        </div>

        <div className="sidebar-toolbar-row">
          <span className="changes-counter" data-testid="viewed-progress">
            Changes <strong>{viewedFiles}/{totalFiles}</strong>
          </span>

          <div className="sidebar-toolbar-icons">
            <button
              type="button"
              className={`micro-icon-btn ${onlyUnviewed ? 'active' : ''}`}
              onClick={onToggleOnlyUnviewed}
              title={onlyUnviewed ? '显示全部文件（含已阅）' : '隐藏已阅文件'}
              aria-pressed={onlyUnviewed}
              data-testid="filter-unviewed-btn"
            >
              {onlyUnviewed ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>

            <div className="popover-anchor" ref={listMenuRef}>
              <button
                type="button"
                className={`micro-icon-btn ${listMenuOpen ? 'active' : ''}`}
                onClick={() => setListMenuOpen((v) => !v)}
                title="列表选项 (List options)"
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
                  {streamMode === 'all' && (
                    <>
                      <button
                        type="button"
                        className="menu-item"
                        onClick={handleCollapseAllFolders}
                      >
                        <span>折叠全部目录</span>
                      </button>
                      <button
                        type="button"
                        className="menu-item"
                        onClick={handleExpandAllFolders}
                      >
                        <span>展开全部目录</span>
                      </button>
                      <div className="popover-divider" />
                    </>
                  )}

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
                    <span>滚动自动标已阅</span>
                    {listOptions.autoMarkViewed && (
                      <Check size={13} className="accent-icon" />
                    )}
                  </button>

                  {streamMode === 'all' && (
                    <>
                      <div className="popover-divider" />
                      <div className="menu-section-label">分组方式</div>
                      {(
                        [
                          ['kind', '按类型 (Code / Tests / Generated)'],
                          ['tree', '仅目录树'],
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

        <div className="sidebar-search-wrap">
          <Search size={12} className="search-icon" />
          <input
            type="text"
            className="sidebar-search-input"
            placeholder="Search..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            data-testid="sidebar-search-input"
          />
          {searchQuery && (
            <button
              type="button"
              className="search-clear-btn"
              onClick={() => setSearchQuery('')}
              aria-label="清除搜索"
            >
              <X size={11} />
            </button>
          )}
        </div>
      </div>

      <div className="sidebar-scroll" role="tree" aria-label={streamMode === 'guide' ? '导读章节大纲' : '变更文件树'}>
        {streamMode === 'guide' ? (
          !guideOutline ? (
            <div className="guide-sidebar-empty" data-testid="guide-sidebar-empty">
              <BookOpen size={18} className="muted-icon" />
              <p>当前范围尚无导读</p>
              <span>
                {orcaAvailable
                  ? '可在右侧一键通知 Orca 会话生成，或先浏览全量文件树。'
                  : '可在右侧复制导读生成提示词粘贴给 Coding Agent，或先浏览全量文件树。'}
              </span>
              <button
                type="button"
                className="btn btn-xs"
                onClick={onSwitchToAllChanges}
              >
                切换到 All changes
              </button>
            </div>
          ) : (
            <div className="guide-outline" data-testid="guide-sidebar-outline">
              {guideOutline.chapters.map(({ section, totalLive, viewedCount, visibleItems }) => {
                if (hasSearch && visibleItems.length === 0) return null;
                if (onlyUnviewed && visibleItems.length === 0 && totalLive > 0) return null;

                const isCollapsed = hasSearch
                  ? false
                  : Boolean(collapsedChapters[section.id]);

                return (
                  <div
                    key={section.id}
                    className="guide-chapter-outline-group"
                    data-testid={`guide-outline-chapter-${section.id}`}
                  >
                    <div className="guide-chapter-outline-header">
                      <button
                        type="button"
                        className="guide-chapter-toggle-btn"
                        onClick={() => onToggleChapterCollapse(section.id)}
                        aria-expanded={!isCollapsed}
                        title={isCollapsed ? '展开章节' : '折叠章节'}
                      >
                        {isCollapsed ? (
                          <ChevronRight size={12} />
                        ) : (
                          <ChevronDown size={12} />
                        )}
                      </button>
                      <button
                        type="button"
                        className="guide-chapter-jump-btn"
                        onClick={() => onJumpToChapter(section.id)}
                        title={`${formatChapterNum(section.index)} · ${section.title}`}
                        data-testid={`guide-outline-jump-${section.id}`}
                      >
                        <span className="guide-chapter-num">
                          {formatChapterNum(section.index)}
                        </span>
                        <span className="guide-chapter-title">{section.title}</span>
                        <span className="guide-chapter-progress">
                          {viewedCount}/{totalLive}
                        </span>
                      </button>
                    </div>

                    {!isCollapsed && (
                      <div className="guide-chapter-outline-files">
                        {visibleItems.length === 0 ? (
                          <div className="sidebar-empty-hint">
                            {totalLive === 0 ? '本章文件均已撤回' : '全部已阅'}
                          </div>
                        ) : (
                          visibleItems.map(({ file, drift }) =>
                            renderGuideFileRow(file, drift),
                          )
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {guideOutline.unplacedLive.length > 0 &&
                (!hasSearch || guideOutline.unplacedVisible.length > 0) &&
                (!onlyUnviewed || guideOutline.unplacedVisible.length > 0) && (
                  <div
                    className="guide-chapter-outline-group trailing"
                    data-testid="guide-outline-unplaced"
                  >
                    <div className="guide-chapter-outline-header">
                      <button
                        type="button"
                        className="guide-chapter-toggle-btn"
                        onClick={() => setUnplacedCollapsed((v) => !v)}
                        aria-expanded={!unplacedCollapsed}
                      >
                        {unplacedCollapsed && !hasSearch ? (
                          <ChevronRight size={12} />
                        ) : (
                          <ChevronDown size={12} />
                        )}
                      </button>
                      <button
                        type="button"
                        className="guide-chapter-jump-btn"
                        onClick={() => onJumpToChapter('__unplaced__')}
                      >
                        <FileCog size={12} className="muted-icon" />
                        <span className="guide-chapter-title">其它未归章文件</span>
                        <span className="guide-chapter-progress">
                          {guideOutline.unplacedViewed}/{guideOutline.unplacedLive.length}
                        </span>
                      </button>
                    </div>
                    {(!unplacedCollapsed || hasSearch) && (
                      <div className="guide-chapter-outline-files">
                        {guideOutline.unplacedVisible.map(({ file, drift }) =>
                          renderGuideFileRow(file, drift),
                        )}
                      </div>
                    )}
                  </div>
                )}

              {guideOutline.addedLive.length > 0 &&
                (!hasSearch || guideOutline.addedVisible.length > 0) &&
                (!onlyUnviewed || guideOutline.addedVisible.length > 0) && (
                  <div
                    className="guide-chapter-outline-group trailing added"
                    data-testid="guide-outline-added"
                  >
                    <div className="guide-chapter-outline-header">
                      <button
                        type="button"
                        className="guide-chapter-toggle-btn"
                        onClick={() => setAddedCollapsed((v) => !v)}
                        aria-expanded={!addedCollapsed}
                      >
                        {addedCollapsed && !hasSearch ? (
                          <ChevronRight size={12} />
                        ) : (
                          <ChevronDown size={12} />
                        )}
                      </button>
                      <button
                        type="button"
                        className="guide-chapter-jump-btn"
                        onClick={() => onJumpToChapter('__added__')}
                      >
                        <Sparkles size={12} className="warning-icon" />
                        <span className="guide-chapter-title">导读后新增变更</span>
                        <span className="guide-chapter-progress">
                          {guideOutline.addedViewed}/{guideOutline.addedLive.length}
                        </span>
                      </button>
                    </div>
                    {(!addedCollapsed || hasSearch) && (
                      <div className="guide-chapter-outline-files">
                        {guideOutline.addedVisible.map((file) =>
                          renderGuideFileRow(file),
                        )}
                      </div>
                    )}
                  </div>
                )}
            </div>
          )
        ) : topology.mode === 'single-repo' && repoTrees[0] ? (
          <>
            <div className="single-repo-branch-bar">
              <GitBranch size={11} className="muted-icon" />
              <span className="mono-truncate">{repoTrees[0].repo.currentBranch}</span>
              {repoTrees[0].repo.baseRef && (
                <span className="muted-text">← {repoTrees[0].repo.baseRef}</span>
              )}
            </div>
            {listOptions.groupBy === 'tree' ? (
              renderTreeNodes(repoTrees[0].flatTree, 0)
            ) : (
              <>
                {renderCategorySection(
                  repoTrees[0].repo.id,
                  'code',
                  'Code',
                  <Code2 size={12} className="muted-icon" />,
                  repoTrees[0].categoryTrees.code.files,
                  repoTrees[0].categoryTrees.code.nodes,
                )}
                {renderCategorySection(
                  repoTrees[0].repo.id,
                  'test',
                  'Tests',
                  <FlaskConical size={12} className="muted-icon" />,
                  repoTrees[0].categoryTrees.test.files,
                  repoTrees[0].categoryTrees.test.nodes,
                )}
                {renderCategorySection(
                  repoTrees[0].repo.id,
                  'generated',
                  'Generated',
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
                <div key={repo.id} className="repo-tree-section">
                  <button
                    type="button"
                    className="repo-tree-header"
                    onClick={() =>
                      setCollapsedRepos((prev) => ({
                        ...prev,
                        [repo.id]: !prev[repo.id],
                      }))
                    }
                    data-testid={`sidebar-repo-${repo.id}`}
                  >
                    <span className="repo-tree-title">
                      {isCollapsed ? (
                        <ChevronRight size={13} />
                      ) : (
                        <ChevronDown size={13} />
                      )}
                      <span className="repo-tree-name">{repo.displayName}</span>
                      <span className="chip-subtle">{repo.totalChangedFiles}</span>
                    </span>
                    <span className="repo-tree-deltas">
                      {repo.additions > 0 && (
                        <span className="stat-add">+{repo.additions}</span>
                      )}
                      {repo.deletions > 0 && (
                        <span className="stat-del">−{repo.deletions}</span>
                      )}
                    </span>
                  </button>

                  {!isCollapsed && (
                    <>
                      <div className="repo-tree-meta">
                        <span className="mono-truncate">
                          {repo.currentBranch}
                          {repo.baseRef ? ` ← ${repo.baseRef}` : ''}
                        </span>
                        {repo.committedCount > 0 && (
                          <span className="chip-accent">{repo.committedCount}c</span>
                        )}
                        {repo.uncommittedCount > 0 && (
                          <span className="chip-amber">{repo.uncommittedCount} 未提交</span>
                        )}
                      </div>

                      {filtered.length === 0 ? (
                        <div className="sidebar-empty-hint">
                          {searchQuery ? '无匹配文件' : '全部已阅'}
                        </div>
                      ) : listOptions.groupBy === 'tree' ? (
                        renderTreeNodes(flatTree, 0)
                      ) : (
                        <>
                          {renderCategorySection(
                            repo.id,
                            'code',
                            'Code',
                            <Code2 size={12} className="muted-icon" />,
                            categoryTrees.code.files,
                            categoryTrees.code.nodes,
                          )}
                          {renderCategorySection(
                            repo.id,
                            'test',
                            'Tests',
                            <FlaskConical size={12} className="muted-icon" />,
                            categoryTrees.test.files,
                            categoryTrees.test.nodes,
                          )}
                          {renderCategorySection(
                            repo.id,
                            'generated',
                            'Generated',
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
              <div className="zero-repos-block">
                <button
                  type="button"
                  className="tree-category-header"
                  onClick={() => setZeroReposOpen((v) => !v)}
                  data-testid="zero-repos-toggle"
                >
                  <span className="tree-cat-left">
                    {zeroReposOpen ? (
                      <ChevronDown size={12} />
                    ) : (
                      <ChevronRight size={12} />
                    )}
                    <span>无改动仓库 ({zeroRepos.length})</span>
                  </span>
                </button>
                {zeroReposOpen &&
                  zeroRepos.map((repo) => (
                    <div key={repo.id} className="zero-repo-row">
                      <span>{repo.displayName}</span>
                      <span className="zero-repo-branch">{repo.currentBranch}</span>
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
