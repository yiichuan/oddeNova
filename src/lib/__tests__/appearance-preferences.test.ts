// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANIMATION_SOURCES,
  DEFAULT_ANIMATION,
  DEFAULT_STUDIO_ANIMATION_VISIBLE,
  DEFAULT_THEME_PREFERENCE,
  getAnimationPreference,
  getAnimationSource,
  getAvailableAnimations,
  getStudioAnimationVisible,
  getThemePreference,
  LIGHT_THEME_READY,
  loadAppearancePreferences,
  resolveAnimation,
  resolveTheme,
  setAnimationPreference,
  setStudioAnimationVisible,
  setThemePreference,
  subscribeAppearance,
} from '../appearance-preferences';

// The boot pass registers its OS-scheme listener on whatever `matchMedia`
// answers at that moment, so the shared stub captures the listeners into a
// hoisted list the cross-tab tests can drive later.
const systemSchemeListeners = vi.hoisted(() => [] as Array<() => void>);

/**
 * Storage events only ever arrive from *another* tab; tests simulate the
 * arriving half by dispatching one at the window with its own payload.
 * (`StorageEvent`'s constructor is not uniform across DOM shims, so an
 * `Event` carrying the two fields the listener reads is used directly.)
 */
function fireStorageEvent(key: string | null): void {
  const event = new Event('storage') as StorageEvent;
  Object.assign(event, { key, storageArea: localStorage });
  window.dispatchEvent(event);
}

// The OS scheme's current answer — mutable so tests can stage an OS flip.
const systemScheme = vi.hoisted(() => ({ matches: true }));

// One `matchMedia` stub for the whole file: the boot pass registers its
// OS-scheme listener on whatever `matchMedia` answers at the moment of the
// first `loadAppearancePreferences()`, so a per-test stub would swallow that
// listener. This one answers `systemScheme.matches` and captures the
// listeners into a hoisted list the boot tests drive directly. The captured
// listeners are never cleared — the module registers them exactly once for
// the whole file, like it does in the browser.
beforeEach(() => {
  systemScheme.matches = true;
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    get matches() { return query === '(prefers-color-scheme: light)' && systemScheme.matches; },
    addEventListener: (_type: string, listener: () => void) => {
      if (query === '(prefers-color-scheme: light)') systemSchemeListeners.push(listener);
    },
    removeEventListener: vi.fn(),
  })));
});

describe('appearance preferences', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.editorTheme;
    document.head.querySelector('meta[name="theme-color"]')?.remove();
    const themeColor = document.createElement('meta');
    themeColor.name = 'theme-color';
    themeColor.content = '#F7F7FA';
    document.head.append(themeColor);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('falls back to the defaults when nothing is stored', () => {
    expect(getThemePreference()).toBe(DEFAULT_THEME_PREFERENCE);
    expect(getAnimationPreference()).toBe(DEFAULT_ANIMATION);
  });

  it('ignores a stored value that is not a known option', () => {
    localStorage.setItem('vibe_theme', 'solarized');
    localStorage.setItem('vibe_animation', 'nebula');

    expect(getThemePreference()).toBe(DEFAULT_THEME_PREFERENCE);
    expect(getAnimationPreference()).toBe(DEFAULT_ANIMATION);
  });

  it('persists the theme choice and paints the resolved palette', () => {
    setThemePreference('dark');

    expect(localStorage.getItem('vibe_theme')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(getThemePreference()).toBe('dark');
  });

  it('stores the light choice and paints what the flag allows', () => {
    // Written against the flag rather than against light: turning the light
    // half off again is what it is there for, and that must not read as a
    // broken test.
    const painted = LIGHT_THEME_READY ? 'light' : 'dark';
    setThemePreference('light');

    expect(localStorage.getItem('vibe_theme')).toBe('light');
    expect(getThemePreference()).toBe('light');
    expect(resolveTheme('light')).toBe(painted);
    expect(document.documentElement.dataset.theme).toBe(painted);
  });

  it('keeps browser chrome in sync with the resolved app theme', () => {
    const themeColor = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');

    setThemePreference('dark');
    expect(themeColor?.content).toBe('#0D0D0D');

    setThemePreference('light');
    expect(themeColor?.content).toBe(LIGHT_THEME_READY ? '#F7F7FA' : '#0D0D0D');
  });

  it('resolves "match system" against the OS preference', () => {
    // The flag is what gates it; with light shipped the OS choice comes through.
    expect(resolveTheme('system')).toBe(LIGHT_THEME_READY ? 'light' : 'dark');
  });

  it('persists the animation choice and maps it to its page', () => {
    setAnimationPreference('galaxy');

    expect(localStorage.getItem('vibe_animation')).toBe('galaxy');
    expect(getAnimationSource()).toBe(ANIMATION_SOURCES.galaxy);
    expect(getAnimationSource('galaxy-ascii')).toBe('/animation/galaxy-ascii.html');
  });

  it('offers the particle galaxy only under the dark palette', () => {
    expect(getAvailableAnimations('dark')).toEqual(['galaxy', 'galaxy-ascii']);
    expect(getAvailableAnimations('light')).toEqual(['galaxy-ascii']);
  });

  it('plays the ASCII field under light without losing a galaxy picked in dark', () => {
    setAnimationPreference('galaxy');

    expect(resolveAnimation('galaxy', 'dark')).toBe('galaxy');
    expect(resolveAnimation('galaxy', 'light')).toBe('galaxy-ascii');
    // The choice itself survives the flip, so going back to dark restores it.
    expect(getAnimationPreference()).toBe('galaxy');
  });

  it('defaults the studio animation to showing and persists a change', () => {
    expect(getStudioAnimationVisible()).toBe(DEFAULT_STUDIO_ANIMATION_VISIBLE);

    setStudioAnimationVisible(false);
    expect(localStorage.getItem('vibe_studio_animation')).toBe('false');
    expect(getStudioAnimationVisible()).toBe(false);

    setStudioAnimationVisible(true);
    expect(getStudioAnimationVisible()).toBe(true);
  });

  it('hands back the chosen animation after the pane has been off', () => {
    // Which animation plays and whether the pane shows one are separate axes
    // on purpose: turning it off and on again must not reset the choice to the
    // default.
    setAnimationPreference('galaxy');
    setStudioAnimationVisible(false);
    setStudioAnimationVisible(true);

    expect(getAnimationPreference()).toBe('galaxy');
  });

  it('does not disturb the editor theme while painting the stored theme at boot', () => {
    document.documentElement.dataset.editorTheme = 'dracula';

    loadAppearancePreferences();

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.dataset.editorTheme).toBe('dracula');
  });

  it('re-establishes the editor palette on a flip, and only on a flip', () => {
    document.documentElement.dataset.editorTheme = 'dracula';
    const painted = LIGHT_THEME_READY ? 'light' : 'dark';

    setThemePreference('light');
    expect(document.documentElement.dataset.editorTheme).toBe(`oddenova-${painted}`);

    // Choosing the palette already showing is not a flip, so a third-party
    // editor theme picked since then survives it.
    document.documentElement.dataset.editorTheme = 'dracula';
    setThemePreference('light');
    expect(document.documentElement.dataset.editorTheme).toBe('dracula');
  });

  it('notifies subscribers on every write and stops after unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAppearance(listener);

    setThemePreference('dark');
    setAnimationPreference('galaxy');
    setStudioAnimationVisible(false);
    expect(listener).toHaveBeenCalledTimes(3);

    unsubscribe();
    setAnimationPreference('galaxy-ascii');
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe('appearance boot', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.editorTheme;
  });

  afterEach(() => vi.unstubAllGlobals());

  it('paints a stored dark preference on the first load before React mounts', async () => {
    localStorage.setItem('vibe_theme', 'dark');
    vi.resetModules();
    // Keep the fresh module's listeners out of the shared window and OS-scheme list.
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: query === '(prefers-color-scheme: light)',
      addEventListener: vi.fn(),
    })));
    const target: EventTarget = window;
    const listen = vi.spyOn(target, 'addEventListener').mockImplementation(() => {});
    try {
      const fresh = await import('../appearance-preferences');
      fresh.loadAppearancePreferences();
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(listen).toHaveBeenCalledWith('storage', expect.any(Function));
      fresh.loadAppearancePreferences();
      expect(listen.mock.calls.filter(([type]) => type === 'storage')).toHaveLength(1);
    } finally {
      listen.mockRestore();
    }
  });

  it('paints a stored light preference before React mounts', () => {
    localStorage.setItem('vibe_theme', 'light');

    loadAppearancePreferences();

    expect(document.documentElement.dataset.theme).toBe(LIGHT_THEME_READY ? 'light' : 'dark');
  });

  it('paints "match system" against the OS scheme at boot', () => {
    localStorage.setItem('vibe_theme', 'system');

    loadAppearancePreferences();

    expect(document.documentElement.dataset.theme).toBe(LIGHT_THEME_READY ? 'light' : 'dark');
  });

  it('falls back to the default palette when the stored preference is not a known option', () => {
    localStorage.setItem('vibe_theme', 'solarized');

    loadAppearancePreferences();

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(getThemePreference()).toBe(DEFAULT_THEME_PREFERENCE);
  });

  it('follows an OS scheme change while matching the system', () => {
    const listener = vi.fn();
    subscribeAppearance(listener);
    systemScheme.matches = false;
    localStorage.setItem('vibe_theme', 'system');
    loadAppearancePreferences();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(0);

    systemScheme.matches = true;
    systemSchemeListeners.forEach((notify) => notify());

    expect(listener).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('keeps an explicit palette through an OS scheme change', () => {
    const listener = vi.fn();
    subscribeAppearance(listener);
    localStorage.setItem('vibe_theme', 'dark');
    loadAppearancePreferences();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(0);

    systemSchemeListeners.forEach((notify) => notify());

    expect(listener).toHaveBeenCalledTimes(0);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

describe('appearance across tabs', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.editorTheme;
  });

  afterEach(() => vi.unstubAllGlobals());

  it('repaints when another tab changes the theme preference', () => {
    loadAppearancePreferences();
    expect(document.documentElement.dataset.theme).toBe('light');

    localStorage.setItem('vibe_theme', 'dark');
    fireStorageEvent('vibe_theme');

    expect(document.documentElement.dataset.theme).toBe('dark');

    localStorage.setItem('vibe_theme', 'light');
    fireStorageEvent('vibe_theme');

    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('notifies subscribers about the arriving change', () => {
    const listener = vi.fn();
    subscribeAppearance(listener);
    loadAppearancePreferences();

    localStorage.setItem('vibe_theme', 'dark');
    fireStorageEvent('vibe_theme');

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('falls back to the default palette when another tab deleted the preference', () => {
    localStorage.setItem('vibe_theme', 'dark');
    loadAppearancePreferences();
    expect(document.documentElement.dataset.theme).toBe('dark');

    localStorage.removeItem('vibe_theme');
    fireStorageEvent('vibe_theme');

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(getThemePreference()).toBe(DEFAULT_THEME_PREFERENCE);
  });

  it('falls back to the default palette when another tab cleared the storage', () => {
    localStorage.setItem('vibe_theme', 'dark');
    loadAppearancePreferences();
    expect(document.documentElement.dataset.theme).toBe('dark');

    // The other tab's clear has already emptied the shared store by the time
    // this tab receives the event, so simulate the arriving half of exactly
    // that: an emptied store and the keyless event it produces.
    localStorage.clear();
    fireStorageEvent(null);

    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('ignores a preference another tab stored under an unknown value', () => {
    loadAppearancePreferences();

    localStorage.setItem('vibe_theme', 'solarized');
    fireStorageEvent('vibe_theme');

    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('does not repaint for a key that is not the theme preference', () => {
    localStorage.setItem('vibe_theme', 'dark');
    loadAppearancePreferences();
    expect(document.documentElement.dataset.theme).toBe('dark');

    const listener = vi.fn();
    subscribeAppearance(listener);

    localStorage.setItem('vibe_animation', 'galaxy');
    fireStorageEvent('vibe_animation');

    expect(listener).toHaveBeenCalledTimes(0);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('reads the arriving change without writing back', () => {
    loadAppearancePreferences();

    localStorage.setItem('vibe_theme', 'dark');
    fireStorageEvent('vibe_theme');

    // The arriving tab re-reads and repaints only; the stored value and any
    // adjacent keys are exactly as the other tab left them.
    expect(localStorage.getItem('vibe_theme')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('notifies once per arriving event no matter how often boot ran', () => {
    const listener = vi.fn();
    subscribeAppearance(listener);

    loadAppearancePreferences();
    loadAppearancePreferences();

    localStorage.setItem('vibe_theme', 'dark');
    fireStorageEvent('vibe_theme');

    expect(listener).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});
