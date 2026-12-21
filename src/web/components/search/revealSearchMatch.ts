import { parsePatchFiles } from '@pierre/diffs';
import type { SearchGroup, SearchMatch } from '../../../shared/codeSearch.js';
import type { DiffFileSummary, FocusedFileViewMode } from '../../../shared/types.js';
import { ApiError, fetchCodeSearch, fetchFileContent } from '../../api.js';
import i18n from '../../i18n.js';
import { selectEffectiveWs, useReviewStore } from '../../store/reviewStore.js';
import { patchLines } from '../diff/annotationMapper.js';
import type { FlashLineTarget } from '../diff/types.js';
import type { SearchRequest } from './WorkspaceSearch.js';

function patchKind(file: DiffFileSummary, side: 'old' | 'new', line: number, hit: SearchMatch) {
  if (!file.rawPatch) return;
  try {
    const parsed = parsePatchFiles(file.rawPatch)[0]?.files[0];
    if (!parsed) return;
    for (const { number, tone, text } of patchLines(parsed, side)) {
      if (number > line) break;
      if (
        number === line &&
        text?.slice(hit.lineOffset, hit.lineOffset + hit.lineText.length) === hit.lineText
      ) {
        return tone === 'context'
          ? 'context'
          : tone === 'add'
            ? 'change-addition'
            : 'change-deletion';
      }
    }
  } catch {
    // Full-file hits can still be revealed in the corresponding text view.
  }
}

export async function revealSearchMatch(
  request: SearchRequest,
  group: SearchGroup,
  hit: SearchMatch,
  signal: AbortSignal,
  autoMarkViewed: boolean,
) {
  const current = () => useReviewStore.getState();
  const sameSnapshot = () => {
    const state = current();
    return (
      state.scope === request.scope &&
      selectEffectiveWs(state) === request.ws &&
      state.review?.searchSnapshotDigest === request.snapshotDigest
    );
  };
  const warn = (message: 'changed' | 'unreachable' | 'loadManually') => {
    if (!signal.aborted)
      current().showToast(
        i18n.t(
          ('search.' + message) as 'search.changed' | 'search.unreachable' | 'search.loadManually',
        ),
        true,
      );
  };

  if (!sameSnapshot()) return warn('changed');
  let file = current()
    .review?.repos.flatMap((repo) => repo.files)
    .find((candidate) => candidate.id === hit.fileId);
  if (!file || group.fileId !== hit.fileId) return warn('changed');
  const side = hit.matchSide === 'old' ? 'old' : 'new';
  const line = side === 'old' ? hit.oldLine : hit.newLine;
  if (line === null) return warn('unreachable');

  try {
    await fetchCodeSearch({ ...request, fileId: file.id, limit: 1 }, signal);
    if (signal.aborted) return;
    if (!sameSnapshot()) return warn('changed');

    let view: FocusedFileViewMode = 'diff';
    let kind: NonNullable<FlashLineTarget['search']>['kind'] =
      hit.matchSide === 'context'
        ? 'context'
        : side === 'old'
          ? 'change-deletion'
          : 'change-addition';
    let content: string | undefined;
    if (request.mode === 'diff' && !file.patchLoaded && file.lazyReason === 'budget') {
      await current().loadLazyDiff(file, signal);
      if (signal.aborted) return;
      if (!sameSnapshot()) return warn('changed');
      const id = file.id;
      file = current()
        .review?.repos.flatMap((repo) => repo.files)
        .find((candidate) => candidate.id === id);
      if (!file?.patchLoaded) return warn('unreachable');
    }
    if (request.mode === 'files') {
      const row = patchKind(file, side, line, hit);
      if (row) kind = row;
      else {
        if (group.fullFileTooLarge) return warn('unreachable');
        view = side === 'old' ? 'original' : 'current';
        kind = 'context';
        const loaded = await fetchFileContent(
          request.ws,
          file.repoId,
          file.path,
          request.scope,
          side,
          file.oldPath,
          {
            fingerprint: file.fingerprint,
            signal,
          },
        );
        if (signal.aborted) return;
        if (!sameSnapshot()) return warn('changed');
        if (
          loaded.truncated ||
          loaded.available === false ||
          line > loaded.lines.length ||
          loaded.lines[line - 1].slice(hit.lineOffset, hit.lineOffset + hit.lineText.length) !==
            hit.lineText
        ) {
          return warn('unreachable');
        }
        content = loaded.lines.join('\n');
      }
    }

    const id = file.id;
    if (view === 'diff') {
      current().selectStreamMode('all', autoMarkViewed);
      if (file.viewedStatus === 'viewed' && current().onlyUnviewed) current().toggleOnlyUnviewed();
      current().scrollToFileInCurrentStream(id, autoMarkViewed);
      if (!file.patchLoaded) warn('loadManually');
    } else {
      const sideKey = side === 'old' ? 'oldText' : 'newText';
      useReviewStore.setState((state) => ({
        fileContentCache: {
          ...state.fileContentCache,
          [id]: { ...state.fileContentCache[id], [sideKey]: content },
        },
      }));
      current().setFocusedViewMode(id, view);
      current().openFocusedTab(id, autoMarkViewed);
    }
    useReviewStore.setState((state) => ({
      flashLineTarget: {
        fileId: id,
        side,
        line,
        nonce: (state.flashLineTarget?.nonce ?? 0) + 1,
        search: {
          view,
          kind,
          start: hit.lineOffset + hit.matchStart,
          end: hit.lineOffset + hit.matchEnd,
          source: 'workspace',
        },
      },
    }));
  } catch (err) {
    warn(
      err instanceof ApiError && (err.status === 409 || err.status === 404)
        ? 'changed'
        : 'unreachable',
    );
  }
}
