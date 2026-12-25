// @vitest-environment happy-dom

import { act, useState, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '../lib/i18n';
import LocalToolsBubble from './LocalToolsBubble';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

function renderBubble(props: Partial<ComponentProps<typeof LocalToolsBubble>> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  function TestBubble() {
    const [hidden, setHidden] = useState(false);
    return (
      <LocalToolsBubble
        mobile={false}
        hidden={hidden}
        onHiddenChange={setHidden}
        download={async () => false}
        read={async () => null}
        {...props}
      />
    );
  }
  act(() => root.render(<TestBubble />));
  return { container };
}

function trigger(container: HTMLElement) {
  return container.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
}

function drag(button: HTMLButtonElement, from: number, to: number, finish = 'pointerup') {
  button.setPointerCapture = vi.fn();
  act(() => {
    for (const [type, clientX] of [['pointerdown', from], ['pointermove', to], [finish, to]] as const) {
      button.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX, button: 0 }));
    }
    if (finish === 'pointerup') {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    }
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('LocalToolsBubble', () => {
  it('reveals only the two trace actions and reports an empty export', async () => {
    const download = vi.fn(async () => false);
    const { container } = renderBubble({ mobile: true, download });
    expect(container.textContent).not.toContain(t('agentTraceExport'));

    act(() => trigger(container).click());
    const actions = container.querySelectorAll<HTMLButtonElement>('section button');
    expect(Array.from(actions, action => action.textContent)).toEqual([t('agentTraceView'), t('agentTraceExport')]);
    expect(container.querySelector('section a')).toBeNull();
    await act(async () => actions[1].click());
    expect(download).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="status"]')?.textContent).toBe(t('agentTraceEmpty'));

    act(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    expect(trigger(container).getAttribute('aria-expanded')).toBe('false');
  });

  it('docks on a right drag, then restores by click or left drag without opening the tools', () => {
    const { container } = renderBubble();
    const button = trigger(container);
    act(() => button.click());
    expect(button.getAttribute('aria-expanded')).toBe('true');

    drag(button, 50, 95);
    expect(button.getAttribute('aria-label')).toBe(t('localToolsReveal'));
    expect(button.getAttribute('aria-expanded')).toBe('false');

    drag(button, 95, 50);
    expect(button.getAttribute('aria-label')).toBe(t('localTools'));
    expect(button.getAttribute('aria-expanded')).toBe('false');

    drag(button, 50, 95);
    act(() => button.click());
    expect(button.getAttribute('aria-label')).toBe(t('localTools'));
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps ordinary clicks and cancels an interrupted drag', () => {
    const { container } = renderBubble({ mobile: true });
    const button = trigger(container);
    drag(button, 50, 90, 'pointercancel');
    expect(button.getAttribute('aria-label')).toBe(t('localTools'));
    expect(button.style.translate).toBe('');

    drag(button, 50, 52);
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('opens the current trace on demand and can select an earlier round without exporting', async () => {
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true; });
    const download = vi.fn(async () => true);
    const read = vi.fn(async () => ({
      version: 1,
      sessionId: 's-1',
      exportedAt: 3000,
      retentionDays: 7,
      recordedFrom: 1000,
      recordedThrough: 3000,
      lastRecordsRemovedAt: null,
      turns: [
        { id: 'older', startedAt: 1000, finishedAt: 2000, omittedEvents: 0, events: [
          { from: 'session' as const, label: '候选版本超出授权范围', failed: true, elapsedMs: 20,
            data: { reason: 'stack_suffix_changed' } },
        ] },
        { id: 'latest', startedAt: 2000, finishedAt: 3000, omittedEvents: 0, events: [
          { from: 'router' as const, label: '完成最新一轮', elapsedMs: 10 },
        ] },
      ],
    }));
    const { container } = renderBubble({ download, read });
    act(() => trigger(container).click());
    expect(read).not.toHaveBeenCalled();

    const button = [...container.querySelectorAll('button')].find(item => item.textContent === t('agentTraceView'));
    expect(button).toBeDefined();
    await act(async () => {
      button?.click();
      await import('../components/conversation/AgentTraceDialog');
    });
    expect(document.querySelector('dialog[open]')).not.toBeNull();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(dialog.textContent).toContain('完成最新一轮');
    expect(read).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();

    const select = dialog.querySelector('select')!;
    act(() => {
      select.value = 'older';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const details = dialog.querySelector('details')!;
    expect(details.querySelector('summary')?.textContent).toBe('候选版本超出授权范围');
    act(() => {
      details.open = true;
      details.dispatchEvent(new Event('toggle', { bubbles: true }));
    });
    expect(details.querySelector('pre')?.textContent).toContain('stack_suffix_changed');
    act(() => dialog.querySelector<HTMLButtonElement>('button[aria-label="' + t('close') + '"]')?.click());
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('refreshes a running trace and stops when the turn finishes', async () => {
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true; });
    const report = { version: 1, sessionId: 'live', exportedAt: 0, retentionDays: 7, recordedFrom: 0,
      recordedThrough: 0, lastRecordsRemovedAt: null, turns: [] };
    const read = vi.fn(async () => ({ ...report, active: false })).mockResolvedValueOnce({ ...report, active: true });
    vi.useFakeTimers();
    try {
      const { container } = renderBubble({ read });
      act(() => trigger(container).click());
      await act(async () => container.querySelector<HTMLButtonElement>('section button')!.click());
      expect(read).toHaveBeenCalledOnce();
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(read).toHaveBeenCalledTimes(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
