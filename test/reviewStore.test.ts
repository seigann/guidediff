import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DiffFileSummary,
  ReviewComment,
  WorkspaceReviewResponse,
} from '../src/shared/types.js';
import i18n, { SUPPORTED_LOCALES } from '../src/web/i18n.js';
import {
  diffDraftKey,
  draftRangeKey,
  isDiffPinned,
  useDiffDraftStore,
} from '../src/web/store/diffDraftStore.js';
import { createDiffLoadQueue, shouldAutoLoadDiff } from '../src/web/store/diffLoadQueue.js';
import {
  makeDeliveryKey,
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

  afterEach(() => {
    vi.restoreAllMocks();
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

  it('tracks in-flight delivery lock per workspace+scope and skips duplicate concurrent sends', async () => {
    const fileA = makeFile({ path: 'src/a.ts' });
    const review = makeReview([fileA]);
    const deliveredComment: ReviewComment = {
      workspacePath: '/workspace/demo',
      id: 'c1',
      repoId: 'demo',
      repoName: 'demo',
      filePath: 'src/a.ts',
      prefixedPath: 'src/a.ts',
      scope: 'branch',
      side: 'new',
      startLine: 1,
      endLine: 1,
      body: 'Delivered note',
      createdAt: '2026-12-14T00:00:00.000Z',
      updatedAt: '2026-12-14T00:00:00.000Z',
      sentAt: '2026-12-14T00:01:00.000Z',
      sentTo: 'codex · worker',
    };
    review.comments = [{ ...deliveredComment, sentAt: undefined, sentTo: undefined }];
    useReviewStore.setState({ review, wsPath: '/workspace/demo', scope: 'branch' });

    let resolveFetch!: (value: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const deliverParams = {
      ws: '/workspace/demo',
      scope: 'branch' as const,
      target: {
        type: 'session' as const,
        orcaSessionId: 'orca_session_id:s1',
        label: 'codex · worker',
      },
      commentIds: ['c1'],
    };

    const p1 = useReviewStore.getState().deliverPendingComments(deliverParams);
    const key = makeDeliveryKey('/workspace/demo', 'branch');
    expect(useReviewStore.getState().deliveringKeys[key]).toBe(true);

    // Second concurrent call for the same workspace+scope must be skipped immediately
    const second = await useReviewStore.getState().deliverPendingComments(deliverParams);
    expect(second).toEqual({ ok: false, skipped: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    resolveFetch(
      new Response(
        JSON.stringify({
          ok: true,
          deliveredCount: 1,
          targetLabel: 'codex · worker',
          formattedMessage: 'formatted',
          comments: [deliveredComment],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const first = await p1;
    expect(first).toEqual({ ok: true, stale: false });
    expect(useReviewStore.getState().deliveringKeys[key]).toBeUndefined();
    expect(useReviewStore.getState().review?.comments).toEqual([deliveredComment]);
  });

  it('ignores late /api/deliver responses when the user has switched to another workspace', async () => {
    const fileA = makeFile({ path: 'src/a.ts' });
    const reviewA = makeReview([fileA]);
    useReviewStore.setState({ review: reviewA, wsPath: '/workspace/demo', scope: 'branch' });

    let resolveFetch!: (value: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const deliverPromise = useReviewStore.getState().deliverPendingComments({
      ws: '/workspace/demo',
      scope: 'branch',
      target: {
        type: 'session',
        orcaSessionId: 'orca_session_id:s1',
        label: 'codex · worker',
      },
      commentIds: ['c-a'],
    });

    // Switch to Workspace B before Workspace A's delivery resolves
    const wsBComment: ReviewComment = {
      id: 'c-b',
      repoId: 'other',
      repoName: 'other',
      filePath: 'src/b.ts',
      prefixedPath: 'src/b.ts',
      scope: 'branch',
      side: 'new',
      startLine: 5,
      endLine: 5,
      body: 'Workspace B comment',
      createdAt: '2026-12-14T00:00:00.000Z',
      updatedAt: '2026-12-14T00:00:00.000Z',
    };
    const reviewB: WorkspaceReviewResponse = {
      ...makeReview([makeFile({ repoId: 'other', path: 'src/b.ts' })]),
      workspaceRoot: '/workspace/other',
      workspace: {
        rootPath: '/workspace/other',
        displayName: 'other',
        mode: 'single-repo',
        source: 'single-git',
        members: [{ id: 'other', displayName: 'other', path: '/workspace/other' }],
      },
      comments: [wsBComment],
    };
    useReviewStore.setState({ review: reviewB, wsPath: '/workspace/other', scope: 'branch' });

    // Resolve Workspace A's stale delivery response
    resolveFetch(
      new Response(
        JSON.stringify({
          ok: true,
          deliveredCount: 1,
          targetLabel: 'codex · worker',
          formattedMessage: 'formatted',
          comments: [
            {
              ...wsBComment,
              id: 'c-a',
              repoId: 'demo',
              body: 'Stale Workspace A comment',
              sentAt: '2026-12-14T00:01:00.000Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await deliverPromise;
    expect(result).toEqual({ ok: true, stale: true });
    // Workspace B's comments must remain intact
    expect(useReviewStore.getState().review?.comments).toEqual([wsBComment]);
  });

  it('records terminal diffErrors on lazy diff failure and clears them on retry or scope change', async () => {
    const lazyFile = makeFile({
      path: 'src/large.ts',
      patchLoaded: false,
      lazyReason: 'large',
    });
    const review = makeReview([lazyFile]);
    useReviewStore.setState({ review, wsPath: '/workspace/demo', scope: 'branch' });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Disk read failed' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            fileId: lazyFile.id,
            repoId: lazyFile.repoId,
            path: lazyFile.path,
            fingerprint: lazyFile.fingerprint,
            isBinary: false,
            rawPatch: 'diff --git a/src/large.ts b/src/large.ts\n',
            patchLoaded: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    // 1. Failed load records terminal error in diffErrors (prevents infinite auto-retry)
    await useReviewStore.getState().loadLazyDiff(lazyFile);
    expect(useReviewStore.getState().diffErrors[lazyFile.id]).toBe('Disk read failed');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 2. Explicit retry clears error and populates patchLoaded
    await useReviewStore.getState().loadLazyDiff(lazyFile);
    expect(useReviewStore.getState().diffErrors[lazyFile.id]).toBeUndefined();
    const updated = selectAllFiles(useReviewStore.getState().review).find(
      (f) => f.id === lazyFile.id,
    );
    expect(updated?.patchLoaded).toBe(true);

    // 3. Scope change clears any remaining diffErrors
    useReviewStore.setState({ diffErrors: { [lazyFile.id]: 'Transient error' } });
    useReviewStore.getState().changeScope('uncommitted');
    expect(useReviewStore.getState().diffErrors).toEqual({});
  });
});

describe('windowed review diffs', () => {
  beforeEach(() => {
    useReviewStore.getState().resetStore({ wsPath: '/workspace/demo', scope: 'branch' });
    useDiffDraftStore.setState({ files: {} });
  });

  afterEach(() => vi.restoreAllMocks());

  it('isolates selections and unsaved new and editing forms by workspace, scope, fingerprint, side and range', () => {
    const file = makeFile();
    useReviewStore.setState({ review: makeReview([file]) });
    const drafts = useDiffDraftStore.getState();
    const key = diffDraftKey('/workspace/demo', 'branch', file);
    const newRange = { side: 'new' as const, startLine: 2, endLine: 3, isFileLevel: false };
    const oldRange = { ...newRange, side: 'old' as const };
    const composerKey = draftRangeKey(newRange);
    const editKey = draftRangeKey(oldRange, 'existing-id');
    drafts.select(key, newRange);
    drafts.setForm(key, composerKey, { body: 'new draft', tag: 'ask' });
    drafts.setForm(key, editKey, { body: 'editing', tag: 'must' });
    useReviewStore.getState().triggerFileComment(file.id);
    const state = useDiffDraftStore.getState();
    expect(state.files[key]).toMatchObject({
      selection: { startLine: 0, endLine: 0, isFileLevel: true },
      forms: {
        [composerKey]: { body: 'new draft', tag: 'ask' },
        [editKey]: { body: 'editing', tag: 'must' },
      },
    });
    expect(state.files[key].forms?.[draftRangeKey(oldRange)]).toBeUndefined();
    expect(state.files[key].forms?.[draftRangeKey({ ...newRange, startLine: 1 })]).toBeUndefined();
    for (const other of [
      diffDraftKey('/workspace/other', 'branch', file),
      diffDraftKey('/workspace/demo', 'uncommitted', file),
      diffDraftKey('/workspace/demo', 'branch', { ...file, fingerprint: 'fp-2' }),
      diffDraftKey('/workspace/demo', 'branch', { ...file, id: 'other' }),
    ]) {
      expect(state.files[other]).toBeUndefined();
      expect(isDiffPinned(state.files[other])).toBe(false);
    }
    expect(isDiffPinned(state.files[key])).toBe(true);
    drafts.finishNew(key, draftRangeKey({ side: 'new', startLine: 0, endLine: 0 }));
    drafts.finishNew(key, composerKey);
    expect(isDiffPinned(useDiffDraftStore.getState().files[key])).toBe(true);
    drafts.setForm(key, editKey, null);
    expect(isDiffPinned(useDiffDraftStore.getState().files[key])).toBe(false);
    drafts.pinExpanded(key);
    expect(isDiffPinned(useDiffDraftStore.getState().files[key])).toBe(true);
  });

  it.each(SUPPORTED_LOCALES)(
    'rejects /api/file-diff fingerprint mismatches before publishing the patch in %s',
    async (locale) => {
      const previousLanguage = i18n.language;
      await i18n.changeLanguage(locale);
      try {
        const file = makeFile({ patchLoaded: false, lazyReason: 'budget' });
        useReviewStore.setState({ review: makeReview([file]) });
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
          Response.json({
            fingerprint: 'new-fingerprint',
            rawPatch: 'new patch',
            patchLoaded: true,
          }),
        );
        await useReviewStore.getState().loadLazyDiff(file);
        const state = useReviewStore.getState();
        expect(state.review?.repos[0].files[0]).toBe(file);
        expect(state.diffErrors[file.id]).toBe(i18n.t('app.fileChangedOnDiskToast'));
      } finally {
        await i18n.changeLanguage(previousLanguage);
      }
    },
  );

  it('automatically loads only budget placeholders and limits outstanding requests to four', async () => {
    for (const reason of ['budget', 'large', 'generated', 'binary', undefined] as const) {
      const file = makeFile({ patchLoaded: false, lazyReason: reason });
      expect(shouldAutoLoadDiff(file, false)).toBe(reason === 'budget');
      expect(shouldAutoLoadDiff(file, true)).toBe(false);
      expect(shouldAutoLoadDiff({ ...file, patchLoaded: true }, false)).toBe(false);
    }
    const run = createDiffLoadQueue();
    const controllers = Array.from({ length: 7 }, () => new AbortController());
    const started: number[] = [];
    const settle: Array<() => void> = [];
    const work = controllers.map((controller, i) =>
      run(() => {
        started.push(i);
        return new Promise((resolve) => {
          settle[i] = resolve;
          controller.signal.addEventListener('abort', () => resolve(), { once: true });
        });
      }, controller.signal),
    );
    expect(started).toEqual([0, 1, 2, 3]);
    controllers[4].abort();
    controllers[0].abort();
    await work[0];
    await work[4];
    expect(started).toEqual([0, 1, 2, 3, 5]);
    settle[1]();
    await work[1];
    expect(started).toEqual([0, 1, 2, 3, 5, 6]);
    for (const i of [2, 3, 5, 6]) settle[i]();
    await Promise.all(work);
  });

  it('requires a current visible render for both stream and focused automatic Viewed actions', async () => {
    const stream = makeFile({ rawPatch: 'rendered stream diff' });
    const focused = makeFile({ path: 'src/focused.ts', rawPatch: 'rendered focused diff' });
    const shell = makeFile({ path: 'src/shell.ts', patchLoaded: false, lazyReason: 'budget' });
    const review = makeReview([stream, focused, shell]);
    useReviewStore.setState({ review });
    const state = useReviewStore.getState();
    const setViewed = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json({ ok: true, viewedStatus: 'viewed' }));

    await state.autoMarkViewedFile(stream, true);
    state.recordRenderedDiff(stream, 'stream', 'stale review');
    state.recordRenderedDiff(shell, 'stream', review.generatedAt);
    await state.autoMarkViewedFile(stream, true);
    await state.autoMarkViewedFile(shell, true);
    state.openFocusedTab(focused.id, true);
    state.selectStreamMode('all', true);
    expect(setViewed).not.toHaveBeenCalled();

    state.recordRenderedDiff(stream, 'stream', review.generatedAt);
    await state.autoMarkViewedFile(stream, true);
    expect(setViewed).toHaveBeenCalledTimes(1);
    state.openFocusedTab(focused.id, true);
    state.recordRenderedDiff(focused, 'focused', review.generatedAt);
    state.closeFocusedTab(focused.id, true);
    expect(setViewed).toHaveBeenCalledTimes(2);
  });
});
