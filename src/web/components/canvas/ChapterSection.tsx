import type React from 'react';
import { useTranslation } from 'react-i18next';
import type { DiffFileSummary, GuideFileDrift } from '../../../shared/types.js';
import { SafeGuideProse } from '../SafeGuideProse.js';

export interface ChapterDisplayEntry {
  id: string;
  title: string;
  scopeHint?: string;
  overview?: string;
  files: Array<{
    file: DiffFileSummary;
    summary?: string;
    drift?: GuideFileDrift;
  }>;
  totalLive: number;
}

interface ChapterSectionProps {
  chapter: ChapterDisplayEntry;
  registerChapterRef: (chapterId: string, el: HTMLElement | null) => void;
  renderFileCard: (
    file: DiffFileSummary,
    guideMeta?: { summary?: string; drift?: GuideFileDrift },
  ) => React.ReactNode;
}

export const ChapterSection: React.FC<ChapterSectionProps> = ({
  chapter,
  registerChapterRef,
  renderFileCard,
}) => {
  const { t } = useTranslation();

  return (
    <div
      ref={(el) => registerChapterRef(chapter.id, el)}
      data-testid={`guide-chapter-${chapter.id}`}
    >
      <div className="vs-chapter-header">
        <h2 className="vs-ch-heading">
          <span>{chapter.title}</span>
          {chapter.scopeHint && <span className="vs-ch-scope">{chapter.scopeHint}</span>}
        </h2>
        {chapter.overview && <SafeGuideProse content={chapter.overview} />}
      </div>

      <div className="vs-files-wrap">
        {chapter.files.length === 0 ? (
          <div className="vs-chapter-empty">
            {chapter.totalLive === 0
              ? t('diffCanvas.chapterEmptyNoChanges')
              : t('diffCanvas.chapterEmptyAllViewed')}
          </div>
        ) : (
          chapter.files.map(({ file, summary, drift }) => renderFileCard(file, { summary, drift }))
        )}
      </div>
    </div>
  );
};
