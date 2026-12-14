import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Eye,
  EyeOff,
  Languages,
  Minus,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  DiffBgIntensity,
  DiffFileSummary,
  DiffIndicatorsMode,
  LineDiffTypeMode,
  MinimapMode,
  StreamMode,
  ThemeMode,
  WorkspaceListItem,
  WorkspaceTopology,
} from '../../shared/types.js';
import { getActiveLocale, setAppLocale } from '../i18n.js';
import type { DiffDisplayOptions } from '../preferences.js';
import { TabStrip } from './TabStrip.js';

interface TopBarProps {
  workspaces: WorkspaceListItem[];
  currentWsPath: string;
  topology?: WorkspaceTopology;
  loading: boolean;
  sidebarOpen: boolean;
  rightDrawerOpen: boolean;
  onlyUnviewed: boolean;
  allCollapsed: boolean;
  totalComments: number;
  unsentCount: number;
  orcaAvailable?: boolean;
  theme: ThemeMode;
  diffOptions: DiffDisplayOptions;
  streamMode: StreamMode;
  focusedFileId: string | null;
  openFileTabs: string[];
  guideSectionCount: number | null;
  guideIsStale?: boolean;
  fileById: Map<string, DiffFileSummary>;
  onSelectStreamMode: (mode: StreamMode) => void;
  onSelectFocusedTab: (fileId: string) => void;
  onCloseFocusedTab: (fileId: string) => void;
  onToggleSidebar: () => void;
  onToggleOnlyUnviewed: () => void;
  onToggleRightDrawer: () => void;
  onOpenQuickOpen: () => void;
  onSelectWorkspace: (wsPath: string) => void;
  onToggleCollapseAll: () => void;
  onRefresh: () => void;
  onSetTheme: (theme: ThemeMode) => void;
  onUpdateDiffOptions: (patch: Partial<DiffDisplayOptions>) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  workspaces,
  currentWsPath,
  topology,
  loading,
  sidebarOpen,
  rightDrawerOpen,
  onlyUnviewed,
  allCollapsed,
  totalComments,
  unsentCount,
  orcaAvailable = true,
  theme,
  diffOptions,
  streamMode,
  focusedFileId,
  openFileTabs,
  guideSectionCount,
  guideIsStale = false,
  fileById,
  onSelectStreamMode,
  onSelectFocusedTab,
  onCloseFocusedTab,
  onToggleSidebar,
  onToggleOnlyUnviewed,
  onToggleRightDrawer,
  onOpenQuickOpen,
  onSelectWorkspace,
  onToggleCollapseAll,
  onRefresh,
  onSetTheme,
  onUpdateDiffOptions,
}) => {
  const { t, i18n } = useTranslation();
  const activeLocale = getActiveLocale();
  const [wsOpen, setWsOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [customPath, setCustomPath] = useState('');
  const wsPopoverRef = useRef<HTMLDivElement>(null);
  const optionsPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!wsOpen && !optionsOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wsOpen && wsPopoverRef.current && !wsPopoverRef.current.contains(target)) {
        setWsOpen(false);
      }
      if (
        optionsOpen &&
        optionsPopoverRef.current &&
        !optionsPopoverRef.current.contains(target)
      ) {
        setOptionsOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWsOpen(false);
        setOptionsOpen(false);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKey);
    };
  }, [wsOpen, optionsOpen]);

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customPath.trim();
    if (!trimmed) return;
    onSelectWorkspace(trimmed);
    setCustomPath('');
    setWsOpen(false);
  };

  const bgEnabled = diffOptions.bgIntensity !== 'off';

  return (
    <header className="vs-titlebar" data-testid="topbar">
      <div className={`vs-title-left ${sidebarOpen ? '' : 'collapsed'}`}>
        <button
          type="button"
          className={`vs-icon-btn ${sidebarOpen ? 'active' : ''}`}
          onClick={onToggleSidebar}
          title={sidebarOpen ? t('topbar.collapseSidebar') : t('topbar.expandSidebar')}
          aria-expanded={sidebarOpen}
          data-testid="toggle-sidebar-btn"
        >
          <PanelLeft size={15} strokeWidth={1.5} />
        </button>

        <div className="ws-switcher" ref={wsPopoverRef}>
          <button
            type="button"
            className="vs-ws-trigger"
            onClick={() => setWsOpen((v) => !v)}
            title={currentWsPath || t('topbar.selectWorkspaceTooltip')}
            data-testid="workspace-switcher-btn"
          >
            <span className="vs-ws-label">
              {topology?.displayName ||
                currentWsPath ||
                t('topbar.selectWorkspacePlaceholder')}
            </span>
            <ChevronDown size={12} className="vs-ws-caret" />
          </button>

          {wsOpen && (
            <div className="popover ws-popover" data-testid="workspace-popover">
              <form className="ws-popover-form" onSubmit={handleCustomSubmit}>
                <input
                  type="text"
                  className="text-input"
                  placeholder={t('topbar.customPathPlaceholder')}
                  value={customPath}
                  onChange={(e) => setCustomPath(e.target.value)}
                />
                <button type="submit" className="btn btn-primary btn-xs">
                  {t('topbar.open')}
                </button>
              </form>

              <div className="ws-list">
                {workspaces.length === 0 && (
                  <div className="popover-empty">
                    {t('topbar.noWorkspacesFound')}
                  </div>
                )}
                {workspaces.map((ws) => {
                  const isActive = ws.path === currentWsPath;
                  return (
                    <button
                      key={ws.path}
                      type="button"
                      className={`ws-item ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        onSelectWorkspace(ws.path);
                        setWsOpen(false);
                      }}
                    >
                      <div className="ws-item-top">
                        <span className="ws-item-name">{ws.displayName}</span>
                        <div className="ws-item-badges">
                          {ws.isTaskFolder && (
                            <span className="chip-accent">
                              {t('topbar.multiRepoBadge')}
                            </span>
                          )}
                          {ws.source === 'recent' && (
                            <span className="chip-subtle">
                              {t('topbar.recentBadge')}
                            </span>
                          )}
                          {isActive && <Check size={13} className="accent-icon" />}
                        </div>
                      </div>
                      <span className="ws-item-path">{ws.path}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="vs-tabs-bar">
        <TabStrip
          streamMode={streamMode}
          focusedFileId={focusedFileId}
          openFileTabs={openFileTabs}
          guideSectionCount={guideSectionCount}
          guideIsStale={guideIsStale}
          fileById={fileById}
          isMultiRepo={topology?.mode === 'multi-repo'}
          onSelectStreamMode={onSelectStreamMode}
          onSelectFocusedTab={onSelectFocusedTab}
          onCloseFocusedTab={onCloseFocusedTab}
        />

        <div className="vs-tab-actions" data-locale={i18n.language}>
          <button
            type="button"
            className="vs-icon-btn"
            onClick={onOpenQuickOpen}
            title={t('topbar.quickOpenTitle')}
            aria-label={t('topbar.quickOpenTitle')}
            data-testid="quick-open-btn"
          >
            <Search size={14} strokeWidth={1.5} />
          </button>

          <button
            type="button"
            className={`vs-icon-btn ${onlyUnviewed ? 'active' : ''}`}
            onClick={onToggleOnlyUnviewed}
            title={
              onlyUnviewed
                ? t('topbar.showAllFilesTitle')
                : t('topbar.hideViewedFilesTitle')
            }
            aria-label={
              onlyUnviewed
                ? t('topbar.showAllFilesTitle')
                : t('topbar.hideViewedFilesTitle')
            }
            aria-pressed={onlyUnviewed}
            data-testid="filter-unviewed-btn"
          >
            {onlyUnviewed ? (
              <EyeOff size={14} strokeWidth={1.5} />
            ) : (
              <Eye size={14} strokeWidth={1.5} />
            )}
          </button>

          <button
            type="button"
            className="vs-icon-btn"
            onClick={onToggleCollapseAll}
            title={
              allCollapsed
                ? t('topbar.expandAllFilesTitle')
                : t('topbar.collapseAllFilesTitle')
            }
            aria-label={
              allCollapsed
                ? t('topbar.expandAllFilesTitle')
                : t('topbar.collapseAllFilesTitle')
            }
            data-testid="collapse-all-btn"
          >
            {allCollapsed ? (
              <ChevronsUpDown size={14} strokeWidth={1.5} />
            ) : (
              <ChevronsDownUp size={14} strokeWidth={1.5} />
            )}
          </button>

          <button
            type="button"
            className="vs-icon-btn"
            onClick={() =>
              onUpdateDiffOptions({
                diffStyle: diffOptions.diffStyle === 'split' ? 'unified' : 'split',
              })
            }
            title={
              diffOptions.diffStyle === 'split'
                ? t('topbar.switchToUnifiedTitle')
                : t('topbar.switchToSplitTitle')
            }
            aria-label={
              diffOptions.diffStyle === 'split'
                ? t('topbar.switchToUnifiedTitle')
                : t('topbar.switchToSplitTitle')
            }
            data-testid="toggle-diff-style-btn"
          >
            {diffOptions.diffStyle === 'split' ? (
              <Columns2 size={14} strokeWidth={1.5} />
            ) : (
              <Rows3 size={14} strokeWidth={1.5} />
            )}
          </button>

          <button
            type="button"
            className="vs-icon-btn"
            onClick={() => onSetTheme(theme === 'dark' ? 'light' : 'dark')}
            title={
              theme === 'dark'
                ? t('topbar.switchToLightThemeTitle')
                : t('topbar.switchToDarkThemeTitle')
            }
            aria-label={
              theme === 'dark'
                ? t('topbar.switchToLightThemeTitle')
                : t('topbar.switchToDarkThemeTitle')
            }
            data-testid="theme-toggle-btn"
          >
            {theme === 'dark' ? (
              <Sun size={14} strokeWidth={1.5} />
            ) : (
              <Moon size={14} strokeWidth={1.5} />
            )}
          </button>

          <button
            type="button"
            className="vs-lang-btn"
            onClick={() => setAppLocale(activeLocale === 'en' ? 'zh-CN' : 'en')}
            title={t('topbar.switchLanguageTitle')}
            aria-label={t('topbar.switchLanguageTitle')}
            data-testid="language-toggle-btn"
          >
            <Languages size={13} strokeWidth={1.5} />
            <span>{t('topbar.languageShortLabel')}</span>
          </button>

          <div className="popover-anchor" ref={optionsPopoverRef}>
            <button
              type="button"
              className={`vs-icon-btn ${optionsOpen ? 'active' : ''}`}
              onClick={() => setOptionsOpen((v) => !v)}
              title={t('topbar.diffOptionsTitle')}
              aria-label={t('topbar.diffOptionsTitle')}
              aria-expanded={optionsOpen}
              data-testid="diff-options-btn"
            >
              <SlidersHorizontal size={14} strokeWidth={1.5} />
            </button>

            {optionsOpen && (
              <div
                className="popover diff-options-popover"
                data-testid="diff-options-popover"
              >
                <div className="opt-row">
                  <span>{t('topbar.options.wrapLines')}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={diffOptions.overflow === 'wrap'}
                    className={`toggle-switch ${diffOptions.overflow === 'wrap' ? 'on' : ''}`}
                    onClick={() =>
                      onUpdateDiffOptions({
                        overflow: diffOptions.overflow === 'wrap' ? 'scroll' : 'wrap',
                      })
                    }
                  />
                </div>

                <div className="opt-row">
                  <span>{t('topbar.options.lineNumbers')}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={diffOptions.showLineNumbers}
                    className={`toggle-switch ${diffOptions.showLineNumbers ? 'on' : ''}`}
                    onClick={() =>
                      onUpdateDiffOptions({
                        showLineNumbers: !diffOptions.showLineNumbers,
                      })
                    }
                  />
                </div>

                <div className="opt-row">
                  <span>{t('topbar.options.lineBackground')}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={bgEnabled}
                    className={`toggle-switch ${bgEnabled ? 'on' : ''}`}
                    onClick={() =>
                      onUpdateDiffOptions({
                        bgIntensity: bgEnabled ? 'off' : 'subtle',
                      })
                    }
                  />
                </div>

                {bgEnabled && (
                  <div className="opt-subrow">
                    <div className="mini-segmented full">
                      {(
                        [
                          ['subtle', t('topbar.options.bgSubtle')],
                          ['normal', t('topbar.options.bgNormal')],
                          ['strong', t('topbar.options.bgStrong')],
                        ] as Array<[DiffBgIntensity, string]>
                      ).map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          className={`mini-seg-btn ${diffOptions.bgIntensity === val ? 'active' : ''}`}
                          onClick={() => onUpdateDiffOptions({ bgIntensity: val })}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="opt-row">
                  <span>{t('topbar.options.minimap')}</span>
                  <div className="mini-segmented">
                    {(
                      [
                        ['auto', t('topbar.options.minimapAuto')],
                        ['always', t('topbar.options.minimapAlways')],
                        ['off', t('topbar.options.minimapOff')],
                      ] as Array<[MinimapMode, string]>
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`mini-seg-btn ${diffOptions.minimap === val ? 'active' : ''}`}
                        onClick={() => onUpdateDiffOptions({ minimap: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="popover-divider" />

                <div className="opt-row">
                  <span>{t('topbar.options.indicators')}</span>
                  <div className="mini-segmented">
                    {(
                      [
                        ['bars', t('topbar.options.indicatorsBars')],
                        ['classic', t('topbar.options.indicatorsClassic')],
                        ['none', t('topbar.options.indicatorsNone')],
                      ] as Array<[DiffIndicatorsMode, string]>
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`mini-seg-btn ${diffOptions.diffIndicators === val ? 'active' : ''}`}
                        onClick={() => onUpdateDiffOptions({ diffIndicators: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="opt-row-col">
                  <span className="opt-label">{t('topbar.options.inlineDiff')}</span>
                  <div className="mini-segmented full">
                    {(
                      [
                        ['word-alt', t('topbar.options.inlineSmart')],
                        ['word', t('topbar.options.inlineWord')],
                        ['char', t('topbar.options.inlineChar')],
                        ['none', t('topbar.options.inlineNone')],
                      ] as Array<[LineDiffTypeMode, string]>
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`mini-seg-btn ${diffOptions.lineDiffType === val ? 'active' : ''}`}
                        onClick={() => onUpdateDiffOptions({ lineDiffType: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="opt-row">
                  <span>{t('topbar.options.tabSize')}</span>
                  <div className="stepper">
                    <button
                      type="button"
                      className="stepper-btn"
                      onClick={() =>
                        onUpdateDiffOptions({
                          tabSize: Math.max(1, diffOptions.tabSize - 1),
                        })
                      }
                      aria-label={t('topbar.options.decreaseTabSize')}
                    >
                      <Minus size={11} />
                    </button>
                    <span className="stepper-val">{diffOptions.tabSize}</span>
                    <button
                      type="button"
                      className="stepper-btn"
                      onClick={() =>
                        onUpdateDiffOptions({
                          tabSize: Math.min(8, diffOptions.tabSize + 1),
                        })
                      }
                      aria-label={t('topbar.options.increaseTabSize')}
                    >
                      <Plus size={11} />
                    </button>
                  </div>
                </div>

                <div className="opt-row">
                  <span>{t('topbar.options.expandUnchanged')}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={diffOptions.expandUnchanged}
                    className={`toggle-switch ${diffOptions.expandUnchanged ? 'on' : ''}`}
                    onClick={() =>
                      onUpdateDiffOptions({
                        expandUnchanged: !diffOptions.expandUnchanged,
                      })
                    }
                  />
                </div>

                <div className="popover-divider" />

                <div className="opt-row">
                  <span>{t('topbar.options.theme')}</span>
                  <div className="mini-segmented">
                    <button
                      type="button"
                      className={`mini-seg-btn ${theme === 'dark' ? 'active' : ''}`}
                      onClick={() => onSetTheme('dark')}
                      data-testid="opt-theme-dark"
                    >
                      <Moon size={11} />
                      {t('topbar.options.themeDark')}
                    </button>
                    <button
                      type="button"
                      className={`mini-seg-btn ${theme === 'light' ? 'active' : ''}`}
                      onClick={() => onSetTheme('light')}
                      data-testid="opt-theme-light"
                    >
                      <Sun size={11} />
                      {t('topbar.options.themeLight')}
                    </button>
                  </div>
                </div>

                <div className="opt-row">
                  <span>{t('topbar.options.language')}</span>
                  <div className="mini-segmented">
                    <button
                      type="button"
                      className={`mini-seg-btn ${activeLocale === 'en' ? 'active' : ''}`}
                      onClick={() => setAppLocale('en')}
                      data-testid="opt-lang-en"
                    >
                      English
                    </button>
                    <button
                      type="button"
                      className={`mini-seg-btn ${activeLocale === 'zh-CN' ? 'active' : ''}`}
                      onClick={() => setAppLocale('zh-CN')}
                      data-testid="opt-lang-zh"
                    >
                      简体中文
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="vs-icon-btn"
            onClick={onRefresh}
            disabled={loading}
            title={t('topbar.refreshTitle')}
            aria-label={t('topbar.refreshTitle')}
            data-testid="refresh-btn"
          >
            <RefreshCw size={14} strokeWidth={1.5} className={loading ? 'spin' : ''} />
          </button>

          <button
            type="button"
            className={`vs-drawer-toggle-btn ${rightDrawerOpen ? 'open' : ''}`}
            onClick={onToggleRightDrawer}
            title={
              orcaAvailable
                ? t('topbar.drawerToggleOrcaTitle')
                : t('topbar.drawerToggleAgentTitle')
            }
            aria-expanded={rightDrawerOpen}
            data-testid="toggle-right-drawer-btn"
          >
            {unsentCount > 0 && <span className="vs-draft-dot" />}
            <span data-testid="drawer-comment-badge">
              {totalComments > 0
                ? t('topbar.commentsButtonWithCount', { count: totalComments })
                : t('topbar.commentsButton')}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
};
