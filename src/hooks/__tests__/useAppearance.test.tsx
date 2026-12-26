// @vitest-environment happy-dom

import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { getThemePreference, loadAppearancePreferences, resolveTheme } from '../../lib/appearance-preferences';
import { loadEditorPreferences } from '../../lib/editor-preferences';
import { useBrowserChromeColor } from '../useBrowserChromeColor';
import { useResolvedAnimation, useResolvedTheme, useThemePreference } from '../useAppearance';
import { useIsMobile } from '../useIsMobile';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const page = readFileSync('index.html', 'utf8');
const bootstrap = page.match(/<script data-appearance>([\s\S]*?)<\/script>/)?.[1];
let width = 461;
let light = true;
let root: Root | undefined;
const viewport = new class extends EventTarget { get matches() { return width <= 460; } }();
const scheme = new class extends EventTarget { get matches() { return light; } }();

function matchMedia(query: string) {
  if (query === '(max-width: 460px)') return viewport;
  if (query === '(prefers-color-scheme: light)') return scheme;
  throw Error('Unexpected media query ' + query);
}

beforeAll(() => vi.stubGlobal('matchMedia', matchMedia));
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  width = 461;
  light = true;
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.editorTheme;
  document.documentElement.removeAttribute('style');
  document.head.innerHTML = '<meta name="theme-color" content="#F7F7FA" />';
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

const chromeColor = () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content;

it.each([
  [390, 'dark', true, 'light'],
  [460, 'light', false, 'dark'],
  [320, null, false, 'dark'],
  [461, 'light', false, 'light'],
  [461, 'dark', true, 'dark'],
  [1024, 'system', false, 'dark'],
  [1024, null, false, 'light'],
] as const)('uses the same palette before and after startup at %ipx, saved=%s, system light=%s', (size, saved, isLight, expected) => {
  width = size;
  light = isLight;
  if (saved) localStorage.setItem('vibe_theme', saved);
  expect(bootstrap).toBeTruthy();
  runInNewContext(bootstrap!, { document, window, localStorage, matchMedia });
  const check = () => {
    expect(document.documentElement.dataset.theme).toBe(expected);
    expect(document.documentElement.style.colorScheme).toBe(expected);
    expect(chromeColor()).toBe(expected === 'light' ? '#F7F7FA' : '#0D0D0D');
    expect(localStorage.getItem('vibe_theme')).toBe(saved);
  };
  check();
  loadAppearancePreferences();
  loadEditorPreferences();
  check();
  expect(resolveTheme()).toBe(expected);
  expect(document.documentElement.dataset.editorTheme).toBe('oddenova-' + expected);
});

function Probe() {
  const mobile = useIsMobile();
  const theme = useResolvedTheme();
  const animation = useResolvedAnimation();
  const preference = useThemePreference();
  useBrowserChromeColor('featured');
  return <div>{[mobile ? 'mobile' : 'desktop', theme, animation, preference].join('/')}</div>;
}

function mount() {
  loadAppearancePreferences();
  loadEditorPreferences();
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<Probe />));
  return container;
}

function setWidth(size: number) {
  width = size;
  act(() => { viewport.dispatchEvent(new Event('change')); });
}

function setLight(value: boolean) {
  light = value;
  act(() => { scheme.dispatchEvent(new Event('change')); });
}

it('follows the OS on mobile and restores the untouched desktop choice across the breakpoint', () => {
  localStorage.setItem('vibe_theme', 'dark');
  localStorage.setItem('vibe_animation', 'galaxy');
  const panel = mount();
  expect(panel.textContent).toBe('desktop/dark/galaxy/dark');
  setWidth(460);
  expect(panel.textContent).toBe('mobile/light/galaxy-ascii/dark');
  expect(chromeColor()).toBe('#DEDEE0');
  setLight(false);
  expect(panel.textContent).toBe('mobile/dark/galaxy/dark');
  expect(chromeColor()).toBe('#05070a');
  expect(document.documentElement.style.colorScheme).toBe('dark');
  expect(document.documentElement.dataset.editorTheme).toBe('oddenova-dark');
  setLight(true);
  expect(panel.textContent).toBe('mobile/light/galaxy-ascii/dark');
  expect(document.documentElement.dataset.editorTheme).toBe('oddenova-light');
  expect(getThemePreference()).toBe('dark');
  setWidth(461);
  expect(panel.textContent).toBe('desktop/dark/galaxy/dark');
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(localStorage.getItem('vibe_theme')).toBe('dark');
  expect(localStorage.getItem('vibe_animation')).toBe('galaxy');
});

it('keeps a new desktop preference from another tab dormant while mobile', () => {
  width = 360;
  localStorage.setItem('vibe_theme', 'light');
  const panel = mount();
  localStorage.setItem('vibe_theme', 'dark');
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'vibe_theme', newValue: 'dark' })); });
  expect(panel.textContent).toBe('mobile/light/galaxy-ascii/dark');
  expect(document.documentElement.dataset.theme).toBe('light');
  setWidth(461);
  expect(panel.textContent).toBe('desktop/dark/galaxy-ascii/dark');
  expect(localStorage.getItem('vibe_theme')).toBe('dark');
});

it('updates React on desktop system changes even when the preference itself stays the same', () => {
  localStorage.setItem('vibe_theme', 'system');
  const panel = mount();
  expect(panel.textContent).toBe('desktop/light/galaxy-ascii/system');
  setLight(false);
  expect(panel.textContent).toBe('desktop/dark/galaxy-ascii/system');
  expect(localStorage.getItem('vibe_theme')).toBe('system');
});
