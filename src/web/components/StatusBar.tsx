import React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  DiffViewMode,
  ReconciledReviewGuide,
  StreamMode,
  WorkspaceReviewSummary,
  WorkspaceTopology,
} from '../../shared/types.js';
import type { GuideReadingMode } from '../preferences.js';

interface StatusBarProps {
  topology?: WorkspaceTopology;
  summary?: WorkspaceReviewSummary;
  streamMode: StreamMode;
  guide: ReconciledReviewGuide | null;
  guideReadingMode: GuideReadingMode;
  activeChapterIndex: number;
  totalChapters: number;
  diffStyle: DiffViewMode;
  onToggleDiffStyle: () => void;
  onToggleGuideReadingMode: () => void;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  topology,
  summary,
  streamMode,
  guide,
  guideReadingMode,
  activeChapterIndex,
  totalChapters,
  diffStyle,
  onToggleDiffStyle,
  onToggleGuideReadingMode,
}) => {
  const { t } = useTranslation();
  const repoLabel =
    topology?.mode === 'multi-repo'
      ? t('statusBar.multiRepo', {
          name: topology.displayName,
          count: topology.members.length,
        })
      : topology?.displayName || 'GuideDiff';

  return (
    <footer className="vs-statusbar" data-testid="statusbar">
      <div className="vs-status-group">
        <span>{repoLabel}</span>
        {summary && (
          <span className="vs-status-delta" data-testid="statusbar-stats">
            <span className="vs-add-txt">+{summary.totalAdditions}</span>
            <span className="vs-del-txt">−{summary.totalDeletions}</span>
          </span>
        )}
      </div>

      <div className="vs-status-group">
        {streamMode === 'guide' && guide && totalChapters > 0 && (
          <>
            <span data-testid="status-chapter">
              {t('statusBar.chapterProgress', {
                current: Math.min(totalChapters, activeChapterIndex + 1),
                total: totalChapters,
              })}
            </span>
            <button
              type="button"
              className="vs-status-btn"
              onClick={onToggleGuideReadingMode}
              title={t('statusBar.toggleReadingModeTitle')}
              data-testid="status-reading-mode-btn"
            >
              {guideReadingMode === 'chapter'
                ? t('statusBar.modeChapter')
                : t('statusBar.modeStream')}
            </button>
          </>
        )}
        {summary && (
          <span data-testid="status-viewed">
            {t('statusBar.viewedProgress', {
              viewed: summary.viewedFiles,
              total: summary.totalFiles,
            })}
          </span>
        )}
        <button
          type="button"
          className="vs-status-btn"
          onClick={onToggleDiffStyle}
          title={t('statusBar.toggleDiffStyleTitle')}
          data-testid="status-diff-btn"
        >
          {diffStyle === 'split'
            ? t('statusBar.splitDiff')
            : t('statusBar.unifiedDiff')}
        </button>
      </div>
    </footer>
  );
};
