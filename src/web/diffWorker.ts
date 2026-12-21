import type { DiffBgIntensity, ThemeMode } from '../shared/types.js';

/**
 * Create a bundled Web Worker running @pierre/diffs Shiki highlighting off the main thread.
 */
export function createDiffWorker(): Worker {
  return new Worker(new URL('@pierre/diffs/worker/worker.js', import.meta.url), { type: 'module' });
}

/**
 * Build shadow-DOM unsafeCSS for @pierre/diffs aligned strictly with VS Code Modern
 * Dark (#1e1e1f) and Light (#ffffff) palettes, soft olive/red diff tints, no diagonal
 * hatching on empty buffers, clean split separator, and single-column selection locking.
 */
export function buildDiffUnsafeCSS(params: {
  theme: ThemeMode;
  bgIntensity: DiffBgIntensity;
  tabSize: number;
}): string {
  const isLight = params.theme === 'light';
  const bg = isLight ? '#ffffff' : '#1e1e1f';
  const fg = isLight ? '#24292f' : '#d4d4d4';
  const whitespace = isLight ? '#89929b' : '#687078';
  const fgNumber = isLight ? '#8a8a8a' : '#737373';
  const border = isLight ? '#e4e4e7' : '#2b2b2e';
  const borderSubtle = isLight ? '#ededf0' : '#252528';
  const emptyDiff = isLight ? '#f5f5f7' : '#19191b';
  const accent = isLight ? '#005fb8' : '#0078d4';
  const accentHover = isLight ? '#0052a0' : '#1484db';
  const hoverLineBg = isLight ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.035)';
  const selLineBg = isLight ? 'rgba(0, 95, 184, 0.10)' : 'rgba(0, 120, 212, 0.16)';
  const flashBg = isLight ? 'rgba(0, 95, 184, 0.24)' : 'rgba(0, 120, 212, 0.34)';

  const addGutter = isLight ? '#2da44e' : '#34a853';
  const addText = isLight ? '#1a7f37' : '#73c991';
  const delGutter = isLight ? '#cf222e' : '#e5534b';
  const delText = isLight ? '#cf222e' : '#e56b65';

  // Soft olive-green & soft red washes matching v16 (subtle = exact v16 default)
  const washMap: Record<
    DiffBgIntensity,
    { addBg: string; delBg: string; addEmph: string; delEmph: string }
  > = {
    off: {
      addBg: 'transparent',
      delBg: 'transparent',
      addEmph: 'transparent',
      delEmph: 'transparent',
    },
    subtle: {
      addBg: isLight ? 'rgba(155, 185, 85, 0.16)' : 'rgba(155, 185, 85, 0.12)',
      delBg: isLight ? 'rgba(255, 0, 0, 0.08)' : 'rgba(241, 76, 76, 0.12)',
      addEmph: isLight ? 'rgba(155, 185, 85, 0.30)' : 'rgba(155, 185, 85, 0.24)',
      delEmph: isLight ? 'rgba(241, 76, 76, 0.18)' : 'rgba(241, 76, 76, 0.24)',
    },
    normal: {
      addBg: isLight ? 'rgba(155, 185, 85, 0.24)' : 'rgba(155, 185, 85, 0.19)',
      delBg: isLight ? 'rgba(241, 76, 76, 0.14)' : 'rgba(241, 76, 76, 0.19)',
      addEmph: isLight ? 'rgba(155, 185, 85, 0.38)' : 'rgba(155, 185, 85, 0.32)',
      delEmph: isLight ? 'rgba(241, 76, 76, 0.25)' : 'rgba(241, 76, 76, 0.32)',
    },
    strong: {
      addBg: isLight ? 'rgba(155, 185, 85, 0.33)' : 'rgba(155, 185, 85, 0.27)',
      delBg: isLight ? 'rgba(241, 76, 76, 0.21)' : 'rgba(241, 76, 76, 0.27)',
      addEmph: isLight ? 'rgba(155, 185, 85, 0.48)' : 'rgba(155, 185, 85, 0.42)',
      delEmph: isLight ? 'rgba(241, 76, 76, 0.33)' : 'rgba(241, 76, 76, 0.42)',
    },
  };

  const wash = washMap[params.bgIntensity] ?? washMap.subtle;
  const uiFont =
    '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Segoe UI", "Microsoft YaHei", sans-serif';
  const monoFont =
    'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, "Cascadia Code", "JetBrains Mono", Consolas, monospace';

  return `
    :host, [data-diff], [data-file], [data-diffs-header], [data-error-wrapper], [data-virtualizer-buffer] {
      --diffs-bg: ${bg} !important;
      --diffs-fg: ${fg} !important;
      --diffs-dark-bg: ${bg};
      --diffs-light-bg: ${bg};
      --diffs-dark: ${fg};
      --diffs-light: ${fg};
      --diffs-fg-number-override: ${fgNumber};
      --diffs-bg-separator-override: transparent;
      --diffs-bg-buffer-override: ${emptyDiff};
      --diffs-bg-context-override: ${bg};
      --diffs-bg-context-gutter-override: ${emptyDiff};
      --diffs-addition-color-override: ${addGutter};
      --diffs-deletion-color-override: ${delGutter};
      --diffs-fg-number-addition-override: ${addText};
      --diffs-fg-number-deletion-override: ${delText};
      --diffs-modified-color-override: ${accent};
      --diffs-bg-addition-emphasis-override: ${wash.addEmph};
      --diffs-bg-deletion-emphasis-override: ${wash.delEmph};
      --diffs-font-family: ${monoFont};
      --diffs-header-font-family: ${uiFont};
      --diffs-font-size: 13px;
      --diffs-line-height: 21px;
      --diffs-whitespace-color: var(--vs-diff-whitespace, ${whitespace});
      --diffs-tab-size: ${params.tabSize};
      --diffs-gap-block: 0px;
      --diffs-gap-inline: 0px;
      --diffs-min-number-column-width-default: 3.2ch;
      --diffs-gap-style: 0px solid transparent;
    }

    pre, code {
      background-color: ${bg} !important;
      tab-size: var(--diffs-tab-size);
    }

    /* Paint markers behind the original inline text, preserving native tab stops and wrapping. */
    [data-ws='space'] {
      background-image: radial-gradient(circle at center, var(--diffs-whitespace-color) 0.8px, transparent 1.2px);
      background-size: 1ch 100%;
      background-repeat: repeat-x;
    }

    [data-ws='tab'] {
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'%3E%3Cpath d='M0 4h7M4.5 1.5 7 4l-2.5 2.5' fill='none' stroke='%23${whitespace.slice(1)}' stroke-width='0.8'/%3E%3C/svg%3E");
      background-position: left center;
      background-size: 1ch auto;
      background-repeat: no-repeat;
    }

    [data-file-info], [data-diffs-header] {
      display: none !important;
    }

    /* Clean split center divider */
    [data-diff-type='split'][data-overflow='scroll'] [data-additions] {
      border-left: 1px solid ${border} !important;
    }
    [data-diff-type='split'][data-overflow='scroll'] [data-deletions] {
      border-right: none !important;
    }
    [data-diff-type='split'][data-overflow='wrap'] [data-additions] [data-gutter] {
      border-left: 1px solid ${border} !important;
    }
    [data-diff-type='split'][data-overflow='wrap'] [data-deletions] [data-content] {
      border-right: none !important;
    }

    /* Remove harsh diagonal stripes on empty counterpart regions */
    [data-content-buffer],
    [data-gutter-buffer='buffer'] {
      background-image: none !important;
      background-color: ${emptyDiff} !important;
    }

    /* Soft olive-green & soft red diff washes */
    [data-background] [data-line][data-line-type='change-addition'],
    [data-background] [data-no-newline][data-line-type='change-addition'],
    [data-background] [data-column-number][data-line-type='change-addition'],
    [data-background] [data-gutter-buffer][data-line-type='change-addition'] {
      background-color: ${wash.addBg} !important;
    }
    [data-background] [data-line][data-line-type='change-deletion'],
    [data-background] [data-no-newline][data-line-type='change-deletion'],
    [data-background] [data-column-number][data-line-type='change-deletion'],
    [data-background] [data-gutter-buffer][data-line-type='change-deletion'] {
      background-color: ${wash.delBg} !important;
    }

    /* Clean 3px vertical indicator bars (no dotted/dashed deletion stripe) */
    [data-indicators='bars'] [data-column-number][data-line-type='change-addition']:before {
      width: 3px !important;
      background-color: ${addGutter} !important;
    }
    [data-indicators='bars'] [data-column-number][data-line-type='change-deletion']:before {
      width: 3px !important;
      background-image: none !important;
      background-color: ${delGutter} !important;
    }

    [data-column-number] {
      background-color: ${bg};
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      padding-left: 26px !important;
      padding-right: 10px !important;
      color: ${fgNumber};
    }

    [data-line] {
      padding-left: 12px !important;
      padding-right: 12px !important;
      cursor: text;
    }

    /* Gentle line hover */
    [data-line][data-hovered]:not([data-line-type='change-addition']):not([data-line-type='change-deletion']),
    [data-column-number][data-hovered]:not([data-line-type='change-addition']):not([data-line-type='change-deletion']) {
      background-color: ${hoverLineBg} !important;
    }

    /* Selected lines or hovered comment target range */
    [data-line][data-selected-line],
    [data-column-number][data-selected-line],
    [data-line][data-cmt-hover],
    [data-column-number][data-cmt-hover] {
      background-color: ${selLineBg} !important;
    }

    [data-line][data-search-hit] { box-shadow: inset 2px 0 #b88a26; }
    ::highlight(guidediff-search-hit) {
      color: #1e1e1e;
      background-color: #f8df8b;
    }

    /* Jump-to-line flash animation */
    @keyframes vsLineFlash {
      0% { background-color: ${flashBg}; }
      100% { background-color: transparent; }
    }
    [data-line][data-cmt-flash],
    [data-column-number][data-cmt-flash] {
      animation: vsLineFlash 1.2s ease !important;
    }

    /* Single-column text selection lock in split diff */
    :host([data-lock-side='deletions']) [data-additions],
    [data-lock-side='deletions'] [data-additions] {
      user-select: none !important;
      -webkit-user-select: none !important;
    }
    :host([data-lock-side='additions']) [data-deletions],
    [data-lock-side='additions'] [data-deletions] {
      user-select: none !important;
      -webkit-user-select: none !important;
    }

    /* Refined VS Code Modern '+' gutter utility button (single-side hover) */
    [data-gutter-utility-slot] {
      left: 5px !important;
      right: auto !important;
      align-items: center;
      justify-content: flex-start !important;
    }
    [data-utility-button] {
      width: 17px !important;
      height: 17px !important;
      margin-right: 0 !important;
      border-radius: 4px !important;
      background-color: ${accent} !important;
      color: #ffffff !important;
      font-family: ${uiFont};
      transition: background-color 100ms ease, transform 100ms ease;
    }
    [data-utility-button]:hover {
      background-color: ${accentHover} !important;
      transform: scale(1.04);
    }
    [data-utility-button]:before {
      display: none !important;
    }

    /* Whisper-quiet hunk separator (zero heavy box or double-border right under file description) */
    [data-separator='line-info'] {
      height: 26px !important;
      margin-block: 0 !important;
      background-color: transparent !important;
      border-top: 1px solid ${borderSubtle};
      border-bottom: 1px solid ${borderSubtle};
    }
    [data-separator='line-info'][data-separator-first] {
      border-top: none !important;
      border-bottom: none !important;
      height: 28px !important;
    }
    [data-separator='line-info'] [data-separator-wrapper],
    [data-separator='line-info'] [data-separator-content],
    [data-separator='line-info'] [data-expand-button] {
      background-color: transparent !important;
      border-radius: 0 !important;
      border-color: transparent !important;
      color: ${fgNumber} !important;
      font-family: ${uiFont};
      font-size: 11.5px !important;
    }
    [data-separator='line-info']:hover [data-separator-wrapper] {
      background-color: ${hoverLineBg} !important;
    }
    [data-separator='line-info'] [data-expand-button]:hover,
    [data-separator='line-info'] [data-separator-content]:hover {
      color: ${fg} !important;
    }

    /* Side-scoped inline annotation rows: preserve @pierre/diffs column-width sticky geometry */
    [data-line-annotation] {
      --diffs-annotation-bg: transparent !important;
      background-color: transparent !important;
      padding: 0 !important;
    }
    [data-gutter-buffer='annotation'] {
      --diffs-annotation-bg: transparent !important;
      background-color: transparent !important;
      border-bottom: 1px solid ${borderSubtle};
    }
    [data-annotation-content] {
      white-space: normal;
      font-family: ${uiFont};
    }

    /* Word diff reset when bgIntensity === 'off' */
    ${
      params.bgIntensity === 'off'
        ? `
    pre:not([data-background]) [data-line-type='change-addition'] [data-diff-span],
    pre:not([data-background]) [data-line-type='change-deletion'] [data-diff-span] {
      background-color: transparent !important;
    }`
        : ''
    }
  `;
}
