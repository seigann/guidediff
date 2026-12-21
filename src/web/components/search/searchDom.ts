import type { FlashLineTarget } from '../diff/types.js';

export const CODE_ROW = '[data-line][data-line-type]';
const HIGHLIGHT = 'guidediff-search-hit';

export function findSearchRow(root: ShadowRoot, target: FlashLineTarget, split: boolean) {
  if (!target.search) return;
  const column = split
    ? root.querySelector(target.side === 'old' ? '[data-deletions]' : '[data-additions]')
    : root;
  return column?.querySelector<HTMLElement>(
    CODE_ROW + '[data-line="' + target.line + '"][data-line-type="' + target.search.kind + '"]',
  );
}

function codeRange(row: HTMLElement, start: number, end: number) {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const range = new Range();
  let offset = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const upper = offset + (node.textContent?.length ?? 0);
    if (!started && start < upper) {
      range.setStart(node, start - offset);
      started = true;
    }
    if (started && end <= upper) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = upper;
  }
}

function revealColumn(row: HTMLElement, range: Range) {
  const content = range.getBoundingClientRect();
  for (let parent = row.parentElement; parent; parent = parent.parentElement) {
    if (
      parent.scrollWidth <= parent.clientWidth ||
      !['auto', 'scroll'].includes(getComputedStyle(parent).overflowX)
    )
      continue;
    const viewport = parent.getBoundingClientRect();
    if (content.left < viewport.left) parent.scrollLeft += content.left - viewport.left - 8;
    else if (content.right > viewport.right) parent.scrollLeft += content.left - viewport.left - 8;
    break;
  }
}

export function paintSearchMatch(row: HTMLElement, start: number, end: number, reveal: boolean) {
  row.dataset.searchHit = '';
  const range = codeRange(row, start, end);
  if (reveal && range) revealColumn(row, range);
  const highlight = range && typeof Highlight !== 'undefined' ? new Highlight(range) : undefined;
  if (highlight) CSS.highlights.set(HIGHLIGHT, highlight);
  return () => {
    delete row.dataset.searchHit;
    if (highlight && CSS.highlights.get(HIGHLIGHT) === highlight) CSS.highlights.delete(HIGHLIGHT);
  };
}
