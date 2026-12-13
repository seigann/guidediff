import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  buildGuidePutCommand,
  posixSingleQuote,
  tryNormalizeOwnerSessionId,
} from '../shared/guideFormat.js';
import type {
  DiffFileSummary,
  DiffScope,
  ReconciledGuideFile,
  ReconciledGuideSection,
  ReconciledGuideUnplacedFile,
  ReconciledReviewGuide,
  RepoDiffSummary,
  ReviewGuideInput,
  StoredGuideSection,
  StoredGuideUnplacedFile,
  StoredReviewGuide,
  WorkspaceTopology,
} from '../shared/types.js';
import { getRepoDiffSummary } from './gitDiff.js';
import { resolveInstalledCliBin, StateStore } from './stateStore.js';
import { detectWorkspaceTopology } from './workspace.js';

export const MAX_GUIDE_FILE_BYTES = 512 * 1024;
export const MAX_GUIDE_TITLE_CHARS = 200;
export const MAX_GUIDE_INTENT_CHARS = 1000;
export const MAX_SECTION_TITLE_CHARS = 200;
export const MAX_SECTION_OVERVIEW_CHARS = 4000;
export const MAX_FILE_SUMMARY_CHARS = 500;
export const MIN_GUIDE_SECTIONS = 1;
export const MAX_GUIDE_SECTIONS = 8;

export class GuideValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuideValidationError';
  }
}

export interface WorkspaceGuideScan {
  topology: WorkspaceTopology;
  scope: DiffScope;
  repos: RepoDiffSummary[];
  allFiles: DiffFileSummary[];
  snapshotDigest: string;
  scanErrors: string[];
}

export function collectWorkspaceScanErrors(
  topology: WorkspaceTopology,
  repos: RepoDiffSummary[],
): string[] {
  const errors: string[] = [];

  if (topology.scanErrors && topology.scanErrors.length > 0) {
    errors.push(...topology.scanErrors);
  }

  const seenRepoIds = new Set<string>();
  const seenFileIds = new Set<string>();

  for (const repo of repos) {
    if (seenRepoIds.has(repo.id)) {
      errors.push(`Duplicate repository id "${repo.id}"`);
    }
    seenRepoIds.add(repo.id);

    if (repo.error) {
      errors.push(`Repo "${repo.id}": ${repo.error}`);
    }
    if (repo.scanErrors && repo.scanErrors.length > 0) {
      for (const err of repo.scanErrors) {
        errors.push(`Repo "${repo.id}": ${err}`);
      }
    }
    for (const file of repo.files) {
      if (seenFileIds.has(file.id)) {
        errors.push(`Duplicate file id "${file.id}"`);
      }
      seenFileIds.add(file.id);
    }
  }

  return errors;
}

export function computeSnapshotDigest(
  topology: WorkspaceTopology,
  scope: DiffScope,
  repos: RepoDiffSummary[],
): string {
  const repoMeta = [...repos]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => ({
      id: r.id,
      currentBranch: r.currentBranch,
      baseRef: r.baseRef,
      mergeBase: r.mergeBase,
    }));

  const fileTuples = repos
    .flatMap((r) => r.files)
    .map((f) => [f.id, f.fingerprint] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));

  const payload = JSON.stringify({
    version: 1,
    workspaceRoot: topology.rootPath,
    scope,
    repos: repoMeta,
    files: fileTuples,
  });

  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Scan workspace topology and live diffs directly without mutating "recent workspaces".
 */
export async function scanWorkspaceForGuide(
  rawWorkspacePath: string,
  scope: DiffScope,
): Promise<WorkspaceGuideScan> {
  const topology = await detectWorkspaceTopology(rawWorkspacePath);
  const isMultiRepo = topology.mode === 'multi-repo';

  const repos = await Promise.all(
    topology.members.map((member) =>
      getRepoDiffSummary({
        member,
        isMultiRepo,
        scope,
        viewedMap: {},
      }),
    ),
  );

  repos.sort((a, b) => {
    const aHas = a.totalChangedFiles > 0 ? 0 : 1;
    const bHas = b.totalChangedFiles > 0 ? 0 : 1;
    if (aHas !== bHas) return aHas - bHas;
    return 0;
  });

  const allFiles = repos.flatMap((r) => r.files);
  const scanErrors = collectWorkspaceScanErrors(topology, repos);
  const snapshotDigest = computeSnapshotDigest(topology, scope, repos);

  return {
    topology,
    scope,
    repos,
    allFiles,
    snapshotDigest,
    scanErrors,
  };
}

export function formatGuideBrief(
  scan: WorkspaceGuideScan,
  cliBin = resolveInstalledCliBin(),
): string {
  const { topology, scope, repos, allFiles, snapshotDigest } = scan;
  const lines: string[] = [];

  lines.push(`# guidediff Guide Brief`);
  lines.push('');
  lines.push(`- workspaceRoot: ${topology.rootPath}`);
  lines.push(`- mode: ${topology.mode} (${topology.source})`);
  lines.push(`- scope: ${scope}`);
  lines.push(`- snapshotDigest: ${snapshotDigest}`);
  lines.push(`- totalChangedFiles: ${allFiles.length}`);
  lines.push('');
  lines.push(`## Repositories`);
  for (const r of repos) {
    const basePart = r.baseRef ? ` <- ${r.baseRef}` : '';
    lines.push(
      `- ${r.id} (${r.currentBranch}${basePart}): ${r.totalChangedFiles} files (+${r.additions}/-${r.deletions})`,
    );
  }
  lines.push('');
  lines.push(`## Authoritative Changed Files (${allFiles.length})`);
  lines.push(
    `Every file.id below MUST appear exactly once across sections[].files[].id and unplacedFiles[].`,
  );
  lines.push('');
  for (const f of allFiles) {
    const renameHint = f.oldPath && f.oldPath !== f.path ? ` (from ${f.oldPath})` : '';
    lines.push(
      `- id: ${JSON.stringify(f.id)} | status: ${f.status} | +${f.additions}/-${f.deletions} | category: ${f.category}${renameHint}`,
    );
  }
  lines.push('');
  lines.push(`## Required JSON Schema`);
  lines.push('```json');
  lines.push(
    JSON.stringify(
      {
        snapshotDigest,
        title: '<1-line changeset summary, <= 200 chars>',
        intent: '<1-2 sentences on motivation & goal, <= 1000 chars>',
        sections: [
          {
            title: '<Concept-ordered chapter title, <= 200 chars>',
            overview:
              '<2-6 sentences explaining what changed, why, and key review focus; supports **bold**, `code`, bullet lists, fenced code blocks, and > [!IMPORTANT] / > [!WARNING] callouts>',
            files: [
              {
                id: allFiles[0]?.id ?? '<repoId:relative/path>',
                summary:
                  '<1-2 sentences on this file role in the chapter, <= 500 chars>',
              },
            ],
          },
        ],
        unplacedFiles: ['<optional low-signal/generated file.id, or []>'],
      },
      null,
      2,
    ),
  );
  lines.push('```');
  lines.push('');
  lines.push(`## Chaptering Rules`);
  lines.push(
    `- Provide 1..8 concept-ordered chapters (typically 2-5): core contract/entrypoint first, downstream cross-repo integration & tests middle, glue/config last.`,
  );
  lines.push(
    `- Copy each file.id verbatim from the list above; do not abbreviate or invent IDs.`,
  );
  lines.push(
    `- Place low-signal generated/lockfiles (e.g. pnpm-lock.yaml) in unplacedFiles[] (use [] when all files belong in chapters).`,
  );
  lines.push(
    `- Copy snapshotDigest verbatim; if workspace files change before submission, re-run guide brief.`,
  );
  lines.push('');
  lines.push(`## Submit Command`);
  lines.push(
    buildGuidePutCommand(topology.rootPath, scope, '<guide.json>', cliBin),
  );
  lines.push('');

  return lines.join('\n');
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function assertBoundedString(
  value: unknown,
  fieldName: string,
  maxChars: number,
  options: { singleLine?: boolean } = {},
): string {
  if (typeof value !== 'string') {
    throw new GuideValidationError(`Field "${fieldName}" must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new GuideValidationError(`Field "${fieldName}" must not be empty`);
  }
  if (options.singleLine && /[\r\n]/.test(trimmed)) {
    throw new GuideValidationError(`Field "${fieldName}" must be a single line`);
  }
  if (trimmed.length > maxChars) {
    throw new GuideValidationError(
      `Field "${fieldName}" exceeds maximum length of ${maxChars} characters (got ${trimmed.length})`,
    );
  }
  return trimmed;
}

export function resolveOwnerSessionIdForPut(options: {
  session?: string;
  noSession?: boolean;
  envSessionId?: string;
}): string | null {
  if (options.session !== undefined && options.noSession) {
    throw new GuideValidationError(
      'Options "--session" and "--no-session" are mutually exclusive',
    );
  }
  if (options.noSession) {
    return null;
  }
  if (options.session !== undefined) {
    const normalized = tryNormalizeOwnerSessionId(options.session);
    if (!normalized) {
      throw new GuideValidationError(
        'Invalid --session value: expected [A-Za-z0-9][A-Za-z0-9._-]{0,127} (optional "orca_session_id:" prefix) without whitespace or control characters',
      );
    }
    return normalized;
  }

  if ('envSessionId' in options) {
    const rawEnv = options.envSessionId;
    if (rawEnv === undefined || rawEnv === '') {
      return null;
    }
    const normalized = tryNormalizeOwnerSessionId(rawEnv);
    if (!normalized) {
      throw new GuideValidationError(
        'Invalid session ID environment variable: expected [A-Za-z0-9][A-Za-z0-9._-]{0,127} (optional "orca_session_id:" prefix) without whitespace or control characters. Fix GUIDEDIFF_SESSION_ID / ORCA_AGENT_SESSION_ID or pass --no-session.',
      );
    }
    return normalized;
  }

  const fromGuidediff = process.env.GUIDEDIFF_SESSION_ID;
  const fromOrca = process.env.ORCA_AGENT_SESSION_ID;
  const rawEnv = fromGuidediff || fromOrca;
  const envVarName = fromGuidediff ? 'GUIDEDIFF_SESSION_ID' : 'ORCA_AGENT_SESSION_ID';
  if (rawEnv === undefined || rawEnv === '') {
    return null;
  }
  const normalized = tryNormalizeOwnerSessionId(rawEnv);
  if (!normalized) {
    throw new GuideValidationError(
      `Invalid ${envVarName} environment variable: expected [A-Za-z0-9][A-Za-z0-9._-]{0,127} (optional "orca_session_id:" prefix) without whitespace or control characters. Fix the env var or pass --no-session.`,
    );
  }
  return normalized;
}

export function validateAndNormalizeGuide(
  rawInput: unknown,
  scan: Pick<WorkspaceGuideScan, 'allFiles' | 'snapshotDigest'>,
  options: { ownerSessionId?: string | null } = {},
): StoredReviewGuide {
  if (!isPlainObject(rawInput)) {
    throw new GuideValidationError('Guide payload must be a JSON object');
  }

  const snapshotDigest = assertBoundedString(
    rawInput.snapshotDigest,
    'snapshotDigest',
    128,
    { singleLine: true },
  );
  if (snapshotDigest !== scan.snapshotDigest) {
    throw new GuideValidationError(
      `Snapshot digest mismatch (got ${snapshotDigest}, live is ${scan.snapshotDigest}). Workspace files changed after \`guide brief\` was run; re-run \`guidediff guide brief\` and re-submit.`,
    );
  }

  const title = assertBoundedString(rawInput.title, 'title', MAX_GUIDE_TITLE_CHARS, {
    singleLine: true,
  });
  const intent = assertBoundedString(rawInput.intent, 'intent', MAX_GUIDE_INTENT_CHARS);

  if (!Array.isArray(rawInput.sections)) {
    throw new GuideValidationError('Field "sections" must be an array');
  }
  if (
    rawInput.sections.length < MIN_GUIDE_SECTIONS ||
    rawInput.sections.length > MAX_GUIDE_SECTIONS
  ) {
    throw new GuideValidationError(
      `Field "sections" must contain between ${MIN_GUIDE_SECTIONS} and ${MAX_GUIDE_SECTIONS} chapters (got ${rawInput.sections.length})`,
    );
  }

  if (!Array.isArray(rawInput.unplacedFiles)) {
    throw new GuideValidationError(
      'Field "unplacedFiles" must be an array of file.id strings (use [] if none)',
    );
  }

  const liveById = new Map<string, DiffFileSummary>();
  for (const f of scan.allFiles) {
    liveById.set(f.id, f);
  }

  const seenIds = new Set<string>();
  const duplicateIds: string[] = [];
  const unknownIds: string[] = [];

  const recordId = (id: string) => {
    if (!liveById.has(id)) {
      unknownIds.push(id);
    } else if (seenIds.has(id)) {
      duplicateIds.push(id);
    } else {
      seenIds.add(id);
    }
  };

  const normalizedSections: StoredGuideSection[] = [];
  for (let i = 0; i < rawInput.sections.length; i += 1) {
    const rawSection = rawInput.sections[i];
    if (!isPlainObject(rawSection)) {
      throw new GuideValidationError(`sections[${i}] must be an object`);
    }
    const secTitle = assertBoundedString(
      rawSection.title,
      `sections[${i}].title`,
      MAX_SECTION_TITLE_CHARS,
      { singleLine: true },
    );
    const secOverview = assertBoundedString(
      rawSection.overview,
      `sections[${i}].overview`,
      MAX_SECTION_OVERVIEW_CHARS,
    );
    if (!Array.isArray(rawSection.files) || rawSection.files.length === 0) {
      throw new GuideValidationError(
        `sections[${i}].files must be a non-empty array`,
      );
    }

    const secFiles: Array<{ id: string; summary: string; baseFingerprint: string }> = [];
    for (let j = 0; j < rawSection.files.length; j += 1) {
      const rawFile = rawSection.files[j];
      if (!isPlainObject(rawFile)) {
        throw new GuideValidationError(`sections[${i}].files[${j}] must be an object`);
      }
      const id = assertBoundedString(rawFile.id, `sections[${i}].files[${j}].id`, 1024, {
        singleLine: true,
      });
      const summary = assertBoundedString(
        rawFile.summary,
        `sections[${i}].files[${j}].summary`,
        MAX_FILE_SUMMARY_CHARS,
      );
      recordId(id);
      const live = liveById.get(id);
      secFiles.push({
        id,
        summary,
        baseFingerprint: live?.fingerprint ?? '',
      });
    }

    normalizedSections.push({
      title: secTitle,
      overview: secOverview,
      files: secFiles,
    });
  }

  const normalizedUnplaced: StoredGuideUnplacedFile[] = [];
  for (let k = 0; k < rawInput.unplacedFiles.length; k += 1) {
    const rawId = rawInput.unplacedFiles[k];
    const id = assertBoundedString(rawId, `unplacedFiles[${k}]`, 1024, {
      singleLine: true,
    });
    recordId(id);
    const live = liveById.get(id);
    normalizedUnplaced.push({
      id,
      baseFingerprint: live?.fingerprint ?? '',
    });
  }

  const missingIds = scan.allFiles
    .filter((f) => !seenIds.has(f.id))
    .map((f) => f.id);

  if (missingIds.length > 0 || unknownIds.length > 0 || duplicateIds.length > 0) {
    const details: string[] = ['Guide file partition check failed (must cover 100% of live files exactly once):'];
    if (missingIds.length > 0) {
      details.push(`  missingIds (${missingIds.length}): ${JSON.stringify(missingIds)}`);
    }
    if (unknownIds.length > 0) {
      details.push(`  unknownIds (${unknownIds.length}): ${JSON.stringify(unknownIds)}`);
    }
    if (duplicateIds.length > 0) {
      details.push(`  duplicateIds (${duplicateIds.length}): ${JSON.stringify(duplicateIds)}`);
    }
    throw new GuideValidationError(details.join('\n'));
  }

  const normalized: StoredReviewGuide = {
    title,
    intent,
    snapshotDigest,
    updatedAt: new Date().toISOString(),
    ownerSessionId: options.ownerSessionId ?? null,
    sections: normalizedSections,
    unplacedFiles: normalizedUnplaced,
  };
  return normalized;
}

export function reconcileGuide(
  stored: StoredReviewGuide | null,
  liveFiles: DiffFileSummary[],
  scanErrors: string[] = [],
): ReconciledReviewGuide | null {
  if (!stored) return null;

  const liveById = new Map<string, DiffFileSummary>();
  for (const f of liveFiles) {
    liveById.set(f.id, f);
  }

  const scanIncomplete = scanErrors.length > 0;
  const coveredIds = new Set<string>();
  let totalModified = 0;
  let totalRemoved = 0;

  const sections: ReconciledGuideSection[] = stored.sections.map((sec, idx) => {
    const files: ReconciledGuideFile[] = [];
    let secModified = 0;
    let secRemoved = 0;

    for (const sf of sec.files) {
      coveredIds.add(sf.id);
      const live = liveById.get(sf.id);
      if (!live) {
        if (!scanIncomplete) {
          secRemoved += 1;
          totalRemoved += 1;
        }
        continue;
      }
      const drift = live.fingerprint === sf.baseFingerprint ? 'fresh' : 'modified';
      if (drift === 'modified') {
        secModified += 1;
        totalModified += 1;
      }
      files.push({
        id: sf.id,
        summary: sf.summary,
        drift,
      });
    }

    return {
      id: `ch-${idx + 1}`,
      index: idx + 1,
      title: sec.title,
      overview: sec.overview,
      files,
      removedCount: secRemoved,
      modifiedCount: secModified,
    };
  });

  const unplacedFiles: ReconciledGuideUnplacedFile[] = [];
  for (const uf of stored.unplacedFiles) {
    coveredIds.add(uf.id);
    const live = liveById.get(uf.id);
    if (!live) {
      if (!scanIncomplete) {
        totalRemoved += 1;
      }
      continue;
    }
    const drift = live.fingerprint === uf.baseFingerprint ? 'fresh' : 'modified';
    if (drift === 'modified') {
      totalModified += 1;
    }
    unplacedFiles.push({
      id: uf.id,
      drift,
    });
  }

  const addedFiles = liveFiles
    .filter((f) => !coveredIds.has(f.id))
    .map((f) => f.id);

  const isStale = totalModified > 0 || addedFiles.length > 0 || totalRemoved > 0;

  return {
    title: stored.title,
    intent: stored.intent,
    snapshotDigest: stored.snapshotDigest,
    updatedAt: stored.updatedAt,
    ownerSessionId: stored.ownerSessionId ?? null,
    sections,
    unplacedFiles,
    addedFiles,
    modifiedCount: totalModified,
    removedCount: totalRemoved,
    isStale,
    ...(scanIncomplete
      ? {
          scanIncompleteWarning: `部分仓库差异读取不完整（${scanErrors.join('; ')}），暂保留旧导读且未将缺失条目计为已撤回。`,
        }
      : {}),
  };
}

export async function runGuideBrief(params: {
  workspacePath: string;
  scope: DiffScope;
}): Promise<{ brief: string; scan: WorkspaceGuideScan }> {
  const scan = await scanWorkspaceForGuide(params.workspacePath, params.scope);
  if (scan.scanErrors.length > 0) {
    throw new GuideValidationError(
      `Cannot generate guide brief because workspace scan is incomplete:\n- ${scan.scanErrors.join('\n- ')}`,
    );
  }
  if (scan.allFiles.length === 0) {
    throw new GuideValidationError(
      `No changed files found in ${posixSingleQuote(scan.topology.rootPath)} for scope "${params.scope}".`,
    );
  }
  return {
    brief: formatGuideBrief(scan),
    scan,
  };
}

export async function runGuidePut(params: {
  workspacePath: string;
  scope: DiffScope;
  filePath: string;
  session?: string;
  noSession?: boolean;
  envSessionId?: string;
  stateStore?: StateStore;
}): Promise<{
  workspaceRoot: string;
  scope: DiffScope;
  guide: StoredReviewGuide;
  placedCount: number;
  unplacedCount: number;
}> {
  const ownerSessionId = resolveOwnerSessionIdForPut({
    session: params.session,
    noSession: params.noSession,
    ...('envSessionId' in params ? { envSessionId: params.envSessionId } : {}),
  });

  const resolvedFile = path.resolve(params.filePath);
  let st: Awaited<ReturnType<typeof fs.stat>>;
  try {
    st = await fs.stat(resolvedFile);
  } catch {
    throw new GuideValidationError(`Guide file does not exist: ${resolvedFile}`);
  }
  if (!st.isFile()) {
    throw new GuideValidationError(`Guide path is not a regular file: ${resolvedFile}`);
  }
  if (st.size > MAX_GUIDE_FILE_BYTES) {
    throw new GuideValidationError(
      `Guide file exceeds ${MAX_GUIDE_FILE_BYTES} bytes limit (got ${st.size} bytes)`,
    );
  }

  const rawBuf = await fs.readFile(resolvedFile);
  if (rawBuf.byteLength > MAX_GUIDE_FILE_BYTES) {
    throw new GuideValidationError(
      `Guide file exceeds ${MAX_GUIDE_FILE_BYTES} bytes limit`,
    );
  }

  let parsedJson: ReviewGuideInput;
  try {
    parsedJson = JSON.parse(rawBuf.toString('utf8')) as ReviewGuideInput;
  } catch (err) {
    throw new GuideValidationError(
      `Invalid JSON in ${resolvedFile}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const scan = await scanWorkspaceForGuide(params.workspacePath, params.scope);
  if (scan.scanErrors.length > 0) {
    throw new GuideValidationError(
      `Refusing to save guide because workspace scan is incomplete:\n- ${scan.scanErrors.join('\n- ')}`,
    );
  }
  if (scan.allFiles.length === 0) {
    throw new GuideValidationError(
      `Refusing to save guide: no changed files found in ${posixSingleQuote(scan.topology.rootPath)} for scope "${params.scope}".`,
    );
  }

  const stored = validateAndNormalizeGuide(parsedJson, scan, { ownerSessionId });
  const store = params.stateStore ?? new StateStore();
  await store.saveGuide(scan.topology.rootPath, params.scope, stored);

  const placedCount = stored.sections.reduce((acc, s) => acc + s.files.length, 0);
  const unplacedCount = stored.unplacedFiles.length;

  return {
    workspaceRoot: scan.topology.rootPath,
    scope: params.scope,
    guide: stored,
    placedCount,
    unplacedCount,
  };
}

export async function runGuideClear(params: {
  workspacePath: string;
  scope: DiffScope;
  stateStore?: StateStore;
}): Promise<{ workspaceRoot: string; scope: DiffScope; cleared: boolean }> {
  const topology = await detectWorkspaceTopology(params.workspacePath);
  const store = params.stateStore ?? new StateStore();
  const cleared = await store.clearGuide(topology.rootPath, params.scope);
  return {
    workspaceRoot: topology.rootPath,
    scope: params.scope,
    cleared,
  };
}
