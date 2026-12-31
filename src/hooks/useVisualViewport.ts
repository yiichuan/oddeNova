import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

/**
 * The visual viewport — the part of the page actually on screen — in the
 * layout viewport's coordinates, which are the ones `position: fixed` and
 * `getBoundingClientRect()` use. It parts from the layout viewport when a
 * phone's keyboard or address bar covers some of it, or the page is zoomed.
 * Undefined while disabled, or where the browser has no visual viewport API
 * (callers fall back to the window).
 */
export interface VisualViewportBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function useVisualViewport(enabled: boolean) {
  const [viewport, setViewport] = useState<VisualViewportBox>();
  useEffect(() => {
    if (!enabled || !window.visualViewport) return;
    const visual = window.visualViewport;
    const update = () => setViewport((prev) => {
      const next = { top: visual.offsetTop, left: visual.offsetLeft, width: visual.width, height: visual.height };
      return prev
        && prev.top === next.top && prev.left === next.left
        && prev.width === next.width && prev.height === next.height
        ? prev
        : next;
    });
    update();
    visual.addEventListener('resize', update);
    visual.addEventListener('scroll', update);
    return () => {
      visual.removeEventListener('resize', update);
      visual.removeEventListener('scroll', update);
    };
  }, [enabled]);
  return enabled ? viewport : undefined;
}

const DISCRETE_KEYBOARD_JUMP_PX = 100;
const LARGE_VIEWPORT_PAN_PX = DISCRETE_KEYBOARD_JUMP_PX / 2;
const KEYBOARD_HEIGHT_TRANSITION = 'height 250ms cubic-bezier(0.32, 0.72, 0, 1)';
const DISMISS_RECONCILE_MS = 1000;
const UNZOOMED_SCALE_EPSILON = 1.01;

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isIOSPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return !target.disabled && !target.readOnly;
  if (target instanceof HTMLInputElement) {
    return !target.disabled
      && !target.readOnly
      && target.type !== 'button'
      && target.type !== 'submit'
      && target.type !== 'reset'
      && target.type !== 'checkbox'
      && target.type !== 'radio'
      && target.type !== 'file';
  }
  return false;
}

/**
 * Syncs a fixed element's `top` and `height` straight to `window.visualViewport`
 * without storing viewport geometry in React state. During mobile keyboard
 * open/close animations `visualViewport` can fire on every frame, so bypassing
 * React avoids re-rendering the entire App tree on each frame.
 *
 * On iOS Safari `visualViewport.resize` is delayed until *after* the keyboard
 * finishes retracting, leaving the composer frozen in mid-air and then snapping
 * down. Listening for `focusout` inside the container starts the height glide
 * immediately as the keyboard begins dismissing, while ignoring stale
 * `visualViewport.scroll` frames until the real `resize` settles (with a
 * fallback timer in case the keyboard stayed open).
 */
export function useVisualViewportSync(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
) {
  useLayoutEffect(() => {
    const el = ref.current;
    const visual = window.visualViewport;
    if (!enabled || !el || !visual) return;

    const iOS = isIOSPlatform();
    let lastTop = Number.NaN;
    let lastWidth = Number.NaN;
    let lastHeight = Number.NaN;
    let restHeight = visual.height;
    let predictingDismiss = false;
    let reconcileTimer: number | null = null;
    let scrollResetRaf: number | null = null;

    const clearTransition = () => {
      if (el.style.transition) el.style.transition = '';
    };

    const clearReconcileTimer = () => {
      if (reconcileTimer !== null) {
        window.clearTimeout(reconcileTimer);
        reconcileTimer = null;
      }
    };

    const clearScrollResetRaf = () => {
      if (scrollResetRaf !== null) {
        window.cancelAnimationFrame(scrollResetRaf);
        scrollResetRaf = null;
      }
    };

    const isUnzoomed = () => (visual.scale ?? 1) <= UNZOOMED_SCALE_EPSILON;

    // Even with `body { position: fixed }`, iOS Safari can pan the visual
    // viewport (`offsetTop > 0`) whenever the keyboard shrinks `visual.height`
    // below the layout viewport. Because this container is already sized to
    // `visual.height`, keeping `offsetTop` at 0 avoids UIKit's native scroll-back
    // animation fighting `el.style.top` / `height` when the keyboard dismisses.
    const scheduleViewportScrollReset = () => {
      if (!iOS || scrollResetRaf !== null || !isUnzoomed()) return;
      if (visual.offsetTop <= 0 && window.scrollY <= 0) return;
      scrollResetRaf = window.requestAnimationFrame(() => {
        scrollResetRaf = null;
        if (!isUnzoomed()) return;
        if (visual.offsetTop > 0 || window.scrollY > 0) {
          window.scrollTo(0, 0);
        }
      });
    };

    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === el && event.propertyName === 'height') {
        clearTransition();
        scheduleViewportScrollReset();
      }
    };

    const sync = () => {
      const top = visual.offsetTop;
      const width = visual.width;
      const height = visual.height;
      const sameWidth = width === lastWidth;

      if (!sameWidth) {
        restHeight = height;
        predictingDismiss = false;
        clearReconcileTimer();
      } else if (height > restHeight) {
        restHeight = height;
      }

      if (top !== lastTop) {
        lastTop = top;
        el.style.top = `${top}px`;
      }

      // While iOS is dismissing the keyboard, Safari can emit stale scroll
      // events or intermediate resize heights (e.g. candidate bar collapsing
      // before the keyboard finishes retracting). Ignore any height still well
      // below restHeight until Safari settles near restHeight so the composer
      // never jumps back up mid-dismiss.
      if (predictingDismiss) {
        if (restHeight - height >= DISCRETE_KEYBOARD_JUMP_PX / 2) {
          lastWidth = width;
          return;
        }
        predictingDismiss = false;
        clearReconcileTimer();
      }

      const heightDelta = Number.isNaN(lastHeight) ? 0 : Math.abs(height - lastHeight);
      if (height !== lastHeight) {
        if (sameWidth && heightDelta >= DISCRETE_KEYBOARD_JUMP_PX && !prefersReducedMotion()) {
          el.style.transition = KEYBOARD_HEIGHT_TRANSITION;
        } else {
          clearTransition();
        }
        lastHeight = height;
        el.style.height = `${height}px`;
      }
      lastWidth = width;

      if (top > 0) {
        scheduleViewportScrollReset();
      }
    };

    const onFocusIn = (event: FocusEvent) => {
      if (!iOS || !isEditableTarget(event.target)) return;
      if (predictingDismiss) {
        predictingDismiss = false;
        clearReconcileTimer();
        sync();
      }
      scheduleViewportScrollReset();
    };

    const onFocusOut = (event: FocusEvent) => {
      if (!iOS) return;
      if (!isEditableTarget(event.target) || isEditableTarget(event.relatedTarget)) return;
      if (Number.isNaN(lastHeight) || restHeight - lastHeight < DISCRETE_KEYBOARD_JUMP_PX) return;

      const pannedOffset = Math.max(visual.offsetTop, Number.isNaN(lastTop) ? 0 : lastTop);
      if (isUnzoomed() && (visual.offsetTop > 0 || window.scrollY > 0)) {
        clearScrollResetRaf();
        window.scrollTo(0, 0);
      }

      // If the visual viewport is still heavily panned at blur time, UIKit is
      // about to run a native scroll-back animation. Expanding `height` to
      // `restHeight` immediately while `top` snaps to 0 pushes the header above
      // the screen until that animation ends; wait for `visualViewport.resize`.
      if (pannedOffset >= LARGE_VIEWPORT_PAN_PX) return;

      predictingDismiss = true;
      if (!prefersReducedMotion()) {
        el.style.transition = KEYBOARD_HEIGHT_TRANSITION;
      } else {
        clearTransition();
      }
      lastHeight = restHeight;
      el.style.height = `${restHeight}px`;

      clearReconcileTimer();
      reconcileTimer = window.setTimeout(() => {
        reconcileTimer = null;
        if (!predictingDismiss) return;
        predictingDismiss = false;
        // On iOS the soft keyboard cannot remain open unless an editable
        // element is focused; only snap back if focus returned to one.
        if (isEditableTarget(document.activeElement)) {
          sync();
        }
      }, DISMISS_RECONCILE_MS);
    };

    sync();
    el.addEventListener('transitionend', onTransitionEnd);
    el.addEventListener('focusin', onFocusIn);
    el.addEventListener('focusout', onFocusOut);
    visual.addEventListener('resize', sync, { passive: true });
    visual.addEventListener('scroll', sync, { passive: true });
    return () => {
      clearReconcileTimer();
      clearScrollResetRaf();
      el.removeEventListener('transitionend', onTransitionEnd);
      el.removeEventListener('focusin', onFocusIn);
      el.removeEventListener('focusout', onFocusOut);
      visual.removeEventListener('resize', sync);
      visual.removeEventListener('scroll', sync);
      el.style.top = '';
      el.style.height = '';
      el.style.transition = '';
    };
  }, [ref, enabled]);
}
