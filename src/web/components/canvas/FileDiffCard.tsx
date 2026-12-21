import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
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
import { isDiffPinned, useDiffDraftStore } from '../../store/diffDraftStore.js';
import { shouldAutoLoadDiff } from '../../store/diffLoadQueue.js';
import type { DiffSurface, FileContentPair } from '../../store/reviewStore.js';
import type { FlashLineTarget } from '../diff/types.js';
import { FileHeaderBar } from '../FileHeaderBar.js';
import { CommentThread } from '../InlineCommentBox.js';
import { PierreDiffView } from '../PierreDiffView.js';
import { renderInlineProse } from '../SafeGuideProse.js';

const LAZY_REASON_KEY = {
  generated: 'diffCanvas.lazyGenerated',
  large: 'diffCanvas.lazyLarge',
  binary: 'diffCanvas.lazyBinary',
  budget: 'diffCanvas.lazyBudget',
} as const;

export interface FileDiffBodyProps {
  file: DiffFileSummary;
  readOnly?: boolean;
  onPinPreviewExpanded?: (id: string) => void;
  contentError?: string;
  viewMode: FocusedFileViewMode;
  theme: ThemeMode;
  diffOptions: DiffDisplayOptions;
  fileComments: ReviewComment[];
  draftKey: string;
  reviewVersion: string;
  surface?: DiffSurface;
  allowAutoLoad?: boolean;
  flashLineTarget: FlashLineTarget | null;
  cachedContent?: FileContentPair;
  diffError?: string;
  loadingSideKey: string | null;
  onLoadLazyDiff: (file: DiffFileSummary, signal?: AbortSignal) => Promise<void>;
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
  readOnly,
  onPinPreviewExpanded,
  contentError,
  theme,
  diffOptions,
  fileComments,
  draftKey,
  reviewVersion,
  surface = 'stream',
  allowAutoLoad = true,
  flashLineTarget,
  cachedContent,
  diffError,
  loadingSideKey,
  onLoadLazyDiff,
  onLoadBothSides,
  onCreateComment,
  onEditComment,
  onDeleteComment,
  onCopyText,
}) => {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const cancelLoad = useCallback((controller: AbortController | undefined | null) => {
    if (controller && request.current === controller) {
      request.current = null;
      controller.abort();
      setLoading(false);
    }
  }, []);

  const beginLoad = useCallback(() => {
    if (request.current || viewMode !== 'diff') return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    void onLoadLazyDiff(file, controller.signal).finally(() => {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    });
    return controller;
  }, [file, onLoadLazyDiff, viewMode]);

  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!allowAutoLoad || !shouldAutoLoadDiff(file, Boolean(diffError))) return;
    const controller = beginLoad();
    return () => cancelLoad(controller);
  }, [allowAutoLoad, file, diffError, beginLoad, cancelLoad]);

  const sideKey = `${file.id}:${viewMode === 'original' ? 'old' : 'new'}`;
  const fileFlash = flashLineTarget && flashLineTarget.fileId === file.id ? flashLineTarget : null;

  const deferredThreads = fileComments.length > 0 && (
    <div className="vs-file-threads">
      <CommentThread
        draftKey={draftKey}
        comments={fileComments}
        showSnippet
        onEdit={onEditComment}
        onDelete={onDeleteComment}
        onCopy={onCopyText}
      />
    </div>
  );

  if (
    viewMode !== 'diff' &&
    contentError &&
    !loadingSideKey &&
    (viewMode === 'current' ? cachedContent?.newText : cachedContent?.oldText) == null
  ) {
    return (
      <div className="diff-placeholder mono-error" role="alert">
        {contentError}
      </div>
    );
  }

  if (viewMode === 'diff' && !file.patchLoaded) {
    const lazyKey =
      file.lazyReason && file.lazyReason in LAZY_REASON_KEY
        ? LAZY_REASON_KEY[file.lazyReason]
        : 'diffCanvas.lazyDefault';
    return (
      <>
        {deferredThreads}
        <div
          className="diff-placeholder"
          data-testid={diffError ? `diff-error-${file.id}` : undefined}
        >
          <span className={diffError ? 'mono-error' : undefined}>{diffError ?? t(lazyKey)}</span>
          {!file.isBinary && (
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={loading}
              onClick={beginLoad}
              data-testid={`load-lazy-${file.id}`}
            >
              {loading
                ? t('diffCanvas.loading')
                : diffError
                  ? t('app.retry')
                  : t('diffCanvas.loadDiff')}
            </button>
          )}
        </div>
      </>
    );
  }

  if (file.isBinary) {
    return (
      <>
        {deferredThreads}
        <div className="diff-placeholder">
          <span>{t('diffCanvas.binaryNoTextDiff')}</span>
        </div>
      </>
    );
  }

  return (
    <PierreDiffView
      file={file}
      readOnly={readOnly}
      onPinPreviewExpanded={onPinPreviewExpanded}
      viewMode={viewMode}
      theme={theme}
      diffOptions={diffOptions}
      comments={fileComments}
      draftKey={draftKey}
      reviewVersion={reviewVersion}
      surface={surface}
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
  nearViewport: boolean;
  placeholderHeight: number;
  previewPinned?: boolean;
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
  nearViewport,
  placeholderHeight,
  previewPinned,
  isActive,
  mutationsDisabled,
  guideSummary,
  guideDrift,
  fileComments,
  registerRef,
  draftKey,
  onToggleCollapse,
  onOpenFocusedTab,
  onToggleViewed,
  onTriggerFileComment,
  ...bodyProps
}) => {
  const isViewed = file.viewedStatus === 'viewed';
  const workspacePinned = useDiffDraftStore(
    (state) => !bodyProps.readOnly && isDiffPinned(state.files[draftKey]),
  );
  const pinned = bodyProps.readOnly ? previewPinned && !isCollapsed : workspacePinned;
  const setRef = useCallback(
    (node: HTMLElement | null) => registerRef(file.id, node),
    [registerRef, file.id],
  );
  const mountBody = pinned || (!isCollapsed && nearViewport);

  return (
    <section
      ref={setRef}
      data-window-file={file.id}
      className={`vs-file-sec ${isCollapsed ? 'is-collapsed' : ''} ${isViewed ? 'is-viewed' : ''} ${isActive ? 'is-focused' : ''}`}
      data-testid={`file-section-${file.id}`}
    >
      <FileHeaderBar
        file={file}
        readOnly={bodyProps.readOnly}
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

      {mountBody ? (
        <div
          className="vs-diff-area"
          hidden={isCollapsed}
          data-diff-body={String(file.patchLoaded)}
        >
          <FileDiffBody
            {...bodyProps}
            draftKey={draftKey}
            allowAutoLoad={nearViewport && !isCollapsed}
            file={file}
            fileComments={fileComments}
            viewMode="diff"
          />
        </div>
      ) : (
        !isCollapsed && (
          <div
            aria-hidden="true"
            data-diff-window-placeholder
            style={{ height: placeholderHeight }}
          />
        )
      )}
    </section>
  );
};
