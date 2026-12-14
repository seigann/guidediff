import React, { useState } from 'react';
import { Code2 } from 'lucide-react';
import {
  isCommentUnsent,
  isFileLevelComment,
} from '../../shared/commentFormat.js';
import type { CommentSide, ReviewComment } from '../../shared/types.js';
import {
  COMMENT_TAGS,
  encodeCommentTag,
  getCommentTagMeta,
  parseCommentTag,
  type CommentIntentTag,
} from '../commentTags.js';
import { renderInlineProse } from './SafeGuideProse.js';

export interface HoveredCommentRange {
  side: CommentSide;
  startLine: number;
  endLine: number;
}

interface CommentThreadProps {
  comments: ReviewComment[];
  fileName?: string;
  onEdit: (commentId: string, body: string) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
  onCopy?: (text: string) => void;
  onHoverRange?: (range: HoveredCommentRange | null) => void;
}

export const CommentThread: React.FC<CommentThreadProps> = ({
  comments,
  fileName,
  onEdit,
  onDelete,
  onCopy,
  onHoverRange,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTag, setEditTag] = useState<CommentIntentTag>('');
  const [editBody, setEditBody] = useState('');
  const [saving, setSaving] = useState(false);

  const startEdit = (c: ReviewComment) => {
    const parsed = parseCommentTag(c.body);
    setEditingId(c.id);
    setEditTag(parsed.tag);
    setEditBody(parsed.text);
  };

  const submitEdit = async (id: string) => {
    const encoded = encodeCommentTag(editTag, editBody);
    if (!encoded) return;
    setSaving(true);
    try {
      await onEdit(id, encoded);
      setEditingId(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="vs-inline-thread-stack">
      {comments.map((c) => {
        const unsent = isCommentUnsent(c);
        const fileScoped = isFileLevelComment(c);
        const lineLabel = fileScoped
          ? '文件级'
          : c.startLine === c.endLine
            ? `L${c.startLine}`
            : `L${c.startLine}–L${c.endLine}`;
        const sideLabel = !fileScoped && c.side === 'old' ? ' · 旧代码' : '';
        const isEditing = editingId === c.id;
        const parsed = parseCommentTag(c.body);
        const tagMeta = getCommentTagMeta(parsed.tag);

        if (isEditing) {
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
                  {COMMENT_TAGS.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      className={`vs-tag-chip ${editTag === t.key ? `active ${t.cls}` : ''}`}
                      onClick={() =>
                        setEditTag((prev) => (prev === t.key ? '' : t.key))
                      }
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <textarea
                value={editBody}
                onChange={(e) => setEditBody(e.target.value)}
                placeholder="修改批注内容..."
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void submitEdit(c.id);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditingId(null);
                  }
                }}
                autoFocus
              />

              <div className="vs-composer-foot">
                <span>支持反引号标出代码标识符</span>
                <div className="vs-composer-btns">
                  <button
                    type="button"
                    className="vs-btn-ghost"
                    onClick={() => setEditingId(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="vs-btn-primary"
                    disabled={saving || !editBody.trim()}
                    onClick={() => void submitEdit(c.id)}
                  >
                    {saving ? '保存中...' : '更新批注'}
                  </button>
                </div>
              </div>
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
              我
            </div>
            <div className="vs-cmt-main">
              <div className="vs-cmt-head">
                <span className="vs-cmt-meta">
                  <span className="vs-cmt-author">审阅批注</span>
                  <span className="vs-cmt-loc">
                    {lineLabel}
                    {sideLabel}
                  </span>
                  {tagMeta && (
                    <span className={`vs-cmt-tag ${tagMeta.cls}`}>
                      {tagMeta.label}
                    </span>
                  )}
                </span>
                <span
                  className={`vs-cmt-state ${!unsent ? 'sent' : ''}`}
                  title={!unsent && c.sentTo ? `已发送至 ${c.sentTo}` : undefined}
                >
                  {unsent ? '待发送' : '已发送'}
                </span>
              </div>

              <div className="vs-cmt-body">{renderInlineProse(parsed.text)}</div>

              <div className="vs-cmt-foot">
                <button
                  type="button"
                  className="vs-cmt-op-btn"
                  onClick={() => startEdit(c)}
                >
                  编辑
                </button>
                {onCopy && (
                  <button
                    type="button"
                    className="vs-cmt-op-btn"
                    onClick={() => onCopy(c.body)}
                  >
                    复制
                  </button>
                )}
                <button
                  type="button"
                  className="vs-cmt-op-btn danger"
                  onClick={() => void onDelete(c.id)}
                >
                  删除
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
  side,
  startLine,
  endLine,
  isFileLevel = false,
  suggestedCode,
  onCancel,
  onSubmit,
}) => {
  const [tag, setTag] = useState<CommentIntentTag>('');
  const [body, setBody] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const rangeText = isFileLevel
    ? '文件级批注'
    : startLine === endLine
      ? `L${startLine}${side === 'old' ? ' · 旧代码' : ''}`
      : `L${startLine}–L${endLine}${side === 'old' ? ' · 旧代码' : ''}`;
  const headerLabel = fileName ? `${fileName} · ${rangeText}` : rangeText;

  const handleSave = async () => {
    const encoded = encodeCommentTag(tag, body);
    if (!encoded || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(encoded);
      setBody('');
      setTag('');
    } finally {
      setSubmitting(false);
    }
  };

  const insertSuggestion = () => {
    const snippet = suggestedCode?.trim() || '';
    const block = `\n\`\`\`suggestion\n${snippet}\n\`\`\`\n`;
    setBody((prev) => (prev ? `${prev}${block}` : block.trimStart()));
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
          {COMMENT_TAGS.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`vs-tag-chip ${tag === t.key ? `active ${t.cls}` : ''}`}
              onClick={() => setTag((prev) => (prev === t.key ? '' : t.key))}
              data-testid={`composer-tag-${t.key}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <textarea
        placeholder="写下你的批注或修改建议..."
        value={body}
        onChange={(e) => setBody(e.target.value)}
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
          <span>支持反引号标出代码标识符</span>
          {!isFileLevel && (
            <button
              type="button"
              className="vs-composer-link-btn"
              onClick={insertSuggestion}
              title="插入建议修改代码块"
            >
              <Code2 size={11.5} />
              <span>+ 建议代码</span>
            </button>
          )}
        </div>

        <div className="vs-composer-btns">
          <button type="button" className="vs-btn-ghost" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="vs-btn-primary"
            disabled={submitting || !body.trim()}
            onClick={() => void handleSave()}
            data-testid="save-comment-btn"
          >
            {submitting ? '保存中...' : '添加批注'}
          </button>
        </div>
      </div>
    </div>
  );
};
