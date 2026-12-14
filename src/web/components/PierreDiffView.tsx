import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  parsePatchFiles,
  type AnnotationSide,
  type DiffLineAnnotation,
  type FileContents,
  type FileDiffMetadata,
  type LineAnnotation,
  type SelectedLineRange,
} from '@pierre/diffs';
import {
  File as PierreFile,
  FileDiff as PierreFileDiff,
  type FileDiffOptions,
  type FileOptions,
} from '@pierre/diffs/react';
import { splitPathParts } from '../../shared/fileTree.js';
import type {
  CommentSide,
  DiffFileSummary,
  FocusedFileViewMode,
  ReviewComment,
  ThemeMode,
} from '../../shared/types.js';
import { buildDiffUnsafeCSS } from '../diffWorker.js';
import type { DiffDisplayOptions } from '../preferences.js';
import {
  CommentComposer,
  CommentThread,
  type HoveredCommentRange,
} from './InlineCommentBox.js';

export interface DraftLineSelection {
  side: CommentSide;
  startLine: number;
  endLine: number;
  isFileLevel?: boolean;
}

export interface FlashLineTarget {
  fileId: string;
  side: CommentSide;
  line: number;
  nonce: number;
}

interface AnnotationPayload {
  comments: ReviewComment[];
  composer?: DraftLineSelection;
  tone: 'add' | 'del' | 'sel';
}

interface ContextMenuState {
  x: number;
  y: number;
  side: CommentSide;
  startLine: number;
  endLine: number;
  selectedText: string;
  hasSelection: boolean;
}

interface PierreDiffViewProps {
  file: DiffFileSummary;
  viewMode: FocusedFileViewMode;
  theme: ThemeMode;
  diffOptions: DiffDisplayOptions;
  comments: ReviewComment[];
  fileCommentNonce: number;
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

function toAnnotationSide(side: CommentSide): AnnotationSide {
  return side === 'old' ? 'deletions' : 'additions';
}

function fromAnnotationSide(side?: AnnotationSide): CommentSide {
  return side === 'deletions' ? 'old' : 'new';
}

function buildFallbackPatch(file: DiffFileSummary): string {
  if (file.rawPatch && file.rawPatch.trim()) {
    return file.rawPatch;
  }
  const hunks = file.hunks ?? [];
  const oldP =
    file.status === 'added' || file.status === 'untracked'
      ? '/dev/null'
      : `a/${file.oldPath || file.path}`;
  const newP = file.status === 'deleted' ? '/dev/null' : `b/${file.path}`;
  const lines: string[] = [
    `diff --git a/${file.oldPath || file.path} b/${file.path}`,
    `--- ${oldP}`,
    `+++ ${newP}`,
  ];
  for (const h of hunks) {
    lines.push(h.header);
    for (const l of h.lines) {
      const prefix = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
      lines.push(`${prefix}${l.content}`);
    }
  }
  return lines.join('\n');
}

function extractLinesSnippet(
  file: DiffFileSummary,
  sel: DraftLineSelection,
  newFileText?: string | null,
  oldFileText?: string | null,
): { formatted: string; raw: string } {
  if (sel.isFileLevel || sel.startLine <= 0) {
    return { formatted: '', raw: '' };
  }

  const fullText = sel.side === 'old' ? oldFileText : newFileText;
  if (fullText) {
    const split = fullText.replace(/\r\n/g, '\n').split('\n');
    const formatted: string[] = [];
    const raw: string[] = [];
    for (
      let ln = sel.startLine;
      ln <= Math.min(sel.endLine, sel.startLine + 7);
      ln += 1
    ) {
      const code = split[ln - 1];
      if (code !== undefined) {
        formatted.push(`${ln}: ${code}`);
        raw.push(code);
      }
    }
    if (formatted.length > 0) {
      return { formatted: formatted.join('\n'), raw: raw.join('\n') };
    }
  }

  const lineMap = new Map<number, string>();
  for (const h of file.hunks ?? []) {
    for (const l of h.lines) {
      if (sel.side === 'old' && l.oldLine !== null) {
        lineMap.set(l.oldLine, l.content);
      } else if (sel.side === 'new' && l.newLine !== null) {
        lineMap.set(l.newLine, l.content);
      }
    }
  }

  const formatted: string[] = [];
  const raw: string[] = [];
  for (
    let ln = sel.startLine;
    ln <= Math.min(sel.endLine, sel.startLine + 7);
    ln += 1
  ) {
    const code = lineMap.get(ln);
    if (code !== undefined) {
      formatted.push(`${ln}: ${code}`);
      raw.push(code);
    }
  }
  return { formatted: formatted.join('\n'), raw: raw.join('\n') };
}

function findAncestorDataLine(node: Node | null): HTMLElement | null {
  let cur: Node | null = node;
  while (cur) {
    if (cur instanceof HTMLElement && cur.hasAttribute('data-line')) {
      return cur;
    }
    cur = cur.parentNode;
  }
  return null;
}

function findColumnKind(el: HTMLElement | null): 'deletions' | 'additions' | 'unified' | null {
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.hasAttribute('data-deletions')) return 'deletions';
    if (cur.hasAttribute('data-additions')) return 'additions';
    if (cur.hasAttribute('data-unified') || cur.hasAttribute('data-file')) return 'unified';
    cur = cur.parentElement;
  }
  return null;
}

function readShadowSelection(shadowRoot: ShadowRoot): {
  startContainer: Node;
  startOffset: number;
  endContainer: Node;
  endOffset: number;
  text: string;
} | null {
  const docSel = window.getSelection();
  if (!docSel) return null;

  // Prefer getComposedRanges (modern Chromium / Safari Shadow DOM selection API)
  const selAny = docSel as Selection & {
    getComposedRanges?: (
      options?: { shadowRoots?: ShadowRoot[] } | ShadowRoot,
    ) => StaticRange[];
  };
  let staticRange: StaticRange | undefined;
  if (typeof selAny.getComposedRanges === 'function') {
    try {
      staticRange = selAny.getComposedRanges({ shadowRoots: [shadowRoot] })?.[0];
    } catch {
      try {
        staticRange = selAny.getComposedRanges(shadowRoot)?.[0];
      } catch {
        staticRange = undefined;
      }
    }
  }

  if (!staticRange) {
    const srSel = (
      shadowRoot as ShadowRoot & { getSelection?: () => Selection | null }
    ).getSelection?.();
    if (srSel && srSel.rangeCount > 0) {
      const r = srSel.getRangeAt(0);
      if (!r.collapsed) {
        return {
          startContainer: r.startContainer,
          startOffset: r.startOffset,
          endContainer: r.endContainer,
          endOffset: r.endOffset,
          text: r.toString(),
        };
      }
    }
    return null;
  }

  if (staticRange.collapsed) return null;
  if (
    staticRange.startContainer.getRootNode() !== shadowRoot ||
    staticRange.endContainer.getRootNode() !== shadowRoot
  ) {
    return null;
  }

  let text = '';
  try {
    const liveRange = document.createRange();
    liveRange.setStart(staticRange.startContainer, staticRange.startOffset);
    liveRange.setEnd(staticRange.endContainer, staticRange.endOffset);
    text = liveRange.toString();
  } catch {
    text = docSel.toString();
  }

  if (!text.trim()) return null;

  return {
    startContainer: staticRange.startContainer,
    startOffset: staticRange.startOffset,
    endContainer: staticRange.endContainer,
    endOffset: staticRange.endOffset,
    text,
  };
}

export const PierreDiffView: React.FC<PierreDiffViewProps> = ({
  file,
  viewMode,
  theme,
  diffOptions,
  comments,
  fileCommentNonce,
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
  const [draftSelection, setDraftSelection] = useState<DraftLineSelection | null>(
    null,
  );
  const [hoveredRange, setHoveredRange] = useState<HoveredCommentRange | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [lastSeenNonce, setLastSeenNonce] = useState(fileCommentNonce);

  const hostWrapRef = useRef<HTMLDivElement | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  const { baseName } = useMemo(() => splitPathParts(file.path), [file.path]);

  useEffect(() => {
    if (fileCommentNonce > lastSeenNonce) {
      setLastSeenNonce(fileCommentNonce);
      setDraftSelection({
        side: 'new',
        startLine: 0,
        endLine: 0,
        isFileLevel: true,
      });
    }
  }, [fileCommentNonce, lastSeenNonce]);

  // Close context menu on outside click, escape, or scroll
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onMouseDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && ctxMenuRef.current.contains(e.target as Node)) return;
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

  // Build map of line diff types for adaptive annotation container tone
  const lineToneMap = useMemo(() => {
    const map = new Map<string, 'add' | 'del' | 'context'>();
    for (const h of file.hunks ?? []) {
      for (const l of h.lines) {
        if (l.oldLine !== null) {
          map.set(`old:${l.oldLine}`, l.type === 'del' ? 'del' : 'context');
        }
        if (l.newLine !== null) {
          map.set(`new:${l.newLine}`, l.type === 'add' ? 'add' : 'context');
        }
      }
    }
    return map;
  }, [file.hunks]);

  const fileLevelComments = useMemo(
    () => comments.filter((c) => c.startLine === 0 && c.endLine === 0),
    [comments],
  );
  const lineComments = useMemo(
    () => comments.filter((c) => !(c.startLine === 0 && c.endLine === 0)),
    [comments],
  );

  // Sync hover-range highlight onto matching shadow DOM lines right above comment cards
  useEffect(() => {
    const container = hostWrapRef.current?.querySelector('diffs-container');
    const sr = container?.shadowRoot;
    if (!sr) return;

    sr.querySelectorAll('[data-cmt-hover]').forEach((el) => {
      el.removeAttribute('data-cmt-hover');
    });

    if (!hoveredRange) return;
    const isSplit =
      viewMode === 'diff' && diffOptions.diffStyle === 'split';
    const scopeEl: ParentNode = isSplit
      ? (sr.querySelector(
          hoveredRange.side === 'old' ? '[data-deletions]' : '[data-additions]',
        ) ?? sr)
      : sr;

    for (let ln = hoveredRange.startLine; ln <= hoveredRange.endLine; ln += 1) {
      const lineNodes = scopeEl.querySelectorAll<HTMLElement>(`[data-line="${ln}"]`);
      const numNodes = scopeEl.querySelectorAll<HTMLElement>(
        `[data-column-number="${ln}"]`,
      );
      for (const node of lineNodes) {
        if (!isSplit && viewMode === 'diff') {
          const lt = node.getAttribute('data-line-type');
          if (hoveredRange.side === 'old' && lt === 'change-addition') continue;
          if (hoveredRange.side === 'new' && lt === 'change-deletion') continue;
        }
        node.setAttribute('data-cmt-hover', '');
      }
      for (const node of numNodes) {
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
    if (!flashLineTarget || flashLineTarget.fileId !== file.id) return;
    let cancelled = false;
    let cleanupTimer: number | undefined;
    let retryTimer: number | undefined;

    const attemptFlash = (attempt: number) => {
      if (cancelled) return;
      const container = hostWrapRef.current?.querySelector('diffs-container');
      const sr = container?.shadowRoot;
      if (!sr) {
        if (attempt < 12) {
          retryTimer = window.setTimeout(() => attemptFlash(attempt + 1), 60);
        }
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
        if (attempt < 12) {
          retryTimer = window.setTimeout(() => attemptFlash(attempt + 1), 60);
        }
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

  const parsedFileDiff = useMemo<FileDiffMetadata | null>(() => {
    const patchText = buildFallbackPatch(file);
    if (!patchText.trim()) return null;
    try {
      const patches = parsePatchFiles(patchText, {
        cacheKeyPrefix: `${file.id}:${file.fingerprint}`,
      });
      const meta = patches[0]?.files[0] ?? null;
      return meta;
    } catch {
      return null;
    }
  }, [file.id, file.fingerprint, file.rawPatch, file.hunks]);

  const unsafeCSS = useMemo(
    () =>
      buildDiffUnsafeCSS({
        theme,
        bgIntensity: diffOptions.bgIntensity,
        tabSize: diffOptions.tabSize,
      }),
    [theme, diffOptions.bgIntensity, diffOptions.tabSize],
  );

  const handleRangeCommit = useCallback((range: SelectedLineRange | null) => {
    if (!range) return;
    const startLine = Math.min(range.start, range.end);
    const endLine = Math.max(range.start, range.end);
    if (startLine <= 0) return;
    const side = fromAnnotationSide(range.endSide ?? range.side);
    setDraftSelection({
      side,
      startLine,
      endLine,
      isFileLevel: false,
    });
  }, []);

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
  }, [file, onLoadBothSides]);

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
      enableGutterUtility: true,
      enableLineSelection: true,
      onGutterUtilityClick: handleRangeCommit,
      onLineSelectionEnd: handleRangeCommit,
      loadDiffFiles,
      unsafeCSS,
    }),
    [theme, diffOptions, handleRangeCommit, loadDiffFiles, unsafeCSS],
  );

  const fileComponentOptions = useMemo<FileOptions<AnnotationPayload, undefined>>(
    () => ({
      theme: { dark: 'dark-plus', light: 'light-plus' },
      themeType: theme,
      overflow: diffOptions.overflow,
      disableLineNumbers: !diffOptions.showLineNumbers,
      disableFileHeader: true,
      lineHoverHighlight: 'both',
      enableGutterUtility: true,
      enableLineSelection: true,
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
      unsafeCSS,
    }),
    [theme, diffOptions.overflow, diffOptions.showLineNumbers, viewMode, unsafeCSS],
  );

  // Build side-scoped DiffLineAnnotations (only line-scoped comments & composer; file-level sits above diff)
  const diffAnnotations = useMemo<DiffLineAnnotation<AnnotationPayload>[]>(() => {
    const grouped = new Map<string, DiffLineAnnotation<AnnotationPayload>>();

    const resolveTone = (
      side: CommentSide,
      lineNumber: number,
      hasComposer: boolean,
    ): 'add' | 'del' | 'sel' => {
      if (hasComposer) return 'sel';
      const lt = lineToneMap.get(`${side}:${lineNumber}`);
      if (lt === 'add') return 'add';
      if (lt === 'del') return 'del';
      return 'sel';
    };

    const ensureSlot = (side: CommentSide, lineNumber: number) => {
      const annSide = toAnnotationSide(side);
      const key = `${annSide}:${lineNumber}`;
      let slot = grouped.get(key);
      if (!slot) {
        slot = {
          side: annSide,
          lineNumber,
          metadata: {
            comments: [],
            tone: resolveTone(side, lineNumber, false),
          },
        };
        grouped.set(key, slot);
      }
      return slot;
    };

    for (const c of lineComments) {
      ensureSlot(c.side, c.endLine).metadata.comments.push(c);
    }

    if (draftSelection && !draftSelection.isFileLevel && draftSelection.endLine > 0) {
      const slot = ensureSlot(draftSelection.side, draftSelection.endLine);
      slot.metadata.composer = draftSelection;
      slot.metadata.tone = 'sel';
    }

    return Array.from(grouped.values());
  }, [lineComments, draftSelection, lineToneMap]);

  // Build single-file LineAnnotations for Current / Original tabs
  const singleFileAnnotations = useMemo<LineAnnotation<AnnotationPayload>[]>(() => {
    const targetSide: CommentSide = viewMode === 'original' ? 'old' : 'new';
    const grouped = new Map<number, LineAnnotation<AnnotationPayload>>();

    const ensureSlot = (lineNumber: number) => {
      let slot = grouped.get(lineNumber);
      if (!slot) {
        slot = { lineNumber, metadata: { comments: [], tone: 'sel' } };
        grouped.set(lineNumber, slot);
      }
      return slot;
    };

    for (const c of lineComments) {
      if (c.side !== targetSide) continue;
      ensureSlot(c.endLine).metadata.comments.push(c);
    }

    if (
      draftSelection &&
      !draftSelection.isFileLevel &&
      draftSelection.endLine > 0 &&
      draftSelection.side === targetSide
    ) {
      ensureSlot(draftSelection.endLine).metadata.composer = draftSelection;
    }

    return Array.from(grouped.values());
  }, [lineComments, draftSelection, viewMode]);

  const selectedLinesProp = useMemo<SelectedLineRange | null>(() => {
    if (!draftSelection || draftSelection.isFileLevel || draftSelection.startLine <= 0) {
      return null;
    }
    const side = toAnnotationSide(draftSelection.side);
    return {
      start: draftSelection.startLine,
      end: draftSelection.endLine,
      side,
      endSide: side,
    };
  }, [draftSelection]);

  // Single-column text selection lock on mousedown in split diff
  const handleHostPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const container = hostWrapRef.current?.querySelector('diffs-container');
    const sr = container?.shadowRoot;
    if (!container || !sr) return;

    const path = e.nativeEvent.composedPath();
    let lockSide: 'deletions' | 'additions' | null = null;
    for (const node of path) {
      if (node instanceof HTMLElement) {
        if (node.hasAttribute('data-deletions')) {
          lockSide = 'deletions';
          break;
        }
        if (node.hasAttribute('data-additions')) {
          lockSide = 'additions';
          break;
        }
      }
    }

    const diffEl = sr.querySelector<HTMLElement>('[data-diff]');
    if (lockSide) {
      container.setAttribute('data-lock-side', lockSide);
      diffEl?.setAttribute('data-lock-side', lockSide);
    } else {
      container.removeAttribute('data-lock-side');
      diffEl?.removeAttribute('data-lock-side');
    }
  }, []);

  // Right-click VS Code context menu on code lines or multi-line selection
  const handleHostContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const path = e.nativeEvent.composedPath();

      // Ignore right-clicks inside comment cards / composers / menus
      for (const node of path) {
        if (
          node instanceof HTMLElement &&
          (node.hasAttribute('data-line-annotation') ||
            node.classList.contains('vs-file-threads') ||
            node.classList.contains('vs-cmt-card') ||
            node.classList.contains('vs-composer'))
        ) {
          return;
        }
      }

      let clickedLineEl: HTMLElement | null = null;
      for (const node of path) {
        if (node instanceof HTMLElement && node.hasAttribute('data-line')) {
          clickedLineEl = node;
          break;
        }
      }
      if (!clickedLineEl) return;

      const clickedLine = Number.parseInt(
        clickedLineEl.getAttribute('data-line') || '0',
        10,
      );
      if (!clickedLine || Number.isNaN(clickedLine)) return;

      e.preventDefault();

      const colKind = findColumnKind(clickedLineEl);
      let side: CommentSide;
      if (viewMode === 'original') {
        side = 'old';
      } else if (viewMode === 'current') {
        side = 'new';
      } else if (colKind === 'deletions') {
        side = 'old';
      } else if (colKind === 'additions') {
        side = 'new';
      } else {
        side =
          clickedLineEl.getAttribute('data-line-type') === 'change-deletion'
            ? 'old'
            : 'new';
      }

      let startLine = clickedLine;
      let endLine = clickedLine;
      let selectedText = (clickedLineEl.textContent || '').trim();
      let hasSelection = false;

      const container = hostWrapRef.current?.querySelector('diffs-container');
      const sr = container?.shadowRoot;
      if (sr) {
        const srRange = readShadowSelection(sr);
        if (srRange) {
          const startLineEl = findAncestorDataLine(srRange.startContainer);
          const endLineEl = findAncestorDataLine(srRange.endContainer);
          if (startLineEl && endLineEl) {
            const startCol = findColumnKind(startLineEl);
            const endCol = findColumnKind(endLineEl);
            if (startCol === endCol && startCol === colKind) {
              const l1 = Number.parseInt(
                startLineEl.getAttribute('data-line') || '0',
                10,
              );
              const l2 = Number.parseInt(
                endLineEl.getAttribute('data-line') || '0',
                10,
              );
              if (l1 > 0 && l2 > 0) {
                startLine = Math.min(l1, l2);
                endLine = Math.max(l1, l2);
                selectedText = srRange.text.trim();
                hasSelection = true;
              }
            }
          }
        }
      }

      const menuWidth = 236;
      const menuHeight = 82;
      const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 10));
      const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 10));

      setCtxMenu({
        x,
        y,
        side,
        startLine,
        endLine,
        selectedText,
        hasSelection,
      });
    },
    [viewMode],
  );

  const renderAnnotationSlot = useCallback(
    (payload: AnnotationPayload) => {
      const snippetInfo = payload.composer
        ? extractLinesSnippet(file, payload.composer, newFileText, oldFileText)
        : null;

      return (
        <div
          className={`vs-thread-cell tone-${payload.tone}`}
          data-testid="inline-annotation-slot"
        >
          {payload.comments.length > 0 && (
            <CommentThread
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
              side={payload.composer.side}
              startLine={payload.composer.startLine}
              endLine={payload.composer.endLine}
              isFileLevel={payload.composer.isFileLevel}
              suggestedCode={snippetInfo?.raw}
              onCancel={() => setDraftSelection(null)}
              onSubmit={async (body) => {
                const sel = payload.composer!;
                await onCreateComment({
                  side: sel.side,
                  startLine: sel.startLine,
                  endLine: sel.endLine,
                  codeSnippet: snippetInfo?.formatted ?? '',
                  body,
                });
                setDraftSelection(null);
              }}
            />
          )}
        </div>
      );
    },
    [
      file,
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
    fileLevelComments.length > 0 || Boolean(draftSelection?.isFileLevel);

  const fileThreadsBlock = showFileThreads ? (
    <div className="vs-file-threads" data-testid={`file-threads-${file.id}`}>
      {fileLevelComments.length > 0 && (
        <CommentThread
          comments={fileLevelComments}
          fileName={baseName}
          onEdit={onEditComment}
          onDelete={onDeleteComment}
          onCopy={onCopyText}
        />
      )}
      {draftSelection?.isFileLevel && (
        <CommentComposer
          fileName={baseName}
          side="new"
          startLine={0}
          endLine={0}
          isFileLevel
          onCancel={() => setDraftSelection(null)}
          onSubmit={async (body) => {
            await onCreateComment({
              side: 'new',
              startLine: 0,
              endLine: 0,
              codeSnippet: '',
              body,
            });
            setDraftSelection(null);
          }}
        />
      )}
    </div>
  ) : null;

  const contextMenuPortal = ctxMenu
    ? createPortal(
        <div
          ref={ctxMenuRef}
          className="vs-ctx-menu open"
          role="menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          data-testid="code-context-menu"
        >
          <button
            type="button"
            className="vs-ctx-item"
            onClick={() => {
              const target = ctxMenu;
              setCtxMenu(null);
              window.getSelection()?.removeAllRanges();
              setDraftSelection({
                side: target.side,
                startLine: target.startLine,
                endLine: target.endLine,
                isFileLevel: false,
              });
            }}
            data-testid="ctx-add-comment"
          >
            <span className="vs-ctx-item-left">
              <MessageSquare size={13} strokeWidth={1.5} />
              <span>
                {ctxMenu.hasSelection
                  ? ctxMenu.startLine === ctxMenu.endLine
                    ? t('diffView.ctxCommentSelection')
                    : t('diffView.ctxCommentLines')
                  : t('diffView.ctxCommentLine')}
              </span>
            </span>
            <span className="vs-ctx-meta">
              {ctxMenu.startLine === ctxMenu.endLine
                ? `L${ctxMenu.startLine}`
                : `L${ctxMenu.startLine}–L${ctxMenu.endLine}`}
            </span>
          </button>

          <div className="vs-ctx-sep" />

          <button
            type="button"
            className="vs-ctx-item"
            onClick={() => {
              const txt = ctxMenu.selectedText;
              setCtxMenu(null);
              if (txt) onCopyText?.(txt);
            }}
            data-testid="ctx-copy-code"
          >
            <span className="vs-ctx-item-left">
              <Copy size={13} strokeWidth={1.5} />
              <span>
                {ctxMenu.hasSelection
                  ? t('diffView.ctxCopySelection')
                  : t('diffView.ctxCopyLine')}
              </span>
            </span>
          </button>
        </div>,
        document.body,
      )
    : null;

  // Render Current or Original full-file view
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
    if (!text) {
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
        {contextMenuPortal}
      </>
    );
  }

  // Render Diff view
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
      {contextMenuPortal}
    </>
  );
};
