import type {
  AnnotationSide,
  DiffLineAnnotation,
  LineAnnotation,
  SelectedLineRange,
} from '@pierre/diffs';
import type {
  CommentSide,
  DiffFileSummary,
  FocusedFileViewMode,
  ReviewComment,
} from '../../../shared/types.js';
import type { AnnotationPayload, DraftLineSelection } from './types.js';

export function toAnnotationSide(side: CommentSide): AnnotationSide {
  return side === 'old' ? 'deletions' : 'additions';
}

export function fromAnnotationSide(side?: AnnotationSide): CommentSide {
  return side === 'deletions' ? 'old' : 'new';
}

export function buildFallbackPatch(file: DiffFileSummary): string {
  if (file.rawPatch && file.rawPatch.trim()) {
    return file.rawPatch;
  }
  const hunks = file.hunks ?? [];
  const oldP =
    file.status === 'added' || file.status === 'untracked'
      ? '/dev/null'
      : `a/${file.oldPath || file.path}`;
  const newP = file.status === 'deleted' ? '/dev/null' : `b/${file.path}`;
  const lines: string[] = [
    `diff --git a/${file.oldPath || file.path} b/${file.path}`,
    `--- ${oldP}`,
    `+++ ${newP}`,
  ];
  for (const h of hunks) {
    lines.push(h.header);
    for (const l of h.lines) {
      const prefix = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
      lines.push(`${prefix}${l.content}`);
    }
  }
  return lines.join('\n');
}

export function extractLinesSnippet(
  file: DiffFileSummary,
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

  const lineMap = new Map<number, string>();
  for (const h of file.hunks ?? []) {
    for (const l of h.lines) {
      if (sel.side === 'old' && l.oldLine !== null) {
        lineMap.set(l.oldLine, l.content);
      } else if (sel.side === 'new' && l.newLine !== null) {
        lineMap.set(l.newLine, l.content);
      }
    }
  }

  const formatted: string[] = [];
  const raw: string[] = [];
  for (let ln = sel.startLine; ln <= Math.min(sel.endLine, sel.startLine + 7); ln += 1) {
    const code = lineMap.get(ln);
    if (code !== undefined) {
      formatted.push(`${ln}: ${code}`);
      raw.push(code);
    }
  }
  return { formatted: formatted.join('\n'), raw: raw.join('\n') };
}

export function buildLineToneMap(file: DiffFileSummary): Map<string, 'add' | 'del' | 'context'> {
  const map = new Map<string, 'add' | 'del' | 'context'>();
  for (const h of file.hunks ?? []) {
    for (const l of h.lines) {
      if (l.oldLine !== null) {
        map.set(`old:${l.oldLine}`, l.type === 'del' ? 'del' : 'context');
      }
      if (l.newLine !== null) {
        map.set(`new:${l.newLine}`, l.type === 'add' ? 'add' : 'context');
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
