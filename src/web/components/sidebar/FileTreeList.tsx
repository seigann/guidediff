import {
  ChevronDown,
  ChevronRight,
  Code2,
  FileCog,
  FileText,
  FlaskConical,
  Folder,
  FolderOpen,
  GitBranch,
} from 'lucide-react';
import type React from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type FileTreeNode, formatCompactFolderLabel } from '../../../shared/fileTree.js';
import type {
  DiffFileSummary,
  FileCategory,
  RepoDiffSummary,
  WorkspaceTopology,
} from '../../../shared/types.js';
import type { SidebarListOptions } from '../../preferences.js';

const STATUS_LETTER: Record<DiffFileSummary['status'], string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  untracked: 'A',
};

export interface RepoTreeEntry {
  repo: RepoDiffSummary;
  filtered: DiffFileSummary[];
  flatTree: FileTreeNode[];
  categoryTrees: Record<FileCategory, { files: DiffFileSummary[]; nodes: FileTreeNode[] }>;
}

interface FileTreeListProps {
  topology: WorkspaceTopology;
  repoTrees: RepoTreeEntry[];
  zeroRepos: RepoDiffSummary[];
  searchQuery: string;
  activeFileId: string | null;
  mutationsDisabled: boolean;
  listOptions: SidebarListOptions;
  commentCountByFile: Map<string, number>;
  collapsedFolders: Record<string, boolean>;
  onToggleFolder: (folderKey: string) => void;
  onSelectFile: (fileId: string) => void;
  onToggleViewed: (file: DiffFileSummary) => void;
}

export const FileTreeList: React.FC<FileTreeListProps> = ({
  topology,
  repoTrees,
  zeroRepos,
  searchQuery,
  activeFileId,
  mutationsDisabled,
  listOptions,
  commentCountByFile,
  collapsedFolders,
  onToggleFolder,
  onSelectFile,
  onToggleViewed,
}) => {
  const { t } = useTranslation();
  const [collapsedRepos, setCollapsedRepos] = useState<Record<string, boolean>>({});
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  const [zeroReposOpen, setZeroReposOpen] = useState(false);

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

  const renderTreeNodes = (nodes: FileTreeNode[], depth: number): React.ReactNode =>
    nodes.map((node) => {
      const rowStyle = { '--tree-indent': `min(${10 + depth * 12}px, 50%)` } as React.CSSProperties;

      if (node.kind === 'folder') {
        const isCollapsed = Boolean(collapsedFolders[node.key]);
        const compactLabel = formatCompactFolderLabel(node.label, Math.max(14, 24 - depth * 2));
        const allViewed = node.fileCount > 0 && node.viewedCount === node.fileCount;

        return (
          <div key={node.key}>
            <button
              type="button"
              className={`vs-tree-folder ${allViewed ? 'viewed' : ''}`}
              style={rowStyle}
              onClick={() => onToggleFolder(node.key)}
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
          style={rowStyle}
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
          <span className={`vs-tree-fname ${isChangedSinceViewed && !isViewed ? 'drifted' : ''}`}>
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
              title={isViewed ? t('sidebar.viewedClickUnmark') : t('sidebar.markViewedTitle')}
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

  const renderCategoriesForRepo = (
    repoId: string,
    categoryTrees: RepoTreeEntry['categoryTrees'],
  ) => (
    <>
      {renderCategorySection(
        repoId,
        'code',
        t('sidebar.categoryCode'),
        <Code2 size={12} className="muted-icon" />,
        categoryTrees.code.files,
        categoryTrees.code.nodes,
      )}
      {renderCategorySection(
        repoId,
        'test',
        t('sidebar.categoryTests'),
        <FlaskConical size={12} className="muted-icon" />,
        categoryTrees.test.files,
        categoryTrees.test.nodes,
      )}
      {renderCategorySection(
        repoId,
        'generated',
        t('sidebar.categoryGenerated'),
        <FileCog size={12} className="muted-icon" />,
        categoryTrees.generated.files,
        categoryTrees.generated.nodes,
      )}
    </>
  );

  if (topology.mode === 'single-repo' && repoTrees[0]) {
    const single = repoTrees[0];
    return (
      <>
        <div className="vs-branch-bar">
          <GitBranch size={11} className="muted-icon" />
          <span className="vs-branch-name">{single.repo.currentBranch}</span>
          {single.repo.baseRef && <span className="vs-branch-base">← {single.repo.baseRef}</span>}
        </div>
        {listOptions.groupBy === 'tree'
          ? renderTreeNodes(single.flatTree, 0)
          : renderCategoriesForRepo(single.repo.id, single.categoryTrees)}
      </>
    );
  }

  return (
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
              <span className="vs-tree-ch-label vs-repo-label">{repo.displayName}</span>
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
                    {searchQuery ? t('sidebar.noMatchingFiles') : t('sidebar.allViewedHint')}
                  </div>
                ) : listOptions.groupBy === 'tree' ? (
                  renderTreeNodes(flatTree, 0)
                ) : (
                  renderCategoriesForRepo(repo.id, categoryTrees)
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
  );
};
