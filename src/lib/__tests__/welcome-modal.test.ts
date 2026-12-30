import { describe, expect, it, vi } from 'vitest';
import {
  WELCOME_SEEN_KEY,
  hasSeenWelcome,
  markWelcomeSeen,
  shouldAutoOpenWelcomeModal,
} from '../welcome-modal';

function makeStorage(initial?: Record<string, string>): Storage {
  const store = new Map(Object.entries(initial ?? {}));
  return {
    get length() { return store.size; },
    clear: vi.fn(() => store.clear()),
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    key: vi.fn((index: number) => [...store.keys()][index] ?? null),
    removeItem: vi.fn((key: string) => { store.delete(key); }),
    setItem: vi.fn((key: string, value: string) => { store.set(key, value); }),
  };
}

describe('first-entry welcome modal state', () => {
  it.each([
    { label: 'first visit to home', isTopWindow: true, hasSeenWelcome: false, pathname: '/' },
    { label: 'repeat visit to home', isTopWindow: true, hasSeenWelcome: true, pathname: '/' },
    { label: 'embedded iframe visit', isTopWindow: false, hasSeenWelcome: false, pathname: '/' },
    { label: 'share route visit', isTopWindow: true, hasSeenWelcome: false, pathname: '/s/share123' },
    { label: 'other top-level route', isTopWindow: true, hasSeenWelcome: false, pathname: '/explore' },
  ])('never auto-opens the welcome login modal: $label', ({ isTopWindow, hasSeenWelcome: seen, pathname }) => {
    expect(shouldAutoOpenWelcomeModal({
      isTopWindow,
      hasSeenWelcome: seen,
      pathname,
    })).toBe(false);
  });

  it('records the welcome as seen in local storage', () => {
    const storage = makeStorage();

    expect(hasSeenWelcome(storage)).toBe(false);
    markWelcomeSeen(storage);

    expect(storage.setItem).toHaveBeenCalledWith(WELCOME_SEEN_KEY, '1');
    expect(hasSeenWelcome(storage)).toBe(true);
  });

  it('handles inaccessible storage without throwing', () => {
    const failingStorage = {
      ...makeStorage(),
      getItem: vi.fn(() => { throw new DOMException('Blocked', 'SecurityError'); }),
      setItem: vi.fn(() => { throw new DOMException('Blocked', 'SecurityError'); }),
    };

    expect(hasSeenWelcome(failingStorage)).toBe(false);
    expect(() => markWelcomeSeen(failingStorage)).not.toThrow();
  });
});
