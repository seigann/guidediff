import { AlertTriangle } from 'lucide-react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import type { DiffScope, ReconciledReviewGuide } from '../../../shared/types.js';
import type { GuideReadingMode } from '../../preferences.js';
import { GuideRequestPanel } from '../GuideRequestPanel.js';
import { renderInlineProse } from '../SafeGuideProse.js';

interface GuideOverviewBannerProps {
  workspaceRoot: string;
  scope: DiffScope;
  guide: ReconciledReviewGuide;
  guideReadingMode: GuideReadingMode;
  orcaAvailable: boolean;
  cliBin?: string;
  mutationsDisabled: boolean;
  stalePanelOpen: boolean;
  onToggleStalePanel: () => void;
  onChangeGuideReadingMode: (mode: GuideReadingMode) => void;
  onCopyText: (text: string) => void;
  onRefresh: () => void;
}

export const GuideOverviewBanner: React.FC<GuideOverviewBannerProps> = ({
  workspaceRoot,
  scope,
  guide,
  guideReadingMode,
  orcaAvailable,
  cliBin,
  mutationsDisabled,
  stalePanelOpen,
  onToggleStalePanel,
  onChangeGuideReadingMode,
  onCopyText,
  onRefresh,
}) => {
  const { t } = useTranslation();

  const totalDriftedCount = guide.modifiedCount + guide.addedFiles.length + guide.removedCount;
  const driftLabel =
    guide.modifiedCount > 0 && guide.addedFiles.length === 0 && guide.removedCount === 0
      ? t('diffCanvas.driftModified', { count: guide.modifiedCount })
      : t('diffCanvas.driftTotal', { count: totalDriftedCount });

  return (
    <header className="vs-guide-bar" data-testid="guide-header-banner">
      <div className="vs-guide-bar-top">
        <h1 className="vs-guide-bar-title">{guide.title}</h1>
        <div className="vs-guide-bar-actions">
          <div
            className="vs-mode-seg"
            role="group"
            aria-label={t('diffCanvas.readingModeAria')}
            data-testid="guide-reading-mode-switch"
          >
            <button
              type="button"
              className={guideReadingMode === 'chapter' ? 'active' : ''}
              onClick={() => onChangeGuideReadingMode('chapter')}
              data-testid="reading-mode-chapter"
            >
              {t('diffCanvas.modeChapter')}
            </button>
            <button
              type="button"
              className={guideReadingMode === 'stream' ? 'active' : ''}
              onClick={() => onChangeGuideReadingMode('stream')}
              data-testid="reading-mode-stream"
            >
              {t('diffCanvas.modeStream')}
            </button>
          </div>

          {guide.isStale && (
            <button
              type="button"
              className="vs-drift-link"
              onClick={onToggleStalePanel}
              title={t('diffCanvas.driftTooltip')}
              data-testid="toggle-stale-request-btn"
            >
              ● {driftLabel} ·{' '}
              {stalePanelOpen ? t('diffCanvas.collapseSync') : t('diffCanvas.syncGuide')}
            </button>
          )}
        </div>
      </div>

      {guide.intent && <p className="vs-guide-intent">{renderInlineProse(guide.intent)}</p>}

      {guide.scanIncompleteWarning && (
        <div
          className="vs-callout warning vs-guide-bar-warn"
          data-testid="guide-scan-incomplete-banner"
        >
          <AlertTriangle size={14} className="vs-callout-ico" />
          <div className="vs-callout-content">
            <p>{guide.scanIncompleteWarning}</p>
          </div>
        </div>
      )}

      {guide.isStale && stalePanelOpen && (
        <div className="vs-guide-sync-drawer" data-testid="guide-stale-banner">
          <GuideRequestPanel
            workspaceRoot={workspaceRoot}
            scope={scope}
            ownerSessionId={guide.ownerSessionId}
            orcaAvailable={orcaAvailable}
            cliBin={cliBin}
            variant="stale"
            disabled={mutationsDisabled}
            onCopyText={onCopyText}
            onRefresh={onRefresh}
          />
        </div>
      )}
    </header>
  );
};
