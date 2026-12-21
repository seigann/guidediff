import { Check, Code2 } from 'lucide-react';
import type React from 'react';
import { useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isCommentUnsent, isFileLevelComment } from '../../shared/commentFormat.js';
import type { CommentSide, ReviewComment } from '../../shared/types.js';
import {
  COMMENT_TAGS,
  encodeCommentTag,
  getCommentTagMeta,
  parseCommentTag,
} from '../commentTags.js';
import { CommentLifecycleContext } from '../hooks/useCommentLifecycle.js';
import { draftRangeKey, useDiffDraftStore } from '../store/diffDraftStore.js';
import { CommentReviewActions } from './CommentReviewActions.js';
import { renderInlineProse } from './SafeGuideProse.js';

export interface HoveredCommentRange {
  side: CommentSide;
  startLine: number;
  endLine: number;
}

interface CommentThreadProps {
  comments: ReviewComment[];
  fileName?: string;
  draftKey: string;
  showSnippet?: boolean;
  onEdit: (commentId: string, body: string) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
  onCopy?: (text: string) => void;
  onHoverRange?: (range: HoveredCommentRange | null) => void;
}

export const CommentThread: React.FC<CommentThreadProps> = ({
  comments,
  fileName,
  draftKey,
  showSnippet = false,
  onEdit,
  onDelete,
  onCopy,
  onHoverRange,
}) => {
  const { t } = useTranslation();
  const lifecycle = useContext(CommentLifecycleContext);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const edits = useDiffDraftStore((state) => state.files[draftKey]?.forms);
  const setForm = useDiffDraftStore((state) => state.setForm);
  const [saving, setSaving] = useState(false);

  const startEdit = (comment: ReviewComment) => {
    const parsed = parseCommentTag(comment.body);
    setForm(draftKey, draftRangeKey(comment, comment.id), { tag: parsed.tag, body: parsed.text });
  };

  const submitEdit = async (id: string, rangeKey: string) => {
    const draft = edits?.[rangeKey];
    if (!draft || saving) return;
    const encoded = encodeCommentTag(draft.tag, draft.body);
    if (!encoded) return;
    setSaving(true);
    try {
      await onEdit(id, encoded);
      if (useDiffDraftStore.getState().files[draftKey]?.forms?.[rangeKey] === draft) {
        setForm(draftKey, rangeKey, null);
      }
    } catch {
      // The store reports the conflict and keeps the unsaved editor open.
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="vs-inline-thread-stack">
      {comments.map((c) => {
        const phase = lifecycle.get(c.id)?.phase;
        if (phase === 'history' || c.status === 'resolved') return null;
        const needsReview = phase === 'sent-needs-review';
        const toggleExpanded = () =>
          setExpanded((current) => ({ ...current, [c.id]: !current[c.id] }));
        const unsent = isCommentUnsent(c);
        const fileScoped = isFileLevelComment(c);
        const lineLabel = fileScoped
          ? t('comments.fileLevel')
          : c.startLine === c.endLine
            ? `L${c.startLine}`
            : `L${c.startLine}–L${c.endLine}`;
        const sideLabel = !fileScoped && c.side === 'old' ? t('comments.oldSideSuffix') : '';
        const key = draftRangeKey(c, c.id);
        const edit = edits?.[key];
        const cancel = () => setForm(draftKey, key, null);
        const parsed = parseCommentTag(c.body);
        const tagMeta = getCommentTagMeta(parsed.tag);

        if (edit) {
          const editLoc = fileName
            ? `${fileName} · ${lineLabel}${sideLabel}`
            : `${lineLabel}${sideLabel}`;
          return (
            <div
              key={c.id}
              className="vs-composer"
              data-testid={`comment-edit-${c.id}`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="vs-composer-top">
                <span className="vs-composer-loc">{editLoc}</span>
                <div className="vs-composer-tags">
                  {COMMENT_TAGS.map((tagOpt) => (
                    <button
                      key={tagOpt.key}
                      type="button"
                      className={`vs-tag-chip ${edit.tag === tagOpt.key ? `active ${tagOpt.cls}` : ''}`}
                      onClick={() =>
                        setForm(draftKey, key, {
                          ...edit,
                          tag: edit.tag === tagOpt.key ? '' : tagOpt.key,
                        })
                      }
                    >
                      {t(tagOpt.labelKey)}
                    </button>
                  ))}
                </div>
              </div>

              <textarea
                value={edit.body}
                onChange={(e) => setForm(draftKey, key, { ...edit, body: e.target.value })}
                placeholder={t('comments.editPlaceholder')}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void submitEdit(c.id, key);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancel();
                  }
                }}
                autoFocus
              />

              <div className="vs-composer-foot">
                <span>{t('comments.backtickHint')}</span>
                <div className="vs-composer-btns">
                  <button type="button" className="vs-btn-ghost" onClick={cancel}>
                    {t('comments.cancel')}
                  </button>
                  <button
                    type="button"
                    className="vs-btn-primary"
                    disabled={saving || !edit.body.trim()}
                    onClick={() => void submitEdit(c.id, key)}
                  >
                    {saving ? t('comments.saving') : t('comments.updateComment')}
                  </button>
                </div>
              </div>
            </div>
          );
        }

        if (needsReview && !expanded[c.id]) {
          return (
            <div
              key={c.id}
              className="vs-comment-review-bar"
              data-testid={'comment-review-' + c.id}
            >
              <Check size={12} aria-hidden="true" />
              <span title={t('comments.codeUpdated')}>{t('comments.codeUpdated')}</span>
              <button type="button" className="vs-cmt-op-btn" onClick={toggleExpanded}>
                {t('comments.expandReview')}
              </button>
              <CommentReviewActions comment={c} expanded={false} />
            </div>
          );
        }

        return (
          <div
            key={c.id}
            className={`vs-cmt-card ${!unsent ? 'is-sent' : ''}`}
            data-testid={`comment-card-${c.id}`}
            onMouseEnter={() => {
              if (!fileScoped && onHoverRange && c.startLine > 0) {
                onHoverRange({
                  side: c.side,
                  startLine: c.startLine,
                  endLine: c.endLine,
                });
              }
            }}
            onMouseLeave={() => {
              if (!fileScoped && onHoverRange) {
                onHoverRange(null);
              }
            }}
          >
            <div className="vs-cmt-avatar" aria-hidden="true">
              {t('comments.avatar')}
            </div>
            <div className="vs-cmt-main">
              <div className="vs-cmt-head">
                <span className="vs-cmt-meta">
                  <span className="vs-cmt-author">{t('comments.author')}</span>
                  <span className="vs-cmt-loc">
                    {lineLabel}
                    {sideLabel}
                  </span>
                  {tagMeta && (
                    <span className={`vs-cmt-tag ${tagMeta.cls}`}>{t(tagMeta.labelKey)}</span>
                  )}
                </span>
                <span
                  className={`vs-cmt-state ${!unsent ? 'sent' : ''}`}
                  title={
                    !unsent && c.sentTo
                      ? t('comments.sentToTitle', { target: c.sentTo })
                      : undefined
                  }
                >
                  {unsent ? t('comments.unsent') : t('comments.sent')}
                </span>
              </div>

              <div className="vs-cmt-body">{renderInlineProse(parsed.text)}</div>
              {showSnippet && c.codeSnippet && (
                <pre className="vs-comment-context">{c.codeSnippet}</pre>
              )}

              <div className="vs-cmt-foot">
                {needsReview && (
                  <>
                    <button type="button" className="vs-cmt-op-btn" onClick={toggleExpanded}>
                      {t('comments.collapseReview')}
                    </button>
                    <CommentReviewActions comment={c} expanded />
                  </>
                )}
                <button type="button" className="vs-cmt-op-btn" onClick={() => startEdit(c)}>
                  {t('comments.edit')}
                </button>
                {onCopy && (
                  <button type="button" className="vs-cmt-op-btn" onClick={() => onCopy(c.body)}>
                    {t('comments.copy')}
                  </button>
                )}
                <button
                  type="button"
                  className="vs-cmt-op-btn danger"
                  onClick={() => void onDelete(c.id)}
                >
                  {t('comments.delete')}
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};

interface CommentComposerProps {
  fileName?: string;
  draftKey: string;
  side: CommentSide;
  startLine: number;
  endLine: number;
  isFileLevel?: boolean;
  suggestedCode?: string;
  onCancel: () => void;
  onSubmit: (body: string) => Promise<void>;
}

export const CommentComposer: React.FC<CommentComposerProps> = ({
  fileName,
  draftKey,
  side,
  startLine,
  endLine,
  isFileLevel = false,
  suggestedCode,
  onCancel,
  onSubmit,
}) => {
  const { t } = useTranslation();
  const rangeKey = draftRangeKey({ side, startLine, endLine });
  const draft = useDiffDraftStore((state) => state.files[draftKey]?.forms?.[rangeKey]);
  const setForm = useDiffDraftStore((state) => state.setForm);
  const tag = draft?.tag ?? '';
  const body = draft?.body ?? '';
  const [submitting, setSubmitting] = useState(false);

  const rangeText = isFileLevel
    ? t('comments.fileLevelComposer')
    : startLine === endLine
      ? `L${startLine}${side === 'old' ? t('comments.oldSideSuffix') : ''}`
      : `L${startLine}–L${endLine}${side === 'old' ? t('comments.oldSideSuffix') : ''}`;
  const headerLabel = fileName ? `${fileName} · ${rangeText}` : rangeText;

  const handleSave = async () => {
    const encoded = encodeCommentTag(tag, body);
    if (!draft || !encoded || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(encoded);
      useDiffDraftStore.getState().finishNew(draftKey, rangeKey, draft);
    } finally {
      setSubmitting(false);
    }
  };

  const insertSuggestion = () => {
    const snippet = suggestedCode?.trim() || '';
    const block = `\n\`\`\`suggestion\n${snippet}\n\`\`\`\n`;
    setForm(draftKey, rangeKey, { tag, body: body ? body + block : block.trimStart() });
  };

  return (
    <div
      className="vs-composer"
      data-testid="comment-composer"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="vs-composer-top">
        <span className="vs-composer-loc">{headerLabel}</span>
        <div className="vs-composer-tags">
          {COMMENT_TAGS.map((tagOpt) => (
            <button
              key={tagOpt.key}
              type="button"
              className={`vs-tag-chip ${tag === tagOpt.key ? `active ${tagOpt.cls}` : ''}`}
              onClick={() =>
                setForm(draftKey, rangeKey, { body, tag: tag === tagOpt.key ? '' : tagOpt.key })
              }
              data-testid={`composer-tag-${tagOpt.key}`}
            >
              {t(tagOpt.labelKey)}
            </button>
          ))}
        </div>
      </div>

      <textarea
        placeholder={t('comments.composerPlaceholder')}
        value={body}
        onChange={(e) => setForm(draftKey, rangeKey, { tag, body: e.target.value })}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            void handleSave();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
        autoFocus
        data-testid="comment-textarea"
      />

      <div className="vs-composer-foot">
        <div className="vs-composer-foot-left">
          <span>{t('comments.backtickHint')}</span>
          {!isFileLevel && (
            <button
              type="button"
              className="vs-composer-link-btn"
              onClick={insertSuggestion}
              title={t('comments.insertSuggestionTitle')}
            >
              <Code2 size={11.5} />
              <span>{t('comments.insertSuggestion')}</span>
            </button>
          )}
        </div>

        <div className="vs-composer-btns">
          <button type="button" className="vs-btn-ghost" onClick={onCancel}>
            {t('comments.cancel')}
          </button>
          <button
            type="button"
            className="vs-btn-primary"
            disabled={submitting || !body.trim()}
            onClick={() => void handleSave()}
            data-testid="save-comment-btn"
          >
            {submitting ? t('comments.saving') : t('comments.addComment')}
          </button>
        </div>
      </div>
    </div>
  );
};
