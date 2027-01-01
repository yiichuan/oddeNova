// @vitest-environment happy-dom
import * as fakeIDB from 'fake-indexeddb';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Entry (main.tsx) routing and bootstrap contract. main.tsx executes its
 * side effects at import time, so every case re-imports it under fresh
 * module mocks. The App and LearnPage modules are mocked as plain default
 * components; persona initialisation and the appearance/editor preference
 * loaders are order-observing spies.
 */

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  initPersonaCache: vi.fn(async () => {
    mocks.order.push('persona');
  }),
  loadAppearancePreferences: vi.fn(() => {
    mocks.order.push('appearance');
  }),
  loadEditorPreferences: vi.fn(() => {
    mocks.order.push('editor');
  }),
  consumeBridgeHash: vi.fn(() => {
    mocks.order.push('bridge');
  }),
  initializeAnalytics: vi.fn(),
  App: vi.fn(() => {
    mocks.order.push('render-app');
    return <div data-testid="mock-app" />;
  }),
  LearnPage: vi.fn(() => <div data-testid="mock-learn" />),
}));

vi.mock('../lib/persona-storage', () => ({
  initPersonaCache: mocks.initPersonaCache,
}));
vi.mock('../lib/appearance-preferences', () => ({
  loadAppearancePreferences: mocks.loadAppearancePreferences,
}));
vi.mock('../lib/editor-preferences', () => ({
  loadEditorPreferences: mocks.loadEditorPreferences,
}));
vi.mock('../lib/oddenova-bridge', () => ({
  consumeOddeNovaBridgeBootstrapHash: mocks.consumeBridgeHash,
}));
vi.mock('../lib/analytics', () => ({
  initializeAnalytics: mocks.initializeAnalytics,
}));
// Lazy module graph behind App: its import must not reach the real components.
vi.mock('../App', () => ({ default: mocks.App }));
vi.mock('../learn/LearnPage', () => ({ default: mocks.LearnPage }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function importEntry(): Promise<void> {
  vi.resetModules();
  const { act } = await import('react');
  await act(async () => { await import('../main'); });
  // Let the dynamic import chain settle inside act.
  await actFlush();
}

async function actFlush(): Promise<void> {
  const { act } = await import('react');
  for (let i = 0; i < 25; i++) {
    await act(async () => {
      await Promise.resolve();
      await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    });
  }
}

describe('entry bootstrap', () => {
  beforeEach(() => {
    mocks.order.length = 0;
    mocks.initPersonaCache.mockClear().mockImplementation(async () => {
      mocks.order.push('persona');
    });
    mocks.App.mockClear();
    mocks.LearnPage.mockClear();
    document.body.innerHTML = '<div id="root"></div>';
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.removeItem('vibe_lang');
  });

  it('restores preferences before doing anything else, then mounts the app for the studio path', async () => {
    await importEntry();

    expect(mocks.order.slice(0, 3)).toEqual(['appearance', 'editor', 'bridge']);
    expect(mocks.order).toContain('persona');
    expect(document.querySelector('[data-testid="mock-app"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mock-learn"]')).toBeNull();
    // The persona initialisation completed before the app rendered.
    expect(mocks.order.indexOf('persona')).toBeLessThan(mocks.order.indexOf('render-app'));
  });

  it('mounts the tutorial for the /learn path and skips persona initialisation', async () => {
    window.history.replaceState(null, '', '/learn/strings/first-lesson');
    await importEntry();

    expect(document.querySelector('[data-testid="mock-learn"]')).not.toBeNull();
    expect(mocks.initPersonaCache).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="mock-app"]')).toBeNull();
  });

  it('still renders the app when persona initialisation fails', async () => {
    mocks.initPersonaCache.mockRejectedValue(new Error('IndexedDB unavailable'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await importEntry();

    expect(document.querySelector('[data-testid="mock-app"]')).not.toBeNull();
    expect(document.querySelector('[data-entry-error]')).toBeNull();
    errorSpy.mockRestore();
  });

  it.each(['blocked', 'queued', 'temporary'] as const)('handles a %s startup without reloading', async scenario => {
    vi.resetModules();
    for (const [name, value] of Object.entries(fakeIDB)) {
      if (name.startsWith('IDB')) vi.stubGlobal(name, value);
    }
    vi.stubGlobal('indexedDB', new fakeIDB.IDBFactory());
    localStorage.setItem('vibe_lang', scenario === 'temporary' ? 'en' : 'zh');
    const { act } = await import('react');
    const { openDB } = await import('idb');
    const storage = await import('../lib/session-storage');
    const recovery = vi.spyOn(await import('../lib/entry-view'), 'storageRecoveryView');
    const persona = await vi.importActual<typeof import('../lib/persona-storage')>('../lib/persona-storage');
    const old = await openDB('oddenova-db', 7, {
      upgrade(db) {
        void db.createObjectStore('personas', { keyPath: 'id' }).put({ id: 'p', name: 'Studio', prompt: '' });
        void db.createObjectStore('settings', { keyPath: 'key' }).put({ key: 'activePersonaId', value: 'p' });
      },
    });
    try {
      if (scenario === 'queued') {
        const head = indexedDB.open('oddenova-db', 9);
        await new Promise<void>(resolve => { head.onblocked = () => resolve(); });
        head.onsuccess = () => head.result.close();
      }
      const open = vi.spyOn(indexedDB, 'open');
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let blocked: Promise<void> | undefined;
      mocks.initPersonaCache.mockImplementation(() => {
        const startup = persona.initPersonaCache();
        const request = open.mock.results[0].value as IDBOpenDBRequest;
        blocked = new Promise<void>(resolve => request.addEventListener('blocked', () => resolve()));
        return startup;
      });
      await act(async () => { await import('../main'); });
      if (scenario !== 'queued') await blocked;
      await act(async () => { await vi.advanceTimersByTimeAsync(scenario === 'queued' ? 8_000 : 2_000); });
      expect(document.querySelector('[data-entry-reload]')).not.toBeNull();
      expect(mocks.App).not.toHaveBeenCalled();
      expect(document.body.textContent).toMatch(/不会保存在此设备|save new work on this device/);
      vi.useRealTimers();
      if (scenario === 'temporary') {
        expect(document.body.textContent).toContain('continue automatically without reloading');
        await act(async () => document.querySelector<HTMLButtonElement>('[data-entry-temporary]')!.click());
        await actFlush();
        expect(mocks.App).toHaveBeenCalledOnce();
        const request = open.mock.results[0].value as IDBOpenDBRequest;
        const late = new Promise<void>(resolve => request.addEventListener('success', () => resolve()));
        old.close();
        await late;
        expect(() => request.result.transaction('settings')).toThrow();
        expect(storage.isSessionStoragePersistent()).toBe(false);
      } else {
        expect(document.body.textContent).toContain(scenario === 'blocked'
          ? '同一网站较早打开的标签页正在占用' : '可能是同一网站较早打开的标签页');
        expect(document.body.textContent).toContain('本页会自动继续，无需刷新');
        await act(async () => { old.close(); await persona.initPersonaCache(); });
        await actFlush();
        if (scenario === 'blocked') {
          const index = recovery.mock.calls.findIndex(([issue]) => issue === 'upgrading');
          expect(index).toBeGreaterThan(0);
          const { renderToStaticMarkup } = await import('react-dom/server');
          const upgrading = renderToStaticMarkup(recovery.mock.results[index].value);
          expect(upgrading).toContain('正在升级本地数据');
          expect(upgrading).not.toContain('正在占用');
        }
        expect(persona.getActivePersonaSync().id).toBe('p');
        expect(storage.isSessionStoragePersistent()).toBe(true);
      }
      expect(open).toHaveBeenCalledOnce();
      expect(mocks.App).toHaveBeenCalledOnce();
      expect(document.querySelector('[data-entry-error]')).toBeNull();
      expect(document.querySelector('[data-testid="mock-app"]')).not.toBeNull();
    } finally {
      old.close();
      storage.getStorageDb()?.close();
    }
  });

  it('shows the entry error view when the App chunk fails to load', async () => {
    vi.resetModules();
    vi.doMock('../App', () => {
      throw new Error('chunk 404 (stale deploy)');
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await import('../main');
    await actFlush();

    expect(document.querySelector('[data-entry-error]')).not.toBeNull();
    expect(document.querySelector('[data-entry-reload]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mock-app"]')).toBeNull();
    errorSpy.mockRestore();
  });
});
