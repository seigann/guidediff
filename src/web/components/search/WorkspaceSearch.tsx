import { CaseSensitive } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  SearchGroup,
  SearchMatch,
  SearchMode,
  SearchResponse,
} from '../../../shared/codeSearch.js';
import type { DiffScope } from '../../../shared/types.js';
import { ApiError, fetchCodeSearch } from '../../api.js';

export function SearchPanelTabs({
  active,
  onChange,
}: {
  active: boolean;
  onChange: (showSearch: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="vs-search-tabs" role="group" aria-label={t('search.panelLabel')}>
      <button
        type="button"
        className="vs-btn-ghost"
        aria-pressed={!active}
        onClick={() => onChange(false)}
      >
        {t('search.changes')}
      </button>
      <button
        type="button"
        className="vs-btn-ghost"
        aria-pressed={active}
        onClick={() => onChange(true)}
      >
        {t('search.panelLabel')}
      </button>
    </div>
  );
}

export type SearchRequest = Parameters<typeof fetchCodeSearch>[0];

export function WorkspaceSearch({
  resizeHandle,
  tabs,
  ws,
  scope,
  snapshotDigest,
  files,
  focusNonce,
  onSelect,
}: {
  resizeHandle: ReactNode;
  tabs: ReactNode;
  ws: string;
  scope: DiffScope;
  snapshotDigest?: string;
  files: number;
  focusNonce: number;
  onSelect: (
    request: SearchRequest,
    group: SearchGroup,
    match: SearchMatch,
    signal: AbortSignal,
  ) => Promise<void>;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const selection = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const autoTimer = useRef(0);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<SearchMode>('diff');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<'changed' | 'failed' | 'timeout' | null>(null);
  const [result, setResult] = useState<{ request: SearchRequest; data: SearchResponse } | null>(
    null,
  );
  const q = query.trim();

  useEffect(() => {
    if (focusNonce >= 0) input.current?.focus();
  }, [focusNonce]);

  const run = useCallback(async () => {
    if (!q || !snapshotDigest) return;
    window.clearTimeout(autoTimer.current);
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const requestId = ++sequence.current;
    const request = { ws, scope, q, mode, caseSensitive, snapshotDigest };
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const data = await fetchCodeSearch(request, controller.signal);
      if (!controller.signal.aborted && requestId === sequence.current)
        setResult({ request, data });
    } catch (err) {
      if (!controller.signal.aborted && requestId === sequence.current) {
        setError(
          err instanceof ApiError && err.status === 409
            ? 'changed'
            : err instanceof ApiError && err.status === 408
              ? 'timeout'
              : 'failed',
        );
      }
    } finally {
      if (!controller.signal.aborted && requestId === sequence.current) setLoading(false);
    }
  }, [q, snapshotDigest, ws, scope, mode, caseSensitive]);

  useEffect(() => {
    ++sequence.current;
    setResult(null);
    setError(null);
    setLoading(false);
    if (files <= 80 && q.length >= 2) autoTimer.current = window.setTimeout(run, 300);
    return () => {
      window.clearTimeout(autoTimer.current);
      active.current?.abort();
      selection.current?.abort();
    };
  }, [run, files, q]);

  const select = (group: SearchGroup, match: SearchMatch) => {
    if (!result) return;
    selection.current?.abort();
    const controller = new AbortController();
    selection.current = controller;
    void onSelect(result.request, group, match, controller.signal);
  };

  return (
    <aside className="vs-sidebar" data-testid="workspace-search">
      {tabs}
      <form
        className="vs-search-controls"
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <input
          className="text-input"
          type="search"
          ref={input}
          value={query}
          maxLength={200}
          aria-label={t('search.panelLabel')}
          placeholder={t('search.literalPlaceholder')}
          data-testid="workspace-code-query"
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="vs-search-options">
          <select
            aria-label={t('search.mode')}
            value={mode}
            onChange={(event) => setMode(event.target.value as SearchMode)}
          >
            <option value="diff">{t('search.diff')}</option>
            <option value="files">{t('search.files')}</option>
          </select>
          <button
            type="button"
            className="vs-icon-btn"
            aria-pressed={caseSensitive}
            title={t('search.caseSensitive')}
            aria-label={t('search.caseSensitive')}
            onClick={() => setCaseSensitive(!caseSensitive)}
          >
            <CaseSensitive size={16} />
          </button>
          <button type="submit" className="vs-btn-ghost" disabled={!q || !snapshotDigest}>
            {t('search.submit')}
          </button>
        </div>
        <div className="vs-search-status" role="status">
          {!snapshotDigest
            ? t('search.changed')
            : error
              ? t(
                  error === 'changed'
                    ? 'search.changed'
                    : error === 'timeout'
                      ? 'search.timeout'
                      : 'search.failed',
                )
              : loading
                ? t('search.loading')
                : result
                  ? t('search.resultStatus', {
                      matches: result.data.totalMatches,
                      files: result.data.searchedFileCount,
                      skipped: result.data.skippedFileCount,
                    }) + (result.data.truncated ? ' ' + t('search.partial') : '')
                  : files > 80
                    ? t('search.enterForLargeReview')
                    : null}
        </div>
      </form>
      <div className="vs-search-results">
        {result?.data.groups.map((group) => (
          <section key={group.fileId} className="vs-search-group" aria-label={group.path}>
            <h3 title={group.path}>{group.path}</h3>
            {group.matches.map((match, index) => (
              <button
                key={index}
                type="button"
                className="vs-search-result"
                data-testid="code-search-result"
                onClick={() => select(group, match)}
              >
                <span className="vs-search-coordinate">
                  {match.matchSide === 'old'
                    ? t('search.oldCoordinate', { line: match.oldLine })
                    : match.newLine}
                </span>
                <code>
                  {match.lineText.slice(0, match.matchStart)}
                  <mark>{match.lineText.slice(match.matchStart, match.matchEnd)}</mark>
                  {match.lineText.slice(match.matchEnd)}
                </code>
              </button>
            ))}
          </section>
        ))}
      </div>
      {resizeHandle}
    </aside>
  );
}
