import React from 'react';
import { BookOpen, Diff, Layers, X } from 'lucide-react';
import type { DiffFileSummary, StreamMode } from '../../shared/types.js';
import { splitPathParts } from '../../shared/fileTree.js';

interface TabStripProps {
  streamMode: StreamMode;
  focusedFileId: string | null;
  openFileTabs: string[];
  guideSectionCount: number | null;
  guideIsStale?: boolean;
  fileById: Map<string, DiffFileSummary>;
  isMultiRepo: boolean;
  onSelectStreamMode: (mode: StreamMode) => void;
  onSelectFocusedTab: (fileId: string) => void;
  onCloseFocusedTab: (fileId: string) => void;
}

export const TabStrip: React.FC<TabStripProps> = ({
  streamMode,
  focusedFileId,
  openFileTabs,
  guideSectionCount,
  guideIsStale = false,
  fileById,
  isMultiRepo,
  onSelectStreamMode,
  onSelectFocusedTab,
  onCloseFocusedTab,
}) => {
  const isGuideActive = focusedFileId === null && streamMode === 'guide';
  const isAllActive = focusedFileId === null && streamMode === 'all';

  return (
    <div className="tab-strip" role="tablist" aria-label="评审视图标签" data-testid="tab-strip">
      <button
        type="button"
        role="tab"
        aria-selected={isGuideActive}
        className={`tab-item pinned ${isGuideActive ? 'active' : ''}`}
        onClick={() => onSelectStreamMode('guide')}
        data-testid="tab-guide"
      >
        <BookOpen size={12} className={isGuideActive ? 'accent-icon' : 'muted-icon'} />
        <span>Guide 导读</span>
        {guideSectionCount !== null && (
          <span
            className={`tab-count-pill ${guideIsStale ? 'stale' : ''}`}
            title={
              guideIsStale
                ? `${guideSectionCount} 章（导读后有新改动）`
                : `${guideSectionCount} 章`
            }
            data-testid="tab-guide-count"
          >
            {guideSectionCount}
          </span>
        )}
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={isAllActive}
        className={`tab-item pinned ${isAllActive ? 'active' : ''}`}
        onClick={() => onSelectStreamMode('all')}
        data-testid="tab-all-changes"
      >
        <Layers size={12} className="muted-icon" />
        <span>All changes</span>
      </button>

      {openFileTabs.map((fileId) => {
        const file = fileById.get(fileId);
        if (!file) return null;
        const { baseName } = splitPathParts(file.path);
        const isActive = focusedFileId === fileId;
        const labelPrefix = isMultiRepo ? `${file.repoName}/` : '';

        return (
          <div
            key={fileId}
            role="tab"
            aria-selected={isActive}
            tabIndex={0}
            className={`tab-item ${isActive ? 'active' : ''}`}
            onClick={() => onSelectFocusedTab(fileId)}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                onCloseFocusedTab(fileId);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectFocusedTab(fileId);
              }
            }}
            title={file.prefixedPath}
            data-testid={`tab-file-${fileId}`}
          >
            <Diff size={12} className="muted-icon" />
            <span className="tab-label">
              {labelPrefix && <span className="tab-repo-prefix">{labelPrefix}</span>}
              <span className="tab-basename">{baseName}</span>
            </span>
            <button
              type="button"
              className="tab-close-btn"
              onClick={(e) => {
                e.stopPropagation();
                onCloseFocusedTab(fileId);
              }}
              title={`关闭 ${baseName}`}
              aria-label={`关闭 ${baseName}`}
              data-testid={`tab-close-${fileId}`}
            >
              <X size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
