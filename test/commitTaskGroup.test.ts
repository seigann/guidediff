import { describe, expect, it } from 'vitest';
import { extractCommitTaskId, groupCommitsByTask } from '../src/shared/commitTaskGroup.js';
import type { CommitSummary } from '../src/shared/types.js';

describe('extractCommitTaskId', () => {
  it.each([
    ['fix: #f-7213695626 update query', '#f-7213695626'],
    ['修复【#bug-42】', '#bug-42'],
    ['(PROJ-123) update query', 'PROJ-123'],
    ['fix: FE-456.', 'FE-456'],
    ['update query (#42)', '#42'],
    ['fix: #1234', '#1234'],
  ])('extracts the task ID in %s', (subject, expected) => {
    expect(extractCommitTaskId(subject)).toBe(expected);
  });

  it('uses the first match within the highest-priority format', () => {
    expect(extractCommitTaskId('#42 PROJ-123 #f-1 #bug-42')).toBe('#f-1');
    expect(extractCommitTaskId('#42 PROJ-123 FE-456')).toBe('PROJ-123');
    expect(extractCommitTaskId('#42 #1234')).toBe('#42');
  });

  it.each([
    'fix utf-8, SHA-256bit and proj-123',
    'revert 5f7f71a0651daf7904a653f76a95ed3933f79e70',
    'revert #abcdef1 and #1234567abc',
    'release 2026-12-22',
    'skip #123456789 and A-1',
    'skip path/PROJ-123 and PROJ-123-extra',
  ])('ignores non-task tokens in %s', (subject) => {
    expect(extractCommitTaskId(subject)).toBeNull();
  });
});

function commit(subject: string, committedAtMs: number, repoId: string): CommitSummary {
  return {
    subject,
    committedAtMs,
    repoId,
    sha: String(committedAtMs),
    files: [],
    filesTruncated: false,
  };
}

describe('groupCommitsByTask', () => {
  it('groups across repositories and orders groups by their latest commit', () => {
    const older = commit('#f-7213695626 fix', 100, 'web');
    const latest = commit('#F-7213695626 #42 follow-up', 400, 'api');
    const otherTask = commit('PROJ-123 fix', 300, 'web');
    const olderOtherTask = commit('PROJ-123 start', 200, 'api');
    const unassigned = commit('update docs', 500, 'api');
    const commits = [older, otherTask, unassigned, olderOtherTask, latest];

    expect(groupCommitsByTask(commits)).toEqual({
      hasTaskGroups: true,
      groups: [
        { taskId: '#F-7213695626', commits: [latest, older] },
        { taskId: 'PROJ-123', commits: [otherTask, olderOtherTask] },
        { taskId: null, commits: [unassigned] },
      ],
    });
    expect(commits).toEqual([older, otherTask, unassigned, olderOtherTask, latest]);
  });

  it('leaves an empty or wholly unassigned list flat', () => {
    expect(groupCommitsByTask([commit('update docs', 100, 'web')])).toEqual({
      hasTaskGroups: false,
      groups: [],
    });
    expect(groupCommitsByTask([]).hasTaskGroups).toBe(false);
  });
});
