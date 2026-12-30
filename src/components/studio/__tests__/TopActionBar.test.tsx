// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../hooks/useChat';
import type { Session } from '../../../hooks/useSessions';
import { t } from '../../../lib/i18n';
import TopActionBar, { ExportPopover, ShareButton } from '../TopActionBar';
import '../../overlays/ShareDialog';

const uploadShareMock = vi.hoisted(() => vi.fn());
const shareUrlMock = vi.hoisted(() => vi.fn());
const trackShareCompletedMock = vi.hoisted(() => vi.fn());
const nativeShareMock = vi.hoisted(() => vi.fn());
vi.mock('../../../services/printing/share-receipt', () => ({
  renderShareReceipt: vi.fn(async () => ({ preview: 'data:image/png;base64,AA==', raster: new Uint8Array(48), titleField: { top: 20, height: 4 } })),
}));

vi.mock('../../../services/share', () => ({
  uploadShare: uploadShareMock,
}));

vi.mock('../../../services/share-target', () => ({
  shareUrl: shareUrlMock,
  nativeShare: nativeShareMock,
}));

vi.mock('../../../lib/analytics', () => ({
  trackShareCompleted: trackShareCompletedMock,
  trackSharePrintFinished: vi.fn(),
}));

const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => viewport.mobile }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function setDesktopViewport() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: 's-1',
    title: 'Chat only',
    messages: [{ id: 'm-1', role: 'user', content: 'hello', timestamp: 1 }],
    code: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function renderShareBar(session: Session) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <TopActionBar
        onOpenSettings={vi.fn()}
        onOpenAccount={vi.fn()}
        accountLabel="Account"
        session={session}
        code=""
        messages={session.messages}
        engineReady
        hasCode={false}
        exportState={{ status: 'idle', progress: 0 }}
        onExport={vi.fn()}
        onGenerateTitle={vi.fn().mockResolvedValue('Generated groove')}
        onResetExportState={vi.fn()}
        bpm={120}
      />,
    );
  });

  return { container, root };
}

function renderIconShareButton(session: Session) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(<ShareButton session={session} variant="icon" />);
  });

  return { container, root };
}

describe('TopActionBar mobile menu', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    viewport.mobile = false;
    vi.restoreAllMocks();
    uploadShareMock.mockReset();
    shareUrlMock.mockReset();
    trackShareCompletedMock.mockReset();
    nativeShareMock.mockReset();
    Reflect.deleteProperty(navigator, 'share');
  });

  function openMobileMenu() {
    viewport.mobile = true;
    const { root, container } = renderShareBar(makeSession());
    roots.push(root);
    act(() => container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click());
    return container.querySelector<HTMLElement>('[role="menu"]')!;
  }

  it('uses the GitHub brand mark in the mobile menu', () => {
    const github = openMobileMenu().querySelector<HTMLAnchorElement>('[role="menuitem"][href*="github.com"]')!;
    expect(github.querySelector('.primary-nav-github-logo')).not.toBeNull();
  });

  it('keeps the rendered mobile menu actions in order, including the share button', () => {
    const actions = openMobileMenu().querySelectorAll('button, a');
    expect(Array.from(actions, action => action.textContent?.trim())).toEqual([
      'Account', t('settings'), t('share'), t('export'), t('learn'), 'GitHub',
    ]);
  });

  async function press(label: string) {
    const button = Array.from((document.querySelector('[role="dialog"]') ?? document).querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === label || b.getAttribute('aria-label') === label);
    expect(button, label).toBeTruthy();
    await act(async () => { button?.click(); });
  }

  it('opens a QR panel for chat-only sessions without sharing automatically', async () => {
    setDesktopViewport();
    uploadShareMock.mockResolvedValue('share123');
    const session = makeSession();
    const { root } = renderShareBar(session);
    roots.push(root);
    await press('Share');
    expect(uploadShareMock).toHaveBeenCalledWith({ title: 'Chat only', code: '', messages: session.messages, locale: 'en' });
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('/s/share123');
    expect(document.querySelector('img')?.getAttribute('alt')).toBe('Share QR receipt preview');
    expect(shareUrlMock).not.toHaveBeenCalled();
    expect(trackShareCompletedMock).not.toHaveBeenCalled();
  });

  it('copies and recopies the same generated link without uploading again', async () => {
    uploadShareMock.mockResolvedValue('share123');
    shareUrlMock.mockResolvedValue('copied');
    const { root } = renderShareBar(makeSession());
    roots.push(root);
    await press('Share');
    await press('Copy link');
    await press('✓ Copied');
    expect(uploadShareMock).toHaveBeenCalledTimes(1);
    expect(shareUrlMock).toHaveBeenCalledTimes(2);
    expect(shareUrlMock).toHaveBeenCalledWith('https://oddenova.com/s/share123', '[oddeNova] Chat only', true);
    expect(trackShareCompletedMock).toHaveBeenCalledWith({ share_method: 'clipboard' });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('✓ Copied');
  });

  it('uses the localized generic title for an untitled session', async () => {
    uploadShareMock.mockResolvedValue('share123');
    shareUrlMock.mockResolvedValue('copied');
    const { root } = renderShareBar(makeSession({ title: 'New session' }));
    roots.push(root);
    await press('Share');
    await press('Copy link');
    expect(shareUrlMock).toHaveBeenCalledWith('https://oddenova.com/s/share123', '[oddeNova] Shared a music creation', true);
  });

  it('keeps one frozen snapshot through edits and retries after upload failure', async () => {
    uploadShareMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValue('retry123');
    const session = makeSession({ code: 's("bd")', revisions: [{ id: 'r1', beforeCode: '', afterCode: 's("bd")', playbackStatus: 'played', createdAt: 1 }] });
    const { root } = renderShareBar(session);
    roots.push(root);
    await press('Share');
    session.messages[0].content = 'later edit';
    session.code = 's("hh")';
    await press('Retry creating link');
    expect(uploadShareMock).toHaveBeenCalledTimes(2);
    const snapshot = uploadShareMock.mock.calls[1][0];
    expect(snapshot.code).toBe('s("bd")');
    expect(snapshot.messages[0].content).toBe('hello');
    expect(snapshot.revisions[0].id).toBe('r1');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('/s/retry123');
  });

  it('captures a new snapshot when the panel is closed and reopened', async () => {
    uploadShareMock.mockResolvedValueOnce('first').mockResolvedValueOnce('second');
    const session = makeSession();
    const { root } = renderShareBar(session);
    roots.push(root);
    await press('Share');
    await press('Close sharing');
    session.title = 'Updated';
    await press('Share');
    expect(uploadShareMock).toHaveBeenCalledTimes(2);
    expect(uploadShareMock.mock.calls[1][0].title).toBe('Updated');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('/s/second');
  });

  it('keeps copy failures inside the panel without losing the link', async () => {
    uploadShareMock.mockResolvedValue('share123');
    shareUrlMock.mockRejectedValue(new Error('unavailable'));
    const { root } = renderShareBar(makeSession());
    roots.push(root);
    await press('Share');
    await press('Copy link');
    expect(trackShareCompletedMock).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('/s/share123');
  });

  it('opens the icon panel once on repeated clicks and hides its hover label', async () => {
    uploadShareMock.mockResolvedValue('share123');
    const { container, root } = renderIconShareButton(makeSession());
    roots.push(root);
    const button = container.querySelector<HTMLButtonElement>('button');
    act(() => { button?.parentElement?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    expect(document.querySelector('[data-testid="code-panel-share-hover-label"]')?.textContent).toBe('Share');
    await act(async () => { button?.click(); button?.click(); });
    expect(uploadShareMock).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="code-panel-share-hover-label"]')).toBeNull();
  });
});

const messages: ChatMessage[] = [
  {
    id: 'm1',
    role: 'user',
    content: 'make a bright jungle track',
    timestamp: 1,
  },
];

const session: Session = {
  id: 's1',
  title: 'Morning sketch',
  messages,
  code: 'note("c d e f").s("piano")',
  createdAt: 1,
  updatedAt: 1,
};

function renderTopActionBar(overrides: Partial<Parameters<typeof TopActionBar>[0]> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const props: Parameters<typeof TopActionBar>[0] = {
    onOpenSettings: vi.fn(),
    onOpenAccount: vi.fn(),
    accountLabel: 'Sign in',
    session,
    code: session.code,
    messages,
    engineReady: true,
    hasCode: true,
    exportState: { status: 'idle', progress: 0 },
    onExport: vi.fn().mockResolvedValue(true),
    onGenerateTitle: vi.fn().mockResolvedValue('Generated groove'),
    onResetExportState: vi.fn(),
    bpm: 120,
    ...overrides,
  };

  act(() => {
    root.render(<TopActionBar {...props} />);
  });
  act(() => {
    getButton(container, 'Export').click();
  });
  return { container, root, props };
}

function getButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')]
    .find((el) => el.textContent === label || el.getAttribute('aria-label') === label);
  if (!(button instanceof HTMLButtonElement)) throw new Error(`button not found: ${label}`);
  return button;
}

function getFilenameInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('#export-filename')
    ?? container.querySelector<HTMLInputElement>('input[type="text"]');
  if (!input) throw new Error('filename input not found');
  return input;
}

function getTestId<T extends HTMLElement = HTMLElement>(scope: ParentNode, id: string): T {
  const el = scope.querySelector<T>(`[data-testid="${id}"]`);
  if (!el) throw new Error(`element not found: data-testid="${id}"`);
  return el;
}

function changeInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function waitFor(assertion: () => void) {
  const deadline = Date.now() + 1000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }
  throw lastError;
}

describe('TopActionBar export title generation', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
  });

  it('prefills current work title, edits export filename only without mutating session title, and renders generate-title button', () => {
    const { container, root } = renderTopActionBar();
    roots.push(root);

    const filename = getFilenameInput(container);
    const button = getButton(container, 'Generate song title');

    expect(filename.value).toBe('Morning sketch');
    expect(button.className).toContain('w-7');

    changeInput(filename, 'Morning sketch (v2)');
    expect(filename.value).toBe('Morning sketch (v2)');
    expect(session.title).toBe('Morning sketch');
    expect(container.textContent).toContain('Only changes the download filename');
  });

  it('click fills filename with generated title and calls onGenerateTitle with export context', async () => {
    const onGenerateTitle = vi.fn().mockResolvedValue('Generated groove');
    const { container, root } = renderTopActionBar({ onGenerateTitle });
    roots.push(root);

    await act(async () => {
      getButton(container, 'Generate song title').click();
    });

    await waitFor(() => {
      expect(getFilenameInput(container).value).toBe('Generated groove');
    });
    expect(onGenerateTitle).toHaveBeenCalledWith({
      code: session.code,
      sessionTitle: session.title,
      messages,
      locale: 'en',
    });
  });

  it('failed generation shows an inline error and export remains usable', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onExport = vi.fn().mockResolvedValue(true);
    const { container, root } = renderTopActionBar({
      onGenerateTitle: vi.fn().mockRejectedValue(new Error('no title')),
      onExport,
    });
    roots.push(root);

    await act(async () => {
      getButton(container, 'Generate song title').click();
    });

    await waitFor(() => {
      expect(container.textContent).toContain('Could not generate song title. You can enter one manually.');
    });
    changeInput(getFilenameInput(container), 'manual-title');
    await act(async () => {
      getTestId<HTMLButtonElement>(container, 'export-mix-button').click();
    });

    expect(onExport).toHaveBeenCalledWith({
      signal: expect.any(AbortSignal),
      filename: 'manual-title',
      startMs: 0,
      endMs: 2000,
      sampleRate: 48000,
      format: 'wav',
    });
    consoleError.mockRestore();
  });

  it.each(['mp3', 'm4a'] as const)('exports %s with the chosen sample rate and range', async (format) => {
    const onExport = vi.fn().mockResolvedValue(true);
    const { container, root } = renderTopActionBar({ onExport });
    roots.push(root);

    // Open collapsible Format & tracks panel
    act(() => { container.querySelector<HTMLButtonElement>('#export-prefs-toggle')!.click(); });
    expect(getButton(container, 'WAV').getAttribute('aria-pressed')).toBe('true');
    expect(getButton(container, '48 kHz').getAttribute('aria-pressed')).toBe('true');

    act(() => { getButton(container, format.toUpperCase()).click(); });
    expect(getButton(container, format.toUpperCase()).getAttribute('aria-pressed')).toBe('true');
    act(() => { getButton(container, '44.1 kHz').click(); });
    expect(getButton(container, '44.1 kHz').getAttribute('aria-pressed')).toBe('true');

    changeInput(getFilenameInput(container), 'mp3-song');
    await act(async () => { getTestId<HTMLButtonElement>(container, 'export-mix-button').click(); });
    expect(onExport).toHaveBeenCalledWith({
      signal: expect.any(AbortSignal),
      filename: 'mp3-song',
      startMs: 0,
      endMs: 2000,
      sampleRate: 44100,
      format,
    });
  });

  it('button is disabled while generation is in progress', async () => {
    let resolveTitle!: (title: string) => void;
    const onGenerateTitle = vi.fn().mockImplementation(
      () => new Promise<string>((resolve) => { resolveTitle = resolve; }),
    );
    const { container, root } = renderTopActionBar({ onGenerateTitle });
    roots.push(root);

    const button = getButton(container, 'Generate song title');
    act(() => {
      button.click();
    });

    expect(button.disabled).toBe(true);
    await act(async () => {
      resolveTitle('Late title');
    });
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it('does not let stale generation overwrite a filename after close and reopen', async () => {
    let resolveTitle!: (title: string) => void;
    const onGenerateTitle = vi.fn().mockImplementation(
      () => new Promise<string>((resolve) => { resolveTitle = resolve; }),
    );
    const { container, root } = renderTopActionBar({ onGenerateTitle });
    roots.push(root);

    act(() => {
      getButton(container, 'Generate song title').click();
    });
    act(() => {
      getButton(container, 'Export').click();
    });
    act(() => {
      getButton(container, 'Export').click();
    });
    changeInput(getFilenameInput(container), 'manual-title');

    await act(async () => {
      resolveTitle('Stale generated title');
    });

    await waitFor(() => {
      expect(getFilenameInput(container).value).toBe('manual-title');
    });
  });

  it('does not let pending generation overwrite a manually edited filename', async () => {
    let resolveTitle!: (title: string) => void;
    const onGenerateTitle = vi.fn().mockImplementation(
      () => new Promise<string>((resolve) => { resolveTitle = resolve; }),
    );
    const { container, root } = renderTopActionBar({ onGenerateTitle });
    roots.push(root);

    act(() => {
      getButton(container, 'Generate song title').click();
    });
    changeInput(getFilenameInput(container), 'manual-title');

    await act(async () => {
      resolveTitle('Generated title');
    });

    await waitFor(() => {
      expect(getFilenameInput(container).value).toBe('manual-title');
    });
  });
});

describe('ExportPopover v2 window, trimming, tracks and preview', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    viewport.mobile = false;
  });

  const PIANO_15S = `setcps(1 / 3)
stack(
  /* @layer RH */
  note("<c4 d4 e4 f4 g4>").s("piano"),
  /* @layer LH */
  note("<c3 g2 a2 f2 g2>").s("piano")
)`;

  const KIT_CODE = `setcps(0.5)
stack(
  /* @layer BASS */
  note("c2").s("sawtooth"),
  /* @layer KICK */
  s("bd*4"),
  /* @layer LEAD */
  note("c5").s("triangle"),
  /* @layer HATS */
  s("hh*8")
)`;

  function renderPopover(code: string, extra: Partial<React.ComponentProps<typeof ExportPopover>> = {}) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const onPreviewRange = extra.onPreviewRange ?? vi.fn().mockResolvedValue({
      sampleRate: 48000,
      frameCount: 480000,
      fullChannels: [new Float32Array(480000).fill(0.5), new Float32Array(480000).fill(0.5)],
      channels: [new Float32Array(480000).fill(0.5), new Float32Array(480000).fill(0.5)],
    });
    const onStopPreview = extra.onStopPreview ?? vi.fn();
    const rerender = (overrides: Partial<React.ComponentProps<typeof ExportPopover>> = {}) => act(() => {
      root.render(
        <ExportPopover
          open
          onClose={vi.fn()}
          exportState={{ status: 'idle', progress: 0 }}
          onResetState={vi.fn()}
          onExport={vi.fn().mockResolvedValue(true)}
          code={code}
          sessionTitle="Rainy Pages"
          messages={messages}
          onGenerateTitle={vi.fn().mockResolvedValue('Generated groove')}
          bpm={120}
          onPreviewRange={onPreviewRange}
          onStopPreview={onStopPreview}
          {...extra}
          {...overrides}
        />,
      );
    });
    rerender();
    return { container, root, rerender, onPreviewRange, onStopPreview };
  }

  const checkboxes = (scope: ParentNode) => [...scope.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  const click = (element: HTMLElement) => act(() => { element.click(); });

  it('defaults to whole piece, WAV 48 kHz, direct mix & stems download, and has no visible cycle, repeat or auto-loop controls', async () => {
    const onExport = vi.fn().mockResolvedValue(true);
    const { container, onPreviewRange } = renderPopover(PIANO_15S, { onExport });

    const text = container.textContent ?? '';
    expect(text).toContain('Full piece');
    expect(text).toContain('15s');
    expect(text.toLowerCase()).not.toContain('cycle');
    expect(text.toLowerCase()).not.toContain('repeat');
    expect(text.toLowerCase()).not.toContain('auto-loop');
    // Trim controls are collapsed by default and opening never triggers preview rendering.
    expect(container.querySelector('#export-trim-region')).toBeNull();
    expect(onPreviewRange).not.toHaveBeenCalled();

    const mixBtn = getTestId<HTMLButtonElement>(container, 'export-mix-button');
    const stemsBtn = getTestId<HTMLButtonElement>(container, 'export-stems-button');
    expect(mixBtn.disabled).toBe(false);
    expect(stemsBtn.disabled).toBe(false);
    expect(mixBtn.textContent).toContain('WAV');
    expect(stemsBtn.textContent).toContain('2 tracks ZIP');

    await act(async () => { mixBtn.click(); });
    expect(onExport).toHaveBeenCalledWith({
      filename: 'Rainy Pages',
      startMs: 0,
      endMs: 15000,
      sampleRate: 48000,
      format: 'wav',
    });
    expect(getTestId(container, 'export-receipt').textContent).toContain('Rainy Pages.wav');
  });

  it('lists flat individual tracks (no drum folding), selects all by default, isolates selection from mix/preview, and exports single vs ZIP', async () => {
    const onExport = vi.fn().mockResolvedValue(true);
    const { container, onPreviewRange } = renderPopover(KIT_CODE, { onExport });

    click(container.querySelector<HTMLButtonElement>('#export-prefs-toggle')!);
    const boxes = checkboxes(container);
    // All 4 tracks listed flat (no "Drums (mixed)" folding) and all checked by default!
    expect(boxes.map((b) => b.getAttribute('aria-label'))).toEqual(['BASS', 'KICK', 'LEAD', 'HATS']);
    expect(boxes.every((b) => b.checked)).toBe(true);
    expect(container.textContent).not.toContain('Drums (mixed)');

    // Multi-track ZIP export
    await act(async () => { getTestId<HTMLButtonElement>(container, 'export-stems-button').click(); });
    expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({
      filename: 'Rainy Pages',
      stems: [
        { name: 'BASS', tracks: ['BASS'], filename: '01_BASS' },
        { name: 'KICK', tracks: ['KICK'], filename: '02_KICK' },
        { name: 'LEAD', tracks: ['LEAD'], filename: '03_LEAD' },
        { name: 'HATS', tracks: ['HATS'], filename: '04_HATS' },
      ],
    }));
    expect(getTestId(container, 'export-receipt').textContent).toContain('Rainy Pages.zip');

    // Clear all -> stems disabled, mix still enabled
    click(getButton(container, 'Clear'));
    expect(getTestId<HTMLButtonElement>(container, 'export-stems-button').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>(container, 'export-mix-button').disabled).toBe(false);

    // Pick single track -> direct single audio file, mix & preview unaffected
    click(checkboxes(container)[1]); // KICK only
    expect(getTestId<HTMLButtonElement>(container, 'export-stems-button').textContent).toContain('1 track WAV');
    await act(async () => { getTestId<HTMLButtonElement>(container, 'export-stems-button').click(); });
    expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({
      stems: [{ name: 'KICK', tracks: ['KICK'], filename: 'Rainy Pages_KICK' }],
    }));
    expect(getTestId(container, 'export-receipt').textContent).toContain('Rainy Pages_KICK.wav');

    // Mix export still has NO stems and NO track filter (selection does not affect mix!)
    await act(async () => { getTestId<HTMLButtonElement>(container, 'export-mix-button').click(); });
    const mixCall = onExport.mock.calls.at(-1)![0];
    expect(mixCall.stems).toBeUndefined();
    expect(mixCall.activeTracks).toBeUndefined();

    // Preview also does NOT filter by stem selection
    click(container.querySelector<HTMLButtonElement>('#export-trim-toggle')!);
    await act(async () => { getTestId<HTMLButtonElement>(container, 'export-preview-button').click(); });
    expect(onPreviewRange).toHaveBeenCalledWith(expect.objectContaining({
      activeTracks: undefined,
    }));
  });

  it('expands trim on demand, accepts up to 3 decimals (12.5–27.5 & 3.333) without trailing zeros or rounding, shares range across preview/mix/stems, validates errors, and restores full', async () => {
    const onExport = vi.fn().mockResolvedValue(true);
    const { container, onPreviewRange } = renderPopover(PIANO_15S, { onExport });

    click(container.querySelector<HTMLButtonElement>('#export-trim-toggle')!);
    expect(container.querySelector('#export-trim-region')).not.toBeNull();
    // Expanding trim alone MUST NOT trigger preview rendering (on-demand only).
    expect(onPreviewRange).not.toHaveBeenCalled();

    // Whole-second ruler ticks for 15s piece: [0, 4, 8, 11, 15 s]
    expect([...getTestId(container, 'export-waveform-ruler').querySelectorAll('span')].map((s) => s.textContent)).toEqual([
      '0', '4', '8', '11', '15 s',
    ]);

    const startInput = container.querySelector<HTMLInputElement>('#export-start-sec')!;
    const endInput = container.querySelector<HTMLInputElement>('#export-end-sec')!;
    expect(startInput.value).toBe('0');
    expect(endInput.value).toBe('End');

    // Manual 3-decimal input preserved verbatim without trailing zeros or forced rounding
    changeInput(startInput, '3.333');
    changeInput(endInput, '10');
    expect(startInput.value).toBe('3.333');
    expect(endInput.value).toBe('10');

    // Preview, mix, and stems share exact same 3333..10000 ms range
    await act(async () => { getTestId<HTMLButtonElement>(container, 'export-preview-button').click(); });
    expect(onPreviewRange).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 3333, endMs: 10000 }));
    await act(async () => { getTestId<HTMLButtonElement>(container, 'export-mix-button').click(); });
    expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 3333, endMs: 10000 }));
    await act(async () => { getTestId<HTMLButtonElement>(container, 'export-stems-button').click(); });
    expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({
      startMs: 3333,
      endMs: 10000,
      stems: [
        { name: 'RH', tracks: ['RH'], filename: '01_RH' },
        { name: 'LH', tracks: ['LH'], filename: '02_LH' },
      ],
    }));

    // >3 decimals rejected and disables preview, mix, and stems
    changeInput(startInput, '3.3334');
    expect(container.querySelector('#export-range-issue')?.textContent).toContain('3 decimal');
    expect(getTestId<HTMLButtonElement>(container, 'export-mix-button').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>(container, 'export-stems-button').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>(container, 'export-preview-button').disabled).toBe(true);

    // Out-of-bounds (> 15s) disables BOTH mix and stems and shows inline error
    changeInput(startInput, '0');
    changeInput(endInput, '18');
    expect(container.querySelector('#export-range-issue')?.textContent).toContain('15');
    expect(getTestId<HTMLButtonElement>(container, 'export-mix-button').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>(container, 'export-stems-button').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>(container, 'export-preview-button').disabled).toBe(true);

    // Negative start disables BOTH
    changeInput(endInput, '10');
    changeInput(startInput, '-1');
    expect(getTestId<HTMLButtonElement>(container, 'export-mix-button').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>(container, 'export-stems-button').disabled).toBe(true);

    // Start >= End disables BOTH
    changeInput(startInput, '10');
    expect(getTestId<HTMLButtonElement>(container, 'export-mix-button').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>(container, 'export-stems-button').disabled).toBe(true);

    // Restore full resets range to 0..End and collapses trim
    click(getButton(container, 'Restore full'));
    expect(container.querySelector('#export-trim-region')).toBeNull();
    expect(getTestId(container, 'export-range-summary').textContent).toContain('Full piece');
    expect(getTestId<HTMLButtonElement>(container, 'export-mix-button').disabled).toBe(false);
    expect(getTestId<HTMLButtonElement>(container, 'export-stems-button').disabled).toBe(false);
  });

  it('shows approximate whole-piece summary + End sentinel for 70.735s, supports 1s drag, 0.1s fine-tune, manual 12.5–27.5, and short clips without truncating or padding', async () => {
    // 70.735s piece: 1 cycle at cps = 1 / 70.735 => totalMs = 70735
    const PIECE_70_735 = `setcps(${1 / 70.735})
stack(
  /* @layer RH */
  note("c4").s("piano"),
  /* @layer LH */
  note("c3").s("piano")
)`;
    const onExport71 = vi.fn().mockResolvedValue(true);
    const r71 = renderPopover(PIECE_70_735, { onExport: onExport71 });
    // Default summary: Full piece · ~1m 11s
    expect(getTestId(r71.container, 'export-range-summary').textContent).toContain('~1m 11s');

    click(r71.container.querySelector<HTMLButtonElement>('#export-trim-toggle')!);
    const startInput = r71.container.querySelector<HTMLInputElement>('#export-start-sec')!;
    const endInput = r71.container.querySelector<HTMLInputElement>('#export-end-sec')!;
    expect(startInput.value).toBe('0');
    expect(endInput.value).toBe('End');
    expect([...getTestId(r71.container, 'export-waveform-ruler').querySelectorAll('span')].map((s) => s.textContent)).toEqual([
      '0', '18', '36', '53', '71 s',
    ]);

    // Whole-piece preview, mix, and stems MUST preserve exact true tail 70735ms!
    await act(async () => { getTestId<HTMLButtonElement>(r71.container, 'export-preview-button').click(); });
    expect(r71.onPreviewRange).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 0, endMs: 70735 }));
    await act(async () => { getTestId<HTMLButtonElement>(r71.container, 'export-mix-button').click(); });
    expect(onExport71).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 0, endMs: 70735 }));
    await act(async () => { getTestId<HTMLButtonElement>(r71.container, 'export-stems-button').click(); });
    expect(onExport71).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 0, endMs: 70735 }));

    // Keyboard stepping on right handle: default ArrowLeft snaps 1s (70), Shift+ArrowLeft fine-tunes 0.1s (69.9), End returns to End (70735ms)
    const endHandle = r71.container.querySelector<HTMLButtonElement>('button[data-edge="end"]')!;
    act(() => { endHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
    expect(endInput.value).toBe('70');
    act(() => { endHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true })); });
    expect(endInput.value).toBe('69.9');
    expect(endHandle.getAttribute('aria-valuetext')).toBe('69.9 s');
    await act(async () => { getTestId<HTMLButtonElement>(r71.container, 'export-mix-button').click(); });
    expect(onExport71).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 0, endMs: 69900 }));
    act(() => { endHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); });
    expect(endInput.value).toBe('End');
    expect(endHandle.getAttribute('aria-valuetext')).toBe('End');
    await act(async () => { getTestId<HTMLButtonElement>(r71.container, 'export-mix-button').click(); });
    expect(onExport71).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 0, endMs: 70735 }));

    // Pointer drag: default snaps to whole seconds; Shift+drag fine-tunes to 0.1s and updates live drag tip
    const wave = getTestId(r71.container, 'export-waveform');
    vi.spyOn(wave, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 50, width: 400, height: 50, x: 0, y: 0, toJSON: () => ({}),
    });
    const startHandle = r71.container.querySelector<HTMLButtonElement>('button[data-edge="start"]')!;
    act(() => {
      startHandle.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 0, bubbles: true }));
    });
    // 70.735 * (70/400) = 12.378s -> default snaps to 12s (whole second!)
    act(() => {
      wave.dispatchEvent(new PointerEvent('pointermove', { clientX: 70, bubbles: true }));
    });
    expect(startInput.value).toBe('12');
    expect(getTestId(r71.container, 'export-wave-drag-tip').textContent).toBe('12 s');
    // Holding Shift fine-tunes to 0.1s (12.4s, no trailing zero!)
    act(() => {
      wave.dispatchEvent(new PointerEvent('pointermove', { clientX: 70, shiftKey: true, bubbles: true }));
    });
    expect(startInput.value).toBe('12.4');
    expect(getTestId(r71.container, 'export-wave-drag-tip').textContent).toBe('12.4 s');
    act(() => {
      wave.dispatchEvent(new PointerEvent('pointerup', { clientX: 70, bubbles: true }));
    });

    // Manual 12.5–27.5 input stays exact without trailing zeros or rounding and is shared by preview/mix/stems
    changeInput(startInput, '12.5');
    changeInput(endInput, '27.5');
    expect(startInput.value).toBe('12.5');
    expect(endInput.value).toBe('27.5');
    await act(async () => { getTestId<HTMLButtonElement>(r71.container, 'export-preview-button').click(); });
    expect(r71.onPreviewRange).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 12500, endMs: 27500 }));
    await act(async () => { getTestId<HTMLButtonElement>(r71.container, 'export-mix-button').click(); });
    expect(onExport71).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 12500, endMs: 27500 }));
    await act(async () => { getTestId<HTMLButtonElement>(r71.container, 'export-stems-button').click(); });
    expect(onExport71).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 12500, endMs: 27500 }));

    // Short clips: 0.4s (400ms), 1.5s (1500ms), 3.2s (3200ms) -> End sentinel preserves exact ms without 0–0 deadlock
    for (const [sec, expectedMs, expectedSummary, expectedTicks] of [
      [0.4, 400, '~1s', ['0', '1 s']],
      [1.5, 1500, '~2s', ['0', '1', '2 s']],
      [3.2, 3200, '~3s', ['0', '1', '2', '3 s']],
    ] as const) {
      const shortCode = `setcps(${1 / sec})\nstack(\n  /* @layer A */\n  note("c4").s("piano"),\n  /* @layer B */\n  note("e4").s("piano")\n)`;
      const onExportShort = vi.fn().mockResolvedValue(true);
      const rs = renderPopover(shortCode, { onExport: onExportShort });
      expect(getTestId(rs.container, 'export-range-summary').textContent).toContain(expectedSummary);
      click(rs.container.querySelector<HTMLButtonElement>('#export-trim-toggle')!);
      expect(rs.container.querySelector<HTMLInputElement>('#export-start-sec')!.value).toBe('0');
      expect(rs.container.querySelector<HTMLInputElement>('#export-end-sec')!.value).toBe('End');
      expect([...getTestId(rs.container, 'export-waveform-ruler').querySelectorAll('span')].map((s) => s.textContent)).toEqual(expectedTicks);
      expect(getTestId<HTMLButtonElement>(rs.container, 'export-mix-button').disabled).toBe(false);
      expect(getTestId<HTMLButtonElement>(rs.container, 'export-stems-button').disabled).toBe(false);
      expect(getTestId<HTMLButtonElement>(rs.container, 'export-preview-button').disabled).toBe(false);
      await act(async () => { getTestId<HTMLButtonElement>(rs.container, 'export-mix-button').click(); });
      expect(onExportShort).toHaveBeenLastCalledWith(expect.objectContaining({ startMs: 0, endMs: expectedMs }));
    }
  });

  it('uses peer-level grey capsule buttons without a footer divider band and keeps blue exclusively on the two drag handles', () => {
    const { container } = renderPopover(PIANO_15S);
    click(container.querySelector<HTMLButtonElement>('#export-trim-toggle')!);

    const footer = container.querySelector('footer')!;
    expect(footer.className).not.toContain('border-t');
    expect(footer.className).not.toContain('bg-auth-field');

    const mixBtn = getTestId<HTMLButtonElement>(container, 'export-mix-button');
    const stemsBtn = getTestId<HTMLButtonElement>(container, 'export-stems-button');
    const previewBtn = getTestId<HTMLButtonElement>(container, 'export-preview-button');
    for (const btn of [mixBtn, stemsBtn, previewBtn]) {
      expect(btn.className).toContain('rounded-full');
      expect(btn.className).toContain('bg-[var(--color-export-capsule)]');
      expect(btn.className).toContain('text-text-primary');
      expect(btn.className).not.toContain('bg-brand-accent');
    }
    // Dual download buttons share identical peer styling
    expect(mixBtn.className).toBe(stemsBtn.className);

    // Drag handles carry the blue accent token while waveform bars use grey tokens
    const handles = [...container.querySelectorAll<HTMLButtonElement>('button[data-edge]')];
    expect(handles).toHaveLength(2);
    for (const handle of handles) {
      expect(handle.innerHTML).toContain('bg-[var(--color-export-handle)]');
    }
    expect(getTestId(container, 'export-waveform').innerHTML).toContain('text-[var(--color-export-wave-bar-active)]');
    expect(getTestId(container, 'export-waveform').innerHTML).not.toContain('text-brand-accent');
  });

  it('rejects illegal filenames and disables both download buttons', () => {
    const { container } = renderPopover(PIANO_15S);
    changeInput(getFilenameInput(container), 'bad/file:name');
    expect(container.querySelector('#export-name-hint')?.textContent).toContain('cannot contain');
    expect(getTestId<HTMLButtonElement>(container, 'export-mix-button').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>(container, 'export-stems-button').disabled).toBe(true);
  });

  it('handles partial _$: mute, all-muted silent state, solo contract, and non-separable flat pieces accurately', async () => {
    const onExport = vi.fn().mockResolvedValue(true);

    // 1. Partial _$: mute (does NOT infer solo even with 1 active track remaining)
    const partialMuted = `setcps(1 / 3)
/* @layer RH */
$: note("<c4 d4 e4 f4 g4>").s("piano")
/* @layer LH */
_$: note("<c3 g2 a2 f2 g2>").s("piano")`;
    const r1 = renderPopover(partialMuted, { onExport });
    expect(getTestId(r1.container, 'export-track-notice').textContent).toContain('LH muted');
    expect(getTestId(r1.container, 'export-track-notice').textContent).not.toContain('solo');
    click(r1.container.querySelector<HTMLButtonElement>('#export-prefs-toggle')!);
    const muteBoxes = checkboxes(r1.container);
    expect(muteBoxes[0].checked).toBe(true);
    expect(muteBoxes[1].disabled).toBe(true);

    // 2. All-muted ($: every track muted with _$:) disables mix, stems AND preview
    const allMuted = `setcps(1 / 3)
/* @layer RH */
_$: note("c4").s("piano")
/* @layer LH */
_$: note("c3").s("piano")`;
    const r2 = renderPopover(allMuted, { onExport });
    expect(getTestId(r2.container, 'export-track-notice').textContent).toContain('All tracks are muted');
    expect(getTestId<HTMLButtonElement>(r2.container, 'export-mix-button').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>(r2.container, 'export-stems-button').disabled).toBe(true);
    click(r2.container.querySelector<HTMLButtonElement>('#export-trim-toggle')!);
    expect(getTestId<HTMLButtonElement>(r2.container, 'export-preview-button').disabled).toBe(true);

    // 3. Explicit solo contract passes active solo subset to BOTH preview and mix
    const r3 = renderPopover(PIANO_15S, { onExport, soloTracks: ['LH'] });
    expect(getTestId(r3.container, 'export-track-notice').textContent).toContain('LH soloed');
    click(r3.container.querySelector<HTMLButtonElement>('#export-prefs-toggle')!);
    expect(r3.container.textContent).toContain('LH (Solo)');
    expect(r3.container.textContent).toContain('Not soloed');
    await act(async () => { getTestId<HTMLButtonElement>(r3.container, 'export-mix-button').click(); });
    expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({ activeTracks: ['LH'] }));
    click(r3.container.querySelector<HTMLButtonElement>('#export-trim-toggle')!);
    await act(async () => { getTestId<HTMLButtonElement>(r3.container, 'export-preview-button').click(); });
    expect(r3.onPreviewRange).toHaveBeenCalledWith(expect.objectContaining({ activeTracks: ['LH'] }));

    // 4. Flat non-separable piece disables stems and keeps mix available
    const r4 = renderPopover('s("bd*4")', { onExport });
    expect(getTestId(r4.container, 'export-track-notice').textContent).toContain('no separable tracks');
    expect(getTestId<HTMLButtonElement>(r4.container, 'export-mix-button').disabled).toBe(false);
    expect(getTestId<HTMLButtonElement>(r4.container, 'export-stems-button').disabled).toBe(true);
  });

  it('shows Preparing preview on demand, upgrades waveform to PCM on ready, and ignores late render after range edit or close', async () => {
    let resolvePreview!: (value: {
      sampleRate: number;
      frameCount: number;
      fullChannels: Float32Array[];
      channels: Float32Array[];
    }) => void;
    const onPreviewRange = vi.fn().mockImplementation(
      () => new Promise((resolve) => { resolvePreview = resolve; }),
    );
    const onStopPreview = vi.fn();
    const { container, rerender } = renderPopover(PIANO_15S, { onPreviewRange, onStopPreview });

    click(container.querySelector<HTMLButtonElement>('#export-trim-toggle')!);
    expect(getTestId(container, 'export-waveform').getAttribute('data-waveform-source')).toBe('placeholder');

    // Click Preview -> enters preparing state
    click(getTestId<HTMLButtonElement>(container, 'export-preview-button'));
    expect(getTestId(container, 'export-preview-button').textContent).toContain('Preparing preview');

    // Edit range while render is in flight -> cancels preview; late resolution MUST NOT switch to playing!
    changeInput(container.querySelector<HTMLInputElement>('#export-end-sec')!, '10');
    expect(onStopPreview).toHaveBeenCalled();
    expect(getTestId(container, 'export-preview-button').textContent).toContain('Preview clip');

    await act(async () => {
      resolvePreview({
        sampleRate: 48000,
        frameCount: 480000,
        fullChannels: [new Float32Array(480000).fill(0.4), new Float32Array(480000).fill(0.4)],
        channels: [new Float32Array(480000).fill(0.4), new Float32Array(480000).fill(0.4)],
      });
    });
    expect(getTestId(container, 'export-preview-button').textContent).toContain('Preview clip');
    expect(getTestId(container, 'export-waveform').getAttribute('data-waveform-source')).toBe('placeholder');

    // Second preview completes normally -> upgrades waveform to real PCM and enters playing state
    const pcmResult = {
      sampleRate: 48000,
      frameCount: 480000,
      fullChannels: [new Float32Array(480000).fill(0.6), new Float32Array(480000).fill(0.6)],
      channels: [new Float32Array(480000).fill(0.6), new Float32Array(480000).fill(0.6)],
    };
    onPreviewRange.mockResolvedValueOnce(pcmResult);
    await act(async () => { getTestId<HTMLButtonElement>(container, 'export-preview-button').click(); });
    expect(getTestId(container, 'export-waveform').getAttribute('data-waveform-source')).toBe('pcm');
    expect(getTestId(container, 'export-preview-button').textContent).toContain('Pause preview');

    // Closing dialog stops preview
    rerender({ open: false });
    expect(onStopPreview).toHaveBeenCalled();
  });

  it('stands the phone dialog on the page rather than inside what opened it', () => {
    viewport.mobile = true;
    const { container } = renderPopover(PIANO_15S);

    const dialog = document.querySelector<HTMLElement>('[data-testid="export-dialog-mobile"]')!;
    expect(dialog).not.toBeNull();
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.parentElement).toBe(document.body);

    expect(dialog.className).toContain('items-center');
    expect(dialog.className).toContain('justify-center');
    expect(dialog.firstElementChild?.className).toContain('backdrop-blur');
    expect(dialog.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('keeps mix, stems, and preview enabled when studio monitor is muted and never calls setMasterVolume to unmute', async () => {
    const { strudelService } = await import('../../../services/strudel');
    const setMasterVolumeSpy = vi.spyOn(strudelService, 'setMasterVolume').mockResolvedValue(undefined);
    const onExport = vi.fn().mockResolvedValue(true);
    const onPreviewRange = vi.fn().mockResolvedValue({
      sampleRate: 48000,
      frameCount: 480000,
      fullChannels: [new Float32Array(480000).fill(0.5), new Float32Array(480000).fill(0.5)],
      channels: [new Float32Array(480000).fill(0.5), new Float32Array(480000).fill(0.5)],
    });

    // Simulate studio player muted before opening ExportPopover.
    await strudelService.setMasterVolume(0);
    setMasterVolumeSpy.mockClear();

    const { container } = renderPopover(PIANO_15S, { onExport, onPreviewRange });
    const mixBtn = getTestId<HTMLButtonElement>(container, 'export-mix-button');
    const stemsBtn = getTestId<HTMLButtonElement>(container, 'export-stems-button');
    expect(mixBtn.disabled).toBe(false);
    expect(stemsBtn.disabled).toBe(false);

    click(container.querySelector<HTMLButtonElement>('#export-trim-toggle')!);
    const previewBtn = getTestId<HTMLButtonElement>(container, 'export-preview-button');
    expect(previewBtn.disabled).toBe(false);

    await act(async () => { previewBtn.click(); });
    expect(onPreviewRange).toHaveBeenCalledOnce();
    expect(setMasterVolumeSpy).not.toHaveBeenCalled();

    await act(async () => { mixBtn.click(); });
    await act(async () => { stemsBtn.click(); });
    expect(onExport).toHaveBeenCalledTimes(2);
    expect(setMasterVolumeSpy).not.toHaveBeenCalled();
  });
});
