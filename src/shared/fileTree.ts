import { categorizeFilePath } from './diffParser.js';
import type { DiffFileSummary, FileCategory } from './types.js';

export interface FileTreeFolderNode {
  kind: 'folder';
  /** Unique key within repo/group scope */
  key: string;
  /** Full directory path relative to repo root */
  fullPath: string;
  /** Compacted segment label (e.g. "apps/viewer-test/src/table-event") */
  label: string;
  /** Aggregated stats for all files inside this folder */
  additions: number;
  deletions: number;
  fileCount: number;
  viewedCount: number;
  children: FileTreeNode[];
}

export interface FileTreeFileNode {
  kind: 'file';
  key: string;
  name: string;
  file: DiffFileSummary;
}

export type FileTreeNode = FileTreeFolderNode | FileTreeFileNode;

interface MutableDir {
  segment: string;
  fullPath: string;
  dirs: Map<string, MutableDir>;
  files: DiffFileSummary[];
}

function getOrCreateDir(parent: MutableDir, segment: string): MutableDir {
  const existing = parent.dirs.get(segment);
  if (existing) return existing;
  const fullPath = parent.fullPath ? `${parent.fullPath}/${segment}` : segment;
  const created: MutableDir = {
    segment,
    fullPath,
    dirs: new Map(),
    files: [],
  };
  parent.dirs.set(segment, created);
  return created;
}

function compactDir(dir: MutableDir, keyPrefix: string): FileTreeFolderNode {
  let label = dir.segment;
  let current = dir;

  // Compact single-child directory chains (no direct files and exactly 1 subdirectory)
  while (current.files.length === 0 && current.dirs.size === 1) {
    const onlyChild = current.dirs.values().next().value as MutableDir;
    label = `${label}/${onlyChild.segment}`;
    current = onlyChild;
  }

  const childFolders = Array.from(current.dirs.values())
    .sort((a, b) => a.segment.localeCompare(b.segment))
    .map((d) => compactDir(d, keyPrefix));

  const childFiles: FileTreeFileNode[] = [...current.files]
    .sort((a, b) => {
      const aName = a.path.split('/').pop() ?? a.path;
      const bName = b.path.split('/').pop() ?? b.path;
      return aName.localeCompare(bName);
    })
    .map((file) => ({
      kind: 'file',
      key: file.id,
      name: file.path.split('/').pop() ?? file.path,
      file,
    }));

  const children: FileTreeNode[] = [...childFolders, ...childFiles];

  let additions = 0;
  let deletions = 0;
  let fileCount = 0;
  let viewedCount = 0;

  for (const child of children) {
    if (child.kind === 'folder') {
      additions += child.additions;
      deletions += child.deletions;
      fileCount += child.fileCount;
      viewedCount += child.viewedCount;
    } else {
      additions += child.file.additions;
      deletions += child.file.deletions;
      fileCount += 1;
      if (child.file.viewedStatus === 'viewed') {
        viewedCount += 1;
      }
    }
  }

  return {
    kind: 'folder',
    key: `${keyPrefix}:${current.fullPath}`,
    fullPath: current.fullPath,
    label,
    additions,
    deletions,
    fileCount,
    viewedCount,
    children,
  };
}

/**
 * Build a path-compacted directory tree from flat DiffFileSummary entries.
 * Single-child intermediate directories are merged into one folder row
 * (e.g. "apps/viewer-test/src/table-event") with aggregated additions/deletions.
 */
export function buildCompactedFileTree(
  files: DiffFileSummary[],
  keyPrefix = 'root',
): FileTreeNode[] {
  const root: MutableDir = {
    segment: '',
    fullPath: '',
    dirs: new Map(),
    files: [],
  };

  for (const file of files) {
    const normalized = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length <= 1) {
      root.files.push(file);
      continue;
    }
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      cursor = getOrCreateDir(cursor, parts[i]);
    }
    cursor.files.push(file);
  }

  const folderNodes = Array.from(root.dirs.values())
    .sort((a, b) => a.segment.localeCompare(b.segment))
    .map((d) => compactDir(d, keyPrefix));

  const fileNodes: FileTreeFileNode[] = [...root.files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((file) => ({
      kind: 'file',
      key: file.id,
      name: file.path.split('/').pop() ?? file.path,
      file,
    }));

  return [...folderNodes, ...fileNodes];
}

/**
 * Collect all folder keys recursively from a FileTreeNode list.
 */
export function collectFolderKeys(nodes: FileTreeNode[]): string[] {
  const keys: string[] = [];
  const walk = (list: FileTreeNode[]) => {
    for (const node of list) {
      if (node.kind === 'folder') {
        keys.push(node.key);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return keys;
}

/**
 * Abbreviate long compacted folder labels for narrow 256px sidebars while keeping
 * the trailing two meaningful segments visible (full path stays in tooltip).
 */
export function formatCompactFolderLabel(label: string, maxChars = 24): string {
  if (label.length <= maxChars) return label;
  const parts = label.split('/');
  if (parts.length >= 3) {
    const tail2 = `.../${parts.slice(-2).join('/')}`;
    if (tail2.length <= maxChars + 4) return tail2;
    return `.../${parts[parts.length - 1]}`;
  }
  return label;
}

/**
 * Split a repo-relative or repo-prefixed file path into muted directory prefix
 * (including trailing slash) and bold basename.
 */
export function splitPathParts(filePath: string): { dirPrefix: string; baseName: string } {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  if (idx < 0) return { dirPrefix: '', baseName: normalized };
  return {
    dirPrefix: normalized.slice(0, idx + 1),
    baseName: normalized.slice(idx + 1),
  };
}

export const FILE_CATEGORY_ORDER = ['code', 'test', 'generated'] as const;

/** Group files into category buckets, preserving input order within each bucket. */
export function groupFilesByCategory<T extends { path: string; category?: FileCategory }>(
  files: readonly T[],
): Record<FileCategory, T[]> {
  const result: Record<FileCategory, T[]> = {
    code: [],
    test: [],
    generated: [],
  };
  for (const f of files) {
    result[f.category ?? categorizeFilePath(f.path)].push(f);
  }
  return result;
}

/**
 * Score a file against a search query (supports substring and fuzzy character match).
 * Returns null if no match, or a positive score where higher is better.
 */
export function scoreFileSearch(
  file: Pick<DiffFileSummary, 'path' | 'prefixedPath' | 'repoName'>,
  rawQuery: string,
): number | null {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 1;

  const base = (file.path.split('/').pop() ?? file.path).toLowerCase();
  const full = file.prefixedPath.toLowerCase();

  if (base === q) return 1000;
  if (base.startsWith(q)) return 800 - (base.length - q.length);
  const baseIdx = base.indexOf(q);
  if (baseIdx >= 0) return 600 - baseIdx;
  const fullIdx = full.indexOf(q);
  if (fullIdx >= 0) return 400 - Math.min(fullIdx, 200);

  // Fuzzy subsequence match on full path
  let qi = 0;
  let consecutive = 0;
  let bonus = 0;
  for (let i = 0; i < full.length && qi < q.length; i += 1) {
    if (full[i] === q[qi]) {
      qi += 1;
      consecutive += 1;
      bonus += consecutive * 3;
    } else {
      consecutive = 0;
    }
  }
  if (qi === q.length) {
    return 100 + bonus;
  }
  return null;
}
