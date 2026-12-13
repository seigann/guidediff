import type { DiffBgIntensity, ThemeMode } from '../shared/types.js';

/**
 * Create a bundled Web Worker running @pierre/diffs Shiki highlighting off the main thread.
 */
export function createDiffWorker(): Worker {
  return new Worker(
    new URL('@pierre/diffs/worker/worker.js', import.meta.url),
    { type: 'module' },
  );
}

const INTENSITY_MIX = {
  normal: { restMixLight: 55, restMixDark: 45, hoverMixLight: 45, hoverMixDark: 35 },
  strong: { restMixLight: 35, restMixDark: 25, hoverMixLight: 25, hoverMixDark: 15 },
} as const;

const LIGHT_FACTOR = 0.97;
const DARK_FACTOR = 0.91;

function ratioPct(v: number, denom: number): string {
  return (v / denom).toFixed(2);
}

function buildIntensityCSS(intensity: DiffBgIntensity): string {
  const noBgWordReset = `
    pre:not([data-background]) [data-line-type='change-addition'] [data-diff-span],
    pre:not([data-background]) [data-line-type='change-deletion'] [data-diff-span] {
      background-color: transparent !important;
    }
  `;

  if (intensity === 'off') {
    return noBgWordReset;
  }

  if (intensity === 'subtle') {
    return `
      [data-background] [data-line-type='change-deletion']:is([data-line], [data-no-newline])[data-hovered] {
        --mix-light: ${ratioPct(80, LIGHT_FACTOR)}%;
        --mix-dark: ${ratioPct(75, DARK_FACTOR)}%;
      }
      [data-background] [data-line-type='change-addition']:is([data-line], [data-no-newline])[data-hovered] {
        --mix-light: ${ratioPct(80, LIGHT_FACTOR)}%;
        --mix-dark: ${ratioPct(70, DARK_FACTOR)}%;
      }
      ${noBgWordReset}
    `;
  }

  const cfg = INTENSITY_MIX[intensity];
  const sel =
    "[data-background] :is([data-line-type='change-addition'], [data-line-type='change-deletion']):is([data-line], [data-no-newline])";

  return `
    ${sel}:not([data-hovered]) {
      --mix-light: ${cfg.restMixLight}%;
      --mix-dark: ${cfg.restMixDark}%;
    }
    ${sel}[data-hovered] {
      --mix-light: ${ratioPct(cfg.hoverMixLight, LIGHT_FACTOR)}%;
      --mix-dark: ${ratioPct(cfg.hoverMixDark, DARK_FACTOR)}%;
    }
    ${noBgWordReset}
  `;
}

/**
 * Build shadow-DOM unsafeCSS for @pierre/diffs so chrome and code share one continuous
 * OKLCH obsidian (or light) canvas, with plannotator's subtle/normal/strong line washes.
 */
export function buildDiffUnsafeCSS(params: {
  theme: ThemeMode;
  bgIntensity: DiffBgIntensity;
  tabSize: number;
}): string {
  const isLight = params.theme === 'light';
  const bg = isLight ? 'oklch(97% .005 260)' : 'oklch(15% .02 260)';
  const fg = isLight ? 'oklch(18% .02 260)' : 'oklch(90% .01 260)';
  const sepBg = isLight
    ? 'color-mix(in srgb, oklch(88% .01 260) 40%, oklch(97% .005 260))'
    : 'color-mix(in srgb, oklch(35% .02 260) 25%, oklch(15% .02 260))';

  return `
    :host, [data-diff], [data-file], [data-diffs-header], [data-error-wrapper], [data-virtualizer-buffer] {
      --diffs-bg: ${bg} !important;
      --diffs-fg: ${fg} !important;
      --diffs-dark-bg: ${bg};
      --diffs-light-bg: ${bg};
      --diffs-dark: ${fg};
      --diffs-light: ${fg};
      --diffs-bg-separator-override: ${sepBg};
      --diffs-font-family: "Geist Mono", "JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --diffs-font-size: 13px;
      --diffs-line-height: 20px;
      --diffs-tab-size: ${params.tabSize};
      --diffs-min-number-column-width-default: 3ch;
    }
    pre, code {
      background-color: ${bg} !important;
      tab-size: ${params.tabSize};
    }
    [data-column-number] {
      background-color: ${bg} !important;
    }
    [data-file-info], [data-diffs-header] {
      display: none !important;
    }
    [data-annotation-content] {
      white-space: normal;
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
    }
    ${buildIntensityCSS(params.bgIntensity)}
  `;
}
