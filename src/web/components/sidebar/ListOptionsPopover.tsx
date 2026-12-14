import { Check, MoreHorizontal } from 'lucide-react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import type { SidebarGroupBy, StreamMode } from '../../../shared/types.js';
import type { SidebarListOptions } from '../../preferences.js';

interface ListOptionsPopoverProps {
  open: boolean;
  menuRef: React.RefObject<HTMLDivElement | null>;
  streamMode: StreamMode;
  onlyUnviewed: boolean;
  listOptions: SidebarListOptions;
  onToggleOpen: () => void;
  onClose: () => void;
  onToggleOnlyUnviewed: () => void;
  onUpdateListOptions: (patch: Partial<SidebarListOptions>) => void;
  onCollapseAllFolders: () => void;
  onExpandAllFolders: () => void;
}

export const ListOptionsPopover: React.FC<ListOptionsPopoverProps> = ({
  open,
  menuRef,
  streamMode,
  onlyUnviewed,
  listOptions,
  onToggleOpen,
  onClose,
  onToggleOnlyUnviewed,
  onUpdateListOptions,
  onCollapseAllFolders,
  onExpandAllFolders,
}) => {
  const { t } = useTranslation();

  return (
    <div className="popover-anchor" ref={menuRef}>
      <button
        type="button"
        className={`vs-icon-btn vs-sb-more-btn ${open ? 'active' : ''}`}
        onClick={onToggleOpen}
        title={t('sidebar.listOptionsTitle')}
        aria-label={t('sidebar.listOptionsTitle')}
        aria-expanded={open}
        data-testid="list-options-btn"
      >
        <MoreHorizontal size={14} />
      </button>

      {open && (
        <div className="popover list-options-popover" data-testid="list-options-popover">
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onToggleOnlyUnviewed();
              onClose();
            }}
          >
            <span>{t('sidebar.hideViewed')}</span>
            {onlyUnviewed && <Check size={13} className="accent-icon" />}
          </button>

          <button
            type="button"
            className="menu-item"
            onClick={() =>
              onUpdateListOptions({
                autoMarkViewed: !listOptions.autoMarkViewed,
              })
            }
            data-testid="auto-mark-viewed-toggle"
          >
            <span>{t('sidebar.autoMarkViewed')}</span>
            {listOptions.autoMarkViewed && <Check size={13} className="accent-icon" />}
          </button>

          {streamMode === 'all' && (
            <>
              <div className="popover-divider" />
              <button type="button" className="menu-item" onClick={onCollapseAllFolders}>
                <span>{t('sidebar.collapseAllFolders')}</span>
              </button>
              <button type="button" className="menu-item" onClick={onExpandAllFolders}>
                <span>{t('sidebar.expandAllFolders')}</span>
              </button>
              <div className="popover-divider" />
              <div className="menu-section-label">{t('sidebar.groupByHeading')}</div>
              {(
                [
                  ['kind', t('sidebar.groupByKind')],
                  ['tree', t('sidebar.groupByTree')],
                ] as Array<[SidebarGroupBy, string]>
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className="menu-item"
                  onClick={() => onUpdateListOptions({ groupBy: val })}
                  data-testid={`group-by-${val}`}
                >
                  <span>{label}</span>
                  {listOptions.groupBy === val && <Check size={13} className="accent-icon" />}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
};
