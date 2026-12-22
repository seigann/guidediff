import { ListTree, X } from 'lucide-react';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  buildCompactedFileTree,
  collectFolderKeys,
  groupFilesByCategory,
  scoreFileSearch,
} from '../../../shared/fileTree.js';
import type {
  DiffFileSummary,
  DiffScope,
  ReconciledReviewGuide,
  RepoDiffSummary,
  ReviewComment,
  StreamMode,
  WorkspaceTopology,
} from '../../../shared/types.js';
import type { GuideReadingMode, SidebarListOptions } from '../../preferences.js';
import { ChapterList } from './ChapterList.js';
import { CommitTreeList } from './CommitTreeList.js';
import { FileTreeList, type RepoTreeEntry } from './FileTreeList.js';
import { ListOptionsPopover } from './ListOptionsPopover.js';

interface SidebarProps {
  resizeHandle: React.ReactNode;
  panelTabs?: React.ReactNode;
  topology: WorkspaceTopology;
  repos: RepoDiffSummary[];
  comments: ReviewComment[];
  commitsOpen: boolean;
  onEnterCommits: () => void;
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

export const Sidebar: React.FC<SidebarProps> = ({
  resizeHandle,
  panelTabs,
  topology,
  repos,
  comments,
  commitsOpen,
  onEnterCommits,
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
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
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

  const activeRepos = useMemo(() => repos.filter((r) => r.totalChangedFiles > 0), [repos]);
  const zeroRepos = useMemo(() => repos.filter((r) => r.totalChangedFiles === 0), [repos]);

  const repoTrees = useMemo<RepoTreeEntry[]>(() => {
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

  return (
    <aside className="vs-sidebar" data-testid="sidebar">
      {panelTabs}
      <div className="vs-sb-top">
        <div className="vs-scope-tabs" role="group" aria-label={t('sidebar.scopeAriaLabel')}>
          <button
            type="button"
            className={!commitsOpen ? 'active' : ''}
            onClick={() => onChangeScope('branch')}
            data-testid="scope-branch-btn"
          >
            {t('sidebar.scopeBranch')}
          </button>
          <button
            type="button"
            className={commitsOpen ? 'active' : ''}
            onClick={onEnterCommits}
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
              placeholder={t(
                commitsOpen ? 'commits.filterPlaceholder' : 'sidebar.filterPlaceholder',
              )}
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

          {commitsOpen ? (
            <button
              type="button"
              className={`vs-icon-btn vs-sb-more-btn ${listOptions.groupCommitsByTaskId ? 'active' : ''}`}
              title={t('commits.groupByTaskId')}
              aria-label={t('commits.groupByTaskId')}
              aria-pressed={listOptions.groupCommitsByTaskId}
              onClick={() =>
                onUpdateListOptions({ groupCommitsByTaskId: !listOptions.groupCommitsByTaskId })
              }
            >
              <ListTree size={14} aria-hidden="true" />
            </button>
          ) : (
            <ListOptionsPopover
              open={listMenuOpen}
              menuRef={listMenuRef}
              streamMode={streamMode}
              onlyUnviewed={onlyUnviewed}
              listOptions={listOptions}
              onToggleOpen={() => setListMenuOpen((v) => !v)}
              onClose={() => setListMenuOpen(false)}
              onToggleOnlyUnviewed={onToggleOnlyUnviewed}
              onUpdateListOptions={onUpdateListOptions}
              onCollapseAllFolders={() => {
                const next: Record<string, boolean> = {};
                for (const k of allFolderKeys) next[k] = true;
                setCollapsedFolders(next);
                setListMenuOpen(false);
              }}
              onExpandAllFolders={() => {
                setCollapsedFolders({});
                setListMenuOpen(false);
              }}
            />
          )}
        </div>
      </div>

      {commitsOpen ? (
        <CommitTreeList
          topology={topology}
          query={searchQuery}
          groupByTaskId={listOptions.groupCommitsByTaskId}
          onSelectWipFile={onSelectFile}
        />
      ) : (
        <div
          className="vs-tree"
          role="tree"
          aria-label={
            streamMode === 'guide' ? t('sidebar.guideOutlineAria') : t('sidebar.fileTreeAria')
          }
        >
          {streamMode === 'guide' ? (
            <ChapterList
              topology={topology}
              guide={guide}
              guideReadingMode={guideReadingMode}
              activeChapterId={activeChapterId}
              orcaAvailable={orcaAvailable}
              activeFileId={activeFileId}
              onlyUnviewed={onlyUnviewed}
              mutationsDisabled={mutationsDisabled}
              searchQuery={searchQuery}
              fileById={fileById}
              commentCountByFile={commentCountByFile}
              expandedTreeChapters={expandedTreeChapters}
              onSelectFile={onSelectFile}
              onSelectFileInGuide={onSelectFileInGuide}
              onClickGuideChapter={onClickGuideChapter}
              onToggleGuideChapterTree={onToggleGuideChapterTree}
              onSwitchToAllChanges={onSwitchToAllChanges}
              onToggleViewed={onToggleViewed}
            />
          ) : (
            <FileTreeList
              topology={topology}
              repoTrees={repoTrees}
              zeroRepos={zeroRepos}
              searchQuery={searchQuery}
              activeFileId={activeFileId}
              mutationsDisabled={mutationsDisabled}
              listOptions={listOptions}
              commentCountByFile={commentCountByFile}
              collapsedFolders={collapsedFolders}
              onToggleFolder={(folderKey) =>
                setCollapsedFolders((prev) => ({ ...prev, [folderKey]: !prev[folderKey] }))
              }
              onSelectFile={onSelectFile}
              onToggleViewed={onToggleViewed}
            />
          )}
        </div>
      )}
      {resizeHandle}
    </aside>
  );
};
