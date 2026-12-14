import type { DiffScope, StreamMode } from '../../shared/types.js';

export interface InitialUrlState {
  wsPath: string;
  scope: DiffScope;
  initialView: StreamMode | null;
}

export function readInitialUrlState(search?: string): InitialUrlState {
  const rawSearch =
    search !== undefined ? search : typeof window !== 'undefined' ? window.location.search : '';

  if (!rawSearch) {
    return { wsPath: '', scope: 'branch', initialView: null };
  }

  try {
    const params = new URLSearchParams(rawSearch);
    const wsPath = params.get('ws') || '';
    const scope: DiffScope = params.get('scope') === 'uncommitted' ? 'uncommitted' : 'branch';
    const rawView = params.get('view');
    const initialView: StreamMode | null =
      rawView === 'guide' || rawView === 'all' ? rawView : null;
    return { wsPath, scope, initialView };
  } catch {
    return { wsPath: '', scope: 'branch', initialView: null };
  }
}

export function syncReviewUrl(nextWs: string, nextScope: DiffScope, nextView?: StreamMode): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (nextWs) url.searchParams.set('ws', nextWs);
    else url.searchParams.delete('ws');
    url.searchParams.set('scope', nextScope);
    if (nextView) url.searchParams.set('view', nextView);
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore history restrictions in non-standard environments
  }
}
