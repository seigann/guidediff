import { execFile } from 'node:child_process';
import fsSync, { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type {
  DeliveryTargetRequest,
  OrcaBotTarget,
  OrcaSessionTarget,
  OrcaTargetsResponse,
  WorkspaceListItem,
  WorkspaceTopology,
} from '../shared/types.js';

const execFileAsync = promisify(execFile);

const MACOS_APP_ORCA_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca';

function isOrcaDisabledByEnv(): boolean {
  const raw = process.env.GUIDEDIFF_DISABLE_ORCA?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

function isExecutableFile(filePath: string): boolean {
  try {
    const st = fsSync.statSync(filePath);
    if (!st.isFile()) return false;
    fsSync.accessSync(filePath, fsSync.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the Orca CLI binary dynamically using os.homedir().
 * NEVER falls back to bare `orca` on Linux (it invokes GNOME screen reader /usr/bin/orca).
 */
export function resolveOrcaCli(
  platform: NodeJS.Platform = process.platform,
  homeDir = os.homedir(),
): string {
  if (process.env.ORCA_CLI_COMMAND && process.env.ORCA_CLI_COMMAND.trim()) {
    return process.env.ORCA_CLI_COMMAND.trim();
  }
  const homeCli = path.join(homeDir, '.orca', 'cli', 'bin', 'orca');
  if (platform === 'darwin') {
    if (isExecutableFile(homeCli)) return homeCli;
    if (isExecutableFile(MACOS_APP_ORCA_CLI)) return MACOS_APP_ORCA_CLI;
    return homeCli;
  }
  return homeCli;
}

/**
 * Return true iff Orca integration is not disabled and the resolved Orca CLI binary
 * exists and is executable on disk.
 */
export function isOrcaCliAvailable(
  platform: NodeJS.Platform = process.platform,
  homeDir = os.homedir(),
): boolean {
  if (isOrcaDisabledByEnv()) {
    return false;
  }
  const cli = resolveOrcaCli(platform, homeDir);
  if (!cli) return false;
  if (path.isAbsolute(cli) || cli.includes(path.sep)) {
    return isExecutableFile(cli);
  }
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    if (isExecutableFile(path.join(dir, cli))) {
      return true;
    }
  }
  return false;
}

interface OrcaCliResponse<T = unknown> {
  ok?: boolean;
  result?: T;
  error?: { code?: string; message?: string };
}

async function execOrcaJson<T = unknown>(
  args: string[],
  timeoutMs = 8000,
): Promise<{ ok: boolean; result?: T; error?: string }> {
  const cli = resolveOrcaCli();
  try {
    const { stdout } = await execFileAsync(cli, args, {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: process.env,
    });
    const parsed = JSON.parse(stdout) as OrcaCliResponse<T>;
    if (parsed.ok === false) {
      return {
        ok: false,
        error: parsed.error?.message || 'Orca CLI returned an error',
      };
    }
    return { ok: true, result: parsed.result };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to execute Orca CLI';
    return { ok: false, error: message };
  }
}

interface RawOrcaWorktree {
  id?: string;
  path?: string;
  taskFolderRoot?: string;
  taskFolderId?: string;
  taskFolderMembers?: unknown[];
  branch?: string;
  displayName?: string;
  comment?: string;
  isArchived?: boolean;
  lastActivityAt?: number;
}

export async function listOrcaWorktrees(): Promise<WorkspaceListItem[]> {
  if (!isOrcaCliAvailable()) {
    return [];
  }
  const res = await execOrcaJson<{ worktrees?: RawOrcaWorktree[] }>([
    'worktree',
    'list',
    '--environment',
    'local',
    '--json',
  ]);
  if (!res.ok || !res.result?.worktrees) {
    return [];
  }

  const items: WorkspaceListItem[] = [];
  const seen = new Set<string>();

  for (const wt of res.result.worktrees) {
    if (wt.isArchived) continue;
    const wsPath = wt.taskFolderRoot || wt.path;
    if (!wsPath) continue;
    const resolved = path.resolve(wsPath);
    if (seen.has(resolved)) continue;
    seen.add(resolved);

    const isTaskFolder = Boolean(
      wt.taskFolderId || (wt.taskFolderMembers && wt.taskFolderMembers.length > 0),
    );
    const cleanBranch = wt.branch?.replace(/^refs\/heads\//, '') || undefined;
    const base = path.basename(resolved);
    const displayName =
      wt.displayName && wt.displayName !== 'main' && wt.displayName !== 'release'
        ? wt.displayName
        : `${base}${cleanBranch ? ` (${cleanBranch})` : ''}`;

    items.push({
      path: resolved,
      displayName,
      branch: cleanBranch,
      isTaskFolder,
      source: 'orca',
      worktreeId: wt.id,
      comment: wt.comment || undefined,
      lastActivityAt: wt.lastActivityAt || 0,
    });
  }

  items.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
  return items;
}

interface RawOrcaAgent {
  orcaSessionId?: string;
  kind?: 'chat' | 'terminal';
  agent?: string;
  state?: string;
  worktreeId?: string;
  workspace?: string;
  repo?: string;
  title?: string;
  lastAssistantMessage?: string | null;
  updatedAt?: number;
}

interface RawOrcaBot {
  id?: string;
  name?: string;
  agent?: string;
  paused?: boolean;
  specialty?: string;
}

export function worktreeIdMatchesWorkspacePath(
  worktreeId: string,
  resolvedWs: string,
): boolean {
  const normalizedWs = path.resolve(resolvedWs);
  if (worktreeId === normalizedWs) return true;
  const sepIdx = worktreeId.lastIndexOf('::');
  if (sepIdx >= 0) {
    const embeddedPath = worktreeId.slice(sepIdx + 2);
    if (embeddedPath && path.resolve(embeddedPath) === normalizedWs) {
      return true;
    }
  }
  return false;
}

export function doesSessionMatchWorkspace(
  agent: RawOrcaAgent,
  wsPath: string,
  matchedWorktreeIds: Set<string>,
  topology?: WorkspaceTopology,
): boolean {
  const resolvedWs = path.resolve(wsPath);
  const wsBase = path.basename(resolvedWs).toLowerCase();

  if (agent.worktreeId) {
    if (matchedWorktreeIds.has(agent.worktreeId)) return true;
    if (worktreeIdMatchesWorkspacePath(agent.worktreeId, resolvedWs)) return true;
  }

  const agentWs = (agent.workspace || '').toLowerCase();
  if (agentWs) {
    if (agentWs === wsBase) return true;
    if (topology?.branchName && agentWs === topology.branchName.toLowerCase()) {
      return true;
    }
    if (topology?.displayName && agentWs === topology.displayName.toLowerCase()) {
      return true;
    }
  }

  if (topology && agent.repo) {
    const repoLower = agent.repo.toLowerCase();
    if (
      topology.mode === 'single-repo' &&
      repoLower === wsBase &&
      agentWs === wsBase
    ) {
      return true;
    }
  }

  return false;
}

export async function listOrcaTargets(
  wsPath: string,
  topology?: WorkspaceTopology,
): Promise<OrcaTargetsResponse> {
  if (!isOrcaCliAvailable()) {
    return {
      orcaAvailable: false,
      sessions: [],
      bots: [],
    };
  }
  const [agentsRes, botsRes, worktreesRes] = await Promise.all([
    execOrcaJson<{ agents?: RawOrcaAgent[] }>([
      'agent',
      'list',
      '--environment',
      'local',
      '--json',
    ]),
    execOrcaJson<{ bots?: RawOrcaBot[] }>([
      'bot',
      'list',
      '--environment',
      'local',
      '--json',
    ]),
    execOrcaJson<{ worktrees?: RawOrcaWorktree[] }>([
      'worktree',
      'list',
      '--environment',
      'local',
      '--json',
    ]),
  ]);

  const orcaAvailable = agentsRes.ok || botsRes.ok;
  const resolvedWs = path.resolve(wsPath);
  const matchedWorktreeIds = new Set<string>();

  if (worktreesRes.ok && worktreesRes.result?.worktrees) {
    for (const wt of worktreesRes.result.worktrees) {
      const candidatePath = wt.taskFolderRoot || wt.path;
      if (candidatePath && path.resolve(candidatePath) === resolvedWs && wt.id) {
        matchedWorktreeIds.add(wt.id);
      }
    }
  }

  const sessions: OrcaSessionTarget[] = [];
  if (agentsRes.ok && agentsRes.result?.agents) {
    for (const a of agentsRes.result.agents) {
      if (!a.orcaSessionId) continue;
      const matchesWorkspace = doesSessionMatchWorkspace(
        a,
        resolvedWs,
        matchedWorktreeIds,
        topology,
      );
      sessions.push({
        orcaSessionId: a.orcaSessionId,
        kind: a.kind === 'terminal' ? 'terminal' : 'chat',
        agent: a.agent || 'agent',
        state: a.state || 'unknown',
        worktreeId: a.worktreeId,
        workspace: a.workspace,
        repo: a.repo,
        title: a.title || a.workspace || a.orcaSessionId.slice(0, 8),
        lastAssistantMessage: a.lastAssistantMessage ?? null,
        updatedAt: a.updatedAt,
        matchesWorkspace,
      });
    }
  }

  sessions.sort((a, b) => {
    if (a.matchesWorkspace !== b.matchesWorkspace) {
      return a.matchesWorkspace ? -1 : 1;
    }
    if ((a.state === 'working') !== (b.state === 'working')) {
      return a.state === 'working' ? -1 : 1;
    }
    return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  });

  const bots: OrcaBotTarget[] = [];
  if (botsRes.ok && botsRes.result?.bots) {
    for (const b of botsRes.result.bots) {
      if (!b.name) continue;
      bots.push({
        id: b.id || b.name,
        name: b.name,
        agent: b.agent || 'bot',
        paused: Boolean(b.paused),
        specialty: b.specialty,
      });
    }
  }

  return {
    sessions,
    bots,
    orcaAvailable,
    error: orcaAvailable
      ? undefined
      : agentsRes.error || botsRes.error || 'Orca CLI unavailable',
  };
}

function normalizeSessionId(id: string): string {
  return id.startsWith('orca_session_id:') ? id : `orca_session_id:${id}`;
}

export async function deliverToOrcaTarget(params: {
  target: DeliveryTargetRequest;
  message: string;
  subject: string;
}): Promise<{ ok: boolean; receipt?: unknown; error?: string }> {
  if (!isOrcaCliAvailable()) {
    return { ok: false, error: 'Orca CLI unavailable' };
  }
  const { target, message, subject } = params;

  if (target.type === 'session' && target.kind === 'chat') {
    const id = normalizeSessionId(target.orcaSessionId);
    const res = await execOrcaJson(
      ['agent', 'send', id, message, '--environment', 'local', '--json'],
      15000,
    );
    return { ok: res.ok, receipt: res.result, error: res.error };
  }

  // Use a temporary body file for Bots and terminal agents to avoid argv quoting/length limits
  const tmpFile = path.join(
    os.tmpdir(),
    `guidediff-msg-${crypto.randomBytes(8).toString('hex')}.txt`,
  );
  await fs.writeFile(tmpFile, message, 'utf8');

  try {
    if (target.type === 'session') {
      const id = normalizeSessionId(target.orcaSessionId);
      const res = await execOrcaJson(
        [
          'orchestration',
          'send',
          '--environment',
          'local',
          '--to',
          id,
          '--type',
          'handoff',
          '--subject',
          subject,
          '--body-file',
          tmpFile,
          '--json',
        ],
        15000,
      );
      return { ok: res.ok, receipt: res.result, error: res.error };
    }

    // Bot delivery (Home Chat or --chat new)
    const args = [
      'orchestration',
      'send',
      '--environment',
      'local',
      '--to',
      `bot:${target.botName}`,
      '--type',
      'handoff',
      '--subject',
      subject,
      '--body-file',
      tmpFile,
    ];
    if (target.chatMode === 'new') {
      args.push('--chat', 'new');
    }
    args.push('--json');

    const res = await execOrcaJson(args, 15000);
    return { ok: res.ok, receipt: res.result, error: res.error };
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
  }
}

export async function openOrcaTab(url: string): Promise<{ ok: boolean; error?: string }> {
  if (!isOrcaCliAvailable()) {
    return { ok: false, error: 'Orca CLI unavailable' };
  }
  const res = await execOrcaJson(
    ['tab', 'create', '--url', url, '--focus', '--environment', 'local', '--json'],
    5000,
  );
  return { ok: res.ok, error: res.error };
}
