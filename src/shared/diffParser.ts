import type { DiffHunk, DiffLine, FileCategory, SplitDiffRow } from './types.js';

const GENERATED_BASENAMES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'uv.lock',
]);

export function categorizeFilePath(filePath: string): FileCategory {
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.split('/').pop() ?? normalized;

  if (
    GENERATED_BASENAMES.has(base) ||
    /(^|\/)dist\//i.test(normalized) ||
    /\.lock$/i.test(base) ||
    /lock\.(json|ya?ml)$/i.test(base) ||
    /\.min\.[^/]+$/i.test(base) ||
    /\.snap$/i.test(base)
  ) {
    return 'generated';
  }

  if (
    /(^|\/)__tests?__\//i.test(normalized) ||
    /(^|\/)snapshots?\//i.test(normalized) ||
    /\.(test|spec)\.[^/]+$/i.test(base)
  ) {
    return 'test';
  }

  return 'code';
}

export interface ParsedPatchFile {
  oldPath: string;
  newPath: string;
  isBinary: boolean;
  hunks: DiffHunk[];
  rawPatch: string;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1);
    return inner
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .replace(/\\t/g, '\t')
      .replace(/\\n/g, '\n');
  }
  return trimmed;
}

function stripDiffPrefix(p: string): string {
  const unquoted = unquoteGitPath(p);
  if (unquoted === '/dev/null') return '/dev/null';
  if (unquoted.startsWith('a/') || unquoted.startsWith('b/')) {
    return unquoted.slice(2);
  }
  return unquoted;
}

export function parseUnifiedDiff(diffText: string): ParsedPatchFile[] {
  if (!diffText.trim()) return [];

  const lines = diffText.replace(/\r\n/g, '\n').split('\n');
  const files: ParsedPatchFile[] = [];

  let current: ParsedPatchFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let rawLines: string[] = [];
  let oldLineNum = 0;
  let newLineNum = 0;

  const flushFile = () => {
    if (!current) return;
    current.rawPatch = rawLines.join('\n');
    files.push(current);
    current = null;
    currentHunk = null;
    rawLines = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (line.startsWith('diff --git ')) {
      flushFile();
      const rest = line.slice('diff --git '.length);
      let oldPath = '';
      let newPath = '';

      // Parse quoted or space-delimited a/... b/...
      const quotedMatch = rest.match(/^"a\/(.+?)"\s+"b\/(.+)"$/);
      if (quotedMatch) {
        oldPath = unquoteGitPath(`"${quotedMatch[1]}"`);
        newPath = unquoteGitPath(`"${quotedMatch[2]}"`);
      } else {
        const bIdx = rest.lastIndexOf(' b/');
        if (bIdx > 0 && rest.startsWith('a/')) {
          oldPath = rest.slice(2, bIdx);
          newPath = rest.slice(bIdx + 3);
        }
      }

      current = {
        oldPath,
        newPath,
        isBinary: false,
        hunks: [],
        rawPatch: '',
      };
      rawLines = [line];
      continue;
    }

    if (!current) continue;
    rawLines.push(line);

    if (line.startsWith('rename from ')) {
      current.oldPath = unquoteGitPath(line.slice('rename from '.length));
      continue;
    }
    if (line.startsWith('rename to ')) {
      current.newPath = unquoteGitPath(line.slice('rename to '.length));
      continue;
    }
    if (line.startsWith('--- ')) {
      const p = stripDiffPrefix(line.slice(4));
      if (p !== '/dev/null') current.oldPath = p;
      continue;
    }
    if (line.startsWith('+++ ')) {
      const p = stripDiffPrefix(line.slice(4));
      if (p !== '/dev/null') current.newPath = p;
      continue;
    }
    if (
      line.startsWith('Binary files ') ||
      line === 'GIT binary patch'
    ) {
      current.isBinary = true;
      continue;
    }

    const hunkMatch = line.match(HUNK_HEADER_RE);
    if (hunkMatch) {
      const oldStart = Number.parseInt(hunkMatch[1], 10);
      const oldLines = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      const newStart = Number.parseInt(hunkMatch[3], 10);
      const newLines = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;
      currentHunk = {
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        lines: [],
      };
      current.hunks.push(currentHunk);
      oldLineNum = oldStart;
      newLineNum = newStart;
      continue;
    }

    if (!currentHunk) continue;

    if (line.startsWith('+')) {
      currentHunk.lines.push({
        type: 'add',
        oldLine: null,
        newLine: newLineNum,
        content: line.slice(1),
      });
      newLineNum += 1;
    } else if (line.startsWith('-')) {
      currentHunk.lines.push({
        type: 'del',
        oldLine: oldLineNum,
        newLine: null,
        content: line.slice(1),
      });
      oldLineNum += 1;
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({
        type: 'context',
        oldLine: oldLineNum,
        newLine: newLineNum,
        content: line.slice(1),
      });
      oldLineNum += 1;
      newLineNum += 1;
    } else if (line.startsWith('\\ No newline at end of file')) {
      // Metadata line; does not consume line numbers
    }
  }

  flushFile();
  return files;
}

/**
 * Convert a hunk's unified lines into aligned left/right rows for Split diff view.
 */
export function buildSplitRows(lines: DiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.type === 'context') {
      rows.push({ left: line, right: line });
      i += 1;
      continue;
    }

    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];

    while (i < lines.length && lines[i].type === 'del') {
      dels.push(lines[i]);
      i += 1;
    }
    while (i < lines.length && lines[i].type === 'add') {
      adds.push(lines[i]);
      i += 1;
    }

    const pairCount = Math.max(dels.length, adds.length);
    for (let k = 0; k < pairCount; k += 1) {
      rows.push({
        left: dels[k] ?? null,
        right: adds[k] ?? null,
      });
    }
  }

  return rows;
}

/**
 * Format an untracked text file as a standard unified diff patch.
 */
export function buildUntrackedFilePatch(filePath: string, content: string): {
  patch: string;
  hunks: DiffHunk[];
  additions: number;
} {
  const normalized = content.replace(/\r\n/g, '\n');
  const rawLines = normalized.length === 0 ? [] : normalized.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const additions = rawLines.length;
  const header = `@@ -0,0 +1,${additions} @@`;
  const patchLines = [
    `diff --git a/${filePath} b/${filePath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${filePath}`,
  ];

  const hunks: DiffHunk[] = [];
  if (additions > 0) {
    patchLines.push(header);
    const diffLines: DiffLine[] = rawLines.map((line, idx) => {
      patchLines.push(`+${line}`);
      return {
        type: 'add',
        oldLine: null,
        newLine: idx + 1,
        content: line,
      };
    });
    hunks.push({
      header,
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: additions,
      lines: diffLines,
    });
  }

  return {
    patch: patchLines.join('\n'),
    hunks,
    additions,
  };
}
