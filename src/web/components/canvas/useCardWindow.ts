import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { DiffFileSummary } from '../../../shared/types.js';

export interface CardPosition {
  top: number;
  height: number;
}

export function estimateDiffBody(file: DiffFileSummary, split: boolean) {
  if (!file.patchLoaded || file.isBinary) return 56;
  const rows = split ? Math.max(file.additions, file.deletions) : file.additions + file.deletions;
  return Math.max(52, rows * 20 + 72);
}

export function useCardWindow(
  scrollRef: RefObject<HTMLDivElement | null>,
  layoutKey: string,
  streamKey: string,
  streaming: boolean,
) {
  const nodes = useRef(new Map<string, HTMLElement>());
  const io = useRef<IntersectionObserver | null>(null);
  const ro = useRef<ResizeObserver | null>(null);
  const anchor = useRef<{ id: string; scrollTop: number; offset: number } | null>(null);
  const measured = useRef(new Map<string, number>());
  const measuredLayout = useRef<string | null>(null);
  const observedStream = useRef<{ key: string; root: HTMLElement } | null>(null);
  const positionRef = useRef(new Map<string, CardPosition>());
  const [layout, setLayout] = useState({
    positions: new Map<string, CardPosition>(),
    total: 0,
    width: 0,
  });
  const [near, setNear] = useState(new Set<string>());

  const register = useCallback((id: string, el: HTMLElement | null) => {
    const old = nodes.current.get(id);
    if (old) {
      io.current?.unobserve(old);
      ro.current?.unobserve(old);
      nodes.current.delete(id);
    }
    if (el) {
      nodes.current.set(id, el);
      io.current?.observe(el);
      ro.current?.observe(el);
    }
  }, []);

  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root || !streaming) return;
    if (observedStream.current?.root !== root || observedStream.current.key !== streamKey) {
      setNear(new Set());
      anchor.current = null;
      positionRef.current = new Map();
      observedStream.current = { root, key: streamKey };
    }
    if (measuredLayout.current !== layoutKey) {
      measured.current.clear();
      measuredLayout.current = layoutKey;
    }
    const updateLayout = () => {
      const width = root.clientWidth;
      // The shell occupies the measured or estimated height even with its diff unmounted.
      // Keep the last measurement for offscreen shells during width changes so they
      // hold their space until the new width can be measured on remount.
      // Its document position also includes chapter/repository headers and layout gaps.
      const positions = new Map<string, CardPosition>();
      const rootTop = root.getBoundingClientRect().top + root.clientTop;
      for (const [id, node] of nodes.current) {
        const rect = node.getBoundingClientRect();
        positions.set(id, { top: rect.top - rootTop + root.scrollTop, height: rect.height });
        const body = node.querySelector<HTMLElement>('[data-diff-body]');
        if (body && !body.hidden && body.offsetHeight > 0) {
          measured.current.set(
            JSON.stringify([id, body.dataset.diffBody]),
            body.getBoundingClientRect().height,
          );
        }
      }

      const scrollTop = root.scrollTop;
      let prevAnchor = anchor.current;
      if (!prevAnchor || prevAnchor.scrollTop !== scrollTop || !positions.has(prevAnchor.id)) {
        // ResizeObserver can run before the scroll frame after a fast jump. Resolve
        // the anchor from the previous geometry at the new scroll position.
        let first: { id: string; top: number } | undefined;
        for (const [id, position] of positionRef.current) {
          if (
            positions.has(id) &&
            position.top + position.height > scrollTop &&
            position.top < scrollTop + root.clientHeight &&
            (!first || position.top < first.top)
          ) {
            first = { id, top: position.top };
          }
        }
        prevAnchor = first ? { id: first.id, scrollTop, offset: first.top - scrollTop } : null;
      }
      const nextTop = prevAnchor ? positions.get(prevAnchor.id)?.top : undefined;
      if (prevAnchor && nextTop !== undefined) {
        root.scrollTop = nextTop - prevAnchor.offset;
        anchor.current = {
          id: prevAnchor.id,
          scrollTop: root.scrollTop,
          offset: nextTop - root.scrollTop,
        };
      }

      positionRef.current = positions;
      const total = root.scrollHeight;
      setLayout((prev) => {
        if (
          prev.total === total &&
          prev.width === width &&
          prev.positions.size === positions.size &&
          [...positions].every(([id, pos]) => {
            const old = prev.positions.get(id);
            return old?.top === pos.top && old.height === pos.height;
          })
        )
          return prev;
        return { positions, total, width };
      });
    };

    io.current = new IntersectionObserver(
      (entries) => {
        setNear((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const id = (entry.target as HTMLElement).dataset.windowFile;
            if (!id || nodes.current.get(id) !== entry.target) continue;
            if (entry.isIntersecting) next.add(id);
            else next.delete(id);
          }
          return next.size === prev.size && [...next].every((id) => prev.has(id)) ? prev : next;
        });
      },
      { root, rootMargin: '900px 0px' },
    );

    ro.current = new ResizeObserver(updateLayout);
    ro.current.observe(root);
    for (const node of nodes.current.values()) {
      io.current.observe(node);
      ro.current.observe(node);
    }
    updateLayout();
    return () => {
      io.current?.disconnect();
      ro.current?.disconnect();
      io.current = null;
      ro.current = null;
    };
  }, [layoutKey, streamKey, scrollRef, streaming]);

  const rememberAnchor = useCallback(
    (id: string | null, scrollTop: number) => {
      if (!id) {
        anchor.current = null;
        return;
      }
      const root = scrollRef.current;
      const node = nodes.current.get(id);
      if (!root || !node) return;
      const viewport = root.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) return;
      anchor.current = { id, scrollTop, offset: rect.top - viewport.top - root.clientTop };
    },
    [scrollRef],
  );

  const placeholderHeight = (file: DiffFileSummary, split: boolean) =>
    (measuredLayout.current === layoutKey
      ? measured.current.get(JSON.stringify([file.id, String(file.patchLoaded)]))
      : undefined) ?? estimateDiffBody(file, split);

  return { near, nodes, layout, positionRef, register, rememberAnchor, placeholderHeight };
}
