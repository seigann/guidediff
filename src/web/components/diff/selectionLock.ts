import type { CommentSide, FocusedFileViewMode } from '../../../shared/types.js';
import type { ContextMenuState } from './types.js';

export type ColumnKind = 'deletions' | 'additions' | 'unified' | null;

export function findAncestorDataLine(node: Node | null): HTMLElement | null {
  let cur: Node | null = node;
  while (cur) {
    if (cur instanceof HTMLElement && cur.hasAttribute('data-line')) {
      return cur;
    }
    cur = cur.parentNode;
  }
  return null;
}

export function findColumnKind(el: HTMLElement | null): ColumnKind {
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.hasAttribute('data-deletions')) return 'deletions';
    if (cur.hasAttribute('data-additions')) return 'additions';
    if (cur.hasAttribute('data-unified') || cur.hasAttribute('data-file')) {
      return 'unified';
    }
    cur = cur.parentElement;
  }
  return null;
}

export function readShadowSelection(shadowRoot: ShadowRoot): {
  startContainer: Node;
  startOffset: number;
  endContainer: Node;
  endOffset: number;
  text: string;
} | null {
  const docSel = window.getSelection();
  if (!docSel) return null;

  const selAny = docSel as Selection & {
    getComposedRanges?: (options?: { shadowRoots?: ShadowRoot[] } | ShadowRoot) => StaticRange[];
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

export function applySplitSelectionLock(
  hostWrap: HTMLElement | null,
  composedPath: EventTarget[],
): void {
  const container = hostWrap?.querySelector('diffs-container');
  const sr = container?.shadowRoot;
  if (!container || !sr) return;

  let lockSide: 'deletions' | 'additions' | null = null;
  for (const node of composedPath) {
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
}

export function resolveContextMenuTarget(params: {
  hostWrap: HTMLElement | null;
  composedPath: EventTarget[];
  clientX: number;
  clientY: number;
  viewMode: FocusedFileViewMode;
}): ContextMenuState | null {
  const { hostWrap, composedPath, clientX, clientY, viewMode } = params;

  for (const node of composedPath) {
    if (
      node instanceof HTMLElement &&
      (node.hasAttribute('data-line-annotation') ||
        node.classList.contains('vs-file-threads') ||
        node.classList.contains('vs-cmt-card') ||
        node.classList.contains('vs-composer'))
    ) {
      return null;
    }
  }

  let clickedLineEl: HTMLElement | null = null;
  for (const node of composedPath) {
    if (node instanceof HTMLElement && node.hasAttribute('data-line')) {
      clickedLineEl = node;
      break;
    }
  }
  if (!clickedLineEl) return null;

  const clickedLine = Number.parseInt(clickedLineEl.getAttribute('data-line') || '0', 10);
  if (!clickedLine || Number.isNaN(clickedLine)) return null;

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
    side = clickedLineEl.getAttribute('data-line-type') === 'change-deletion' ? 'old' : 'new';
  }

  let startLine = clickedLine;
  let endLine = clickedLine;
  let selectedText = (clickedLineEl.textContent || '').trim();
  let hasSelection = false;

  const container = hostWrap?.querySelector('diffs-container');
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
          const l1 = Number.parseInt(startLineEl.getAttribute('data-line') || '0', 10);
          const l2 = Number.parseInt(endLineEl.getAttribute('data-line') || '0', 10);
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
  const x = Math.max(8, Math.min(clientX, window.innerWidth - menuWidth - 10));
  const y = Math.max(8, Math.min(clientY, window.innerHeight - menuHeight - 10));

  return { x, y, side, startLine, endLine, selectedText, hasSelection };
}
