import { useLayoutEffect, useRef, type RefObject } from 'react';
import { effectiveZoomSpan, ratioFromClientX } from '../lib/track-timeline';
import type { ZoomAnchorView } from './useTrackViewport';

interface PinchOptions {
  frame: () => ZoomAnchorView;
  zoom: (span: number, view: ZoomAnchorView, ratio: number) => void;
  cancelPan: () => void;
  seek: (cycle: number) => void;
  hint: (value: { cycle: number; clientX: number } | null) => void;
  blocked: () => boolean;
  loopCycles: number | null;
}

const region = '[data-notes-cell], [data-track-timeline]';
type Point = { x: number; y: number };

/** Own only timeline contacts. A touch ruler press is provisional until up:
 * the second finger may still turn it into a pinch. Never also handle the
 * compatibility wheel stream of a pinch that pointer events already own. */
export function useTrackPinch(panel: RefObject<HTMLElement | null>, enabled: boolean, owner: string, options: PinchOptions) {
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  useLayoutEffect(() => {
    const root = panel.current;
    if (!root || !enabled) return;
    const points = new Map<number, Point>();
    let multi = false;
    let ruler: DOMRect | null = null;
    let start: { distance: number; view: ZoomAnchorView; rect: DOMRect } | null = null;
    const pair = () => {
      const [a, b] = points.values();
      return { x: (a.x + b.x) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
    };
    const hint = (clientX: number) => {
      if (!ruler) return;
      const ratio = ratioFromClientX(clientX, ruler);
      const { begin, span } = latest.current.frame();
      if (ratio !== null) latest.current.hint({ cycle: begin + ratio * span, clientX });
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || latest.current.blocked()) return;
      const area = e.target instanceof Element && e.target.closest<HTMLElement>(region);
      if (!area) return;
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (points.size === 1) {
        ruler = area.hasAttribute('data-track-timeline') ? area.getBoundingClientRect() : null;
        hint(e.clientX);
        return;
      }
      latest.current.hint(null);
      multi = true;
      ruler = null;
      latest.current.cancelPan();
      e.preventDefault();
      start = null;
      if (points.size !== 2) return;
      const rect = area.getBoundingClientRect();
      const { x, distance } = pair();
      const ratio = ratioFromClientX(x, rect);
      const { span, begin } = latest.current.frame();
      if (ratio !== null && distance > 0 && span > 0) start = { distance, view: { begin, span, pinchAnchor: begin + ratio * span }, rect };
    };
    const move = (e: PointerEvent) => {
      if (!points.has(e.pointerId)) return;
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!multi) return hint(e.clientX);
      e.preventDefault();
      if (!start || points.size !== 2) return;
      const { x, distance } = pair();
      const ratio = ratioFromClientX(x, start.rect);
      if (ratio === null) return;
      const next = start.view.span * start.distance / Math.max(0.01, distance);
      latest.current.zoom(next, start.view, ratio);
    };
    const end = (e: PointerEvent) => {
      if (!points.delete(e.pointerId)) return;
      if (!multi && ruler && e.type === 'pointerup') {
        const ratio = ratioFromClientX(e.clientX, ruler);
        const { begin, span } = latest.current.frame();
        if (ratio !== null) latest.current.seek(begin + ratio * span);
      }
      if (ruler) latest.current.hint(null);
      ruler = null;
      start = null;
      if (!points.size) multi = false;
    };
    let wheelFrame: ZoomAnchorView | null = null;
    let reset: number | undefined;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !(e.target instanceof Element)) return;
      const area = e.target.closest(region);
      if (!area) return;
      e.preventDefault();
      if (points.size || latest.current.blocked()) return;
      const ratio = ratioFromClientX(e.clientX, area.getBoundingClientRect());
      if (ratio === null) return;
      const view = wheelFrame ?? latest.current.frame();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
      const loop = latest.current.loopCycles;
      const span = effectiveZoomSpan(view.span * Math.exp(Math.max(-10, Math.min(10, delta / 100))), loop);
      const begin = Math.min(Math.max(0, (loop ?? Infinity) - span), Math.max(0, view.begin + ratio * (view.span - span)));
      wheelFrame = { begin, span };
      latest.current.zoom(span, view, ratio);
      window.clearTimeout(reset);
      reset = window.setTimeout(() => { wheelFrame = null; }, 120);
    };
    // Touch-action keeps native one-finger vertical scrolling. Once both
    // contacts belong to the time axis, suppress the browser's competing pan.
    const preventNative = (e: TouchEvent) => {
      if (multi && e.cancelable) e.preventDefault();
    };
    root.addEventListener('touchstart', preventNative, { passive: false });
    root.addEventListener('touchmove', preventNative, { passive: false });
    root.addEventListener('wheel', wheel, { capture: true, passive: false });
    root.addEventListener('pointerdown', down, true);
    root.addEventListener('pointermove', move, true);
    root.addEventListener('pointerup', end, true);
    root.addEventListener('pointercancel', end, true);
    return () => {
      if (ruler) latest.current.hint(null);
      window.clearTimeout(reset);
      root.removeEventListener('touchstart', preventNative);
      root.removeEventListener('touchmove', preventNative);
      root.removeEventListener('wheel', wheel, true);
      root.removeEventListener('pointerdown', down, true);
      root.removeEventListener('pointermove', move, true);
      root.removeEventListener('pointerup', end, true);
      root.removeEventListener('pointercancel', end, true);
    };
  }, [enabled, owner, panel]);
}
