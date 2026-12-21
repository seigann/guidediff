import { Copy, MessageSquare } from 'lucide-react';
import type React from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { ContextMenuState } from './types.js';

interface DiffContextMenuProps {
  menu: ContextMenuState;
  menuRef: React.RefObject<HTMLDivElement | null>;
  onAddComment?: (menu: ContextMenuState) => void;
  onCopyCode: (text: string) => void;
}

export const DiffContextMenu: React.FC<DiffContextMenuProps> = ({
  menu,
  menuRef,
  onAddComment,
  onCopyCode,
}) => {
  const { t } = useTranslation();

  return createPortal(
    <div
      ref={menuRef}
      className="vs-ctx-menu open"
      role="menu"
      style={{ left: menu.x, top: menu.y }}
      data-testid="code-context-menu"
    >
      {onAddComment && (
        <>
          <button
            type="button"
            className="vs-ctx-item"
            onClick={() => onAddComment(menu)}
            data-testid="ctx-add-comment"
          >
            <span className="vs-ctx-item-left">
              <MessageSquare size={13} strokeWidth={1.5} />
              <span>
                {menu.hasSelection
                  ? menu.startLine === menu.endLine
                    ? t('diffView.ctxCommentSelection')
                    : t('diffView.ctxCommentLines')
                  : t('diffView.ctxCommentLine')}
              </span>
            </span>
            <span className="vs-ctx-meta">
              {menu.startLine === menu.endLine
                ? `L${menu.startLine}`
                : `L${menu.startLine}–L${menu.endLine}`}
            </span>
          </button>

          <div className="vs-ctx-sep" />
        </>
      )}

      <button
        type="button"
        className="vs-ctx-item"
        onClick={() => onCopyCode(menu.selectedText)}
        data-testid="ctx-copy-code"
      >
        <span className="vs-ctx-item-left">
          <Copy size={13} strokeWidth={1.5} />
          <span>
            {menu.hasSelection ? t('diffView.ctxCopySelection') : t('diffView.ctxCopyLine')}
          </span>
        </span>
      </button>
    </div>,
    document.body,
  );
};
