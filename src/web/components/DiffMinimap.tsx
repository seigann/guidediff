import type React from 'react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { DiffFileSummary } from '../../shared/types.js';

import type { CardPosition } from './canvas/useCardWindow.js';

interface DiffMinimapProps {
  files: DiffFileSummary[];
  layout: { positions: Map<string, CardPosition>; total: number };
  activeFileId: string | null;
  scrollFraction: number;
  viewportFraction: number;
  onJumpToFile: (fileId: string) => void;
  onScrub: (fraction: number) => void;
}

export const DiffMinimap: React.FC<DiffMinimapProps> = ({
  files,
  layout,
  activeFileId,
  scrollFraction,
  viewportFraction,
  onJumpToFile,
  onScrub,
}) => {
  const { t } = useTranslation();
  const segments = useMemo(() => {
    const total = layout.total || 1;
    return files.flatMap((f) => {
      const position = layout.positions.get(f.id);
      if (!position) return [];
      const topPct = (position.top / total) * 100;
      const heightPct = Math.max(0.45, (position.height / total) * 100);
      const totalDelta = f.additions + f.deletions;
      const addRatio = totalDelta > 0 ? f.additions / totalDelta : 0;
      const delRatio = totalDelta > 0 ? f.deletions / totalDelta : 0;
      return {
        file: f,
        topPct,
        heightPct,
        addRatio,
        delRatio,
      };
    });
  }, [files, layout]);

  const handleTrackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    onScrub(ratio);
  };

  const thumbHeightPct = Math.max(6, Math.min(100, viewportFraction * 100));
  const thumbTopPct = Math.max(
    0,
    Math.min(100 - thumbHeightPct, scrollFraction * (100 - thumbHeightPct)),
  );

  return (
    <div
      className="diff-minimap"
      role="slider"
      tabIndex={0}
      aria-label={t('minimap.ariaLabel')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(scrollFraction * 100)}
      onClick={handleTrackClick}
      data-testid="diff-minimap"
    >
      <div
        className="minimap-viewport"
        style={{
          top: `${thumbTopPct}%`,
          height: `${thumbHeightPct}%`,
        }}
      />

      {segments.map(({ file, topPct, heightPct, addRatio, delRatio }) => {
        const isActive = file.id === activeFileId;
        const isViewed = file.viewedStatus === 'viewed';
        return (
          <div
            key={file.id}
            className={`minimap-seg ${isActive ? 'active' : ''} ${isViewed ? 'viewed' : ''}`}
            style={{
              top: `${topPct}%`,
              height: `${heightPct}%`,
            }}
            title={`${file.prefixedPath} (+${file.additions} -${file.deletions})`}
            onClick={(e) => {
              e.stopPropagation();
              onJumpToFile(file.id);
            }}
          >
            {addRatio > 0 && (
              <span
                className="minimap-bar-add"
                style={{ height: `${Math.max(20, addRatio * 100)}%` }}
              />
            )}
            {delRatio > 0 && (
              <span
                className="minimap-bar-del"
                style={{ height: `${Math.max(20, delRatio * 100)}%` }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
};
