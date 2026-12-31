// @vitest-environment happy-dom

import { act, useEffect } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { useLayout, type UseLayoutReturn } from '../useLayout';

const VIZ_RATIO_DEFAULT = 1 / (1 + 1.55);
const VIZ_DIVIDER_HEIGHT = 6;
const CODE_PANEL_CONTROLS_HEIGHT = 47;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Probe({ onValue }: { onValue: (value: UseLayoutReturn) => void }) {
  onValue(useLayout());
  return null;
}

/** The handlers only read clientX/clientY/pointerId and capture the pointer. */
function pointerEvent(clientY: number) {
  return {
    clientY,
    pointerId: 1,
    currentTarget: {
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
    },
  } as unknown as ReactPointerEvent<HTMLDivElement>;
}

function horizontalPointerEvent(clientX: number) {
  return {
    clientX,
    pointerId: 1,
    currentTarget: {
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
    },
  } as unknown as ReactPointerEvent<HTMLDivElement>;
}

describe('useLayout vertical drag', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
  });

  function mount() {
    let latest!: UseLayoutReturn;
    const root = createRoot(document.createElement('div'));
    roots.push(root);
    act(() => root.render(<Probe onValue={(value) => { latest = value; }} />));
    // No `main` element is mounted here, so the drag math falls back to window.
    return {
      get: () => latest,
      min: window.innerHeight * 0.15,
      defaultHeight: window.innerHeight * VIZ_RATIO_DEFAULT,
    };
  }

  it('holds the pane at its minimum height while the divider stays near it', () => {
    const { get, min } = mount();
    const startHeight = get().vizHeight;

    act(() => get().vDragHandlers.onPointerDown(pointerEvent(0)));
    act(() => get().vDragHandlers.onPointerMove(pointerEvent(startHeight - min + 20)));
    act(() => get().vDragHandlers.onPointerUp(pointerEvent(startHeight - min + 20)));

    expect(get().vizCollapsed).toBe(false);
    expect(get().vizHeight).toBeCloseTo(min);
  });

  it('collapses the pane during a drag past the minimum and reopens at the default height', () => {
    const { get, min, defaultHeight } = mount();
    const startHeight = get().vizHeight;

    act(() => get().vDragHandlers.onPointerDown(pointerEvent(0)));
    act(() => get().vDragHandlers.onPointerMove(pointerEvent(startHeight - min + 60)));
    expect(get().vizCollapsed).toBe(true);

    act(() => get().vDragHandlers.onPointerUp(pointerEvent(startHeight - min + 60)));
    expect(get().vizCollapsed).toBe(true);

    act(() => get().toggleVizCollapsed());

    expect(get().vizCollapsed).toBe(false);
    expect(get().vizHeight).toBeCloseTo(defaultHeight);
  });

  it('reopens the pane when the same drag comes back above the minimum', () => {
    const { get, min } = mount();
    const startHeight = get().vizHeight;

    act(() => get().vDragHandlers.onPointerDown(pointerEvent(0)));
    act(() => get().vDragHandlers.onPointerMove(pointerEvent(startHeight - min + 60)));
    expect(get().vizCollapsed).toBe(true);

    act(() => get().vDragHandlers.onPointerMove(pointerEvent(100)));
    expect(get().vizCollapsed).toBe(false);
    expect(get().vizHeight).toBeCloseTo(startHeight - 100);
  });

  it('maximizes the track pane while preserving the playback controls row', () => {
    const { get } = mount();
    const startHeight = get().vizHeight;
    const maxHeight = window.innerHeight - VIZ_DIVIDER_HEIGHT - CODE_PANEL_CONTROLS_HEIGHT;

    act(() => get().vDragHandlers.onPointerDown(pointerEvent(0)));
    act(() => get().vDragHandlers.onPointerMove(pointerEvent(-(maxHeight - startHeight + 1))));

    expect(get().vizHeight).toBeCloseTo(maxHeight);
  });

  it('reopens the code pane when dragging back down from the maximized track height', () => {
    const { get } = mount();
    const startHeight = get().vizHeight;
    const maxHeight = window.innerHeight - VIZ_DIVIDER_HEIGHT - CODE_PANEL_CONTROLS_HEIGHT;

    act(() => get().vDragHandlers.onPointerDown(pointerEvent(0)));
    act(() => get().vDragHandlers.onPointerMove(pointerEvent(-(maxHeight - startHeight + 1))));
    act(() => get().vDragHandlers.onPointerUp(pointerEvent(-(maxHeight - startHeight + 1))));

    act(() => get().vDragHandlers.onPointerDown(pointerEvent(0)));
    act(() => get().vDragHandlers.onPointerMove(pointerEvent(96)));

    expect(get().vizHeight).toBeCloseTo(maxHeight - 96);
  });

  it('clamps a maximized track pane to the new available height after resize', () => {
    const originalHeight = window.innerHeight;
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    let mainHeight = 900;
    const setViewportHeight = (height: number) => {
      mainHeight = height;
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
    };
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() { return this.tagName === 'MAIN' ? mainHeight : 0; },
    });

    function MainProbe({ onValue }: { onValue: (value: UseLayoutReturn) => void }) {
      const layout = useLayout();
      const { mainRef } = layout;
      useEffect(() => { onValue(layout); });
      return <main ref={mainRef} />;
    }

    try {
      setViewportHeight(900);
      let latest!: UseLayoutReturn;
      const root = createRoot(document.createElement('div'));
      roots.push(root);
      act(() => root.render(<MainProbe onValue={(value) => { latest = value; }} />));
      const startHeight = latest.vizHeight;
      const maxHeight = mainHeight - VIZ_DIVIDER_HEIGHT - CODE_PANEL_CONTROLS_HEIGHT;

      act(() => latest.vDragHandlers.onPointerDown(pointerEvent(0)));
      act(() => latest.vDragHandlers.onPointerMove(pointerEvent(-(maxHeight - startHeight + 1))));

      setViewportHeight(500);
      act(() => window.dispatchEvent(new Event('resize')));

      expect(latest.vizHeight).toBeCloseTo(
        mainHeight - VIZ_DIVIDER_HEIGHT - CODE_PANEL_CONTROLS_HEIGHT,
      );
    } finally {
      setViewportHeight(originalHeight);
      if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    }
  });
});

describe('useLayout horizontal drag', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
  });

  function mount() {
    let latest!: UseLayoutReturn;
    const root = createRoot(document.createElement('div'));
    roots.push(root);
    act(() => root.render(<Probe onValue={(value) => { latest = value; }} />));
    return { get: () => latest, min: window.innerWidth * 0.20 };
  }

  it('holds the column at its minimum width while the divider stays near it', () => {
    const { get, min } = mount();
    const startWidth = get().sidebarWidth;

    act(() => get().hDragHandlers.onPointerDown(horizontalPointerEvent(0)));
    act(() => get().hDragHandlers.onPointerMove(horizontalPointerEvent(min - 20 - startWidth)));
    act(() => get().hDragHandlers.onPointerUp(horizontalPointerEvent(min - 20 - startWidth)));

    expect(get().sidebarCollapsed).toBe(false);
    expect(get().sidebarWidth).toBeCloseTo(min);
  });

  it('reopens the column when the same drag comes back past the minimum', () => {
    const { get, min } = mount();
    const startWidth = get().sidebarWidth;

    act(() => get().hDragHandlers.onPointerDown(horizontalPointerEvent(0)));
    act(() => get().hDragHandlers.onPointerMove(horizontalPointerEvent(min - 60 - startWidth)));
    expect(get().sidebarCollapsed).toBe(true);

    act(() => get().hDragHandlers.onPointerMove(horizontalPointerEvent(0)));
    expect(get().sidebarCollapsed).toBe(false);
    expect(get().sidebarWidth).toBeCloseTo(startWidth);
  });

  it('keeps a closed column closed while the divider hovers on the boundary', () => {
    const { get, min } = mount();
    const startWidth = get().sidebarWidth;

    act(() => get().hDragHandlers.onPointerDown(horizontalPointerEvent(0)));
    act(() => get().hDragHandlers.onPointerMove(horizontalPointerEvent(min - 60 - startWidth)));
    expect(get().sidebarCollapsed).toBe(true);

    // Back inside the dead band that sits above the closing boundary: closing
    // and reopening must not trade the column back and forth here.
    act(() => get().hDragHandlers.onPointerMove(horizontalPointerEvent(min - 40 - startWidth)));
    expect(get().sidebarCollapsed).toBe(true);
    act(() => get().hDragHandlers.onPointerMove(horizontalPointerEvent(min - 20 - startWidth)));
    expect(get().sidebarCollapsed).toBe(true);
  });

  it('collapses the column during a drag past the minimum and reopens on a short pull', () => {
    const { get, min } = mount();
    const startWidth = get().sidebarWidth;

    act(() => get().hDragHandlers.onPointerDown(horizontalPointerEvent(0)));
    act(() => get().hDragHandlers.onPointerMove(horizontalPointerEvent(min - 60 - startWidth)));
    expect(get().sidebarCollapsed).toBe(true);

    act(() => get().hDragHandlers.onPointerUp(horizontalPointerEvent(min - 60 - startWidth)));
    expect(get().sidebarCollapsed).toBe(true);

    // The drag starts from zero, so these are distances travelled, not widths.
    act(() => get().hDragHandlers.onPointerDown(horizontalPointerEvent(0)));
    act(() => get().hDragHandlers.onPointerMove(horizontalPointerEvent(40)));
    expect(get().sidebarCollapsed).toBe(true);

    act(() => get().hDragHandlers.onPointerMove(horizontalPointerEvent(60)));
    expect(get().sidebarCollapsed).toBe(false);
    expect(get().sidebarWidth).toBeCloseTo(min);
  });
});

describe('useLayout across the phone breakpoint', () => {
  const roots: Root[] = [];
  const MAIN_HEIGHT = 900;
  let mobile = false;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const originalMatchMedia = window.matchMedia;
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    window.matchMedia = originalMatchMedia;
    if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    listeners.clear();
  });

  function Shell({ onValue }: { onValue: (value: UseLayoutReturn) => void }) {
    const layout = useLayout();
    onValue(layout);
    const { isMobile, mainRef } = layout;
    // Like App: the desktop tree, and its `main`, exist only off a phone.
    return isMobile ? null : <main ref={mainRef} />;
  }

  function setMobile(next: boolean) {
    mobile = next;
    act(() => listeners.forEach(listener => listener({ matches: next } as MediaQueryListEvent)));
  }

  it('keeps the desktop split through a trip to the phone layout and back', () => {
    mobile = false;
    window.matchMedia = ((query: string) => ({
      get matches() { return mobile; },
      media: query,
      addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() { return this.tagName === 'MAIN' ? MAIN_HEIGHT : 0; },
    });

    let latest!: UseLayoutReturn;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    act(() => root.render(<Shell onValue={(value) => { latest = value; }} />));
    const desktopHeight = MAIN_HEIGHT * VIZ_RATIO_DEFAULT;
    expect(latest.vizHeight).toBeCloseTo(desktopHeight);
    const desktopWidth = latest.sidebarWidth;

    // On the phone the window shrinks to the device's; the split is not its to clamp.
    setMobile(true);
    act(() => window.dispatchEvent(new Event('resize')));
    expect(latest.vizHeight).toBeCloseTo(desktopHeight);
    expect(latest.sidebarWidth).toBe(desktopWidth);

    setMobile(false);
    expect(latest.vizHeight).toBeCloseTo(desktopHeight);
    expect(latest.sidebarWidth).toBe(desktopWidth);
  });
});
