import {
  GLOBAL_COMMENT_FILE_PATH,
  GLOBAL_COMMENT_REPO_ID,
  type ReviewComment,
} from './types.js';

export function isGlobalComment(
  comment: Pick<ReviewComment, 'repoId' | 'filePath'>,
): boolean {
  return (
    comment.repoId === GLOBAL_COMMENT_REPO_ID ||
    comment.filePath === GLOBAL_COMMENT_FILE_PATH
  );
}

export function isFileLevelComment(
  comment: Pick<ReviewComment, 'repoId' | 'filePath' | 'startLine' | 'endLine'>,
): boolean {
  return !isGlobalComment(comment) && comment.startLine === 0 && comment.endLine === 0;
}

/**
 * Deterministic content snapshot string used to detect whether a comment
 * has been modified since its last delivery.
 */
export function computeCommentSnapshot(
  comment: Pick<
    ReviewComment,
    'repoId' | 'filePath' | 'side' | 'startLine' | 'endLine' | 'body'
  >,
): string {
  return JSON.stringify({
    repoId: comment.repoId,
    filePath: comment.filePath,
    side: comment.side,
    startLine: comment.startLine,
    endLine: comment.endLine,
    body: comment.body.trim(),
  });
}

export function isCommentUnsent(comment: ReviewComment): boolean {
  if (!comment.body.trim()) return false;
  const current = computeCommentSnapshot(comment);
  return comment.sentSnapshot !== current;
}

export function getUnsentComments(comments: ReviewComment[]): ReviewComment[] {
  return comments.filter(isCommentUnsent);
}

export interface FormatNotesOptions {
  isMultiRepo: boolean;
  workspaceName?: string;
  headerNote?: string;
  footerNote?: string;
}

function formatSingleCommentBlock(
  comment: ReviewComment,
  isMultiRepo: boolean,
): string {
  const lines: string[] = [];
  if (isGlobalComment(comment)) {
    lines.push('Scope: Global Review Note');
  } else {
    if (isMultiRepo) {
      lines.push(`Repo: ${comment.repoName}`);
    }
    lines.push(`File: ${comment.prefixedPath}`);

    if (comment.startLine === 0 && comment.endLine === 0) {
      lines.push('Scope: File-level');
    } else {
      const sideSuffix = comment.side === 'old' ? ' (old)' : '';
      if (comment.startLine === comment.endLine) {
        lines.push(`Line: ${comment.startLine}${sideSuffix}`);
      } else {
        lines.push(`Lines: ${comment.startLine}-${comment.endLine}${sideSuffix}`);
      }
    }
  }

  if (comment.codeSnippet && comment.codeSnippet.trim().length > 0) {
    const snippetLines = comment.codeSnippet
      .replace(/\r\n/g, '\n')
      .split('\n')
      .slice(0, 8);
    lines.push('Context:');
    for (const s of snippetLines) {
      lines.push(`> ${s}`);
    }
  }

  const normalizedBody = comment.body.trim().replace(/\r\n/g, '\n');
  if (normalizedBody.includes('\n')) {
    lines.push('User comment:');
    lines.push(normalizedBody);
  } else {
    const escaped = normalizedBody.replace(/"/g, '\\"');
    lines.push(`User comment: "${escaped}"`);
  }

  return lines.join('\n');
}

export function formatReviewNotes(
  comments: ReviewComment[],
  options: FormatNotesOptions,
): string {
  if (comments.length === 0) return '';

  const sorted = [...comments].sort((a, b) => {
    const repoCmp = a.repoName.localeCompare(b.repoName);
    if (repoCmp !== 0) return repoCmp;
    const pathCmp = a.prefixedPath.localeCompare(b.prefixedPath);
    if (pathCmp !== 0) return pathCmp;
    if (a.startLine !== b.startLine) return a.startLine - b.startLine;
    return a.createdAt.localeCompare(b.createdAt);
  });

  const parts: string[] = [];
  const header = options.headerNote?.trim();
  if (header) {
    parts.push(header);
  } else {
    const scopeLabel = options.workspaceName ? ` (${options.workspaceName})` : '';
    parts.push(`Code Review Notes${scopeLabel} (${sorted.length}):`);
  }

  const blocks = sorted.map((c) =>
    formatSingleCommentBlock(c, options.isMultiRepo),
  );
  parts.push(blocks.join('\n\n---\n\n'));

  const footer = options.footerNote?.trim();
  if (footer) {
    parts.push(footer);
  }

  return parts.join('\n\n');
}
