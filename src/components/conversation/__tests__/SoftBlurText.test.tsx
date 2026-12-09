// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SoftBlurText from '../SoftBlurText';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('SoftBlurText', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  function mount(text: string) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(<SoftBlurText text={text} />));
    return { container, root, render: (next: string) => act(() => root.render(<SoftBlurText text={next} />)) };
  }

  const layers = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('.soft-blur-layer'));

  it('splits text into staggered glyphs, keeping Latin words unbroken', () => {
    const { container, root } = mount('正在 build it');
    const units = Array.from(container.querySelectorAll<HTMLElement>('.soft-blur-unit'));
    expect(container.textContent).toBe('正在 build it');
    expect(units.map(unit => unit.textContent)).toEqual(['正', '在', 'b', 'u', 'i', 'l', 'd', 'i', 't']);
    expect(units.map(unit => unit.style.getPropertyValue('--i'))).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8']);
    expect(container.querySelectorAll('.soft-blur-word')).toHaveLength(2);
    act(() => root.unmount());
  });

  it('animates whole words once the text is long', () => {
    const text = 'Writing the piano part with a long sustain pedal tail';
    const { container, root } = mount(text);
    expect(Array.from(container.querySelectorAll('.soft-blur-unit')).map(unit => unit.textContent))
      .toEqual(text.split(' '));
    act(() => root.unmount());
  });

  it('crossfades a new string in over the leaving one, then drops the old layer', () => {
    const { container, root, render } = mount('思考中');
    render('搜索音色');

    const [leaving, entering] = layers(container);
    expect(leaving.textContent).toBe('思考中');
    expect(leaving.dataset.softBlurExiting).toBe('true');
    expect(leaving.getAttribute('aria-hidden')).toBe('true');
    // Exit lasts 600 + 2 × 15 ms; the new text starts 300 ms before it ends.
    expect(entering.style.getPropertyValue('--soft-blur-delay')).toBe('330ms');

    act(() => vi.advanceTimersByTime(629));
    expect(layers(container)).toHaveLength(2);
    act(() => vi.advanceTimersByTime(1));
    expect(layers(container)).toHaveLength(1);
    expect(container.textContent).toBe('搜索音色');
    act(() => root.unmount());
  });

  it('replaces a string that was superseded before it started to show', () => {
    const { container, root, render } = mount('思考中');
    render('搜索音色');
    act(() => vi.advanceTimersByTime(100));
    render('正在构思');

    const [leaving, entering] = layers(container);
    expect(layers(container)).toHaveLength(2);
    expect(leaving.textContent).toBe('思考中');
    expect(entering.textContent).toBe('正在构思');
    expect(entering.style.getPropertyValue('--soft-blur-delay')).toBe('230ms');
    act(() => root.unmount());
  });
});
