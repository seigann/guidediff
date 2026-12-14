import type {
  DeliveryTargetRequest,
  OrcaTargetsResponse,
  WorkspaceListItem,
  WorkspaceTopology,
} from '../../shared/types.js';
import type { StateStore } from '../stateStore.js';

export interface ReviewRouteContext {
  stateStore: StateStore;
  defaultWorkspace?: string;
  checkOrcaAvailable: () => boolean;
  getWorktrees: () => Promise<WorkspaceListItem[]>;
  getTargets: (wsPath: string, topology?: WorkspaceTopology) => Promise<OrcaTargetsResponse>;
  hasCustomTargetsFn: boolean;
  deliver: (params: {
    target: DeliveryTargetRequest;
    message: string;
    subject: string;
  }) => Promise<{ ok: boolean; receipt?: unknown; error?: string }>;
  getCliBin: () => string;
  getActualPort: () => number | undefined;
  inFlightDeliveries: Set<string>;
}
