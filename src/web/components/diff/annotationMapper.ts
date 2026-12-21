import type {
  AnnotationSide,
  DiffLineAnnotation,
  FileDiffMetadata,
  LineAnnotation,
  SelectedLineRange,
} from '@pierre/diffs';
import type { CommentSide, FocusedFileViewMode, ReviewComment } from '../../../shared/types.js';
import type { AnnotationPayload, DraftLineSelection } from './types.js';

export function toAnnotationSide(side: CommentSide): AnnotationSide {
  return side === 'old' ? 'deletions' : 'additions';
}

export function fromAnnotationSide(side?: AnnotationSide): CommentSide {
  return side === 'deletions' ? 'old' : 'new';
}

function* patchLines(diff: FileDiffMetadata, side: CommentSide) {
  const old = side === 'old';
  const lines = old ? diff.deletionLines : diff.additionLines;
  for (const hunk of diff.hunks) {
    let number = old ? hunk.deletionStart : hunk.additionStart;
    for (const block of hunk.hunkContent) {
      const index = old ? block.deletionLineIndex : block.additionLineIndex;
      const size = block.type === 'context' ? block.lines : old ? block.deletions : block.additions;
      const tone: 'context' | 'del' | 'add' =
        block.type === 'context' ? 'context' : old ? 'del' : 'add';
      for (let i = 0; i < size; i += 1) {
        yield { number: number++, tone, text: lines[index + i]?.replace(/\r?\n$/, '') };
      }
    }
  }
}

export function extractLinesSnippet(
  diff: FileDiffMetadata | null,
  sel: DraftLineSelection,
  newFileText?: string | null,
  oldFileText?: string | null,
): { formatted: string; raw: string } {
  if (sel.isFileLevel || sel.startLine <= 0) {
    return { formatted: '', raw: '' };
  }

  const fullText = sel.side === 'old' ? oldFileText : newFileText;
  if (fullText) {
    const split = fullText.replace(/\r\n/g, '\n').split('\n');
    const formatted: string[] = [];
    const raw: string[] = [];
    for (let ln = sel.startLine; ln <= Math.min(sel.endLine, sel.startLine + 7); ln += 1) {
      const code = split[ln - 1];
      if (code !== undefined) {
        formatted.push(`${ln}: ${code}`);
        raw.push(code);
      }
    }
    if (formatted.length > 0) {
      return { formatted: formatted.join('\n'), raw: raw.join('\n') };
    }
  }

  const formatted: string[] = [];
  const raw: string[] = [];
  if (diff) {
    for (const { number, text } of patchLines(diff, sel.side)) {
      if (number > Math.min(sel.endLine, sel.startLine + 7)) break;
      if (number >= sel.startLine && text !== undefined) {
        formatted.push(`${number}: ${text}`);
        raw.push(text);
      }
    }
  }
  return { formatted: formatted.join('\n'), raw: raw.join('\n') };
}

export function buildLineToneMap(
  diff: FileDiffMetadata | null,
): Map<string, 'add' | 'del' | 'context'> {
  const map = new Map<string, 'add' | 'del' | 'context'>();
  if (diff) {
    for (const side of ['old', 'new'] as const) {
      for (const { number, tone } of patchLines(diff, side)) {
        map.set(`${side}:${number}`, tone);
      }
    }
  }
  return map;
}

export function buildDiffAnnotations(params: {
  lineComments: ReviewComment[];
  draftSelection: DraftLineSelection | null;
  lineToneMap: Map<string, 'add' | 'del' | 'context'>;
}): DiffLineAnnotation<AnnotationPayload>[] {
  const { lineComments, draftSelection, lineToneMap } = params;
  const grouped = new Map<string, DiffLineAnnotation<AnnotationPayload>>();

  const resolveTone = (
    side: CommentSide,
    lineNumber: number,
    hasComposer: boolean,
  ): 'add' | 'del' | 'sel' => {
    if (hasComposer) return 'sel';
    const lt = lineToneMap.get(`${side}:${lineNumber}`);
    if (lt === 'add') return 'add';
    if (lt === 'del') return 'del';
    return 'sel';
  };

  const ensureSlot = (side: CommentSide, lineNumber: number) => {
    const annSide = toAnnotationSide(side);
    const key = `${annSide}:${lineNumber}`;
    let slot = grouped.get(key);
    if (!slot) {
      slot = {
        side: annSide,
        lineNumber,
        metadata: {
          comments: [],
          tone: resolveTone(side, lineNumber, false),
        },
      };
      grouped.set(key, slot);
    }
    return slot;
  };

  for (const c of lineComments) {
    ensureSlot(c.side, c.endLine).metadata.comments.push(c);
  }

  if (draftSelection && !draftSelection.isFileLevel && draftSelection.endLine > 0) {
    const slot = ensureSlot(draftSelection.side, draftSelection.endLine);
    slot.metadata.composer = draftSelection;
    slot.metadata.tone = 'sel';
  }

  return Array.from(grouped.values());
}

export function buildSingleFileAnnotations(params: {
  lineComments: ReviewComment[];
  draftSelection: DraftLineSelection | null;
  viewMode: FocusedFileViewMode;
}): LineAnnotation<AnnotationPayload>[] {
  const { lineComments, draftSelection, viewMode } = params;
  const targetSide: CommentSide = viewMode === 'original' ? 'old' : 'new';
  const grouped = new Map<number, LineAnnotation<AnnotationPayload>>();

  const ensureSlot = (lineNumber: number) => {
    let slot = grouped.get(lineNumber);
    if (!slot) {
      slot = { lineNumber, metadata: { comments: [], tone: 'sel' } };
      grouped.set(lineNumber, slot);
    }
    return slot;
  };

  for (const c of lineComments) {
    if (c.side !== targetSide) continue;
    ensureSlot(c.endLine).metadata.comments.push(c);
  }

  if (
    draftSelection &&
    !draftSelection.isFileLevel &&
    draftSelection.endLine > 0 &&
    draftSelection.side === targetSide
  ) {
    ensureSlot(draftSelection.endLine).metadata.composer = draftSelection;
  }

  return Array.from(grouped.values());
}

export function toSelectedLineRange(
  draftSelection: DraftLineSelection | null,
): SelectedLineRange | null {
  if (!draftSelection || draftSelection.isFileLevel || draftSelection.startLine <= 0) {
    return null;
  }
  const side = toAnnotationSide(draftSelection.side);
  return {
    start: draftSelection.startLine,
    end: draftSelection.endLine,
    side,
    endSide: side,
  };
}
