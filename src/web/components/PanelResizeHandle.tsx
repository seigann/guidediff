import { type PointerEvent, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { clampPanelWidth, PANEL_WIDTHS, type PanelWidth } from '../preferences.js';

interface Drag {
  pointerId: number;
  startX: number;
  startWidth: number;
  width: number;
  frame: number;
}

export function PanelResizeHandle({
  panel,
  width,
  onResize,
}: {
  panel: PanelWidth;
  width?: number;
  onResize: (panel: PanelWidth, width: number) => void;
}) {
  const { t } = useTranslation();
  const drag = useRef<Drag | null>(null);
  const { property, defaultWidth, min, max } = PANEL_WIDTHS[panel];
  const sidebar = panel === 'sidebarWidth';
  const currentWidth = width ?? defaultWidth;

  useLayoutEffect(
    () => () => {
      const active = drag.current;
      if (!active) return;
      cancelAnimationFrame(active.frame);
      document.documentElement.style.setProperty(property, `${active.startWidth}px`);
      document.body.classList.remove('vs-panel-resizing');
      drag.current = null;
    },
    [property],
  );

  function getDragWidth(active: Drag, clientX: number) {
    const delta = clientX - active.startX;
    return clampPanelWidth(panel, active.startWidth + (sidebar ? delta : -delta));
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    drag.current = null;
    cancelAnimationFrame(active.frame);
    const nextWidth =
      event.type === 'pointerup' ? getDragWidth(active, event.clientX) : active.width;
    const finalWidth = event.type === 'lostpointercapture' ? active.startWidth : nextWidth;
    document.documentElement.style.setProperty(property, `${finalWidth}px`);
    document.body.classList.remove('vs-panel-resizing');
    delete event.currentTarget.dataset.resizing;
    if (finalWidth !== active.startWidth) onResize(panel, finalWidth);
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={sidebar ? t('sidebar.resize') : t('drawer.resize')}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={currentWidth}
      className="vs-panel-resize-handle"
      data-testid={sidebar ? 'resize-sidebar' : 'resize-drawer'}
      onPointerDown={(event) => {
        if (
          !event.isPrimary ||
          event.button !== 0 ||
          document.body.classList.contains('vs-panel-resizing')
        )
          return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startWidth: currentWidth,
          width: currentWidth,
          frame: 0,
        };
        document.body.classList.add('vs-panel-resizing');
        event.currentTarget.dataset.resizing = '';
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (!active || active.pointerId !== event.pointerId) return;
        active.width = getDragWidth(active, event.clientX);
        if (active.frame) return;
        active.frame = requestAnimationFrame(() => {
          active.frame = 0;
          document.documentElement.style.setProperty(property, `${active.width}px`);
        });
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={() => onResize(panel, defaultWidth)}
      onKeyDown={(event) => {
        let next: number;
        switch (event.key) {
          case 'ArrowLeft':
            next = currentWidth + (sidebar ? -10 : 10);
            break;
          case 'ArrowRight':
            next = currentWidth + (sidebar ? 10 : -10);
            break;
          case 'Home':
            next = min;
            break;
          case 'End':
            next = max;
            break;
          case 'Enter':
            next = defaultWidth;
            break;
          default:
            return;
        }
        event.preventDefault();
        onResize(panel, next);
      }}
    />
  );
}
