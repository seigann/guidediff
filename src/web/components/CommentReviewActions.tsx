import { useTranslation } from 'react-i18next';
import type { ReviewComment } from '../../shared/types.js';
import { useReviewStore } from '../store/reviewStore.js';

export function CommentReviewActions({
  comment,
  expanded,
}: {
  comment: ReviewComment;
  expanded: boolean;
}) {
  const { t } = useTranslation();
  const change = useReviewStore((state) => state.changeComment);
  return (
    <>
      {expanded && (
        <>
          <button
            type="button"
            className="vs-cmt-op-btn"
            onClick={() => void change(comment, 'acknowledge-change')}
          >
            {t('comments.keepTracking')}
          </button>
          <button
            type="button"
            className="vs-cmt-op-btn"
            onClick={() => void change(comment, 'mark-unsent')}
          >
            {t('comments.markUnsent')}
          </button>
        </>
      )}
      <button
        type="button"
        className="vs-cmt-op-btn"
        onClick={() => void change(comment, 'resolve')}
      >
        {t('comments.confirmArchive')}
      </button>
    </>
  );
}
