import type React from 'react';
import { useCallback, useEffect } from 'react';
import { formatReviewNotes } from '../../shared/commentFormat.js';
import type { DiffFileSummary, ReviewComment } from '../../shared/types.js';
import { useReviewStore } from '../store/reviewStore.js';

interface UseKeyboardShortcutsOptions {
  orderedVisibleFiles: DiffFileSummary[];
  fileById: Map<string, DiffFileSummary>;
  unsentComments: ReviewComment[];
  autoMarkViewed: boolean;
  canvasContainerRef: React.RefObject<HTMLElement | null>;
  onToggleCollapse: (id: string) => void;
  onOpenSearch: (focused: boolean) => void;
  onCloseFind: () => void;
  onCopyText: (text: string) => void;
}

export function useKeyboardShortcuts({
  orderedVisibleFiles,
  fileById,
  unsentComments,
  autoMarkViewed,
  canvasContainerRef,
  onOpenSearch,
  onCloseFind,
  onCopyText,
  onToggleCollapse,
}: UseKeyboardShortcutsOptions): void {
  const handleNavigateHunk = useCallback(
    (direction: 1 | -1) => {
      const scopeRoot = canvasContainerRef.current ?? document;
      const hosts = Array.from(scopeRoot.querySelectorAll('diffs-container'));
      const targets: HTMLElement[] = [];
      for (const host of hosts) {
        const sr = host.shadowRoot;
        if (!sr) continue;
        const lines = sr.querySelectorAll<HTMLElement>(
          '[data-line-type="change-addition"][data-line], [data-line-type="change-deletion"][data-line]',
        );
        let prevIdx = -10;
        for (const el of lines) {
          const raw = Number.parseInt(el.getAttribute('data-line') || '0', 10);
          if (Math.abs(raw - prevIdx) > 2) {
            targets.push(el);
          }
          prevIdx = raw;
        }
      }
      if (targets.length === 0) return;
      const viewportMid = 120;
      let chosen: HTMLElement | undefined;
      if (direction > 0) {
        chosen = targets.find((el) => el.getBoundingClientRect().top > viewportMid + 12);
        if (!chosen) chosen = targets[0];
      } else {
        for (let i = targets.length - 1; i >= 0; i -= 1) {
          if (targets[i].getBoundingClientRect().top < viewportMid - 12) {
            chosen = targets[i];
            break;
          }
        }
        if (!chosen) chosen = targets[targets.length - 1];
      }
      chosen?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    [canvasContainerRef],
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const state = useReviewStore.getState();
      const preview = state.commitPreview;
      const focusedId = preview ? preview.focusedFileId : state.focusedFileId;
      const activeId = preview ? preview.activeFileId : state.activeFileId;
      const mod = e.metaKey || e.ctrlKey;
      const keyLower = e.key.toLowerCase();

      if (mod && !e.altKey) {
        if (keyLower === 'f') {
          e.preventDefault();
          onOpenSearch(!e.shiftKey && (Boolean(preview) || focusedId !== null));
          return;
        }
        if (keyLower === 'p') {
          e.preventDefault();
          state.toggleQuickOpen();
          return;
        }
        if (keyLower === 'b') {
          e.preventDefault();
          state.toggleSidebar();
          return;
        }
        if (e.key === '.') {
          e.preventDefault();
          state.toggleRightDrawer();
          return;
        }
        if (e.shiftKey && keyLower === 'y') {
          if (state.review && unsentComments.length > 0) {
            e.preventDefault();
            const text = formatReviewNotes(unsentComments, {
              isMultiRepo: state.review.workspace.mode === 'multi-repo',
              workspaceName: state.review.workspace.displayName,
            });
            onCopyText(text);
          }
          return;
        }
      }

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (mod || e.altKey) return;

      if (e.key === 'Escape') {
        if (state.quickOpenOpen) state.setQuickOpenOpen(false);
        else if (focusedId) onCloseFind();
        return;
      }

      const navigateFile = (delta: 1 | -1) => {
        if (orderedVisibleFiles.length === 0) return;
        const currentId = focusedId ?? activeId;
        const curIdx = orderedVisibleFiles.findIndex((f) => f.id === currentId);
        const nextIdx =
          delta > 0
            ? curIdx < 0
              ? 0
              : Math.min(orderedVisibleFiles.length - 1, curIdx + 1)
            : curIdx <= 0
              ? 0
              : curIdx - 1;
        const nextFile = orderedVisibleFiles[nextIdx];
        if (!nextFile) return;
        if (preview) {
          state.selectCommitFile(nextFile.id, focusedId !== null);
        } else if (focusedId === null) {
          state.scrollToFileInCurrentStream(nextFile.id, autoMarkViewed);
        } else {
          state.openFocusedTab(nextFile.id, autoMarkViewed);
        }
      };

      if (e.key === 'j' || e.key === ']') {
        e.preventDefault();
        navigateFile(1);
      } else if (e.key === 'k' || e.key === '[') {
        e.preventDefault();
        navigateFile(-1);
      } else if (e.key === 'n') {
        e.preventDefault();
        handleNavigateHunk(1);
      } else if (e.key === 'N') {
        e.preventDefault();
        handleNavigateHunk(-1);
      } else if (e.key === 'v' && !preview) {
        const curId = state.focusedFileId ?? state.activeFileId;
        const current = curId ? fileById.get(curId) : undefined;
        if (current) {
          e.preventDefault();
          void state.toggleViewed(current);
        }
      } else if (e.key === 'x') {
        if (focusedId === null && activeId) {
          e.preventDefault();
          onToggleCollapse(activeId);
        }
      } else if (e.key === 'z') {
        const last = preview?.collapseUndoStack.at(-1);
        if (focusedId === null && last) {
          e.preventDefault();
          state.updateCommitPreview((prev) => ({
            collapseUndoStack: prev.collapseUndoStack.slice(0, -1),
          }));
          state.selectCommitFile(last);
        } else if (!preview && focusedId === null && state.collapseUndoStack.length > 0) {
          e.preventDefault();
          state.undoCollapseCard();
        }
      } else if (e.key === 'c' && !preview) {
        const curId = state.focusedFileId ?? state.activeFileId;
        if (curId) {
          e.preventDefault();
          useReviewStore.setState((s) => ({
            collapsedCards: { ...s.collapsedCards, [curId]: false },
          }));
          state.triggerFileComment(curId);
        }
      } else if (keyLower === 'r') {
        e.preventDefault();
        void state.refreshCurrent();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    orderedVisibleFiles,
    fileById,
    unsentComments,
    autoMarkViewed,
    handleNavigateHunk,
    onOpenSearch,
    onCloseFind,
    onCopyText,
    onToggleCollapse,
  ]);
}
