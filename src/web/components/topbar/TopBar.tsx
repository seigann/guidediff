import {
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Eye,
  EyeOff,
  FileSearch,
  Languages,
  Moon,
  PanelLeft,
  RefreshCw,
  Rows3,
  Search,
  Sun,
} from 'lucide-react';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  DiffFileSummary,
  StreamMode,
  ThemeMode,
  WorkspaceListItem,
  WorkspaceTopology,
} from '../../../shared/types.js';
import { getActiveLocale, setAppLocale } from '../../i18n.js';
import type { DiffDisplayOptions } from '../../preferences.js';
import { TabStrip } from '../TabStrip.js';
import { DisplaySettingsPopover } from './DisplaySettingsPopover.js';
import { WorkspaceSelector } from './WorkspaceSelector.js';

interface TopBarProps {
  workspaces: WorkspaceListItem[];
  currentWsPath: string;
  topology?: WorkspaceTopology;
  loading: boolean;
  sidebarOpen: boolean;
  rightDrawerOpen: boolean;
  onlyUnviewed: boolean;
  readOnly?: boolean;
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
  onOpenCodeSearch: () => void;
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
  readOnly,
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
  onOpenCodeSearch,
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
  const wsPopoverRef = useRef<HTMLDivElement>(null);
  const optionsPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!wsOpen && !optionsOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wsOpen && wsPopoverRef.current && !wsPopoverRef.current.contains(target)) {
        setWsOpen(false);
      }
      if (optionsOpen && optionsPopoverRef.current && !optionsPopoverRef.current.contains(target)) {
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

        <WorkspaceSelector
          open={wsOpen}
          popoverRef={wsPopoverRef}
          workspaces={workspaces}
          currentWsPath={currentWsPath}
          topology={topology}
          onToggle={() => setWsOpen((v) => !v)}
          onClose={() => setWsOpen(false)}
          onSelectWorkspace={onSelectWorkspace}
        />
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
            onClick={onOpenCodeSearch}
            title={t('search.workspaceShortcut')}
            aria-label={t('search.workspaceShortcut')}
            data-testid="code-search-btn"
          >
            <Search size={14} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className="vs-icon-btn"
            onClick={onOpenQuickOpen}
            title={t('topbar.quickOpenTitle')}
            aria-label={t('topbar.quickOpenTitle')}
            data-testid="quick-open-btn"
          >
            <FileSearch size={14} strokeWidth={1.5} />
          </button>

          <button
            type="button"
            className={`vs-icon-btn ${onlyUnviewed ? 'active' : ''}`}
            onClick={onToggleOnlyUnviewed}
            disabled={readOnly}
            title={onlyUnviewed ? t('topbar.showAllFilesTitle') : t('topbar.hideViewedFilesTitle')}
            aria-label={
              onlyUnviewed ? t('topbar.showAllFilesTitle') : t('topbar.hideViewedFilesTitle')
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
              allCollapsed ? t('topbar.expandAllFilesTitle') : t('topbar.collapseAllFilesTitle')
            }
            aria-label={
              allCollapsed ? t('topbar.expandAllFilesTitle') : t('topbar.collapseAllFilesTitle')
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

          <DisplaySettingsPopover
            open={optionsOpen}
            popoverRef={optionsPopoverRef}
            theme={theme}
            activeLocale={activeLocale}
            diffOptions={diffOptions}
            onToggle={() => setOptionsOpen((v) => !v)}
            onSetTheme={onSetTheme}
            onUpdateDiffOptions={onUpdateDiffOptions}
          />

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
              orcaAvailable ? t('topbar.drawerToggleOrcaTitle') : t('topbar.drawerToggleAgentTitle')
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
