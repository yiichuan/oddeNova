// @vitest-environment happy-dom
import { act } from 'react';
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

import { useArrangeView, type ArrangeViewOptions } from '../useArrangeView';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Hook = ReturnType<typeof useArrangeView>;

function setup(initial: Partial<ArrangeViewOptions>) {
  let latest: Hook | undefined;
  let props: ArrangeViewOptions = {
    sessionId: 's1', trackCode: 'complex', editorCode: 'complex', engineReady: true, busy: false, zh: true,
    isPlaying: true, setEditorCode: vi.fn(), update: vi.fn(async () => true), chat: vi.fn(async () => '{}'), ...initial,
  };
  // The editor follows setEditorCode, as the real one does.
  const setEditorCode = vi.fn((code: string) => { props = { ...props, editorCode: code }; render(); });
  props.setEditorCode = setEditorCode;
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
    setEditorCode,
    update: props.update as ReturnType<typeof vi.fn>,
    set: (next: Partial<ArrangeViewOptions>) => { props = { ...props, ...next }; act(render); },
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

  it('swaps the arrange version into the editor, hot-swaps playback, then names its sections', async () => {
    const view = setup({});
    await act(async () => { await view.hook.select('arrange'); });
    expect(view.setEditorCode).toHaveBeenCalledWith('arranged(complex)');
    expect(view.setEditorCode).toHaveBeenLastCalledWith('named(complex)');
    expect(view.update).toHaveBeenCalledTimes(2);
    expect(view.hook.active?.trackCode).toBe('complex');
    expect(view.hook.active?.code).toBe('named(complex)');

    await act(async () => { await view.hook.select('tracks'); });
    expect(view.setEditorCode).toHaveBeenLastCalledWith('complex');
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
    expect(view.setEditorCode).toHaveBeenLastCalledWith('complex 2');
    act(() => view.root.unmount());
  });
});
