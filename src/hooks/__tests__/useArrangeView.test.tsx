// @vitest-environment happy-dom
import { act } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/arrange-view', () => ({
  offersArrangeView: vi.fn(async (code: string) => code.includes('complex')),
  buildArrangeView: vi.fn(async (code: string, options: { labels?: { name: string }[] }) => ({
    code: options.labels ? `named(${code})` : `arranged(${code})`,
    sections: [{ start: 0, end: 4, tracks: ['a'] }, { start: 4, end: 8, tracks: ['a', 'b'] }, { start: 8, end: 12, tracks: ['b'] }],
  })),
}));
vi.mock('../../lib/arrange-labels', () => ({
  labelSections: vi.fn(async () => [{ name: 'intro' }, { name: 'body' }, { name: 'outro' }]),
}));

import { labelSections } from '../../lib/arrange-labels';
import { buildArrangeView } from '../../services/arrange-view';
import { useArrangeView, type ArrangeViewOptions } from '../useArrangeView';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Hook = ReturnType<typeof useArrangeView>;

function setup(initial: Partial<ArrangeViewOptions>) {
  let latest: Hook | undefined;
  let props: ArrangeViewOptions = {
    sessionId: 's1', trackCode: 'complex', editorCode: 'complex', engineReady: true, busy: false, zh: true,
    chat: vi.fn(async () => '{}'), ...initial,
  };
  const report = (hook: Hook) => { latest = hook; };
  const Harness = ({ options, onRender }: { options: ArrangeViewOptions; onRender: (hook: Hook) => void }) => {
    onRender(useArrangeView(options));
    return null;
  };
  const root = createRoot(document.createElement('div'));
  const render = () => root.render(<Harness options={props} onRender={report} />);
  act(render);
  return {
    get hook() { return latest!; },
    set: (next: Partial<ArrangeViewOptions>) => { props = { ...props, ...next }; act(render); },
    commit: (next: Partial<ArrangeViewOptions>) => { props = { ...props, ...next }; flushSync(render); },
    root,
  };
}

describe('useArrangeView', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('offers the view for a complex arrangement only', async () => {
    const view = setup({});
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(view.hook.available).toBe(true);
    view.set({ trackCode: 'simple', editorCode: 'simple' });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(view.hook.available).toBe(false);
    act(() => view.root.unmount());
  });

  it('publishes a named projection without an editor or transport handle', async () => {
    const view = setup({});
    await act(async () => { await view.hook.select('arrange'); });
    expect(view.hook.active?.trackCode).toBe('complex');
    expect(view.hook.active?.code).toBe('named(complex)');

    await act(async () => { await view.hook.select('tracks'); });
    expect(view.hook.active).toBeNull();
    act(() => view.root.unmount());
  });

  it('ends the view when something else writes the editor, and gives the track view back when a turn starts', async () => {
    // A fresh piece: generated versions are cached by track code.
    const view = setup({ chat: undefined, trackCode: 'complex 2', editorCode: 'complex 2' });
    await act(async () => { await view.hook.select('arrange'); });
    expect(view.hook.active?.code).toBe('arranged(complex 2)');
    view.set({ editorCode: 'an older take' });
    expect(view.hook.active).toBeNull();

    view.set({ editorCode: 'complex 2' });
    await act(async () => { await view.hook.select('arrange'); });
    expect(view.hook.active).not.toBeNull();
    view.set({ busy: true });
    expect(view.hook.active).toBeNull();
    act(() => view.root.unmount());
  });

  it('cancels an in-flight conversion when switching sessions', async () => {
    let resolveBuild!: (value: { code: string; sections: { start: number; end: number; tracks: string[] }[] }) => void;
    vi.mocked(buildArrangeView).mockImplementationOnce(() => new Promise(resolve => { resolveBuild = resolve; }));

    const view = setup({ sessionId: 's1', trackCode: 'complex pending 1', editorCode: 'complex pending 1' });
    let pendingCall!: Promise<void>;
    await act(async () => {
      pendingCall = view.hook.select('arrange');
      await Promise.resolve();
    });
    expect(view.hook.pending).toBe(true);

    // Switch to another session before buildArrangeView resolves.
    view.set({ sessionId: 's2', trackCode: 'other session code', editorCode: 'other session code' });
    expect(view.hook.pending).toBe(false);

    await act(async () => {
      resolveBuild({ code: 'arranged(complex pending 1)', sections: [] });
      await pendingCall;
    });

    expect(view.hook.active).toBeNull();
    expect(view.hook.pending).toBe(false);
    act(() => view.root.unmount());
  });

  it('cancels an in-flight conversion when the source code changes', async () => {
    let resolveBuild!: (value: { code: string; sections: { start: number; end: number; tracks: string[] }[] }) => void;
    vi.mocked(buildArrangeView).mockImplementationOnce(() => new Promise(resolve => { resolveBuild = resolve; }));

    const view = setup({ sessionId: 's1', trackCode: 'complex pending 2', editorCode: 'complex pending 2' });
    let pendingCall!: Promise<void>;
    await act(async () => {
      pendingCall = view.hook.select('arrange');
      await Promise.resolve();
    });
    expect(view.hook.pending).toBe(true);

    // User edits code while conversion is still in flight.
    view.set({ trackCode: 'complex pending 2 edited', editorCode: 'complex pending 2 edited' });
    expect(view.hook.pending).toBe(false);

    await act(async () => {
      resolveBuild({ code: 'arranged(complex pending 2)', sections: [] });
      await pendingCall;
    });

    expect(view.hook.active).toBeNull();
    act(() => view.root.unmount());
  });

  it('ignores an in-flight conversion that resolves after a session switch commits but before passive effects run', async () => {
    let resolveBuild!: (value: { code: string; sections: { start: number; end: number; tracks: string[] }[] }) => void;
    vi.mocked(buildArrangeView).mockImplementationOnce(() => new Promise(resolve => { resolveBuild = resolve; }));

    const view = setup({ sessionId: 's1', trackCode: 'complex commit race 1', editorCode: 'complex commit race 1' });
    let pendingCall!: Promise<void>;
    await act(async () => {
      pendingCall = view.hook.select('arrange');
      await Promise.resolve();
    });
    expect(view.hook.pending).toBe(true);

    // Commit the session switch synchronously (runs layout effects, not passive
    // useEffect) and resolve the stale request before act flushes passive effects.
    await act(async () => {
      view.commit({ sessionId: 's2', trackCode: 'session 2 code', editorCode: 'session 2 code' });
      resolveBuild({ code: 'arranged(complex commit race 1)', sections: [] });
      await pendingCall;
    });

    expect(view.hook.active).toBeNull();
    expect(view.hook.pending).toBe(false);
    act(() => view.root.unmount());
  });

  it('ignores late section naming that resolves after a session switch commits but before passive effects run', async () => {
    let resolveLabels!: (value: { name: string }[]) => void;
    vi.mocked(labelSections).mockImplementationOnce(() => new Promise(resolve => { resolveLabels = resolve; }));

    const view = setup({ sessionId: 's1', trackCode: 'complex commit race 2', editorCode: 'complex commit race 2' });
    let pendingCall!: Promise<void>;
    await act(async () => {
      pendingCall = view.hook.select('arrange');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.hook.active?.code).toBe('arranged(complex commit race 2)');

    // Commit the session switch synchronously and resolve labels before act flushes passive effects.
    await act(async () => {
      view.commit({ sessionId: 's2', trackCode: 'session 2 code', editorCode: 'session 2 code' });
      resolveLabels([{ name: 'intro' }, { name: 'body' }, { name: 'outro' }]);
      await pendingCall;
    });

    expect(view.hook.active).toBeNull();
    act(() => view.root.unmount());
  });
});

it('retains the reading through edits, hides stale text and retries only the latest conversion', async () => {
  const view = setup({ trackCode: 'complex original', editorCode: 'complex original', chat: undefined });
  await act(async () => { await view.hook.select('arrange'); });
  vi.mocked(buildArrangeView).mockRejectedValueOnce(new Error('conversion failed'));
  await act(async () => view.set({ trackCode: 'renamed', editorCode: 'renamed', editRevision: 1 }));
  expect(view.hook.active).toMatchObject({ failed: true, refreshing: true, code: '' });
  await act(async () => { await view.hook.retry(); });
  expect(view.hook.active?.code).toBe('arranged(renamed)');
  act(() => view.root.unmount());
});

it('discards an earlier edit that finishes after the final reorder', async () => {
  const view = setup({ trackCode: 'complex race', editorCode: 'complex race', chat: undefined });
  await act(async () => { await view.hook.select('arrange'); });
  let release!: (value: { code: string; sections: [] }) => void;
  vi.mocked(buildArrangeView).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await act(async () => view.set({ trackCode: 'edit1', editorCode: 'edit1', editRevision: 1 }));
  expect(view.hook.active?.code).toBe('');
  await act(async () => view.set({ trackCode: 'edit2', editorCode: 'edit2', editRevision: 2 }));
  await act(async () => release({ code: 'stale', sections: [] }));
  expect(view.hook.active?.code).toBe('arranged(edit2)');
  act(() => view.root.unmount());
});
