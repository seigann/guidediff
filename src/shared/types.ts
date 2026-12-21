export const APP_VERSION = '0.6.0';

export type DiffScope = 'branch' | 'uncommitted';
export type StreamMode = 'guide' | 'all';
export type DiffViewMode = 'split' | 'unified';
export type FileCategory = 'code' | 'test' | 'generated';
export type DiffBgIntensity = 'subtle' | 'normal' | 'strong' | 'off';
export type DiffIndicatorsMode = 'bars' | 'classic' | 'none';
export type LineDiffTypeMode = 'word-alt' | 'word' | 'char' | 'none';
export type MinimapMode = 'auto' | 'always' | 'off';
export type SidebarGroupBy = 'kind' | 'tree';
export type FocusedFileViewMode = 'diff' | 'current' | 'original';
export type ThemeMode = 'dark' | 'light';

export const GLOBAL_COMMENT_REPO_ID = '__global__';
export const GLOBAL_COMMENT_FILE_PATH = '__global__';
export type FileChangeStatus =
  'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'untracked';
export type ViewedStatus = 'unviewed' | 'viewed' | 'changed-since-viewed';
export type CommentSide = 'new' | 'old';

export interface RepoMember {
  id: string;
  displayName: string;
  checkoutPath: string;
  relativePath: string;
  branch?: string;
}

export interface WorkspaceTopology {
  rootPath: string;
  displayName: string;
  mode: 'multi-repo' | 'single-repo';
  source: 'orca-task-folder' | 'single-git' | 'child-scan';
  branchName?: string;
  taskFolderId?: string;
  members: RepoMember[];
  scanErrors?: string[];
}

export interface DiffFileSummary {
  id: string;
  repoId: string;
  repoName: string;
  path: string;
  oldPath?: string;
  prefixedPath: string;
  status: FileChangeStatus;
  category: FileCategory;
  additions: number;
  deletions: number;
  isBinary: boolean;
  fingerprint: string;
  patchLoaded: boolean;
  lazyReason?: 'generated' | 'large' | 'binary' | 'budget';
  rawPatch?: string;
  viewedStatus: ViewedStatus;
  viewedAt?: string;
}

export interface RepoDiffSummary {
  id: string;
  displayName: string;
  checkoutPath: string;
  relativePath: string;
  currentBranch: string;
  baseRef: string | null;
  mergeBase: string | null;
  mergedIntoBase?: boolean;
  committedCount: number;
  uncommittedCount: number;
  totalChangedFiles: number;
  additions: number;
  deletions: number;
  files: DiffFileSummary[];
  error?: string;
  scanErrors?: string[];
}

export interface ViewedRecord {
  fingerprint: string;
  viewedAt: string;
}

export type CommentAction = 'resolve' | 'reopen' | 'acknowledge-change' | 'mark-unsent';
export type CommentBatchAction = 'resolve-batch' | 'clear-history';

export interface ReviewComment {
  id: string;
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
  createdAt: string;
  updatedAt: string;
  status?: 'open' | 'resolved';
  sentFileFingerprint?: string;
  resolvedAt?: string;
  resolvedReason?: 'manual' | 'batch';
  acknowledgedFileFingerprint?: string;
  sentSnapshot?: string;
  sentAt?: string;
  sentTo?: string;
}

export interface ReviewGuideFileInput {
  id: string;
  summary: string;
}

export interface ReviewGuideSectionInput {
  title: string;
  overview: string;
  files: ReviewGuideFileInput[];
}

export interface ReviewGuideInput {
  snapshotDigest: string;
  title: string;
  intent: string;
  sections: ReviewGuideSectionInput[];
  unplacedFiles: string[];
}

export interface StoredGuideFile {
  id: string;
  summary: string;
  baseFingerprint: string;
}

export interface StoredGuideSection {
  title: string;
  overview: string;
  files: StoredGuideFile[];
}

export interface StoredGuideUnplacedFile {
  id: string;
  baseFingerprint: string;
}

export interface StoredReviewGuide {
  title: string;
  intent: string;
  snapshotDigest: string;
  updatedAt: string;
  ownerSessionId: string | null;
  sections: StoredGuideSection[];
  unplacedFiles: StoredGuideUnplacedFile[];
}

export type GuideFileDrift = 'fresh' | 'modified';

export interface ReconciledGuideFile {
  id: string;
  summary: string;
  drift: GuideFileDrift;
}

export interface ReconciledGuideSection {
  id: string;
  index: number;
  title: string;
  overview: string;
  files: ReconciledGuideFile[];
  removedCount: number;
  modifiedCount: number;
}

export interface ReconciledGuideUnplacedFile {
  id: string;
  drift: GuideFileDrift;
}

export interface ReconciledReviewGuide {
  title: string;
  intent: string;
  snapshotDigest: string;
  updatedAt: string;
  ownerSessionId: string | null;
  sections: ReconciledGuideSection[];
  unplacedFiles: ReconciledGuideUnplacedFile[];
  addedFiles: string[];
  modifiedCount: number;
  removedCount: number;
  isStale: boolean;
  scanIncompleteWarning?: string;
}

export interface GuideRequestPayload {
  workspace: string;
  scope: DiffScope;
  targetType: 'session' | 'bot';
  targetId: string;
  chatMode?: 'home' | 'new';
}

export interface GuideRequestResponse {
  ok: boolean;
  targetLabel: string;
  workspaceRoot: string;
  scope: DiffScope;
  receipt?: unknown;
}

/** Extensible model reserved for automated PR findings */
export interface ReviewFinding {
  id: string;
  severity: 'info' | 'warning' | 'error';
  repoId: string;
  filePath: string;
  startLine?: number;
  endLine?: number;
  title: string;
  detail: string;
  source?: string;
}

export interface WorkspaceReviewSummary {
  totalFiles: number;
  viewedFiles: number;
  changedSinceViewedFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  activeRepoCount: number;
  zeroChangeRepoCount: number;
}

export interface WorkspaceReviewResponse {
  workspaceRoot: string;
  workspace: WorkspaceTopology;
  scope: DiffScope;
  generatedAt: string;
  searchSnapshotDigest?: string;
  orcaAvailable: boolean;
  cliBin?: string;
  repos: RepoDiffSummary[];
  comments: ReviewComment[];
  summary: WorkspaceReviewSummary;
  guide: ReconciledReviewGuide | null;
  scanIncomplete?: boolean;
  scanErrors?: string[];
  findings?: ReviewFinding[];
}

export interface FileDiffResponse {
  fileId: string;
  repoId: string;
  path: string;
  fingerprint: string;
  isBinary: boolean;
  rawPatch?: string;
  patchLoaded: boolean;
  lazyReason?: DiffFileSummary['lazyReason'];
}

export interface FileContentResponse {
  repoId: string;
  path: string;
  side: CommentSide;
  totalLines: number;
  truncated: boolean;
  available?: boolean;
  lines: string[];
}

export interface WorkspaceListItem {
  path: string;
  displayName: string;
  branch?: string;
  isTaskFolder: boolean;
  source: 'orca' | 'recent';
  worktreeId?: string;
  comment?: string;
  lastActivityAt?: number;
}

export interface OrcaSessionTarget {
  orcaSessionId: string;
  kind: 'chat' | 'terminal';
  agent: string;
  state: string;
  worktreeId?: string;
  workspace?: string;
  repo?: string;
  title: string;
  lastAssistantMessage?: string | null;
  updatedAt?: number;
  matchesWorkspace: boolean;
}

export interface OrcaBotTarget {
  id: string;
  name: string;
  agent: string;
  paused: boolean;
  specialty?: string;
}

export interface OrcaTargetsResponse {
  sessions: OrcaSessionTarget[];
  bots: OrcaBotTarget[];
  orcaAvailable: boolean;
  error?: string;
}

export type DeliveryTargetRequest =
  | {
      type: 'session';
      orcaSessionId: string;
      kind: 'chat' | 'terminal';
      label: string;
    }
  | {
      type: 'bot';
      botName: string;
      chatMode: 'home' | 'new';
      label: string;
    };

export interface DeliverRequest {
  ws: string;
  scope?: DiffScope;
  target: DeliveryTargetRequest;
  commentIds: string[];
  resend?: boolean;
  expectedVersions?: Record<string, string>;
  expectedFileFingerprints?: Record<string, string | null>;
  headerNote?: string;
  subject?: string;
}

export interface DeliverResponse {
  ok: boolean;
  deliveredCount: number;
  targetLabel: string;
  formattedMessage: string;
  comments: ReviewComment[];
  receipt?: unknown;
}

export interface CommitFileSummary {
  path: string;
  oldPath?: string;
  status: FileChangeStatus;
}

export interface CommitSummary {
  sha: string;
  repoId: string;
  committedAtMs: number;
  subject: string;
  files: CommitFileSummary[];
  filesTruncated: boolean;
  shallowBoundary?: boolean;
}

export interface RepoCommitHistory {
  repoId: string;
  repoName: string;
  headOid: string | null;
  baseRef: string | null;
  mergeBase: string | null;
  baseStatus: 'available' | 'empty' | 'unavailable';
  mergedIntoBase: boolean;
  truncated: boolean;
  incomplete: boolean;
  commits: CommitSummary[];
}

export interface WorkspaceCommitsResponse {
  repos: RepoCommitHistory[];
  truncated: boolean;
  incomplete: boolean;
}

export interface CommitDiffResponse {
  sha: string;
  repoId: string;
  committedAtMs: number;
  subject: string;
  body: string;
  files: DiffFileSummary[];
}

export type CommitFileContentResponse =
  | ({ available: true } & FileContentResponse)
  | { available: false; reason: 'submodule' | 'missing' | 'binary' | 'limit' };

export function commitFileId(repoId: string, sha: string, path: string): string {
  return `commit:${repoId}:${sha}:${path}`;
}
