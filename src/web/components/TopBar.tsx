import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Eye,
  EyeOff,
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
          title={sidebarOpen ? '收起侧边栏 (Mod+B)' : '展开侧边栏 (Mod+B)'}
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
            title={currentWsPath || '点击切换工作区 / 仓库'}
            data-testid="workspace-switcher-btn"
          >
            <span className="vs-ws-label">
              {topology?.displayName || currentWsPath || '选择工作区'}
            </span>
            <ChevronDown size={12} className="vs-ws-caret" />
          </button>

          {wsOpen && (
            <div className="popover ws-popover" data-testid="workspace-popover">
              <form className="ws-popover-form" onSubmit={handleCustomSubmit}>
                <input
                  type="text"
                  className="text-input"
                  placeholder="输入本地绝对路径（单仓或多仓目录）..."
                  value={customPath}
                  onChange={(e) => setCustomPath(e.target.value)}
                />
                <button type="submit" className="btn btn-primary btn-xs">
                  打开
                </button>
              </form>

              <div className="ws-list">
                {workspaces.length === 0 && (
                  <div className="popover-empty">
                    暂无已发现的工作区，可直接在上方输入路径打开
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
                          {ws.isTaskFolder && <span className="chip-accent">多仓</span>}
                          {ws.source === 'recent' && (
                            <span className="chip-subtle">最近</span>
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

        <div className="vs-tab-actions">
          <button
            type="button"
            className="vs-icon-btn"
            onClick={onOpenQuickOpen}
            title="快速搜索文件 (Mod+P)"
            data-testid="quick-open-btn"
          >
            <Search size={14} strokeWidth={1.5} />
          </button>

          <button
            type="button"
            className={`vs-icon-btn ${onlyUnviewed ? 'active' : ''}`}
            onClick={onToggleOnlyUnviewed}
            title={onlyUnviewed ? '显示全部文件（含已阅）' : '隐藏已阅文件'}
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
            title={allCollapsed ? '展开全部文件' : '折叠全部文件'}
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
                ? '当前双栏，点击切换为单栏 (Unified)'
                : '当前单栏，点击切换为双栏 (Split)'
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
                ? '切换为 Light Modern 浅色主题'
                : '切换为 Dark Modern 暗色主题'
            }
            data-testid="theme-toggle-btn"
          >
            {theme === 'dark' ? (
              <Sun size={14} strokeWidth={1.5} />
            ) : (
              <Moon size={14} strokeWidth={1.5} />
            )}
          </button>

          <div className="popover-anchor" ref={optionsPopoverRef}>
            <button
              type="button"
              className={`vs-icon-btn ${optionsOpen ? 'active' : ''}`}
              onClick={() => setOptionsOpen((v) => !v)}
              title="Diff 显示选项（自动换行、行号、高亮、主题等）"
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
                  <span>自动换行 (Wrap)</span>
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
                  <span>显示行号</span>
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
                  <span>行背景高亮</span>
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
                          ['subtle', 'Subtle'],
                          ['normal', 'Normal'],
                          ['strong', 'Strong'],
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
                  <span>缩略图 (Minimap)</span>
                  <div className="mini-segmented">
                    {(
                      [
                        ['auto', 'Auto'],
                        ['always', 'Always'],
                        ['off', 'Off'],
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
                  <span>变更标记</span>
                  <div className="mini-segmented">
                    {(
                      [
                        ['bars', 'Bars'],
                        ['classic', '+ / −'],
                        ['none', 'None'],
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
                  <span className="opt-label">行内词级高亮</span>
                  <div className="mini-segmented full">
                    {(
                      [
                        ['word-alt', 'Smart'],
                        ['word', 'Word'],
                        ['char', 'Char'],
                        ['none', 'None'],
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
                  <span>Tab 宽度</span>
                  <div className="stepper">
                    <button
                      type="button"
                      className="stepper-btn"
                      onClick={() =>
                        onUpdateDiffOptions({
                          tabSize: Math.max(1, diffOptions.tabSize - 1),
                        })
                      }
                      aria-label="减小 Tab 宽度"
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
                      aria-label="增大 Tab 宽度"
                    >
                      <Plus size={11} />
                    </button>
                  </div>
                </div>

                <div className="opt-row">
                  <span>展开整文件上下文</span>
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
                  <span>界面主题</span>
                  <div className="mini-segmented">
                    <button
                      type="button"
                      className={`mini-seg-btn ${theme === 'dark' ? 'active' : ''}`}
                      onClick={() => onSetTheme('dark')}
                      data-testid="opt-theme-dark"
                    >
                      <Moon size={11} />
                      Dark
                    </button>
                    <button
                      type="button"
                      className={`mini-seg-btn ${theme === 'light' ? 'active' : ''}`}
                      onClick={() => onSetTheme('light')}
                      data-testid="opt-theme-light"
                    >
                      <Sun size={11} />
                      Light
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
            title="刷新差异 (R)"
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
                ? '打开批注清单与 Orca 投递抽屉 (Mod+.)'
                : '打开批注清单与 Agent 导出抽屉 (Mod+.)'
            }
            aria-expanded={rightDrawerOpen}
            data-testid="toggle-right-drawer-btn"
          >
            {unsentCount > 0 && <span className="vs-draft-dot" />}
            <span data-testid="drawer-comment-badge">
              {totalComments > 0 ? `批注 · ${totalComments}` : '批注'}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
};
