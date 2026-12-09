// @vitest-environment happy-dom

import { act, Profiler, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVisualViewportSync } from '../useVisualViewport';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useVisualViewportSync', () => {
  it('syncs top and height directly to the DOM without re-rendering the component', () => {
    const viewport = Object.assign(new EventTarget(), {
      offsetTop: 0,
      offsetLeft: 0,
      width: 390,
      height: 780,
    });
    vi.stubGlobal('visualViewport', viewport);

    const onRender = vi.fn();
    function Box({ enabled }: { enabled: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      useVisualViewportSync(ref, enabled);
      return <div ref={ref} data-testid="box" />;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    act(() => root.render(
      <Profiler id="box" onRender={onRender}>
        <Box enabled />
      </Profiler>,
    ));
    const box = container.querySelector<HTMLElement>('[data-testid="box"]')!;
    expect(onRender).toHaveBeenCalledTimes(1);
    expect(box.style.top).toBe('0px');
    expect(box.style.height).toBe('780px');
    expect(box.style.transition).toBe('');

    // Large discrete height jump (e.g. iOS keyboard open) eases height.
    act(() => {
      viewport.height = 455;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(box.style.height).toBe('455px');
    expect(box.style.transition).toContain('height');

    // Scroll updates top immediately without re-rendering.
    act(() => {
      viewport.offsetTop = 84;
      viewport.dispatchEvent(new Event('scroll'));
    });
    expect(box.style.top).toBe('84px');

    // Small per-frame increment (e.g. Android keyboard frame) tracks directly without transition lag.
    act(() => {
      viewport.height = 480;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(box.style.height).toBe('480px');
    expect(box.style.transition).toBe('');

    // Large discrete jump back (keyboard close) eases height again.
    act(() => {
      viewport.offsetTop = 0;
      viewport.height = 780;
      viewport.dispatchEvent(new Event('resize'));
    });

    expect(onRender).toHaveBeenCalledTimes(1);
    expect(box.style.top).toBe('0px');
    expect(box.style.height).toBe('780px');
    expect(box.style.transition).toContain('height');

    act(() => root.render(
      <Profiler id="box" onRender={onRender}>
        <Box enabled={false} />
      </Profiler>,
    ));
    expect(box.style.top).toBe('');
    expect(box.style.height).toBe('');
    expect(box.style.transition).toBe('');
  });

  it('starts restoring height immediately on iOS focusout and ignores stale scroll frames until resize settles', () => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
    const viewport = Object.assign(new EventTarget(), {
      offsetTop: 0,
      offsetLeft: 0,
      width: 390,
      height: 780,
    });
    vi.stubGlobal('visualViewport', viewport);

    function Studio() {
      const ref = useRef<HTMLDivElement>(null);
      useVisualViewportSync(ref, true);
      return (
        <div ref={ref} data-testid="studio">
          <textarea data-testid="input" />
        </div>
      );
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    act(() => root.render(<Studio />));
    const studio = container.querySelector<HTMLElement>('[data-testid="studio"]')!;
    const input = container.querySelector<HTMLTextAreaElement>('[data-testid="input"]')!;

    // Keyboard opens.
    act(() => {
      viewport.height = 455;
      viewport.offsetTop = 20;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(studio.style.height).toBe('455px');

    // User taps Done on iOS: focusout fires immediately before visualViewport.resize.
    act(() => {
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    });
    expect(studio.style.height).toBe('780px');
    expect(studio.style.transition).toContain('height');

    // Stale iOS scroll event arrives mid-dismiss while visualViewport.height is still 455.
    act(() => {
      viewport.offsetTop = 0;
      viewport.dispatchEvent(new Event('scroll'));
    });
    expect(studio.style.top).toBe('0px');
    expect(studio.style.height).toBe('780px');

    // Intermediate resize (e.g. candidate bar collapsing to 520px) must not snap back up.
    act(() => {
      viewport.height = 520;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(studio.style.height).toBe('780px');

    // Delayed iOS visualViewport.resize finally arrives with 780.
    act(() => {
      viewport.height = 780;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(studio.style.height).toBe('780px');
  });

  it('does not snap back up on timer if no input is focused, and reconciles if focus stays in an input', () => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
    const viewport = Object.assign(new EventTarget(), {
      offsetTop: 0,
      offsetLeft: 0,
      width: 390,
      height: 780,
    });
    vi.stubGlobal('visualViewport', viewport);

    function Studio() {
      const ref = useRef<HTMLDivElement>(null);
      useVisualViewportSync(ref, true);
      return (
        <div ref={ref} data-testid="studio">
          <textarea data-testid="input" />
        </div>
      );
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    act(() => root.render(<Studio />));
    const studio = container.querySelector<HTMLElement>('[data-testid="studio"]')!;
    const input = container.querySelector<HTMLTextAreaElement>('[data-testid="input"]')!;

    act(() => {
      viewport.height = 455;
      viewport.dispatchEvent(new Event('resize'));
    });
    act(() => {
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    });
    expect(studio.style.height).toBe('780px');

    // Slow iOS resize > 1s while nothing is focused: must stay at 780px, not jump back to 455px.
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(studio.style.height).toBe('780px');

    // If an input is still focused when fallback fires, reconcile back to 455px.
    act(() => {
      viewport.height = 455;
      viewport.dispatchEvent(new Event('resize'));
    });
    input.focus();
    act(() => {
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    });
    expect(studio.style.height).toBe('780px');
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(studio.style.height).toBe('455px');
  });
});
