import type { DiffScope } from './types.js';

export const DEFAULT_CLI_BIN = 'guidediff';

export const OWNER_SESSION_ID_RE =
  /^(?:orca_session_id:)?([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;

export function stripSessionPrefix(id: string): string {
  return id.startsWith('orca_session_id:') ? id.slice('orca_session_id:'.length) : id;
}

/**
 * Validate and normalize an owner session ID to `orca_session_id:<id>`.
 * Returns null if the value is not a valid whitelisted session identifier
 * (rejects control characters, whitespace, path separators, or unexpected symbols).
 */
export function tryNormalizeOwnerSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = raw.match(OWNER_SESSION_ID_RE);
  if (!match) return null;
  return `orca_session_id:${match[1]}`;
}

/**
 * Safely quote a string as a single POSIX shell argument.
 * Embedded single quotes are replaced with '\''.
 */
export function posixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildGuideBriefCommand(
  workspaceRoot: string,
  scope: DiffScope,
  cliBin = DEFAULT_CLI_BIN,
): string {
  return `${cliBin} guide brief --workspace ${posixSingleQuote(workspaceRoot)} --scope ${scope}`;
}

export function buildGuidePutCommand(
  workspaceRoot: string,
  scope: DiffScope,
  guideFilePlaceholder = '<guide.json>',
  cliBin = DEFAULT_CLI_BIN,
): string {
  return `${cliBin} guide put --workspace ${posixSingleQuote(workspaceRoot)} --scope ${scope} --file ${guideFilePlaceholder}`;
}

/**
 * Compact 1-line guide synchronization instruction appended to delivery messages
 * (and optional agent export preview) when a Guide already exists for (workspaceRoot, scope).
 */
export function buildGuideSyncFooter(
  workspaceRoot: string,
  scope: DiffScope,
  cliBin = DEFAULT_CLI_BIN,
): string {
  const briefCmd = buildGuideBriefCommand(workspaceRoot, scope, cliBin);
  const putCmd = buildGuidePutCommand(workspaceRoot, scope, '<tmp-guide.json>', cliBin);
  return `[guidediff-pair] 改完上述批注后，请同轮执行 \`${briefCmd}\` 与 \`${putCmd}\` 同步导读，再提示按 R 刷新。`;
}

/**
 * Fixed instruction delivered to an Agent / Orca Session / Bot to generate or refresh a Guide.
 * Workspace path is strictly treated as POSIX-quoted data; no user-controlled prose is interpolated.
 */
export function buildGuideRequestInstruction(
  workspaceRoot: string,
  scope: DiffScope,
  cliBin = DEFAULT_CLI_BIN,
): string {
  const briefCmd = buildGuideBriefCommand(workspaceRoot, scope, cliBin);
  const putCmd = buildGuidePutCommand(
    workspaceRoot,
    scope,
    '<tmp-guide.json>',
    cliBin,
  );
  const scopeLabel = scope === 'uncommitted' ? '仅未提交 (uncommitted)' : '对比基线全量 (branch)';

  return [
    `请为工作区 ${posixSingleQuote(workspaceRoot)}（对比范围：${scopeLabel}）生成或更新 guidediff 跨仓分章导读：`,
    `1. 先执行以下命令获取权威变更文件清单、snapshotDigest 与 JSON Schema：`,
    `   ${briefCmd}`,
    `2. 基于你对本次改动的理解，按概念与因果顺序编写 1–8 章导读 JSON（核心契约/入口在前，下游跨仓联动与测试居中，低信噪比/锁文件归入 unplacedFiles），将 JSON 写入临时文件。`,
    `3. 执行以下命令完成 100% 覆盖与快照强校验入库：`,
    `   ${putCmd}`,
    `约束：请勿修改目标业务仓库中的任何文件或 Git 状态；完成后无需回复大段正文，提示用户按 R 刷新即可。`,
  ].join('\n');
}
