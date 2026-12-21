import type React from 'react';
import { useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  isCommentUnsent,
  isFileLevelComment,
  isGlobalComment,
} from '../../../shared/commentFormat.js';
import { splitPathParts } from '../../../shared/fileTree.js';
import type { ReviewComment } from '../../../shared/types.js';
import {
  COMMENT_TAGS,
  type CommentIntentTag,
  encodeCommentTag,
  getCommentTagMeta,
  parseCommentTag,
} from '../../commentTags.js';
import { CommentLifecycleContext } from '../../hooks/useCommentLifecycle.js';
import { useReviewStore } from '../../store/reviewStore.js';
import { CommentReviewActions } from '../CommentReviewActions.js';
import { renderInlineProse } from '../SafeGuideProse.js';

interface NotesListTabProps {
  sortedComments: ReviewComment[];
  unsentCount: number;
  formattedCopyText: string;
  globalComposerOpen: boolean;
  globalTag: CommentIntentTag;
  globalBody: string;
  editingId: string | null;
  editTag: CommentIntentTag;
  editBody: string;
  onSetGlobalComposerOpen: (open: boolean) => void;
  onSetGlobalTag: React.Dispatch<React.SetStateAction<CommentIntentTag>>;
  onSetGlobalBody: (value: string) => void;
  onSetEditingId: (id: string | null) => void;
  onSetEditTag: React.Dispatch<React.SetStateAction<CommentIntentTag>>;
  onSetEditBody: (value: string) => void;
  onJumpToComment: (comment: ReviewComment) => void;
  onCreateGlobalComment: (body: string) => Promise<void>;
  onEditComment: (commentId: string, body: string) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
  onCopyFormatted: (text: string) => void;
  onGoToDeliver: () => void;
}

export const NotesListTab: React.FC<NotesListTabProps> = ({
  sortedComments,
  unsentCount,
  formattedCopyText,
  globalComposerOpen,
  globalTag,
  globalBody,
  editingId,
  editTag,
  editBody,
  onSetGlobalComposerOpen,
  onSetGlobalTag,
  onSetGlobalBody,
  onSetEditingId,
  onSetEditTag,
  onSetEditBody,
  onJumpToComment,
  onCreateGlobalComment,
  onEditComment,
  onDeleteComment,
  onCopyFormatted,
  onGoToDeliver,
}) => {
  const { t, i18n } = useTranslation();
  const lifecycle = useContext(CommentLifecycleContext);
  const change = useReviewStore((state) => state.changeComment);
  const changeBatch = useReviewStore((state) => state.changeComments);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [group, setGroup] = useState<'active' | 'history'>('active');
  const [batchBusy, setBatchBusy] = useState(false);
  const history = sortedComments
    .filter((comment) => comment.status === 'resolved')
    .sort((a, b) => (b.resolvedAt ?? '').localeCompare(a.resolvedAt ?? ''));
  const active = sortedComments.filter((comment) => comment.status !== 'resolved');
  const needsReview = active.filter(
    (comment) => lifecycle.get(comment.id)?.phase === 'sent-needs-review',
  );
  const otherActive = active.filter(
    (comment) => lifecycle.get(comment.id)?.phase !== 'sent-needs-review',
  );
  const sent = active.filter((comment) => !isCommentUnsent(comment));
  const runBatch = async (
    comments: ReviewComment[],
    action: 'resolve-batch' | 'clear-history',
    prompt: string,
  ) => {
    if (batchBusy || !comments.length || !window.confirm(prompt)) return;
    setBatchBusy(true);
    try {
      await changeBatch(comments, action);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleSaveGlobal = async () => {
    const encoded = encodeCommentTag(globalTag, globalBody);
    if (!encoded || savingGlobal) return;
    setSavingGlobal(true);
    try {
      await onCreateGlobalComment(encoded);
      onSetGlobalBody('');
      onSetGlobalTag('');
      onSetGlobalComposerOpen(false);
    } finally {
      setSavingGlobal(false);
    }
  };

  const renderCommentItem = (c: ReviewComment) => {
    const phase = lifecycle.get(c.id);
    const hasUpdate = phase?.phase === 'sent-needs-review';
    const unsentFlag = isCommentUnsent(c);
    const isGlobal = isGlobalComment(c);
    const isFile = isFileLevelComment(c);
    const { baseName } = splitPathParts(c.filePath);
    const title = isGlobal ? t('comments.globalTitle') : baseName;
    const loc = isGlobal
      ? t('comments.globalLoc')
      : isFile
        ? t('comments.fileLevel')
        : c.startLine === c.endLine
          ? `L${c.startLine}`
          : `L${c.startLine}–L${c.endLine}`;
    const sideHint = !isGlobal && !isFile && c.side === 'old' ? t('comments.oldSideShort') : '';
    const isEditing = editingId === c.id;
    const parsed = parseCommentTag(c.body);
    const tagMeta = getCommentTagMeta(parsed.tag);

    if (c.status === 'resolved') {
      return (
        <div key={c.id} className="vs-drawer-item" data-testid={'history-comment-' + c.id}>
          <div className="vs-drawer-item-top">
            <span className="vs-drawer-item-head-left">
              <span className="vs-drawer-item-file">{title}</span>
              <span className="vs-cmt-loc">
                {loc}
                {sideHint}
              </span>
            </span>
            <span className="vs-cmt-state sent">
              {t(
                c.resolvedReason === 'batch'
                  ? 'comments.resolvedInBatch'
                  : 'comments.resolvedManually',
              )}
            </span>
          </div>
          {c.resolvedAt && (
            <time className="vs-comment-date" dateTime={c.resolvedAt}>
              {new Date(c.resolvedAt).toLocaleString(i18n.resolvedLanguage)}
            </time>
          )}
          <div className="vs-drawer-item-body">{renderInlineProse(parsed.text)}</div>
          {c.codeSnippet && <pre className="vs-comment-context">{c.codeSnippet}</pre>}
          <div className="vs-drawer-item-foot">
            <button
              type="button"
              className="vs-cmt-op-btn"
              onClick={() => void change(c, 'reopen')}
            >
              {t('comments.reopen')}
            </button>
            <button
              type="button"
              className="vs-cmt-op-btn danger"
              disabled={batchBusy}
              onClick={() =>
                void runBatch([c], 'clear-history', t('comments.confirmClearHistory', { count: 1 }))
              }
            >
              {t('comments.delete')}
            </button>
          </div>
        </div>
      );
    }

    if (isEditing) {
      return (
        <div key={c.id} className="vs-composer" onClick={(e) => e.stopPropagation()}>
          <div className="vs-composer-top">
            <span className="vs-composer-loc">
              {title} · {loc}
            </span>
            <div className="vs-composer-tags">
              {COMMENT_TAGS.map((tagOpt) => (
                <button
                  key={tagOpt.key}
                  type="button"
                  className={`vs-tag-chip ${editTag === tagOpt.key ? `active ${tagOpt.cls}` : ''}`}
                  onClick={() => onSetEditTag((prev) => (prev === tagOpt.key ? '' : tagOpt.key))}
                >
                  {t(tagOpt.labelKey)}
                </button>
              ))}
            </div>
          </div>
          <textarea
            value={editBody}
            onChange={(e) => onSetEditBody(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                const encoded = encodeCommentTag(editTag, editBody);
                if (encoded) {
                  void onEditComment(c.id, encoded)
                    .then(() => onSetEditingId(null))
                    .catch(() => undefined);
                }
              } else if (e.key === 'Escape') {
                onSetEditingId(null);
              }
            }}
            autoFocus
          />
          <div className="vs-composer-foot">
            <span />
            <div className="vs-composer-btns">
              <button type="button" className="vs-btn-ghost" onClick={() => onSetEditingId(null)}>
                {t('comments.cancel')}
              </button>
              <button
                type="button"
                className="vs-btn-primary"
                disabled={!editBody.trim()}
                onClick={() => {
                  const encoded = encodeCommentTag(editTag, editBody);
                  if (!encoded) return;
                  void onEditComment(c.id, encoded)
                    .then(() => onSetEditingId(null))
                    .catch(() => undefined);
                }}
              >
                {t('comments.save')}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        key={c.id}
        className="vs-drawer-item"
        onClick={() => {
          if (!isGlobal) onJumpToComment(c);
        }}
        title={isGlobal ? t('comments.globalTitle') : `${c.prefixedPath} (${loc})`}
        data-testid={`drawer-comment-${c.id}`}
      >
        <div className="vs-drawer-item-top">
          <span className="vs-drawer-item-head-left">
            {tagMeta && <span className={`vs-cmt-tag ${tagMeta.cls}`}>{t(tagMeta.labelKey)}</span>}
            <span className="vs-drawer-item-file">{title}</span>
            <span className="vs-cmt-loc">
              {loc}
              {sideHint}
            </span>
          </span>
          <span className={`vs-cmt-state ${!unsentFlag ? 'sent' : ''}`}>
            {hasUpdate
              ? t('comments.codeUpdated')
              : unsentFlag
                ? t('comments.unsentShort')
                : t('comments.sent')}
          </span>
        </div>

        <div className="vs-drawer-item-body">{renderInlineProse(parsed.text)}</div>

        {phase?.anchorStale && (
          <>
            <div className="vs-comment-date">{t('comments.staleAnchor')}</div>
            {c.codeSnippet && <pre className="vs-comment-context">{c.codeSnippet}</pre>}
          </>
        )}
        <div className="vs-drawer-item-foot" onClick={(e) => e.stopPropagation()}>
          {hasUpdate ? (
            <CommentReviewActions comment={c} expanded />
          ) : (
            <button
              type="button"
              className="vs-cmt-op-btn"
              onClick={() => void change(c, 'resolve')}
            >
              {t('comments.resolve')}
            </button>
          )}
          <button
            type="button"
            className="vs-cmt-op-btn"
            onClick={() => {
              onSetEditingId(c.id);
              onSetEditTag(parsed.tag);
              onSetEditBody(parsed.text);
            }}
          >
            {t('comments.edit')}
          </button>
          <button type="button" className="vs-cmt-op-btn" onClick={() => onCopyFormatted(c.body)}>
            {t('comments.copy')}
          </button>
          <button
            type="button"
            className="vs-cmt-op-btn danger"
            onClick={() => void onDeleteComment(c.id)}
          >
            {t('comments.delete')}
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      <div
        className="vs-comment-list-tabs"
        role="group"
        aria-label={t('drawer.tabComments', { count: active.length })}
      >
        <button
          type="button"
          className="vs-btn-ghost"
          aria-pressed={group === 'active'}
          data-testid="notes-active"
          onClick={() => setGroup('active')}
        >
          {t('comments.activeCount', { count: active.length })}
        </button>
        <button
          type="button"
          className="vs-btn-ghost"
          aria-pressed={group === 'history'}
          data-testid="notes-history"
          onClick={() => setGroup('history')}
        >
          {t('comments.historyCount', { count: history.length })}
        </button>
      </div>
      <div className="vs-drawer-body">
        {group === 'history' ? (
          <>
            {history.length ? (
              <>
                <button
                  type="button"
                  className="vs-btn-ghost vs-comment-history-clear"
                  disabled={batchBusy}
                  onClick={() =>
                    void runBatch(
                      history,
                      'clear-history',
                      t('comments.confirmClearHistory', { count: history.length }),
                    )
                  }
                >
                  {t('comments.clearHistory')}
                </button>
                {history.map(renderCommentItem)}
              </>
            ) : (
              <div className="vs-drawer-empty">{t('comments.historyEmpty')}</div>
            )}
          </>
        ) : (
          <>
            <div className="vs-comment-batch-actions">
              {needsReview.length > 0 && (
                <button
                  type="button"
                  className="vs-btn-ghost"
                  disabled={batchBusy}
                  onClick={() =>
                    void runBatch(
                      needsReview,
                      'resolve-batch',
                      t('comments.confirmArchiveUpdated', { count: needsReview.length }),
                    )
                  }
                >
                  {t('comments.archiveUpdated', { count: needsReview.length })}
                </button>
              )}
              {sent.length > 0 && (
                <button
                  type="button"
                  className="vs-btn-ghost"
                  disabled={batchBusy}
                  onClick={() =>
                    void runBatch(
                      sent,
                      'resolve-batch',
                      t('comments.confirmResolveSent', { count: sent.length }),
                    )
                  }
                >
                  {t('comments.resolveAllSent', { count: sent.length })}
                </button>
              )}
            </div>
            {globalComposerOpen ? (
              <div className="vs-composer">
                <div className="vs-composer-top">
                  <span className="vs-composer-loc">{t('comments.globalTitle')}</span>
                  <div className="vs-composer-tags">
                    {COMMENT_TAGS.map((tagOpt) => (
                      <button
                        key={tagOpt.key}
                        type="button"
                        className={`vs-tag-chip ${globalTag === tagOpt.key ? `active ${tagOpt.cls}` : ''}`}
                        onClick={() =>
                          onSetGlobalTag((prev) => (prev === tagOpt.key ? '' : tagOpt.key))
                        }
                      >
                        {t(tagOpt.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  placeholder={t('comments.globalPlaceholder')}
                  value={globalBody}
                  onChange={(e) => onSetGlobalBody(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveGlobal();
                    } else if (e.key === 'Escape') {
                      onSetGlobalComposerOpen(false);
                    }
                  }}
                  autoFocus
                  data-testid="global-comment-textarea"
                />
                <div className="vs-composer-foot">
                  <span />
                  <div className="vs-composer-btns">
                    <button
                      type="button"
                      className="vs-btn-ghost"
                      onClick={() => onSetGlobalComposerOpen(false)}
                    >
                      {t('comments.cancel')}
                    </button>
                    <button
                      type="button"
                      className="vs-btn-primary"
                      disabled={savingGlobal || !globalBody.trim()}
                      onClick={() => void handleSaveGlobal()}
                      data-testid="save-global-comment-btn"
                    >
                      {t('comments.addComment')}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="vs-btn-ghost vs-add-global-btn"
                onClick={() => onSetGlobalComposerOpen(true)}
                data-testid="add-global-comment-btn"
              >
                {t('drawer.addGlobalButton')}
              </button>
            )}

            {active.length === 0 && !globalComposerOpen && (
              <div className="vs-drawer-empty">{t('drawer.empty')}</div>
            )}

            {needsReview.length > 0 && (
              <div
                role="group"
                className="vs-comment-needs-review"
                aria-label={t('comments.codeUpdated')}
              >
                {needsReview.map(renderCommentItem)}
              </div>
            )}
            {otherActive.map(renderCommentItem)}
          </>
        )}
      </div>

      {group === 'active' && (
        <div className="vs-drawer-foot">
          <button
            type="button"
            className="vs-btn-ghost"
            disabled={!formattedCopyText}
            onClick={() => onCopyFormatted(formattedCopyText)}
            data-testid="copy-feedback-btn"
          >
            {t('drawer.copyAll')}
          </button>
          <button
            type="button"
            className="vs-btn-primary"
            disabled={unsentCount === 0}
            onClick={onGoToDeliver}
            data-testid="go-deliver-btn"
          >
            {t('drawer.previewAndSend', { count: unsentCount })}
          </button>
        </div>
      )}
    </>
  );
};
