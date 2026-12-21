import { isCommentUnsent, isFileLevelComment, isGlobalComment } from './commentFormat.js';
import type { DiffFileSummary, DiffScope, ReviewComment } from './types.js';

// Acknowledging a file that vanished from the current scope must survive refresh.
export const FILE_OUTSIDE_SCOPE = 'absent';

export type CommentPhase = 'history' | 'unsent' | 'sent-pending' | 'sent-needs-review';
export interface CommentLifecycle {
  phase: CommentPhase;
  anchorStale: boolean;
  unknown?: boolean;
}

export interface CommentAnchor {
  inPatch?: boolean;
  // null is a confirmed missing line. undefined means the scan could not read it.
  line: (number: number) => string | null | undefined;
}

export function deriveCommentLifecycle(params: {
  comment: ReviewComment;
  scope: DiffScope;
  repoScanned: boolean;
  file?: Pick<DiffFileSummary, 'patchLoaded' | 'fingerprint' | 'isBinary'>;
  anchor?: CommentAnchor;
}): CommentLifecycle | undefined {
  const { comment, scope, repoScanned, file, anchor } = params;
  if (comment.scope !== scope) return;
  if (comment.status === 'resolved') return { phase: 'history', anchorStale: false };

  const global = isGlobalComment(comment);
  const fileLevel = isFileLevelComment(comment);
  const knownFile = repoScanned && (!file || (file.patchLoaded && !file.isBinary));
  const anchorStale = !global && knownFile && (!file || (!fileLevel && anchor?.inPatch === false));
  if (isCommentUnsent(comment)) return { phase: 'unsent', anchorStale };
  const pending = { phase: 'sent-pending' as const, anchorStale };
  if (global || !comment.sentFileFingerprint) return pending;
  if (!knownFile) return { ...pending, unknown: true };

  const needsReview = { phase: 'sent-needs-review' as const, anchorStale };
  const currentFingerprint = file?.fingerprint ?? FILE_OUTSIDE_SCOPE;
  const confirmedFingerprint = comment.acknowledgedFileFingerprint ?? comment.sentFileFingerprint;
  if (currentFingerprint === confirmedFingerprint) return pending;
  if (!file || fileLevel) return needsReview;
  if (!anchor || !comment.codeSnippet) return { ...pending, unknown: true };

  let line = comment.startLine;
  let complete = true;
  for (const snippet of comment.codeSnippet.replace(/\r\n/g, '\n').split('\n')) {
    if (!snippet.startsWith(line + ': ') || line > comment.endLine) {
      complete = false;
      break;
    }
    const current = anchor.line(line);
    if (current === undefined) complete = false;
    else if (current !== snippet.slice(String(line).length + 2)) return needsReview;
    line += 1;
  }

  // Older comments can contain only the first eight lines of a selection.
  return complete && line > comment.endLine ? pending : { ...pending, unknown: true };
}
