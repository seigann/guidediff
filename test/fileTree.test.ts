import { describe, expect, it } from 'vitest';
import { categorizeFilePath } from '../src/shared/diffParser.js';
import {
  buildCompactedFileTree,
  collectFolderKeys,
  formatCompactFolderLabel,
  groupFilesByCategory,
  scoreFileSearch,
  splitPathParts,
} from '../src/shared/fileTree.js';
import type { DiffFileSummary } from '../src/shared/types.js';

function makeFile(path: string, overrides: Partial<DiffFileSummary> = {}): DiffFileSummary {
  const repoId = overrides.repoId ?? 'ui-core';
  const repoName = overrides.repoName ?? 'ui-core';
  return {
    id: `${repoId}:${path}`,
    repoId,
    repoName,
    path,
    prefixedPath: `${repoName}/${path}`,
    status: 'modified',
    category: categorizeFilePath(path),
    additions: 10,
    deletions: 2,
    isBinary: false,
    fingerprint: `fp-${path}`,
    patchLoaded: true,
    viewedStatus: 'unviewed',
    ...overrides,
  };
}

describe('categorizeFilePath (Code / Tests / Generated)', () => {
  it('classifies source code, tests (including snapshots), and generated/lock/dist files', () => {
    expect(categorizeFilePath('packages/designer/src/Designer.tsx')).toBe('code');
    expect(categorizeFilePath('packages/shared/src/pinpoint/actions/config.ts')).toBe('code');

    expect(categorizeFilePath('packages/designer/test/designerPinpoint.spec.tsx')).toBe('test');
    expect(categorizeFilePath('src/__test__/widget.test.ts')).toBe('test');
    expect(
      categorizeFilePath(
        'apps/viewer-test/test/snapshots/table-event/detail/body-contextmenu.json',
      ),
    ).toBe('test');

    expect(categorizeFilePath('pnpm-lock.yaml')).toBe('generated');
    expect(categorizeFilePath('package-lock.json')).toBe('generated');
    expect(categorizeFilePath('Cargo.lock')).toBe('generated');
    expect(categorizeFilePath('packages/web/dist/bundle.js')).toBe('generated');
    expect(categorizeFilePath('vendor/lib.min.js')).toBe('generated');
  });

  it('uses the same categories for path-only commit summaries and classified diff files', () => {
    const paths = [
      'src\\widget.ts',
      'src\\__tests__\\widget.SPEC.ts',
      'src\\__tests__\\widget.snap',
      'packages\\web\\dist\\bundle.test.js',
      'pnpm-lock.yaml',
    ];
    const summaries = paths.map((path) => ({ path }));
    const classified = paths.map((path) => makeFile(path));
    expect(groupFilesByCategory(summaries)).toEqual({
      code: summaries.slice(0, 1),
      test: summaries.slice(1, 2),
      generated: summaries.slice(2),
    });
    expect(groupFilesByCategory(classified)).toEqual({
      code: classified.slice(0, 1),
      test: classified.slice(1, 2),
      generated: classified.slice(2),
    });
  });
});

describe('buildCompactedFileTree', () => {
  it('compacts single-child directory chains and aggregates folder line stats & viewed counts', () => {
    const files = [
      makeFile('apps/viewer-test/src/table-event/scenarios.ts', {
        additions: 0,
        deletions: 1,
        viewedStatus: 'viewed',
      }),
      makeFile('packages/designer/src/features/designer/Designer.tsx', {
        additions: 12,
        deletions: 1,
      }),
      makeFile('packages/designer/src/features/designer/DesignerPinpoint.tsx', {
        additions: 6,
        deletions: 0,
      }),
      makeFile('packages/designer/src/index.tsx', {
        additions: 28,
        deletions: 1,
      }),
      makeFile('README.md', {
        additions: 4,
        deletions: 0,
      }),
    ];

    const tree = buildCompactedFileTree(files, 'ui-core:code');

    // Root should have 2 folders (apps/... and packages/designer/src) + 1 root file (README.md)
    expect(tree).toHaveLength(3);

    const appsFolder = tree[0];
    expect(appsFolder.kind).toBe('folder');
    if (appsFolder.kind === 'folder') {
      expect(appsFolder.label).toBe('apps/viewer-test/src/table-event');
      expect(appsFolder.additions).toBe(0);
      expect(appsFolder.deletions).toBe(1);
      expect(appsFolder.fileCount).toBe(1);
      expect(appsFolder.viewedCount).toBe(1);
      expect(appsFolder.children).toHaveLength(1);
    }

    const pkgFolder = tree[1];
    expect(pkgFolder.kind).toBe('folder');
    if (pkgFolder.kind === 'folder') {
      // packages -> designer -> src compacted because packages & designer have no direct files
      expect(pkgFolder.label).toBe('packages/designer/src');
      expect(pkgFolder.additions).toBe(46);
      expect(pkgFolder.deletions).toBe(2);
      expect(pkgFolder.fileCount).toBe(3);
      // Children: compacted folder "features/designer" + file "index.tsx"
      expect(pkgFolder.children).toHaveLength(2);
      const nested = pkgFolder.children[0];
      expect(nested.kind).toBe('folder');
      if (nested.kind === 'folder') {
        expect(nested.label).toBe('features/designer');
        expect(nested.additions).toBe(18);
        expect(nested.deletions).toBe(1);
      }
    }

    const readme = tree[2];
    expect(readme.kind).toBe('file');
    if (readme.kind === 'file') {
      expect(readme.name).toBe('README.md');
    }

    const folderKeys = collectFolderKeys(tree);
    expect(folderKeys).toEqual([
      'ui-core:code:apps/viewer-test/src/table-event',
      'ui-core:code:packages/designer/src',
      'ui-core:code:packages/designer/src/features/designer',
    ]);
  });

  it('abbreviates long compacted folder labels and splits path parts cleanly', () => {
    expect(formatCompactFolderLabel('apps/viewer-test/src/table-event', 24)).toBe(
      '.../src/table-event',
    );
    expect(formatCompactFolderLabel('src/ui', 24)).toBe('src/ui');

    expect(splitPathParts('packages/designer/src/Designer.tsx')).toEqual({
      dirPrefix: 'packages/designer/src/',
      baseName: 'Designer.tsx',
    });
    expect(splitPathParts('pnpm-lock.yaml')).toEqual({
      dirPrefix: '',
      baseName: 'pnpm-lock.yaml',
    });
  });

  it('groups by category and ranks basename matches above fuzzy path matches', () => {
    const f1 = makeFile('packages/designer/src/Designer.tsx');
    const f2 = makeFile('packages/designer/test/designerPinpoint.spec.tsx');
    const f3 = makeFile('pnpm-lock.yaml');

    const grouped = groupFilesByCategory([f1, f2, f3]);
    expect(grouped.code).toHaveLength(1);
    expect(grouped.test).toHaveLength(1);
    expect(grouped.generated).toHaveLength(1);

    const exactScore = scoreFileSearch(f1, 'Designer.tsx') ?? 0;
    const prefixScore = scoreFileSearch(f1, 'design') ?? 0;
    const fuzzyScore = scoreFileSearch(f1, 'pdsdt') ?? 0;
    const miss = scoreFileSearch(f1, 'zzzzzz');

    expect(exactScore).toBeGreaterThan(prefixScore);
    expect(prefixScore).toBeGreaterThan(fuzzyScore);
    expect(fuzzyScore).toBeGreaterThan(0);
    expect(miss).toBeNull();
  });
});
