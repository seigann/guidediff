import { spawn } from 'node:child_process';
import path from 'node:path';
import { APP_VERSION, type DiffScope } from '../shared/types.js';
import { runGuideBrief, runGuideClear, runGuidePut } from './guide.js';
import {
  DEFAULT_PORT,
  LOOPBACK_HOST,
  startReviewServer,
} from './index.js';
import { isOrcaCliAvailable, openOrcaTab } from './orcaCli.js';
import { StateStore } from './stateStore.js';
import { resolveCanonicalWorkspaceRoot } from './workspace.js';

type ParsedCommand =
  | { command: 'help' }
  | { command: 'version' }
  | { command: 'serve'; port: number; wsPath?: string }
  | { command: 'open'; port: number; wsPath?: string }
  | {
      command: 'guide';
      action: 'brief' | 'put' | 'clear';
      wsPath: string;
      scope: DiffScope;
      filePath?: string;
      session?: string;
      noSession?: boolean;
    };

function parseStrictScope(raw: string): DiffScope {
  if (raw === 'branch' || raw === 'uncommitted') {
    return raw;
  }
  throw new Error(
    `Invalid --scope value "${raw}". Allowed values: branch | uncommitted`,
  );
}

function parseGuideArgs(args: string[]): ParsedCommand {
  const action = args[1];
  if (!action || action === '--help' || action === '-h' || action === 'help') {
    return { command: 'help' };
  }
  if (action !== 'brief' && action !== 'put' && action !== 'clear') {
    throw new Error(
      `Unknown guide subcommand "${action}". Expected one of: brief | put | clear`,
    );
  }

  let wsPath = process.cwd();
  let scope: DiffScope = 'branch';
  let filePath: string | undefined;
  let session: string | undefined;
  let noSession = false;

  for (let i = 2; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      return { command: 'help' };
    } else if (arg === '--workspace' || arg === '--ws') {
      const next = args[i + 1];
      if (!next) throw new Error(`Missing value for ${arg}`);
      wsPath = next;
      i += 1;
    } else if (arg.startsWith('--workspace=')) {
      const val = arg.slice('--workspace='.length);
      if (!val) throw new Error('Missing value for --workspace=');
      wsPath = val;
    } else if (arg.startsWith('--ws=')) {
      const val = arg.slice('--ws='.length);
      if (!val) throw new Error('Missing value for --ws=');
      wsPath = val;
    } else if (arg === '--scope') {
      const next = args[i + 1];
      if (!next) throw new Error('Missing value for --scope');
      scope = parseStrictScope(next);
      i += 1;
    } else if (arg.startsWith('--scope=')) {
      scope = parseStrictScope(arg.slice('--scope='.length));
    } else if (arg === '--file') {
      if (action !== 'put') {
        throw new Error(`Unknown option "--file" for "guide ${action}"`);
      }
      const next = args[i + 1];
      if (!next) throw new Error('Missing value for --file');
      filePath = next;
      i += 1;
    } else if (arg.startsWith('--file=')) {
      if (action !== 'put') {
        throw new Error(`Unknown option "--file" for "guide ${action}"`);
      }
      const val = arg.slice('--file='.length);
      if (!val) throw new Error('Missing value for --file=');
      filePath = val;
    } else if (arg === '--session') {
      if (action !== 'put') {
        throw new Error(`Unknown option "--session" for "guide ${action}"`);
      }
      const next = args[i + 1];
      if (!next) throw new Error('Missing value for --session');
      session = next;
      i += 1;
    } else if (arg.startsWith('--session=')) {
      if (action !== 'put') {
        throw new Error(`Unknown option "--session" for "guide ${action}"`);
      }
      const val = arg.slice('--session='.length);
      if (!val) throw new Error('Missing value for --session=');
      session = val;
    } else if (arg === '--no-session') {
      if (action !== 'put') {
        throw new Error(`Unknown option "--no-session" for "guide ${action}"`);
      }
      noSession = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option "${arg}" for "guide ${action}"`);
    } else {
      throw new Error(
        `Unexpected positional argument "${arg}" for "guide ${action}"`,
      );
    }
  }

  if (action === 'put' && !filePath) {
    throw new Error('Missing required option: --file <guide.json>');
  }
  if (session !== undefined && noSession) {
    throw new Error('Options "--session" and "--no-session" are mutually exclusive');
  }

  return {
    command: 'guide',
    action,
    wsPath,
    scope,
    filePath,
    ...(session !== undefined ? { session } : {}),
    ...(noSession ? { noSession: true } : {}),
  };
}

export function parseCliArgs(argv: string[]): ParsedCommand {
  const args = argv.slice(2);

  if (args[0] === '--version' || args[0] === '-v' || args[0] === 'version') {
    return { command: 'version' };
  }

  if (args[0] === 'guide') {
    return parseGuideArgs(args);
  }

  let command: 'serve' | 'open' | 'help' = 'serve';
  let port = Number.parseInt(process.env.PORT || '', 10) || DEFAULT_PORT;
  let wsPath: string | undefined;

  let i = 0;
  if (
    args[0] === 'serve' ||
    args[0] === 'open' ||
    args[0] === 'help' ||
    args[0] === '--help' ||
    args[0] === '-h'
  ) {
    command = args[0] === '--help' || args[0] === '-h' ? 'help' : args[0];
    i = 1;
  }

  for (; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--port' || arg === '-p') {
      const next = args[i + 1];
      if (!next || Number.isNaN(Number.parseInt(next, 10))) {
        throw new Error(`Invalid --port value: ${next ?? '(missing)'}`);
      }
      port = Number.parseInt(next, 10);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      const val = arg.slice('--port='.length);
      if (Number.isNaN(Number.parseInt(val, 10))) {
        throw new Error(`Invalid --port value: ${val}`);
      }
      port = Number.parseInt(val, 10);
    } else if (arg === '--ws' || arg === '--workspace') {
      const next = args[i + 1];
      if (!next) throw new Error(`Missing value for ${arg}`);
      wsPath = next;
      i += 1;
    } else if (arg.startsWith('--ws=')) {
      wsPath = arg.slice('--ws='.length);
    } else if (arg.startsWith('--workspace=')) {
      wsPath = arg.slice('--workspace='.length);
    } else if (arg === '--help' || arg === '-h') {
      return { command: 'help' };
    } else if (arg === '--version' || arg === '-v') {
      return { command: 'version' };
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!wsPath) {
      wsPath = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (command === 'help') return { command: 'help' };
  return { command, port, wsPath };
}

function printHelp(): void {
  console.log(`guidediff v${APP_VERSION}

Usage:
  guidediff serve [--port 19430] [--ws <path>]
  guidediff open [path] [--port 19430]
  guidediff guide brief [--workspace <dir>] [--scope branch|uncommitted]
  guidediff guide put [--workspace <dir>] [--scope branch|uncommitted] --file <guide.json> [--session <id> | --no-session]
  guidediff guide clear [--workspace <dir>] [--scope branch|uncommitted]
  guidediff --version

Guardrails:
  - Strictly read-only on target workspaces (never modifies target files or Git index)
  - Loopback-only binding on 127.0.0.1 with Host/Origin CSRF protection
`);
}

function tryOpenSystemBrowser(url: string): void {
  const cmd =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'cmd'
        : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(cmd, args, {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', () => {
      // Ignore missing browser opener silently (e.g. headless/SSH environments)
    });
    child.unref();
  } catch {
    // Ignore failures silently
  }
}

async function isServerRunning(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://${LOOPBACK_HOST}:${port}/api/health`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function runCli(
  argv = process.argv,
  options?: { stateStore?: StateStore },
): Promise<void> {
  const parsed = parseCliArgs(argv);

  if (parsed.command === 'help') {
    printHelp();
    return;
  }

  if (parsed.command === 'version') {
    console.log(`guidediff v${APP_VERSION}`);
    return;
  }

  if (parsed.command === 'guide') {
    if (parsed.action === 'brief') {
      const { brief } = await runGuideBrief({
        workspacePath: parsed.wsPath,
        scope: parsed.scope,
      });
      process.stdout.write(brief);
      return;
    }

    if (parsed.action === 'put') {
      const saved = await runGuidePut({
        workspacePath: parsed.wsPath,
        scope: parsed.scope,
        filePath: parsed.filePath!,
        session: parsed.session,
        noSession: parsed.noSession,
        stateStore: options?.stateStore,
      });
      console.log(
        `Saved guide "${saved.guide.title}" (${saved.guide.sections.length} chapters, ${saved.placedCount} placed files, ${saved.unplacedCount} unplaced files, owner: ${saved.guide.ownerSessionId ?? 'none'}) for ${saved.workspaceRoot} [${saved.scope}]`,
      );
      return;
    }

    const res = await runGuideClear({
      workspacePath: parsed.wsPath,
      scope: parsed.scope,
      stateStore: options?.stateStore,
    });
    if (res.cleared) {
      console.log(`Cleared guide for ${res.workspaceRoot} [${res.scope}]`);
    } else {
      console.log(`No guide stored for ${res.workspaceRoot} [${res.scope}]`);
    }
    return;
  }

  if (parsed.command === 'serve') {
    const canonicalWs = parsed.wsPath
      ? await resolveCanonicalWorkspaceRoot(parsed.wsPath)
      : undefined;
    const running = await startReviewServer({
      port: parsed.port,
      defaultWorkspace: canonicalWs,
    });
    const targetUrl = canonicalWs
      ? `${running.url}/?ws=${encodeURIComponent(canonicalWs)}`
      : running.url;
    console.log(`guidediff v${APP_VERSION} listening on ${running.url}`);
    if (canonicalWs) {
      console.log(`Default workspace: ${canonicalWs}`);
      console.log(`Review URL: ${targetUrl}`);
    }
    return;
  }

  // open [path]
  const targetWs = await resolveCanonicalWorkspaceRoot(
    parsed.wsPath || path.resolve(process.cwd()),
  );
  const alreadyUp = await isServerRunning(parsed.port);
  let baseUrl = `http://${LOOPBACK_HOST}:${parsed.port}`;

  if (!alreadyUp) {
    const running = await startReviewServer({
      port: parsed.port,
      defaultWorkspace: targetWs,
    });
    baseUrl = running.url;
    console.log(`Started guidediff v${APP_VERSION} on ${baseUrl}`);
  }

  const reviewUrl = `${baseUrl}/?ws=${encodeURIComponent(targetWs)}`;
  if (isOrcaCliAvailable()) {
    const tabRes = await openOrcaTab(reviewUrl);
    if (tabRes.ok) {
      console.log(`Opened Orca Browser Tab: ${reviewUrl}`);
      return;
    }
  }
  tryOpenSystemBrowser(reviewUrl);
  console.log(`Review URL: ${reviewUrl}`);
}

const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('/cli.js') || process.argv[1].endsWith('/cli.ts'));

if (isDirectExecution) {
  runCli().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
