import type { CommentSide, ReviewComment } from '../../../shared/types.js';

export interface DraftLineSelection {
  side: CommentSide;
  startLine: number;
  endLine: number;
  isFileLevel?: boolean;
}

export interface FlashLineTarget {
  fileId: string;
  side: CommentSide;
  line: number;
  search?: {
    kind: 'change-addition' | 'change-deletion' | 'context' | 'context-expanded';
    start: number;
    end: number;
    view: 'diff' | 'current' | 'original';
    source: 'file' | 'workspace';
  };
  nonce: number;
}

export interface AnnotationPayload {
  comments: ReviewComment[];
  composer?: DraftLineSelection;
  tone: 'add' | 'del' | 'sel';
}

export interface ContextMenuState {
  x: number;
  y: number;
  side: CommentSide;
  startLine: number;
  endLine: number;
  selectedText: string;
  hasSelection: boolean;
}
