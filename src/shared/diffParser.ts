import type { FileCategory } from './types.js';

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

/**
 * Format an untracked text file as a standard unified diff patch.
 */
export function buildUntrackedFilePatch(filePath: string, content: string): string {
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();

  const header = [
    `diff --git a/${filePath} b/${filePath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${filePath}`,
  ];
  if (lines.length > 0) {
    header.push(`@@ -0,0 +1,${lines.length} @@`);
    for (const line of lines) header.push(`+${line}`);
  }
  return `${header.join('\n')}\n`;
}
