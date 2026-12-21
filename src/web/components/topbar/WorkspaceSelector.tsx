import { Check, ChevronDown } from 'lucide-react';
import type React from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkspaceListItem, WorkspaceTopology } from '../../../shared/types.js';

interface WorkspaceSelectorProps {
  open: boolean;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  workspaces: WorkspaceListItem[];
  currentWsPath: string;
  topology?: WorkspaceTopology;
  onToggle: () => void;
  onClose: () => void;
  onSelectWorkspace: (wsPath: string) => void;
}

export const WorkspaceSelector: React.FC<WorkspaceSelectorProps> = ({
  open,
  popoverRef,
  workspaces,
  currentWsPath,
  topology,
  onToggle,
  onClose,
  onSelectWorkspace,
}) => {
  const { t } = useTranslation();
  const [customPath, setCustomPath] = useState('');

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customPath.trim();
    if (!trimmed) return;
    onSelectWorkspace(trimmed);
    setCustomPath('');
    onClose();
  };

  return (
    <div className="ws-switcher" ref={popoverRef}>
      <button
        type="button"
        className="vs-ws-trigger"
        onClick={onToggle}
        title={t('topbar.selectWorkspaceTooltip')}
        aria-label={t('topbar.selectWorkspaceTooltip')}
        data-testid="workspace-switcher-btn"
      >
        <span className="vs-ws-label">
          {topology?.displayName || currentWsPath || t('topbar.selectWorkspacePlaceholder')}
        </span>
        <ChevronDown size={12} className="vs-ws-caret" />
      </button>

      {open && (
        <div className="popover ws-popover" data-testid="workspace-popover">
          <form className="ws-popover-form" onSubmit={handleCustomSubmit}>
            <label htmlFor="workspace-local-path">{t('search.openLocalPath')}</label>
            <input
              type="text"
              id="workspace-local-path"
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
              <div className="popover-empty">{t('topbar.noWorkspacesFound')}</div>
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
                    onClose();
                  }}
                >
                  <div className="ws-item-top">
                    <span className="ws-item-name">{ws.displayName}</span>
                    <div className="ws-item-badges">
                      {ws.isTaskFolder && (
                        <span className="chip-accent">{t('topbar.multiRepoBadge')}</span>
                      )}
                      {ws.source === 'recent' && (
                        <span className="chip-subtle">{t('topbar.recentBadge')}</span>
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
  );
};
