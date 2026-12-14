import React from 'react';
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
  const repoLabel =
    topology?.mode === 'multi-repo'
      ? `${topology.displayName} · ${topology.members.length} 仓`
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
              第 {Math.min(totalChapters, activeChapterIndex + 1)} / {totalChapters} 章
            </span>
            <button
              type="button"
              className="vs-status-btn"
              onClick={onToggleGuideReadingMode}
              title="切换按章聚焦 / 全量流阅读模式"
              data-testid="status-reading-mode-btn"
            >
              {guideReadingMode === 'chapter' ? '按章聚焦' : '全量流'}
            </button>
          </>
        )}
        {summary && (
          <span data-testid="status-viewed">
            已阅 {summary.viewedFiles} / {summary.totalFiles}
          </span>
        )}
        <button
          type="button"
          className="vs-status-btn"
          onClick={onToggleDiffStyle}
          title="点击切换双栏 / 单栏 Diff"
          data-testid="status-diff-btn"
        >
          {diffStyle === 'split' ? '双栏 Diff' : '单栏 Diff'}
        </button>
      </div>
    </footer>
  );
};
