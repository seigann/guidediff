import fsSync, { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RepoMember, WorkspaceTopology } from '../shared/types.js';

const IGNORED_CHILD_DIRS = new Set([
  'node_modules',
  '.turbo',
  'dist',
  'build',
  '.git',
  '.orca',
]);

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

export class WorkspacePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspacePathError';
  }
}

interface OrcaTaskFolderJson {
  id?: string;
  taskRootPath?: string;
  branchName?: string;
  members?: Array<{
    memberId?: string;
    displayName?: string;
    kind?: string;
    checkoutPath?: string;
    relativePath?: string;
    branch?: string;
  }>;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Validate and canonicalize a workspace path via fs.realpathSync.
 * Fails fast on empty paths, control characters (\n, \r, \0, etc.), missing paths, or non-directories.
 */
export function canonicalizeDirectoryPath(rawPath: string): string {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new WorkspacePathError('Workspace path is required');
  }
  if (CONTROL_CHARS_RE.test(rawPath)) {
    throw new WorkspacePathError(
      'Workspace path contains invalid control characters',
    );
  }

  const resolved = path.resolve(rawPath.trim());
  let canonical: string;
  try {
    canonical = fsSync.realpathSync(resolved);
  } catch {
    throw new WorkspacePathError(`Workspace path does not exist: ${resolved}`);
  }

  let st: fsSync.Stats;
  try {
    st = fsSync.statSync(canonical);
  } catch {
    throw new WorkspacePathError(`Workspace path does not exist: ${canonical}`);
  }
  if (!st.isDirectory()) {
    throw new WorkspacePathError(
      `Workspace path is not a directory: ${canonical}`,
    );
  }
  return canonical;
}

async function findAncestorWorkspaceRoot(
  dirPath: string,
): Promise<{ root: string; kind: 'task-folder' | 'git' } | null> {
  let current = path.dirname(dirPath);
  while (current && current !== dirPath) {
    if (await pathExists(path.join(current, '.orca-task-folder.json'))) {
      return { root: current, kind: 'task-folder' };
    }
    if (await pathExists(path.join(current, '.git'))) {
      return { root: current, kind: 'git' };
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export async function detectWorkspaceTopology(
  rawPath: string,
): Promise<WorkspaceTopology> {
  const rootPath = canonicalizeDirectoryPath(rawPath);
  const baseName = path.basename(rootPath);

  // 1. Multi-repo Orca Task Folder (.orca-task-folder.json)
  const taskFolderFile = path.join(rootPath, '.orca-task-folder.json');
  if (await pathExists(taskFolderFile)) {
    let parsed: OrcaTaskFolderJson;
    try {
      const raw = await fs.readFile(taskFolderFile, 'utf8');
      parsed = JSON.parse(raw) as OrcaTaskFolderJson;
    } catch (err) {
      throw new WorkspacePathError(
        `Invalid .orca-task-folder.json in ${rootPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const members: RepoMember[] = [];
    const scanErrors: string[] = [];
    const seenIds = new Set<string>();

    for (const m of parsed.members ?? []) {
      if (m.kind && m.kind !== 'git') continue;
      const rawCheckout = m.checkoutPath
        ? path.resolve(m.checkoutPath)
        : m.relativePath
          ? path.resolve(rootPath, m.relativePath)
          : '';
      const fallbackName =
        m.displayName || (rawCheckout ? path.basename(rawCheckout) : '') || m.memberId || 'unknown';

      if (!rawCheckout) {
        scanErrors.push(
          `Task folder member "${fallbackName}" has no checkoutPath or relativePath`,
        );
        continue;
      }

      let checkoutPath: string;
      try {
        checkoutPath = fsSync.realpathSync(rawCheckout);
      } catch {
        scanErrors.push(
          `Task folder member "${fallbackName}" directory does not exist: ${rawCheckout}`,
        );
        continue;
      }

      if (!(await isDirectory(checkoutPath))) {
        scanErrors.push(
          `Task folder member "${fallbackName}" is not a directory: ${checkoutPath}`,
        );
        continue;
      }

      const displayName = m.displayName || path.basename(checkoutPath);
      const relativePath =
        m.relativePath || path.relative(rootPath, checkoutPath) || displayName;

      if (seenIds.has(displayName)) {
        scanErrors.push(
          `Duplicate repository id "${displayName}" in workspace ${rootPath}`,
        );
      }
      seenIds.add(displayName);

      members.push({
        id: displayName,
        displayName,
        checkoutPath,
        relativePath,
        branch: m.branch,
      });
    }

    return {
      rootPath,
      displayName: parsed.branchName || baseName,
      mode: 'multi-repo',
      source: 'orca-task-folder',
      branchName: parsed.branchName,
      taskFolderId: parsed.id,
      members,
      ...(scanErrors.length > 0 ? { scanErrors } : {}),
    };
  }

  // 2. Single-repo Git worktree / repository (.git file or directory)
  if (await pathExists(path.join(rootPath, '.git'))) {
    return {
      rootPath,
      displayName: baseName,
      mode: 'single-repo',
      source: 'single-git',
      members: [
        {
          id: baseName,
          displayName: baseName,
          checkoutPath: rootPath,
          relativePath: '',
        },
      ],
    };
  }

  // 3. Fail fast if path is a subdirectory of an ancestor Git repo or Orca Task Folder
  const ancestor = await findAncestorWorkspaceRoot(rootPath);
  if (ancestor) {
    const label =
      ancestor.kind === 'task-folder' ? 'Orca Task Folder' : 'Git repository';
    throw new WorkspacePathError(
      `Workspace path "${rootPath}" is a subdirectory of ${label} root "${ancestor.root}". Use "${ancestor.root}" instead.`,
    );
  }

  // 4. Fallback: scan immediate child directories containing .git
  const entries = await fs.readdir(rootPath, { withFileTypes: true });
  const members: RepoMember[] = [];
  const scanErrors: string[] = [];
  const seenIds = new Set<string>();

  for (const entry of entries) {
    if (IGNORED_CHILD_DIRS.has(entry.name) || entry.name.startsWith('.')) {
      continue;
    }
    const childPath = path.join(rootPath, entry.name);
    if (!entry.isDirectory()) {
      if (!(entry.isSymbolicLink() && (await isDirectory(childPath)))) {
        continue;
      }
    }
    if (await pathExists(path.join(childPath, '.git'))) {
      let canonicalChild = childPath;
      try {
        canonicalChild = fsSync.realpathSync(childPath);
      } catch {
        // Fallback to childPath if realpath fails unexpectedly
      }
      if (seenIds.has(entry.name)) {
        scanErrors.push(`Duplicate repository id "${entry.name}" in workspace ${rootPath}`);
      }
      seenIds.add(entry.name);
      members.push({
        id: entry.name,
        displayName: entry.name,
        checkoutPath: canonicalChild,
        relativePath: entry.name,
      });
    }
  }

  members.sort((a, b) => a.displayName.localeCompare(b.displayName));

  if (members.length === 0) {
    throw new WorkspacePathError(
      `No Git repository or .orca-task-folder.json found in ${rootPath}`,
    );
  }

  return {
    rootPath,
    displayName: baseName,
    mode: 'multi-repo',
    source: 'child-scan',
    members,
    ...(scanErrors.length > 0 ? { scanErrors } : {}),
  };
}

/**
 * Resolve a raw workspace path to its canonical root path, validating that it is
 * an actual workspace root (Task Folder, Git worktree/repo, or child-scan root).
 */
export async function resolveCanonicalWorkspaceRoot(rawPath: string): Promise<string> {
  const topology = await detectWorkspaceTopology(rawPath);
  return topology.rootPath;
}
