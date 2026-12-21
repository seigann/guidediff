import { isGlobalComment } from '../shared/commentFormat.js';
import type { ReviewComment, WorkspaceTopology } from '../shared/types.js';
import { getCurrentFileFingerprint } from './gitDiff.js';

export function getCommentFileFingerprint(
  topology: WorkspaceTopology,
  comment: ReviewComment,
): Promise<string | null> {
  if (isGlobalComment(comment)) return Promise.resolve(null);
  const member = topology.members.find((repo) => repo.id === comment.repoId);
  if (!member) return Promise.resolve(null);
  return getCurrentFileFingerprint({ member, scope: comment.scope, filePath: comment.filePath });
}
