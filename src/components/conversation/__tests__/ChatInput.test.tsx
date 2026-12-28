// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLanguage } from '../../../hooks/useLanguage';
import { setLanguagePreference } from '../../../lib/language-preferences';
import { t } from '../../../lib/i18n';
import LanguageToggle from '../../nav/LanguageToggle';
import ChatInput from '../ChatInput';

import type { HummingInputController } from '../../../hooks/useHummingInput';
import { hummingDraft } from '../../../lib/__tests__/fixtures/humming';
import { setWebSearchEnabled } from '../../../lib/web-search-preference';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Provide localStorage for composer preferences.
if (!globalThis.localStorage) {
  const store: Record<string, string> = {};
  Object.assign(globalThis, {
    localStorage: {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => { store[key] = value; },
      removeItem: (key: string) => { delete store[key]; },
      clear: () => { Object.keys(store).forEach(k => delete store[k]); },
      key: (index: number) => Object.keys(store)[index] ?? null,
      length: () => Object.keys(store).length,
    },
  });
}

const mobileState = vi.hoisted(() => ({ value: false }));
vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: () => mobileState.value,
}));

function renderChatInput(props: Partial<Parameters<typeof ChatInput>[0]> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const defaultProps: Parameters<typeof ChatInput>[0] = {
    isLoading: false,
    engineReady: props.engineStatus === 'ready',
    engineStatus: 'ready',
    onSendText: vi.fn(),
    onReinitEngine: vi.fn(),
  };

  act(() => {
    root.render(<ChatInput {...defaultProps} {...props} />);
  });

  return { container, root };
}

function getSubmitButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!button) throw new Error('send button not found');
  return button;
}

describe('ChatInput keyboard viewport on iOS', () => {
  it('focuses a tap without native scrolling and leaves drag and focused gestures alone', () => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    mobileState.value = true;
    const { container, root } = renderChatInput();
    const textarea = container.querySelector('textarea')!;
    const focus = vi.spyOn(textarea, 'focus');
    const start = () => textarea.dispatchEvent(Object.assign(new Event('touchstart'), { touches: [{}] }));
    const end = () => {
      const event = new Event('touchend', { cancelable: true });
      textarea.dispatchEvent(event);
      return event.defaultPrevented;
    };

    try {
      start();
      textarea.dispatchEvent(new Event('touchmove'));
      expect(end()).toBe(false);
      expect(focus).not.toHaveBeenCalled();

      act(() => {
        start();
        expect(end()).toBe(true);
      });
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(document.activeElement).toBe(textarea);
      expect(textarea.style.transform).toBe('translateY(-100vh)');
      act(() => frames.mock.calls.at(-1)?.[0](0));
      expect(textarea.style.transform).toBe('');

      start();
      expect(end()).toBe(false);
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      container.remove();
      frames.mockRestore();
      userAgent.mockRestore();
      mobileState.value = false;
    }
  });

  it('tolerates small touch jitter within tap slop and cancels beyond it', () => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    mobileState.value = true;
    const { container, root } = renderChatInput();
    const textarea = container.querySelector('textarea')!;
    const focus = vi.spyOn(textarea, 'focus');
    const touch = (type: string, x: number, y: number) =>
      textarea.dispatchEvent(Object.assign(new Event(type), { touches: [{ clientX: x, clientY: y }] }));
    const end = () => {
      const event = new Event('touchend', { cancelable: true });
      textarea.dispatchEvent(event);
      return event.defaultPrevented;
    };

    try {
      // Movement beyond slop cancels tap
      touch('touchstart', 100, 100);
      touch('touchmove', 100, 120);
      expect(end()).toBe(false);
      expect(focus).not.toHaveBeenCalled();

      // Micro-jitter within slop still focuses without native scroll
      act(() => {
        touch('touchstart', 100, 100);
        touch('touchmove', 103, 102);
        expect(end()).toBe(true);
      });
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      act(() => frames.mock.calls.at(-1)?.[0](0));
      expect(textarea.style.transform).toBe('');
    } finally {
      act(() => root.unmount());
      container.remove();
      frames.mockRestore();
      userAgent.mockRestore();
      mobileState.value = false;
    }
  });

  it('skips transform when disabled and restores original transform across re-entrant focuses', () => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    const queue = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    });
    const cancelRaf = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      queue.delete(id);
    });
    mobileState.value = true;
    const disabledRender = renderChatInput({ isLoading: true });
    const enabledRender = renderChatInput();

    try {
      const disabledTextarea = disabledRender.container.querySelector('textarea')!;
      const disabledCard = disabledRender.container.querySelector('.chat-input-surface')!;
      act(() => {
        disabledCard.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
      expect(disabledTextarea.style.transform).toBe('');
      expect(raf).not.toHaveBeenCalled();

      const textarea = enabledRender.container.querySelector('textarea')!;
      const card = enabledRender.container.querySelector('.chat-input-surface')!;
      act(() => {
        card.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
      expect(textarea.style.transform).toBe('translateY(-100vh)');

      act(() => {
        textarea.blur();
        card.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
      expect(cancelRaf).toHaveBeenCalledTimes(1);
      expect(queue.size).toBe(1);

      act(() => {
        for (const cb of [...queue.values()]) cb(0);
      });
      expect(textarea.style.transform).toBe('');
    } finally {
      act(() => disabledRender.root.unmount());
      disabledRender.container.remove();
      act(() => enabledRender.root.unmount());
      enabledRender.container.remove();
      raf.mockRestore();
      cancelRaf.mockRestore();
      userAgent.mockRestore();
      mobileState.value = false;
    }
  });
});

describe('ChatInput engine initialization status', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    mobileState.value = false;
  });

  it.each([false, true])('updates labels without replacing the composer or its draft (mobile=%s)', mobile => {
    mobileState.value = mobile;
    const send = vi.fn();
    function Studio() {
      useLanguage();
      return <>
        <LanguageToggle />
        <ChatInput isLoading={false} engineReady engineStatus="ready" onSendText={send} onReinitEngine={vi.fn()} />
      </>;
    }
    setLanguagePreference('zh');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    try {
      act(() => root.render(<Studio />));
      const input = container.querySelector('textarea')!;
      const toggle = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('switchLanguage')}"]`)!;
      const value = '继续写这一段';
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.setSelectionRange(1, 3);
      });
      for (const language of ['en', 'zh']) {
        act(() => toggle.click());
        expect(document.activeElement).toBe(toggle);
        expect(container.querySelector('textarea')).toBe(input);
        expect(input.value).toBe(value);
        expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
        expect(input.placeholder).toBe(t('inputPlaceholder', language));
        expect(getSubmitButton(container).title).toBe(t('send', language));
        expect(send).not.toHaveBeenCalled();
      }
    } finally {
      act(() => setLanguagePreference('system'));
    }
  });

  it('shows initializing status without retry and keeps send available for text', () => {
    const { container, root } = renderChatInput({
      engineReady: false,
      engineStatus: 'initializing',
      prefill: '先聊聊今天',
    });
    roots.push(root);

    expect(container.textContent).toContain('Initializing...');
    expect(container.querySelector('button[title="Restart engine"]')).toBeNull();
    expect(getSubmitButton(container).disabled).toBe(false);
  });

  it('shows failed status with retry button', () => {
    const onReinitEngine = vi.fn();
    const { container, root } = renderChatInput({
      engineReady: false,
      engineStatus: 'failed',
      onReinitEngine,
    });
    roots.push(root);

    expect(container.textContent).toContain('Engine init failed');
    const retryButton = container.querySelector<HTMLButtonElement>('button[title="Restart engine"]');
    expect(retryButton).not.toBeNull();

    act(() => retryButton?.click());

    expect(onReinitEngine).toHaveBeenCalledOnce();
    expect(getSubmitButton(container).disabled).toBe(true);
  });

  it('hides status and enables send after text input when ready', () => {
    const { container, root } = renderChatInput({
      engineReady: true,
      engineStatus: 'ready',
      prefill: '来一段 house',
    });
    roots.push(root);

    expect(container.textContent).not.toContain('初始化中...');
    expect(container.textContent).not.toContain('初始化失败');
    expect(getSubmitButton(container).disabled).toBe(false);
  });

  it('reports textarea focus changes to the parent', () => {
    const onFocusChange = vi.fn();
    const { container, root } = renderChatInput({
      engineReady: true,
      engineStatus: 'ready',
      onFocusChange,
    });
    roots.push(root);

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea).not.toBeNull();

    act(() => {
      textarea?.focus();
    });

    expect(onFocusChange).toHaveBeenCalledWith(true);

    act(() => {
      textarea?.blur();
    });

    expect(onFocusChange).toHaveBeenCalledWith(false);
  });

  it('always draws the input outline inside the card', () => {
    const { container, root } = renderChatInput();
    roots.push(root);

    const inputCard = container.querySelector('form')?.firstElementChild;
    expect(inputCard?.className).toContain('chat-input-surface');
    expect(inputCard?.className).toContain('chat-input-outline');
    expect(inputCard?.className).toContain('rounded-t-none');
    expect(inputCard?.className).toContain('rounded-b-region');
    expect(inputCard?.className).not.toContain('ring-[#323232]');
  });

  it('focusTrigger 变化时即使 prefill 内容相同也会重新回填输入框', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    const baseProps = {
      isLoading: false,
      engineReady: true,
      engineStatus: 'ready' as const,
      onSendText: vi.fn(),
      onReinitEngine: vi.fn(),
    };

    act(() => {
      root.render(<ChatInput {...baseProps} prefill="来一段 house" focusTrigger={1} />);
    });

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('textarea not found');
    expect(textarea.value).toBe('来一段 house');

    // Simulate user editing the prefilled text
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), 'value')?.set;
    act(() => {
      setter?.call(textarea, '用户编辑后的内容');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(textarea.value).toBe('用户编辑后的内容');

    // Roll back to a message with the same content again: prefill string unchanged, but focusTrigger incremented
    act(() => {
      root.render(<ChatInput {...baseProps} prefill="来一段 house" focusTrigger={2} />);
    });

    expect(textarea.value).toBe('来一段 house');
  });

  it('reveals the Tab key only after each desktop suggestion finishes typing', () => {
    vi.useFakeTimers();
    try {
      const { container, root } = renderChatInput({ suggestions: ['First idea', 'Second idea'] });
      roots.push(root);
      const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
      const tabKey = () => container.querySelector('kbd');

      advance(400);
      expect(container.textContent).toContain('First');
      expect(tabKey()).toBeNull();

      advance(80);
      expect(container.textContent).toContain('First idea');
      expect(tabKey()).toBeNull();
      advance(349);
      expect(tabKey()).toBeNull();
      advance(1);
      expect(tabKey()?.textContent).toBe('Tab');
      expect(container.querySelector('textarea')?.getAttribute('aria-keyshortcuts')).toBe('Tab');

      const key = tabKey()!;
      act(() => key.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
      expect(container.textContent).toContain('Press Tab to fill');
      advance(10_000);
      expect(container.textContent).toContain('First idea');
      expect(tabKey()).toBe(key);

      act(() => key.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })));
      expect(container.textContent).not.toContain('Press Tab to fill');
      expect(key.parentElement?.dataset.motion).toBe('rest');
      advance(5500);
      advance(350);
      advance(400);
      expect(container.textContent).toContain('Second');
      expect(tabKey()).toBeNull();

      advance(80);
      advance(350);
      expect(tabKey()?.textContent).toBe('Tab');
      expect(tabKey()?.parentElement?.dataset.motion).toBe('intro');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a Tab-adopted suggestion as the suggestion entry point', () => {
    const onSendText = vi.fn();
    const { container, root } = renderChatInput({
      onSendText,
      suggestions: ['Try a sparse jazz groove'],
    });
    roots.push(root);
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('textarea not found');

    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      }));
    });
    expect(textarea.value).toBe('Try a sparse jazz groove');

    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }));
    });

    expect(onSendText).toHaveBeenCalledWith('Try a sparse jazz groove', 'suggestion', undefined, undefined, expect.objectContaining({ onAccepted: expect.any(Function) }));
  });

  it('sends an adopted starter suggestion as the user\'s own text', () => {
    const onSendText = vi.fn();
    const { container, root } = renderChatInput({
      onSendText,
      suggestions: ['Try a sparse jazz groove'],
      starterSuggestions: true,
    });
    roots.push(root);
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('textarea not found');

    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });

    expect(onSendText).toHaveBeenCalledWith('Try a sparse jazz groove', 'text', undefined, undefined, expect.objectContaining({ onAccepted: expect.any(Function) }));
  });

  it('reports manually edited text as the text entry point', () => {
    const onSendText = vi.fn();
    const { container, root } = renderChatInput({
      onSendText,
      suggestions: ['Try a sparse jazz groove'],
    });
    roots.push(root);
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('textarea not found');
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), 'value')?.set;

    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      }));
      setter?.call(textarea, 'Try a sparse jazz groove with brushes');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }));
    });

    expect(onSendText).toHaveBeenCalledWith('Try a sparse jazz groove with brushes', 'text', undefined, undefined, expect.objectContaining({ onAccepted: expect.any(Function) }));
  });

  it('shows a delayed Return keycap only while the mobile input is focused', () => {
    mobileState.value = true;
    vi.useFakeTimers();
    try {
      const { container, root } = renderChatInput({ suggestions: ['Jazz'] });
      roots.push(root);
      const form = container.querySelector('form')!;
      const textarea = container.querySelector('textarea')!;

      act(() => { vi.advanceTimersByTime(400); });
      expect(container.textContent).toContain('Jazz');
      expect(container.querySelector('kbd')).toBeNull();

      act(() => form.click());
      expect(document.activeElement).toBe(textarea);
      expect(textarea.value).toBe('');
      expect(container.querySelector('kbd')).toBeNull();
      expect(container.textContent).not.toContain('⏎ to use');

      act(() => { vi.advanceTimersByTime(350); });
      expect(container.querySelector('kbd')?.textContent).toBe('⏎');
      expect(textarea.getAttribute('aria-keyshortcuts')).toBe('Enter');

      act(() => textarea.blur());
      expect(container.querySelector('kbd')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('adopts instead of sending the suggestion when Enter is pressed on an empty mobile input', () => {
    mobileState.value = true;
    const onSendText = vi.fn();
    const { container, root } = renderChatInput({
      onSendText,
      suggestions: ['Try a sparse jazz groove'],
    });
    roots.push(root);
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('textarea not found');

    act(() => textarea.focus());
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }));
    });

    expect(textarea.value).toBe('Try a sparse jazz groove');
    expect(onSendText).not.toHaveBeenCalled();
  });

  it('leaves mobile Enter for text entry instead of submitting choice input', () => {
    mobileState.value = true;
    const onSendText = vi.fn();
    const { container, root } = renderChatInput({
      inputMode: 'choice',
      onSendText,
      suggestions: ['Try a sparse jazz groove'],
    });
    roots.push(root);
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('textarea not found');
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), 'value')?.set;

    act(() => {
      setter?.call(textarea, '1');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    act(() => textarea.dispatchEvent(enter));

    expect(enter.defaultPrevented).toBe(false);
    expect(onSendText).not.toHaveBeenCalled();
  });

  it('shows dedicated copy and disables the suggestion carousel in choice mode', () => {
    const { container, root } = renderChatInput({
      inputMode: 'choice',
      suggestions: ['Try a sparse jazz groove'],
    });
    roots.push(root);
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('textarea not found');

    expect(textarea.placeholder).toBe('Or write your own idea…');
    expect(container.querySelector('kbd')).toBeNull();

    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      }));
    });

    expect(textarea.value).toBe('');
  });


});

describe('ChatInput web search control', () => {
  const roots: Root[] = [];

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    setWebSearchEnabled(false);
    document.body.innerHTML = '';
    localStorage.clear();
  });

  it('defaults to off and shares the toggle across composer mounts without saving it', () => {
    const legacyKey = 'vibe_web_search_enabled';
    localStorage.setItem(legacyKey, 'true');
    const { container, root } = renderChatInput();
    roots.push(root);
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Web search"]')!;

    expect(trigger.getAttribute('aria-pressed')).toBe('false');
    expect(trigger.classList.contains('text-text-secondary')).toBe(true);
    localStorage.removeItem(legacyKey);
    act(() => trigger.click());
    expect(trigger.getAttribute('aria-pressed')).toBe('true');
    expect(trigger.classList.contains('text-brand-accent')).toBe(true);
    expect(localStorage.getItem(legacyKey)).toBeNull();

    const remount = renderChatInput();
    roots.push(remount.root);
    const remountedTrigger = remount.container.querySelector<HTMLButtonElement>('button[aria-label="Web search"]')!;
    expect(remountedTrigger.getAttribute('aria-pressed')).toBe('true');
    act(() => remountedTrigger.click());
    expect(trigger.getAttribute('aria-pressed')).toBe('false');
  });

  it('is disabled while the agent is loading, same as the rest of the input', () => {
    const { container, root } = renderChatInput({ isLoading: true });
    roots.push(root);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Web search"]');
    expect(trigger?.disabled).toBe(true);
  });

  it('is not rendered during replay', () => {
    const { container, root } = renderChatInput({ replayValue: 's("bd")' });
    roots.push(root);

    expect(container.querySelector('button[aria-label="Web search"]')).toBeNull();
  });
});

describe('ChatInput footer focus', () => {
  const roots: Root[] = [];

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    setWebSearchEnabled(false);
    document.body.innerHTML = '';
    localStorage.clear();
  });

  function getTrigger(container: HTMLElement): HTMLButtonElement {
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Web search"]');
    if (!trigger) throw new Error('web search trigger not found');
    return trigger;
  }

  function press(el: Element, type: string, init: PointerEventInit = {}): PointerEvent {
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, ...init });
    act(() => el.dispatchEvent(event));
    return event;
  }

  it('does not focus the textarea when tapping the control while it is unfocused', () => {
    const onFocusChange = vi.fn();
    const { container, root } = renderChatInput({ onFocusChange });
    roots.push(root);
    const textarea = container.querySelector('textarea');

    act(() => getTrigger(container).click());

    expect(document.activeElement).not.toBe(textarea);
    expect(onFocusChange).not.toHaveBeenCalledWith(true);
  });

  it('still focuses the textarea when the card blank area is clicked', () => {
    const onFocusChange = vi.fn();
    const { container, root } = renderChatInput({ onFocusChange });
    roots.push(root);
    const textarea = container.querySelector('textarea');

    const card = container.querySelector<HTMLElement>('.chat-input-surface');
    if (!card) throw new Error('input card not found');
    act(() => card.click());

    expect(document.activeElement).toBe(textarea);
    expect(onFocusChange).toHaveBeenCalledWith(true);
  });

  it('clicking the send button sends without focusing the textarea', () => {
    const onSendText = vi.fn();
    const onFocusChange = vi.fn();
    const { container, root } = renderChatInput({ onSendText, onFocusChange });
    roots.push(root);
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('textarea not found');
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), 'value')?.set;

    act(() => {
      setter?.call(textarea, '来一段 house');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    onFocusChange.mockClear();
    act(() => getSubmitButton(container).click());

    expect(onSendText).toHaveBeenCalledOnce();
    expect(document.activeElement).not.toBe(textarea);
    expect(onFocusChange).not.toHaveBeenCalled();
  });

  it('cancels press defaults on the control while the textarea is focused and keeps text intact', () => {
    const onFocusChange = vi.fn();
    const { container, root } = renderChatInput({ onFocusChange });
    roots.push(root);
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('textarea not found');
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), 'value')?.set;

    act(() => {
      setter?.call(textarea, 'hello world');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => textarea.setSelectionRange(3, 7));
    act(() => textarea.focus());
    expect(onFocusChange).toHaveBeenCalledWith(true);
    onFocusChange.mockClear();

    const trigger = getTrigger(container);
    const pointerDown = press(trigger, 'pointerdown', {
      pointerId: 1,
      isPrimary: true,
      pointerType: 'touch',
      button: 0,
    });
    expect(pointerDown.defaultPrevented).toBe(true);
    act(() => trigger.click());

    expect(document.activeElement).toBe(textarea);
    expect(textarea.value).toBe('hello world');
    expect(textarea.selectionStart).toBe(3);
    expect(textarea.selectionEnd).toBe(7);
    expect(onFocusChange).not.toHaveBeenCalled();
  });

  it('keeps native press defaults while the textarea is unfocused', () => {
    const { container, root } = renderChatInput();
    roots.push(root);

    const pointerDown = press(getTrigger(container), 'pointerdown', {
      pointerId: 1,
      isPrimary: true,
      pointerType: 'touch',
      button: 0,
    });
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    act(() => getTrigger(container).dispatchEvent(mouseDown));

    expect(pointerDown.defaultPrevented).toBe(false);
    expect(mouseDown.defaultPrevented).toBe(false);
  });

  it('preserves editor focus and selection when an automatic copy remounts the composer', () => {
    const editor = document.createElement('textarea');
    document.body.append(editor);
    editor.value = 'setcpm(2';
    editor.focus();
    editor.setSelectionRange(7, 8);
    try {
      const { container, root } = renderChatInput({ focusTrigger: 1, preserveEditorFocus: true });
      roots.push(root);
      expect(document.activeElement).toBe(editor);
      expect([editor.selectionStart, editor.selectionEnd]).toEqual([7, 8]);
      expect(container.querySelector('textarea')?.value).toBe('');
    } finally { editor.remove(); }
  });

  it('still focuses through focusTrigger after the decoupling changes', () => {
    const { container, root } = renderChatInput({ focusTrigger: 1 });
    roots.push(root);
    const textarea = container.querySelector('textarea');

    expect(document.activeElement).toBe(textarea);
  });

  it('does not auto-focus on mobile mount when focusTrigger is already set, but focuses when it increments', () => {
    mobileState.value = true;
    const baseProps = {
      isLoading: false,
      engineReady: true,
      engineStatus: 'ready' as const,
      onSendText: vi.fn(),
      onReinitEngine: vi.fn(),
    };
    const { container, root } = renderChatInput({ ...baseProps, focusTrigger: 1 });
    roots.push(root);

    try {
      const textarea = container.querySelector('textarea');
      expect(textarea).not.toBeNull();
      expect(document.activeElement).not.toBe(textarea);

      act(() => {
        root.render(<ChatInput {...baseProps} focusTrigger={2} />);
      });
      expect(document.activeElement).toBe(textarea);
    } finally {
      mobileState.value = false;
    }
  });
});

describe('ChatInput guide preset on a phone', () => {
  const roots: Root[] = [];

  beforeEach(() => {
    mobileState.value = true;
  });

  afterEach(() => {
    mobileState.value = false;
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
  });

  it('does not pull focus into the read-only preset when the card is tapped', () => {
    const onSend = vi.fn();
    const onFocusChange = vi.fn();
    const { container, root } = renderChatInput({
      onFocusChange,
      presetLock: { text: 'Keep the chords, add a piano run.', busy: false, onSend },
    });
    roots.push(root);
    const card = container.querySelector<HTMLElement>('.chat-input-surface');
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!card || !textarea) throw new Error('chat input not found');

    act(() => card.click());

    expect(document.activeElement).not.toBe(textarea);
    expect(onFocusChange).not.toHaveBeenCalledWith(true);
    // Even a direct tap asks for no keyboard.
    expect(textarea.readOnly).toBe(true);
    expect(textarea.getAttribute('inputmode')).toBe('none');
    expect(container.textContent).not.toContain('Guided practice · preset example');
  });

  it('shows no placeholder or suggestion while the guide runs', () => {
    const { container, root } = renderChatInput({ guided: true, suggestions: ['Try a sparse jazz groove'] });
    roots.push(root);
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('chat input not found');

    expect(textarea.placeholder).toBe('');
    expect(container.textContent).not.toContain('Try a sparse jazz groove');
  });

  it('leaves the stop key unpressable while the guide runs', () => {
    const onStop = vi.fn();
    const { container, root } = renderChatInput({ guided: true, isLoading: true, onStop });
    roots.push(root);
    const stop = container.querySelector<HTMLButtonElement>('button[title="Stop"]');
    if (!stop) throw new Error('stop key not found');

    expect(stop.disabled).toBe(true);
    act(() => stop.click());
    expect(onStop).not.toHaveBeenCalled();
  });

  it('sends the preset once through the real send key and not while it loads', () => {
    const onSend = vi.fn();
    const { container, root } = renderChatInput({
      presetLock: { text: 'Keep the chords, add a piano run.', busy: false, onSend },
    });
    roots.push(root);
    const send = getSubmitButton(container);

    expect(send.dataset.onboardingTarget).toBe('send');
    act(() => send.click());
    expect(onSend).toHaveBeenCalledTimes(1);

    act(() => {
      root.render(
        <ChatInput
          isLoading={false}
          engineReady
          onSendText={vi.fn()}
          onReinitEngine={vi.fn()}
          presetLock={{ text: 'Keep the chords, add a piano run.', busy: true, onSend }}
        />,
      );
    });
    expect(getSubmitButton(container).disabled).toBe(true);
    act(() => getSubmitButton(container).click());
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});

describe('rollback image draft', () => {
  it('restores an image-only draft and lets the user remove it', async () => {
    const image = { id: 'img', name: 'score.jpg', path: 'owner/img.jpg', mimeType: 'image/jpeg', width: 100, height: 100, size: 100 };
    const onSendText = vi.fn();
    const { container, root } = renderChatInput({ prefill: '', prefillImages: [image], focusTrigger: 1, onSendText });
    await act(async () => { await Promise.resolve(); });
    expect(getSubmitButton(container).disabled).toBe(false);
    const remove = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Remove score.jpg'))!;
    act(() => remove.click());
    expect(getSubmitButton(container).disabled).toBe(true);
    act(() => root.unmount()); container.remove();
  });
});

describe('ChatInput humming recording controls', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    mobileState.value = false;
  });

  function controller(patch: Partial<HummingInputController> = {}): HummingInputController {
    return {
      draft: null,
      earlierTakes: [],
      audioUrl: null,
      isPersistent: true,
      isStarting: false,
      isRecording: false,
      recordingStream: null,
      recordingElapsedSeconds: 0,
      isFinalizingRecording: false,
      isRerecording: false,
      isSubmitting: false,
      isSavingDraft: false,
      isSavingReplacement: false,
      error: null,
      replacementCandidate: null,
      replacementAudioUrl: null,
      canRecord: true,
      startRecording: vi.fn(),
      cancelRecording: vi.fn(),
      stopRecording: vi.fn(),
      reRecord: vi.fn(),
      cancelRerecord: vi.fn(),
      retrySaveReplacement: vi.fn(async () => false),
      useOriginalRecording: vi.fn(),
      retrySave: vi.fn(async () => false),
      discard: vi.fn(),
      cancelSubmission: vi.fn(),
      restoreAttachment: vi.fn(async () => false),
      submit: vi.fn(async () => false),
      ...patch,
    };
  }

  it('shows all three composer labels immediately on mouse hover and hides them on leave', () => {
    const { container, root } = renderChatInput({ humming: controller() });
    roots.push(root);

    for (const [name, label] of [
      ['Add image', 'Add image'],
      ['Web search', 'Web search'],
      ['Choose recording mode', 'Voice input'],
    ]) {
      const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
      expect(button.hasAttribute('title')).toBe(false);
      act(() => button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(label);
      act(() => button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })));
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
    }
  });

  it.each([false, true])('opens the recording menu and starts humming only after selection (mobile: %s)', mobile => {
    mobileState.value = mobile;
    const humming = controller();
    const { container, root } = renderChatInput({ humming });
    roots.push(root);
    const button = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    expect(button).not.toBeNull();
    act(() => button!.click());
    const items = container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect(items).toHaveLength(2);
    expect(humming.startRecording).not.toHaveBeenCalled();
    act(() => items[1].click());
    expect(humming.startRecording).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it('keeps humming input available after a numbered-choice reply', () => {
    const humming = controller();
    const { container, root } = renderChatInput({ humming, inputMode: 'choice' });
    roots.push(root);
    act(() => container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
    const items = container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect(items).toHaveLength(2);
    act(() => items[1].click());
    expect(humming.startRecording).toHaveBeenCalledOnce();
  });

  it('puts cancel, level dots, and stop next to the disabled send button', () => {
    const humming = controller({ isRecording: true, recordingElapsedSeconds: 8, canRecord: false });
    const { container, root } = renderChatInput({ humming, prefill: '写入这段旋律' });
    roots.push(root);

    expect(container.textContent).toContain('Recording');
    const stop = container.querySelector<HTMLButtonElement>('button[aria-label="Stop recording"]');
    const cancel = container.querySelector<HTMLButtonElement>('button[aria-label="Discard recording"]');
    const send = getSubmitButton(container);
    const pill = stop?.closest('[data-expanded="true"]');
    expect(pill?.querySelector('[role="timer"]')?.textContent).toBe('0:08');
    expect(pill?.contains(cancel)).toBe(true);
    expect(pill?.querySelector('svg path[stroke-linecap="round"]')).not.toBeNull();
    expect(pill?.parentElement?.nextElementSibling).toBe(send);
    expect(send.querySelector('.lucide-mic-vocal')).not.toBeNull();
    expect(send.disabled).toBe(true);
    expect(container.querySelector('button[aria-haspopup="menu"]')).toBeNull();
    act(() => cancel?.click());
    expect(humming.cancelRecording).toHaveBeenCalledOnce();
    act(() => stop?.click());
    expect(humming.stopRecording).toHaveBeenCalledOnce();
  });

  it('replaces the humming waveform with a receiving status while the take is saved', () => {
    const { container, root } = renderChatInput({ humming: controller({ isFinalizingRecording: true }) });
    roots.push(root);

    const pill = container.querySelector('[data-capture-phase="receiving"]');
    expect(pill?.querySelector('[role="status"]')?.textContent).toBe('Receiving');
    expect(pill?.querySelector('.chat-recording-waveform')).toBeNull();
    expect(pill?.querySelector('.lucide-loader-circle')?.classList.contains('animate-spin')).toBe(true);
    expect(pill?.querySelector<HTMLButtonElement>('.chat-recording-pill-action')?.disabled).toBe(true);
    expect(getSubmitButton(container).disabled).toBe(true);
  });

  it.each([true, false])('records in choice mode and transcribes through the official service (Audio Session API: %s)', async (hasAudioSession) => {
    const stopTrack = vi.fn();
    const audioSession = { type: 'playback' };
    const getUserMedia = vi.fn(async () => {
      if (hasAudioSession && audioSession.type !== 'play-and-record') {
        throw new DOMException('Incompatible audio session', 'InvalidStateError');
      }
      return { getTracks: () => [{ stop: stopTrack }] };
    });
    const start = vi.fn();
    let finishRecording = () => {};
    class TestMediaRecorder {
      static isTypeSupported() { return false; }
      state = 'inactive';
      mimeType = '';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start(...args: [timeslice?: number]) { start(...args); this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        finishRecording = () => {
          this.ondataavailable?.({ data: new Blob(['voice'], { type: 'audio/ogg' }) });
          this.onstop?.();
        };
      }
    }
    vi.stubGlobal('navigator', { audioSession: hasAudioSession ? audioSession : undefined, mediaDevices: { getUserMedia } });
    vi.stubGlobal('MediaRecorder', TestMediaRecorder);
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ text: 'add drums' }));
    vi.stubGlobal('fetch', fetchMock);
    const previousProvider = localStorage.getItem('vibe_provider');
    const previousKey = localStorage.getItem('vibe_api_key_deepseek');
    localStorage.setItem('vibe_provider', 'openai');
    localStorage.setItem('vibe_api_key_deepseek', 'saved-deepseek-key');
    try {
      const { container, root } = renderChatInput({ humming: controller(), inputMode: 'choice', prefill: 'Voice prompt' });
      roots.push(root);
      const field = container.querySelector('textarea')!;
      const recordButton = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
      act(() => recordButton.click());
      await act(async () => container.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());

      expect(getUserMedia).toHaveBeenCalledOnce();
      expect(start.mock.calls).toEqual([[]]);
      expect(document.activeElement).toBe(recordButton);
      expect(field.readOnly).toBe(true);
      expect(container.textContent).toContain('Recording voice');
      expect(container.querySelector('button[aria-label="Stop recording"]')).toBe(recordButton);
      expect(recordButton.parentElement?.getAttribute('data-expanded')).toBe('true');
      expect(recordButton.parentElement?.querySelector('[role="timer"]')?.textContent).toBe('0:00');
      expect(getSubmitButton(container).disabled).toBe(true);
      expect(getSubmitButton(container).querySelector('.lucide-message-circle-more')).not.toBeNull();
      act(() => recordButton.click());
      expect(recordButton.parentElement?.getAttribute('data-capture-phase')).toBe('receiving');
      expect(recordButton.getAttribute('aria-label')).toBe('Receiving');
      expect(document.activeElement).toBe(container.querySelector('button[aria-label="Cancel recognition"]'));
      expect(field.readOnly).toBe(true);
      expect(container.querySelector('.chat-recording-waveform')).toBeNull();
      expect(container.querySelector('.chat-recording-pill-progress .animate-spin')).not.toBeNull();
      expect(getSubmitButton(container).disabled).toBe(true);

      await act(async () => finishRecording());
      expect(stopTrack).toHaveBeenCalledOnce();
      expect(audioSession.type).toBe('playback');
      // A key and provider saved before models were closed to users are not used.
      expect(fetchMock).toHaveBeenCalledWith('/api/official/v1/tools/asr', expect.anything());
      expect(JSON.stringify(fetchMock.mock.calls[0][1])).not.toContain('saved-deepseek-key');
      expect(field.value).toBe('Voice prompt add drums');
      expect(field.readOnly).toBe(false);
      expect(document.activeElement).toBe(field);
      expect(container.querySelector('button[aria-haspopup="menu"]')).toBe(recordButton);
      expect(recordButton.parentElement?.getAttribute('data-expanded')).toBe('false');
      expect(getSubmitButton(container).disabled).toBe(false);
      expect(getSubmitButton(container).querySelector('.lucide-message-circle-more')).toBeNull();
    } finally {
      if (previousProvider === null) localStorage.removeItem('vibe_provider');
      else localStorage.setItem('vibe_provider', previousProvider);
      if (previousKey === null) localStorage.removeItem('vibe_api_key_deepseek');
      else localStorage.setItem('vibe_api_key_deepseek', previousKey);
      vi.unstubAllGlobals();
    }
  });

  it.each(['same', 'different', 'none'])('protects rollback after a delayed humming send with %s original image', async original => {
    const image = { id: 'img', name: 'score.jpg', path: 'owner/img.jpg', mimeType: 'image/jpeg', width: 100, height: 100, size: 100 };
    let finish!: (accepted: boolean) => void;
    const pending = new Promise<boolean>(resolve => { finish = resolve; });
    const humming = controller({ draft: hummingDraft(), submit: async (_t, _e, _i, accept) => { await pending; accept?.(); return true; } });
    const props = { humming, prefill: 'same', isLoading: false, engineReady: true, onSendText: vi.fn(), onReinitEngine: vi.fn() };
    const pictures = [image];
    const { container, root } = renderChatInput({ ...props, focusTrigger: 1, prefillImages: original === 'none'
      ? undefined : original === 'same' ? pictures : [{ ...image, id: 'old' }] });
    roots.push(root);
    act(() => getSubmitButton(container).click());
    act(() => root.render(<ChatInput {...props} focusTrigger={2} prefillImages={pictures} />));
    await act(async () => finish(true));
    expect(container.querySelector('textarea')?.value).toBe('same');
    expect(container.textContent).toContain('Remove score.jpg');
  });

  it('submits the image with the humming draft and clears it only on acceptance', async () => {
    const image = { id: 'img', name: 'score.jpg', path: 'owner/img.jpg', mimeType: 'image/jpeg', width: 100, height: 100, size: 100 };
    const submit = vi.fn<HummingInputController['submit']>().mockResolvedValueOnce(false).mockImplementationOnce(async (_t, _e, _i, accept) => { accept?.(); return true; });
    const humming = controller({ draft: hummingDraft(), audioUrl: 'blob:draft', canRecord: false, submit });
    const { container, root } = renderChatInput({ humming, prefill: '', prefillImages: [image], focusTrigger: 1 });
    roots.push(root);
    for (const accepted of [false, true]) {
      await act(async () => { getSubmitButton(container).click(); });
      expect(submit).toHaveBeenLastCalledWith('Write out this melody', 'text', [image], expect.any(Function));
      expect(container.textContent?.includes('Remove score.jpg')).toBe(!accepted);
    }
  });

  it('shows a compact recording above the text field and sends it through the existing attachment path', () => {
    const humming = controller({ draft: hummingDraft(), audioUrl: 'blob:draft', canRecord: false });
    const { container, root } = renderChatInput({ humming });
    roots.push(root);

    const card = container.querySelector('[data-humming-audio-player]')!;
    const field = container.querySelector('textarea')!;
    expect(card.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.querySelector('[aria-label="Play Humming 01"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Analysis result"]')).toBeNull();
    expect([...container.querySelectorAll('button')].map(button => button.textContent?.trim()))
      .not.toContain('Analyze');
    act(() => getSubmitButton(container).click());
    expect(humming.submit).toHaveBeenCalledWith('Write out this melody', 'text', undefined, expect.any(Function));
  });

  it('keeps recognition progress and cancellation on the recording card', () => {
    const humming = controller({
      draft: hummingDraft(), audioUrl: 'blob:draft', isSubmitting: true, canRecord: false,
    });
    const { container, root } = renderChatInput({ humming });
    roots.push(root);

    const card = container.querySelector('[data-humming-audio-player]')!;
    expect(card.querySelector('.lucide-loader-circle')).not.toBeNull();
    expect(container.textContent).not.toContain('Requesting analysis from the agent');
    act(() => card.querySelector<HTMLButtonElement>('[aria-label="Cancel recognition"]')!.click());
    expect(humming.cancelSubmission).toHaveBeenCalledOnce();
    expect(getSubmitButton(container).disabled).toBe(true);
  });

  it('appends a second card in the same row and removes each take by ID', () => {
    const first = hummingDraft();
    const second = { ...hummingDraft(), id: '22222222-2222-4222-8222-222222222222' };
    const humming = controller({
      draft: second, audioUrl: 'blob:second',
      earlierTakes: [{ draft: first, audioUrl: 'blob:first', isPersistent: true }],
    });
    const { container, root } = renderChatInput({ humming });
    roots.push(root);

    const [firstCard, secondCard] = container.querySelectorAll('[data-humming-audio-player]');
    expect(firstCard.parentElement).toBe(secondCard.parentElement);
    expect(firstCard.querySelector('[aria-label="Play Humming 01"]')).not.toBeNull();
    expect(secondCard.querySelector('[aria-label="Play Humming 02"]')).not.toBeNull();
    act(() => firstCard.querySelector<HTMLButtonElement>('[aria-label="Delete recording"]')!.click());
    expect(humming.discard).toHaveBeenCalledWith(first.id);
    act(() => container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
    act(() => container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[1].click());
    expect(humming.startRecording).toHaveBeenCalledOnce();
  });

  it('can dismiss an unsaved replacement from its own card', () => {
    const humming = controller({
      draft: hummingDraft(), audioUrl: 'blob:original', canRecord: false,
      replacementCandidate: { ...hummingDraft(), id: '22222222-2222-4222-8222-222222222222' },
      replacementAudioUrl: 'blob:candidate', error: 'replacement_storage_unavailable',
    });
    const { container, root } = renderChatInput({ humming });
    roots.push(root);

    const [, candidate] = container.querySelectorAll('[data-humming-audio-player]');
    expect(candidate.querySelector('[aria-label="Play Humming 02"]')).not.toBeNull();
    act(() => candidate.querySelector<HTMLButtonElement>('[aria-label="Delete recording"]')!.click());
    expect(humming.useOriginalRecording).toHaveBeenCalledOnce();
    expect(humming.discard).not.toHaveBeenCalled();
  });
});

it.each([true, false])('shows web and image controls without a provider label in Codex mode (mobile %s)', mobile => {
  const previous = window.location.href;
  window.history.replaceState(null, '', '/?agent=codex');
  mobileState.value = mobile;
  const { container, root } = renderChatInput();
  try {
    expect(container.textContent).not.toMatch(/本机 Codex Agent|本地 Codex|Local Codex/);
    expect(container.querySelector('button[aria-pressed]')).toBeTruthy();
    expect(container.querySelector('input[type="file"]')).toBeTruthy();
    expect(container.querySelector('textarea')).toBeTruthy();
  } finally {
    act(() => root.unmount());
    container.remove();
    mobileState.value = false;
    window.history.replaceState(null, '', previous);
  }
});
