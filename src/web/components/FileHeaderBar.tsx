import React from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  MessageSquarePlus,
} from 'lucide-react';
import type { DiffFileSummary, FocusedFileViewMode } from '../../shared/types.js';
import { splitPathParts } from '../../shared/fileTree.js';

interface FileHeaderBarProps {
  file: DiffFileSummary;
  mode: 'stream' | 'focused';
  isCollapsed?: boolean;
  isActive?: boolean;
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
  isCollapsed = false,
  isActive = false,
  focusedViewMode = 'diff',
  commentCount,
  onToggleCollapse,
  onOpenFocusedTab,
  onChangeFocusedViewMode,
  onToggleViewed,
  onAddFileComment,
}) => {
  const { dirPrefix, baseName } = splitPathParts(file.prefixedPath);
  const isViewed = file.viewedStatus === 'viewed';
  const isChangedSinceViewed = file.viewedStatus === 'changed-since-viewed';
  const statusTag = STATUS_TAG[file.status];

  return (
    <div
      className={`file-header-bar ${isCollapsed ? 'collapsed' : ''} ${isActive ? 'active' : ''}`}
      data-testid={`file-header-${file.id}`}
    >
      <div className="file-header-left">
        {mode === 'stream' && onToggleCollapse && (
          <button
            type="button"
            className="file-collapse-btn"
            onClick={onToggleCollapse}
            title={isCollapsed ? '展开文件 (X)' : '折叠文件 (X)'}
            aria-expanded={!isCollapsed}
          >
            {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          </button>
        )}

        <div
          className="file-path-display"
          title={file.prefixedPath}
          onClick={mode === 'stream' ? onToggleCollapse : undefined}
        >
          {dirPrefix && <span className="file-path-dir">{dirPrefix}</span>}
          <span className="file-path-base">{baseName}</span>
        </div>

        {file.oldPath && file.oldPath !== file.path && (
          <span className="file-rename-from" title={`原路径: ${file.oldPath}`}>
            ← {file.oldPath}
          </span>
        )}

        <span className="file-header-stats">
          {file.additions > 0 && <span className="stat-add">+{file.additions}</span>}
          {file.deletions > 0 && <span className="stat-del">−{file.deletions}</span>}
          {statusTag && (
            <span className={`file-status-letter status-${file.status}`}>
              {statusTag}
            </span>
          )}
        </span>

        {isChangedSinceViewed && (
          <span className="chip-amber" title="上次标已阅后该文件有新改动">
            已阅后有新改动
          </span>
        )}
      </div>

      <div className="file-header-right">
        {mode === 'focused' && onChangeFocusedViewMode && (
          <div
            className="mini-segmented"
            role="group"
            aria-label="文件内容视角"
            data-testid="focused-view-mode-switch"
          >
            {(
              [
                ['diff', 'Diff'],
                ['current', 'Current'],
                ['original', 'Original'],
              ] as Array<[FocusedFileViewMode, string]>
            ).map(([val, label]) => {
              const disabled =
                (val === 'current' && file.status === 'deleted') ||
                (val === 'original' &&
                  (file.status === 'added' || file.status === 'untracked'));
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
            className="header-action-icon"
            onClick={onOpenFocusedTab}
            title="在独立聚焦标签中打开（支持 Diff / Current / Original）"
            data-testid={`open-tab-${file.id}`}
          >
            <ExternalLink size={13} />
          </button>
        )}

        <button
          type="button"
          className={`viewed-pill ${isViewed ? 'checked' : ''}`}
          onClick={onToggleViewed}
          title={isViewed ? '取消已阅 (V)' : '标记已阅 (V)'}
          data-testid={`header-viewed-${file.id}`}
        >
          {isViewed ? <CheckCircle2 size={13} /> : <Circle size={13} />}
          <span>Viewed</span>
        </button>

        <button
          type="button"
          className={`header-action-icon ${commentCount > 0 ? 'has-count' : ''}`}
          onClick={onAddFileComment}
          title="添加文件级备注 (C)"
          data-testid={`file-comment-btn-${file.id}`}
        >
          <MessageSquarePlus size={13} />
          {commentCount > 0 && <span className="tiny-count">{commentCount}</span>}
        </button>
      </div>
    </div>
  );
};
