import { stripSessionPrefix } from './guideFormat.js';
import type { OrcaSessionTarget, OrcaTargetsResponse } from './types.js';

export type TargetResolutionSource = 'paired' | 'workspace-unique' | 'manual';

export interface TargetResolutionResult {
  selectedKey: string;
  source: TargetResolutionSource;
  /** Exact orcaSessionId of the online paired session (from targets.sessions), or null */
  pairedSessionId: string | null;
  /** True when guide.ownerSessionId is non-null but not found in active targets.sessions */
  pairedSessionOffline: boolean;
  /** Count of active sessions with matchesWorkspace === true */
  matchedWorkspaceSessionCount: number;
  /** Active sessions with online paired session pinned at index 0 */
  orderedSessions: OrcaSessionTarget[];
}

/**
 * Unified 3-tier Orca target pre-selection shared by RightDrawer and GuideRequestPanel:
 * - P1 (paired): online guide.ownerSessionId -> selected & pinned to index 0
 * - P2 (workspace-unique): P1 missed & exactly 1 active session matchesWorkspace -> selected
 * - P3 (manual): 0 or >= 2 workspace-matched sessions -> empty selection (never falls back to bots[0])
 */
export function resolveDefaultTarget(
  targets: Pick<OrcaTargetsResponse, 'sessions' | 'bots'> | null,
  ownerSessionId: string | null,
): TargetResolutionResult {
  if (!targets) {
    return {
      selectedKey: '',
      source: 'manual',
      pairedSessionId: null,
      pairedSessionOffline: false,
      matchedWorkspaceSessionCount: 0,
      orderedSessions: [],
    };
  }

  const ownerBare = ownerSessionId ? stripSessionPrefix(ownerSessionId) : null;
  const pairedSession = ownerBare
    ? targets.sessions.find((s) => stripSessionPrefix(s.orcaSessionId) === ownerBare) ??
      null
    : null;

  const orderedSessions = pairedSession
    ? [pairedSession, ...targets.sessions.filter((s) => s !== pairedSession)]
    : [...targets.sessions];

  const matchedWorkspaceSessions = targets.sessions.filter((s) => s.matchesWorkspace);
  const matchedWorkspaceSessionCount = matchedWorkspaceSessions.length;

  if (pairedSession) {
    return {
      selectedKey: `session:${pairedSession.orcaSessionId}`,
      source: 'paired',
      pairedSessionId: pairedSession.orcaSessionId,
      pairedSessionOffline: false,
      matchedWorkspaceSessionCount,
      orderedSessions,
    };
  }

  const pairedSessionOffline = Boolean(ownerBare);

  if (matchedWorkspaceSessionCount === 1) {
    return {
      selectedKey: `session:${matchedWorkspaceSessions[0].orcaSessionId}`,
      source: 'workspace-unique',
      pairedSessionId: null,
      pairedSessionOffline,
      matchedWorkspaceSessionCount,
      orderedSessions,
    };
  }

  return {
    selectedKey: '',
    source: 'manual',
    pairedSessionId: null,
    pairedSessionOffline,
    matchedWorkspaceSessionCount,
    orderedSessions,
  };
}

/**
 * Check whether a previously selected target key still points to an active session
 * or a non-paused bot in the latest targets response.
 */
export function isTargetKeyStillValid(
  targets: Pick<OrcaTargetsResponse, 'sessions' | 'bots'>,
  selectedKey: string,
): boolean {
  if (!selectedKey) return false;
  if (selectedKey.startsWith('session:')) {
    const id = selectedKey.slice('session:'.length);
    return targets.sessions.some((s) => s.orcaSessionId === id);
  }
  if (selectedKey.startsWith('bot:')) {
    const name = selectedKey.slice('bot:'.length);
    return targets.bots.some((b) => b.name === name && !b.paused);
  }
  return false;
}
