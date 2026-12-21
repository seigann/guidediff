import {
  type FileContents,
  type FileDiffMetadata,
  parsePatchFiles,
  type SelectedLineRange,
} from '@pierre/diffs';
import {
  type FileDiffOptions,
  type FileOptions,
  File as PierreFile,
  FileDiff as PierreFileDiff,
} from '@pierre/diffs/react';
import type React from 'react';
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { splitPathParts } from '../../../shared/fileTree.js';
import type {
  CommentSide,
  DiffFileSummary,
  FocusedFileViewMode,
  ReviewComment,
  ThemeMode,
} from '../../../shared/types.js';
import { buildDiffUnsafeCSS } from '../../diffWorker.js';
import { CommentLifecycleContext } from '../../hooks/useCommentLifecycle.js';
import type { DiffDisplayOptions } from '../../preferences.js';
import { draftRangeKey, useDiffDraftStore } from '../../store/diffDraftStore.js';
import { type DiffSurface, useReviewStore } from '../../store/reviewStore.js';
import { CommentComposer, CommentThread, type HoveredCommentRange } from '../InlineCommentBox.js';
import { findSearchRow, paintSearchMatch } from '../search/searchDom.js';
import {
  buildDiffAnnotations,
  buildLineToneMap,
  buildSingleFileAnnotations,
  extractLinesSnippet,
  fromAnnotationSide,
  toSelectedLineRange,
} from './annotationMapper.js';
import { DiffContextMenu } from './DiffContextMenu.js';
import { applySplitSelectionLock, resolveContextMenuTarget } from './selectionLock.js';
import type {
  AnnotationPayload,
  ContextMenuState,
  DraftLineSelection,
  FlashLineTarget,
} from './types.js';
import { updateWhitespaceMarkers } from './whitespaceDom.js';

export type { DraftLineSelection, FlashLineTarget } from './types.js';

interface PierreDiffViewProps {
  file: DiffFileSummary;
  readOnly?: boolean;
  onPinPreviewExpanded?: (id: string) => void;
  viewMode: FocusedFileViewMode;
  theme: ThemeMode;
  diffOptions: DiffDisplayOptions;
  comments: ReviewComment[];
  draftKey: string;
  reviewVersion: string;
  surface: DiffSurface;
  flashLineTarget?: FlashLineTarget | null;
  newFileText?: string | null;
  oldFileText?: string | null;
  loadingFileText?: boolean;
  onLoadBothSides: (
    file: DiffFileSummary,
  ) => Promise<{ oldText: string | null; newText: string | null }>;
  onCreateComment: (params: {
    side: CommentSide;
    startLine: number;
    endLine: number;
    codeSnippet: string;
    body: string;
  }) => Promise<void>;
  onEditComment: (commentId: string, body: string) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
  onCopyText?: (text: string) => void;
}

export const PierreDiffView: React.FC<PierreDiffViewProps> = ({
  file,
  readOnly = false,
  onPinPreviewExpanded,
  viewMode,
  theme,
  diffOptions,
  comments,
  draftKey,
  reviewVersion,
  surface,
  flashLineTarget,
  newFileText,
  oldFileText,
  loadingFileText = false,
  onLoadBothSides,
  onCreateComment,
  onEditComment,
  onDeleteComment,
  onCopyText,
}) => {
  const { t } = useTranslation();
  const draftSelection = useDiffDraftStore((state) =>
    readOnly ? null : (state.files[draftKey]?.selection ?? null),
  );
  const setDraftSelection = useCallback(
    (selection: DraftLineSelection) => {
      if (!readOnly) useDiffDraftStore.getState().select(draftKey, selection);
    },
    [draftKey, readOnly],
  );
  const cancelDraft = useCallback(
    (selection: DraftLineSelection) =>
      useDiffDraftStore.getState().finishNew(draftKey, draftRangeKey(selection)),
    [draftKey],
  );
  const [hoveredRange, setHoveredRange] = useState<HoveredCommentRange | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [renderedDiff, setRenderedDiff] = useState<HTMLElement | null>(null);

  const hostWrapRef = useRef<HTMLDivElement | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  const { baseName } = useMemo(() => splitPathParts(file.path), [file.path]);

  useEffect(() => {
    if (readOnly || viewMode !== 'diff' || !file.patchLoaded || !renderedDiff?.isConnected) return;
    const root = renderedDiff.closest('.vs-editor-scroll, .vs-focused-scroll');
    if (!root) return;

    let frame = 0;
    const observer = new IntersectionObserver(
      ([entry]) => {
        cancelAnimationFrame(frame);
        if (
          !entry?.isIntersecting ||
          entry.intersectionRect.height <= 0 ||
          entry.intersectionRect.width <= 0
        )
          return;
        frame = requestAnimationFrame(() => {
          const rect = renderedDiff.getBoundingClientRect();
          const viewport = root.getBoundingClientRect();
          if (
            root.contains(renderedDiff) &&
            rect.bottom > viewport.top &&
            rect.top < viewport.bottom
          ) {
            useReviewStore.getState().recordRenderedDiff(file, surface, reviewVersion);
          }
        });
      },
      { root },
    );
    observer.observe(renderedDiff);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [file, readOnly, renderedDiff, reviewVersion, surface, viewMode]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onMouseDown = (e: MouseEvent) => {
      if (ctxMenuRef.current?.contains(e.target as Node)) return;
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', close, true);
    };
  }, [ctxMenu]);

  const parsedFileDiff = useMemo<FileDiffMetadata | null>(() => {
    const patchText = file.rawPatch;
    if (!patchText) return null;
    try {
      const patches = parsePatchFiles(patchText, {
        cacheKeyPrefix: `${file.id}:${file.fingerprint}`,
      });
      return patches[0]?.files[0] ?? null;
    } catch {
      return null;
    }
  }, [file.rawPatch, file.id, file.fingerprint]);

  const lineToneMap = useMemo(() => buildLineToneMap(parsedFileDiff), [parsedFileDiff]);

  const lifecycle = useContext(CommentLifecycleContext);
  const fileLevelComments = comments.filter((c) => c.startLine === 0 && c.endLine === 0);
  const staleComments = comments.filter((c) => c.startLine > 0 && lifecycle.get(c.id)?.anchorStale);
  const lineComments = useMemo(
    () => comments.filter((c) => c.startLine > 0 && !lifecycle.get(c.id)?.anchorStale),
    [comments, lifecycle],
  );

  // Sync hover-range highlight onto matching shadow DOM lines right above comment cards
  useEffect(() => {
    const sr = hostWrapRef.current?.querySelector('diffs-container')?.shadowRoot;
    if (!sr) return;

    for (const el of sr.querySelectorAll('[data-cmt-hover]')) {
      el.removeAttribute('data-cmt-hover');
    }
    if (!hoveredRange) return;

    const isSplit = viewMode === 'diff' && diffOptions.diffStyle === 'split';
    const scopeEl: ParentNode = isSplit
      ? (sr.querySelector(hoveredRange.side === 'old' ? '[data-deletions]' : '[data-additions]') ??
        sr)
      : sr;

    for (let ln = hoveredRange.startLine; ln <= hoveredRange.endLine; ln += 1) {
      const nodes = [
        ...scopeEl.querySelectorAll<HTMLElement>(`[data-line="${ln}"]`),
        ...scopeEl.querySelectorAll<HTMLElement>(`[data-column-number="${ln}"]`),
      ];
      for (const node of nodes) {
        if (!isSplit && viewMode === 'diff') {
          const lt = node.getAttribute('data-line-type');
          if (hoveredRange.side === 'old' && lt === 'change-addition') continue;
          if (hoveredRange.side === 'new' && lt === 'change-deletion') continue;
        }
        node.setAttribute('data-cmt-hover', '');
      }
    }
  }, [hoveredRange, viewMode, diffOptions.diffStyle]);

  // Handle jump-to-line & flash animation triggered from the right drawer
  useEffect(() => {
    if (!flashLineTarget || flashLineTarget.search || flashLineTarget.fileId !== file.id) return;
    let cancelled = false;
    let cleanupTimer: number | undefined;
    let retryTimer: number | undefined;

    const attemptFlash = (attempt: number) => {
      if (cancelled) return;
      const sr = hostWrapRef.current?.querySelector('diffs-container')?.shadowRoot;
      if (!sr) {
        if (attempt < 12) retryTimer = window.setTimeout(() => attemptFlash(attempt + 1), 60);
        return;
      }

      const isSplit = viewMode === 'diff' && diffOptions.diffStyle === 'split';
      const scopeEl: ParentNode = isSplit
        ? (sr.querySelector(
            flashLineTarget.side === 'old' ? '[data-deletions]' : '[data-additions]',
          ) ?? sr)
        : sr;

      const targetLineEl = scopeEl.querySelector<HTMLElement>(
        `[data-line="${flashLineTarget.line}"]`,
      );
      const targetNumEl = scopeEl.querySelector<HTMLElement>(
        `[data-column-number="${flashLineTarget.line}"]`,
      );

      if (!targetLineEl) {
        if (attempt < 12) retryTimer = window.setTimeout(() => attemptFlash(attempt + 1), 60);
        return;
      }

      targetLineEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetLineEl.removeAttribute('data-cmt-flash');
      targetNumEl?.removeAttribute('data-cmt-flash');
      void targetLineEl.offsetWidth;
      targetLineEl.setAttribute('data-cmt-flash', '');
      targetNumEl?.setAttribute('data-cmt-flash', '');

      cleanupTimer = window.setTimeout(() => {
        targetLineEl.removeAttribute('data-cmt-flash');
        targetNumEl?.removeAttribute('data-cmt-flash');
      }, 1300);
    };

    requestAnimationFrame(() => attemptFlash(0));

    return () => {
      cancelled = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (cleanupTimer !== undefined) window.clearTimeout(cleanupTimer);
    };
  }, [flashLineTarget, file.id, viewMode, diffOptions.diffStyle]);

  useEffect(() => {
    const target = flashLineTarget;
    const search = target?.search;
    if (!target || !search || target.fileId !== file.id || search.view !== viewMode) return;
    let root: ShadowRoot | null = null;
    let cleanup: (() => void) | undefined;
    let timer = 0;
    let scrolled = false;
    const observer = new MutationObserver(() => locate());
    const split = viewMode === 'diff' && diffOptions.diffStyle === 'split';

    function locate(attempt = 0) {
      const nextRoot = hostWrapRef.current?.querySelector('diffs-container')?.shadowRoot ?? null;
      if (root !== nextRoot) {
        observer.disconnect();
        root = nextRoot;
        if (root) observer.observe(root, { childList: true, subtree: true });
      }
      if (!root || !target || !search) {
        if (attempt < 30) timer = window.setTimeout(() => locate(attempt + 1), 60);
        return;
      }
      const next = findSearchRow(root, target, split);
      cleanup?.();
      if (!next) {
        cleanup = undefined;
        return;
      }
      if (!scrolled) next.scrollIntoView({ block: 'center', inline: 'nearest' });
      cleanup = paintSearchMatch(next, search.start, search.end, !scrolled);
      scrolled = true;
    }

    locate();
    const deadline = window.setTimeout(() => {
      if (!scrolled && search.source === 'workspace') {
        useReviewStore.getState().showToast(t('search.unreachable'), true);
      }
    }, 2000);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
      cleanup?.();
    };
  }, [flashLineTarget, file.id, viewMode, diffOptions.diffStyle, t]);

  const showWhitespace = diffOptions.showWhitespace;
  const whitespaceEnabled = useRef(showWhitespace);
  useLayoutEffect(() => {
    if (whitespaceEnabled.current === showWhitespace) return;
    whitespaceEnabled.current = showWhitespace;
    const root = hostWrapRef.current?.querySelector('diffs-container')?.shadowRoot;
    if (root) updateWhitespaceMarkers(root, showWhitespace);
  }, [showWhitespace]);

  const onFilePostRender = useCallback((node: HTMLElement, _instance: unknown, phase: string) => {
    if (phase !== 'unmount' && whitespaceEnabled.current && node.shadowRoot) {
      updateWhitespaceMarkers(node.shadowRoot, true);
    }
  }, []);

  const onDiffPostRender = useCallback(
    (node: HTMLElement, instance: unknown, phase: string) => {
      onFilePostRender(node, instance, phase);
      if (phase !== 'unmount' && node.shadowRoot?.querySelector('[data-line]')) {
        setRenderedDiff(node);
      }
    },
    [onFilePostRender],
  );

  const unsafeCSS = useMemo(
    () =>
      buildDiffUnsafeCSS({
        theme,
        bgIntensity: diffOptions.bgIntensity,
        tabSize: diffOptions.tabSize,
      }),
    [theme, diffOptions.bgIntensity, diffOptions.tabSize],
  );

  const handleRangeCommit = useCallback(
    (range: SelectedLineRange | null) => {
      if (readOnly || !range) return;
      const startLine = Math.min(range.start, range.end);
      const endLine = Math.max(range.start, range.end);
      if (startLine <= 0) return;
      setDraftSelection({
        side: fromAnnotationSide(range.endSide ?? range.side),
        startLine,
        endLine,
        isFileLevel: false,
      });
    },
    [readOnly, setDraftSelection],
  );

  const loadDiffFiles = useCallback(async () => {
    const { oldText, newText } = await onLoadBothSides(file);
    if (file.status === 'renamed' && file.additions === 0 && file.deletions === 0) {
      return {
        oldFile: null,
        newFile: {
          name: file.path,
          contents: newText ?? '',
          cacheKey: `${file.id}:new:${file.fingerprint}`,
        },
      };
    }
    return {
      oldFile: {
        name: file.oldPath || file.path,
        contents: oldText ?? '',
        cacheKey: `${file.id}:old:${file.fingerprint}`,
      },
      newFile: {
        name: file.path,
        contents: newText ?? '',
        cacheKey: `${file.id}:new:${file.fingerprint}`,
      },
    };
  }, [file, onLoadBothSides, readOnly]);

  const diffComponentOptions = useMemo<FileDiffOptions<AnnotationPayload, undefined>>(
    () => ({
      theme: { dark: 'dark-plus', light: 'light-plus' },
      themeType: theme,
      diffStyle: diffOptions.diffStyle,
      diffIndicators: diffOptions.diffIndicators,
      lineDiffType: diffOptions.lineDiffType,
      overflow: diffOptions.overflow,
      disableLineNumbers: !diffOptions.showLineNumbers,
      disableBackground: diffOptions.bgIntensity === 'off',
      disableFileHeader: true,
      expandUnchanged: diffOptions.expandUnchanged,
      hunkSeparators: 'line-info',
      expansionLineCount: 25,
      lineHoverHighlight: 'both',
      enableGutterUtility: !readOnly,
      enableLineSelection: !readOnly,
      onGutterUtilityClick: handleRangeCommit,
      onLineSelectionEnd: handleRangeCommit,
      loadDiffFiles,
      onPostRender: onDiffPostRender,
      unsafeCSS,
    }),
    [theme, diffOptions, handleRangeCommit, loadDiffFiles, onDiffPostRender, unsafeCSS, readOnly],
  );

  const fileComponentOptions = useMemo<FileOptions<AnnotationPayload, undefined>>(
    () => ({
      theme: { dark: 'dark-plus', light: 'light-plus' },
      themeType: theme,
      overflow: diffOptions.overflow,
      disableLineNumbers: !diffOptions.showLineNumbers,
      disableFileHeader: true,
      lineHoverHighlight: 'both',
      enableGutterUtility: !readOnly,
      enableLineSelection: !readOnly,
      onGutterUtilityClick: (range) => {
        const startLine = Math.min(range.start, range.end);
        const endLine = Math.max(range.start, range.end);
        if (startLine <= 0) return;
        setDraftSelection({
          side: viewMode === 'original' ? 'old' : 'new',
          startLine,
          endLine,
          isFileLevel: false,
        });
      },
      onLineSelectionEnd: (range) => {
        if (!range) return;
        const startLine = Math.min(range.start, range.end);
        const endLine = Math.max(range.start, range.end);
        if (startLine <= 0) return;
        setDraftSelection({
          side: viewMode === 'original' ? 'old' : 'new',
          startLine,
          endLine,
          isFileLevel: false,
        });
      },
      onPostRender: onFilePostRender,
      unsafeCSS,
    }),
    [
      theme,
      diffOptions.overflow,
      diffOptions.showLineNumbers,
      viewMode,
      onFilePostRender,
      unsafeCSS,
      setDraftSelection,
      readOnly,
    ],
  );

  const diffAnnotations = useMemo(
    () => buildDiffAnnotations({ lineComments, draftSelection, lineToneMap }),
    [lineComments, draftSelection, lineToneMap],
  );

  const singleFileAnnotations = useMemo(
    () => buildSingleFileAnnotations({ lineComments, draftSelection, viewMode }),
    [lineComments, draftSelection, viewMode],
  );

  const selectedLinesProp = useMemo(() => toSelectedLineRange(draftSelection), [draftSelection]);

  const handleHostPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    applySplitSelectionLock(hostWrapRef.current, e.nativeEvent.composedPath());
  }, []);

  const handleHostContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const next = resolveContextMenuTarget({
        hostWrap: hostWrapRef.current,
        composedPath: e.nativeEvent.composedPath(),
        clientX: e.clientX,
        clientY: e.clientY,
        viewMode,
      });
      if (!next) return;
      e.preventDefault();
      setCtxMenu(next);
    },
    [viewMode],
  );

  const renderAnnotationSlot = useCallback(
    (payload: AnnotationPayload) => {
      const snippetInfo = payload.composer
        ? extractLinesSnippet(parsedFileDiff, payload.composer, newFileText, oldFileText)
        : null;

      return (
        <div className={`vs-thread-cell tone-${payload.tone}`} data-testid="inline-annotation-slot">
          {payload.comments.length > 0 && (
            <CommentThread
              draftKey={draftKey}
              comments={payload.comments}
              fileName={baseName}
              onEdit={onEditComment}
              onDelete={onDeleteComment}
              onCopy={onCopyText}
              onHoverRange={setHoveredRange}
            />
          )}
          {payload.composer && (
            <CommentComposer
              fileName={baseName}
              draftKey={draftKey}
              side={payload.composer.side}
              startLine={payload.composer.startLine}
              endLine={payload.composer.endLine}
              isFileLevel={payload.composer.isFileLevel}
              suggestedCode={snippetInfo?.raw}
              onCancel={() => cancelDraft(payload.composer!)}
              onSubmit={async (body) => {
                const sel = payload.composer!;
                await onCreateComment({
                  side: sel.side,
                  startLine: sel.startLine,
                  endLine: sel.endLine,
                  codeSnippet: snippetInfo?.formatted ?? '',
                  body,
                });
              }}
            />
          )}
        </div>
      );
    },
    [
      parsedFileDiff,
      cancelDraft,
      draftKey,
      baseName,
      newFileText,
      oldFileText,
      onCreateComment,
      onDeleteComment,
      onEditComment,
      onCopyText,
    ],
  );

  const showFileThreads =
    fileLevelComments.length > 0 ||
    staleComments.length > 0 ||
    Boolean(draftSelection?.isFileLevel);

  const fileThreadsBlock = showFileThreads ? (
    <div className="vs-file-threads" data-testid={`file-threads-${file.id}`}>
      {fileLevelComments.length > 0 && (
        <CommentThread
          draftKey={draftKey}
          comments={fileLevelComments}
          fileName={baseName}
          onEdit={onEditComment}
          onDelete={onDeleteComment}
          onCopy={onCopyText}
        />
      )}
      {staleComments.length > 0 && (
        <div className="vs-stale-comments" data-testid={'stale-comments-' + file.id}>
          <div className="vs-stale-comments-label">{t('comments.staleAnchors')}</div>
          <CommentThread
            draftKey={draftKey}
            comments={staleComments}
            fileName={baseName}
            showSnippet
            onEdit={onEditComment}
            onDelete={onDeleteComment}
            onCopy={onCopyText}
          />
        </div>
      )}
      {draftSelection?.isFileLevel && (
        <CommentComposer
          fileName={baseName}
          draftKey={draftKey}
          side="new"
          startLine={0}
          endLine={0}
          isFileLevel
          onCancel={() => cancelDraft(draftSelection)}
          onSubmit={async (body) => {
            await onCreateComment({
              side: 'new',
              startLine: 0,
              endLine: 0,
              codeSnippet: '',
              body,
            });
          }}
        />
      )}
    </div>
  ) : null;

  const contextMenuNode = ctxMenu ? (
    <DiffContextMenu
      menu={ctxMenu}
      menuRef={ctxMenuRef}
      onAddComment={
        readOnly
          ? undefined
          : (target) => {
              setCtxMenu(null);
              window.getSelection()?.removeAllRanges();
              setDraftSelection({
                side: target.side,
                startLine: target.startLine,
                endLine: target.endLine,
                isFileLevel: false,
              });
            }
      }
      onCopyCode={(txt) => {
        setCtxMenu(null);
        if (txt) onCopyText?.(txt);
      }}
    />
  ) : null;

  if (viewMode === 'current' || viewMode === 'original') {
    const text = viewMode === 'current' ? newFileText : oldFileText;
    if (loadingFileText && text == null) {
      return (
        <>
          {fileThreadsBlock}
          <div className="diff-placeholder">
            <span>
              {viewMode === 'current'
                ? t('diffView.loadingCurrentFile')
                : t('diffView.loadingOriginalFile')}
            </span>
          </div>
        </>
      );
    }
    if (text == null || (!readOnly && !text)) {
      return (
        <>
          {fileThreadsBlock}
          <div className="diff-placeholder">
            <span>
              {viewMode === 'current'
                ? t('diffView.emptyCurrentFile')
                : t('diffView.emptyOriginalFile')}
            </span>
          </div>
        </>
      );
    }

    const fileContents: FileContents = {
      name: viewMode === 'original' ? file.oldPath || file.path : file.path,
      contents: text,
      cacheKey: `${file.id}:${viewMode}:${file.fingerprint}`,
    };

    return (
      <>
        {fileThreadsBlock}
        <div
          ref={hostWrapRef}
          className="pierre-diff-host"
          data-testid={`pierre-file-${viewMode}-${file.id}`}
          onContextMenu={handleHostContextMenu}
        >
          <PierreFile<AnnotationPayload>
            file={fileContents}
            options={fileComponentOptions}
            lineAnnotations={singleFileAnnotations}
            selectedLines={selectedLinesProp}
            renderAnnotation={(ann) => renderAnnotationSlot(ann.metadata)}
          />
        </div>
        {contextMenuNode}
      </>
    );
  }

  if (!parsedFileDiff || parsedFileDiff.hunks.length === 0) {
    return (
      <>
        {fileThreadsBlock}
        <div className="diff-placeholder">
          <span>{t('diffView.emptyDiff')}</span>
        </div>
      </>
    );
  }

  return (
    <>
      {fileThreadsBlock}
      <div
        ref={hostWrapRef}
        className="pierre-diff-host"
        data-testid={`pierre-diff-${file.id}`}
        data-view-mode={diffOptions.diffStyle}
        onClickCapture={(event) => {
          if (
            event.nativeEvent
              .composedPath()
              .some(
                (node) =>
                  node instanceof Element &&
                  node.matches('[data-expand-button], [data-unmodified-lines]'),
              )
          ) {
            if (readOnly) onPinPreviewExpanded?.(file.id);
            else useDiffDraftStore.getState().pinExpanded(draftKey);
          }
        }}
        onPointerDownCapture={handleHostPointerDown}
        onContextMenu={handleHostContextMenu}
      >
        <PierreFileDiff<AnnotationPayload>
          fileDiff={parsedFileDiff}
          options={diffComponentOptions}
          lineAnnotations={diffAnnotations}
          selectedLines={selectedLinesProp}
          renderAnnotation={(ann) => renderAnnotationSlot(ann.metadata)}
        />
      </div>
      {contextMenuNode}
    </>
  );
};
