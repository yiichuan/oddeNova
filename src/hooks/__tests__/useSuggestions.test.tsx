// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/suggestions', () => ({
  STATIC_SUGGESTIONS: ['static one', 'static two', 'static three'],
}));

import { STATIC_SUGGESTIONS } from '../../services/suggestions';
import { useSuggestions } from '../useSuggestions';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Probe({
  props,
  onValue,
}: {
  props: Partial<Parameters<typeof useSuggestions>[0]>;
  onValue?: (value: ReturnType<typeof useSuggestions>) => void;
}) {
  const value = useSuggestions({
    key: props.key ?? 'session-1',
    currentCode: props.currentCode ?? 's("bd")',
    ...props,
  });
  onValue?.(value);
  return null;
}

function renderProbe(
  props: Partial<Parameters<typeof useSuggestions>[0]> & {
    onValue?: (value: ReturnType<typeof useSuggestions>) => void;
  } = {},
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  let latest: ReturnType<typeof useSuggestions> | undefined;

  const render = (next: typeof props) => {
    act(() => {
      root.render(
        <Probe
          props={next}
          onValue={(value) => {
            latest = value;
            next.onValue?.(value);
          }}
        />,
      );
    });
  };

  render(props);
  return {
    root,
    latest: () => latest,
    rerender: render,
  };
}

describe('useSuggestions', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  it('restores persisted suggestions generated for the current code', () => {
    let latest: ReturnType<typeof useSuggestions> | undefined;
    const { root } = renderProbe({
      currentCode: 's("bd sd")',
      persisted: { forCode: 's("bd sd")', items: ['加入贝斯', '让鼓点更密'] },
      onValue: (v) => { latest = v; },
    });
    roots.push(root);

    expect(latest?.suggestions).toEqual(['加入贝斯', '让鼓点更密']);
  });

  it('ignores stale persisted suggestions without reviving initial defaults for existing code', () => {
    let latest: ReturnType<typeof useSuggestions> | undefined;
    const { root } = renderProbe({
      currentCode: 's("bd sd")',
      persisted: { forCode: 's("bd")', items: ['过期建议'] },
      onValue: (v) => { latest = v; },
    });
    roots.push(root);

    expect(latest?.suggestions).toEqual([]);
  });

  it('stops showing initial defaults when the first generated code arrives without next-steps', () => {
    const view = renderProbe({ currentCode: '' });
    roots.push(view.root);

    expect(view.latest()?.suggestions).toEqual(expect.arrayContaining(STATIC_SUGGESTIONS));
    expect(view.latest()?.startersOnly).toBe(true);

    view.rerender({ currentCode: 's("bd sd")' });

    expect(view.latest()?.suggestions).toEqual([]);
  });

  it('shows and persists the latest commit next-steps', async () => {
    const onSuggestions = vi.fn();
    let latest: ReturnType<typeof useSuggestions> | undefined;
    const { root } = renderProbe({
      currentCode: 's("bd sd")',
      commitSuggestions: ['加入贝斯', '让鼓点更密'],
      onSuggestions,
      onValue: (v) => { latest = v; },
    });
    roots.push(root);

    await act(async () => {
      await Promise.resolve();
    });

    expect(latest?.suggestions).toEqual(['加入贝斯', '让鼓点更密']);
    expect(latest?.startersOnly).toBe(false);
    expect(onSuggestions).toHaveBeenCalledWith(['加入贝斯', '让鼓点更密'], 's("bd sd")');
  });

  it('does not persist commit suggestions again when the session already has the same items', async () => {
    const onSuggestions = vi.fn();
    const items = ['加入贝斯', '让鼓点更密'];
    const { root } = renderProbe({
      currentCode: 's("bd sd")',
      commitSuggestions: items,
      persisted: { forCode: 's("bd sd")', items },
      onSuggestions,
    });
    roots.push(root);

    await act(async () => {
      await Promise.resolve();
    });

    expect(onSuggestions).not.toHaveBeenCalled();
  });

  it('exposes up to five commit next-steps and caps the overflow', async () => {
    const onSuggestions = vi.fn();
    let latest: ReturnType<typeof useSuggestions> | undefined;
    const six = ['一', '二', '三', '四', '五', '六'];
    const { root } = renderProbe({
      currentCode: 's("bd sd")',
      commitSuggestions: six,
      onSuggestions,
      onValue: (v) => { latest = v; },
    });
    roots.push(root);

    await act(async () => {
      await Promise.resolve();
    });

    expect(latest?.suggestions).toEqual(['一', '二', '三', '四', '五']);
    expect(onSuggestions).toHaveBeenCalledWith(['一', '二', '三', '四', '五'], 's("bd sd")');
  });

  it('replaces only bundled defaults when daily defaults arrive late', () => {
    const view = renderProbe({ defaults: undefined, currentCode: '' });
    roots.push(view.root);

    view.rerender({ defaults: ['daily 1', 'daily 2'], currentCode: '' });

    expect(view.latest()?.suggestions).toEqual(expect.arrayContaining(['daily 1', 'daily 2']));
  });

  it('does not replace restored suggestions when daily defaults arrive', () => {
    const persisted = { forCode: 's("bd")', items: ['继续加贝斯'] };
    const view = renderProbe({ currentCode: 's("bd")', persisted });
    roots.push(view.root);

    view.rerender({ currentCode: 's("bd")', persisted, defaults: ['daily 1'] });

    expect(view.latest()?.suggestions).toEqual(['继续加贝斯']);
  });

  it('does not replace commit suggestions when daily defaults arrive', () => {
    const view = renderProbe({ currentCode: 's("bd")', commitSuggestions: ['把鼓切碎'] });
    roots.push(view.root);

    view.rerender({
      currentCode: 's("bd")',
      commitSuggestions: ['把鼓切碎'],
      defaults: ['daily 1'],
    });

    expect(view.latest()?.suggestions).toEqual(['把鼓切碎']);
  });

  it('drops commit suggestions when rollback changes the code they belong to', () => {
    const commitSuggestions = ['把鼓切碎'];
    const view = renderProbe({ currentCode: 's("bd sd")', commitSuggestions });
    roots.push(view.root);

    expect(view.latest()?.suggestions).toEqual(commitSuggestions);

    view.rerender({ currentCode: 's("bd")', commitSuggestions });

    expect(view.latest()?.suggestions).toEqual([]);
  });

  it('does not file the previous conversation next-steps onto the session that follows it', async () => {
    const onSuggestions = vi.fn();
    const commitSuggestions = ['加一层 pad', '换个鼓组'];
    const view = renderProbe({
      key: 'kept',
      currentCode: 's("bd sd")',
      commitSuggestions,
      onSuggestions,
    });
    roots.push(view.root);

    await act(async () => { await Promise.resolve(); });
    expect(onSuggestions).toHaveBeenCalledWith(commitSuggestions, 's("bd sd")');
    onSuggestions.mockClear();

    // Keeping the open conversation opens a fresh session behind the notice.
    // The commit those chips came from belongs to the one left behind.
    view.rerender({ key: 'fresh', currentCode: '', commitSuggestions, onSuggestions });
    await act(async () => { await Promise.resolve(); });

    expect(onSuggestions).not.toHaveBeenCalled();
    expect(view.latest()?.suggestions).toEqual(expect.arrayContaining(STATIC_SUGGESTIONS));
  });

  it('uses the loaded daily pool after switching to an empty session', () => {
    const view = renderProbe({
      key: 'one',
      currentCode: 's("bd")',
      persisted: { forCode: 's("bd")', items: ['继续'] },
      defaults: ['daily 1', 'daily 2'],
    });
    roots.push(view.root);

    view.rerender({ key: 'two', currentCode: '', defaults: ['daily 1', 'daily 2'] });

    expect(view.latest()?.suggestions).toEqual(expect.arrayContaining(['daily 1', 'daily 2']));
  });
});
