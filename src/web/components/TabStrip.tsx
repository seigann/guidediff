import React from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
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
  const { t } = useTranslation();
  const isGuideActive = focusedFileId === null && streamMode === 'guide';
  const isAllActive = focusedFileId === null && streamMode === 'all';

  return (
    <div
      className="vs-tabs"
      role="tablist"
      aria-label={t('tabs.ariaLabel')}
      data-testid="tab-strip"
    >
      <button
        type="button"
        role="tab"
        aria-selected={isGuideActive}
        className={`vs-tab ${isGuideActive ? 'active' : ''}`}
        onClick={() => onSelectStreamMode('guide')}
        title={
          guideSectionCount !== null
            ? guideIsStale
              ? t('tabs.guideStaleTitle', { count: guideSectionCount })
              : t('tabs.guideTitle', { count: guideSectionCount })
            : t('tabs.guide')
        }
        data-testid="tab-guide"
      >
        <span>{t('tabs.guide')}</span>
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={isAllActive}
        className={`vs-tab ${isAllActive ? 'active' : ''}`}
        onClick={() => onSelectStreamMode('all')}
        data-testid="tab-all-changes"
      >
        <span>{t('tabs.allChanges')}</span>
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
            className={`vs-tab vs-file-tab ${isActive ? 'active' : ''}`}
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
            <span className="vs-file-tab-label">
              {labelPrefix && (
                <span className="vs-file-tab-repo">{labelPrefix}</span>
              )}
              <span>{baseName}</span>
            </span>
            <button
              type="button"
              className="vs-tab-close-btn"
              onClick={(e) => {
                e.stopPropagation();
                onCloseFocusedTab(fileId);
              }}
              title={t('tabs.closeFile', { name: baseName })}
              aria-label={t('tabs.closeFile', { name: baseName })}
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
