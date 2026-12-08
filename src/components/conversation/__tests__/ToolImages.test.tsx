// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RouterProgressView from '../RouterProgressView';
import type { RouterProgress } from '../../../agent/progress';

vi.mock('../../../lib/i18n', () => ({ zh: true, t: (key: string) => key }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mediaQuery = (matches: boolean) => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as MediaQueryList;

const page = (n: number) => ({ url: `https://piano.example.com/m/1-w-b-${n}.png`, title: `江南 第 ${n} 页` });
const entry: RouterProgress = {
  kind: 'tool', title: '打开曲谱页面', detail: '找到 4 页五线谱。', toolAction: 'read a web page',
  images: [1, 2, 3, 4].map(page),
};

let root: Root;
let container: HTMLDivElement;
async function click(element: Element | null | undefined) {
  if (!element) throw new Error('Missing element');
  await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal('matchMedia', vi.fn(() => mediaQuery(false)));
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute('open'); };
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('score images on a tool row', () => {
  it('stacks several images at the right end of the title row, with their count', async () => {
    await act(async () => { root.render(<RouterProgressView entry={entry} />); });
    const row = container.querySelector('[data-router-tool-title] [data-router-tool-images]')!;
    const stack = row.querySelector('[data-router-tool-image-stack]')!;
    expect([...stack.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual([1, 2, 3].map(n => page(n).url));
    expect(stack.querySelector('img')?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(stack.getAttribute('aria-expanded')).toBe('false');
    expect(row.textContent).toBe('4');
    expect(container.querySelector('[data-router-tool-image-list]')).toBeNull();
    expect(container.querySelector('[data-router-tool-image-preview]')).toBeNull();
  });

  it('opens the stack into every thumbnail, previews one, goes full screen, and closes the stack again', async () => {
    await act(async () => { root.render(<RouterProgressView entry={entry} />); });
    const stack = container.querySelector('[data-router-tool-image-stack]')!;
    await click(stack);
    expect(stack.getAttribute('aria-expanded')).toBe('true');
    const thumbs = container.querySelectorAll('[data-router-tool-image-list] button');
    expect([...thumbs].map(thumb => thumb.querySelector('img')?.getAttribute('src'))).toEqual([1, 2, 3, 4].map(n => page(n).url));

    await click(thumbs[1]);
    const preview = container.querySelector('[data-router-tool-image-preview]');
    expect(preview?.querySelector('img')?.getAttribute('src')).toBe(page(2).url);
    expect(thumbs[1].getAttribute('aria-pressed')).toBe('true');

    await click(preview);
    const viewer = document.querySelector('[data-router-tool-image-viewer]')!;
    expect(viewer.querySelector('img')?.getAttribute('src')).toBe(page(2).url);
    expect(viewer.textContent).toContain('2 / 4');
    await click(viewer.querySelector('[aria-label="下一张图片"]'));
    expect(viewer.querySelector('img')?.getAttribute('src')).toBe(page(3).url);
    await click(viewer.querySelector('[aria-label="关闭预览"]'));
    expect(document.querySelector('[data-router-tool-image-viewer]')).toBeNull();

    await click(container.querySelectorAll('[data-router-tool-image-list] button')[1]);
    expect(container.querySelector('[data-router-tool-image-preview]')).toBeNull();

    await click(container.querySelectorAll('[data-router-tool-image-list] button')[0]);
    await click(stack);
    expect(container.querySelector('[data-router-tool-image-list]')).toBeNull();
    expect(container.querySelector('[data-router-tool-image-preview]')).toBeNull();
  });

  it('shows a single image as its own thumbnail', async () => {
    await act(async () => { root.render(<RouterProgressView entry={{ ...entry, images: [page(1)] }} />); });
    expect(container.querySelector('[data-router-tool-image-stack]')).toBeNull();
    await click(container.querySelector('[data-router-tool-images] button'));
    expect(container.querySelector('[data-router-tool-image-preview] img')?.getAttribute('src')).toBe(page(1).url);
  });

  it('leaves out an image the site will not serve', async () => {
    await act(async () => { root.render(<RouterProgressView entry={{ ...entry, images: [page(1), page(2)] }} />); });
    await act(async () => { container.querySelector('[data-router-tool-images] img')!.dispatchEvent(new Event('error')); });
    expect([...container.querySelectorAll('[data-router-tool-images] img')].map(img => img.getAttribute('src'))).toEqual([page(2).url]);
  });

  it('shows no thumbnails on a step without images', async () => {
    await act(async () => { root.render(<RouterProgressView entry={{ ...entry, images: undefined }} />); });
    expect(container.querySelector('[data-router-tool-images]')).toBeNull();
  });
});
