import { create } from 'zustand';
import type { DiffFileSummary, DiffScope } from '../../shared/types.js';
import type { CommentIntentTag } from '../commentTags.js';
import type { DraftLineSelection } from '../components/diff/types.js';

type Range = Pick<DraftLineSelection, 'side' | 'startLine' | 'endLine'>;
interface Draft {
  body: string;
  tag: CommentIntentTag;
}

interface FileDrafts {
  selection?: DraftLineSelection | null;
  forms?: Record<string, Draft>;
  expanded?: boolean;
}

export function diffDraftKey(
  workspacePath: string,
  scope: DiffScope,
  file: Pick<DiffFileSummary, 'id' | 'fingerprint'>,
) {
  return JSON.stringify([workspacePath, scope, file.id, file.fingerprint]);
}

export function draftRangeKey(range: Range, commentId?: string) {
  return JSON.stringify([range.side, range.startLine, range.endLine, commentId ?? null]);
}

export function isDiffPinned(drafts?: FileDrafts) {
  return Boolean(drafts?.selection || drafts?.expanded || Object.keys(drafts?.forms ?? {}).length);
}

export const useDiffDraftStore = create<{
  files: Record<string, FileDrafts>;
  select: (fileKey: string, selection: DraftLineSelection) => void;
  setForm: (fileKey: string, rangeKey: string, draft: Draft | null) => void;
  finishNew: (fileKey: string, rangeKey: string, saved?: Draft) => void;
  pinExpanded: (fileKey: string) => void;
}>((set) => ({
  files: {},
  select: (fileKey, selection) =>
    set((s) => ({
      files: { ...s.files, [fileKey]: { ...s.files[fileKey], selection } },
    })),
  setForm: (fileKey, rangeKey, draft) =>
    set((s) => {
      const file = s.files[fileKey];
      const forms = { ...file?.forms };
      if (draft) forms[rangeKey] = draft;
      else delete forms[rangeKey];
      return { files: { ...s.files, [fileKey]: { ...file, forms } } };
    }),
  finishNew: (fileKey, rangeKey, saved) =>
    set((s) => {
      const file = s.files[fileKey];
      if (!file || (saved && file.forms?.[rangeKey] !== saved)) return s;
      const forms = { ...file.forms };
      delete forms[rangeKey];
      const selection =
        file.selection && draftRangeKey(file.selection) === rangeKey ? null : file.selection;
      return { files: { ...s.files, [fileKey]: { ...file, forms, selection } } };
    }),
  pinExpanded: (fileKey) =>
    set((s) => ({
      files: { ...s.files, [fileKey]: { ...s.files[fileKey], expanded: true } },
    })),
}));
