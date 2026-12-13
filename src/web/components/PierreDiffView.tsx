import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  parsePatchFiles,
  type AnnotationSide,
  type DiffLineAnnotation,
  type FileContents,
  type FileDiffMetadata,
  type LineAnnotation,
  type SelectedLineRange,
} from '@pierre/diffs';
import {
  File as PierreFile,
  FileDiff as PierreFileDiff,
  type FileDiffOptions,
  type FileOptions,
} from '@pierre/diffs/react';
import type {
  CommentSide,
  DiffFileSummary,
  FocusedFileViewMode,
  ReviewComment,
  ThemeMode,
} from '../../shared/types.js';
import { buildDiffUnsafeCSS } from '../diffWorker.js';
import type { DiffDisplayOptions } from '../preferences.js';
import { CommentComposer, CommentThread } from './InlineCommentBox.js';

export interface DraftLineSelection {
  side: CommentSide;
  startLine: number;
  endLine: number;
  isFileLevel?: boolean;
}

interface AnnotationPayload {
  comments: ReviewComment[];
  composer?: DraftLineSelection;
}

interface PierreDiffViewProps {
  file: DiffFileSummary;
  viewMode: FocusedFileViewMode;
  theme: ThemeMode;
  diffOptions: DiffDisplayOptions;
  comments: ReviewComment[];
  fileCommentNonce: number;
  newFileText?: string | null;
  oldFileText?: string | null;
  loadingFileText?: boolean;
  onLoadBothSides: (
    file: DiffFileSummary,
  ) => Promise<{ oldText: string | null; newText: string | null }>;
  onCreateComment: (params: {
    side: CommentSide;
    startLine: number;
    endLine: number;
    codeSnippet: string;
    body: string;
  }) => Promise<void>;
  onEditComment: (commentId: string, body: string) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
  onCopyText?: (text: string) => void;
}

function toAnnotationSide(side: CommentSide): AnnotationSide {
  return side === 'old' ? 'deletions' : 'additions';
}

function fromAnnotationSide(side?: AnnotationSide): CommentSide {
  return side === 'deletions' ? 'old' : 'new';
}

function buildFallbackPatch(file: DiffFileSummary): string {
  if (file.rawPatch && file.rawPatch.trim()) {
    return file.rawPatch;
  }
  const hunks = file.hunks ?? [];
  const oldP = file.status === 'added' || file.status === 'untracked'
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

function extractLinesSnippet(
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
    for (
      let ln = sel.startLine;
      ln <= Math.min(sel.endLine, sel.startLine + 7);
      ln += 1
    ) {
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
  for (
    let ln = sel.startLine;
    ln <= Math.min(sel.endLine, sel.startLine + 7);
    ln += 1
  ) {
    const code = lineMap.get(ln);
    if (code !== undefined) {
      formatted.push(`${ln}: ${code}`);
      raw.push(code);
    }
  }
  return { formatted: formatted.join('\n'), raw: raw.join('\n') };
}

export const PierreDiffView: React.FC<PierreDiffViewProps> = ({
  file,
  viewMode,
  theme,
  diffOptions,
  comments,
  fileCommentNonce,
  newFileText,
  oldFileText,
  loadingFileText = false,
  onLoadBothSides,
  onCreateComment,
  onEditComment,
  onDeleteComment,
  onCopyText,
}) => {
  const [draftSelection, setDraftSelection] = useState<DraftLineSelection | null>(
    null,
  );
  const [lastSeenNonce, setLastSeenNonce] = useState(fileCommentNonce);

  useEffect(() => {
    if (fileCommentNonce > lastSeenNonce) {
      setLastSeenNonce(fileCommentNonce);
      setDraftSelection({
        side: 'new',
        startLine: 0,
        endLine: 0,
        isFileLevel: true,
      });
    }
  }, [fileCommentNonce, lastSeenNonce]);

  const parsedFileDiff = useMemo<FileDiffMetadata | null>(() => {
    const patchText = buildFallbackPatch(file);
    if (!patchText.trim()) return null;
    try {
      const patches = parsePatchFiles(patchText, {
        cacheKeyPrefix: `${file.id}:${file.fingerprint}`,
      });
      const meta = patches[0]?.files[0] ?? null;
      return meta;
    } catch {
      return null;
    }
  }, [file.id, file.fingerprint, file.rawPatch, file.hunks]);

  const unsafeCSS = useMemo(
    () =>
      buildDiffUnsafeCSS({
        theme,
        bgIntensity: diffOptions.bgIntensity,
        tabSize: diffOptions.tabSize,
      }),
    [theme, diffOptions.bgIntensity, diffOptions.tabSize],
  );

  const handleRangeCommit = useCallback((range: SelectedLineRange | null) => {
    if (!range) return;
    const startLine = Math.min(range.start, range.end);
    const endLine = Math.max(range.start, range.end);
    if (startLine <= 0) return;
    const side = fromAnnotationSide(range.endSide ?? range.side);
    setDraftSelection({
      side,
      startLine,
      endLine,
      isFileLevel: false,
    });
  }, []);

  const loadDiffFiles = useCallback(async () => {
    const { oldText, newText } = await onLoadBothSides(file);
    if (file.status === 'renamed' && file.additions === 0 && file.deletions === 0) {
      return {
        oldFile: null,
        newFile: {
          name: file.path,
          contents: newText ?? '',
          cacheKey: `${file.id}:new:${file.fingerprint}`,
        },
      };
    }
    return {
      oldFile: {
        name: file.oldPath || file.path,
        contents: oldText ?? '',
        cacheKey: `${file.id}:old:${file.fingerprint}`,
      },
      newFile: {
        name: file.path,
        contents: newText ?? '',
        cacheKey: `${file.id}:new:${file.fingerprint}`,
      },
    };
  }, [file, onLoadBothSides]);

  const diffComponentOptions = useMemo<FileDiffOptions<AnnotationPayload, undefined>>(
    () => ({
      theme: { dark: 'pierre-dark', light: 'pierre-light' },
      themeType: theme,
      diffStyle: diffOptions.diffStyle,
      diffIndicators: diffOptions.diffIndicators,
      lineDiffType: diffOptions.lineDiffType,
      overflow: diffOptions.overflow,
      disableLineNumbers: !diffOptions.showLineNumbers,
      disableBackground: diffOptions.bgIntensity === 'off',
      disableFileHeader: true,
      expandUnchanged: diffOptions.expandUnchanged,
      hunkSeparators: 'line-info',
      expansionLineCount: 25,
      lineHoverHighlight: 'both',
      enableGutterUtility: true,
      enableLineSelection: true,
      onGutterUtilityClick: handleRangeCommit,
      onLineSelectionEnd: handleRangeCommit,
      loadDiffFiles,
      unsafeCSS,
    }),
    [theme, diffOptions, handleRangeCommit, loadDiffFiles, unsafeCSS],
  );

  const fileComponentOptions = useMemo<FileOptions<AnnotationPayload, undefined>>(
    () => ({
      theme: { dark: 'pierre-dark', light: 'pierre-light' },
      themeType: theme,
      overflow: diffOptions.overflow,
      disableLineNumbers: !diffOptions.showLineNumbers,
      disableFileHeader: true,
      lineHoverHighlight: 'both',
      enableGutterUtility: true,
      enableLineSelection: true,
      onGutterUtilityClick: (range) => {
        const startLine = Math.min(range.start, range.end);
        const endLine = Math.max(range.start, range.end);
        if (startLine <= 0) return;
        setDraftSelection({
          side: viewMode === 'original' ? 'old' : 'new',
          startLine,
          endLine,
          isFileLevel: false,
        });
      },
      onLineSelectionEnd: (range) => {
        if (!range) return;
        const startLine = Math.min(range.start, range.end);
        const endLine = Math.max(range.start, range.end);
        if (startLine <= 0) return;
        setDraftSelection({
          side: viewMode === 'original' ? 'old' : 'new',
          startLine,
          endLine,
          isFileLevel: false,
        });
      },
      unsafeCSS,
    }),
    [theme, diffOptions.overflow, diffOptions.showLineNumbers, viewMode, unsafeCSS],
  );

  // Build column-scoped DiffLineAnnotations (saved comments + active composer)
  const diffAnnotations = useMemo<DiffLineAnnotation<AnnotationPayload>[]>(() => {
    const grouped = new Map<string, DiffLineAnnotation<AnnotationPayload>>();

    const ensureSlot = (side: AnnotationSide, lineNumber: number) => {
      const key = `${side}:${lineNumber}`;
      let slot = grouped.get(key);
      if (!slot) {
        slot = {
          side,
          lineNumber,
          metadata: { comments: [] },
        };
        grouped.set(key, slot);
      }
      return slot;
    };

    for (const c of comments) {
      const isFileLevel = c.startLine === 0 && c.endLine === 0;
      const side: AnnotationSide = isFileLevel ? 'additions' : toAnnotationSide(c.side);
      const lineNumber = isFileLevel ? 0 : c.endLine;
      ensureSlot(side, lineNumber).metadata.comments.push(c);
    }

    if (draftSelection) {
      const side: AnnotationSide = draftSelection.isFileLevel
        ? 'additions'
        : toAnnotationSide(draftSelection.side);
      const lineNumber = draftSelection.isFileLevel ? 0 : draftSelection.endLine;
      ensureSlot(side, lineNumber).metadata.composer = draftSelection;
    }

    return Array.from(grouped.values());
  }, [comments, draftSelection]);

  // Build single-file LineAnnotations for Current / Original tabs
  const singleFileAnnotations = useMemo<LineAnnotation<AnnotationPayload>[]>(() => {
    const targetSide: CommentSide = viewMode === 'original' ? 'old' : 'new';
    const grouped = new Map<number, LineAnnotation<AnnotationPayload>>();

    const ensureSlot = (lineNumber: number) => {
      let slot = grouped.get(lineNumber);
      if (!slot) {
        slot = { lineNumber, metadata: { comments: [] } };
        grouped.set(lineNumber, slot);
      }
      return slot;
    };

    for (const c of comments) {
      const isFileLevel = c.startLine === 0 && c.endLine === 0;
      if (!isFileLevel && c.side !== targetSide) continue;
      ensureSlot(isFileLevel ? 0 : c.endLine).metadata.comments.push(c);
    }

    if (draftSelection && (draftSelection.isFileLevel || draftSelection.side === targetSide)) {
      ensureSlot(
        draftSelection.isFileLevel ? 0 : draftSelection.endLine,
      ).metadata.composer = draftSelection;
    }

    return Array.from(grouped.values());
  }, [comments, draftSelection, viewMode]);

  const selectedLinesProp = useMemo<SelectedLineRange | null>(() => {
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
  }, [draftSelection]);

  const renderAnnotationSlot = useCallback(
    (payload: AnnotationPayload) => {
      const snippetInfo = payload.composer
        ? extractLinesSnippet(file, payload.composer, newFileText, oldFileText)
        : null;

      return (
        <div className="pierre-annotation-slot">
          {payload.comments.length > 0 && (
            <CommentThread
              comments={payload.comments}
              onEdit={onEditComment}
              onDelete={onDeleteComment}
              onCopy={onCopyText}
            />
          )}
          {payload.composer && (
            <CommentComposer
              side={payload.composer.side}
              startLine={payload.composer.startLine}
              endLine={payload.composer.endLine}
              isFileLevel={payload.composer.isFileLevel}
              suggestedCode={snippetInfo?.raw}
              onCancel={() => setDraftSelection(null)}
              onSubmit={async (body) => {
                const sel = payload.composer!;
                await onCreateComment({
                  side: sel.side,
                  startLine: sel.startLine,
                  endLine: sel.endLine,
                  codeSnippet: snippetInfo?.formatted ?? '',
                  body,
                });
                setDraftSelection(null);
              }}
            />
          )}
        </div>
      );
    },
    [
      file,
      newFileText,
      oldFileText,
      onCreateComment,
      onDeleteComment,
      onEditComment,
      onCopyText,
    ],
  );

  // Render Current or Original full-file view
  if (viewMode === 'current' || viewMode === 'original') {
    const text = viewMode === 'current' ? newFileText : oldFileText;
    if (loadingFileText && text == null) {
      return (
        <div className="diff-placeholder">
          <span>正在加载{viewMode === 'current' ? '当前' : '基线'}完整文件内容...</span>
        </div>
      );
    }
    if (!text) {
      return (
        <div className="diff-placeholder">
          <span>
            {viewMode === 'current'
              ? '当前版本无文本内容（文件已删除或为空）'
              : '基线版本无文本内容（新增文件或为空）'}
          </span>
        </div>
      );
    }

    const fileContents: FileContents = {
      name: viewMode === 'original' ? file.oldPath || file.path : file.path,
      contents: text,
      cacheKey: `${file.id}:${viewMode}:${file.fingerprint}`,
    };

    return (
      <div className="pierre-diff-host" data-testid={`pierre-file-${viewMode}-${file.id}`}>
        <PierreFile<AnnotationPayload>
          file={fileContents}
          options={fileComponentOptions}
          lineAnnotations={singleFileAnnotations}
          selectedLines={selectedLinesProp}
          renderAnnotation={(ann) => renderAnnotationSlot(ann.metadata)}
        />
      </div>
    );
  }

  // Render Diff view
  if (!parsedFileDiff || parsedFileDiff.hunks.length === 0) {
    return (
      <div className="diff-placeholder">
        <span>仅文件模式变更、纯重命名或空差异</span>
      </div>
    );
  }

  return (
    <div
      className="pierre-diff-host"
      data-testid={`pierre-diff-${file.id}`}
      data-view-mode={diffOptions.diffStyle}
    >
      <PierreFileDiff<AnnotationPayload>
        fileDiff={parsedFileDiff}
        options={diffComponentOptions}
        lineAnnotations={diffAnnotations}
        selectedLines={selectedLinesProp}
        renderAnnotation={(ann) => renderAnnotationSlot(ann.metadata)}
      />
    </div>
  );
};
