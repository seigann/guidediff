// @vitest-environment jsdom

import { act, type ComponentProps, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CommitFileSummary,
  CommitSummary,
  DiffFileSummary,
  RepoCommitHistory,
  WorkspaceReviewResponse,
} from '../src/shared/types.js';
import { commitFileId } from '../src/shared/types.js';
import { CommitTreeList } from '../src/web/components/sidebar/CommitTreeList.js';
import i18n from '../src/web/i18n.js';
import { commitTreeRowState, findBranchFile } from '../src/web/store/commitPreview.js';
import { useReviewStore } from '../src/web/store/reviewStore.js';

const ws = '/workspace/review';
const shaA = 'a'.repeat(40);
const shaB = 'b'.repeat(40);
const shaC = 'c'.repeat(40);

function commit(sha: string): CommitSummary {
  return {
    sha,
    repoId: 'repo',
    subject: sha[0],
    committedAtMs: 0,
    files: [],
    filesTruncated: false,
  };
}

function file(overrides: Partial<DiffFileSummary> = {}): DiffFileSummary {
  return {
    id: 'repo:file.txt',
    repoId: 'repo',
    repoName: 'repo',
    path: 'file.txt',
    prefixedPath: 'file.txt',
    status: 'modified',
    category: 'code',
    additions: 1,
    deletions: 1,
    isBinary: false,
    fingerprint: 'fingerprint',
    patchLoaded: true,
    viewedStatus: 'viewed',
    ...overrides,
  };
}

function detail(sha: string) {
  return { ...commit(sha), body: '', files: [file({ id: commitFileId('repo', sha, 'file.txt') })] };
}

function review(
  scope: 'branch' | 'uncommitted',
  files: DiffFileSummary[],
): WorkspaceReviewResponse {
  return {
    workspaceRoot: ws,
    workspace: {
      rootPath: ws,
      mode: 'single-repo',
      displayName: 'Demo',
      source: 'single-git',
      members: [],
    },
    scope,
    generatedAt: '',
    orcaAvailable: false,
    guide: null,
    comments: [],
    repos: [
      {
        id: 'repo',
        displayName: 'repo',
        relativePath: '',
        checkoutPath: ws,
        currentBranch: 'feature',
        mergeBase: null,
        baseRef: 'main',
        committedCount: 1,
        uncommittedCount: 0,
        additions: 1,
        deletions: 1,
        totalChangedFiles: files.length,
        files,
      },
    ],
    summary: {
      totalFiles: files.length,
      viewedFiles: 0,
      changedSinceViewedFiles: 0,
      totalAdditions: 1,
      totalDeletions: 1,
      activeRepoCount: 1,
      zeroChangeRepoCount: 0,
    },
  };
}

function history(commits: CommitSummary[], truncated = false) {
  const repo: RepoCommitHistory = {
    repoId: 'repo',
    repoName: 'repo',
    headOid: shaC,
    baseRef: 'main',
    mergeBase: 'd'.repeat(40),
    baseStatus: 'available',
    mergedIntoBase: false,
    truncated,
    incomplete: false,
    commits,
  };
  return { repos: [repo], truncated, incomplete: false };
}

function deferred() {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let treeRoot: Root | undefined;

async function updateCommitTree(props: Partial<ComponentProps<typeof CommitTreeList>> = {}) {
  await act(async () => {
    treeRoot?.render(
      createElement(CommitTreeList, {
        topology: review('branch', []).workspace,
        query: '',
        onSelectWipFile: vi.fn(),
        ...props,
      }),
    );
  });
}

async function renderCommitTree(props?: Partial<ComponentProps<typeof CommitTreeList>>) {
  const container = document.createElement('div');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  treeRoot = createRoot(container);
  await updateCommitTree(props);
  return container;
}

function fileRows(list: Element) {
  return [...list.querySelectorAll('.commit-tree-file')].map((row) => row.getAttribute('title'));
}

function categories(list: Element) {
  return [...list.querySelectorAll<HTMLButtonElement>('.commit-tree-category')];
}

beforeEach(() => {
  useReviewStore.getState().resetStore({ wsPath: ws });
});
afterEach(async () => {
  if (treeRoot) {
    await act(async () => treeRoot?.unmount());
    treeRoot = undefined;
  }
  useReviewStore.getState().resetStore();
  vi.unstubAllGlobals();
});

describe('commit preview state', () => {
  it('groups commit files in canvas order and restores the focus marker when a group reopens', async () => {
    await i18n.changeLanguage('en');
    const paths = ['a.spec.ts', 'pnpm-lock.yaml', 'z.ts', 'src/second.ts'];
    const summaries: CommitFileSummary[] = paths.map((path) => ({ path, status: 'added' }));
    const historical = { ...commit(shaA), files: summaries };
    const pure = { ...commit(shaB), files: summaries.slice(2) };
    const generatedId = commitFileId('repo', shaA, paths[1]);
    const request = vi.fn(async () =>
      Response.json({
        ...detail(shaA),
        files: summaries.map(({ path }, index) =>
          file({
            id: commitFileId('repo', shaA, path),
            path,
            category: (['test', 'generated', 'code', 'code'] as const)[index],
          }),
        ),
      }),
    );
    vi.stubGlobal('fetch', request);
    useReviewStore.setState({ commitHistory: history([historical, pure]) });
    const tree = await renderCommitTree();
    const [, mixedRow, pureRow] = tree.querySelectorAll('.commit-tree-item');
    const expand = (row: Element) =>
      row.querySelector<HTMLButtonElement>('.commit-tree-expander')!.click();
    await act(async () => {
      expand(pureRow);
      expand(mixedRow);
    });
    expect(categories(pureRow)).toEqual([]);
    expect(fileRows(pureRow)).toEqual(paths.slice(2));
    expect(
      categories(mixedRow).map((row) => [row.textContent, row.getAttribute('aria-expanded')]),
    ).toEqual([
      ['Code · 2', 'true'],
      ['Tests · 1', 'true'],
      ['Generated · 1', 'false'],
    ]);
    expect(fileRows(mixedRow)).toEqual([paths[2], paths[3], paths[0]]);
    expect(request).not.toHaveBeenCalled();

    await act(async () => mixedRow.querySelector<HTMLButtonElement>('.commit-tree-title')!.click());
    const preview = useReviewStore.getState().commitPreview!;
    expect(preview.activeFileId).toBe(commitFileId('repo', shaA, paths[2]));
    expect(preview.collapsedCards[generatedId]).toBeUndefined();
    const generated = categories(mixedRow)[2];
    await act(async () => generated.click());
    expect(useReviewStore.getState().commitPreview).toBe(preview);
    expect(fileRows(mixedRow)).toEqual(preview.detail?.files.map((entry) => entry.path));
    await act(async () =>
      mixedRow.querySelector<HTMLButtonElement>('[title="pnpm-lock.yaml"]')!.click(),
    );
    expect(useReviewStore.getState().commitPreview?.collapsedCards[generatedId]).toBe(false);
    expect(tree.querySelector('.is-focused')?.getAttribute('title')).toBe(paths[1]);
    await act(async () => generated.click());
    expect(tree.querySelectorAll('.is-focused')).toHaveLength(0);
    await act(async () => generated.click());
    expect(tree.querySelectorAll('.is-focused')).toHaveLength(1);
    expect(tree.querySelector('.is-focused')?.getAttribute('title')).toBe(paths[1]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('reveals a generated search match inside a collapsed commit and task group', async () => {
    await i18n.changeLanguage('zh-CN');
    const historical = {
      ...commit(shaA),
      subject: 'ABC-123: update dependencies',
      files: [{ path: 'pnpm-lock.yaml', status: 'modified' as const }],
    };
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    useReviewStore.setState({ commitHistory: history([historical]) });
    const tree = await renderCommitTree({ groupByTaskId: true });
    const task = tree.querySelector<HTMLButtonElement>('.commit-task-group-header')!;
    await act(async () => task.click());
    await updateCommitTree({ query: 'pnpm-lock', groupByTaskId: true });
    expect(categories(tree).map((row) => row.textContent)).toEqual(['生成文件 · 1']);
    expect(fileRows(tree)).toEqual(['pnpm-lock.yaml']);
    await act(async () => categories(tree)[0].click());
    expect(fileRows(tree)).toEqual([]);
    await updateCommitTree({ groupByTaskId: true });
    expect(task.getAttribute('aria-expanded')).toBe('false');
    await updateCommitTree({ query: 'pnpm-lock', groupByTaskId: true });
    expect(fileRows(tree)).toEqual(['pnpm-lock.yaml']);
    expect(request).not.toHaveBeenCalled();
  });

  it('groups multi-repo WIP files within their own repository', async () => {
    const repoFile = file({ path: 'src/index.ts' });
    const testFile = file({ id: 'repo:spec', path: 'src/index.spec.ts', category: 'test' });
    const otherFile = file({ id: 'other:file', repoId: 'other', path: 'src/other.ts' });
    const data = review('uncommitted', [testFile, repoFile]);
    const topology = {
      ...data.workspace,
      mode: 'multi-repo' as const,
      members: ['repo', 'other'].map((id) => ({
        id,
        displayName: id,
        checkoutPath: ws,
        relativePath: id,
      })),
    };
    useReviewStore.getState().resetStore({ wsPath: ws, scope: 'uncommitted' });
    useReviewStore.setState({
      review: {
        ...data,
        workspace: topology,
        repos: [...data.repos, { ...data.repos[0], id: 'other', files: [otherFile] }],
      },
    });
    const tree = await renderCommitTree({ topology });
    const lists = tree.querySelectorAll('.commit-tree-files');
    expect(lists).toHaveLength(2);
    expect(fileRows(lists[0])).toEqual([repoFile.path, testFile.path]);
    expect(categories(lists[0])).toHaveLength(2);
    expect(fileRows(lists[1])).toEqual([otherFile.path]);
    expect(categories(lists[1])).toEqual([]);
  });

  it('keeps expansion, active selection and the file marker independent', () => {
    const id = commitFileId('repo', shaA, 'file.txt');
    expect(commitTreeRowState(false, true, id)).toEqual({ open: true, focusedFileId: null });
    expect(commitTreeRowState(true, false, id)).toEqual({ open: false, focusedFileId: null });
    expect(commitTreeRowState(true, true, id)).toEqual({ open: true, focusedFileId: id });
    expect(commitTreeRowState(false, undefined, id)).toEqual({ open: false, focusedFileId: null });
    expect(commitTreeRowState(true, undefined, id)).toEqual({ open: true, focusedFileId: id });
  });

  it('toggles the active commit from either header line without restarting its request', async () => {
    const pending = deferred();
    const request = vi.fn(() => pending.promise);
    vi.stubGlobal('fetch', request);
    useReviewStore.setState({ commitHistory: history([commit(shaA)]) });
    const tree = await renderCommitTree();
    const row = tree.querySelector('.commit-tree-item:last-child')!;
    const title = row.querySelector<HTMLElement>('.commit-tree-subject')!;
    const meta = row.querySelector<HTMLElement>('.commit-tree-meta')!;

    await act(async () => meta.click());
    const loading = useReviewStore.getState().commitPreview;
    expect(loading).toMatchObject({ commit: { sha: shaA }, detail: null });
    expect(row.querySelector('.commit-tree-expander')?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => title.click());
    expect(useReviewStore.getState().commitPreview).toBe(loading);
    expect(row.querySelector('.commit-tree-expander')?.getAttribute('aria-expanded')).toBe('false');
    expect(request).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve(Response.json(detail(shaA))));
    const loaded = useReviewStore.getState().commitPreview;
    expect(loaded?.detail?.sha).toBe(shaA);
    request.mockClear();
    await act(async () => meta.click());
    expect(row.querySelector('.commit-tree-file')).not.toBeNull();
    await act(async () => title.click());
    expect(row.querySelector('.commit-tree-file')).toBeNull();
    expect(useReviewStore.getState().commitPreview).toBe(loaded);
    expect(request).not.toHaveBeenCalled();
  });

  it('toggles the active WIP from either header line without resetting the review', async () => {
    const data = review('uncommitted', [file()]);
    const request = vi.fn(async () => Response.json(data));
    vi.stubGlobal('fetch', request);
    useReviewStore.getState().resetStore({ wsPath: ws, scope: 'uncommitted' });
    useReviewStore.setState({ review: data, focusedFileId: file().id });
    const tree = await renderCommitTree();
    const row = tree.querySelector('.commit-tree-item')!;
    const before = useReviewStore.getState();
    expect(row.querySelector('.commit-tree-file')).not.toBeNull();

    await act(async () => row.querySelector<HTMLElement>('.commit-tree-subject')!.click());
    expect(row.querySelector('.commit-tree-file')).toBeNull();
    await act(async () => row.querySelector<HTMLElement>('.commit-tree-meta')!.click());
    expect(row.querySelector('.commit-tree-file')).not.toBeNull();
    expect(useReviewStore.getState()).toBe(before);
    expect(request).not.toHaveBeenCalled();

    await act(async () => useReviewStore.setState({ error: 'Review failed' }));
    await act(async () => row.querySelector<HTMLElement>('.commit-tree-meta')!.click());
    expect(request).toHaveBeenCalledTimes(1);
    expect(useReviewStore.getState().error).toBeNull();
  });

  it('retries a failed commit from its header and still reloads on explicit refresh', async () => {
    const request = vi.fn(async (url: string) => {
      if (url.startsWith('/api/commits?')) return Response.json(history([commit(shaA)]));
      if (url.startsWith('/api/review?')) return Response.json(review('uncommitted', []));
      return Response.json(detail(shaA));
    });
    request.mockResolvedValueOnce(new Response(null, { status: 500 }));
    vi.stubGlobal('fetch', request);
    useReviewStore.setState({ commitHistory: history([commit(shaA)]), commitListOpen: true });
    const tree = await renderCommitTree();
    const meta = tree.querySelector<HTMLElement>('.commit-tree-item:last-child .commit-tree-meta')!;

    await act(async () => meta.click());
    expect(useReviewStore.getState().commitPreview?.error).toBe(i18n.t('commits.detailError'));
    await act(async () => meta.click());
    expect(useReviewStore.getState().commitPreview).toMatchObject({
      detail: { sha: shaA },
      error: null,
    });
    expect(request).toHaveBeenCalledTimes(2);

    await act(async () => useReviewStore.getState().refreshCurrent());
    expect(request.mock.calls.filter(([url]) => url.startsWith('/api/commit-diff?'))).toHaveLength(
      3,
    );
  });

  it('ignores out-of-order details and file content, preserving the workbench state and caches', async () => {
    const first = deferred();
    const second = deferred();
    const content = deferred();
    const request = vi.fn((url: string) => {
      if (url.startsWith('/api/commit-file-content')) return content.promise;
      return url.includes(shaA) ? first.promise : second.promise;
    });
    vi.stubGlobal('fetch', request);
    const base = review('branch', [file()]);
    useReviewStore.setState({
      review: base,
      focusedFileId: 'repo:file.txt',
      openFileTabs: ['repo:file.txt'],
      collapsedCards: { 'repo:file.txt': true },
      fileContentCache: { 'repo:file.txt': { oldText: 'workbench' } },
    });
    const state = useReviewStore.getState();
    const a = state.activateCommit(commit(shaA));
    const b = state.activateCommit(commit(shaB));
    second.resolve(Response.json(detail(shaB)));
    await b;
    first.resolve(Response.json(detail(shaA)));
    await a;
    const preview = useReviewStore.getState().commitPreview;
    expect(preview?.detail?.sha).toBe(shaB);
    const active = detail(shaB).files[0];
    state.selectCommitFile(active.id, true);
    const load = state.loadCommitFileContent(active, 'old');
    state.exitCommits();
    content.resolve(Response.json({ available: true, lines: ['stale result'] }));
    await expect(load).rejects.toThrow();
    const after = useReviewStore.getState();
    expect(after).toMatchObject({
      scope: 'branch',
      review: base,
      commitPreview: null,
      openFileTabs: ['repo:file.txt'],
      focusedFileId: 'repo:file.txt',
      collapsedCards: { 'repo:file.txt': true },
      fileContentCache: { 'repo:file.txt': { oldText: 'workbench' } },
    });
    expect(after.review).toBe(base);
    expect(request.mock.calls.every(([url]) => url.startsWith('/api/commit-'))).toBe(true);
  });

  it('keeps history content isolated, and refuses to turn failed context loads into empty text', async () => {
    const request = vi.fn(async (url: string) => {
      if (url.startsWith('/api/commit-file-content'))
        return Response.json({ available: false, reason: 'limit' });
      return Response.json(detail(shaA));
    });
    vi.stubGlobal('fetch', request);
    const state = useReviewStore.getState();
    await state.activateCommit(commit(shaA));
    const changedFile = detail(shaA).files[0];
    await expect(state.loadCommitFileContent(changedFile, 'new')).rejects.toThrow('limit');
    await expect(state.loadCommitFileContent(changedFile, 'new')).rejects.toThrow();
    const current = useReviewStore.getState();
    expect(current.commitPreview?.contentErrors[`${changedFile.id}:new`]).toBeTruthy();
    expect(current.commitPreview?.fileContentCache).toEqual({});
    expect(current.fileContentCache).toEqual({});
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    'refreshes with WIP fallback and distinguishes a truncated window (%s)',
    async (truncated) => {
      const request = vi.fn(async (url: string) => {
        if (url.startsWith('/api/commits?'))
          return Response.json(history([commit(shaC)], truncated));
        if (url.startsWith('/api/review?')) return Response.json(review('uncommitted', [file()]));
        return Response.json(detail(shaA));
      });
      vi.stubGlobal('fetch', request);
      const state = useReviewStore.getState();
      await state.activateCommit(commit(shaA));
      useReviewStore.setState({ commitListOpen: true });
      await state.refreshCurrent();
      const current = useReviewStore.getState();
      expect(current).toMatchObject({
        commitPreview: null,
        scope: 'uncommitted',
        commitWipActive: true,
      });
      expect(current.toast?.text).toBe(
        i18n.t(truncated ? 'commits.outsideWindow' : 'commits.changedHistory'),
      );
    },
  );

  it('preserves an empty direct WIP and defaults to the latest commit when entering from branch', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith('/api/commits?')) return Response.json(history([commit(shaC)]));
        if (url.startsWith('/api/review?')) return Response.json(review('uncommitted', []));
        return Response.json(detail(shaC));
      }),
    );
    const state = useReviewStore.getState();
    state.resetStore({ wsPath: ws, scope: 'uncommitted' });
    await state.enterCommits();
    expect(useReviewStore.getState()).toMatchObject({ commitWipActive: true, commitPreview: null });
    state.resetStore({ wsPath: ws });
    await state.enterCommits();
    expect(useReviewStore.getState()).toMatchObject({
      scope: 'branch',
      commitWipActive: false,
      commitPreview: { commit: { sha: shaC } },
    });
  });

  it('jumps by exact repo and path or one rename, with no target on deletion or ambiguity', async () => {
    const source = file();
    const deleted = file({ status: 'deleted' });
    const otherRepo = file({ repoId: 'different' });
    const renamed = file({ status: 'renamed', oldPath: source.path, path: 'renamed.txt' });
    expect(findBranchFile([deleted, otherRepo], source)).toBeUndefined();
    expect(findBranchFile([renamed, otherRepo], source)).toBe(renamed);
    expect(findBranchFile([renamed, { ...renamed, path: 'ambiguous' }], source)).toBeUndefined();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(detail(shaA))),
    );
    const state = useReviewStore.getState();
    useReviewStore.setState({
      review: review('branch', [deleted]),
      jumpState: { nonce: 2, target: { kind: 'file', id: 'repo:unrelated' } },
      flashLineTarget: { fileId: 'repo:unrelated', nonce: 1, line: 42, side: 'new' },
    });
    await state.activateCommit(commit(shaA));
    await state.jumpFromCommit();
    expect(useReviewStore.getState()).toMatchObject({
      commitPreview: null,
      scope: 'branch',
      jumpState: { target: null },
      flashLineTarget: null,
      toast: { text: i18n.t('commits.noBranchFile') },
    });
  });
});
