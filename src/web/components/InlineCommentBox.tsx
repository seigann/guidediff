import React, { useState } from 'react';
import { Check, Code2, Copy, Pencil, Trash2, X } from 'lucide-react';
import {
  isCommentUnsent,
  isFileLevelComment,
} from '../../shared/commentFormat.js';
import type { CommentSide, ReviewComment } from '../../shared/types.js';

interface CommentThreadProps {
  comments: ReviewComment[];
  onEdit: (commentId: string, body: string) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
  onCopy?: (text: string) => void;
}

export const CommentThread: React.FC<CommentThreadProps> = ({
  comments,
  onEdit,
  onDelete,
  onCopy,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [saving, setSaving] = useState(false);

  const startEdit = (c: ReviewComment) => {
    setEditingId(c.id);
    setEditBody(c.body);
  };

  const submitEdit = async (id: string) => {
    if (!editBody.trim()) return;
    setSaving(true);
    try {
      await onEdit(id, editBody.trim());
      setEditingId(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="inline-thread-stack">
      {comments.map((c) => {
        const unsent = isCommentUnsent(c);
        const fileScoped = isFileLevelComment(c);
        const lineLabel = fileScoped
          ? '文件级备注'
          : c.startLine === c.endLine
            ? `L${c.startLine}`
            : `L${c.startLine}–L${c.endLine}`;
        const sideLabel = !fileScoped && c.side === 'old' ? ' (old)' : '';
        const isEditing = editingId === c.id;

        return (
          <div
            key={c.id}
            className="inline-comment-card"
            data-testid={`comment-card-${c.id}`}
          >
            <div className="inline-comment-meta">
              <div className="inline-comment-meta-left">
                <span className="inline-comment-loc">
                  {lineLabel}
                  {sideLabel}
                </span>
                {unsent ? (
                  <span className="chip-accent">待发送</span>
                ) : (
                  <span className="chip-success">
                    <Check size={10} />
                    已发送{c.sentTo ? ` → ${c.sentTo}` : ''}
                  </span>
                )}
              </div>

              <div className="inline-comment-actions">
                {!isEditing && (
                  <button
                    type="button"
                    className="micro-icon-btn"
                    onClick={() => startEdit(c)}
                    title="编辑备注"
                  >
                    <Pencil size={12} />
                  </button>
                )}
                {onCopy && (
                  <button
                    type="button"
                    className="micro-icon-btn"
                    onClick={() => onCopy(c.body)}
                    title="复制内容"
                  >
                    <Copy size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className="micro-icon-btn danger"
                  onClick={() => onDelete(c.id)}
                  title="删除备注"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>

            {isEditing ? (
              <div className="inline-edit-wrap">
                <textarea
                  className="composer-textarea"
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      submitEdit(c.id);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setEditingId(null);
                    }
                  }}
                  autoFocus
                />
                <div className="composer-footer-right">
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => setEditingId(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    disabled={saving || !editBody.trim()}
                    onClick={() => submitEdit(c.id)}
                  >
                    保存
                  </button>
                </div>
              </div>
            ) : (
              <div className="inline-comment-body">{c.body}</div>
            )}
          </div>
        );
      })}
    </div>
  );
};

interface CommentComposerProps {
  side: CommentSide;
  startLine: number;
  endLine: number;
  isFileLevel?: boolean;
  suggestedCode?: string;
  onCancel: () => void;
  onSubmit: (body: string) => Promise<void>;
}

export const CommentComposer: React.FC<CommentComposerProps> = ({
  side,
  startLine,
  endLine,
  isFileLevel = false,
  suggestedCode,
  onCancel,
  onSubmit,
}) => {
  const [body, setBody] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const headerLabel = isFileLevel
    ? '文件级备注'
    : startLine === endLine
      ? `Line ${startLine}${side === 'old' ? ' (old)' : ''}`
      : `Lines ${startLine}–${endLine}${side === 'old' ? ' (old)' : ''}`;

  const handleSave = async () => {
    if (!body.trim() || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(body.trim());
      setBody('');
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
      className="floating-composer"
      data-testid="comment-composer"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="composer-header">
        <span className="composer-title">{headerLabel}</span>
        <button
          type="button"
          className="micro-icon-btn"
          onClick={onCancel}
          title="取消 (Esc)"
          aria-label="取消"
        >
          <X size={13} />
        </button>
      </div>

      <textarea
        className="composer-textarea"
        placeholder="输入评审意见、问题或修改建议..."
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            handleSave();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
        autoFocus
        data-testid="comment-textarea"
      />

      <div className="composer-footer">
        <button
          type="button"
          className="composer-link-btn"
          onClick={insertSuggestion}
          title="插入建议修改代码块"
        >
          <Code2 size={12} />
          <span>+ 建议代码</span>
        </button>

        <div className="composer-footer-right">
          <span className="composer-hint">Mod+Enter</span>
          <button
            type="button"
            className="btn btn-primary btn-xs"
            disabled={submitting || !body.trim()}
            onClick={handleSave}
            data-testid="save-comment-btn"
          >
            {submitting ? '保存中...' : 'Add Comment'}
          </button>
        </div>
      </div>
    </div>
  );
};
