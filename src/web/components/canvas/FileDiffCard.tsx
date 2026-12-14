import type React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  CommentSide,
  DiffFileSummary,
  FocusedFileViewMode,
  GuideFileDrift,
  ReviewComment,
  ThemeMode,
} from '../../../shared/types.js';
import type { DiffDisplayOptions } from '../../preferences.js';
import type { FileContentPair } from '../../store/reviewStore.js';
import type { FlashLineTarget } from '../diff/types.js';
import { FileHeaderBar } from '../FileHeaderBar.js';
import { PierreDiffView } from '../PierreDiffView.js';
import { renderInlineProse } from '../SafeGuideProse.js';

const LAZY_REASON_KEY = {
  generated: 'diffCanvas.lazyGenerated',
  large: 'diffCanvas.lazyLarge',
  binary: 'diffCanvas.lazyBinary',
} as const;

export interface FileDiffBodyProps {
  file: DiffFileSummary;
  viewMode: FocusedFileViewMode;
  theme: ThemeMode;
  diffOptions: DiffDisplayOptions;
  fileComments: ReviewComment[];
  fileCommentNonce: number;
  flashLineTarget: FlashLineTarget | null;
  cachedContent?: FileContentPair;
  diffError?: string;
  loadingDiffId: string | null;
  loadingSideKey: string | null;
  onStartLoadLazyDiff: (file: DiffFileSummary) => Promise<void>;
  onLoadBothSides: (
    file: DiffFileSummary,
  ) => Promise<{ oldText: string | null; newText: string | null }>;
  onCreateComment: (
    file: DiffFileSummary,
    params: {
      side: CommentSide;
      startLine: number;
      endLine: number;
      codeSnippet: string;
      body: string;
    },
  ) => Promise<void>;
  onEditComment: (commentId: string, body: string) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
  onCopyText: (text: string) => void;
}

export const FileDiffBody: React.FC<FileDiffBodyProps> = ({
  file,
  viewMode,
  theme,
  diffOptions,
  fileComments,
  fileCommentNonce,
  flashLineTarget,
  cachedContent,
  diffError,
  loadingDiffId,
  loadingSideKey,
  onStartLoadLazyDiff,
  onLoadBothSides,
  onCreateComment,
  onEditComment,
  onDeleteComment,
  onCopyText,
}) => {
  const { t } = useTranslation();
  const sideKey = `${file.id}:${viewMode === 'original' ? 'old' : 'new'}`;
  const fileFlash = flashLineTarget && flashLineTarget.fileId === file.id ? flashLineTarget : null;

  if (viewMode === 'diff' && !file.patchLoaded) {
    const lazyKey =
      file.lazyReason && file.lazyReason in LAZY_REASON_KEY
        ? LAZY_REASON_KEY[file.lazyReason as keyof typeof LAZY_REASON_KEY]
        : 'diffCanvas.lazyDefault';
    return (
      <div
        className="diff-placeholder"
        data-testid={diffError ? `diff-error-${file.id}` : undefined}
      >
        <span className={diffError ? 'mono-error' : undefined}>{diffError ?? t(lazyKey)}</span>
        {!file.isBinary && (
          <button
            type="button"
            className="btn btn-primary btn-xs"
            disabled={loadingDiffId === file.id}
            onClick={() => void onStartLoadLazyDiff(file)}
            data-testid={`load-lazy-${file.id}`}
          >
            {loadingDiffId === file.id
              ? t('diffCanvas.loading')
              : diffError
                ? t('app.retry')
                : t('diffCanvas.loadDiff')}
          </button>
        )}
      </div>
    );
  }

  if (file.isBinary) {
    return (
      <div className="diff-placeholder">
        <span>{t('diffCanvas.binaryNoTextDiff')}</span>
      </div>
    );
  }

  return (
    <PierreDiffView
      file={file}
      viewMode={viewMode}
      theme={theme}
      diffOptions={diffOptions}
      comments={fileComments}
      fileCommentNonce={fileCommentNonce}
      flashLineTarget={fileFlash}
      newFileText={cachedContent?.newText}
      oldFileText={cachedContent?.oldText}
      loadingFileText={loadingSideKey === sideKey}
      onLoadBothSides={onLoadBothSides}
      onCreateComment={(params) => onCreateComment(file, params)}
      onEditComment={onEditComment}
      onDeleteComment={onDeleteComment}
      onCopyText={onCopyText}
    />
  );
};

export interface FileDiffCardProps extends Omit<FileDiffBodyProps, 'viewMode'> {
  isCollapsed: boolean;
  isActive: boolean;
  mutationsDisabled: boolean;
  guideSummary?: string;
  guideDrift?: GuideFileDrift;
  registerRef: (fileId: string, el: HTMLElement | null) => void;
  onToggleCollapse: (fileId: string) => void;
  onOpenFocusedTab: (fileId: string) => void;
  onToggleViewed: (file: DiffFileSummary) => void;
  onTriggerFileComment: (fileId: string) => void;
}

export const FileDiffCard: React.FC<FileDiffCardProps> = ({
  file,
  isCollapsed,
  isActive,
  mutationsDisabled,
  guideSummary,
  guideDrift,
  fileComments,
  registerRef,
  onToggleCollapse,
  onOpenFocusedTab,
  onToggleViewed,
  onTriggerFileComment,
  ...bodyProps
}) => {
  const isViewed = file.viewedStatus === 'viewed';

  return (
    <section
      ref={(el) => registerRef(file.id, el)}
      className={`vs-file-sec ${isCollapsed ? 'is-collapsed' : ''} ${isViewed ? 'is-viewed' : ''} ${isActive ? 'is-focused' : ''}`}
      data-testid={`file-section-${file.id}`}
    >
      <FileHeaderBar
        file={file}
        mode="stream"
        isCollapsed={isCollapsed}
        isActive={isActive}
        isDrifted={guideDrift === 'modified'}
        commentCount={fileComments.length}
        onToggleCollapse={() => onToggleCollapse(file.id)}
        onOpenFocusedTab={() => onOpenFocusedTab(file.id)}
        onToggleViewed={() => {
          if (!mutationsDisabled) onToggleViewed(file);
        }}
        onAddFileComment={() => {
          if (isCollapsed) onToggleCollapse(file.id);
          onTriggerFileComment(file.id);
        }}
      />

      {!isCollapsed && guideSummary && (
        <div className="vs-file-note" data-testid={`guide-file-summary-${file.id}`}>
          <div className="vs-file-note-inner">{renderInlineProse(guideSummary)}</div>
        </div>
      )}

      {!isCollapsed && (
        <div className="vs-diff-area">
          <FileDiffBody {...bodyProps} file={file} fileComments={fileComments} viewMode="diff" />
        </div>
      )}
    </section>
  );
};
