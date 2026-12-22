import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { groupCommitsByTask } from '../../../shared/commitTaskGroup.js';
import {
  FILE_CATEGORY_ORDER,
  groupFilesByCategory,
  splitPathParts,
} from '../../../shared/fileTree.js';
import {
  type CommitFileSummary,
  type CommitSummary,
  commitFileId,
  type FileCategory,
  type WorkspaceTopology,
} from '../../../shared/types.js';
import { commitId, commitTreeRowState, orderedCommits } from '../../store/commitPreview.js';
import { useReviewStore } from '../../store/reviewStore.js';

const statusLetters = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  untracked: 'U',
};

const categoryLabels = {
  code: 'sidebar.categoryCode',
  test: 'sidebar.categoryTests',
  generated: 'sidebar.categoryGenerated',
} as const satisfies Record<FileCategory, string>;

interface TreeFile extends CommitFileSummary {
  id: string;
  category?: FileCategory;
}

export function CommitTreeList({
  topology,
  query,
  groupByTaskId = false,
  onSelectWipFile,
}: {
  topology: WorkspaceTopology;
  query: string;
  groupByTaskId?: boolean;
  onSelectWipFile: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const state = useReviewStore();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const filter = state.commitRepoFilter;
  const preview = state.commitPreview;
  const multi = topology.mode === 'multi-repo';
  const needle = query.trim().toLocaleLowerCase();
  const [searchExpansion, setSearchExpansion] = useState<{
    needle: string;
    rows: Record<string, boolean>;
  }>({ needle, rows: {} });
  if (searchExpansion.needle !== needle) setSearchExpansion({ needle, rows: {} });
  const matches = (text: string) => text.toLocaleLowerCase().includes(needle);
  const matchesGenerated = (
    files: ReadonlyArray<CommitFileSummary & { category?: FileCategory }>,
  ) => Boolean(needle && groupFilesByCategory(files).generated.some((file) => matches(file.path)));
  const expansion = (id: string, reveal: boolean) =>
    reveal ? (searchExpansion.rows[id] ?? true) : expanded[id];
  const setOpen = (id: string, open: boolean, reveal: boolean) => {
    if (reveal) setSearchExpansion((prev) => ({ needle, rows: { ...prev.rows, [id]: open } }));
    else setExpanded((prev) => ({ ...prev, [id]: open }));
  };
  const repoMatches = (id: string) => !filter || filter === id;
  const repos = state.commitHistory?.repos ?? [];
  const wip =
    state.review?.scope === 'uncommitted'
      ? state.review.repos.flatMap((repo) => repo.files)
      : state.commitWipFiles;
  const activeFileId = preview
    ? (preview.focusedFileId ?? preview.activeFileId)
    : (state.focusedFileId ?? state.activeFileId);

  const renderFileRows = (
    files: TreeFile[],
    focusedFileId: string | null,
    onSelect: (id: string) => void,
  ) =>
    files.map((file) => {
      const { baseName, dirPrefix } = splitPathParts(file.path);
      const parent = dirPrefix.split('/').filter(Boolean).at(-1);
      const focused = file.id === focusedFileId;
      return (
        <button
          type="button"
          key={file.id}
          title={file.path}
          className={`commit-tree-file ${focused ? 'is-focused' : ''}`}
          aria-current={focused ? 'location' : undefined}
          onClick={() => onSelect(file.id)}
        >
          <span className="commit-tree-filename">{baseName}</span>
          {parent && <span className="commit-tree-dir">{parent}</span>}
          <span className={`commit-tree-status status-${file.status}`}>
            {statusLetters[file.status]}
          </span>
        </button>
      );
    });

  const renderFiles = (
    id: string,
    files: TreeFile[],
    visible: (file: TreeFile) => boolean,
    focusedFileId: string | null,
    onSelect: (id: string) => void,
  ) => {
    const groups = groupFilesByCategory(files);
    const hasCategories = groups.test.length > 0 || groups.generated.length > 0;
    return (
      <div className="commit-tree-files">
        {!files.some(visible) && <div className="commit-tree-hint">{t('commits.noFiles')}</div>}
        {hasCategories
          ? FILE_CATEGORY_ORDER.map((category) => {
              const entries = groups[category].filter(visible);
              if (!entries.length) return null;
              const reveal =
                category === 'generated' &&
                Boolean(needle && entries.some((file) => matches(file.path)));
              const key = JSON.stringify([id, category]);
              const open = expansion(key, reveal) ?? category !== 'generated';
              return (
                <div key={category}>
                  <button
                    type="button"
                    className="commit-tree-category"
                    aria-expanded={open}
                    onClick={() => setOpen(key, !open, reveal)}
                  >
                    <ChevronRight size={10} aria-hidden="true" />
                    <span>
                      {t(categoryLabels[category])} · {entries.length}
                    </span>
                  </button>
                  {open && renderFileRows(entries, focusedFileId, onSelect)}
                </div>
              );
            })
          : renderFileRows(groups.code.filter(visible), focusedFileId, onSelect)}
      </div>
    );
  };

  const item = (
    id: string,
    subject: string,
    active: boolean,
    activate: () => void,
    render: (focusedFileId: string | null) => React.ReactNode,
    subtitle?: React.ReactNode,
    reveal = false,
  ) => {
    const { open, focusedFileId } = commitTreeRowState(active, expansion(id, reveal), activeFileId);
    const toggleExpanded = () => setOpen(id, !open, reveal);
    return (
      <div className={`commit-tree-item ${active ? 'is-active' : ''}`} key={id}>
        <div className="commit-tree-heading">
          <button
            type="button"
            className={`commit-tree-expander ${open ? 'is-open' : ''}`}
            aria-expanded={open}
            aria-label={t(open ? 'commits.collapse' : 'commits.expand', { subject })}
            onClick={toggleExpanded}
          >
            <ChevronRight size={14} />
          </button>
          <button
            type="button"
            className="commit-tree-title"
            aria-current={active ? 'true' : undefined}
            title={subject}
            onClick={() => {
              if (active) toggleExpanded();
              else {
                setOpen(id, true, false);
                if (reveal) setOpen(id, true, true);
              }
              activate();
            }}
          >
            <span className="commit-tree-title-row">
              <span className="commit-tree-subject">{subject}</span>
              {active && <span className="commit-tree-dot" aria-hidden="true" />}
            </span>
            {subtitle}
          </button>
        </div>
        {open && render(focusedFileId)}
      </div>
    );
  };

  const getRepoName = (commit: CommitSummary) =>
    repos.find((repo) => repo.repoId === commit.repoId)?.repoName ?? commit.repoId;
  const getFiles = (commit: CommitSummary) =>
    preview?.id === commitId(commit) && preview.detail ? preview.detail.files : commit.files;
  const commitsWithGeneratedMatches = new Set<string>();
  const visibleWip = wip.filter((file) => repoMatches(file.repoId));
  const wipMatches = (file: TreeFile) => matches(file.path);
  const matchesCommit = (commit: CommitSummary) =>
    matches(`${commit.subject} ${commit.sha} ${getRepoName(commit)}`);
  const commits = orderedCommits(state.commitHistory).filter(
    (commit) =>
      repoMatches(commit.repoId) &&
      (matchesCommit(commit) || getFiles(commit).some((file) => matches(file.path))),
  );
  for (const commit of commits) {
    if (matchesGenerated(getFiles(commit))) commitsWithGeneratedMatches.add(commitId(commit));
  }
  const grouping = groupByTaskId ? groupCommitsByTask(commits) : null;
  const dateFormat = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'short',
    timeStyle: 'short',
  });
  const selectWip = (fileId: string) => {
    if (state.commitWipActive && state.review?.scope === 'uncommitted') {
      onSelectWipFile(fileId);
      return;
    }
    state.activateWip();
    useReviewStore.getState().queueWipFile(fileId);
  };

  const renderCommit = (commit: CommitSummary) => {
    const id = commitId(commit);
    const active = preview?.id === id;
    const subjectMatches = matchesCommit(commit);
    return item(
      id,
      commit.subject || t('commits.untitled'),
      active,
      () => void state.activateCommit(commit),
      (focusedFileId) =>
        commit.shallowBoundary ? (
          <div className="commit-tree-hint">{t('commits.shallow')}</div>
        ) : (
          <>
            {renderFiles(
              id,
              getFiles(commit).map((file) => ({
                ...file,
                id: commitFileId(commit.repoId, commit.sha, file.path),
              })),
              (file) => subjectMatches || matches(file.path),
              focusedFileId,
              (fileId) => {
                if (active && preview.detail) state.selectCommitFile(fileId);
                else void state.activateCommit(commit, fileId);
              },
            )}
            {commit.filesTruncated && !(active && preview.detail) && (
              <div className="commit-tree-hint">{t('commits.moreFiles')}</div>
            )}
          </>
        ),
      <span className="commit-tree-meta">
        <span className="commit-tree-repo-label">{getRepoName(commit)}</span>
        <code>{commit.sha.slice(0, 7)}</code>
        <time title={new Date(commit.committedAtMs).toISOString()}>
          {dateFormat.format(commit.committedAtMs)}
        </time>
      </span>,
      commitsWithGeneratedMatches.has(id),
    );
  };

  return (
    <div className="commit-tree" data-testid="commit-tree">
      {multi && (
        <div className="commit-tree-filters" role="group" aria-label={t('commits.filterRepos')}>
          <button
            type="button"
            className="commit-tree-filter"
            aria-pressed={!filter}
            onClick={() => state.setCommitRepoFilter(null)}
          >
            {t('commits.allRepos')}
          </button>
          {topology.members.map((repo) => (
            <button
              key={repo.id}
              type="button"
              className="commit-tree-filter"
              aria-pressed={filter === repo.id}
              onClick={() => state.setCommitRepoFilter(filter === repo.id ? null : repo.id)}
            >
              {repo.displayName}
            </button>
          ))}
        </div>
      )}
      {item(
        'wip',
        t('commits.wip'),
        state.commitWipActive,
        state.activateWip,
        (focusedFileId) => {
          if (!multi || !visibleWip.some(wipMatches)) {
            return renderFiles('wip', visibleWip, wipMatches, focusedFileId, selectWip);
          }
          return topology.members.map((repo) => {
            const files = visibleWip.filter((file) => file.repoId === repo.id);
            if (!files.some(wipMatches)) return null;
            return (
              <div key={repo.id}>
                <div className="commit-tree-wip-repo" title={repo.displayName}>
                  {repo.displayName}
                </div>
                {renderFiles(
                  JSON.stringify(['wip', repo.id]),
                  files,
                  wipMatches,
                  focusedFileId,
                  selectWip,
                )}
              </div>
            );
          });
        },
        <span className="commit-tree-meta">
          {t('diffCanvas.filesCount', { count: wip.length })}
        </span>,
        matchesGenerated(visibleWip),
      )}
      {grouping?.hasTaskGroups
        ? grouping.groups.map(({ taskId, commits: groupCommits }) => {
            const key = taskId?.toLowerCase() ?? '';
            const id = `task:${key}`;
            const reveal = groupCommits.some((commit) =>
              commitsWithGeneratedMatches.has(commitId(commit)),
            );
            const open = expansion(id, reveal) ?? true;
            const label = taskId ?? t('commits.otherCommits');
            const repoCount = new Set(groupCommits.map((commit) => commit.repoId)).size;
            return (
              <div className="commit-task-group" key={key}>
                <button
                  type="button"
                  className="commit-task-group-header"
                  aria-expanded={open}
                  title={label}
                  onClick={() => setOpen(id, !open, reveal)}
                >
                  <ChevronRight size={12} aria-hidden="true" />
                  <span className={`commit-task-group-label ${taskId ? 'is-task-id' : ''}`}>
                    {label}
                  </span>
                  <span className="commit-task-group-count">
                    {repoCount > 1
                      ? t('commits.taskGroupStats', { repoCount, commitCount: groupCommits.length })
                      : groupCommits.length}
                  </span>
                </button>
                {open && (
                  <div className="commit-task-group-items">{groupCommits.map(renderCommit)}</div>
                )}
              </div>
            );
          })
        : commits.map(renderCommit)}
      {state.commitListLoading && (
        <p className="commit-tree-hint" role="status">
          {t('commits.loading')}
        </p>
      )}
      {state.commitListError && (
        <p className="commit-tree-hint" role="alert">
          {t('commits.listError')}
        </p>
      )}
      {state.commitHistory?.incomplete && (
        <p className="commit-tree-hint">{t('commits.incomplete')}</p>
      )}
      {state.commitHistory?.truncated && (
        <p className="commit-tree-hint">{t('commits.truncated')}</p>
      )}
      {repos.some((repo) => repoMatches(repo.repoId) && repo.baseStatus === 'unavailable') && (
        <p className="commit-tree-hint">{t('commits.noBase')}</p>
      )}
    </div>
  );
}
