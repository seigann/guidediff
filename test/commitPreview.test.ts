import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CommitSummary,
  DiffFileSummary,
  RepoCommitHistory,
  WorkspaceReviewResponse,
} from '../src/shared/types.js';
import { commitFileId } from '../src/shared/types.js';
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

beforeEach(() => {
  useReviewStore.getState().resetStore({ wsPath: ws });
});
afterEach(() => {
  useReviewStore.getState().resetStore();
  vi.unstubAllGlobals();
});

describe('commit preview state', () => {
  it('keeps expansion, active selection and the file marker independent', () => {
    const id = commitFileId('repo', shaA, 'file.txt');
    expect(commitTreeRowState(false, true, id)).toEqual({ open: true, focusedFileId: null });
    expect(commitTreeRowState(true, false, id)).toEqual({ open: false, focusedFileId: null });
    expect(commitTreeRowState(true, true, id)).toEqual({ open: true, focusedFileId: id });
    expect(commitTreeRowState(false, undefined, id)).toEqual({ open: false, focusedFileId: null });
    expect(commitTreeRowState(true, undefined, id)).toEqual({ open: true, focusedFileId: id });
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
