import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import type {
  DiffBgIntensity,
  DiffIndicatorsMode,
  DiffViewMode,
  LineDiffTypeMode,
  MinimapMode,
  SidebarGroupBy,
  ThemeMode,
} from '../shared/types.js';

export interface DiffDisplayOptions {
  diffStyle: DiffViewMode;
  diffIndicators: DiffIndicatorsMode;
  lineDiffType: LineDiffTypeMode;
  overflow: 'scroll' | 'wrap';
  showLineNumbers: boolean;
  bgIntensity: DiffBgIntensity;
  minimap: MinimapMode;
  tabSize: number;
  showWhitespace: boolean;
  expandUnchanged: boolean;
}

export type GuideReadingMode = 'chapter' | 'stream';

export interface SidebarListOptions {
  /** Owner-approved default: manual Viewed (false), toggleable ON in List options */
  autoMarkViewed: boolean;
  groupBy: SidebarGroupBy;
  groupCommitsByTaskId: boolean;
}

export interface ReviewPreferences {
  theme: ThemeMode;
  guideReadingMode: GuideReadingMode;
  diff: DiffDisplayOptions;
  list: SidebarListOptions;
  sidebarWidth?: number;
  drawerWidth?: number;
}

export const PANEL_WIDTHS = {
  sidebarWidth: { property: '--vs-sb-w', defaultWidth: 264, min: 200, max: 520 },
  drawerWidth: { property: '--vs-drawer-w', defaultWidth: 356, min: 280, max: 600 },
} as const;

export type PanelWidth = keyof typeof PANEL_WIDTHS;

export function clampPanelWidth(panel: PanelWidth, value: unknown): number {
  const { min, max, defaultWidth } = PANEL_WIDTHS[panel];
  if (typeof value !== 'number' || !Number.isFinite(value)) return defaultWidth;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export const DEFAULT_PREFERENCES: ReviewPreferences = {
  theme: 'dark',
  guideReadingMode: 'chapter',
  diff: {
    diffStyle: 'split',
    diffIndicators: 'bars',
    lineDiffType: 'word-alt',
    overflow: 'scroll',
    showLineNumbers: true,
    bgIntensity: 'subtle',
    minimap: 'auto',
    tabSize: 2,
    showWhitespace: false,
    expandUnchanged: false,
  },
  list: {
    autoMarkViewed: false,
    groupBy: 'kind',
    groupCommitsByTaskId: false,
  },
};

const STORAGE_KEY = 'guidediff:prefs:v1';

export function parsePreferences(raw: string | null): ReviewPreferences {
  try {
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<ReviewPreferences>;
    return {
      sidebarWidth: clampPanelWidth('sidebarWidth', parsed.sidebarWidth),
      drawerWidth: clampPanelWidth('drawerWidth', parsed.drawerWidth),
      theme: parsed.theme === 'light' ? 'light' : 'dark',
      guideReadingMode: parsed.guideReadingMode === 'stream' ? 'stream' : 'chapter',
      diff: {
        ...DEFAULT_PREFERENCES.diff,
        ...(parsed.diff ?? {}),
        tabSize: Math.max(1, Math.min(8, Number(parsed.diff?.tabSize ?? 2) || 2)),
        showWhitespace: parsed.diff?.showWhitespace === true,
      },
      list: {
        ...DEFAULT_PREFERENCES.list,
        ...(parsed.list ?? {}),
        autoMarkViewed: Boolean(parsed.list?.autoMarkViewed ?? false),
        groupBy: parsed.list?.groupBy === 'tree' ? 'tree' : 'kind',
        groupCommitsByTaskId: parsed.list?.groupCommitsByTaskId === true,
      },
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function loadPreferences(): ReviewPreferences {
  try {
    return parsePreferences(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function useReviewPreferences() {
  const [prefs, setPrefs] = useState<ReviewPreferences>(loadPreferences);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore quota / private mode failures
    }
  }, [prefs]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('light', prefs.theme === 'light');
    root.dataset.vsTheme = prefs.theme;
    root.style.colorScheme = prefs.theme;
    root.style.setProperty('--diffs-tab-size', String(prefs.diff.tabSize));
  }, [prefs.theme, prefs.diff.tabSize]);

  const { sidebarWidth, drawerWidth } = prefs;
  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      '--vs-sb-w',
      `${clampPanelWidth('sidebarWidth', sidebarWidth)}px`,
    );
  }, [sidebarWidth]);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      '--vs-drawer-w',
      `${clampPanelWidth('drawerWidth', drawerWidth)}px`,
    );
  }, [drawerWidth]);

  const setTheme = useCallback((theme: ThemeMode) => {
    setPrefs((prev) => ({ ...prev, theme }));
  }, []);

  const setGuideReadingMode = useCallback((guideReadingMode: GuideReadingMode) => {
    setPrefs((prev) => ({ ...prev, guideReadingMode }));
  }, []);

  const updateDiff = useCallback((patch: Partial<DiffDisplayOptions>) => {
    setPrefs((prev) => ({
      ...prev,
      diff: { ...prev.diff, ...patch },
    }));
  }, []);

  const updateList = useCallback((patch: Partial<SidebarListOptions>) => {
    setPrefs((prev) => ({
      ...prev,
      list: { ...prev.list, ...patch },
    }));
  }, []);

  const setPanelWidth = useCallback((panel: PanelWidth, width: number) => {
    const next = clampPanelWidth(panel, width);
    setPrefs((prev) => (prev[panel] === next ? prev : { ...prev, [panel]: next }));
  }, []);

  return { prefs, setTheme, setGuideReadingMode, updateDiff, updateList, setPanelWidth };
}
