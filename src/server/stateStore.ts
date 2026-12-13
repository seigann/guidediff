import crypto from 'node:crypto';
import fsSync, { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CommentSide,
  DiffScope,
  ReviewComment,
  StoredReviewGuide,
  ViewedRecord,
  WorkspaceListItem,
} from '../shared/types.js';
import { computeCommentSnapshot } from '../shared/commentFormat.js';
import { DEFAULT_CLI_BIN, tryNormalizeOwnerSessionId } from '../shared/guideFormat.js';

interface WorkspaceStateFile {
  workspacePath: string;
  viewed: Record<string, ViewedRecord>;
  comments: ReviewComment[];
  updatedAt: string;
}

interface RecentWorkspaceRecord {
  path: string;
  displayName: string;
  lastOpenedAt: number;
}

export function getStateRootDir(): string {
  if (
    process.env.GUIDEDIFF_STATE_DIR &&
    process.env.GUIDEDIFF_STATE_DIR.trim()
  ) {
    return path.resolve(process.env.GUIDEDIFF_STATE_DIR.trim());
  }
  return path.join(os.homedir(), '.local', 'state', 'guidediff');
}

export function resolveInstalledCliBin(homeDir = os.homedir()): string {
  const override = process.env.GUIDEDIFF_CLI_BIN?.trim();
  if (override) {
    return override;
  }
  const localBin = path.join(homeDir, '.local', 'bin', 'guidediff');
  try {
    if (fsSync.statSync(localBin).isFile()) {
      return localBin;
    }
  } catch {
    // Fallback to PATH command
  }
  return DEFAULT_CLI_BIN;
}

export function makeViewedKey(
  scope: DiffScope,
  repoId: string,
  filePath: string,
): string {
  return `${scope}:${repoId}:${filePath}`;
}

function normalizeStateKeyPath(workspacePath: string): string {
  const resolved = path.resolve(workspacePath);
  try {
    return fsSync.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export class StateStore {
  private readonly rootDir: string;
  private readonly writeQueues = new Map<string, Promise<unknown>>();

  constructor(rootDir?: string) {
    this.rootDir = rootDir ? path.resolve(rootDir) : getStateRootDir();
  }

  private workspaceHash(workspacePath: string): string {
    const canonical = normalizeStateKeyPath(workspacePath);
    return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 24);
  }

  private workspaceFilePath(workspacePath: string): string {
    return path.join(this.rootDir, 'workspaces', `${this.workspaceHash(workspacePath)}.json`);
  }

  private guideFilePath(workspacePath: string, scope: DiffScope): string {
    return path.join(
      this.rootDir,
      'guides',
      `${this.workspaceHash(workspacePath)}.${scope}.json`,
    );
  }

  private recentFilePath(): string {
    return path.join(this.rootDir, 'recent-workspaces.json');
  }

  /**
   * Serialize read-modify-write mutations per target file key in-memory so
   * concurrent requests never clobber each other's updates.
   */
  private enqueueWrite<T>(queueKey: string, task: () => Promise<T>): Promise<T> {
    const prev = this.writeQueues.get(queueKey) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const tracked = next.finally(() => {
      if (this.writeQueues.get(queueKey) === tracked) {
        this.writeQueues.delete(queueKey);
      }
    });
    this.writeQueues.set(queueKey, tracked);
    return next;
  }

  private async atomicWriteJson(filePath: string, data: unknown): Promise<void> {
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tmp, filePath);
  }

  async getWorkspaceState(workspacePath: string): Promise<WorkspaceStateFile> {
    const canonical = normalizeStateKeyPath(workspacePath);
    const file = this.workspaceFilePath(canonical);
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<WorkspaceStateFile>;
      return {
        workspacePath: canonical,
        viewed: parsed.viewed && typeof parsed.viewed === 'object' ? parsed.viewed : {},
        comments: Array.isArray(parsed.comments) ? parsed.comments : [],
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    } catch {
      return {
        workspacePath: canonical,
        viewed: {},
        comments: [],
        updatedAt: new Date().toISOString(),
      };
    }
  }

  async setViewed(params: {
    workspacePath: string;
    scope: DiffScope;
    repoId: string;
    filePath: string;
    fingerprint: string;
    viewed: boolean;
  }): Promise<{ viewedAt?: string }> {
    const canonical = normalizeStateKeyPath(params.workspacePath);
    const filePath = this.workspaceFilePath(canonical);

    return this.enqueueWrite(filePath, async () => {
      const state = await this.getWorkspaceState(canonical);
      const key = makeViewedKey(params.scope, params.repoId, params.filePath);
      let viewedAt: string | undefined;

      if (params.viewed) {
        viewedAt = new Date().toISOString();
        state.viewed[key] = {
          fingerprint: params.fingerprint,
          viewedAt,
        };
      } else {
        delete state.viewed[key];
      }

      state.updatedAt = new Date().toISOString();
      await this.atomicWriteJson(filePath, state);
      return { viewedAt };
    });
  }

  async addComment(params: {
    workspacePath: string;
    scope: DiffScope;
    repoId: string;
    repoName: string;
    filePath: string;
    prefixedPath: string;
    side: CommentSide;
    startLine: number;
    endLine: number;
    codeSnippet?: string;
    body: string;
  }): Promise<{ comment: ReviewComment; comments: ReviewComment[] }> {
    const canonical = normalizeStateKeyPath(params.workspacePath);
    const filePath = this.workspaceFilePath(canonical);

    return this.enqueueWrite(filePath, async () => {
      const state = await this.getWorkspaceState(canonical);
      const now = new Date().toISOString();
      const startLine = Math.min(params.startLine, params.endLine);
      const endLine = Math.max(params.startLine, params.endLine);

      const comment: ReviewComment = {
        id: `cmt_${crypto.randomBytes(6).toString('hex')}`,
        workspacePath: canonical,
        scope: params.scope,
        repoId: params.repoId,
        repoName: params.repoName,
        filePath: params.filePath,
        prefixedPath: params.prefixedPath,
        side: params.side,
        startLine,
        endLine,
        codeSnippet: params.codeSnippet,
        body: params.body.trim(),
        createdAt: now,
        updatedAt: now,
      };

      state.comments.push(comment);
      state.updatedAt = now;
      await this.atomicWriteJson(filePath, state);
      return { comment, comments: state.comments };
    });
  }

  async updateComment(params: {
    workspacePath: string;
    commentId: string;
    body: string;
  }): Promise<{ comment: ReviewComment | null; comments: ReviewComment[] }> {
    const canonical = normalizeStateKeyPath(params.workspacePath);
    const filePath = this.workspaceFilePath(canonical);

    return this.enqueueWrite(filePath, async () => {
      const state = await this.getWorkspaceState(canonical);
      const target = state.comments.find((c) => c.id === params.commentId);
      if (!target) {
        return { comment: null, comments: state.comments };
      }
      target.body = params.body.trim();
      target.updatedAt = new Date().toISOString();
      state.updatedAt = target.updatedAt;
      await this.atomicWriteJson(filePath, state);
      return { comment: target, comments: state.comments };
    });
  }

  async deleteComment(params: {
    workspacePath: string;
    commentId: string;
  }): Promise<{ deleted: boolean; comments: ReviewComment[] }> {
    const canonical = normalizeStateKeyPath(params.workspacePath);
    const filePath = this.workspaceFilePath(canonical);

    return this.enqueueWrite(filePath, async () => {
      const state = await this.getWorkspaceState(canonical);
      const prevLen = state.comments.length;
      state.comments = state.comments.filter((c) => c.id !== params.commentId);
      const deleted = state.comments.length !== prevLen;
      if (deleted) {
        state.updatedAt = new Date().toISOString();
        await this.atomicWriteJson(filePath, state);
      }
      return { deleted, comments: state.comments };
    });
  }

  async markCommentsSent(params: {
    workspacePath: string;
    commentIds: string[];
    sentTo: string;
  }): Promise<ReviewComment[]> {
    const canonical = normalizeStateKeyPath(params.workspacePath);
    const filePath = this.workspaceFilePath(canonical);

    return this.enqueueWrite(filePath, async () => {
      const state = await this.getWorkspaceState(canonical);
      const idSet = new Set(params.commentIds);
      const now = new Date().toISOString();

      for (const c of state.comments) {
        if (idSet.has(c.id)) {
          c.sentSnapshot = computeCommentSnapshot(c);
          c.sentAt = now;
          c.sentTo = params.sentTo;
        }
      }
      state.updatedAt = now;
      await this.atomicWriteJson(filePath, state);
      return state.comments;
    });
  }

  // --- Dedicated Guide storage (<stateRoot>/guides/<workspaceHash>.<scope>.json) ---

  async getGuide(
    workspacePath: string,
    scope: DiffScope,
  ): Promise<StoredReviewGuide | null> {
    const file = this.guideFilePath(workspacePath, scope);
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredReviewGuide>;
      if (
        !parsed ||
        typeof parsed.title !== 'string' ||
        typeof parsed.intent !== 'string' ||
        typeof parsed.snapshotDigest !== 'string' ||
        !Array.isArray(parsed.sections) ||
        !Array.isArray(parsed.unplacedFiles)
      ) {
        return null;
      }
      return {
        title: parsed.title,
        intent: parsed.intent,
        snapshotDigest: parsed.snapshotDigest,
        updatedAt: parsed.updatedAt || new Date().toISOString(),
        ownerSessionId: tryNormalizeOwnerSessionId(parsed.ownerSessionId),
        sections: parsed.sections,
        unplacedFiles: parsed.unplacedFiles,
      };
    } catch {
      return null;
    }
  }

  async saveGuide(
    workspacePath: string,
    scope: DiffScope,
    guide: StoredReviewGuide,
  ): Promise<void> {
    const file = this.guideFilePath(workspacePath, scope);
    await this.enqueueWrite(file, async () => {
      await this.atomicWriteJson(file, guide);
    });
  }

  async clearGuide(workspacePath: string, scope: DiffScope): Promise<boolean> {
    const file = this.guideFilePath(workspacePath, scope);
    return this.enqueueWrite(file, async () => {
      try {
        await fs.unlink(file);
        return true;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT') return false;
        throw err;
      }
    });
  }

  async recordRecentWorkspace(workspacePath: string, displayName: string): Promise<void> {
    const canonical = normalizeStateKeyPath(workspacePath);
    await this.enqueueWrite('__recent__', async () => {
      const current = await this.readRecentRaw();
      const next: RecentWorkspaceRecord[] = [
        { path: canonical, displayName, lastOpenedAt: Date.now() },
        ...current.filter((r) => normalizeStateKeyPath(r.path) !== canonical),
      ].slice(0, 20);
      await this.atomicWriteJson(this.recentFilePath(), next);
    });
  }

  private async readRecentRaw(): Promise<RecentWorkspaceRecord[]> {
    try {
      const raw = await fs.readFile(this.recentFilePath(), 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as RecentWorkspaceRecord[]) : [];
    } catch {
      return [];
    }
  }

  async listRecentWorkspaces(): Promise<WorkspaceListItem[]> {
    const records = await this.readRecentRaw();
    const items: WorkspaceListItem[] = [];
    for (const rec of records) {
      try {
        const canonical = normalizeStateKeyPath(rec.path);
        const st = await fs.stat(canonical);
        if (!st.isDirectory()) continue;
        const hasTaskFolder = await fs
          .stat(path.join(canonical, '.orca-task-folder.json'))
          .then(() => true)
          .catch(() => false);
        items.push({
          path: canonical,
          displayName: rec.displayName || path.basename(canonical),
          isTaskFolder: hasTaskFolder,
          source: 'recent',
          lastActivityAt: rec.lastOpenedAt,
        });
      } catch {
        // Directory no longer exists; skip silently
      }
    }
    return items;
  }
}
