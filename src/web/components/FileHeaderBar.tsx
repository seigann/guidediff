import { ChevronDown, ExternalLink, MessageSquare } from 'lucide-react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import { splitPathParts } from '../../shared/fileTree.js';
import type { DiffFileSummary, FocusedFileViewMode } from '../../shared/types.js';

interface FileHeaderBarProps {
  file: DiffFileSummary;
  readOnly?: boolean;
  mode: 'stream' | 'focused';
  isCollapsed?: boolean;
  isActive?: boolean;
  isDrifted?: boolean;
  focusedViewMode?: FocusedFileViewMode;
  commentCount: number;
  onToggleCollapse?: () => void;
  onOpenFocusedTab?: () => void;
  onChangeFocusedViewMode?: (mode: FocusedFileViewMode) => void;
  onToggleViewed: () => void;
  onAddFileComment: () => void;
}

const STATUS_TAG: Partial<Record<DiffFileSummary['status'], string>> = {
  added: 'A',
  untracked: 'A',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
};

export const FileHeaderBar: React.FC<FileHeaderBarProps> = ({
  file,
  mode,
  readOnly,
  isCollapsed = false,
  isDrifted = false,
  focusedViewMode = 'diff',
  commentCount,
  onToggleCollapse,
  onOpenFocusedTab,
  onChangeFocusedViewMode,
  onToggleViewed,
  onAddFileComment,
}) => {
  const { t } = useTranslation();
  const { dirPrefix, baseName } = splitPathParts(file.prefixedPath);
  const cleanDir = dirPrefix.replace(/\/$/, '');
  const isViewed = file.viewedStatus === 'viewed';
  const isChangedSinceViewed = file.viewedStatus === 'changed-since-viewed';
  const statusTag = STATUS_TAG[file.status];

  return (
    <div
      className={`vs-file-bar ${mode === 'focused' ? 'is-focused-mode' : ''}`}
      onClick={mode === 'stream' ? onToggleCollapse : undefined}
      data-testid={`file-header-${file.id}`}
    >
      <div className="vs-file-bar-left" title={file.prefixedPath}>
        {mode === 'stream' && (
          <span className="vs-file-chev" aria-hidden="true">
            <ChevronDown size={13} strokeWidth={1.6} />
          </span>
        )}

        <span className="vs-file-name">{baseName}</span>

        {(!isCollapsed || mode === 'focused') && cleanDir && (
          <span className="vs-file-path">{cleanDir}</span>
        )}

        {(!isCollapsed || mode === 'focused') && file.oldPath && file.oldPath !== file.path && (
          <span
            className="vs-file-rename"
            title={t('fileHeader.previousPathTitle', { path: file.oldPath })}
          >
            ← {file.oldPath}
          </span>
        )}

        {statusTag && <span className={`vs-file-status status-${file.status}`}>{statusTag}</span>}

        {(isDrifted || isChangedSinceViewed) && !isViewed && (
          <span
            className="vs-file-drift-dot"
            title={
              isChangedSinceViewed
                ? t('fileHeader.changedSinceViewedTitle')
                : t('fileHeader.changedSinceGuideTitle')
            }
          />
        )}
      </div>

      <div className="vs-file-bar-right" onClick={(e) => e.stopPropagation()}>
        {mode === 'focused' && onChangeFocusedViewMode && (
          <div
            className="mini-segmented"
            role="group"
            aria-label={t('fileHeader.viewModeAriaLabel')}
            data-testid="focused-view-mode-switch"
          >
            {(
              [
                ['diff', t('fileHeader.modeDiff')],
                ['current', t('fileHeader.modeCurrent')],
                ['original', t('fileHeader.modeOriginal')],
              ] as Array<[FocusedFileViewMode, string]>
            ).map(([val, label]) => {
              const disabled =
                (val === 'current' && file.status === 'deleted') ||
                (val === 'original' && (file.status === 'added' || file.status === 'untracked'));
              return (
                <button
                  key={val}
                  type="button"
                  disabled={disabled}
                  className={`mini-seg-btn ${focusedViewMode === val ? 'active' : ''}`}
                  onClick={() => onChangeFocusedViewMode(val)}
                  data-testid={`focused-mode-${val}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}

        {mode === 'stream' && onOpenFocusedTab && (
          <button
            type="button"
            className="vs-file-open-btn"
            onClick={onOpenFocusedTab}
            title={t('fileHeader.openFocusedTabTitle')}
            data-testid={`open-tab-${file.id}`}
          >
            <ExternalLink size={12} strokeWidth={1.5} />
          </button>
        )}

        <span className="vs-delta">
          {file.additions > 0 && <span className="vs-add-txt">+{file.additions}</span>}
          {file.deletions > 0 && <span className="vs-del-txt">−{file.deletions}</span>}
        </span>

        {!readOnly && (
          <>
            <button
              type="button"
              className={`vs-file-cmt-btn ${commentCount > 0 ? 'has-comments' : ''}`}
              onClick={onAddFileComment}
              title={t('fileHeader.addFileCommentTitle')}
              data-testid={`file-comment-btn-${file.id}`}
            >
              <MessageSquare size={12.5} strokeWidth={1.45} />
              {commentCount > 0 && <span>{commentCount}</span>}
            </button>

            <button
              type="button"
              className={`vs-check-btn ${isViewed ? 'checked' : ''}`}
              onClick={onToggleViewed}
              title={isViewed ? t('fileHeader.unmarkViewedTitle') : t('fileHeader.markViewedTitle')}
              data-testid={`header-viewed-${file.id}`}
            >
              {isViewed ? t('fileHeader.viewedLabel') : t('fileHeader.markViewedLabel')}
            </button>
          </>
        )}
      </div>
    </div>
  );
};
