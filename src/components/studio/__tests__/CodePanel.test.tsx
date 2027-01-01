// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// A stopped seek must read back from the transport position, so the stand-in
// keeps the cycle a seek left behind instead of a frozen zero. Hoisted so the
// factory can close over it, and reset between tests like the rest of the mocks.
const seekState = vi.hoisted(() => ({ cycle: 0 }));
const seekListeners = vi.hoisted(() => new Set<(cycle: number) => void>());
vi.mock('../../../services/strudel', () => ({
  strudelService: {
    code: '',
    onStateChange: vi.fn(() => vi.fn()),
    onTransportChange: vi.fn(() => vi.fn()),
    transportSnapshot: { revision: 0, cycle: 0, seek: null, reason: 'apply' },
    setMasterLPF: vi.fn().mockResolvedValue(undefined),
    setMasterVolume: vi.fn().mockResolvedValue(undefined),
    setTempo: vi.fn(),
    setAutocompletionEnabled: vi.fn(),
    setLineWrappingEnabled: vi.fn(),
    getPlaybackPosition: vi.fn(() => seekState.cycle),
    seekPlayback: vi.fn((progress: number, loopCycles: number) => {
      seekState.cycle = Math.min(1, Math.max(0, progress)) * loopCycles;
      return true;
    }),
    onSeek: vi.fn((listener: (cycle: number) => void) => { seekListeners.add(listener); return () => { seekListeners.delete(listener); }; }),
    sampleAudioSpectrum: vi.fn(() => null),
  },
}));

import CodePanel from '../CodePanel';
import { setAnimationPreference } from '../../../lib/appearance-preferences';
import { strudelService } from '../../../services/strudel';
import { t } from '../../../lib/i18n';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function installMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({
      get matches() { return matches; },
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    })),
  });

  return (nextMatches: boolean) => {
    matches = nextMatches;
    const event = { matches } as MediaQueryListEvent;
    listeners.forEach((listener) => listener(event));
  };
}

function renderCodePanel(props: Partial<Parameters<typeof CodePanel>[0]> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const defaultProps: Parameters<typeof CodePanel>[0] = {
    code: 'setcps(0.5)\ns("bd sd").mask("<1 0>/16")',
    error: null,
    isPlaying: false,
    isPaused: false,
    engineReady: true,
    session: {
      id: 'session-1',
      title: 'Test session',
      messages: [],
      code: 's("bd")',
      createdAt: 0,
      updatedAt: 0,
    },
    messages: [],
    exportState: { status: 'idle', progress: 0 },
    onExport: vi.fn().mockResolvedValue(true),
    onGenerateTitle: vi.fn().mockResolvedValue('Generated title'),
    onResetExportState: vi.fn(),
    bpm: 120,
    onMount: vi.fn(),
    onPlay: vi.fn(),
    onPause: vi.fn(),
    getPlaybackPosition: strudelService.getPlaybackPosition,
    seekPlayback: strudelService.seekPlayback,
    playbackMode: 'loop',
    onTogglePlaybackMode: vi.fn(),
    onUpdate: vi.fn(),
  };

  const render = (overrides: Partial<Parameters<typeof CodePanel>[0]>) => {
    act(() => {
      root.render(<CodePanel {...defaultProps} {...props} {...overrides} />);
    });
  };

  render({});

  return { container, root, rerender: render };
}

describe('CodePanel editor focus reporting', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    localStorage.clear();
    seekState.cycle = 0;
    strudelService.transportSnapshot.revision = 0;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('reports focus entering and leaving the editor mount', () => {
    vi.useFakeTimers();
    const onEditorFocusChange = vi.fn();
    const { container, root } = renderCodePanel({ onEditorFocusChange });
    roots.push(root);

    const editorMount = container.querySelector<HTMLElement>('[data-testid="code-panel-editor-root"]');
    expect(editorMount).not.toBeNull();

    act(() => {
      editorMount?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });

    expect(onEditorFocusChange).toHaveBeenCalledWith(true);

    act(() => {
      editorMount?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
      vi.runAllTimers();
    });

    expect(onEditorFocusChange).toHaveBeenLastCalledWith(false);
  });

  it('does not report blur when focus moves inside the editor mount', () => {
    vi.useFakeTimers();
    const onEditorFocusChange = vi.fn();
    const { container, root } = renderCodePanel({ onEditorFocusChange });
    roots.push(root);

    const editorMount = container.querySelector<HTMLElement>('[data-testid="code-panel-editor-root"]');
    expect(editorMount).not.toBeNull();

    const child = document.createElement('textarea');
    editorMount?.appendChild(child);

    act(() => {
      editorMount?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      editorMount?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: child }));
      vi.runAllTimers();
    });

    expect(onEditorFocusChange).toHaveBeenCalledTimes(1);
    expect(onEditorFocusChange).toHaveBeenCalledWith(true);
  });

  it('shows runtime errors as a red rounded popover aligned to the CodePanel top-right', () => {
    const { container, root } = renderCodePanel({ error: 'notARealStrudelMethod is not defined' });
    roots.push(root);

    const errorPopover = container.querySelector<HTMLElement>('[data-testid="code-panel-runtime-error"]');
    expect(errorPopover?.classList.contains('top-[8px]')).toBe(true);
    expect(errorPopover?.classList.contains('right-[8px]')).toBe(true);
    expect(errorPopover?.classList.contains('rounded-[4px]')).toBe(true);
    expect(errorPopover?.classList.contains('border-diff-remove')).toBe(true);
    expect(errorPopover?.classList.contains('text-diff-remove')).toBe(true);
    expect(errorPopover?.style.maxWidth).toBe('min(420px, calc(100% - 24px))');
  });

  it('offers the track / arrange switch only when the arrangement qualifies, and reports the choice', () => {
    const onSelect = vi.fn();
    const control = { available: true, view: 'tracks' as const, pending: false, onSelect };
    const { container, root, rerender } = renderCodePanel({ codeView: control, error: 'boom' });
    roots.push(root);

    expect(container.querySelector('[data-testid="code-panel-view-toggle"]')).not.toBeNull();
    // The error banner steps below the toggle that now holds the corner.
    expect(container.querySelector('[data-testid="code-panel-runtime-error"]')?.classList.contains('top-[40px]')).toBe(true);
    act(() => container.querySelector<HTMLButtonElement>('[data-code-view="arrange"]')!.click());
    expect(onSelect).toHaveBeenCalledWith('arrange');

    // While it is being generated the switch says so and takes no more clicks.
    rerender({ codeView: { ...control, pending: true }, error: 'boom' });
    const arrange = container.querySelector<HTMLButtonElement>('[data-code-view="arrange"]')!;
    expect(arrange.disabled).toBe(true);
    expect(arrange.getAttribute('aria-label')).toBe(t('codeViewGenerating'));
    expect(arrange.querySelector('[data-testid="code-view-loading"]')).not.toBeNull();

    // Not offered below the threshold, nor over an older take.
    rerender({ codeView: { ...control, available: false }, error: 'boom' });
    expect(container.querySelector('[data-testid="code-panel-view-toggle"]')).toBeNull();
    rerender({ codeView: control, previewing: true, error: 'boom' });
    expect(container.querySelector('[data-testid="code-panel-view-toggle"]')).toBeNull();
  });

  it('closes code view help on an outside click without blocking view selection', () => {
    const onSelect = vi.fn();
    const { container, root } = renderCodePanel({ codeView: { available: true, view: 'tracks', pending: false, onSelect } });
    roots.push(root);

    const help = container.querySelector('details')!;
    help.open = true;
    act(() => help.querySelector('li')!.click());
    expect(help.open).toBe(true);

    act(() => container.querySelector<HTMLButtonElement>('[data-code-view="arrange"]')!.click());
    expect(help.open).toBe(false);
    expect(onSelect).toHaveBeenCalledWith('arrange');
  });

  it('enables autocompletion by default on desktop', () => {
    installMatchMedia(false);

    const { root } = renderCodePanel();
    roots.push(root);

    expect(strudelService.setAutocompletionEnabled).toHaveBeenCalledWith(true);
  });

  it('does not render the desktop action bar inside the code panel region', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const settingsButton = [...container.querySelectorAll('button')]
      .find((button) => button.textContent === t('settings'));

    expect(settingsButton).toBeUndefined();
  });

  it('separates the desktop code and playback controls into matching sidebar surfaces', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const codeLayer = container.querySelector('[data-testid="code-panel-code-layer"]');
    const controlsLayer = container.querySelector('[data-testid="code-panel-controls-layer"]');

    expect(codeLayer).not.toBeNull();
    expect(controlsLayer).not.toBeNull();
    expect(codeLayer?.classList.contains('bg-conversation-surface')).toBe(true);
    expect(codeLayer?.classList.contains('border')).toBe(true);
    expect(codeLayer?.classList.contains('border-border')).toBe(true);
    expect(codeLayer?.classList.contains('overflow-hidden')).toBe(true);
    expect(controlsLayer?.classList.contains('bg-conversation-surface')).toBe(true);
    expect(controlsLayer?.classList.contains('code-panel-controls')).toBe(true);
    expect(controlsLayer?.classList.contains('border')).toBe(true);
    // Every pull is load-bearing: they put the bar's glass rim on the panel's
    // own outline instead of inside it. `-ml-px` and `-mb-px` pair with an
    // oversized box the root clips back, so the rim is flush left, right and
    // bottom; drop either and that edge sits a pixel in from the rest. `-mt-px`
    // instead takes the bar over the code layer's bottom border, so the seam
    // is one line rather than two.
    expect(controlsLayer?.classList.contains('-mt-px')).toBe(true);
    expect(controlsLayer?.classList.contains('-mb-px')).toBe(true);
    expect(controlsLayer?.classList.contains('-ml-px')).toBe(true);
    expect(controlsLayer?.classList.contains('w-[calc(100%+2px)]')).toBe(true);
    expect(controlsLayer?.classList.contains('z-10')).toBe(true);
    // 48px of bar plus the one pixel the root clips off the bottom.
    expect(controlsLayer?.classList.contains('h-[calc(3rem+1px)]')).toBe(true);
    expect(controlsLayer?.querySelector('[data-testid="code-panel-controls-light-border"]')).not.toBeNull();
    const playControl = controlsLayer?.querySelector<HTMLElement>('[data-testid="code-panel-play-control"]');
    expect(playControl?.style.marginLeft).toBe('var(--code-panel-play-button-offset)');
    expect(playControl?.style.width).toBe('');
    expect(playControl?.style.minWidth).toBe('');
    const lightBlobs = controlsLayer?.querySelectorAll('.code-panel-light-blob') ?? [];
    expect(lightBlobs).toHaveLength(6);
    expect(controlsLayer?.querySelectorAll('.code-panel-light-blob circle')).toHaveLength(15);
    expect(controlsLayer?.querySelectorAll('.code-panel-light-blob filter')).toHaveLength(6);
    // The circles move on CSS, not SMIL. SMIL's timeline lives on the <svg>,
    // so six blobs were six time containers that display:none suspended and
    // then resynced one by one — every group teleporting once, at its own
    // moment. One document timeline restarts them all in a single frame.
    expect(controlsLayer?.querySelectorAll('.code-panel-light-blob animate')).toHaveLength(0);
    const balls = controlsLayer?.querySelectorAll<SVGCircleElement>('.code-panel-light-ball') ?? [];
    expect(balls).toHaveLength(15);
    balls.forEach((ball) => {
      // Every stop the shared keyframes read has to be present, or the ball
      // silently animates to translate(0,0) at that stop.
      expect(ball.style.getPropertyValue('--ball-duration')).toMatch(/^[\d.]+s$/);
      expect(ball.style.getPropertyValue('--ball-delay')).toMatch(/^-[\d.]+s$/);
      for (let stop = 1; stop <= 5; stop += 1) {
        expect(ball.style.getPropertyValue(`--ball-x${stop}`)).toMatch(/^-?[\d.]+px$/);
        expect(ball.style.getPropertyValue(`--ball-y${stop}`)).toMatch(/^-?[\d.]+px$/);
      }
    });
    lightBlobs.forEach((blob) => {
      expect(blob.querySelectorAll('circle').length).toBeGreaterThanOrEqual(2);
      expect(blob.querySelectorAll('circle').length).toBeLessThanOrEqual(3);
    });
  });

  it('removes the editor border when only the playback controls remain', () => {
    installMatchMedia(false);
    const resizeCallbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }

      observe() {}
      disconnect() {}
    });

    const { container, root } = renderCodePanel();
    roots.push(root);
    const panel = container.firstElementChild as HTMLElement;
    const codeLayer = container.querySelector<HTMLElement>('[data-testid="code-panel-code-layer"]');
    const lightBorder = container.querySelector<HTMLElement>('[data-testid="code-panel-controls-light-border"]');
    const getPanelRect = vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      right: 780,
      bottom: 47,
      left: 80,
      width: 700,
      height: 47,
      x: 80,
      y: 0,
      toJSON: () => ({}),
    });

    act(() => {
      resizeCallbacks.forEach((callback) => callback([], {} as ResizeObserver));
    });

    expect(codeLayer?.classList.contains('border-0')).toBe(true);
    expect(codeLayer?.classList.contains('border')).toBe(false);
    expect(lightBorder?.style.borderTopColor).toBe('transparent');

    getPanelRect.mockReturnValue({
      top: 0,
      right: 780,
      bottom: 200,
      left: 80,
      width: 700,
      height: 200,
      x: 80,
      y: 0,
      toJSON: () => ({}),
    });
    act(() => {
      resizeCallbacks.forEach((callback) => callback([], {} as ResizeObserver));
    });

    expect(codeLayer?.classList.contains('border')).toBe(true);
    expect(lightBorder?.style.borderTopColor).toBe('');
  });

  it('keeps the playback button and timeline in the desktop controls layer', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const controlsLayer = container.querySelector('[data-testid="code-panel-controls-layer"]');
    // By label, not by position: update now sits ahead of play in the bar.
    const playButton = controlsLayer?.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('play')}"]`,
    );

    expect(controlsLayer?.querySelectorAll('button')).toHaveLength(6);
    expect(playButton?.classList.contains('control-button-surface')).toBe(true);
    expect(playButton?.classList.contains('cursor-pointer')).toBe(true);
    expect(playButton?.classList.contains('hover:text-control-icon-hover')).toBe(true);
    expect(playButton?.classList.contains('hover:opacity-70')).toBe(false);
    expect(playButton?.classList.contains('text-control-icon')).toBe(true);
    expect(playButton?.classList.contains('w-8')).toBe(true);
    expect(playButton?.classList.contains('h-8')).toBe(true);
    expect(playButton?.querySelector('.lucide-play')).not.toBeNull();
    const progress = controlsLayer?.querySelector<HTMLInputElement>('[data-testid="code-panel-playback-seek"]');
    expect(progress?.value).toBe('0');
    expect(progress?.type).toBe('range');
    expect(controlsLayer?.querySelector('[data-testid="code-panel-playback-progress-fill"]')).not.toBeNull();
    // Falls back through the app theme's playback-accent token while a piece's
    // `.color()` can still override it locally.
    expect(
      controlsLayer
        ?.querySelector('[data-testid="code-panel-playback-progress-fill"]')
        ?.classList.contains('bg-[var(--code-panel-accent,var(--color-playback-accent))]'),
    ).toBe(true);
    const track = controlsLayer?.querySelector('[data-testid="code-panel-playback-track"]');
    expect(track?.classList.contains('h-[2px]')).toBe(true);
    expect(track?.classList.contains('group-hover:h-[4px]')).toBe(true);
    expect(track?.classList.contains('group-focus-within:h-[4px]')).toBe(true);
    const thumb = controlsLayer?.querySelector('[data-testid="code-panel-playback-progress-thumb"]');
    expect(thumb?.classList.contains('h-[10px]')).toBe(true);
    expect(thumb?.classList.contains('w-[10px]')).toBe(true);
    expect(thumb?.classList.contains('group-hover:h-4')).toBe(true);
    expect(thumb?.classList.contains('group-hover:w-4')).toBe(true);
    expect(thumb?.classList.contains('group-hover:opacity-100')).toBe(true);
    expect(controlsLayer?.querySelector('[data-testid="code-panel-playback-time"]')?.textContent).toBe('00:00/01:04');
    expect(controlsLayer?.querySelector('[data-testid="code-panel-time-liquid-glass-preview"]')).toBeNull();
    expect(controlsLayer?.textContent).not.toContain('Volume');
    expect(controlsLayer?.textContent).not.toContain('BPM');
    expect(controlsLayer?.textContent).not.toContain('LPF');
    expect(controlsLayer?.querySelector<HTMLElement>(':scope > div')?.style.borderRight).toBe('');
  });

  it('previews live code without replacing the editor and repairs only changed rows in place', () => {
    installMatchMedia(false);
    vi.useFakeTimers();
    const onMount = vi.fn();
    const { container, root, rerender } = renderCodePanel({ onMount });
    roots.push(root);
    const editor = container.querySelector('[data-testid="code-panel-editor-root"]');
    const getRect = HTMLElement.prototype.getBoundingClientRect;
    const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.matches('[data-live-code-preview]')) return new DOMRect(0, 0, 200, 100);
      if (this.matches('[data-live-code-row]')) return new DOMRect(0, 140, 200, 20);
      return getRect.call(this);
    });
    try {
      const tempo = 'setcps(0.5)';
      rerender({ codeDraft: { code: tempo, phase: 'writing' } });
      const pane = container.querySelector<HTMLElement>('[data-live-code-preview]')!;
      const tempoRow = pane.querySelector('[data-live-code-row]');
      expect(tempoRow?.textContent).toContain(tempo);
      expect(tempoRow?.querySelector('.live-code-clear [style*="--syntax-number"]')?.textContent).toBe('0.5');
      expect(tempoRow?.querySelector('.live-code-blur [style*="--syntax-number"]')?.textContent).toBe('0.5');
      expect(editor?.hasAttribute('inert')).toBe(true);
      Object.defineProperty(pane, 'clientHeight', { value: 100 });

      const draft = `${tempo}\nstack(\n  s("bd"),\n  note("c4")\n)`;
      rerender({ codeDraft: { code: draft, phase: 'writing' } });
      expect(pane.querySelector('[data-live-code-row]')).toBe(tempoRow);
      expect(pane.textContent).toContain('note("c4")');
      expect(pane.scrollTop).toBeGreaterThan(0);
      const scroll = pane.scrollTop;

      rerender({ codeDraft: { code: draft.replace('note("c4")', 'note("d4")'), phase: 'repair' } });
      expect(pane.querySelectorAll('[data-live-code-row="removing"]')).toHaveLength(1);
      expect(pane.querySelector('[data-live-code-row="removing"]')?.textContent).toContain('note("c4")');
      expect(pane.querySelector('[data-live-code-row="removing"] .live-code-clear [style*="--syntax-string"]')?.textContent).toBe('"c4"');
      act(() => vi.advanceTimersByTime(550));
      expect(pane.querySelector('[data-live-code-row="repair"]')?.textContent).toContain('note("d4")');
      expect(pane.querySelector('[data-live-code-row="repair"] .live-code-clear [style*="--syntax-string"]')?.textContent).toBe('"d4"');
      expect(pane.querySelector('[data-live-code-row]')).toBe(tempoRow);
      expect(pane.scrollTop).toBe(scroll);

      rerender({});
      expect(container.querySelector('[data-live-code-preview]')).toBeNull();
      expect(container.querySelector('[data-testid="code-panel-editor-root"]')).toBe(editor);
      expect(editor?.hasAttribute('inert')).toBe(false);
      expect(onMount).toHaveBeenCalledTimes(1);
    } finally {
      geometry.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps existing layers steady while inserting, replacing and deleting just the affected blocks', () => {
    installMatchMedia(false);
    vi.useFakeTimers();
    const drums = '  /* @layer drums */\n  s("bd")\n    .gain(0.5)';
    const keys = '  /* @layer keys */\n  note("c4")\n    .s("piano")';
    const bass = '  /* @layer bass */\n  note("c2")\n    .s("sine")';
    const score = (...layers: string[]) => `setcps(0.5)\nstack(\n${layers.join(',\n')}\n)`;
    const baseline = score(drums, keys);
    const { container, root, rerender } = renderCodePanel({ code: baseline });
    roots.push(root);
    const rows = (phase: string) => [...container.querySelectorAll<HTMLElement>(`[data-live-code-row="${phase}"]`)];
    const rowText = (row: HTMLElement) => row.querySelector('.live-code-clear')?.textContent;
    const findRow = (text: string) => [...container.querySelectorAll<HTMLElement>('[data-live-code-row]')]
      .find(row => rowText(row)?.includes(text));
    const update = (code: string) => rerender({ codeDraft: { code, baseline, phase: 'writing' } });

    update(score(drums, keys, bass));
    expect(rows('writing').map(rowText)).toEqual(bass.split('\n'));
    expect(rowText(findRow('.s("piano")')!)).toBe('    .s("piano"),');
    expect(rows('removing')).toHaveLength(0);
    const keysRow = findRow('@layer keys');
    const pane = container.querySelector<HTMLElement>('[data-live-code-preview]')!;
    Object.defineProperties(pane, {
      clientHeight: { value: 100 },
      getBoundingClientRect: { value: () => new DOMRect(0, 0, 200, 100) },
    });
    Object.defineProperty(findRow('@layer drums'), 'getBoundingClientRect', {
      value: () => new DOMRect(0, 140, 200, 20),
    });
    Object.defineProperty(findRow('.gain(0.5)'), 'getBoundingClientRect', {
      value: () => new DOMRect(0, 180, 200, 20),
    });

    const newDrums = drums.replace('0.5', '0.7');
    update(score(newDrums, keys, bass));
    expect(rows('removing').map(rowText)).toEqual((drums + ',').split('\n'));
    expect(pane.scrollTop).toBe(116);
    act(() => vi.advanceTimersByTime(550));
    expect(rows('replace').map(rowText)).toEqual((newDrums + ',').split('\n'));
    expect(rows('replace').map(row => row.style.getPropertyValue('--live-code-delay'))).toEqual(['0ms', '0ms', '0ms']);
    expect(findRow('@layer keys')).toBe(keysRow);

    update(score(newDrums, keys));
    expect(rows('removing').map(rowText)).toEqual(bass.split('\n'));
    act(() => vi.advanceTimersByTime(550));
    expect(findRow('@layer bass')).toBeUndefined();
    expect(findRow('@layer keys')).toBe(keysRow);
    expect(rowText(findRow('.s("piano")')!)).toBe('    .s("piano")');

    const finalCode = score(drums, keys);
    update(finalCode);
    rerender({ code: finalCode });
    expect(rows('removing').map(rowText)).toEqual((newDrums + ',').split('\n'));
    act(() => vi.advanceTimersByTime(550));
    expect(rows('replace').map(rowText)).toEqual((drums + ',').split('\n'));
    act(() => vi.advanceTimersByTime(550));
    expect(container.querySelector('[data-live-code-preview]')).toBeNull();

    update(score(newDrums, keys, bass));
    expect(rows('removing').map(rowText)).toEqual((drums + ',').split('\n'));
    expect(findRow('@layer bass')).toBeUndefined();
    act(() => vi.advanceTimersByTime(550));
    expect(rows('replace').map(rowText)).toEqual((newDrums + ',').split('\n'));
    act(() => vi.advanceTimersByTime(550));
    expect(rows('writing').map(rowText)).toEqual(bass.split('\n'));
  });

  it("sets the playback accent from .color(), and drops back to the studio's orange without one", () => {
    installMatchMedia(false);
    const { container, root, rerender } = renderCodePanel({ accentColor: '#99CC3E' });
    roots.push(root);

    const progress = container.querySelector<HTMLElement>('[data-testid="code-panel-playback-progress"]');
    expect(progress?.style.getPropertyValue('--code-panel-accent')).toBe('#99CC3E');

    rerender({ accentColor: null });
    expect(progress?.style.getPropertyValue('--code-panel-accent')).toBe('');
  });

  it('shows a pause button while playing and invokes pause', () => {
    installMatchMedia(false);
    const onPause = vi.fn();
    const { container, root } = renderCodePanel({ isPlaying: true, onPause });
    roots.push(root);

    const pauseButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('pause')}"]`);

    expect(pauseButton?.classList.contains('rounded-full')).toBe(true);
    expect(pauseButton?.classList.contains('control-button-surface')).toBe(true);
    expect(pauseButton?.classList.contains('text-control-icon')).toBe(true);
    expect(pauseButton?.querySelector('.lucide-pause')).not.toBeNull();
    act(() => pauseButton?.click());
    expect(onPause).toHaveBeenCalledOnce();
  });

  it.each([false, true])('keeps the play button and glyphs stable while starting (mobile=%s)', (mobile) => {
    installMatchMedia(mobile);
    const onPlay = vi.fn();
    const { container, root, rerender } = renderCodePanel({ onPlay });
    roots.push(root);

    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('play')}"]`)!;
    const playIcon = button.querySelector('.lucide-play')!;
    const pauseIcon = button.querySelector('.lucide-pause')!;
    act(() => button.focus());

    rerender({ isStarting: true });
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(button);
    expect(playIcon.classList.contains('code-panel-play-glyph-loading')).toBe(true);
    expect(button.querySelector('.code-panel-play-spinner')).not.toBeNull();
    act(() => button.click());
    expect(onPlay).not.toHaveBeenCalled();

    rerender({ isStarting: false, isPlaying: true });
    expect(button.getAttribute('aria-label')).toBe(t('pause'));
    expect(button.querySelector('.lucide-play')).toBe(playIcon);
    expect(button.querySelector('.lucide-pause')).toBe(pauseIcon);
    expect(playIcon.classList.contains('opacity-0')).toBe(true);
    expect(pauseIcon.classList.contains('opacity-0')).toBe(false);
    expect(button.querySelector('.code-panel-play-spinner')).toBeNull();
  });

  it.each([false, true])('switches playback mode and only releases pointer focus (mobile=%s)', (mobile) => {
    installMatchMedia(mobile);
    const onTogglePlaybackMode = vi.fn();
    const { container, root, rerender } = renderCodePanel({ onTogglePlaybackMode });
    roots.push(root);

    const modeButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('playbackLoop')}"]`)!;
    expect(modeButton.querySelector('.lucide-repeat')).not.toBeNull();
    act(() => {
      modeButton.focus();
      modeButton.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    expect(onTogglePlaybackMode).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(document.body);

    rerender({ playbackMode: 'once' });
    expect(modeButton.getAttribute('aria-label')).toBe(t('playbackOnce'));
    expect(modeButton.querySelector('.lucide-arrow-right-to-line')).not.toBeNull();

    act(() => {
      modeButton.focus();
      modeButton.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    });
    expect(onTogglePlaybackMode).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(modeButton);
  });

  it.each([false, true])('uses the shared transport tooltips (mobile=%s)', (mobile) => {
    vi.useFakeTimers();
    installMatchMedia(mobile);
    const { container, root, rerender } = renderCodePanel();
    roots.push(root);

    const play = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('play')}"]`)!;
    const mode = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('playbackLoop')}"]`)!;
    const enter = (button: HTMLButtonElement) => act(() => {
      button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    });
    const leave = (button: HTMLButtonElement) => act(() => {
      button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
    });
    const tooltip = () => document.querySelector('[role="tooltip"].primary-nav-tooltip');

    enter(play);
    act(() => { vi.advanceTimersByTime(999); });
    expect(tooltip()).toBeNull();
    leave(play);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(tooltip()).toBeNull();

    enter(play);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(tooltip()?.querySelector('span > span')?.textContent).toBe(t('play'));
    expect(tooltip()?.querySelector('kbd')?.textContent).toBe(t('spaceKey'));
    expect(play.getAttribute('aria-keyshortcuts')).toBe('Space');

    rerender({ isStarting: true });
    expect(play.getAttribute('aria-busy')).toBe('true');
    expect(tooltip()?.querySelector('span > span')?.textContent).toBe(t('play'));
    expect(tooltip()?.querySelector('kbd')?.textContent).toBe(t('spaceKey'));

    rerender({ isStarting: false, isPlaying: true });
    expect(tooltip()?.querySelector('span > span')?.textContent).toBe(t('pause'));
    expect(tooltip()?.querySelector('kbd')?.textContent).toBe(t('spaceKey'));
    leave(play);
    expect(tooltip()).toBeNull();

    rerender({ code: '' });
    expect(play.disabled).toBe(true);
    enter(play);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(tooltip()?.querySelector('span > span')?.textContent).toBe(t('play'));
    expect(tooltip()?.querySelector('kbd')?.textContent).toBe(t('spaceKey'));
    leave(play);

    enter(mode);
    expect(tooltip()?.textContent).toBe(t('playbackLoop'));
    expect(tooltip()?.querySelector('kbd')).toBeNull();
    expect(mode.hasAttribute('title')).toBe(false);
    rerender({ playbackMode: 'once' });
    expect(tooltip()?.textContent).toBe(t('playbackOnce'));
  });

  it('offers update after play, only while an edit is outrunning the sound', () => {
    installMatchMedia(false);
    const onUpdate = vi.fn();
    const { container, root, rerender } = renderCodePanel({ onUpdate });
    roots.push(root);

    const updateSelector = `button[aria-label="${t('updatePattern')}"]`;

    // Nothing is playing: no running pattern to swap into.
    expect(container.querySelector(updateSelector)).toBeNull();
    // Still nothing playing, edit or not.
    rerender({ isDirty: true });
    expect(container.querySelector(updateSelector)).toBeNull();
    // Playing what the buffer holds: the swap would put back the same pattern.
    rerender({ isPlaying: true, isDirty: false });
    expect(container.querySelector(updateSelector)).toBeNull();

    rerender({ isPlaying: true, isDirty: true });
    const transport = container.querySelector('[data-testid="code-panel-play-control"]');
    const labels = [...(transport?.querySelectorAll('button') ?? [])]
      .map((button) => button.getAttribute('aria-label'));
    expect(labels).toEqual([t('pause'), t('updatePattern')]);
    // Loop/once leads the right-hand group, just left of volume.
    const rightActions = container.querySelector('[data-testid="code-panel-right-actions"]');
    expect(rightActions?.querySelector('button')?.getAttribute('aria-label')).toBe(t('playbackLoop'));

    const updateButton = container.querySelector<HTMLButtonElement>(updateSelector);
    expect(updateButton?.disabled).toBe(false);
    act(() => updateButton?.click());
    expect(onUpdate).toHaveBeenCalledOnce();

    // The edit stops being pending the moment it is swapped in.
    rerender({ isPlaying: true, isDirty: false });
    expect(container.querySelector(updateSelector)).toBeNull();
  });

  it('follows a seek made elsewhere, such as a time key in a reply', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    act(() => seekListeners.forEach((listener) => listener(16)));

    expect(container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent).toBe('00:32/01:04');
  });

  it('seeks continuously and keeps the selected time while stopped', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const seek = container.querySelector<HTMLInputElement>('[data-testid="code-panel-playback-seek"]');
    const track = container.querySelector<HTMLElement>('[data-testid="code-panel-playback-track"]');
    const thumb = container.querySelector<HTMLElement>('[data-testid="code-panel-playback-progress-thumb"]');

    act(() => {
      seek?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      if (!seek) return;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setValue?.call(seek, '500');
      seek.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(strudelService.seekPlayback).toHaveBeenCalledWith(0.5, 32);
    expect(container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent).toBe('00:32/01:04');
    expect(track?.classList.contains('h-[4px]')).toBe(true);
    expect(thumb?.classList.contains('h-4')).toBe(true);
    expect(thumb?.classList.contains('w-4')).toBe(true);
    expect(thumb?.classList.contains('opacity-100')).toBe(true);

    act(() => {
      if (!seek) return;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setValue?.call(seek, '1000');
      seek.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(strudelService.seekPlayback).toHaveBeenLastCalledWith(1, 32);

    act(() => {
      seek?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
    expect(track?.classList.contains('h-[2px]')).toBe(true);
    expect(thumb?.classList.contains('h-[10px]')).toBe(true);
    expect(thumb?.classList.contains('opacity-0')).toBe(true);
  });

  it('keeps an exact loop-end seek at 100% and wraps a running position past the loop', () => {
    installMatchMedia(false);
    let nextFrame = 0;
    const frames = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = ++nextFrame;
      frames.set(id, callback);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    const tick = () => {
      const pending = [...frames.values()];
      frames.clear();
      act(() => pending.forEach((callback) => callback(0)));
    };
    const { container, root, rerender } = renderCodePanel();
    roots.push(root);
    const time = () => container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent;

    // A stopped seek to the exact loop end is an intentional endpoint.
    act(() => {
      const input = container.querySelector<HTMLInputElement>('[data-testid="code-panel-playback-seek"]');
      if (!input) return;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setValue?.call(input, '1000');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(time()).toBe('01:04/01:04');

    // Two full loops in, a playing transport shows the phase inside one loop.
    rerender({ isPlaying: true, getPlaybackPosition: vi.fn(() => 64.25) });
    tick();
    expect(time()).toBe('00:00/01:04');

    // Just before the loop end it stays inside the same loop...
    rerender({ getPlaybackPosition: vi.fn(() => 31.75) });
    tick();
    expect(time()).toBe('01:03/01:04');

    // ...and just past it rolls back to the loop's opening.
    rerender({ getPlaybackPosition: vi.fn(() => 32.5) });
    tick();
    expect(time()).toBe('00:01/01:04');
  });

  it('keeps the sounding piece on the progress bar until an edit is evaluated', () => {
    installMatchMedia(false);
    const playingCode = 'setcps(0.5)\ns("bd sd").mask("<1 0>/16")';
    const editedCode = 'setcps(0.5)\ns("bd sd hh").mask("<1 0>/8")';
    const { container, root, rerender } = renderCodePanel({
      isPlaying: true,
      activeCode: playingCode,
      code: playingCode,
    });
    roots.push(root);

    const time = () => container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent;
    expect(time()).toBe('00:00/01:04');

    // Typed into the editor but not evaluated: the transport is still on the
    // old piece, so its duration is too.
    rerender({ code: editedCode, isDirty: true });
    expect(time()).toBe('00:00/01:04');

    // Updated into the running pattern — now it is the sounding piece.
    rerender({ code: editedCode, activeCode: editedCode, isDirty: false });
    expect(time()).toBe('00:00/00:32');
  });

  it('wraps the display after its span without seeking or restarting playback', () => {
    installMatchMedia(false);
    let nextFrame: FrameRequestCallback | null = null;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      nextFrame = callback;
      return 1;
    });
    const onPlay = vi.fn();
    const onPause = vi.fn();
    const onUpdate = vi.fn();
    const { container, root } = renderCodePanel({
      code: 'setcps(0.5)\nn("<0 1>")',
      isPlaying: true,
      onPlay,
      onPause,
      onUpdate,
    });
    roots.push(root);

    expect(container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent)
      .toBe('00:00/00:04');
    seekState.cycle = 2.5;
    act(() => nextFrame?.(5_000));
    expect(container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent)
      .toBe('00:01/00:04');
    expect(strudelService.seekPlayback).not.toHaveBeenCalled();
    expect(onPlay).not.toHaveBeenCalled();
    expect(onPause).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('shows the editor buffer duration while nothing is sounding', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel({
      code: 'setcps(0.5)\ns("bd sd hh").mask("<1 0>/8")',
      activeCode: 'setcps(0.5)\ns("bd sd").mask("<1 0>/16")',
    });
    roots.push(root);

    expect(container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent).toBe('00:00/00:32');
  });

  it('disables seeking when there is no playable code', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel({ code: '' });
    roots.push(root);

    expect(container.querySelector<HTMLInputElement>('[data-testid="code-panel-playback-seek"]')?.disabled).toBe(true);
    expect(container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent).toBe('00:00/00:00');
  });

  it('keeps the selected progress visible while paused', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel({ isPaused: true });
    roots.push(root);

    const seek = container.querySelector<HTMLInputElement>('[data-testid="code-panel-playback-seek"]');
    act(() => {
      if (!seek) return;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setValue?.call(seek, '500');
      seek.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent).toBe('00:32/01:04');
    expect(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('play')}"]`)).not.toBeNull();
  });

  it('commits pause, stop, replacement and drag revisions before another animation frame', () => {
    installMatchMedia(false);
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const long = 'setcps(0.4)\ns("~").slow(32)';
    const short = 'setcps(1/3)\ns("~").slow(5)';
    const { container, root, rerender } = renderCodePanel({ code: long });
    roots.push(root);
    const check = (text: string, percent: number) => {
      expect(container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent).toBe(text);
      const fill = container.querySelector<HTMLElement>('[data-testid="code-panel-playback-progress-fill"]')!;
      expect(parseFloat(fill.style.width)).toBeCloseTo(percent, 10);
      expect(container.querySelector('[data-testid="code-panel-playback-seek"]')?.getAttribute('aria-valuetext')).toBe(text);
    };
    for (let i = 0; i < 4; i++) {
      rerender({ isPlaying: true });
      seekState.cycle = 16;
      rerender({ isPaused: true });
      check('00:40/01:20', 50);
      seekState.cycle = 0;
      rerender({ code: short });
      check('00:00/00:15', 0);
      const code = 'setcps(32/70.735)\ns("~").slow(32)';
      seekState.cycle = 32 * 0.91;
      rerender({ code });
      check('01:04/01:10', 91);
      seekState.cycle = 32;
      strudelService.transportSnapshot.revision++;
      rerender({ code });
      check('01:10/01:10', 100);
      seekState.cycle = 31;
      rerender({ isPlaying: true });
      check('01:17/01:20', 96.875);
      seekState.cycle = 0;
      rerender({});
      check('00:00/01:20', 0);
    }
  });

  it('samples the service cycle instead of advancing from wall-clock time', () => {
    installMatchMedia(false);
    let cycle = 4;
    let nextFrame = 0;
    const frames = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = ++nextFrame;
      frames.set(id, callback);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    const tick = (time: number) => {
      const pending = [...frames.values()];
      frames.clear();
      act(() => pending.forEach((callback) => callback(time)));
    };
    const getPlaybackPosition = vi.fn(() => cycle);
    const { container, root, rerender } = renderCodePanel({
      isPlaying: true,
      getPlaybackPosition,
      seekPlayback: vi.fn(() => true),
    });
    roots.push(root);

    const time = () => container.querySelector('[data-testid="code-panel-playback-time"]')?.textContent;
    tick(0);
    expect(time()).toBe('00:08/01:04');

    // Advancing the callback timestamp cannot move the UI when the scheduler
    // has not moved.
    tick(60_000);
    expect(time()).toBe('00:08/01:04');

    cycle = 8;
    tick(60_016);
    expect(time()).toBe('00:16/01:04');

    cycle = 32;
    rerender({ isPlaying: false, isPaused: true });
    tick(60_032);
    expect(time()).toBe('01:04/01:04');

    cycle = 33;
    rerender({ isPlaying: true, isPaused: false });
    tick(60_048);
    rerender({ isPlaying: false, isPaused: true });
    tick(60_048);
    expect(time()).toBe('00:02/01:04');
  });

  it('releases pointer-originated seek focus after the pointer leaves', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const seek = container.querySelector<HTMLInputElement>('[data-testid="code-panel-playback-seek"]');
    const wrapper = seek?.parentElement;

    act(() => {
      seek?.focus();
      seek?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      seek?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      wrapper?.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
    });

    expect(document.activeElement).not.toBe(seek);
  });

  it('disables and grays the play button with a zero duration when code is empty', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel({ code: '' });
    roots.push(root);

    const playButton = container.querySelector<HTMLButtonElement>('[data-testid="code-panel-controls-layer"] button');
    const time = container.querySelector('[data-testid="code-panel-playback-time"]');

    expect(playButton?.disabled).toBe(true);
    expect(playButton?.classList.contains('control-button-surface')).toBe(true);
    expect(playButton?.className).not.toContain('disabled:bg-');
    expect(playButton?.classList.contains('disabled:text-control-icon-disabled')).toBe(true);
    expect(time?.textContent).toBe('00:00/00:00');
  });

  it('renders volume, share, and export as icon-only actions on the right', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const actions = container.querySelector('[data-testid="code-panel-right-actions"]');
    const labels = [...(actions?.querySelectorAll('button') ?? [])]
      .map((button) => button.getAttribute('aria-label'));

    expect(labels).toEqual([t('playbackLoop'), t('mute'), t('share'), t('download'), t('collapseViz')]);
    expect(actions?.querySelector('.lucide-volume-2')).not.toBeNull();
    expect(actions?.querySelector('.lucide-share-2')).not.toBeNull();
    expect(actions?.querySelector('.lucide-download')).not.toBeNull();
    const volumeButton = actions?.querySelector<HTMLButtonElement>(`button[aria-label="${t('mute')}"]`);
    const shareButton = actions?.querySelector<HTMLButtonElement>(`button[aria-label="${t('share')}"]`);
    const exportButton = actions?.querySelector<HTMLButtonElement>(`button[aria-label="${t('download')}"]`);
    const capsule = actions?.querySelector('[data-testid="code-panel-share-export-capsule"]');
    expect(volumeButton?.classList.contains('rounded-full')).toBe(true);
    // Its disc is drawn by the goo field behind the group, not by the button.
    expect(volumeButton?.classList.contains('control-button-surface')).toBe(false);
    expect(container.querySelector('[data-testid="code-panel-goo-field"]')?.children).toHaveLength(3);
    expect(volumeButton?.classList.contains('cursor-pointer')).toBe(true);
    expect(shareButton?.classList.contains('cursor-pointer')).toBe(true);
    expect(exportButton?.classList.contains('cursor-pointer')).toBe(true);
    expect(container.querySelector('[data-testid="code-panel-capsule-ground"]')?.classList.contains('control-button-surface')).toBe(true);
    expect(capsule?.querySelectorAll('button')).toHaveLength(3);
    expect(volumeButton?.hasAttribute('title')).toBe(false);
    expect(shareButton?.hasAttribute('title')).toBe(false);
    expect(exportButton?.hasAttribute('title')).toBe(false);
    const playButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('play')}"]`);
    expect(playButton?.hasAttribute('title')).toBe(false);
    expect(volumeButton?.classList.contains('hover:text-control-icon-hover')).toBe(true);
    expect(shareButton?.classList.contains('hover:text-text-primary')).toBe(true);
    expect(exportButton?.classList.contains('hover:text-text-primary')).toBe(true);
    actions?.querySelectorAll('button').forEach((button) => {
      expect(button.classList.contains('hover:opacity-70')).toBe(false);
    });
  });

  it('toggles the visualizer pane from the capsule and swaps its label', () => {
    installMatchMedia(false);
    const onToggleViz = vi.fn();
    const { container, root, rerender } = renderCodePanel({ onToggleViz });
    roots.push(root);

    const collapse = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('collapseViz')}"]`);
    act(() => collapse?.click());
    expect(onToggleViz).toHaveBeenCalledTimes(1);

    rerender({ vizCollapsed: true });
    expect(container.querySelector(`button[aria-label="${t('expandViz')}"]`)).not.toBeNull();
    expect(container.querySelector(`button[aria-label="${t('collapseViz')}"]`)).toBeNull();
  });

  it('drops the visualizer toggle when the studio animation is switched off', () => {
    installMatchMedia(false);
    // The particle galaxy exists only under the dark palette — the light half
    // clamps a stored `galaxy` back to the ASCII field — so the theme has to be
    // asked for here rather than left to whatever the default happens to be.
    localStorage.setItem('vibe_theme', 'dark');
    localStorage.setItem('vibe_animation', 'galaxy');
    const { container, root } = renderCodePanel({ vizEnabled: false, vizCollapsed: true });
    roots.push(root);

    const actions = container.querySelector('[data-testid="code-panel-right-actions"]');
    const labels = [...(actions?.querySelectorAll('button') ?? [])]
      .map((button) => button.getAttribute('aria-label'));

    expect(labels).toEqual([t('playbackLoop'), t('mute'), t('share'), t('download')]);

    // The capsule is re-cut for two buttons — 36px narrower, which is the
    // toggle plus the gap that sat beside it — so the pair keeps the trio's
    // spacing and the volume button slides right with the capsule's edge.
    const capsule = actions?.querySelector('[data-testid="code-panel-share-export-capsule"]');
    expect(capsule?.querySelectorAll('button')).toHaveLength(2);
    expect((capsule as HTMLElement | null)?.style.width).toBe('76px');
    const ground = container.querySelector<HTMLElement>('[data-testid="code-panel-capsule-ground"]');
    expect(ground?.style.width).toBe('76px');
    expect(ground?.style.clipPath).toContain('H 60 C 70.8 0 76 5.2');

    // Collapsed, but with no pane to stand in for: the motes stay still.
    expect(
      container.querySelector('[data-testid="code-panel-particle-field"]')?.getAttribute('data-active'),
    ).toBe('false');
  });

  it('gives the timeline room back in stages as the bar narrows, and takes it back as it widens', () => {
    installMatchMedia(false);
    vi.useFakeTimers();
    const observers: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { observers.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    try {
      const { container, root } = renderCodePanel({ vizEnabled: false });
      roots.push(root);
      const track = container.querySelector<HTMLElement>('[data-testid="code-panel-playback-room"]')!;
      const actions = container.querySelector<HTMLElement>('[data-testid="code-panel-right-actions"]')!;
      const ground = container.querySelector<HTMLElement>('[data-testid="code-panel-capsule-ground"]')!;
      const time = () => container.querySelector<HTMLElement>('[data-testid="code-panel-playback-time"]');
      Object.defineProperty(time()!, 'clientWidth', { configurable: true, value: 60 });
      const setRoom = (width: number) => Object.defineProperty(track, 'clientWidth', { configurable: true, value: width });
      // The bar resizes to leave `width`; once the stage's transition is over
      // layout has handed the room `after` (what the stage freed or took).
      const resize = (width: number, after = width) => {
        setRoom(width);
        act(() => observers.forEach((callback) => callback()));
        setRoom(after);
        act(() => { vi.advanceTimersByTime(400); });
      };
      const stage = () => Number(actions.dataset.foldStage);

      resize(200);
      expect(stage()).toBe(0);
      expect(ground.style.width).toBe('76px');

      // 90px: volume merging frees 16px, which is enough.
      resize(90, 106);
      expect(stage()).toBe(1);
      expect(ground.style.width).toBe('112px');

      // 40px: loop/once merges and the gap after the time closes up, together.
      resize(40, 104);
      expect(stage()).toBe(3);
      expect(ground.style.width).toBe('148px');
      expect(time()).not.toBeNull();

      // Nothing left but the readout itself: it goes, so nothing can sit on it.
      resize(10, 94);
      expect(stage()).toBe(4);
      expect(time()).toBeNull();
      expect(container.querySelector('input[type="range"]')?.getAttribute('aria-valuetext')).toMatch(/\//);

      // Widening undoes every stage the room now affords, in reverse.
      resize(300);
      expect(stage()).toBe(0);
      expect(time()).not.toBeNull();
      expect(ground.style.width).toBe('76px');
      // The order of the keys never changes: they merge by moving, not by moving house.
      expect([...actions.querySelectorAll('button')].slice(0, 2).map((b) => b.getAttribute('aria-label')))
        .toEqual([t('playbackLoop'), t('mute')]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('runs the particle layer only while the visualizer is collapsed', () => {
    installMatchMedia(false);
    localStorage.setItem('vibe_theme', 'dark'); // the galaxy is a dark-palette animation
    localStorage.setItem('vibe_animation', 'galaxy');
    const { container, root, rerender } = renderCodePanel();
    roots.push(root);

    const particles = container.querySelector('[data-testid="code-panel-particle-field"]');

    // Always mounted so the fade has something to animate; only the drift is
    // keyed off the collapsed state.
    expect(particles).not.toBeNull();
    expect(particles?.getAttribute('data-active')).toBe('false');

    rerender({ vizCollapsed: true });
    expect(particles?.getAttribute('data-active')).toBe('true');
    // The motes stand in for the visualizer, so they must not intercept
    // clicks meant for the transport controls underneath.
    expect(particles?.getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps track-pane controls without particles when decorative animation is disabled', () => {
    installMatchMedia(false);
    localStorage.setItem('vibe_theme', 'dark');
    localStorage.setItem('vibe_animation', 'galaxy');
    const { container, root } = renderCodePanel({ vizEnabled: true, vizCollapsed: true, vizAnimationEnabled: false });
    roots.push(root);
    expect(container.querySelector(`[aria-label="${t('expandViz')}"]`)).not.toBeNull();
    expect(container.querySelector('[data-testid="code-panel-particle-field"]')?.getAttribute('data-active')).toBe('false');
  });

  it('leaves the bar clear when the collapsed pane is the ASCII animation', () => {
    installMatchMedia(false);
    localStorage.setItem('vibe_theme', 'dark'); // so that picking `galaxy` below is available at all
    localStorage.setItem('vibe_animation', 'galaxy-ascii');
    const { container, root } = renderCodePanel({ vizCollapsed: true });
    roots.push(root);

    // Only the galaxy's motes carry over into the bar: ASCII characters snowing
    // across the transport would read as a second run of text, so that pane
    // stands in for itself and the layer is not mounted at all.
    expect(container.querySelector('[data-testid="code-panel-particle-field"]')).toBeNull();

    // Picking the galaxy hands the bar its motes back on the spot, without
    // waiting for the pane to be expanded and collapsed again.
    act(() => setAnimationPreference('galaxy'));

    const particles = container.querySelector('[data-testid="code-panel-particle-field"]');
    expect(particles).not.toBeNull();
    expect(particles?.getAttribute('data-active')).toBe('true');
  });

  it('anchors the compact download popover above the player download button with a pointer caret', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const exportButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('download')}"]`)!;
    vi.spyOn(exportButton, 'getBoundingClientRect').mockReturnValue({
      top: 560,
      right: 760,
      bottom: 592,
      left: 728,
      width: 32,
      height: 32,
      x: 728,
      y: 560,
      toJSON: () => ({}),
    });

    act(() => exportButton.click());

    const popover = document.querySelector<HTMLElement>('[data-testid="export-popover"]')!;
    const caret = document.querySelector<HTMLElement>('[data-testid="export-popover-caret"]');
    expect(popover).not.toBeNull();
    expect(caret).not.toBeNull();
    expect(popover.style.top).toBe('');
    expect(window.innerHeight - parseInt(popover.style.bottom, 10)).toBeLessThan(560);
    expect(popover.style.left).toMatch(/^\d+px$/);
  });

  it('opens volume on hover and closes after leaving both trigger and popover', () => {
    vi.useFakeTimers();
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const volumeButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('mute')}"]`);
    act(() => {
      volumeButton?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });

    const popover = document.querySelector<HTMLElement>('[data-testid="code-panel-volume-popover"]');
    expect(popover).not.toBeNull();

    act(() => {
      volumeButton?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
      vi.advanceTimersByTime(100);
      popover?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      vi.advanceTimersByTime(100);
    });
    expect(document.querySelector('[data-testid="code-panel-volume-popover"]')).not.toBeNull();

    act(() => {
      popover?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
      vi.advanceTimersByTime(150);
    });
    expect(document.querySelector('[data-testid="code-panel-volume-popover"]')).toBeNull();
  });

  it('shows share and export hover labels above their buttons', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const shareButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('share')}"]`);
    const exportButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('download')}"]`);

    act(() => {
      shareButton?.parentElement?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      exportButton?.parentElement?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });

    const shareLabel = document.querySelector<HTMLElement>('[data-testid="code-panel-share-hover-label"]');
    const exportLabel = document.querySelector<HTMLElement>('[data-testid="code-panel-export-hover-label"]');
    expect(shareLabel?.textContent).toBe(t('share'));
    expect(exportLabel?.textContent).toBe(t('download'));
    expect(shareLabel?.classList.contains('primary-nav-tooltip')).toBe(true);
    expect(exportLabel?.classList.contains('primary-nav-tooltip')).toBe(true);
    expect(shareLabel?.parentElement?.style.bottom).not.toBe('');
    expect(exportLabel?.parentElement?.style.bottom).not.toBe('');
  });

  it('opens a vertical volume popover and updates master volume', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const volumeButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('mute')}"]`);
    act(() => {
      volumeButton?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });

    const popover = document.querySelector<HTMLElement>('[data-testid="code-panel-volume-popover"]');
    const slider = document.querySelector<HTMLInputElement>('[data-testid="code-panel-volume-slider"]');
    expect(popover?.textContent).toContain('100%');
    expect(popover?.classList.contains('w-[44px]')).toBe(true);
    expect(popover?.classList.contains('gap-1')).toBe(true);
    expect(popover?.classList.contains('py-2')).toBe(true);
    expect(popover?.classList.contains('border')).toBe(true);
    expect(popover?.classList.contains('border-border')).toBe(true);
    expect(slider?.getAttribute('aria-orientation')).toBe('vertical');
    expect(slider?.classList.contains('code-panel-volume-slider')).toBe(true);
    expect(slider?.classList.contains('h-20')).toBe(true);
    expect(slider?.style.getPropertyValue('--volume-progress')).toBe('100%');

    act(() => {
      if (!slider) return;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setValue?.call(slider, '45');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(strudelService.setMasterVolume).toHaveBeenLastCalledWith(0.45);
    expect(popover?.textContent).toContain('45%');
    expect(slider?.style.getPropertyValue('--volume-progress')).toBe('45%');
  });

  it("sets the volume slider's fill from the playback accent, same as the progress bar", () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel({ accentColor: '#99CC3E' });
    roots.push(root);

    const volumeButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('mute')}"]`);
    act(() => {
      volumeButton?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });

    const slider = document.querySelector<HTMLInputElement>('[data-testid="code-panel-volume-slider"]');
    expect(slider?.style.getPropertyValue('--volume-slider-fill')).toBe('#99CC3E');
  });

  it('leaves the volume slider fill unset without a playback accent', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel({ accentColor: null });
    roots.push(root);

    const volumeButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('mute')}"]`);
    act(() => {
      volumeButton?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });

    const slider = document.querySelector<HTMLInputElement>('[data-testid="code-panel-volume-slider"]');
    // Unset, not written empty: the CSS rule's app-theme playback token paints
    // the default while keeping a playing piece free to provide an override.
    expect(slider?.style.getPropertyValue('--volume-slider-fill')).toBe('');
  });

  it('toggles mute and restores the last nonzero volume', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    let volumeButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('mute')}"]`);
    act(() => {
      volumeButton?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const slider = document.querySelector<HTMLInputElement>('[data-testid="code-panel-volume-slider"]');
    act(() => {
      if (!slider) return;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setValue?.call(slider, '45');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });

    act(() => volumeButton?.click());

    volumeButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('unmute')}"]`);
    expect(strudelService.setMasterVolume).toHaveBeenLastCalledWith(0);
    expect(volumeButton?.getAttribute('aria-pressed')).toBe('true');
    expect(volumeButton?.querySelector('.lucide-volume-x')).not.toBeNull();
    expect(document.querySelector('[data-testid="code-panel-volume-popover"]')?.textContent).toContain('0%');

    act(() => volumeButton?.click());

    expect(strudelService.setMasterVolume).toHaveBeenLastCalledWith(0.45);
    expect(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('mute')}"]`)?.getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps volume enabled but disables share and export when code is empty', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel({ code: '' });
    roots.push(root);

    expect(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('mute')}"]`)?.disabled).toBe(false);
    expect(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('share')}"]`)?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('download')}"]`)?.disabled).toBe(true);
  });

  it('opens the compact download popover above the export icon', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const exportButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('download')}"]`);
    act(() => exportButton?.click());

    const popover = document.querySelector('[data-testid="export-popover"]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain(t('exportDownloadSong'));
  });

  it('matches playback progress bar whole-second total duration in the export popover without decimals while exporting exact fractional endMs', async () => {
    installMatchMedia(false);
    const fractionalCode = `setcpm(16.25)
stack(
  /* @layer RH */
  note("c4 d4 e4 f4").slow(15).s("piano"),
  /* @layer LH */
  note("c3 g2 a2 f2").slow(15).s("piano")
)`;
    const onExport = vi.fn().mockResolvedValue(true);
    const { container, root } = renderCodePanel({ code: fractionalCode, onExport });
    roots.push(root);

    // Playback progress bar shows 00:55
    expect(container.textContent).toContain('00:55');

    const exportButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('download')}"]`)!;
    act(() => exportButton.click());

    const duration = document.querySelector('[data-testid="export-duration"]');
    expect(duration?.textContent).toBe('55s');
    expect(duration?.textContent).not.toContain('.');

    // Stems ZIP download sends exact 55385ms and renders clean receipt with no manifest toggle/list
    act(() => { document.querySelector<HTMLButtonElement>('[data-testid="export-stems-toggle"]')?.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="export-primary-btn"]')?.click(); });

    expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({
      code: fractionalCode,
      startMs: 0,
      endMs: 55385,
      stems: [
        { name: 'RH', tracks: ['RH'], filename: '01_RH' },
        { name: 'LH', tracks: ['LH'], filename: '02_LH' },
      ],
    }));
    const receipt = document.querySelector('[data-testid="export-receipt"]');
    expect(receipt?.textContent).toContain('Test session.zip');
    expect(document.querySelector('[data-testid="export-manifest-toggle"]')).toBeNull();
    expect(document.querySelector('[data-testid="export-manifest-list"]')).toBeNull();
  });

  it('disables autocompletion on mobile', () => {
    installMatchMedia(true);

    const { root } = renderCodePanel();
    roots.push(root);

    expect(strudelService.setAutocompletionEnabled).toHaveBeenCalledWith(false);
  });

  it('updates autocompletion and line wrapping when crossing the mobile breakpoint both ways', () => {
    const setMobile = installMatchMedia(false);
    const { root } = renderCodePanel();
    roots.push(root);

    act(() => setMobile(true));
    expect(strudelService.setAutocompletionEnabled).toHaveBeenLastCalledWith(false);
    expect(strudelService.setLineWrappingEnabled).toHaveBeenLastCalledWith(true);

    act(() => setMobile(false));
    expect(strudelService.setAutocompletionEnabled).toHaveBeenLastCalledWith(true);
    expect(strudelService.setLineWrappingEnabled).toHaveBeenLastCalledWith(false);
  });

  it('wraps long lines on mobile but not on desktop', () => {
    installMatchMedia(true);
    const { root } = renderCodePanel();
    roots.push(root);

    expect(strudelService.setLineWrappingEnabled).toHaveBeenCalledWith(true);

    installMatchMedia(false);
    const second = renderCodePanel();
    roots.push(second.root);

    expect(strudelService.setLineWrappingEnabled).toHaveBeenLastCalledWith(false);
  });

  it('gives the mobile bar the key that puts the editor over the whole window', () => {
    installMatchMedia(true);
    const onToggleViz = vi.fn();
    const { container, root, rerender } = renderCodePanel({ onToggleViz });
    roots.push(root);

    const bar = container.querySelector('[data-testid="code-panel-mobile-controls"]');
    const toggle = bar?.querySelector<HTMLButtonElement>(
      '[data-testid="code-panel-mobile-viz-toggle"]',
    );

    // Open, it offers to shut the animation — the label names the pane, which
    // is what actually moves. Which way the glyph runs is a separate question
    // and has a test of its own below.
    expect(toggle?.getAttribute('aria-label')).toBe(t('collapseViz'));
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');
    // Not a disc: the two keys to its left act on the sound and wear the cap
    // that says so, and a third one here would read as a third transport key.
    expect(toggle?.classList.contains('control-button-surface')).toBe(false);

    act(() => toggle?.click());
    expect(onToggleViz).toHaveBeenCalledTimes(1);

    rerender({ vizCollapsed: true });
    expect(toggle?.getAttribute('aria-label')).toBe(t('expandViz'));
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');
  });

  it('lets the guide\'s listen start but not pause, and holds the timeline still', () => {
    installMatchMedia(true);
    const onPlay = vi.fn();
    const onPause = vi.fn();
    const { container, root, rerender } = renderCodePanel({ onPlay, onPause, guidePlay: { playDisabled: true } });
    roots.push(root);
    const play = () => container.querySelector<HTMLButtonElement>(
      '[data-testid="code-panel-mobile-controls"] [data-onboarding-target="play"]',
    )!;
    const seek = () => container.querySelectorAll<HTMLInputElement>('[data-testid="code-panel-playback-seek"]');

    // Sounds not ready: nothing to start yet.
    expect(play().disabled).toBe(true);
    rerender({ guidePlay: { playDisabled: false } });
    expect(play().disabled).toBe(false);
    act(() => play().click());
    expect(onPlay).toHaveBeenCalledTimes(1);

    // Playing: the key shows pause but cannot be pressed until the 5 seconds end.
    rerender({ isPlaying: true, guidePlay: { playDisabled: false } });
    expect(play().disabled).toBe(true);
    act(() => play().click());
    expect(onPause).not.toHaveBeenCalled();
    expect([...seek()].every((input) => input.disabled)).toBe(true);

    // Without the guide, pausing is open as ever.
    rerender({ isPlaying: true, guidePlay: undefined });
    expect(play().disabled).toBe(false);
  });

  it('drops the mobile viz key when there is no animation to shut', () => {
    installMatchMedia(true);
    const { container, root } = renderCodePanel({ vizEnabled: false });
    roots.push(root);

    const bar = container.querySelector('[data-testid="code-panel-mobile-controls"]');
    expect(bar?.querySelector('[data-testid="code-panel-mobile-viz-toggle"]')).toBeNull();
    // The bar takes its full right margin back: the padding was cut to seat a
    // key that is no longer there.
    expect(bar?.classList.contains('pr-4')).toBe(true);
  });

  it('stands the mobile bar on a flat ground instead of the desktop glass', () => {
    installMatchMedia(true);
    const { container, root } = renderCodePanel();
    roots.push(root);

    const bar = container.querySelector('[data-testid="code-panel-mobile-controls"]');

    // No lit field: the glass and its lights describe a strip raised above a
    // page, and this bar has an opaque window under it rather than a page.
    expect(bar?.querySelector('[data-testid="code-panel-light-field"]')).toBeNull();
    expect(bar?.querySelectorAll('svg.code-panel-light-blob')).toHaveLength(0);
    // The ground is stated in CSS, on the class that carries it — nothing here
    // may paint the editor's own colour over it.
    expect(bar?.classList.contains('code-panel-mobile-controls')).toBe(true);
    expect(bar?.classList.contains('bg-conversation-surface')).toBe(false);
    // The desktop bar keeps all of it — the glass is not gone, it is where the
    // page it stands on is real.
    installMatchMedia(false);
    const desktop = renderCodePanel();
    roots.push(desktop.root);
    const desktopBar = desktop.container.querySelector('[data-testid="code-panel-controls-layer"]');
    expect(desktopBar?.querySelector('[data-testid="code-panel-light-field"]')).not.toBeNull();
  });

  it('turns the mobile viz key on what happens to the editor', () => {
    installMatchMedia(true);
    const { container, root, rerender } = renderCodePanel();
    roots.push(root);

    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="code-panel-mobile-viz-toggle"]',
    );

    // With the animation up, pressing this expands the editor over it: the
    // arrows point out. The label still names the pane, which is what moves.
    expect(toggle?.querySelector('.lucide-maximize-2')).not.toBeNull();
    expect(toggle?.getAttribute('aria-label')).toBe(t('collapseViz'));

    // With the animation gone, pressing it gives the height back: arrows in.
    rerender({ vizCollapsed: true });
    expect(toggle?.querySelector('.lucide-minimize-2')).not.toBeNull();
    expect(toggle?.getAttribute('aria-label')).toBe(t('expandViz'));
  });

  it.each([true, false])('stays silent while cloud sync is healthy (mobile: %s)', (mobile) => {
    installMatchMedia(mobile);
    const { container, root } = renderCodePanel({
      syncStatus: 'saving',
      showSyncStatus: true,
    });
    roots.push(root);

    expect(container.querySelector('[data-session-sync-status]')).toBeNull();
  });

  it('floats an unsynced warning over the code without taking layout height', () => {
    installMatchMedia(false);
    const { container, root } = renderCodePanel({
      syncStatus: 'offline',
      showSyncStatus: true,
    });
    roots.push(root);

    const status = container.querySelector('[data-session-sync-status="offline"]');
    expect(status).not.toBeNull();
    expect(status?.closest('.absolute')).not.toBeNull();
  });

  it('anchors the sync warning independently of the error banner', () => {
    installMatchMedia(false);
    const withError = renderCodePanel({
      error: 'boom',
      syncStatus: 'offline',
      showSyncStatus: true,
    });
    const withoutError = renderCodePanel({
      syncStatus: 'offline',
      showSyncStatus: true,
    });
    roots.push(withError.root, withoutError.root);

    const capsuleOf = (c: HTMLElement) => c.querySelector('[data-session-sync-status="offline"]');
    const overlay = capsuleOf(withError.container)?.parentElement;
    expect(overlay).not.toBeNull();
    // The error banner is a top-right popover, so it shares no row with the
    // capsule and cannot push it around: the capsule is the bottom overlay's
    // only child whether or not the code is broken.
    const banner = withError.container.querySelector('[data-testid="code-panel-runtime-error"]');
    expect(banner).not.toBeNull();
    expect(overlay?.contains(banner)).toBe(false);
    expect(overlay?.childElementCount).toBe(1);
    const overlayWithoutError = capsuleOf(withoutError.container)?.parentElement;
    expect(overlayWithoutError?.childElementCount).toBe(1);
    expect(overlayWithoutError?.className).toBe(overlay?.className);
  });

  it('keeps export buttons enabled and never auto-unmutes the player when exporting while muted', async () => {
    installMatchMedia(false);
    const onExport = vi.fn().mockResolvedValue(true);
    const multiTrackCode = `setcps(0.5)
stack(
  /* @layer RH */
  note("c4 d4").s("piano"),
  /* @layer LH */
  note("c3 g2").s("piano")
)`;
    const { container, root } = renderCodePanel({ code: multiTrackCode, onExport });
    roots.push(root);

    // Mute studio player.
    const muteBtn = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('mute')}"]`)!;
    act(() => muteBtn.click());
    expect(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('unmute')}"]`)?.getAttribute('aria-pressed')).toBe('true');
    expect(strudelService.setMasterVolume).toHaveBeenLastCalledWith(0);

    // Open compact download popover while player is muted.
    const exportButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('download')}"]`)!;
    act(() => exportButton.click());

    const mixBtn = document.querySelector<HTMLButtonElement>('[data-testid="export-primary-btn"]')!;
    const stemsToggle = document.querySelector<HTMLButtonElement>('[data-testid="export-stems-toggle"]')!;
    expect(mixBtn.disabled).toBe(false);
    expect(stemsToggle.disabled).toBe(false);

    // Mix export while muted succeeds and keeps muted monitor volume (0), never unmuting.
    await act(async () => { mixBtn.click(); });
    expect(onExport).toHaveBeenCalledOnce();
    expect(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('unmute')}"]`)?.getAttribute('aria-pressed')).toBe('true');
    expect(strudelService.setMasterVolume).toHaveBeenLastCalledWith(0);
  });

  it.each([
    { outcome: 'success' as const, direction: '25% -> mute' as const, initialVol: 0.25, nextVol: 0, initialLpf: 20000, nextLpf: 1350 },
    { outcome: 'success' as const, direction: 'mute -> 25%' as const, initialVol: 0, nextVol: 0.25, initialLpf: 1350, nextLpf: 20000 },
    { outcome: 'cancel' as const, direction: '25% -> mute' as const, initialVol: 0.25, nextVol: 0, initialLpf: 20000, nextLpf: 1350 },
    { outcome: 'cancel' as const, direction: 'mute -> 25%' as const, initialVol: 0, nextVol: 0.25, initialLpf: 1350, nextLpf: 20000 },
    { outcome: 'failure' as const, direction: '25% -> mute' as const, initialVol: 0.25, nextVol: 0, initialLpf: 20000, nextLpf: 1350 },
    { outcome: 'failure' as const, direction: 'mute -> 25%' as const, initialVol: 0, nextVol: 0.25, initialLpf: 1350, nextLpf: 20000 },
  ])(
    'never overwrites mid-export monitor volume/LPF switches with stale closure state on $outcome ($direction)',
    async ({ outcome, direction, initialVol, nextVol, initialLpf, nextLpf }) => {
      installMatchMedia(false);

      // Track live monitor gain and live LPF on the mocked service so any stale
      // post-export setMasterVolume(oldVolume) writeback immediately fails assertions.
      const serviceState = {
        liveGain: 1,
        liveLpfHz: 20000,
      };
      vi.mocked(strudelService.setMasterVolume).mockImplementation(async (val: number) => {
        serviceState.liveGain = val;
      });
      vi.mocked(strudelService.setMasterLPF).mockImplementation(async (hz: number) => {
        serviceState.liveLpfHz = hz;
      });

      let resolveExport!: (ok: boolean) => void;
      let capturedSignal: AbortSignal | undefined;
      const onExport = vi.fn((params: { signal?: AbortSignal }) => {
        capturedSignal = params.signal;
        return new Promise<boolean>((resolve) => {
          resolveExport = resolve;
          params.signal?.addEventListener('abort', () => resolve(false), { once: true });
        });
      });

      const multiTrackCode = `setcps(0.5)
stack(
  /* @layer RH */
  note("c4 d4").s("piano"),
  /* @layer LH */
  note("c3 g2").s("piano")
)`;
      const { container, root, rerender } = renderCodePanel({
        code: multiTrackCode,
        onExport,
        exportState: { status: 'idle', progress: 0 },
      });
      roots.push(root);

      const getVolumeBtn = () => container.querySelector<HTMLButtonElement>(
        `button[aria-label="${t('mute')}"], button[aria-label="${t('unmute')}"]`,
      )!;

      // 1. Configure initial volume (25% or muted with 25% remembered as last nonzero) & initial LPF.
      act(() => {
        getVolumeBtn().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      const slider = document.querySelector<HTMLInputElement>('[data-testid="code-panel-volume-slider"]')!;
      act(() => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setValue?.call(slider, '25');
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      });
      if (direction === 'mute -> 25%') {
        act(() => getVolumeBtn().click());
      }
      await strudelService.setMasterLPF(initialLpf);
      expect(serviceState.liveGain).toBe(initialVol);
      expect(serviceState.liveLpfHz).toBe(initialLpf);

      // 2. Open export popover and start mix download (export now in flight).
      const exportButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('download')}"]`)!;
      act(() => exportButton.click());
      const mixBtn = document.querySelector<HTMLButtonElement>('[data-testid="export-primary-btn"]')!;
      act(() => { mixBtn.click(); });
      expect(onExport).toHaveBeenCalledOnce();
      rerender({ code: multiTrackCode, onExport, exportState: { status: 'exporting', progress: 0.4 } });

      // 3. Mid-export: toggle mute via studio player button (25% -> muted OR muted -> 25%) and switch LPF.
      act(() => getVolumeBtn().click());
      await strudelService.setMasterLPF(nextLpf);
      expect(serviceState.liveGain).toBe(nextVol);
      expect(serviceState.liveLpfHz).toBe(nextLpf);

      const volumeCallsBeforeSettle = vi.mocked(strudelService.setMasterVolume).mock.calls.length;

      // 4. Settle export via success, cancel, or failure.
      if (outcome === 'success') {
        await act(async () => {
          resolveExport(true);
          await Promise.resolve();
        });
        rerender({ code: multiTrackCode, onExport, exportState: { status: 'idle', progress: 0 } });
      } else if (outcome === 'cancel') {
        const cancelBtn = document.querySelector<HTMLButtonElement>('[data-testid="export-cancel-btn"]');
        expect(cancelBtn).toBeTruthy();
        await act(async () => {
          cancelBtn!.click();
          await Promise.resolve();
        });
        expect(capturedSignal?.aborted).toBe(true);
        rerender({ code: multiTrackCode, onExport, exportState: { status: 'idle', progress: 0 } });
      } else {
        await act(async () => {
          resolveExport(false);
          await Promise.resolve();
        });
        rerender({ code: multiTrackCode, onExport, exportState: { status: 'error', progress: 0, error: 'Export failed' } });
      }

      // 5a. Assert CodePanel UI reflects the LATEST mute/volume state.
      const expectedMuted = nextVol === 0;
      const settledBtn = getVolumeBtn();
      expect(settledBtn.getAttribute('aria-label')).toBe(expectedMuted ? t('unmute') : t('mute'));
      expect(settledBtn.getAttribute('aria-pressed')).toBe(expectedMuted ? 'true' : 'false');
      act(() => {
        settledBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      expect(document.querySelector('[data-testid="code-panel-volume-popover"]')?.textContent).toContain(
        `${Math.round(nextVol * 100)}%`,
      );

      // 5b. Assert strudelService live gain & LPF remain at the LATEST values (zero stale writebacks!).
      expect(vi.mocked(strudelService.setMasterVolume).mock.calls.length).toBe(volumeCallsBeforeSettle);
      expect(serviceState.liveGain).toBe(nextVol);
      expect(serviceState.liveLpfHz).toBe(nextLpf);
    },
  );
});
