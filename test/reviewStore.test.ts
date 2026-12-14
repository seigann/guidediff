import { beforeEach, describe, expect, it } from 'vitest';
import type {
  DiffFileSummary,
  ReviewComment,
  WorkspaceReviewResponse,
} from '../src/shared/types.js';
import {
  selectAllFiles,
  selectEffectiveWs,
  selectFileById,
  selectNavigableGuideChapterIds,
  selectOrderedVisibleFiles,
  useReviewStore,
} from '../src/web/store/reviewStore.js';

function makeFile(overrides: Partial<DiffFileSummary> = {}): DiffFileSummary {
  const path = overrides.path ?? 'src/a.ts';
  const repoId = overrides.repoId ?? 'demo';
  return {
    id: overrides.id ?? `${repoId}:${path}`,
    repoId,
    repoName: repoId,
    path,
    prefixedPath: path,
    status: 'modified',
    category: 'code',
    additions: 5,
    deletions: 2,
    isBinary: false,
    patchLoaded: true,
    fingerprint: 'fp-1',
    viewedStatus: 'unviewed',
    ...overrides,
  };
}

function makeReview(files: DiffFileSummary[]): WorkspaceReviewResponse {
  return {
    workspaceRoot: '/workspace/demo',
    workspace: {
      rootPath: '/workspace/demo',
      displayName: 'demo',
      mode: 'single-repo',
      source: 'single-git',
      members: [
        {
          id: 'demo',
          displayName: 'demo',
          path: '/workspace/demo',
        },
      ],
    },
    scope: 'branch',
    generatedAt: '2026-12-14T00:00:00.000Z',
    orcaAvailable: false,
    cliBin: 'guidediff',
    repos: [
      {
        id: 'demo',
        displayName: 'demo',
        path: '/workspace/demo',
        currentBranch: 'feat/demo',
        baseRef: 'main',
        committedCount: 1,
        uncommittedCount: 0,
        untrackedCount: 0,
        totalChangedFiles: files.length,
        additions: 10,
        deletions: 4,
        files,
      },
    ],
    comments: [],
    summary: {
      totalFiles: files.length,
      viewedFiles: files.filter((f) => f.viewedStatus === 'viewed').length,
      changedSinceViewedFiles: 0,
      totalAdditions: 10,
      totalDeletions: 4,
      activeRepoCount: 1,
      zeroChangeRepoCount: 0,
    },
    guide: {
      version: 1,
      workspaceRoot: '/workspace/demo',
      scope: 'branch',
      snapshotDigest: 'digest-1',
      title: 'Demo Guide',
      intent: 'Verify store actions',
      ownerSessionId: null,
      updatedAt: '2026-12-14T00:00:00.000Z',
      sections: [
        {
          id: 'ch-1',
          title: 'Chapter One',
          overview: 'Overview 1',
          files: [{ id: 'demo:src/a.ts', summary: 'File A', drift: 'fresh' }],
        },
        {
          id: 'ch-2',
          title: 'Chapter Two',
          overview: 'Overview 2',
          files: [{ id: 'demo:src/b.ts', summary: 'File B', drift: 'fresh' }],
        },
      ],
      unplacedFiles: [],
      addedFiles: [],
      isStale: false,
      modifiedCount: 0,
      removedCount: 0,
    },
  };
}

describe('Zustand reviewStore state transitions & selectors', () => {
  beforeEach(() => {
    useReviewStore.getState().resetStore({
      wsPath: '/workspace/demo',
      scope: 'branch',
      initialView: 'guide',
    });
  });

  it('manages focused file tabs, opening, selecting, and closing with fallback', () => {
    const store = useReviewStore.getState();
    store.openFocusedTab('demo:src/a.ts', false);
    store.openFocusedTab('demo:src/b.ts', false);
    expect(useReviewStore.getState().openFileTabs).toEqual(['demo:src/a.ts', 'demo:src/b.ts']);
    expect(useReviewStore.getState().focusedFileId).toBe('demo:src/b.ts');

    // Closing active tab falls back to previous tab
    useReviewStore.getState().closeFocusedTab('demo:src/b.ts');
    expect(useReviewStore.getState().openFileTabs).toEqual(['demo:src/a.ts']);
    expect(useReviewStore.getState().focusedFileId).toBe('demo:src/a.ts');

    // Closing last tab returns to stream mode (focusedFileId = null)
    useReviewStore.getState().closeFocusedTab('demo:src/a.ts');
    expect(useReviewStore.getState().openFileTabs).toEqual([]);
    expect(useReviewStore.getState().focusedFileId).toBeNull();
  });

  it('handles card collapse and undo stack cleanly', () => {
    const store = useReviewStore.getState();
    store.toggleCollapseCard('demo:src/a.ts');
    expect(useReviewStore.getState().collapsedCards['demo:src/a.ts']).toBe(true);
    expect(useReviewStore.getState().collapseUndoStack).toEqual(['demo:src/a.ts']);

    useReviewStore.getState().undoCollapseCard();
    expect(useReviewStore.getState().collapsedCards['demo:src/a.ts']).toBe(false);
    expect(useReviewStore.getState().collapseUndoStack).toEqual([]);
    expect(useReviewStore.getState().activeFileId).toBe('demo:src/a.ts');
  });

  it('switches chapters, expands chapter outline, and jumps to anchored comment line', () => {
    const fileA = makeFile({ path: 'src/a.ts' });
    const fileB = makeFile({ path: 'src/b.ts', viewedStatus: 'viewed' });
    const review = makeReview([fileA, fileB]);

    useReviewStore.setState({
      review,
      streamMode: 'guide',
      onlyUnviewed: true,
      activeChapterId: 'ch-1',
    });

    const allFiles = selectAllFiles(review);
    const fileById = selectFileById(allFiles);
    const chapterIds = selectNavigableGuideChapterIds(review, fileById);
    expect(chapterIds).toEqual(['ch-1', 'ch-2']);
    expect(selectEffectiveWs(useReviewStore.getState())).toBe('/workspace/demo');

    const visibleCh1 = selectOrderedVisibleFiles({
      review,
      streamMode: 'guide',
      guideReadingMode: 'chapter',
      navigableGuideChapterIds: chapterIds,
      activeChapterIndex: 0,
      fileById,
      allFiles,
      onlyUnviewed: true,
    });
    expect(visibleCh1.map((f) => f.id)).toEqual(['demo:src/a.ts']);

    // Jumping to a comment on a viewed file in ch-2 clears onlyUnviewed, activates ch-2, and flashes target line
    const comment: ReviewComment = {
      id: 'c-1',
      repoId: 'demo',
      repoName: 'demo',
      filePath: 'src/b.ts',
      prefixedPath: 'src/b.ts',
      scope: 'branch',
      side: 'new',
      startLine: 18,
      endLine: 20,
      body: '[question] Check edge case',
      createdAt: '2026-12-14T00:00:00.000Z',
      updatedAt: '2026-12-14T00:00:00.000Z',
    };
    useReviewStore.getState().jumpToComment(comment);

    const next = useReviewStore.getState();
    expect(next.onlyUnviewed).toBe(false);
    expect(next.activeChapterId).toBe('ch-2');
    expect(next.activeFileId).toBe('demo:src/b.ts');
    expect(next.collapsedCards['demo:src/b.ts']).toBe(false);
    expect(next.flashLineTarget).toMatchObject({
      fileId: 'demo:src/b.ts',
      side: 'new',
      line: 20,
    });
  });

  it('toggles layout panels and resets open tabs on workspace switch', () => {
    const store = useReviewStore.getState();
    store.openFocusedTab('demo:src/a.ts', false);
    store.toggleSidebar();
    store.toggleRightDrawer();
    expect(useReviewStore.getState().sidebarOpen).toBe(false);
    expect(useReviewStore.getState().rightDrawerOpen).toBe(true);

    useReviewStore.getState().selectWorkspace('/workspace/other');
    expect(useReviewStore.getState().wsPath).toBe('/workspace/other');
    expect(useReviewStore.getState().openFileTabs).toEqual([]);
    expect(useReviewStore.getState().focusedFileId).toBeNull();
  });
});
