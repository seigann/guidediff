import type { CommitSummary } from './types.js';

const taskIdPatterns = [
  /(?:^|[\s([（【:：,;；])(#[a-zA-Z][a-zA-Z0-9]*-\d+)(?=$|[\s)\]）】:：,;；.。!?！？])/i,
  /(?:^|[\s([（【:：,;；])([A-Z][A-Z0-9]{1,9}-\d+)(?=$|[\s)\]）】:：,;；.。!?！？])/,
  /(?:^|[\s([（【:：,;；])(#\d{1,8})(?=$|[\s)\]）】:：,;；.。!?！？])/,
];

export function extractCommitTaskId(subject: string): string | null {
  for (const pattern of taskIdPatterns) {
    const match = pattern.exec(subject);
    if (match) return match[1];
  }
  return null;
}

interface CommitTaskGroup {
  taskId: string | null;
  commits: CommitSummary[];
}

export function groupCommitsByTask(commits: readonly CommitSummary[]): {
  hasTaskGroups: boolean;
  groups: CommitTaskGroup[];
} {
  const groupsById = new Map<string, CommitTaskGroup>();
  const otherCommits: CommitTaskGroup = { taskId: null, commits: [] };
  const ordered = [...commits].sort((a, b) => b.committedAtMs - a.committedAtMs);
  for (const commit of ordered) {
    const taskId = extractCommitTaskId(commit.subject);
    if (taskId === null) {
      otherCommits.commits.push(commit);
      continue;
    }
    const key = taskId.toLowerCase();
    const group = groupsById.get(key);
    if (group) group.commits.push(commit);
    else groupsById.set(key, { taskId, commits: [commit] });
  }

  if (groupsById.size === 0) return { hasTaskGroups: false, groups: [] };
  const groups = [...groupsById.values()];
  if (otherCommits.commits.length > 0) groups.push(otherCommits);
  return { hasTaskGroups: true, groups };
}
