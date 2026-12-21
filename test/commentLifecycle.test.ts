import { describe, expect, it } from 'vitest';
import { computeCommentSnapshot } from '../src/shared/commentFormat.js';
import {
  type CommentAnchor,
  deriveCommentLifecycle,
  FILE_OUTSIDE_SCOPE,
} from '../src/shared/commentLifecycle.js';
import type { ReviewComment } from '../src/shared/types.js';

const note: ReviewComment = {
  id: 'c1',
  workspacePath: '/demo',
  scope: 'branch',
  repoId: 'repo',
  repoName: 'repo',
  filePath: 'file.ts',
  prefixedPath: 'file.ts',
  side: 'new',
  startLine: 300,
  endLine: 301,
  body: 'Please fix this',
  codeSnippet: '300: const a = 1;\n301:   const b = 2;',
  sentFileFingerprint: 'original',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const sent: ReviewComment = { ...note, sentSnapshot: computeCommentSnapshot(note) };
const changedFile = { patchLoaded: true, isBinary: false, fingerprint: 'modified' };
const read = (overrides: Partial<Parameters<typeof deriveCommentLifecycle>[0]> = {}) =>
  deriveCommentLifecycle({
    comment: sent,
    scope: 'branch',
    repoScanned: true,
    file: changedFile,
    ...overrides,
  });
const unchanged = new Map([
  [20, 'changed line far above this comment'],
  [300, 'const a = 1;'],
  [301, '  const b = 2;'],
]);
const expandedAnchor: CommentAnchor = { inPatch: false, line: (number) => unchanged.get(number) };

describe('comment lifecycle evidence', () => {
  it('keeps an unchanged line 300 pending when line 20 changed and the comment was created outside hunks', () => {
    expect(read({ anchor: expandedAnchor })).toMatchObject({ phase: 'sent-pending' });
    expect(read({ anchor: { inPatch: false, line: () => undefined } })).toMatchObject({
      phase: 'sent-pending',
      unknown: true,
    });
    expect(
      read({ anchor: { inPatch: false, line: (n) => (n === 301 ? null : unchanged.get(n)) } }),
    ).toMatchObject({ phase: 'sent-needs-review', anchorStale: true });
  });

  it('checks interior lines, whitespace and the comment side instead of only its final anchor', () => {
    expect(
      read({
        anchor: { inPatch: true, line: (n) => (n === 300 ? '  const a = 1;' : unchanged.get(n)) },
      }),
    ).toMatchObject({ phase: 'sent-needs-review', anchorStale: false });
    const old = { ...sent, side: 'old' as const };
    old.sentSnapshot = computeCommentSnapshot(old);
    expect(
      read({ comment: old, anchor: { inPatch: true, line: (n) => unchanged.get(n) } }),
    ).toMatchObject({ phase: 'sent-pending' });
  });

  it('isolates scopes and preserves unknown, binary, global and v0.5.0 notes for manual review', () => {
    const changedAnchor = { inPatch: true, line: () => 'changed' };
    expect(read({ scope: 'uncommitted', anchor: changedAnchor })).toBeUndefined();
    expect(read({ repoScanned: false, file: undefined })).toMatchObject({
      phase: 'sent-pending',
      unknown: true,
      anchorStale: false,
    });
    expect(read({ repoScanned: false, anchor: changedAnchor })).toMatchObject({
      phase: 'sent-pending',
    });
    for (const file of [
      { ...changedFile, patchLoaded: false },
      { ...changedFile, isBinary: true },
    ]) {
      expect(read({ file, anchor: changedAnchor })).toMatchObject({
        phase: 'sent-pending',
        unknown: true,
      });
    }
    expect(
      read({ comment: { ...sent, sentFileFingerprint: undefined }, file: undefined }),
    ).toMatchObject({ phase: 'sent-pending' });
    const global = {
      ...sent,
      repoId: '__global__',
      filePath: '__global__',
      startLine: 0,
      endLine: 0,
    };
    global.sentSnapshot = computeCommentSnapshot(global);
    expect(read({ comment: global, file: undefined })).toMatchObject({
      phase: 'sent-pending',
      anchorStale: false,
    });
  });

  it('keeps edited or missing anchors actionable and never puts code changes into history', () => {
    expect(read({ file: undefined })).toEqual({ phase: 'sent-needs-review', anchorStale: true });
    expect(read({ comment: { ...sent, body: 'Follow-up' }, file: undefined })).toEqual({
      phase: 'unsent',
      anchorStale: true,
    });
    expect(read({ comment: { ...sent, body: 'Follow-up' }, anchor: expandedAnchor })).toEqual({
      phase: 'unsent',
      anchorStale: true,
    });
    expect(read({ comment: { ...sent, status: 'resolved' }, file: undefined })).toEqual({
      phase: 'history',
      anchorStale: false,
    });
    expect(
      read({ comment: { ...sent, status: 'resolved' }, scope: 'uncommitted' }),
    ).toBeUndefined();
  });

  it('uses current and acknowledged fingerprints for file-level notes and still handles rollback', () => {
    const fileNote: ReviewComment = { ...sent, startLine: 0, endLine: 0, codeSnippet: undefined };
    fileNote.sentSnapshot = computeCommentSnapshot(fileNote);
    expect(read({ comment: fileNote })).toMatchObject({ phase: 'sent-needs-review' });
    expect(
      read({ comment: { ...fileNote, acknowledgedFileFingerprint: changedFile.fingerprint } }),
    ).toMatchObject({ phase: 'sent-pending' });
    expect(
      read({
        comment: { ...fileNote, acknowledgedFileFingerprint: FILE_OUTSIDE_SCOPE },
        file: undefined,
      }),
    ).toMatchObject({ phase: 'sent-pending' });
    expect(
      read({
        comment: { ...fileNote, status: 'resolved' },
        file: { ...changedFile, fingerprint: 'original' },
      }),
    ).toMatchObject({ phase: 'history' });
    expect(
      read({ comment: fileNote, file: { ...changedFile, fingerprint: 'original' } }),
    ).toMatchObject({ phase: 'sent-pending' });
  });
});
