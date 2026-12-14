import type React from 'react';
import { useState } from 'react';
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
  const { t } = useTranslation();
  const [savingGlobal, setSavingGlobal] = useState(false);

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
                  void onEditComment(c.id, encoded).then(() => onSetEditingId(null));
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
                onClick={async () => {
                  const encoded = encodeCommentTag(editTag, editBody);
                  if (!encoded) return;
                  await onEditComment(c.id, encoded);
                  onSetEditingId(null);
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
            {unsentFlag ? t('comments.unsentShort') : t('comments.sent')}
          </span>
        </div>

        <div className="vs-drawer-item-body">{renderInlineProse(parsed.text)}</div>

        <div className="vs-drawer-item-foot" onClick={(e) => e.stopPropagation()}>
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
      <div className="vs-drawer-body">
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

        {sortedComments.length === 0 && !globalComposerOpen && (
          <div className="vs-drawer-empty">{t('drawer.empty')}</div>
        )}

        {sortedComments.map(renderCommentItem)}
      </div>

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
    </>
  );
};
