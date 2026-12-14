import { useCallback, useEffect, useState } from 'react';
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
  expandUnchanged: boolean;
}

export type GuideReadingMode = 'chapter' | 'stream';

export interface SidebarListOptions {
  /** Owner-approved default: manual Viewed (false), toggleable ON in List options */
  autoMarkViewed: boolean;
  groupBy: SidebarGroupBy;
}

export interface ReviewPreferences {
  theme: ThemeMode;
  guideReadingMode: GuideReadingMode;
  diff: DiffDisplayOptions;
  list: SidebarListOptions;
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
    expandUnchanged: false,
  },
  list: {
    autoMarkViewed: false,
    groupBy: 'kind',
  },
};

const STORAGE_KEY = 'guidediff:prefs:v1';

function loadPreferences(): ReviewPreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<ReviewPreferences>;
    return {
      theme: parsed.theme === 'light' ? 'light' : 'dark',
      guideReadingMode: parsed.guideReadingMode === 'stream' ? 'stream' : 'chapter',
      diff: {
        ...DEFAULT_PREFERENCES.diff,
        ...(parsed.diff ?? {}),
        tabSize: Math.max(1, Math.min(8, Number(parsed.diff?.tabSize ?? 2) || 2)),
      },
      list: {
        ...DEFAULT_PREFERENCES.list,
        ...(parsed.list ?? {}),
        autoMarkViewed: Boolean(parsed.list?.autoMarkViewed ?? false),
        groupBy: parsed.list?.groupBy === 'tree' ? 'tree' : 'kind',
      },
    };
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

  return { prefs, setTheme, setGuideReadingMode, updateDiff, updateList };
}
