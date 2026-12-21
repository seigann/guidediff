import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { type RefObject, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { literalMatcher } from '../../../shared/codeSearch.js';
import type { FocusedFileViewMode } from '../../../shared/types.js';
import type { FlashLineTarget } from '../diff/types.js';
import { CODE_ROW } from './searchDom.js';

type SearchRow = Omit<FlashLineTarget, 'nonce' | 'search'> & {
  kind: NonNullable<FlashLineTarget['search']>['kind'];
  text: string;
};

export function FileFindBar({
  rootRef,
  fileId,
  view,
  focusNonce,
  onTarget,
  onClose,
}: {
  rootRef?: RefObject<HTMLElement | null>;
  fileId: string;
  view: FocusedFileViewMode;
  focusNonce: number;
  onTarget: (target: FlashLineTarget | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const deferred = useDeferredValue(query);
  const [rendered, setRendered] = useState<{ view: FocusedFileViewMode; rows: SearchRow[] }>();
  const [index, setIndex] = useState(0);
  const sequence = useRef(0);
  useEffect(() => {
    if (focusNonce) input.current?.focus();
    input.current?.select();
  }, [focusNonce]);

  useEffect(() => {
    const root = rootRef?.current;
    if (!root) return;
    let frame = 0;
    let shadow: ShadowRoot | null = null;
    const rootObserver = new MutationObserver(schedule);
    const codeObserver = new MutationObserver(schedule);
    function schedule() {
      if (!frame) frame = requestAnimationFrame(refresh);
    }
    function refresh() {
      frame = 0;
      const next = root?.querySelector('diffs-container')?.shadowRoot ?? null;
      if (next !== shadow) {
        codeObserver.disconnect();
        shadow = next;
        if (shadow) codeObserver.observe(shadow, { childList: true, subtree: true });
      }
      const listing: SearchRow[] = [];
      const hasNewColumn = view === 'diff' && Boolean(shadow?.querySelector('[data-additions]'));
      for (const row of shadow?.querySelectorAll<HTMLElement>(CODE_ROW) ?? []) {
        const line = Number(row.dataset.line);
        const kind = row.dataset.lineType;
        if (
          !line ||
          (kind !== 'change-deletion' &&
            kind !== 'change-addition' &&
            kind !== 'context' &&
            kind !== 'context-expanded')
        )
          continue;
        const oldColumn = Boolean(row.closest('[data-deletions]'));
        if (hasNewColumn && oldColumn && (kind === 'context' || kind === 'context-expanded'))
          continue;
        listing.push({
          fileId,
          line,
          kind,
          side: view === 'original' || oldColumn || kind === 'change-deletion' ? 'old' : 'new',
          text: row.textContent?.replace(/\r?\n$/, '') ?? '',
        });
      }
      setRendered((previous) =>
        previous?.view === view &&
        previous.rows.length === listing.length &&
        previous.rows.every(
          (row, i) =>
            row.fileId === listing[i].fileId &&
            row.line === listing[i].line &&
            row.kind === listing[i].kind &&
            row.side === listing[i].side &&
            row.text === listing[i].text,
        )
          ? previous
          : { view, rows: listing },
      );
    }

    rootObserver.observe(root, { childList: true, subtree: true });
    refresh();
    return () => {
      cancelAnimationFrame(frame);
      rootObserver.disconnect();
      codeObserver.disconnect();
    };
  }, [rootRef, fileId, view]);

  const matches = useMemo(() => {
    const find = literalMatcher(deferred, false);
    const list = [];
    for (const { kind, text, ...row } of rendered?.view === view ? rendered.rows : []) {
      for (const { start, end } of find(text)) {
        list.push({ ...row, search: { kind, start, end, view, source: 'file' as const } });
        if (list.length === 10_000) return list;
      }
    }
    return list;
  }, [deferred, view, rendered]);
  const active = matches.length ? index % matches.length : 0;
  useEffect(() => {
    const selected = matches[active];
    onTarget(selected ? { ...selected, nonce: ++sequence.current } : null);
  }, [matches, active, onTarget]);
  const move = (direction: number) => {
    if (matches.length) setIndex((active + matches.length + direction) % matches.length);
  };

  return (
    <div className="vs-file-find" role="search">
      <input
        ref={input}
        type="text"
        maxLength={200}
        className="text-input"
        value={query}
        aria-label={t('search.findInView')}
        placeholder={t('search.findInView')}
        data-testid="file-find-input"
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            move(event.shiftKey ? -1 : 1);
          }
        }}
      />
      <output data-testid="file-find-count" aria-live="polite">
        {matches.length
          ? t('search.findCount', {
              current: active + 1,
              total: matches.length === 10_000 ? '10000+' : matches.length,
            })
          : query
            ? t('search.noMatches')
            : null}
      </output>
      <button
        type="button"
        className="vs-icon-btn"
        aria-label={t('search.previous')}
        disabled={!matches.length}
        onClick={() => move(-1)}
      >
        <ChevronUp size={14} />
      </button>
      <button
        type="button"
        className="vs-icon-btn"
        aria-label={t('search.next')}
        disabled={!matches.length}
        onClick={() => move(1)}
      >
        <ChevronDown size={14} />
      </button>
      <button
        type="button"
        className="vs-icon-btn"
        aria-label={t('search.closeFind')}
        onClick={onClose}
      >
        <X size={14} />
      </button>
    </div>
  );
}
