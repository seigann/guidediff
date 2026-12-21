import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StateStore } from '../src/server/stateStore.js';
import {
  computeCommentSnapshot,
  formatReviewNotes,
  getUnsentComments,
  isCommentUnsent,
} from '../src/shared/commentFormat.js';
import { buildGuideSyncFooter } from '../src/shared/guideFormat.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('comment formatting & sent-snapshot dedup', () => {
  it('formats multi-repo & single-repo comments with single line and range blocks', async () => {
    const stateDir = await makeTempDir('ord-cmt-');
    const store = new StateStore(stateDir);
    const ws = '/tmp/fake-workspace';

    const { comment: c1 } = await store.addComment({
      workspacePath: ws,
      scope: 'branch',
      repoId: 'ui-core',
      repoName: 'ui-core',
      filePath: 'packages/shared/src/a.ts',
      prefixedPath: 'ui-core/packages/shared/src/a.ts',
      side: 'new',
      startLine: 12,
      endLine: 12,
      codeSnippet: '12: const x = list[0];',
      body: '需要处理空数组边界',
    });

    const { comment: c2 } = await store.addComment({
      workspacePath: ws,
      scope: 'branch',
      repoId: 'web-app',
      repoName: 'web-app',
      filePath: 'src/widget.tsx',
      prefixedPath: 'web-app/src/widget.tsx',
      side: 'new',
      startLine: 45,
      endLine: 40, // intentionally reversed to test normalization
      body: '抽取成纯函数方便单测',
    });

    expect(c2.startLine).toBe(40);
    expect(c2.endLine).toBe(45);

    const multiText = formatReviewNotes([c1, c2], {
      isMultiRepo: true,
      workspaceName: 'feat-table-actions',
    });
    expect(multiText).toContain('Repo: ui-core');
    expect(multiText).toContain('File: ui-core/packages/shared/src/a.ts');
    expect(multiText).toContain('Line: 12');
    expect(multiText).toContain('> 12: const x = list[0];');
    expect(multiText).toContain('User comment: "需要处理空数组边界"');
    expect(multiText).toContain('Repo: web-app');
    expect(multiText).toContain('Lines: 40-45');

    const singleText = formatReviewNotes([c1], {
      isMultiRepo: false,
      workspaceName: 'single-repo',
    });
    expect(singleText).not.toContain('Repo:');
  });

  it('tracks sentSnapshot and re-queues edited comments for next delivery round', async () => {
    const stateDir = await makeTempDir('ord-dedup-');
    const store = new StateStore(stateDir);
    const ws = '/tmp/fake-workspace-2';

    const { comment: c1 } = await store.addComment({
      workspacePath: ws,
      scope: 'branch',
      repoId: 'r1',
      repoName: 'r1',
      filePath: 'a.ts',
      prefixedPath: 'a.ts',
      side: 'new',
      startLine: 5,
      endLine: 5,
      body: '第一轮备注',
    });
    const { comment: c2 } = await store.addComment({
      workspacePath: ws,
      scope: 'branch',
      repoId: 'r1',
      repoName: 'r1',
      filePath: 'b.ts',
      prefixedPath: 'b.ts',
      side: 'new',
      startLine: 10,
      endLine: 12,
      body: '保留草稿',
    });

    // Mark only c1 sent
    const afterSend = await store.markCommentsSent({
      workspacePath: ws,
      scope: 'branch',
      frozenComments: [{ id: c1.id, frozenSnapshot: computeCommentSnapshot(c1) }],
      sentTo: 'bot:dev-bot (Home)',
    });

    const sentC1 = afterSend.find((c) => c.id === c1.id)!;
    const unsentAfterSend = getUnsentComments(afterSend);
    expect(isCommentUnsent(sentC1)).toBe(false);
    expect(unsentAfterSend.map((c) => c.id)).toEqual([c2.id]);

    // Edit c1 -> its snapshot changes, so it becomes unsent again
    const { comments: afterEdit } = await store.updateComment({
      workspacePath: ws,
      commentId: c1.id,
      body: '第一轮备注（补充要求）',
    });
    expect(
      getUnsentComments(afterEdit)
        .map((c) => c.id)
        .sort(),
    ).toEqual([c1.id, c2.id].sort());
  });

  it('formats global review notes and file-level notes cleanly without bogus Line: 0', async () => {
    const stateDir = await makeTempDir('ord-global-');
    const store = new StateStore(stateDir);
    const ws = '/tmp/fake-workspace-3';

    const { comment: globalCmt } = await store.addComment({
      workspacePath: ws,
      scope: 'branch',
      repoId: '__global__',
      repoName: 'iter-demo',
      filePath: '__global__',
      prefixedPath: '__global__',
      side: 'new',
      startLine: 0,
      endLine: 0,
      body: '整体结构清晰，补齐边界测试即可合入',
    });

    const { comment: fileCmt } = await store.addComment({
      workspacePath: ws,
      scope: 'branch',
      repoId: 'ui-core',
      repoName: 'ui-core',
      filePath: 'packages/designer/src/Designer.tsx',
      prefixedPath: 'ui-core/packages/designer/src/Designer.tsx',
      side: 'new',
      startLine: 0,
      endLine: 0,
      body: '建议拆分 action props 适配逻辑',
    });

    const formatted = formatReviewNotes([globalCmt, fileCmt], {
      isMultiRepo: true,
      workspaceName: 'feat-table-actions',
    });
    expect(formatted).toContain('Scope: Global Review Note');
    expect(formatted).toContain('Scope: File-level');
    expect(formatted).not.toContain('Line: 0');
    expect(formatted).not.toContain('File: __global__');
    expect(formatted).not.toContain('[guidediff-pair]');

    // With footerNote (Paired delivery): appends POSIX-escaped guide sync footer
    const footer = buildGuideSyncFooter("/tmp/repo's-ws", 'branch');
    const withFooter = formatReviewNotes([fileCmt], {
      isMultiRepo: true,
      workspaceName: 'feat-table-actions',
      footerNote: footer,
    });
    expect(withFooter).toContain('[guidediff-pair]');
    expect(withFooter).toContain("'/tmp/repo'\\''s-ws'");
    expect(withFooter).toContain('--scope branch');
  });
});
