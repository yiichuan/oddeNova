// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../hooks/useChat';
import type { Session } from '../../../hooks/useSessions';
import { t } from '../../../lib/i18n';
import { setLanguagePreference } from '../../../lib/language-preferences';
import { formatPlaybackTime, getStrudelLoopDurationSeconds } from '../../../lib/strudel-timing';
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

function getButton(scope: ParentNode, label: string): HTMLButtonElement {
  const roots = scope === document.body ? [document.body] : [scope, document.body];
  for (const root of roots) {
    const button = [...root.querySelectorAll('button')]
      .find((el) => el.textContent?.trim() === label || el.getAttribute('aria-label') === label);
    if (button instanceof HTMLButtonElement) return button;
  }
  throw new Error(`button not found: ${label}`);
}

function getFilenameInput(): HTMLInputElement {
  const input = document.body.querySelector<HTMLInputElement>('[data-testid="export-filename-input"]');
  if (!input) throw new Error('filename input not found');
  return input;
}

function getTestId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.body.querySelector<T>(`[data-testid="${id}"]`);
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

  it('prefills current work title, edits export filename only without mutating session title, and renders sparkle rename button', () => {
    const { root } = renderTopActionBar();
    roots.push(root);

    const filename = getFilenameInput();
    const button = getTestId<HTMLButtonElement>('export-generate-title');

    expect(filename.value).toBe('Morning sketch');
    expect(button.disabled).toBe(false);

    changeInput(filename, 'Morning sketch (v2)');
    expect(filename.value).toBe('Morning sketch (v2)');
    expect(session.title).toBe('Morning sketch');
    const nameHint = getTestId('export-name-hint');
    expect(nameHint.textContent?.trim()).toBe('Reset name');
    expect(nameHint.textContent).not.toContain('Only changes the download filename');
    expect(nameHint.textContent).not.toContain('piece title stays');
    expect(nameHint.textContent).not.toContain('只更改下载文件名');

    act(() => { getTestId<HTMLButtonElement>('export-reset-name').click(); });
    expect(filename.value).toBe('Morning sketch');
  });

  it('click fills filename with generated title and calls onGenerateTitle with export context', async () => {
    const onGenerateTitle = vi.fn().mockResolvedValue('Generated groove');
    const { root } = renderTopActionBar({ onGenerateTitle });
    roots.push(root);

    await act(async () => {
      getTestId<HTMLButtonElement>('export-generate-title').click();
    });

    await waitFor(() => {
      expect(getFilenameInput().value).toBe('Generated groove');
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
    const { root } = renderTopActionBar({
      onGenerateTitle: vi.fn().mockRejectedValue(new Error('no title')),
      onExport,
    });
    roots.push(root);

    await act(async () => {
      getTestId<HTMLButtonElement>('export-generate-title').click();
    });

    await waitFor(() => {
      expect(getTestId('export-name-hint').textContent).toContain('Could not generate song title. You can enter one manually.');
    });
    changeInput(getFilenameInput(), 'manual-title');
    await act(async () => {
      getTestId<HTMLButtonElement>('export-primary-btn').click();
    });

    expect(onExport).toHaveBeenCalledWith({
      signal: expect.any(AbortSignal),
      filename: 'manual-title',
      code: session.code,
      startMs: 0,
      endMs: 2000,
      sampleRate: 48000,
      format: 'wav',
    });
    consoleError.mockRestore();
  });

  it.each(['mp3', 'm4a'] as const)('exports %s with the chosen sample rate via format dropdown and More settings', async (format) => {
    const onExport = vi.fn().mockResolvedValue(true);
    const { root } = renderTopActionBar({ onExport });
    roots.push(root);

    // Open format dropdown
    act(() => { getTestId<HTMLButtonElement>('export-format-toggle').click(); });
    expect(getTestId<HTMLButtonElement>('export-format-wav').getAttribute('aria-pressed')).toBe('true');

    act(() => { getTestId<HTMLButtonElement>(`export-format-${format}`).click(); });
    expect(getTestId<HTMLButtonElement>(`export-format-${format}`).getAttribute('aria-pressed')).toBe('true');
    expect(getTestId<HTMLButtonElement>('export-format-toggle').textContent).toContain(format.toUpperCase());

    // Open More settings for sample rate
    act(() => { getTestId<HTMLElement>('export-more-settings').click(); });
    expect(getTestId<HTMLButtonElement>('export-rate-48000').getAttribute('aria-pressed')).toBe('true');
    act(() => { getTestId<HTMLButtonElement>('export-rate-44100').click(); });
    expect(getTestId<HTMLButtonElement>('export-rate-44100').getAttribute('aria-pressed')).toBe('true');

    changeInput(getFilenameInput(), 'mp3-song');
    await act(async () => { getTestId<HTMLButtonElement>('export-primary-btn').click(); });
    expect(onExport).toHaveBeenCalledWith({
      signal: expect.any(AbortSignal),
      filename: 'mp3-song',
      code: session.code,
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
    const { root } = renderTopActionBar({ onGenerateTitle });
    roots.push(root);

    const button = getTestId<HTMLButtonElement>('export-generate-title');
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
      getTestId<HTMLButtonElement>('export-generate-title').click();
    });
    act(() => {
      getTestId<HTMLButtonElement>('export-close').click();
    });
    act(() => {
      getButton(container, 'Export').click();
    });
    changeInput(getFilenameInput(), 'manual-title');

    await act(async () => {
      resolveTitle('Stale generated title');
    });

    await waitFor(() => {
      expect(getFilenameInput().value).toBe('manual-title');
    });
  });

  it('does not let pending generation overwrite a manually edited filename', async () => {
    let resolveTitle!: (title: string) => void;
    const onGenerateTitle = vi.fn().mockImplementation(
      () => new Promise<string>((resolve) => { resolveTitle = resolve; }),
    );
    const { root } = renderTopActionBar({ onGenerateTitle });
    roots.push(root);

    act(() => {
      getTestId<HTMLButtonElement>('export-generate-title').click();
    });
    changeInput(getFilenameInput(), 'manual-title');

    await act(async () => {
      resolveTitle('Generated title');
    });

    await waitFor(() => {
      expect(getFilenameInput().value).toBe('manual-title');
    });
  });
});

describe('ExportPopover compact two-row design, single/multi-track states, and accessibility', () => {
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
    const onClose = extra.onClose ?? vi.fn();
    const onCancelExport = extra.onCancelExport ?? vi.fn();
    const rerender = (overrides: Partial<React.ComponentProps<typeof ExportPopover>> = {}) => act(() => {
      root.render(
        <ExportPopover
          open
          onClose={onClose}
          onCancelExport={onCancelExport}
          exportState={{ status: 'idle', progress: 0 }}
          onResetState={vi.fn()}
          onExport={vi.fn().mockResolvedValue(true)}
          code={code}
          sessionTitle="Rainy Pages"
          messages={messages}
          onGenerateTitle={vi.fn().mockResolvedValue('Generated groove')}
          bpm={120}
          {...extra}
          {...overrides}
        />,
      );
    });
    rerender();
    return { container, root, rerender, onClose, onCancelExport };
  }

  const checkboxes = () => [...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  const click = (element: HTMLElement) => act(() => { element.click(); });

  it('renders strictly two compact rows by default with no trim, no preview, no cover, and no demo controls', async () => {
    const onExport = vi.fn().mockResolvedValue(true);
    renderPopover(PIANO_15S, { onExport });

    const pop = getTestId('export-popover');
    const text = pop.textContent ?? '';
    expect(getFilenameInput().value).toBe('Rainy Pages');
    expect(getTestId('export-duration').textContent).toBe('15s');
    expect(getTestId('export-format-toggle').textContent).toContain('WAV');
    expect(document.body.querySelector('[data-testid="export-prefs-pane"]')).toBeNull();
    // Red-line scope check: NO trim, NO preview, NO cover, NO demo labels!
    expect(text.toLowerCase()).not.toContain('trim');
    expect(text.toLowerCase()).not.toContain('preview');
    expect(text.toLowerCase()).not.toContain('cycle');
    expect(text).not.toContain('截取');
    expect(text).not.toContain('试听');
    expect(text).not.toContain('模拟');
    expect(pop.querySelector('img')).toBeNull();
    expect(pop.querySelector('canvas')).toBeNull();

    const stemsToggle = getTestId<HTMLButtonElement>('export-stems-toggle');
    const primaryBtn = getTestId<HTMLButtonElement>('export-primary-btn');
    expect(stemsToggle.textContent).toContain('Stems');
    expect(primaryBtn.textContent).toContain('Download song');
    expect(primaryBtn.disabled).toBe(false);

    await act(async () => { primaryBtn.click(); });
    expect(onExport).toHaveBeenCalledWith({
      filename: 'Rainy Pages',
      code: PIANO_15S,
      startMs: 0,
      endMs: 15000,
      sampleRate: 48000,
      format: 'wav',
    });
    expect(getTestId('export-receipt').textContent).toContain('Downloaded · Rainy Pages.wav');
  });

  it('hides Stems button for single-track / flat pieces and shows full-width Download song', async () => {
    const onExport = vi.fn().mockResolvedValue(true);
    renderPopover('s("bd*4")', { onExport });

    expect(document.body.querySelector('[data-testid="export-stems-toggle"]')).toBeNull();
    const primaryBtn = getTestId<HTMLButtonElement>('export-primary-btn');
    expect(primaryBtn.disabled).toBe(false);
    expect(primaryBtn.textContent).toContain('Download song');

    await act(async () => { primaryBtn.click(); });
    expect(onExport).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'Rainy Pages',
      code: 's("bd*4")',
      format: 'wav',
      sampleRate: 48000,
    }));
  });

  it('switches into multi-track stems view, toggles all/single/none, and exports equal-length ZIP or direct single stem', async () => {
    const onExport = vi.fn().mockResolvedValue(true);
    renderPopover(KIT_CODE, { onExport });

    click(getTestId<HTMLButtonElement>('export-stems-toggle'));
    expect(getTestId('export-stems-count').textContent).toContain('4 / 4');
    expect(getTestId<HTMLButtonElement>('export-stems-toggle').textContent).toContain('Full song');
    expect(getTestId<HTMLButtonElement>('export-primary-btn').textContent).toContain('Download ZIP');
    expect(checkboxes().every((box) => box.checked)).toBe(true);

    // Multi-stem ZIP export shows concise downloaded receipt with NO View files toggle or file list
    await act(async () => { getTestId<HTMLButtonElement>('export-primary-btn').click(); });
    expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({
      filename: 'Rainy Pages',
      code: KIT_CODE,
      stems: [
        { name: 'BASS', tracks: ['BASS'], filename: '01_BASS' },
        { name: 'KICK', tracks: ['KICK'], filename: '02_KICK' },
        { name: 'LEAD', tracks: ['LEAD'], filename: '03_LEAD' },
        { name: 'HATS', tracks: ['HATS'], filename: '04_HATS' },
      ],
    }));
    const zipReceiptText = getTestId('export-receipt').textContent ?? '';
    expect(zipReceiptText).toContain('Downloaded · Rainy Pages.zip');
    expect(zipReceiptText).not.toContain('View files');
    expect(zipReceiptText).not.toContain('Hide');
    expect(zipReceiptText).not.toContain('01_BASS.wav');
    expect(document.body.querySelector('[data-testid="export-manifest-toggle"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="export-manifest-list"]')).toBeNull();

    // Deselect all -> primary disabled & prompts to select tracks
    click(getTestId<HTMLButtonElement>('export-toggle-all-tracks'));
    expect(getTestId('export-stems-count').textContent).toContain('0 / 4');
    expect(getTestId<HTMLButtonElement>('export-primary-btn').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>('export-primary-btn').textContent).toContain('Select tracks');

    // Select single track -> direct single audio file (not ZIP)
    click(checkboxes()[1]); // KICK
    expect(getTestId<HTMLButtonElement>('export-primary-btn').disabled).toBe(false);
    expect(getTestId<HTMLButtonElement>('export-primary-btn').textContent).toContain('Download track');
    await act(async () => { getTestId<HTMLButtonElement>('export-primary-btn').click(); });
    expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({
      stems: [{ name: 'KICK', tracks: ['KICK'], filename: 'Rainy Pages_KICK' }],
    }));
    expect(getTestId('export-receipt').textContent).toContain('Rainy Pages_KICK.wav');
    expect(document.body.querySelector('[data-testid="export-manifest-toggle"]')).toBeNull();

    // Return to full song -> mix export has NO stems
    click(getTestId<HTMLButtonElement>('export-stems-toggle'));
    await act(async () => { getTestId<HTMLButtonElement>('export-primary-btn').click(); });
    const lastCall = onExport.mock.calls.at(-1)![0];
    expect(lastCall.stems).toBeUndefined();
  });

  it('validates illegal filenames, strips typed extensions cleanly, and disables download on error', async () => {
    const onExport = vi.fn().mockResolvedValue(true);
    renderPopover(PIANO_15S, { onExport });

    changeInput(getFilenameInput(), 'bad/file:name');
    expect(getTestId('export-name-hint').textContent).toContain('cannot contain');
    expect(getTestId<HTMLButtonElement>('export-primary-btn').disabled).toBe(true);

    changeInput(getFilenameInput(), 'Rainy Pages.mp3.wav');
    expect(getTestId<HTMLButtonElement>('export-primary-btn').disabled).toBe(false);
    await act(async () => { getTestId<HTMLButtonElement>('export-primary-btn').click(); });
    expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({
      filename: 'Rainy Pages',
      format: 'wav',
    }));
  });

  it('handles partial _$: mute, all-muted silent protection, and solo tracks accurately', async () => {
    const onExport = vi.fn().mockResolvedValue(true);

    // 1. Partial _$: mute
    const partialMuted = `setcps(1 / 3)
/* @layer RH */
$: note("<c4 d4 e4 f4 g4>").s("piano")
/* @layer LH */
_$: note("<c3 g2 a2 f2 g2>").s("piano")`;
    const r1 = renderPopover(partialMuted, { onExport });
    expect(getTestId('export-status-notice').textContent).toContain('LH muted');
    click(getTestId<HTMLButtonElement>('export-stems-toggle'));
    expect(checkboxes()[0].checked).toBe(true);
    expect(checkboxes()[1].disabled).toBe(true);
    expect(getTestId('export-track-row-LH').textContent).toContain('Muted');
    act(() => r1.root.unmount());

    // 2. All-muted (_$:) hides stems toggle, shows notice, disables download
    const allMuted = `setcps(1 / 3)
/* @layer RH */
_$: note("c4").s("piano")
/* @layer LH */
_$: note("c3").s("piano")`;
    const r2 = renderPopover(allMuted, { onExport });
    expect(getTestId('export-status-notice').textContent).toContain('Unmute');
    expect(document.body.querySelector('[data-testid="export-stems-toggle"]')).toBeNull();
    expect(getTestId<HTMLButtonElement>('export-primary-btn').disabled).toBe(true);
    act(() => r2.root.unmount());

    // 3. Explicit solo passes activeTracks to mix export
    renderPopover(PIANO_15S, { onExport, soloTracks: ['LH'] });
    expect(getTestId('export-status-notice').textContent).toContain('LH');
    await act(async () => { getTestId<HTMLButtonElement>('export-primary-btn').click(); });
    expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({ activeTracks: ['LH'] }));
  });

  it('closes on Escape and backdrop click, and cancels in-flight export via Cancel button', () => {
    const onClose = vi.fn();
    const onCancelExport = vi.fn();
    const { rerender } = renderPopover(PIANO_15S, { onClose, onCancelExport });

    // Backdrop click closes
    click(getTestId('export-popover-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Escape closes
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Exporting state shows Cancel button and progress, disabling inputs
    rerender({ exportState: { status: 'exporting', progress: 0.45 } });
    expect(getFilenameInput().disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>('export-primary-btn').disabled).toBe(true);
    expect(getTestId<HTMLButtonElement>('export-primary-btn').textContent).toContain('45%');
    const cancelBtn = getTestId<HTMLButtonElement>('export-cancel-btn');
    click(cancelBtn);
    expect(onCancelExport).toHaveBeenCalledTimes(1);
  });

  it('renders 344px desktop anchored popover with two-row header (title/sparkle/close + clock duration/format), hover full-title tooltip, and 35px equal-width actions', () => {
    viewport.mobile = false;
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      top: 600, right: 900, bottom: 632, left: 868, width: 32, height: 32, x: 868, y: 600, toJSON: () => ({}),
    });
    const PIECE_80S = `setcps(0.05)
stack(
  /* @layer Lead */
  note("<c4 d4 e4 f4>").s("piano"),
  /* @layer Bass */
  note("<c2 g1 a1 f1>").s("piano")
)`;
    const longTitle = 'oddeNova beta 1.0 Super Long Symphonic Variation Master Title';
    renderPopover(PIECE_80S, { anchorElement: anchor, sessionTitle: longTitle });

    const pop = getTestId('export-popover');
    expect(pop.getAttribute('data-export-layout')).toBeNull();
    expect(pop.className).toContain('w-[min(344px,calc(100vw-24px))]');
    expect(document.body.querySelector('[data-testid="export-sheet-grip"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="export-popover-caret"]')).not.toBeNull();

    // Row 1: editable title with full-title hover tooltip + sparkle + close (separate from row 2)
    const input = getFilenameInput();
    const durationEl = getTestId('export-duration');
    const formatBtn = getTestId<HTMLButtonElement>('export-format-toggle');
    expect(input.title).toBe(longTitle);
    expect(input.parentElement?.contains(getTestId('export-generate-title'))).toBe(true);
    expect(input.closest('div')?.contains(durationEl)).toBe(false);

    // Editing updates hover title immediately without mutating session title
    changeInput(input, 'oddeNova beta 1.0 主题曲');
    expect(input.title).toBe('oddeNova beta 1.0 主题曲');

    // Row 2: clock icon + formatted duration on left, format pill on right
    expect(durationEl.querySelector('svg')).not.toBeNull();
    expect(durationEl.textContent).toContain('1m 20s');
    expect(durationEl.parentElement?.contains(formatBtn)).toBe(true);
    expect(formatBtn.className).toContain('h-[26px]');

    // Bottom equal-width 35px action buttons
    const primaryBtn = getTestId<HTMLButtonElement>('export-primary-btn');
    const stemsToggle = getTestId<HTMLButtonElement>('export-stems-toggle');
    expect(primaryBtn.className).toContain('h-[35px]');
    expect(primaryBtn.className).toContain('flex-1');
    expect(stemsToggle.className).toContain('h-[35px]');
    expect(stemsToggle.className).toContain('flex-1');
  });

  it('anchors above-placement desktop popover by CSS bottom with safe maxHeight so toggling Reset name, format, and stems produces zero bottom drift', () => {
    viewport.mobile = false;
    const vh = window.innerHeight || 768;
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      top: 600, right: 900, bottom: 632, left: 868, width: 32, height: 32, x: 868, y: 600, toJSON: () => ({}),
    });

    const { root } = renderPopover(PIANO_15S, {
      anchorElement: anchor,
      placement: 'above',
      sessionTitle: 'Rainy Pages',
    });

    const pop = getTestId('export-popover');
    const expectedBottom = `${Math.round(vh - 600 + 10)}px`;
    const expectedMaxHeight = `${Math.round(600 - 10 - 12)}px`;
    expect(pop.style.bottom).toBe(expectedBottom);
    expect(pop.style.top).toBe('');
    expect(pop.style.maxHeight).toBe(expectedMaxHeight);

    // Editing filename shows Reset name; bottom stays identically anchored (0px drift)
    const input = getFilenameInput();
    changeInput(input, 'Rainy Pages (Edited)');
    expect(getTestId('export-reset-name')).not.toBeNull();
    expect(pop.style.bottom).toBe(expectedBottom);
    expect(pop.style.top).toBe('');

    // Clicking Reset name hides the row; bottom still has 0px drift
    click(getTestId<HTMLButtonElement>('export-reset-name'));
    expect(document.body.querySelector('[data-testid="export-reset-name"]')).toBeNull();
    expect(pop.style.bottom).toBe(expectedBottom);
    expect(pop.style.top).toBe('');

    // Expanding format and stems panes also preserves identical bottom anchoring
    click(getTestId<HTMLButtonElement>('export-format-toggle'));
    expect(pop.style.bottom).toBe(expectedBottom);
    click(getTestId<HTMLButtonElement>('export-stems-toggle'));
    expect(pop.style.bottom).toBe(expectedBottom);

    act(() => root.unmount());
    document.body.innerHTML = '';

    // Below-placement anchors by CSS top with safe maxHeight
    const topAnchor = document.createElement('button');
    document.body.appendChild(topAnchor);
    vi.spyOn(topAnchor, 'getBoundingClientRect').mockReturnValue({
      top: 40, right: 900, bottom: 72, left: 868, width: 32, height: 32, x: 868, y: 40, toJSON: () => ({}),
    });
    renderPopover(PIANO_15S, { anchorElement: topAnchor, placement: 'below' });
    const belowPop = getTestId('export-popover');
    expect(belowPop.style.top).toBe(`${Math.round(72 + 10)}px`);
    expect(belowPop.style.bottom).toBe('');
    expect(belowPop.style.maxHeight).toBe(`${Math.round(vh - 72 - 10 - 12)}px`);
  });

  it('renders a bottom-docked mobile drawer with drag grip, independent title row, duration/format row, 46px buttons, and safe-area padding', async () => {
    viewport.mobile = true;
    const onExport = vi.fn().mockResolvedValue(true);
    const PIECE_80S = `setcps(0.05)
stack(
  /* @layer Lead */
  note("<c4 d4 e4 f4>").s("piano"),
  /* @layer Bass */
  note("<c2 g1 a1 f1>").s("piano")
)`;
    renderPopover(PIECE_80S, {
      onExport,
      sessionTitle: 'oddeNova beta 1.0 Super Long Theme Song Title For 320px Narrow Screens',
    });

    const shade = getTestId('export-popover-backdrop');
    const sheet = getTestId('export-popover');
    const grip = getTestId('export-sheet-grip');
    const footer = getTestId('export-mobile-footer');
    const main = getTestId('export-mobile-main');

    expect(sheet.parentElement).toBe(shade);
    expect(shade.parentElement).toBe(document.body);
    expect(sheet.getAttribute('role')).toBe('dialog');
    expect(sheet.getAttribute('aria-modal')).toBe('true');
    expect(sheet.getAttribute('data-export-layout')).toBe('mobile-sheet');
    expect(sheet.className).toContain('rounded-t-[21px]');
    expect(sheet.className).toContain('w-full');
    expect(grip).not.toBeNull();
    expect(document.body.querySelector('[data-testid="export-popover-caret"]')).toBeNull();

    // Independent title row vs duration/format row
    const titleInput = getFilenameInput();
    const durationEl = getTestId('export-duration');
    const formatBtn = getTestId<HTMLButtonElement>('export-format-toggle');
    expect(titleInput.closest('div')?.contains(durationEl)).toBe(false);
    expect(durationEl.parentElement?.contains(formatBtn)).toBe(true);
    expect(durationEl.textContent).toContain('1m 20s');

    // 46px action buttons in fixed footer outside scrollable content, with safe-area bottom padding
    const primaryBtn = getTestId<HTMLButtonElement>('export-primary-btn');
    const stemsToggle = getTestId<HTMLButtonElement>('export-stems-toggle');
    expect(primaryBtn.className).toContain('h-[46px]');
    expect(stemsToggle.className).toContain('h-[46px]');
    expect(main.contains(footer)).toBe(false);
    expect(footer.className).toContain('env(safe-area-inset-bottom)');

    // Expanding stems keeps footer fixed at bottom and scrollable list bounded
    click(stemsToggle);
    const trackList = getTestId('export-track-list');
    expect(trackList.className).toContain('overflow-y-auto');
    expect(main.contains(trackList)).toBe(true);
    expect(main.contains(footer)).toBe(false);

    // Format dropdown + More settings work cleanly on mobile
    click(formatBtn);
    click(getTestId<HTMLButtonElement>('export-format-mp3'));
    click(getTestId<HTMLElement>('export-more-settings'));
    click(getTestId<HTMLButtonElement>('export-rate-44100'));
    await act(async () => { primaryBtn.click(); });
    expect(onExport).toHaveBeenCalledWith(expect.objectContaining({
      format: 'mp3',
      sampleRate: 44100,
      stems: [
        { name: 'Lead', tracks: ['Lead'], filename: '01_Lead' },
        { name: 'Bass', tracks: ['Bass'], filename: '02_Bass' },
      ],
    }));
  });

  it('supports swipe-down to dismiss on mobile grip and light scrim tap without false dismiss during track list scroll', () => {
    viewport.mobile = true;
    const onClose = vi.fn();
    renderPopover(KIT_CODE, { onClose });

    const grip = getTestId('export-sheet-grip');

    // 1. Small drag (< 56px) does NOT dismiss
    act(() => {
      grip.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientY: 100, bubbles: true }));
      grip.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientY: 120, bubbles: true }));
      grip.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientY: 120, bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // 2. Dragging down > 56px on grip dismisses the drawer
    act(() => {
      grip.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 2, clientY: 100, bubbles: true }));
      grip.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientY: 190, bubbles: true }));
      grip.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientY: 190, bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // 3. Touch drag inside scrollable track list MUST NOT dismiss the drawer!
    click(getTestId<HTMLButtonElement>('export-stems-toggle'));
    const trackList = getTestId('export-track-list');
    const makeTouchEvent = (type: string, y: number) => {
      const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
      Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [{ clientX: 100, clientY: y }] });
      Object.defineProperty(ev, 'changedTouches', { value: [{ clientX: 100, clientY: y }] });
      return ev;
    };
    act(() => {
      trackList.dispatchEvent(makeTouchEvent('touchstart', 200));
      trackList.dispatchEvent(makeTouchEvent('touchmove', 340));
      trackList.dispatchEvent(makeTouchEvent('touchend', 340));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // 4. Touch drag on grip > 56px dismisses cleanly
    act(() => {
      grip.dispatchEvent(makeTouchEvent('touchstart', 100));
      grip.dispatchEvent(makeTouchEvent('touchmove', 200));
      grip.dispatchEvent(makeTouchEvent('touchend', 200));
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // 5. Light scrim tap closes drawer
    click(getTestId('export-popover-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('renders full-width 46px primary button for single-track pieces and disabled state when all tracks are muted on mobile', () => {
    viewport.mobile = true;
    const r1 = renderPopover('s("bd*4")');
    expect(document.body.querySelector('[data-testid="export-stems-toggle"]')).toBeNull();
    const singleBtn = getTestId<HTMLButtonElement>('export-primary-btn');
    expect(singleBtn.disabled).toBe(false);
    expect(singleBtn.className).toContain('h-[46px]');
    expect(singleBtn.className).toContain('flex-1');
    act(() => r1.root.unmount());

    const allMuted = `setcps(0.5)\n_$: note("c4").s("piano")\n_$: note("c3").s("piano")`;
    renderPopover(allMuted);
    expect(document.body.querySelector('[data-testid="export-stems-toggle"]')).toBeNull();
    expect(getTestId<HTMLButtonElement>('export-primary-btn').disabled).toBe(true);
    expect(getTestId('export-status-notice').textContent).toContain('Unmute');
  });

  it('syncs mobile drawer overlay height to visualViewport when soft keyboard opens', () => {
    setDesktopViewport();
    viewport.mobile = true;
    const listeners = new Map<string, Set<() => void>>();
    const mockVV = {
      offsetTop: 0,
      offsetLeft: 0,
      width: 390,
      height: 844,
      scale: 1,
      addEventListener: (type: string, cb: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(cb);
      },
      removeEventListener: (type: string, cb: () => void) => {
        listeners.get(type)?.delete(cb);
      },
    };
    const origVV = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: mockVV });
    try {
      renderPopover(PIANO_15S);
      const shade = getTestId('export-popover-backdrop');
      expect(shade.style.height).toBe('844px');

      // Simulate virtual keyboard shrinking visualViewport to 500px
      mockVV.height = 500;
      act(() => {
        listeners.get('resize')?.forEach((cb) => cb());
      });
      expect(shade.style.height).toBe('500px');
    } finally {
      if (origVV) Object.defineProperty(window, 'visualViewport', origVV);
      else delete (window as { visualViewport?: unknown }).visualViewport;
    }
  });

  it('omits the download-filename-only hint on both desktop and mobile (zh & en) while keeping reset button, illegal-char errors, and export filename behavior', async () => {
    const scenarios: Array<{ mobile: boolean; lang: 'zh' | 'en'; resetLabel: string }> = [
      { mobile: false, lang: 'zh', resetLabel: '恢复原名' },
      { mobile: false, lang: 'en', resetLabel: 'Reset name' },
      { mobile: true, lang: 'zh', resetLabel: '恢复原名' },
      { mobile: true, lang: 'en', resetLabel: 'Reset name' },
    ];

    try {
      for (const scenario of scenarios) {
        viewport.mobile = scenario.mobile;
        act(() => { setLanguagePreference(scenario.lang); });
        const onExport = vi.fn().mockResolvedValue(true);
        const originalTitle = scenario.lang === 'zh' ? '雨间翻页' : 'Rainy Pages';
        const renamedTitle = scenario.lang === 'zh' ? '雨间翻页 · 旁白版' : 'Rainy Pages (Mix)';
        const { root } = renderPopover(PIANO_15S, { onExport, sessionTitle: originalTitle });

        const input = getFilenameInput();
        changeInput(input, renamedTitle);

        // Reset button stays visible, but the "只更改下载文件名，作品名仍为《...》。" / English hint text is gone
        const hint = getTestId('export-name-hint');
        expect(hint.textContent?.trim()).toBe(scenario.resetLabel);
        expect(hint.textContent).not.toContain('只更改下载文件名');
        expect(hint.textContent).not.toContain('作品名仍为');
        expect(hint.textContent).not.toContain('Only changes the download filename');
        expect(hint.textContent).not.toContain('piece title stays');

        // Export uses the renamed filename without mutating originalTitle
        await act(async () => { getTestId<HTMLButtonElement>('export-primary-btn').click(); });
        expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({
          filename: renamedTitle,
        }));

        // Illegal filename error still renders and disables download
        changeInput(input, 'bad/name');
        expect(getTestId('export-name-hint').textContent).toMatch(/cannot contain|不能包含/);
        expect(getTestId<HTMLButtonElement>('export-primary-btn').disabled).toBe(true);

        // Resetting back to valid renamed title then clicking reset restores original work title
        changeInput(input, renamedTitle);
        click(getTestId<HTMLButtonElement>('export-reset-name'));
        expect(input.value).toBe(originalTitle);

        act(() => root.unmount());
        document.body.innerHTML = '';
      }
    } finally {
      act(() => { setLanguagePreference('en'); });
    }
  });

  it('displays whole-second durations matching playback progress bar without decimals while passing exact fractional endMs across desktop/mobile and zh/en', async () => {
    const PIECE_55_385S = `setcpm(16.25)
stack(
  /* @layer RH */
  note("c4 d4 e4 f4").slow(15).s("piano"),
  /* @layer LH */
  note("c3 g2 a2 f2").slow(15).s("piano")
)`;
    // 80.769...s: playback bar shows 01:20 (Math.floor), export popover must show 1 分 20 秒 / 1m 20s (not 1 分 21 秒!)
    const PIECE_80_769S = `setcpm(15.6)
stack(
  /* @layer RH */
  note("c4 d4 e4 f4").slow(21).s("piano"),
  /* @layer LH */
  note("c3 g2 a2 f2").slow(21).s("piano")
)`;

    expect(formatPlaybackTime(getStrudelLoopDurationSeconds(PIECE_55_385S))).toBe('00:55');
    expect(formatPlaybackTime(getStrudelLoopDurationSeconds(PIECE_80_769S))).toBe('01:20');

    const scenarios: Array<{ mobile: boolean; lang: 'zh' | 'en'; expected55: string; expected80: string }> = [
      { mobile: false, lang: 'zh', expected55: '55 秒', expected80: '1 分 20 秒' },
      { mobile: false, lang: 'en', expected55: '55s', expected80: '1m 20s' },
      { mobile: true, lang: 'zh', expected55: '55 秒', expected80: '1 分 20 秒' },
      { mobile: true, lang: 'en', expected55: '55s', expected80: '1m 20s' },
    ];

    try {
      for (const scenario of scenarios) {
        viewport.mobile = scenario.mobile;
        act(() => { setLanguagePreference(scenario.lang); });
        const onExport = vi.fn().mockResolvedValue(true);

        const r55 = renderPopover(PIECE_55_385S, { onExport, sessionTitle: 'Late Rain' });
        const dur55 = getTestId('export-duration').textContent ?? '';
        expect(dur55).toBe(scenario.expected55);
        expect(dur55).not.toContain('.');
        await act(async () => { getTestId<HTMLButtonElement>('export-primary-btn').click(); });
        expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({
          startMs: 0,
          endMs: 55385,
        }));
        act(() => r55.root.unmount());
        document.body.innerHTML = '';

        const r80 = renderPopover(PIECE_80_769S, { onExport, sessionTitle: 'Long Rain' });
        const dur80 = getTestId('export-duration').textContent ?? '';
        expect(dur80).toBe(scenario.expected80);
        expect(dur80).not.toContain('.');
        await act(async () => { getTestId<HTMLButtonElement>('export-primary-btn').click(); });
        expect(onExport).toHaveBeenLastCalledWith(expect.objectContaining({
          startMs: 0,
          endMs: 80769,
        }));
        act(() => r80.root.unmount());
        document.body.innerHTML = '';
      }
    } finally {
      act(() => { setLanguagePreference('en'); });
    }
  });

  it('shows only a clean ZIP download receipt without View files button or file manifest across desktop/mobile and zh/en', async () => {
    const scenarios: Array<{ mobile: boolean; lang: 'zh' | 'en'; expectedReceipt: string }> = [
      { mobile: false, lang: 'zh', expectedReceipt: '已下载 · 雨间翻页.zip' },
      { mobile: false, lang: 'en', expectedReceipt: 'Downloaded · Rainy Pages.zip' },
      { mobile: true, lang: 'zh', expectedReceipt: '已下载 · 雨间翻页.zip' },
      { mobile: true, lang: 'en', expectedReceipt: 'Downloaded · Rainy Pages.zip' },
    ];

    try {
      for (const scenario of scenarios) {
        viewport.mobile = scenario.mobile;
        act(() => { setLanguagePreference(scenario.lang); });
        const onExport = vi.fn().mockResolvedValue(true);
        const title = scenario.lang === 'zh' ? '雨间翻页' : 'Rainy Pages';
        const { root } = renderPopover(KIT_CODE, { onExport, sessionTitle: title });

        click(getTestId<HTMLButtonElement>('export-stems-toggle'));
        await act(async () => { getTestId<HTMLButtonElement>('export-primary-btn').click(); });

        const receipt = getTestId('export-receipt');
        const text = receipt.textContent ?? '';
        expect(text).toContain(scenario.expectedReceipt);
        expect(text).not.toContain('查看文件');
        expect(text).not.toContain('收起');
        expect(text).not.toContain('View files');
        expect(text).not.toContain('Hide');
        expect(text).not.toContain('01_BASS');
        expect(text).not.toContain('04_HATS');
        expect(receipt.querySelector('button')).toBeNull();
        expect(document.body.querySelector('[data-testid="export-manifest-toggle"]')).toBeNull();
        expect(document.body.querySelector('[data-testid="export-manifest-list"]')).toBeNull();

        act(() => root.unmount());
        document.body.innerHTML = '';
      }
    } finally {
      act(() => { setLanguagePreference('en'); });
    }
  });
});
