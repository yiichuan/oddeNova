// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../hooks/useChat';
import type { CodeRevision } from '../../../hooks/useSessions';
import ConversationView, { type GuidedReply } from '../ConversationView';
import { DRAFT_SEGMENT_ID } from '../../../lib/draft-diff';
import { t } from '../../../lib/i18n';
import { GREETINGS_EN, GREETINGS_ZH } from '../../../lib/greetings';
import { setLanguagePreference } from '../../../lib/language-preferences';
import { useLanguage } from '../../../hooks/useLanguage';
import { useSuggestions } from '../../../hooks/useSuggestions';
import { hummingAttachment, hummingRecording } from '../../../lib/__tests__/fixtures/humming';
import { findCandidateSound } from '../../../lib/conversation-sounds';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../../../lib/image-preview-memory', () => ({ uploadedImagePreview: () => '/favicon.svg' }));
const hummingMocks = vi.hoisted(() => ({ getHummingAsset: vi.fn() }));
vi.mock('../../../lib/humming-storage', () => hummingMocks);
vi.mock('../../../lib/conversation-sounds', async importOriginal => ({
  ...await importOriginal<typeof import('../../../lib/conversation-sounds')>(),
  findCandidateSound: vi.fn(),
}));

function setMobileViewport(matches: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

/* What the phone's layout hands down and the desktop's does not: the take's
   own transport, drawn in the widget under the reply. */
type PlaybackProps = {
  isPlaying?: boolean;
  playingCode?: string;
  onPlaySegment?: (segmentId: string, code: string) => void;
  onSeekBar?: (segmentId: string, code: string, bar: number) => void;
  onPlayNote?: (code: string, note: string, layer?: string) => void | Promise<unknown>;
  onPlaySound?: (code: string, layer: string) => void | Promise<unknown>;
  onPlayCandidateSound?: React.ComponentProps<typeof ConversationView>['onPlayCandidateSound'];
  onPlayChord?: (code: string, name: string) => void | Promise<unknown>;
  onStopCode?: () => void;
  draftCode?: string;
  /** Overrides the helper's own, so one render can run a turn and the next end
   *  it — which is what arms the turn anchor. */
  isLoading?: boolean;
  onSelectChoice?: React.ComponentProps<typeof ConversationView>['onSelectChoice'];
  liveRouterProgress?: React.ComponentProps<typeof ConversationView>['liveRouterProgress'];
  /** Which key started what is sounding, and the code it put on. */
  pressedSegmentId?: string | null;
  pressedSegmentCode?: string | null;
  guidedReply?: GuidedReply;
};

/** A ResizeObserver whose reports this test fires itself. */
function stubResizeObserver() {
  const callbacks = new Set<ResizeObserverCallback>();
  const original = globalThis.ResizeObserver;
  class Stub {
    callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      callbacks.add(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() { callbacks.delete(this.callback); }
  }
  globalThis.ResizeObserver = Stub as unknown as typeof ResizeObserver;
  return {
    fire: () => {
      for (const callback of callbacks) callback([], {} as ResizeObserver);
    },
    restore: () => { globalThis.ResizeObserver = original; },
  };
}

/** Stand in for layout happy-dom does not do: a live rect read off the stub. */
function stubRect(el: HTMLElement, read: () => { top: number; bottom: number }) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => {
      const { top, bottom } = read();
      return { top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top };
    },
  });
}

function renderConversationView(
  messages: ChatMessage[],
  onRollback = vi.fn(),
  isLoading = false,
  revisions?: CodeRevision[],
  playback: PlaybackProps & Pick<React.ComponentProps<typeof ConversationView>, 'pendingHumming'> = {},
  ownerKey?: string,
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  const render = (next: PlaybackProps = playback, nextMessages: ChatMessage[] = messages) => {
    act(() => {
      root.render(
        <ConversationView
          messages={nextMessages}
          ownerKey={ownerKey}
          revisions={revisions}
          isLoading={isLoading}
          onRollback={onRollback}
          onBranch={vi.fn()}
          onRetry={vi.fn()}
          {...next}
        />,
      );
    });
  };
  render();

  return { container, root, render };
}

it.each([true, false])('keeps Codex Agent notes readable across completion on mobile=%s', mobile => {
  setMobileViewport(mobile);
  vi.useFakeTimers();
  const progress = (id: string, entry: NonNullable<ChatMessage['routerProgress']>): ChatMessage => ({
    id, role: 'progress', progressKind: 'router_progress', content: entry.title, timestamp: 2,
    routerProgress: { ...entry, studio: true },
  });
  const messages: ChatMessage[] = [
    { id: 'u', role: 'user', content: 'CityPop', timestamp: 1 },
    progress('tools', { kind: 'tool', toolAction: 'searchSamples', title: 'Catalog lookup' }),
    progress('plan', { kind: 'plan', title: 'Guitar takes the lead.' }),
    progress('form', { kind: 'strategy', title: 'Form', durationMs: 48900, formBars: 16, bpm: 84, showForm: true,
      summary: 'A quiet bridge', detail: 'Dm9 | G13' }),
    progress('mix', { kind: 'operation', toolAction: 'nova-arrange', title: 'Layer notes', summary: 'Soft backbeat', detail: 'Kick on one' }),
    progress('share', { kind: 'plan', title: 'Leave space for the guitar.' }),
    progress('check', { kind: 'tool', toolAction: 'nova-render', title: 'Check audio', summary: 'Full track checked', detail: 'Peak -3 dBFS' }),
    progress('more', { kind: 'operation', title: 'Bass', summary: 'Deep bass', detail: 'Bass on beat two' }),
    progress('listen', { kind: 'tool', toolAction: 'nova-review-clip', title: 'Listen again' }),
    progress('feedback', { kind: 'operation', toolAction: 'nova-review-feedback', title: 'Review', detail: 'Keep the bass' }),
    progress('notes', { kind: 'tool', toolAction: 'read the piece', title: 'Follow the bass', detail: 'Bass enters on beat two.', application: 'Leave beat one free.' }),
    progress('diff', { kind: 'operation', toolAction: 'nova-review-diff', title: 'View changes', detail: 'Lower bass' }),
    progress('recheck', { kind: 'tool', toolAction: 'nova-render', title: 'Recheck audio', summary: 'No clipping', detail: 'Peak -6 dBFS' }),
    progress('again', { kind: 'tool', toolAction: 'nova-review-clip', title: 'Second clip' }),
    progress('decision', { kind: 'operation', toolAction: 'nova-review-feedback', title: 'Review', summary: 'Keep this mix', detail: 'Bass fits' }),
    progress('validate', { kind: 'tool', toolAction: 'nova-validate', title: 'Validate code' }),
    progress('final', { kind: 'tool', toolAction: 'validate final draft', title: 'Checked revised score' }),
  ];
  const loop: ChatMessage[] = [
    { id: 'beat', role: 'user', content: 'Simple beat', timestamp: 1 },
    progress('initial', { kind: 'strategy', title: 'Initial form', durationMs: 18500, detail: 'Two bars' }),
    progress('loop', { kind: 'strategy', title: 'Loop', showForm: false, formBars: 4, bpm: 92, summary: 'Simple loop', detail: 'Four bars' }),
  ];
  const { container, root, render } = renderConversationView(loop, vi.fn(), true, undefined, {
    liveRouterProgress: { stage: 'composition' },
  });
  try {
    const form = () => container.querySelector<HTMLDetailsElement>('details[data-router-progress="strategy"]');
    const process = () => container.querySelector<HTMLButtonElement>('[data-action-process-toggle]');
    expect(form()?.open).toBe(true);
    expect(form()?.querySelector('summary')?.textContent).toBe(t('reasoningTitle'));
    expect(container.textContent).not.toContain('92 BPM');
    expect(form()?.querySelector('.font-mono')?.textContent).toBe('Two bars\n\nFour bars');
    expect(container.textContent).not.toContain('Simple loop');
    render({ isLoading: true, liveRouterProgress: { stage: 'composition' } }, [
      ...messages.slice(0, 2),
      progress('old', { kind: 'strategy', title: 'Old', showForm: true, detail: 'Start with guitar' }),
      ...messages.slice(2),
    ]);
    const forms = container.querySelectorAll<HTMLDetailsElement>('details[data-router-progress="strategy"]');
    expect([...forms].map(row => row.querySelector('.font-mono')?.textContent)).toEqual(['Start with guitar\n\nDm9 | G13']);
    expect(forms[0].open).toBe(true);
    expect(container.textContent).toContain('Guitar takes the lead.');
    expect(forms[0].querySelector('summary')?.textContent).toBe(t('reasoningTitle') + ' · 49s');
    expect(container.textContent).not.toContain('84 BPM');
    expect(container.textContent).not.toContain('A quiet bridge');
    expect(container.textContent).not.toContain('Validate code');
    const search = container.querySelectorAll('[data-live-router-progress][data-router-tool-action="searchSamples"]');
    expect(search).toHaveLength(1);
    expect(search[0].querySelector('[data-router-tool-title]')?.textContent).toContain('Catalog lookup');
    expect(search[0].querySelector('svg')).not.toBeNull();
    expect(container.querySelector('[data-router-progress="arrangement"]')?.textContent).toContain('Kick on one');
    const reading = () => container.querySelector('[data-router-tool-action="read the piece"]');
    expect(reading()?.querySelector('[data-router-tool-title]')?.textContent).toBe('Follow the bass');
    expect(reading()?.querySelector('[data-router-tool-text]')?.textContent).toBe('Bass enters on beat two. Leave beat one free.');
    expect(container.textContent).not.toContain('Full track checked');
    expect(container.textContent?.match(/Leave space for the guitar/g)).toHaveLength(1);
    expect(container.querySelectorAll('[data-live-reply-heading]')).toHaveLength(1);
    expect(form()?.open).toBe(true);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => { form()?.querySelector('summary')?.dispatchEvent(click); });
    expect(click.defaultPrevented).toBe(true);
    render({ isLoading: false }, [...messages, { id: 'a', role: 'assistant', content: 'Done', timestamp: 3 }]);
    expect(process()?.textContent).toContain(t('actionsTitle'));
    expect(process()?.getAttribute('aria-expanded')).toBe('false');
    act(() => process()?.click());
    expect(form()?.open).toBe(false);
    expect(form()?.querySelector('summary')?.textContent).toBe(t('reasoningTitle') + ' · 49s');
    expect(form()?.nextElementSibling?.textContent).toBe('A quiet bridge');
    const arrangement = container.querySelectorAll<HTMLDetailsElement>('details[data-router-progress="arrangement"]');
    const completion = container.querySelector<HTMLDetailsElement>('details[data-router-progress="completion"]')!;
    expect(completion.open).toBe(false);
    expect(completion.textContent).toContain('Full track checked');
    expect(completion.textContent).toContain('Peak -3 dBFS');
    expect(completion.textContent).toContain('Peak -6 dBFS');
    expect([...completion.querySelectorAll('li')].slice(2).map(row => row.textContent)).toEqual(['Validate code', 'Checked revised score']);
    expect(arrangement).toHaveLength(1);
    expect(arrangement[0].querySelectorAll('li')).toHaveLength(2);
    expect(reading()?.textContent).toContain('Bass enters on beat two.');
    expect(reading()?.closest('details')).toBeNull();
    expect(arrangement[0].textContent).not.toContain('Follow the bass');
    expect(arrangement[0].textContent).not.toContain('Keep the bass');
    expect([...container.querySelectorAll('details[data-router-progress] > summary')].map(el => el.textContent))
      .toEqual([t('reasoningTitle') + ' · 49s', t('routerArrangement'), t('routerReview'), t('routerCompletion')]);
    expect(container.querySelector('[data-music-group="review"]')?.textContent)
      .toMatch(/Keep the bass.*Lower bass.*Second clip.*Bass fits.*Keep this mix/);
    act(() => arrangement[0].querySelector('summary')?.click());
    expect(arrangement[0].open).toBe(true);
    expect(arrangement[0].nextElementSibling?.textContent).toMatch(/Soft backbeat.*Deep bass/);
    expect(container.querySelectorAll('[data-router-tool-action="searchSamples"]')).toHaveLength(1);
    expect(container.textContent).toContain('Catalog lookup');
    act(() => form()?.querySelector('summary')?.click());
    expect(form()?.open).toBe(true);
    act(() => process()?.click());
    expect(form()).toBeNull();
    expect(container.textContent).toContain('Done');
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  }
});

it('translates bundled greeting, suggestions and static live status on UI language switch while keeping original message content intact', () => {
  setMobileViewport(false);
  const greeting: ChatMessage = { id: 'g', role: 'assistant', content: GREETINGS_ZH[0], isGreeting: true, timestamp: 1 };
  const history: ChatMessage[] = [
    { id: 'u', role: 'user', content: '开始', timestamp: 2 },
    { id: 'a', role: 'assistant', content: '原来的回答', timestamp: 3 },
    { id: 'u2', role: 'user', content: 'continue', timestamp: 4 },
  ];
  function Conversation({ started }: { started: boolean }) {
    useLanguage();
    const { suggestions } = useSuggestions({ key: 'same', currentCode: '' });
    return <>
      <output>{suggestions.join(' ')}</output>
      <ConversationView messages={started ? history : [greeting]} isLoading={started}
        liveRouterProgress={started ? { turnId: 'turn', stage: 'search' } : undefined}
        onRollback={vi.fn()} onBranch={vi.fn()} onRetry={vi.fn()} />
    </>;
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  setLanguagePreference('zh');
  try {
    act(() => root.render(<Conversation started={false} />));
    expect(container.textContent).toContain(GREETINGS_ZH[0]);
    expect(container.querySelector('output')?.textContent).toMatch(/[一-龥]/u);
    act(() => setLanguagePreference('en'));
    expect(container.textContent).toContain(GREETINGS_EN[0]);
    expect(container.querySelector('output')?.textContent).not.toMatch(/[一-龥]/u);
    expect(greeting.content).toBe(GREETINGS_ZH[0]);
    act(() => root.render(<Conversation started />));
    const heading = container.querySelector('[data-live-reply-heading]')!;
    expect(heading.textContent).toBe('Searching for sounds…');
    act(() => setLanguagePreference('zh'));
    expect(container.querySelector('[data-live-reply-heading]')).toBe(heading);
    expect(heading.querySelector('.soft-blur-layer:not([aria-hidden])')?.textContent).toBe('正在搜索音色…');
    expect(container.textContent).toContain('原来的回答');
  } finally {
    act(() => root.unmount());
    container.remove();
    setLanguagePreference('system');
  }
});

it('groups completed Router progress under Process and puts code tools under Completion', () => {
  setMobileViewport(false);
  vi.useFakeTimers();
  const user: ChatMessage = { id: 'u', role: 'user', content: 'Arrange this', timestamp: 1 };
  const progress = (id: string, entry: NonNullable<ChatMessage['routerProgress']>): ChatMessage => ({
    id, role: 'progress', progressKind: 'router_progress', content: entry.title, routerProgress: entry, timestamp: 2,
  });
  const messages = [
    user,
    progress('p', { kind: 'plan', title: 'I’ll listen first' }),
    progress('t', { kind: 'tool', title: 'Reading the waveform', detail: 'Detected five notes',
      application: 'I will keep the five-note contour in the keyboard part.' }),
    progress('s', { kind: 'strategy', title: 'Strategy', detail: 'Use piano for clarity', durationMs: 3200 }),
    progress('o1', { kind: 'operation', title: 'Writing drums', detail: 'Sparse kick on the downbeat' }),
    progress('o2', { kind: 'operation', title: 'Writing piano', detail: 'Long release connects the chords' }),
    progress('v', { kind: 'tool', toolAction: 'validate', title: 'Testing syntax', detail: 'Syntax passed' }),
    progress('c', { kind: 'tool', title: '提交编曲', detail: 'The candidate was sent' }),
  ];
  const { container, root, render } = renderConversationView(messages, vi.fn(), true, undefined, {
    liveRouterProgress: { stage: 'humming' },
  });
  try {
    const heading = container.querySelector('[data-live-reply-heading]')!;
    const plan = container.querySelector('[data-router-progress="plan"]')!;
    const processButton = () => container.querySelector<HTMLButtonElement>('[data-action-process-toggle]');
    const disclosure = (kind: string) => container.querySelector<HTMLDetailsElement>(`details[data-router-progress="${kind}"]`);
    expect(heading.textContent).toContain(t('routerStageHumming'));
    expect(plan.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(plan.textContent).toBe('I’ll listen first');
    expect(container.textContent).not.toContain('Testing syntax');
    expect(container.textContent).not.toContain('Syntax passed');
    const tool = container.querySelector('[data-router-progress="tool"]')!;
    expect(disclosure('tool')).toBeNull();
    expect(disclosure('strategy')?.open).toBe(true);
    expect(tool.querySelector('[data-router-tool-title] .lucide-ear')).not.toBeNull();
    expect(tool.querySelector('[data-router-tool-text]')?.textContent)
      .toBe('Detected five notes I will keep the five-note contour in the keyboard part.');
    act(() => vi.advanceTimersByTime(4000));
    expect(heading.textContent).toBe(t('routerStageHumming'));
    expect(disclosure('strategy')?.querySelector('summary')?.textContent).toContain('3s');
    expect(disclosure('arrangement')).toBeNull();
    expect(processButton()).toBeNull();

    render({ isLoading: true, liveRouterProgress: { operation: 'Writing piano', reply: 'Here is the first line.' } });
    act(() => vi.advanceTimersByTime(64));
    const completeParagraph = 'Here is the first line.\nAnd here is the second.';
    render({ isLoading: true, liveRouterProgress: { operation: 'Writing piano', reply: `${completeParagraph}\n\n- First choice\n- Sec` } });
    expect(container.querySelector('[data-live-router-reply]')).toBeNull();
    act(() => vi.advanceTimersByTime(336));
    expect(container.querySelector('[data-live-reply-heading]')).toBe(heading);
    expect(heading.textContent).toContain('Writing piano');
    expect(container.querySelector('[data-router-progress="operation"]')?.textContent).toBe('Sparse kick on the downbeat');
    const liveReply = () => container.querySelector('[data-live-router-reply]')?.textContent;
    expect(container.querySelector('[data-live-router-reply]')?.nextElementSibling).toBe(heading);
    expect(liveReply()).toContain('Here is the first');
    expect(liveReply()).toContain('And here is the second.');
    expect(liveReply()).not.toContain('First choice');
    render({ isLoading: true, liveRouterProgress: {
      reply: `${completeParagraph}\n\n- First choice\n- Second choice`, replyComplete: true,
    } });
    act(() => vi.advanceTimersByTime(400));
    expect(container.querySelectorAll('[data-live-router-reply] li')).toHaveLength(2);

    render({ isLoading: false }, [...messages, { id: 'done', role: 'assistant', content: 'Here is your piece.', timestamp: 3 }]);
    expect(container.querySelector('[data-live-reply-heading]')).toBeNull();
    expect(container.querySelectorAll('[data-router-progress="operation"]')).toHaveLength(0);
    expect(processButton()?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-router-progress]')).toBeNull();
    act(() => processButton()?.click());
    for (const kind of ['strategy', 'arrangement', 'completion']) expect(disclosure(kind)?.open).toBe(false);
    expect(container.querySelectorAll('[data-router-progress="tool"]')).toHaveLength(1);
    expect(disclosure('completion')?.querySelectorAll('li')).toHaveLength(2);
    expect(disclosure('completion')?.querySelector('li details')).toBeNull();
    expect(disclosure('completion')?.querySelector('li:first-child .lucide-file-check')).not.toBeNull();
    expect(disclosure('completion')?.querySelector('li:last-child .lucide-circle-check')).not.toBeNull();
    expect(disclosure('completion')?.textContent).toContain('Testing syntax');
    expect(disclosure('completion')?.textContent).not.toContain('Syntax passed');
    expect(disclosure('arrangement')?.querySelectorAll('li')).toHaveLength(2);
    expect(container.querySelector('[data-router-progress="plan"]')?.textContent).toContain('I’ll listen first');
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  }
});

it('shows the new code widget only after the streamed reply and status finish', () => {
  setMobileViewport(false);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  const user: ChatMessage = { id: 'u', role: 'user', content: 'Arrange this', timestamp: 1 };
  const code = 's("bd")';
  const history: ChatMessage[] = [
    { id: 'older-user', role: 'user', content: 'Previous request', timestamp: 0 },
    { id: 'older-reply', role: 'assistant', content: 'Previous reply', code, timestamp: 0 },
    user,
  ];
  const receipt: ChatMessage = { id: 'saved', role: 'assistant', content: 'Saved.', code, revisionId: 'rev', timestamp: 2 };
  const revision: CodeRevision = {
    id: 'rev', beforeCode: '', afterCode: code, playbackStatus: 'played', createdAt: 2,
  };
  const { container, root, render } = renderConversationView(history, vi.fn(), true, [revision], {
    liveRouterProgress: { stage: 'playback' },
  });
  const getRect = HTMLElement.prototype.getBoundingClientRect;
  const widgetRects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('[data-code-diff="saved"], [data-code-diff="saved"] > :first-child')) {
      const scrollTop = this.closest('.conversation-scroll')!.scrollTop;
      return new DOMRect(0, 640 - scrollTop, 200, 30);
    }
    return getRect.call(this);
  });
  try {
    const box = container.querySelector<HTMLDivElement>('.conversation-scroll')!;
    Object.defineProperties(box, {
      clientHeight: { value: 500 },
      scrollHeight: { value: 1500 },
    });
    const status = container.querySelector<HTMLElement>('[data-live-reply-heading]')!;
    const statusContent = status.firstElementChild as HTMLElement;
    const animateStatus = vi.fn();
    Object.defineProperty(statusContent, 'animate', { value: animateStatus });
    let bottom = 300;
    const statusRect = () => ({ top: bottom - box.scrollTop - 24, bottom: bottom - box.scrollTop });
    stubRect(status, statusRect);
    stubRect(statusContent, statusRect);
    render({ liveRouterProgress: { stage: 'reply' } });
    act(() => vi.advanceTimersByTime(400));

    bottom = 760;
    render({ liveRouterProgress: { stage: 'reply' } }, [...history, receipt]);
    act(() => vi.advanceTimersByTime(400));
    const widget = () => container.querySelector<HTMLElement>('[data-code-diff="saved"]');
    expect(widget()).toBeNull();
    expect(container.querySelector('[data-code-bar="older-reply"]')).not.toBeNull();
    expect(box.scrollTop).toBe(276);
    expect(animateStatus).not.toHaveBeenCalled();

    bottom = 720;
    render({ liveRouterProgress: { stage: 'reply', reply: 'Here is' } }, [...history, receipt]);
    act(() => vi.advanceTimersByTime(400));
    expect(container.querySelector('[data-message-id="saved"] [data-markdown-text]')?.textContent).toBe('');
    expect(animateStatus).not.toHaveBeenCalled();

    bottom = 980;
    const reply = 'Here is the arrangement.';
    render({ liveRouterProgress: { stage: 'reply', reply: `${reply}\n\n` } }, [...history, receipt]);
    act(() => vi.advanceTimersByTime(400));
    expect(container.querySelector('[data-message-id="saved"]')?.textContent).toContain(reply);
    expect(widget()).toBeNull();
    expect(box.scrollTop).toBe(496);
    expect(animateStatus).not.toHaveBeenCalled();

    render({ liveRouterProgress: { stage: 'reply', reply, replyComplete: true } }, [...history, receipt]);
    act(() => vi.advanceTimersByTime(400));
    expect(container.querySelector('[data-live-reply-heading]')).toBe(status);
    expect(widget()).toBeNull();

    const finalMessages = [...history, { ...receipt, content: reply }];
    render({ isLoading: false }, finalMessages);
    expect(container.querySelector('[data-live-reply-heading]')).toBeNull();
    const completedWidget = widget();
    expect(completedWidget).not.toBeNull();
    expect(box.scrollTop).toBe(496);
    expect(completedWidget!.getBoundingClientRect().bottom).toBeGreaterThan(0);
    render({ isLoading: false }, [...finalMessages]);
    expect(widget()).toBe(completedWidget);
    expect(box.scrollTop).toBe(496);
  } finally {
    act(() => root.unmount());
    container.remove();
    widgetRects.mockRestore();
    vi.useRealTimers();
  }
});

it('settles the first reply in place, then glides to later Router batches before revealing them', () => {
  setMobileViewport(false);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  const createRange = document.createRange.bind(document);
  const measureLines = vi.spyOn(document, 'createRange').mockImplementation(() => {
    const range = createRange();
    Object.defineProperty(range, 'getClientRects', {
      value: () => [new DOMRect(0, 0, 200, 24), new DOMRect(0, 24, 160, 24)],
    });
    return range;
  });
  const user: ChatMessage = { id: 'u', role: 'user', content: 'Arrange this', timestamp: 1 };
  const { container, root, render } = renderConversationView([user]);
  try {
    const box = container.querySelector<HTMLDivElement>('.conversation-scroll')!;
    const bubble = container.querySelector<HTMLElement>('[data-rollback-bubble="u"]')!;
    Object.defineProperties(box, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, value: 1500 },
    });
    Object.defineProperties(bubble, {
      offsetParent: { configurable: true, value: box },
      offsetTop: { configurable: true, value: 200 },
    });
    const scrollTo = vi.fn();
    box.scrollTo = scrollTo;
    box.scrollTop = 0;
    render({ isLoading: true, liveRouterProgress: { stage: 'reply' } });
    expect(scrollTo).toHaveBeenCalledWith({ top: 200, behavior: 'smooth' });
    const header = container.querySelector<HTMLElement>('[data-live-reply-heading]')!;
    const statusContent = header.firstElementChild as HTMLElement;
    const animateStatus = vi.fn();
    Object.defineProperty(statusContent, 'animate', { value: animateStatus });
    let bottom = 850;
    stubRect(header, () => ({ top: bottom - box.scrollTop - 24, bottom: bottom - box.scrollTop }));
    stubRect(statusContent, () => ({ top: bottom - box.scrollTop - 24, bottom: bottom - box.scrollTop }));
    render({ isLoading: true, liveRouterProgress: { stage: 'reply', reply: 'First line and more\n\n' } });
    expect(box.scrollTop).toBe(0);
    act(() => vi.advanceTimersByTime(400));
    expect(box.scrollTop).toBe(366);
    expect(animateStatus).not.toHaveBeenCalled();
    const reply = container.querySelector<HTMLElement>('[data-live-router-reply]')!;
    const animate = vi.fn();
    const blurAnimation = { cancel: vi.fn(), onfinish: null as (() => void) | null };
    const animateBlur = vi.fn(() => blurAnimation);
    const cloneNode = reply.cloneNode.bind(reply);
    Object.defineProperties(reply, {
      animate: { configurable: true, value: animate },
      offsetHeight: { configurable: true, value: 72 },
      cloneNode: { configurable: true, value: () => {
        const clone = cloneNode(true);
        Object.defineProperty(clone, 'animate', { value: animateBlur });
        return clone;
      } },
    });
    bottom = 1000;
    const latest = 'Latest line\nSecond line\n\n';
    render({ isLoading: true, liveRouterProgress: { stage: 'reply', reply: latest } });
    act(() => vi.advanceTimersByTime(400));
    expect(box.scrollTop).toBe(366);
    expect(animateStatus).toHaveBeenLastCalledWith([
      { transform: 'translateY(-150px)' }, { transform: 'translateY(0)' },
    ], expect.objectContaining({ duration: 220 }));
    const timing = { delay: 220, duration: 960, fill: 'backwards' };
    expect(animate).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ offset: 0.09, maskPosition: '0px 0px, 100% 0px' }),
      expect.objectContaining({ offset: 0.41, maskPosition: expect.not.stringContaining(', 100% ') }),
      expect.objectContaining({ offset: 0.5, maskPosition: '0px 0px, 100% 24px' }),
    ]), timing);
    expect(animateBlur).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({
        offset: 0.09,
        maskImage: expect.stringContaining('linear-gradient(to bottom, transparent,'),
        maskComposite: 'intersect, subtract',
        maskPosition: expect.stringMatching(/^0px 0px, (?!100%).+% 0px, 100% 0px$/),
      }),
      expect.objectContaining({ offset: 0.41, maskPosition: expect.stringMatching(/^0px 0px, 0% 0px, [^0].*% 0px$/) }),
      expect.objectContaining({ offset: 0.5, maskPosition: '0px 24px, 100% 24px, 100% 24px' }),
    ]), timing);
    act(() => vi.advanceTimersByTime(224));
    expect(box.scrollTop).toBe(516);
    const blurLayer = Array.from(box.querySelectorAll<HTMLElement>('[aria-hidden="true"]'))
      .find(element => element.style.filter === 'blur(2px)');
    expect(blurLayer?.textContent).toContain('Second line');
    blurAnimation.onfinish?.();
    expect(blurLayer?.isConnected).toBe(false);
    expect(container.querySelector('[data-live-reply-heading]')).toBe(header);
    expect(header.classList.contains('sticky')).toBe(false);
    expect(container.querySelector('[data-live-router-reply]')?.nextElementSibling).toBe(header);
    bottom = 974;
    render({ isLoading: true, liveRouterProgress: { stage: 'validation', reply: latest } });
    act(() => vi.advanceTimersByTime(400));
    expect(header.textContent).toContain(t('routerStageReply'));
    act(() => vi.advanceTimersByTime(560));
    expect(header.textContent).toContain(t('routerStageValidation'));
    expect(box.scrollTop).toBe(516);

    const completedText = 'This is the completed reply.\nIts last line is ready.';
    render({ isLoading: true, liveRouterProgress: { stage: 'reply', reply: completedText, replyComplete: true } });
    render({ isLoading: false }, [user, { id: 'done', role: 'assistant', content: completedText, timestamp: 2 }]);
    expect(container.querySelector('[data-live-router-reply]')?.textContent).toContain('Its last line is ready.');
    act(() => vi.advanceTimersByTime(400));
    expect(container.querySelector('[data-live-reply-heading]')).not.toBeNull();
    act(() => vi.advanceTimersByTime(560));
    expect(container.querySelector('[data-live-reply-heading]')).toBeNull();
    expect(container.querySelector('[data-message-id="done"]')?.textContent).toContain('Its last line is ready.');
    expect(box.scrollTop).toBe(1000);
    act(() => box.dispatchEvent(new Event('wheel')));
    const positionAfterTakeover = box.scrollTop;
    act(() => vi.advanceTimersByTime(240));
    expect(box.scrollTop).toBe(positionAfterTakeover);
  } finally {
    act(() => root.unmount());
    container.remove();
    measureLines.mockRestore();
    vi.useRealTimers();
  }
});

describe('ConversationView code revisions', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('shows compact stats and expands a Layer-grouped unified diff', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [{
      id: 'assistant-1',
      role: 'assistant',
      content: '完成',
      code: 'stack(\n/* @layer drums */\ns("bd*2")\n)',
      revisionId: 'rev-1',
      timestamp: 1,
    }];
    const revisions: CodeRevision[] = [{
      id: 'rev-1',
      beforeCode: 'stack(\n/* @layer drums */\ns("bd")\n)',
      afterCode: 'stack(\n/* @layer drums */\ns("bd*2")\n)',
      playbackStatus: 'played',
      createdAt: 1,
    }];
    const { container, root } = renderConversationView(messages, vi.fn(), false, revisions);
    roots.push(root);

    const button = container.querySelector<HTMLButtonElement>('[data-code-diff-toggle="assistant-1"]');
    expect(button?.textContent).toContain('View changes');
    expect(button?.textContent).toContain('+1');
    expect(button?.textContent).toContain('−1');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('DRUMS');

    act(() => button?.click());

    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('DRUMS');
    expect(container.querySelector('[data-diff-kind="remove"]')?.textContent).toContain('s("bd")');
    expect(container.querySelector('[data-diff-kind="add"]')?.textContent).toContain('s("bd*2")');
  });

  /* A reply that names a place in the piece carries a key with that place's
     time, read against the take the reply is about. */
  it('puts a time key after each bar a reply names, and seeks the take there', () => {
    setMobileViewport(false);
    // 16 bars at 0.5 cps: a bar is two seconds.
    const code = 'setcps(0.5)\nnote("<c d e f g a b c c d e f g a b c>")';
    const messages: ChatMessage[] = [
      { id: 'assistant-1', role: 'assistant', content: '写好了', code, timestamp: 1 },
      { id: 'user-2', role: 'user', content: '讲讲结构', timestamp: 2 },
      {
        id: 'assistant-2',
        role: 'assistant',
        content: '前四小节只有电钢，第五小节鼓进来，九到十二小节抬升，一共 16 小节。',
        timestamp: 3,
      },
    ];
    const onSeekBar = vi.fn();
    const { container, root } = renderConversationView(
      messages, vi.fn(), false, undefined, { onSeekBar },
    );
    roots.push(root);

    const keys = [...container.querySelectorAll<HTMLButtonElement>('[data-message-id="assistant-2"] [data-bar-time-key]')];
    expect(keys.map((key) => key.textContent)).toEqual(['00:00', '00:08', '00:16']);
    expect(keys[1].previousSibling?.textContent).toMatch(/第五小节$/);

    act(() => keys[2].click());
    expect(onSeekBar).toHaveBeenCalledWith('assistant-1', code, 9);
  });

  /* The phone's code window is shut behind a key in the corner, so the widget
     under the reply is where a take is heard from. */
  it('sounds the take from its widget, and offers to stop the one sounding', () => {
    setMobileViewport(true);
    const afterCode = 'stack(\n/* @layer drums */\ns("bd*2")\n)';
    const messages: ChatMessage[] = [{
      id: 'assistant-1',
      role: 'assistant',
      content: '完成',
      code: afterCode,
      revisionId: 'rev-1',
      timestamp: 1,
    }];
    const revisions: CodeRevision[] = [{
      id: 'rev-1',
      beforeCode: 'stack(\n/* @layer drums */\ns("bd")\n)',
      afterCode,
      playbackStatus: 'played',
      createdAt: 1,
    }];
    const onPlaySegment = vi.fn();
    const onStopCode = vi.fn();
    const { container, root, render } = renderConversationView(
      messages, vi.fn(), false, revisions, { onPlaySegment, onStopCode },
    );
    roots.push(root);

    const key = () => container.querySelector<HTMLButtonElement>('[data-code-diff-play="assistant-1"]');
    expect(key()?.getAttribute('aria-label')).toBe('Play');
    act(() => key()?.click());
    expect(onPlaySegment).toHaveBeenCalledWith('assistant-1', afterCode);
    expect(onStopCode).not.toHaveBeenCalled();

    // What is sounding is what the widget reports, so the key turns over.
    render({ onPlaySegment, onStopCode, isPlaying: true, playingCode: afterCode });
    expect(key()?.getAttribute('aria-label')).toBe('Stop');
    act(() => key()?.click());
    expect(onStopCode).toHaveBeenCalled();
    expect(onPlaySegment).toHaveBeenCalledTimes(1);

    // Something else sounding is not this take sounding.
    render({ onPlaySegment, onStopCode, isPlaying: true, playingCode: 's("hh*4")' });
    expect(key()?.getAttribute('aria-label')).toBe('Play');
  });

  /* The phone's guide walks one reply: its widget opens from the guide's
     switch, and its play key waits for the guide's sounds. */
  it('lets the guide hold the practice reply\'s widget, and no other', () => {
    setMobileViewport(true);
    const afterCode = 'stack(\n/* @layer horizon_intro */\nn("0 2")\n)';
    const messages: ChatMessage[] = [
      { id: 'reply', role: 'assistant', content: 'Done', code: afterCode, revisionId: 'rev-1', timestamp: 1 },
      { id: 'other', role: 'assistant', content: 'Done', code: afterCode, revisionId: 'rev-2', timestamp: 2 },
    ];
    const revisions: CodeRevision[] = ['rev-1', 'rev-2'].map((id) => ({
      id,
      beforeCode: 'stack(\n/* @layer horizon */\nn("0")\n)',
      afterCode,
      playbackStatus: 'played' as const,
      createdAt: 1,
    }));
    const onExpandedChange = vi.fn();
    const onPlaySegment = vi.fn();
    const guided = (patch: Partial<GuidedReply> = {}): GuidedReply => ({
      id: 'reply', expanded: false, onExpandedChange, enlarged: true, playDisabled: true, stopDisabled: true, ...patch,
    });
    const { container, root, render } = renderConversationView(
      messages, vi.fn(), false, revisions, { onPlaySegment, guidedReply: guided() },
    );
    roots.push(root);
    const toggle = (id: string) => container.querySelector<HTMLButtonElement>(`[data-code-diff-toggle="${id}"]`)!;
    const play = (id: string) => container.querySelector<HTMLButtonElement>(`[data-code-diff-play="${id}"]`)!;

    // Not ready: the real key cannot be pressed. It reaches a thumb's 44px
    // round itself, while the key and the widget keep their own size — the
    // reading does not move when the guide arrives or leaves.
    expect(play('reply').disabled).toBe(true);
    expect(play('reply').className).toContain('w-9');
    expect(play('other').className).toContain('w-9');
    expect(play('reply').className).toContain('before:-inset-y-2');
    expect(play('other').disabled).toBe(false);
    expect(play('other').className).not.toContain('before:');

    // The toggle asks the guide rather than opening by itself.
    act(() => toggle('reply').click());
    expect(onExpandedChange).toHaveBeenCalledWith(true);
    expect(toggle('reply').getAttribute('aria-expanded')).toBe('false');

    render({ onPlaySegment, guidedReply: guided({ expanded: true, playDisabled: false }) });
    expect(toggle('reply').getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('[data-message-id="reply"] [data-diff-group="horizon_intro"]')).not.toBeNull();
    expect(toggle('other').getAttribute('aria-expanded')).toBe('false');
    act(() => play('reply').click());
    expect(onPlaySegment).toHaveBeenCalledWith('reply', afterCode);

    // Sounding, the guide's listen plays through: its stop cannot be pressed.
    render({ onPlaySegment, onStopCode: vi.fn(), isPlaying: true, playingCode: afterCode, pressedSegmentId: 'reply', pressedSegmentCode: afterCode, guidedReply: guided({ expanded: true, playDisabled: false }) });
    expect(play('reply').getAttribute('aria-label')).toBe('Stop');
    expect(play('reply').disabled).toBe(true);
    // Where the guide is not timing one, stop is open as ever.
    render({ onPlaySegment, onStopCode: vi.fn(), isPlaying: true, playingCode: afterCode, pressedSegmentId: 'reply', pressedSegmentCode: afterCode, guidedReply: guided({ expanded: true, playDisabled: false, stopDisabled: false }) });
    expect(play('reply').disabled).toBe(false);

    // Opened out to be read at the close: still the guide's switch, at its own size.
    render({ onPlaySegment, guidedReply: guided({ expanded: true, enlarged: false, playDisabled: false }) });
    expect(toggle('reply').getAttribute('aria-expanded')).toBe('true');
    expect(play('reply').className).not.toContain('before:');
    expect(container.querySelector('[data-code-diff="reply"]')?.className).toContain('overflow-clip');
  });

  /* The desktop hands none of this down: the code window is already open
     beside the reading, with a transport of its own. */
  it('draws no play key where the reading was given no transport', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [{
      id: 'assistant-1',
      role: 'assistant',
      content: '完成',
      code: 's("bd*2")',
      revisionId: 'rev-1',
      timestamp: 1,
    }];
    const revisions: CodeRevision[] = [{
      id: 'rev-1',
      beforeCode: 's("bd")',
      afterCode: 's("bd*2")',
      playbackStatus: 'played',
      createdAt: 1,
    }];
    const { container, root } = renderConversationView(messages, vi.fn(), false, revisions);
    roots.push(root);

    expect(container.querySelector('[data-code-diff-play="assistant-1"]')).toBeNull();
    expect(container.querySelector('[data-code-diff-toggle="assistant-1"]')).not.toBeNull();
  });

  it('marks a persisted revision whose playback failed', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [{
      id: 'assistant-1',
      role: 'assistant',
      content: '无法播放',
      code: 's("sd")',
      revisionId: 'rev-1',
      timestamp: 1,
    }];
    const revisions: CodeRevision[] = [{
      id: 'rev-1',
      beforeCode: 's("bd")',
      afterCode: 's("sd")',
      playbackStatus: 'failed',
      createdAt: 1,
    }];
    const { container, root } = renderConversationView(messages, vi.fn(), false, revisions);
    roots.push(root);

    expect(container.textContent).toContain('Code updated · playback failed');
  });

  it('keeps the full-code viewer for legacy assistant messages', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [{
      id: 'assistant-legacy',
      role: 'assistant',
      content: '旧回复',
      code: 's("bd")',
      timestamp: 1,
    }];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    expect(container.textContent).toContain('Strudel code');
    expect(container.textContent).not.toContain('View changes');
  });
});

describe('ConversationView mobile interactions', () => {
  const roots: Root[] = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('prevents text selection and the native callout on mobile rollback bubbles', () => {
    setMobileViewport(true);
    const message: ChatMessage = {
      id: 'user-1',
      role: 'user',
      content: '来点动感音乐',
      timestamp: 1,
    };
    const { container, root } = renderConversationView([message]);
    roots.push(root);

    const bubble = container.querySelector<HTMLElement>('[data-rollback-bubble="user-1"]');
    expect(bubble).not.toBeNull();
    expect(bubble?.classList.contains('mobile-rollback-bubble-no-select')).toBe(true);
    expect(bubble?.style.userSelect).toBe('none');

    const contextMenuEvent = new Event('contextmenu', { bubbles: true, cancelable: true });
    bubble?.dispatchEvent(contextMenuEvent);

    expect(contextMenuEvent.defaultPrevented).toBe(true);
  });

  it('keeps the mobile rollback button disabled until a long press completes', () => {
    vi.useFakeTimers();
    setMobileViewport(true);
    const onRollback = vi.fn();
    const message: ChatMessage = {
      id: 'user-1',
      role: 'user',
      content: '来点动感音乐',
      timestamp: 1,
    };
    const { container, root } = renderConversationView([message], onRollback);
    roots.push(root);

    const bubble = container.querySelector<HTMLElement>('[data-rollback-bubble="user-1"]');
    const button = container.querySelector<HTMLButtonElement>('button[title="Roll back to here"]');
    expect(button?.disabled).toBe(true);

    act(() => {
      button?.click();
    });
    expect(onRollback).not.toHaveBeenCalled();

    act(() => {
      bubble?.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(500);
    });

    expect(button?.disabled).toBe(false);

    act(() => {
      button?.click();
    });
    expect(onRollback).toHaveBeenCalledWith('user-1');
  });

  it('cancels the previous pending long press when another touch starts', () => {
    vi.useFakeTimers();
    setMobileViewport(true);
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: '第一条',
        timestamp: 1,
      },
      {
        id: 'user-2',
        role: 'user',
        content: '第二条',
        timestamp: 2,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const firstBubble = container.querySelector<HTMLElement>('[data-rollback-bubble="user-1"]');
    const secondBubble = container.querySelector<HTMLElement>('[data-rollback-bubble="user-2"]');
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button[title="Roll back to here"]'));

    act(() => {
      firstBubble?.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }));
      secondBubble?.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }));
      secondBubble?.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(500);
    });

    expect(buttons.every((button) => button.disabled)).toBe(true);
  });
});

describe('ConversationView chat streaming', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders the live status label in the same light gray as its icon', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView([], vi.fn(), true);
    roots.push(root);

    const statusLabel = container.querySelector<HTMLElement>('[data-live-reply-heading] [role="status"]');

    expect(statusLabel?.textContent).toBe('Thinking…');
    expect(statusLabel?.classList.contains('text-text-muted')).toBe(true);
    expect(container.querySelector('[data-live-reply-heading] .agent-stage-indicator')?.classList.contains('text-text-muted')).toBe(true);
  });

  it('hides retry/branch actions on a greeting bubble but keeps them on a normal assistant message', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'greeting-1',
        role: 'assistant',
        content: '嗨，我在这儿。',
        timestamp: 1,
        isGreeting: true,
      },
      {
        id: 'u1',
        role: 'user',
        content: '来段鼓点',
        timestamp: 2,
      },
      {
        id: 'a1',
        role: 'assistant',
        content: '已经加上了。',
        timestamp: 3,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const retryButtons = container.querySelectorAll('button[title="Retry"]');
    const branchButtons = container.querySelectorAll('button[title="Create branch conversation"]');

    expect(retryButtons).toHaveLength(1);
    expect(branchButtons).toHaveLength(1);
  });

  it('restores the report icon color on click and keeps it restored after closing the dialog', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView([
      { id: 'u1', role: 'user', content: 'Make a drum loop', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: 'Network error', timestamp: 2, failure: { kind: 'agent', at: 2 } },
    ]);
    roots.push(root);

    const reportButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('issueReport')}"]`)!;
    expect(reportButton.classList.contains('text-error')).toBe(true);
    act(() => reportButton.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(reportButton.classList.contains('text-icon-idle')).toBe(true);

    const cancelButton = [...dialog!.querySelectorAll('button')].find(button => button.textContent === t('cancel'))!;
    act(() => cancelButton.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(reportButton.classList.contains('text-icon-idle')).toBe(true);
  });

  it('shows retry/branch only on the final assistant message of a turn, not on intermediate narration', () => {
    setMobileViewport(false);
    // One turn where the model narrates mid-loop (an intermediate assistant
    // bubble), then commits a final answer. Progress messages interleave, so the
    // two assistant texts never merge. Retry/branch are turn-level actions —
    // they must appear once, on the final message only.
    const messages: ChatMessage[] = [
      { id: 'u1', role: 'user', content: '好', timestamp: 1 },
      { id: 'p1', role: 'progress', content: 'setCode(...)', timestamp: 2, progressKind: 'tool_call' },
      { id: 'a1', role: 'assistant', content: '代码各层之间漏了逗号。修正一下。', timestamp: 3 },
      { id: 'p2', role: 'progress', content: '准备播放...', timestamp: 4, progressKind: 'commit' },
      { id: 'a2', role: 'assistant', content: '把橘色光芒转译成了温暖的 ambient。', timestamp: 5, code: 'setcps(0.5)' },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const retryButtons = container.querySelectorAll('button[title="Retry"]');
    const branchButtons = container.querySelectorAll('button[title="Create branch conversation"]');

    expect(retryButtons).toHaveLength(1);
    expect(branchButtons).toHaveLength(1);
  });

  it('hides retry/branch while the final assistant message is still loading', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      { id: 'u1', role: 'user', content: '写一段 indie folk', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: '基础语法没问题。现在逐步加回特性。', timestamp: 2 },
      { id: 'p1', role: 'progress', content: 'mask 的 setCode 成功了。现在 validate。', timestamp: 3, progressKind: 'thinking' },
    ];
    const { container, root } = renderConversationView(messages, vi.fn(), true);
    roots.push(root);

    expect(container.querySelectorAll('button[title="Retry"]')).toHaveLength(0);
    expect(container.querySelectorAll('button[title="Create branch conversation"]')).toHaveLength(0);
  });

  it('renders assistant markdown without exposing formatting markers', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '我是 **chay**，可以写 `lo-fi`。\n\n接下来可以：\n- 加一点 swing\n- 铺柔和钢琴',
        timestamp: 1,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    expect(container.textContent).toContain('我是 chay，可以写 lo-fi。');
    expect(container.textContent).not.toContain('**chay**');
    expect(container.querySelector('strong')?.textContent).toBe('chay');
    expect(container.querySelector('code')?.textContent).toBe('lo-fi');
    expect(container.querySelectorAll('li')).toHaveLength(2);
  });

  it('highlights chord and root progressions in the action summary and combines repeated opening plans', () => {
    setMobileViewport(false);
    const first = '我会先拟一遍整首曲子的走向，让追光的情绪一步步往上走。';
    const latest = '我会先把整首曲子的走向铺出来，让你听见光怎么一点点亮起来。';
    const plan = (id: string, title: string): ChatMessage => ({
      id, role: 'progress', content: title, timestamp: 2, routerProgress: { kind: 'plan', title },
    });
    const messages: ChatMessage[] = [
      { id: 'user', role: 'user', content: '写一首追光的曲子', timestamp: 1 },
      plan('opening-plan', first),
      plan('session-plan', latest),
      plan('sound-plan', '我会去找几种能托住黄昏感的音色。'),
      {
        id: 'strategy', role: 'progress', content: '构思', timestamp: 3,
        routerProgress: {
          kind: 'strategy', title: '构思', detail: '调性定在 D 大调。',
          summary: '和弦走 Dadd9–Em7–Gadd9–Aadd9，根音 D→E→G→A。TR-909（鼓机）伴奏，接着演奏 C4–E♭4。',
        },
      },
      { id: 'answer', role: 'assistant', content: '编曲好了。', timestamp: 4 },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);
    act(() => container.querySelector<HTMLButtonElement>('[data-action-process-toggle="opening-plan"]')!.click());
    expect(container.textContent).not.toContain(first);
    expect(container.textContent).toContain(latest);
    expect(container.textContent).toContain('托住黄昏感的音色');
    const summary = container.querySelector('[data-router-progress-summary]')!;
    expect(Array.from(summary.querySelectorAll('[data-music-token="harmony"]'), item => item.textContent))
      .toEqual(['Dadd9–Em7–Gadd9–Aadd9', 'D→E→G→A']);
    expect(Array.from(summary.querySelectorAll('[data-music-token="pitch"]'), item => item.textContent))
      .toEqual(['C4', 'E♭4']);
    expect(Array.from(summary.querySelectorAll('[data-music-token="sample"]'), item => item.textContent))
      .toEqual(['TR-909']);
  });

  it('leaves sample names that are ordinary words unmarked in prose', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [{
      id: 'prose', role: 'assistant', timestamp: 1,
      content: '钢琴 piano comping、低音提琴 walking bass，一点 square wave；换成 `bass`、bass:2 和 arpy，鼓用 bd。',
    }];
    const { container, root } = renderConversationView(messages);
    roots.push(root);
    expect(Array.from(container.querySelectorAll('[data-music-token="sample"]'), item => item.textContent))
      .toEqual(['bass', 'bass:2', 'arpy', 'bd']);
  });

  it('renders aligned Chinese GFM tables with formatted and escaped cell content', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [{
      id: 'table-message',
      role: 'assistant',
      content: [
        '| 项目 | 内容 | 数值 |',
        '| :--- | :---: | ---: |',
        '| 调号 | 一个升号 | **G 大调** |',
        '| 说明 | A \\| B | `60` |',
      ].join('\n'),
      timestamp: 1,
    }];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const table = container.querySelector<HTMLTableElement>('[data-markdown-text] table');
    expect(table).not.toBeNull();
    expect(table?.querySelectorAll('thead th')).toHaveLength(3);
    expect(table?.querySelector<HTMLTableCellElement>('thead th')?.style.textAlign).toBe('left');
    expect(table?.querySelectorAll<HTMLTableCellElement>('thead th')[1].style.textAlign).toBe('center');
    expect(table?.querySelectorAll<HTMLTableCellElement>('tbody td')[2].style.textAlign).toBe('right');
    expect(table?.textContent).toContain('A | B');
    expect(table?.querySelector('strong')?.textContent).toBe('G 大调');
    expect(table?.querySelector('code')?.textContent).toBe('60');
    expect(table?.parentElement?.className).toContain('overflow-x-auto');
  });

  it('updates streamed tables and code fences as more Markdown arrives', () => {
    setMobileViewport(false);
    const partialMessage: ChatMessage = {
      id: 'streaming-markdown',
      role: 'assistant',
      content: '| 项目 | 内容 |\n| --- | --- |',
      timestamp: 1,
    };
    const { container, root, render } = renderConversationView([partialMessage]);
    roots.push(root);

    expect(container.querySelectorAll('[data-markdown-text] thead th')).toHaveLength(2);
    expect(container.querySelector('[data-markdown-text] tbody tr')).toBeNull();

    render({}, [{
      ...partialMessage,
      content: '| 项目 | 内容 |\n| --- | --- |\n| 拍号 | 6/8 |\n\n```ts\nconst bars = 16',
    }]);
    expect(container.querySelector('[data-markdown-text] tbody td')?.textContent).toBe('拍号');
    expect(container.querySelector('[data-markdown-text] pre code')?.textContent?.trim()).toBe('const bars = 16');

    render({}, [{
      ...partialMessage,
      content: '| 项目 | 内容 |\n| --- | --- |\n| 拍号 | 6/8 |\n\n```ts\nconst bars = 16\n```',
    }]);
    expect(container.querySelector('[data-markdown-text] pre code')?.textContent?.trim()).toBe('const bars = 16');
  });

  it('renders common GFM inline features safely', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [{
      id: 'gfm-message',
      role: 'assistant',
      content: [
        '~~旧标记~~ [参考链接][docs] https://example.com',
        '多行文本第一行',
        '多行文本第二行',
        '',
        '- [x] 已完成',
        '- [ ] 待处理',
        '  - 嵌套任务说明',
        '',
        '![乐谱替代文字](https://example.com/score.png)',
        '',
        '原始标签 <script>alert(1)</script>',
        '',
        '[docs]: https://example.com/docs',
      ].join('\n'),
      timestamp: 1,
    }];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    expect(container.querySelector('del')?.textContent).toBe('旧标记');
    expect(container.querySelectorAll('[data-markdown-text] input[type="checkbox"]')).toHaveLength(2);
    expect(container.querySelectorAll<HTMLInputElement>('[data-markdown-text] input[type="checkbox"]')[0].checked).toBe(true);
    expect(container.querySelectorAll<HTMLInputElement>('[data-markdown-text] input[type="checkbox"]')[1].checked).toBe(false);
    expect(container.querySelector('[data-markdown-text] ul')?.className).toContain('list-none');
    expect(container.querySelector('[data-markdown-text] li ul')).not.toBeNull();
    expect(container.querySelector('[data-markdown-text] br')).not.toBeNull();
    expect(container.querySelector('[data-markdown-text] a[href="https://example.com/docs"]')?.textContent).toBe('参考链接');
    expect(container.querySelector('[data-markdown-text] a[href="https://example.com"]')).not.toBeNull();
    expect(container.querySelector('[data-markdown-text] img')).toBeNull();
    expect(container.textContent).toContain('乐谱替代文字');
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
  });

  it.each([false, true])('hides local scratch WAV links and keeps external audio references (mobile %s)', mobile => {
    setMobileViewport(mobile);
    const { container, root } = renderConversationView([{
      id: 'song', role: 'assistant', timestamp: 1,
      content: [
        '写好了，取名 **《檐下迟书》**。',
        '[试听《檐下迟书》](../audio-M9vx42/song.wav)',
        '[Preview](http://127.0.0.1:5173/audio-M9vx42/song.wav)',
        '[参考录音](https://example.com/audio-M9vx42/song.wav)',
      ].join('\n\n'),
    }]);
    roots.push(root);
    expect(container.textContent).toContain('《檐下迟书》');
    expect(container.textContent).not.toContain('试听');
    expect(container.textContent).not.toContain('Preview');
    expect(container.querySelectorAll('[data-markdown-text] a')).toHaveLength(1);
    expect(container.querySelector('[data-markdown-text] a')?.textContent).toBe('参考录音');
  });

  it('sets the options aside while a hand edit is showing, and brings them back when it is undone', () => {
    setMobileViewport(false);
    vi.useFakeTimers();
    try {
      const take = 's("bd")';
      const messages: ChatMessage[] = [{
        id: 'choice-checkpoint', role: 'assistant', inputMode: 'choice', code: take, timestamp: 1,
        content: [
          '加了一层轻轻的合唱，压迫里透出一点悲悯。',
          '',
          '1. 加定音鼓，让低音处出现心跳一样的心跳',
          '2. 让合唱在最后两个和弦处稍微走近、变亮一点',
          '',
          '想让我先往哪个方向推，还是你心里已经有画面了？',
        ].join('\n'),
      }];
      const onSelectChoice = vi.fn();
      const { container, root, render } = renderConversationView(
        messages, vi.fn(), false, undefined, { onSelectChoice, draftCode: take },
      );
      roots.push(root);
      const options = () => container.querySelectorAll('[data-chat-choice-options] button').length;
      expect(options()).toBe(2);

      render({ onSelectChoice, draftCode: 's("bd*2")' });
      act(() => { vi.advanceTimersByTime(500); });
      expect(container.querySelector('[data-code-diff-variant="draft"]')).not.toBeNull();
      expect(options()).toBe(0);

      render({ onSelectChoice, draftCode: take });
      act(() => { vi.advanceTimersByTime(500); });
      expect(container.querySelector('[data-code-diff-variant="draft"]')).toBeNull();
      expect(options()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a saved hand edit in the reading as its widget, not a reply', () => {
    setMobileViewport(false);
    const take = 's("bd")';
    const edited = 's("bd*2")';
    const messages: ChatMessage[] = [
      { id: 'reply-0', role: 'assistant', content: '加了鼓。', code: take, revisionId: 'rev-0', timestamp: 1 },
      { id: 'edit-1', role: 'assistant', content: t('manualEditReceipt'), code: edited, revisionId: 'rev-edit', manualEdit: true, timestamp: 2 },
      { id: 'user-2', role: 'user', content: '加贝斯', timestamp: 3 },
    ];
    const revisions: CodeRevision[] = [
      { id: 'rev-0', beforeCode: '', afterCode: take, playbackStatus: 'played', createdAt: 1 },
      { id: 'rev-edit', beforeCode: take, afterCode: edited, playbackStatus: 'not_attempted', createdAt: 2 },
    ];
    const { container, root } = renderConversationView(messages, vi.fn(), false, revisions, { draftCode: edited });
    roots.push(root);

    const saved = container.querySelector('[data-message-id="edit-1"]');
    expect(saved?.querySelector('[data-code-diff-variant="draft"]')).not.toBeNull();
    expect(saved?.textContent).not.toContain(t('manualEditReceipt'));
  });

  it('turns a note in a reply into a key that sounds it on the reply\'s version', () => {
    setMobileViewport(false);
    const code = 'note("f#4 a4").s("gm_flute")';
    const messages: ChatMessage[] = [
      { id: 'assistant-1', role: 'assistant', content: '旋律最后停在 F#4。', code, timestamp: 1 },
    ];
    const onPlayNote = vi.fn();
    const { container, root } = renderConversationView(messages, vi.fn(), false, undefined, { onPlayNote });
    roots.push(root);

    const key = container.querySelector<HTMLButtonElement>('[data-message-id="assistant-1"] [data-music-note]');
    expect(key?.textContent).toBe('F#4');
    expect(key?.querySelector('kbd.chat-suggestion-key-cap')).not.toBeNull();
    act(() => key?.click());
    expect(onPlayNote).toHaveBeenCalledWith(code, 'F#4');
  });

  it('plays tagged notes and instruments on the layer the reply names, showing only the label', () => {
    setMobileViewport(false);
    const code = 'stack(\n/* @layer chords */\nnote("b4 c5").s("gm_epiano1"),\n/* @layer piano */\nnote("c#3").s("gm_piano")\n)';
    const messages: ChatMessage[] = [
      { id: 'assistant-1', role: 'assistant', content: '{钢琴@piano}的 {C#3@piano} 留着，{B4@chords} 和 {C5@chords} 不再相撞。', code, timestamp: 1 },
    ];
    const onPlayNote = vi.fn();
    const onPlaySound = vi.fn();
    const { container, root } = renderConversationView(messages, vi.fn(), false, undefined, { onPlayNote, onPlaySound });
    roots.push(root);

    const reply = container.querySelector('[data-message-id="assistant-1"]');
    expect(reply?.textContent).not.toContain('@');
    const note = reply?.querySelector<HTMLButtonElement>('[data-music-note="B4"]');
    expect(note?.getAttribute('data-music-layer')).toBe('chords');
    act(() => note?.click());
    expect(onPlayNote).toHaveBeenCalledWith(code, 'B4', 'chords');

    const instrument = reply?.querySelector<HTMLButtonElement>('[data-music-token="sound"][data-music-layer="piano"]');
    expect(instrument?.textContent).toBe('钢琴');
    act(() => instrument?.click());
    expect(onPlaySound).toHaveBeenCalledWith(code, 'piano');
  });

  it.each([false, true])('auditions a candidate in the reply without a score (mobile: %s)', async mobile => {
    setMobileViewport(mobile);
    const id = 'ab'.repeat(32);
    const sound = { sound: 'oh', variant: 2, playback: 's("oh:2")' };
    vi.mocked(findCandidateSound).mockImplementation(async ref => ref === id ? sound : undefined);
    const onPlayCandidateSound = vi.fn();
    const onPlaySound = vi.fn();
    const onSelectChoice = vi.fn();
    const onSeekBar = vi.fn();
    const { container, root } = renderConversationView([{
      id: 'assistant-1', role: 'assistant', content: `试试 **{短尾开镲@sample:${id}}**，还有 {柔和沙锤@sample:missing}。`, timestamp: 1,
    }], vi.fn(), false, undefined, { onPlayCandidateSound, onPlaySound, onSeekBar, onSelectChoice });
    roots.push(root);
    await act(async () => {});

    const key = container.querySelector<HTMLButtonElement>(`button[data-music-candidate="${id}"]`);
    expect(key?.textContent).toBe('短尾开镲');
    expect(container.textContent).toContain('柔和沙锤');
    expect(container.textContent).not.toContain('@sample:');
    expect(container.querySelector('button[data-music-candidate="missing"]')).toBeNull();
    act(() => key?.click());
    expect(onPlayCandidateSound).toHaveBeenCalledOnce();
    expect(onPlayCandidateSound).toHaveBeenCalledWith(sound);
    expect(onPlaySound).not.toHaveBeenCalled();
    expect(onSelectChoice).not.toHaveBeenCalled();
    expect(onSeekBar).not.toHaveBeenCalled();
  });

  it('shows the time of a bar an option names, as text', () => {
    setMobileViewport(false);
    // 16 bars at 0.5 cps: a bar is two seconds.
    const code = 'setcps(0.5)\nnote("<c d e f g a b c c d e f g a b c>")';
    const messages: ChatMessage[] = [{
      id: 'choice-checkpoint', role: 'assistant', inputMode: 'choice', code, timestamp: 1,
      content: [
        '加了一层轻轻的合唱，压迫里透出一点悲悯。',
        '',
        '1. 在第九小节加定音鼓，让低音处出现心跳一样的心跳',
        '2. 让合唱在最后两个和弦处稍微走近、变亮一点',
        '',
        '想让我先往哪个方向推，还是你心里已经有画面了？',
      ].join('\n'),
    }];
    const { container, root } = renderConversationView(
      messages, vi.fn(), false, undefined, { onSelectChoice: vi.fn(), onSeekBar: vi.fn(), draftCode: code },
    );
    roots.push(root);
    const first = container.querySelector('[data-chat-choice-options] button')!;
    expect(first.querySelector('[data-bar-time]')?.textContent).toBe('(00:16)');
    expect(first.querySelector('kbd, [data-bar-time-key]')).toBeNull();
  });

  it('turns named chords into keys that sound them, but not a line of bare roots', () => {
    setMobileViewport(false);
    const code = 'note("<[e3,g#3,b3]>").s("gm_epiano1")';
    const messages: ChatMessage[] = [{
      id: 'assistant-1', role: 'assistant', code, timestamp: 1,
      content: '电钢的 E、F#、G、A 四个和弦往上走，副歌换成 Dadd9–Em7，贝斯根音 D→E→G→A。',
    }];
    const onPlayChord = vi.fn();
    const { container, root } = renderConversationView(messages, vi.fn(), false, undefined, { onPlayChord });
    roots.push(root);

    const keys = [...container.querySelectorAll<HTMLButtonElement>('[data-music-chord]')];
    expect(keys.map(key => key.textContent)).toEqual(['E', 'F#', 'G', 'A', 'Dadd9', 'Em7']);
    act(() => keys[4].click());
    expect(onPlayChord).toHaveBeenCalledWith(code, 'Dadd9');
  });

  it('shows three dots on a key while its sound loads', async () => {
    setMobileViewport(false);
    vi.useFakeTimers();
    try {
      const code = 'note("f#4 a4").s("gm_flute")';
      const messages: ChatMessage[] = [
        { id: 'assistant-1', role: 'assistant', content: '旋律最后停在 F#4。', code, timestamp: 1 },
      ];
      let finish!: () => void;
      const onPlayNote = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
      const { container, root } = renderConversationView(messages, vi.fn(), false, undefined, { onPlayNote });
      roots.push(root);

      const key = container.querySelector<HTMLButtonElement>('[data-music-note]')!;
      act(() => key.click());
      act(() => { vi.advanceTimersByTime(200); });
      expect(key.getAttribute('data-pending')).toBe('true');
      expect(key.querySelectorAll('.reply-key-dots > span')).toHaveLength(3);

      await act(async () => { finish(); await Promise.resolve(); await Promise.resolve(); });
      expect(key.hasAttribute('data-pending')).toBe(false);
      expect(key.querySelector('.reply-key-dots')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows checkpoint options under the reply and keeps only the selected user reply', async () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [{
      id: 'choice-checkpoint',
      role: 'assistant',
      inputMode: 'choice',
      content: [
        '加了一层轻轻的合唱，压迫里透出一点悲悯。',
        '',
        '1. 加定音鼓，让低音处出现心跳一样的心跳',
        '2. 让合唱在最后两个和弦处稍微走近、变亮一点',
        '',
        '想让我先往哪个方向推，还是你心里已经有画面了？',
      ].join('\n'),
      timestamp: 1,
    }];
    const onSelectChoice = vi.fn().mockRejectedValueOnce(new Error('Session changed')).mockResolvedValue(undefined);
    const { container, root, render } = renderConversationView(messages, vi.fn(), false, undefined, { onSelectChoice });
    roots.push(root);

    const rendered = container.querySelector('[data-markdown-text]');
    expect(rendered?.textContent).toContain('加了一层轻轻的合唱');
    expect(rendered?.textContent).toContain('想让我先往哪个方向推');
    expect(rendered?.textContent).not.toContain('加定音鼓');
    expect(rendered?.querySelector('ol')).toBeNull();
    expect(container.querySelector('details')).toBeNull();

    const choices = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-chat-choice-options] button'));
    expect(choices).toHaveLength(2);
    expect(choices[0].closest('[data-message-id="choice-checkpoint"]')).not.toBeNull();
    vi.useFakeTimers();
    try {
      act(() => { choices[0].click(); choices[1].click(); });
      expect(choices[1].getAttribute('aria-hidden')).toBe('true');
      expect(onSelectChoice).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(onSelectChoice).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[role="alert"]')?.textContent).toBe('Request failed. Please try again.');
      expect(container.querySelector('[role="alert"]')?.textContent).not.toContain('Session changed');
      expect(choices[1].disabled).toBe(false);

      act(() => choices[1].click());
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(onSelectChoice).toHaveBeenLastCalledWith('让合唱在最后两个和弦处稍微走近、变亮一点');
      render({ onSelectChoice }, [...messages, {
        id: 'answer', role: 'user', content: '让合唱在最后两个和弦处稍微走近、变亮一点', selectedChoice: true, timestamp: 2,
      }]);
      expect(container.querySelector('[data-chat-choice-options]')).toBeNull();
      expect(container.querySelector('details')).toBeNull();
      expect(container.querySelector('[data-selected-choice]')?.textContent).toContain('让合唱在最后两个和弦处稍微走近、变亮一点');
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders an explicit choice invitation as existing option buttons for a saved normal reply', () => {
    setMobileViewport(true);
    const reply: ChatMessage = {
      id: 'old-choice', role: 'assistant', inputMode: 'normal', timestamp: 2,
      content: '可以从这两处入手：\n\n1. **换成 808**\n2. 只换踩镲\n\n你选一个，我再往下走。',
    };
    const onSelectChoice = vi.fn();
    const { container, root, render } = renderConversationView([reply], vi.fn(), false, undefined, { onSelectChoice });
    roots.push(root);
    const options = container.querySelectorAll<HTMLButtonElement>('[data-chat-choice-options] button');
    expect(Array.from(options, button => button.textContent)).toEqual(['换成 808', '只换踩镲']);
    act(() => options[1].click());
    expect(onSelectChoice).toHaveBeenCalledWith('只换踩镲');

    render({ onSelectChoice }, [{ ...reply, content: '我改了两处：\n\n1. 收紧底鼓\n2. 降低贝斯\n\n你觉得这版怎么样？' }]);
    expect(container.querySelector('[data-chat-choice-options]')).toBeNull();
    expect(container.querySelector('[data-markdown-text] ol li')?.textContent).toBe('收紧底鼓');
  });

  it('keeps footnote targets unique across separate assistant messages', () => {
    setMobileViewport(false);
    const footnote = '引用[^source]。\n\n[^source]: 参考说明';
    const messages: ChatMessage[] = [
      { id: 'first-footnote', role: 'assistant', content: footnote, timestamp: 1 },
      { id: 'second-footnote', role: 'assistant', content: footnote, timestamp: 2 },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const markdownRoots = Array.from(container.querySelectorAll<HTMLElement>('[data-markdown-text]'));
    const references = markdownRoots.map((markdownRoot) => markdownRoot.querySelector<HTMLAnchorElement>('sup a'));
    const footnoteLabels = markdownRoots.map((markdownRoot) => markdownRoot.querySelector<HTMLElement>('section h2[id]'));
    expect(references).toHaveLength(2);
    expect(footnoteLabels.every((label) => label?.id.startsWith('oddenova-'))).toBe(true);
    expect(footnoteLabels[0]?.id).not.toBe(footnoteLabels[1]?.id);
    expect(references[0]?.getAttribute('href')).not.toBe(references[1]?.getAttribute('href'));
    for (const [index, reference] of references.entries()) {
      expect(reference?.id).toBeTruthy();
      expect(reference?.getAttribute('aria-describedby')).toBe(footnoteLabels[index]?.id);
      const note = markdownRoots[index].querySelector(reference!.getAttribute('href')!);
      const backLink = note?.querySelector('a');
      expect(backLink?.getAttribute('href')).toBe(`#${reference!.id}`);
      expect(backLink?.getAttribute('aria-label')).toBeTruthy();
    }
  });

  it('renders inline code with neutral message text instead of blue accent text', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '错误提示 `RolandTR808_noise` 状态在 `stack()` 内泄漏。',
        timestamp: 1,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const inlineCode = container.querySelector('code');
    expect(inlineCode?.className).toContain('text-text-secondary');
    expect(inlineCode?.className).not.toContain('B9D7FF');
  });

  it('renders streaming reasoning as markdown inside the live reasoning window', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        role: 'user',
        content: '写一段 lo-fi',
        timestamp: 1,
      },
      {
        id: 'r1',
        role: 'progress',
        content: '# 编曲思路\n先定 **BPM**，再选 `gm_electric_bass_finger`。\n- 鼓要轻\n- 贝斯要暖',
        timestamp: 2,
        progressKind: 'reasoning',
      },
    ];
    const { container, root } = renderConversationView(messages, vi.fn(), true);
    roots.push(root);

    // Markdown is rendered: markers disappear, elements appear.
    expect(container.textContent).not.toContain('**BPM**');
    expect(container.querySelector('strong')?.textContent).toBe('BPM');
    expect(container.querySelector('[data-markdown-text] code')?.textContent).toBe(
      'gm_electric_bass_finger',
    );
    expect(container.querySelectorAll('[data-markdown-text] li')).toHaveLength(2);

    // Headings stay gray in the muted tone — no bright text-text-primary.
    const heading = container.querySelector<HTMLElement>('[data-markdown-text] h1');
    expect(heading).not.toBeUndefined();
    expect(heading?.textContent).toBe('编曲思路');
    expect(heading?.className).toContain('font-semibold');
    expect(heading?.className).not.toContain('text-text-primary');

    const toggle = container.querySelector<HTMLButtonElement>('[data-live-reasoning-toggle]');
    const label = toggle?.querySelector<HTMLElement>('[data-live-reasoning-label]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(label).not.toBeNull();

    act(() => label?.click());

    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-markdown-text]')).toBeNull();
  });

  it('renders a table while reasoning streams and after it is collapsed on completion', () => {
    setMobileViewport(false);
    const user: ChatMessage = { id: 'u1', role: 'user', content: '识别乐谱', timestamp: 1 };
    const reasoning: ChatMessage = {
      id: 'r1',
      role: 'progress',
      progressKind: 'reasoning',
      content: '| 项目 | 内容 |\n| --- | --- |\n| 调号 | 一个升号 |',
      timestamp: 2,
    };
    const preparing: ChatMessage = {
      id: 'p1',
      role: 'progress',
      progressKind: 'tool_call',
      toolName: 'setCode',
      content: '',
      timestamp: 3,
    };
    const { container, root, render } = renderConversationView([user, reasoning], vi.fn(), true);
    roots.push(root);

    expect(container.querySelector('[data-markdown-text] table')?.textContent).toContain('一个升号');

    render({ isLoading: false }, [user, reasoning, preparing]);
    const header = container.querySelector<HTMLButtonElement>('[data-reasoning-header="r1"]');
    expect(header).not.toBeNull();
    act(() => header!.click());
    expect(container.querySelector('[data-markdown-text] table')?.textContent).toContain('一个升号');
  });

  it('uses the dedicated divider-to-body gap for a collapsed process group', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'thinking-1',
        role: 'progress',
        content: '正在整理编曲思路',
        timestamp: 1,
        progressKind: 'thinking',
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: '正文回复',
        timestamp: 2,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const processGroup = container.querySelector<HTMLElement>(
      '[style*="spacing-action-divider-to-body"]',
    );
    expect(processGroup?.style.marginBlockEnd).toBe(
      'var(--spacing-action-divider-to-body)',
    );
    expect(container.querySelector('.text-text-primary.pt-0')).not.toBeNull();
  });

  it('uses one dedicated gap between every expanded process content block', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'thinking-1',
        role: 'progress',
        content: '第一段总结',
        timestamp: 1,
        progressKind: 'thinking',
      },
      {
        id: 'thinking-2',
        role: 'progress',
        content: '第二段总结',
        timestamp: 2,
        progressKind: 'thinking',
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: '正文回复',
        timestamp: 3,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-action-process-toggle]')?.click();
    });

    const expandedBlocks = Array.from(
      container.querySelectorAll<HTMLElement>(
        '[style*="spacing-action-expanded-content-gap"]',
      ),
    );
    expect(expandedBlocks).toHaveLength(2);
    for (const block of expandedBlocks) {
      expect(block.style.marginBlockEnd).toBe(
        'var(--spacing-action-expanded-content-gap)',
      );
    }
  });

  it('keeps streaming reasoning text constrained and wrappable inside the chat width', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        role: 'user',
        content: '来点好听的',
        timestamp: 1,
      },
      {
        id: 'r1',
        role: 'progress',
        content: '实际上我觉得这个由子的和弦进行用 scale 不太好直接表达 abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz',
        timestamp: 2,
        progressKind: 'reasoning',
      },
    ];
    const { container, root } = renderConversationView(messages, vi.fn(), true);
    roots.push(root);

    // The scroll container keeps the gray mono style and overflow constraints.
    const scrollBox = container.querySelector<HTMLElement>(
      '[data-markdown-text]',
    )?.parentElement;
    expect(scrollBox).not.toBeNull();
    expect(scrollBox?.className).toContain('text-text-reasoning');
    expect(scrollBox?.className).toContain('font-mono');
    expect(scrollBox?.className).toContain('break-words');
    expect(scrollBox?.className).toContain('overflow-x-hidden');
    expect(scrollBox?.className).toContain('overflow-y-auto');
  });

  it('follows streamed reasoning until the reader scrolls back, then offers a jump to the live end', () => {
    setMobileViewport(false);
    // happy-dom lays nothing out and never resizes, so the window's geometry,
    // and the observer that reports changes to it, are driven by hand here.
    const resize = stubResizeObserver();
    try {
      const reasoning: ChatMessage = {
        id: 'r1',
        role: 'progress',
        content: '一段很长的推理'.repeat(40),
        timestamp: 2,
        progressKind: 'reasoning',
      };
      const messages: ChatMessage[] = [
        { id: 'u1', role: 'user', content: '来点好听的', timestamp: 1 },
        reasoning,
      ];
      const { container, root, render } = renderConversationView(messages, vi.fn(), true);
      roots.push(root);

      const scrollBox = container.querySelector<HTMLElement>('[data-markdown-text]')?.parentElement;
      const content = container.querySelector<HTMLElement>('[data-markdown-text]');
      expect(scrollBox).not.toBeNull();
      expect(content).not.toBeNull();

      const WINDOW_HEIGHT = 300;
      let contentHeight = 200;
      stubRect(scrollBox!, () => ({ top: 0, bottom: WINDOW_HEIGHT }));
      stubRect(content!, () => ({
        top: -scrollBox!.scrollTop,
        bottom: contentHeight - scrollBox!.scrollTop,
      }));

      // Text that still fits inside the window: nothing below the fold.
      act(() => resize.fire());
      expect(container.querySelector('[data-reasoning-jump-latest]')).toBeNull();

      // It outgrows the window and the latest reasoning is revealed.
      contentHeight = 1200;
      act(() => resize.fire());
      expect(scrollBox!.scrollTop).toBe(900);
      expect(container.querySelector('[data-reasoning-jump-latest]')).toBeNull();

      // Where the reader put the window, and where more text finds it: the
      // stream does not drag it along.
      act(() => {
        scrollBox!.scrollTop = 100;
        scrollBox!.dispatchEvent(new Event('scroll'));
      });
      expect(container.querySelector('[data-reasoning-jump-latest]')).not.toBeNull();
      contentHeight = 1500;
      render(undefined, [messages[0], { ...reasoning, content: `${reasoning.content}继续推理` }]);
      act(() => resize.fire());
      expect(scrollBox!.scrollTop).toBe(100);

      act(() => container.querySelector<HTMLButtonElement>('[data-reasoning-jump-latest]')!.click());

      // The newest line comes to rest at the top of the window, with nearly the
      // whole window left open under it for what is written next.
      const lastLineFromTop = contentHeight - scrollBox!.scrollTop;
      expect(lastLineFromTop).toBeGreaterThan(0);
      expect(lastLineFromTop).toBeLessThan(40);
      expect(WINDOW_HEIGHT - lastLineFromTop).toBeGreaterThan(WINDOW_HEIGHT * 0.8);

      // Arrived at the live end, there is nothing left to jump to.
      expect(container.querySelector('[data-reasoning-jump-latest]')).toBeNull();
    } finally {
      resize.restore();
    }
  });

  it('opens each later reasoning window at its own beginning', () => {
    setMobileViewport(false);
    // Back-to-back reasoning: the iteration between them called only
    // `validate`, which puts nothing in the stream, so the run is unbroken and
    // the window is never unmounted between the two.
    const first: ChatMessage = {
      id: 'r1',
      role: 'progress',
      content: '第一轮推理'.repeat(40),
      timestamp: 2,
      progressKind: 'reasoning',
    };
    const second: ChatMessage = {
      id: 'r2',
      role: 'progress',
      content: '第二轮推理',
      timestamp: 3,
      progressKind: 'reasoning',
    };
    const messages: ChatMessage[] = [
      { id: 'u1', role: 'user', content: '来点好听的', timestamp: 1 },
      first,
    ];
    const { container, root, render } = renderConversationView(messages, vi.fn(), true);
    roots.push(root);

    const firstBox = container.querySelector<HTMLElement>('[data-markdown-text]')?.parentElement;
    expect(firstBox).not.toBeNull();
    act(() => { firstBox!.scrollTop = 420; });

    render(undefined, [...messages, second]);

    const secondBox = container.querySelector<HTMLElement>('[data-markdown-text]')?.parentElement;
    expect(secondBox).not.toBeNull();
    // A new window, not the previous one handed over mid-scroll.
    expect(secondBox).not.toBe(firstBox);
    expect(secondBox!.scrollTop).toBe(0);
    expect(secondBox!.textContent).toContain('第二轮推理');
  });

  /* The bug: while reasoning streamed, the reading outside the window could not
     be scrolled at all — every delta re-ran the scroll effect, and a takeover
     that had not yet cleared a fixed distance was read as "still following" and
     pinned straight back. A trackpad, which moves a few px per event, never got
     out of that hole. A gesture now hands the reading over on the first px that
     moves, and the takeover stands until the reader brings it back. */
  it('leaves the reading where a reader scrolls it while reasoning streams', () => {
    setMobileViewport(false);
    const reasoning: ChatMessage = {
      id: 'r1',
      role: 'progress',
      content: '一段推理',
      timestamp: 2,
      progressKind: 'reasoning',
    };
    const messages: ChatMessage[] = [
      { id: 'u1', role: 'user', content: '来点好听的', timestamp: 1 },
      reasoning,
    ];
    const { container, root, render } = renderConversationView(messages, vi.fn(), true);
    roots.push(root);

    // A window 300 tall over 1000 of reading. Set by hand: happy-dom lays
    // nothing out, so the anchor resolves to the bottom pin (700).
    const box = container.querySelector<HTMLElement>('.conversation-scroll')!;
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(box, 'scrollHeight', { configurable: true, writable: true, value: 1000 });
    box.scrollTo = ((options: { top: number }) => { box.scrollTop = options.top; }) as typeof box.scrollTo;

    const delta = (content: string) => {
      render(undefined, [messages[0], { ...reasoning, content }]);
    };
    delta('一段推理，继续');
    expect(box.scrollTop).toBe(700);
    // The turn-start glide arrives: from here on the reading is at rest, and
    // only the reader moves it.
    act(() => { box.dispatchEvent(new Event('scroll')); });

    // A short scroll up — shorter than the old distance test — with a wheel
    // behind it, which is what says a reader did this.
    act(() => {
      box.scrollTop = 660;
      box.dispatchEvent(new Event('wheel'));
      box.dispatchEvent(new Event('scroll'));
    });
    delta('一段推理，继续，再继续');
    expect(box.scrollTop).toBe(660);

    // And it keeps standing as the stream runs on.
    delta('一段推理，继续，再继续，还在继续');
    expect(box.scrollTop).toBe(660);

    // Back at the end of the reading, the stream has it again.
    act(() => {
      box.scrollTop = 700;
      box.dispatchEvent(new Event('scroll'));
    });
    Object.defineProperty(box, 'scrollHeight', { configurable: true, writable: true, value: 1100 });
    delta('一段推理，继续，再继续，还在继续，收尾');
    expect(box.scrollTop).toBe(800);
  });

  it('offers a jump to the latest output once the reader scrolls away mid-turn, and follows again after it', () => {
    setMobileViewport(false);
    const reasoning: ChatMessage = { id: 'r1', role: 'progress', content: '一段推理', timestamp: 2, progressKind: 'reasoning' };
    const messages: ChatMessage[] = [{ id: 'u1', role: 'user', content: '来点好听的', timestamp: 1 }, reasoning];
    const { container, root, render } = renderConversationView(messages, vi.fn(), true);
    roots.push(root);
    const box = container.querySelector<HTMLElement>('.conversation-scroll')!;
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(box, 'scrollHeight', { configurable: true, writable: true, value: 1000 });
    box.scrollTo = ((options: { top: number }) => { box.scrollTop = options.top; }) as typeof box.scrollTo;
    const delta = (content: string) => render(undefined, [messages[0], { ...reasoning, content }]);
    const jump = () => container.querySelector<HTMLButtonElement>('[data-conversation-jump-latest]');

    delta('一段推理，继续');
    act(() => { box.dispatchEvent(new Event('scroll')); });
    expect(jump()).toBeNull();

    // A small drift is not "the output moved on below": no button yet.
    act(() => { box.scrollTop = 660; box.dispatchEvent(new Event('wheel')); box.dispatchEvent(new Event('scroll')); });
    expect(jump()).toBeNull();

    // Scrolled well away while the stream runs on below.
    act(() => { box.scrollTop = 400; box.dispatchEvent(new Event('wheel')); box.dispatchEvent(new Event('scroll')); });
    delta('一段推理，继续，再继续');
    expect(box.scrollTop).toBe(400);
    expect(jump()).not.toBeNull();

    act(() => jump()!.click());
    expect(box.scrollTop).toBe(700);
    expect(jump()).toBeNull();
    act(() => { box.dispatchEvent(new Event('scroll')); });

    // Following again: new output keeps the view on the live end.
    Object.defineProperty(box, 'scrollHeight', { configurable: true, writable: true, value: 1100 });
    delta('一段推理，继续，再继续，收尾');
    expect(box.scrollTop).toBe(800);
  });

  it.each([998, 1000])('preserves manual outer scrolling at %ipx near the bottom while a turn is anchored above it', (scrollTop) => {
    setMobileViewport(false);
    const user: ChatMessage = { id: 'u1', role: 'user', content: '来点鼓', timestamp: 1 };
    const reasoning: ChatMessage = {
      id: 'r1', role: 'progress', content: '检查鼓点', progressKind: 'reasoning', timestamp: 2,
    };
    const { container, root, render } = renderConversationView([user]);
    roots.push(root);
    const box = container.querySelector<HTMLElement>('.conversation-scroll')!;
    const bubble = box.querySelector<HTMLElement>('[data-rollback-bubble="u1"]')!;
    Object.defineProperties(box, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, value: 1500 },
    });
    Object.defineProperties(bubble, {
      offsetParent: { configurable: true, value: box },
      offsetTop: { configurable: true, writable: true, value: 200 },
    });
    box.scrollTo = ((options: ScrollToOptions) => { box.scrollTop = options.top ?? 0; }) as typeof box.scrollTo;
    render({ isLoading: true }, [user, reasoning]);
    expect(box.scrollTop).toBe(200);
    const status = box.querySelector<HTMLElement>('[data-live-reply-heading]')!;
    stubRect(status, () => ({ top: 600 - box.scrollTop, bottom: 624 - box.scrollTop }));
    act(() => box.dispatchEvent(new Event('scroll')));

    act(() => {
      box.dispatchEvent(new Event('wheel'));
      box.scrollTop = scrollTop;
      box.dispatchEvent(new Event('scroll'));
    });
    render({ isLoading: true }, [user, { ...reasoning, content: '继续检查鼓点' }]);
    expect(box.scrollTop).toBe(scrollTop);
    render({ isLoading: true }, [user, { ...reasoning, content: '继续检查鼓点和贝斯' }]);
    expect(box.scrollTop).toBe(scrollTop);

    // Returning to the actual turn anchor still resumes automatic positioning.
    act(() => {
      box.scrollTop = 200;
      box.dispatchEvent(new Event('scroll'));
    });
    Object.defineProperty(bubble, 'offsetTop', { configurable: true, value: 250 });
    render({ isLoading: true }, [user, { ...reasoning, content: '检查完成' }]);
    expect(box.scrollTop).toBe(250);
  });

  it.each([350, 430, 900])('fits reasoning below progress at %ipx before considering a scroll', (reasoningTop) => {
    const resize = stubResizeObserver();
    try {
      setMobileViewport(false);
      const user: ChatMessage = { id: 'u1', role: 'user', content: '来点鼓', timestamp: 1 };
      const reasoning: ChatMessage = {
        id: 'r1', role: 'progress', content: '检查鼓点', progressKind: 'reasoning', timestamp: 2,
      };
      const { container, root, render } = renderConversationView([user]);
      roots.push(root);
      const box = container.querySelector<HTMLElement>('.conversation-scroll')!;
      const bubble = box.querySelector<HTMLElement>('[data-rollback-bubble="u1"]')!;
      Object.defineProperties(box, {
        clientHeight: { configurable: true, writable: true, value: 500 },
        scrollHeight: { configurable: true, value: 1500 },
      });
      Object.defineProperties(bubble, {
        offsetParent: { configurable: true, value: box },
        offsetTop: { configurable: true, value: 200 },
      });
      box.scrollTo = ((options: ScrollToOptions) => { box.scrollTop = options.top ?? 0; }) as typeof box.scrollTo;
      render({ isLoading: true }, [user, reasoning]);
      act(() => box.dispatchEvent(new Event('scroll')));
      const window = box.querySelector<HTMLElement>('[data-markdown-text]')!.parentElement!;
      const frame = window.parentElement!;
      // Model flex sizing: the window normally fills 600px, but must respect
      // the available-space cap. happy-dom does not calculate CSS layout.
      Object.defineProperties(window, {
        offsetParent: { configurable: true, value: box },
        offsetTop: { configurable: true, value: reasoningTop },
        offsetHeight: { configurable: true, get: () => Math.min(600, parseFloat(frame.style.maxHeight) || 600) },
      });
      render({ isLoading: true }, [user, { ...reasoning, content: '检查完成' }]);
      expect(frame.style.maxHeight).toBe(`${Math.max(160, 500 - (reasoningTop - 200) - 16)}px`);
      // Only a genuinely long prompt needs a scroll to reveal the minimum
      // readable window; ordinary progress rows must not move the user bubble.
      expect(box.scrollTop).toBe(Math.max(200, reasoningTop + 160 - 500 + 16));
      Object.defineProperty(box, 'clientHeight', { configurable: true, value: 450 });
      act(() => resize.fire());
      expect(frame.style.maxHeight).toBe(`${Math.max(160, 450 - (reasoningTop - 200) - 16)}px`);
      expect(box.scrollTop).toBe(Math.max(200, reasoningTop + 160 - 450 + 16));
      render({ isLoading: false }, [user, {
        id: 'a1', role: 'assistant', content: '好了', timestamp: 3,
      }]);
      expect(box.scrollTop).toBe(1050);
    } finally {
      resize.restore();
    }
  });

  it('settles reasoning layout changes before paint instead of animating through completion', () => {
    setMobileViewport(false);
    const user: ChatMessage = { id: 'u1', role: 'user', content: '来点鼓', timestamp: 1 };
    const reasoning: ChatMessage = {
      id: 'r1', role: 'progress', content: '检查鼓点', progressKind: 'reasoning', timestamp: 2,
    };
    const { container, root, render } = renderConversationView([user]);
    roots.push(root);
    const box = container.querySelector<HTMLElement>('.conversation-scroll')!;
    const bubble = box.querySelector<HTMLElement>('[data-rollback-bubble="u1"]')!;
    Object.defineProperties(box, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, value: 1500 },
    });
    Object.defineProperties(bubble, {
      offsetParent: { configurable: true, value: box },
      offsetTop: { configurable: true, value: 200 },
    });
    // Leave smooth scrolls in flight, as a browser does; do not mock them as
    // synchronous jumps or a second animation across completion goes unnoticed.
    const scrollTo = vi.fn();
    box.scrollTo = scrollTo;
    render({ isLoading: true }, [user, reasoning]);
    expect(scrollTo).toHaveBeenCalledWith({ top: 200, behavior: 'smooth' });

    const window = box.querySelector<HTMLElement>('[data-markdown-text]')!.parentElement!;
    Object.defineProperties(window, {
      offsetParent: { configurable: true, value: box },
      offsetTop: { configurable: true, value: 350 },
      offsetHeight: { configurable: true, value: 600 },
    });
    scrollTo.mockClear();
    render({ isLoading: true }, [user, { ...reasoning, content: '检查完毕' }]);
    expect(box.scrollTop).toBe(466);
    expect(scrollTo).not.toHaveBeenCalled();

    // The reasoning window disappears before loading ends (prepare playback).
    const preparing: ChatMessage = {
      id: 'p1', role: 'progress', content: '准备播放', progressKind: 'thinking', timestamp: 3,
    };
    render({ isLoading: true }, [user, reasoning, preparing]);
    expect(box.scrollTop).toBe(200);
    expect(scrollTo).not.toHaveBeenCalled();
    render({ isLoading: false }, [user, reasoning, preparing, {
      id: 'a1', role: 'assistant', content: '好了', timestamp: 4,
    }]);
    expect(box.scrollTop).toBe(1000);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('shows and expands only the current sample search summary while loading', () => {
    setMobileViewport(false);
    const user: ChatMessage = { id: 'u1', role: 'user', content: '做一段碎拍', timestamp: 1 };
    const search: ChatMessage = {
      id: 'search', role: 'progress', progressKind: 'tool_call', toolName: 'searchSamples',
      content: 'searchSamples({"queries":', timestamp: 2,
      sampleSearchSummary: [
        { query: 'Short kick', labels: ['Sharp attack'] },
        { query: 'Dry snare', labels: [] },
        { query: 'Fine hi-hats', labels: [] },
      ],
    };
    const { container, root, render } = renderConversationView([user, search], vi.fn(), true);
    roots.push(root);

    const summary = container.querySelector('[data-sample-search-summary]')!;
    expect(summary.textContent).toContain('Short kick');
    expect(summary.textContent).toContain('Sharp attack');
    expect(summary.textContent).not.toContain('Fine hi-hats');
    expect(container.textContent).not.toContain(search.content);
    const stageIcon = container.querySelector('[data-agent-stage-animation="search"] .agent-stage-morph');
    expect(stageIcon).not.toBeNull();
    act(() => summary.querySelector('button')!.click());
    expect(summary.textContent).toContain('Fine hi-hats');

    const nextSearch = { ...search, id: 'search-2' };
    render({}, [user, search, nextSearch]);
    expect(container.textContent).not.toContain('Fine hi-hats');

    const arrange = { ...search, id: 'arrange', toolName: 'setCode', content: 'Arranging…' };
    const path = stageIcon!.querySelector('path')!;
    const startingShape = path.getAttribute('d');
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    try {
      render({}, [user, search, arrange]);
      expect(container.textContent).toContain('Arranging…');
      expect(container.querySelector('[data-agent-stage-animation="drawing"] .agent-stage-morph path')).toBe(path);
      expect(path.getAttribute('d')).toBe(startingShape);
      act(() => vi.advanceTimersByTime(64));
      const intermediateShape = path.getAttribute('d');
      expect(intermediateShape).not.toBe(startingShape);
      act(() => vi.advanceTimersByTime(1200));
      expect(path.getAttribute('d')).not.toBe(intermediateShape);
    } finally {
      vi.useRealTimers();
    }
    expect(container.querySelector('[data-sample-search-summary]')).toBeNull();

    render({}, [user, { ...search, sampleSearchSummary: undefined }]);
    expect(container.textContent).toContain('Searching for sounds…');
    expect(container.textContent).not.toContain(search.content);
    render({ isLoading: false }, [user, search]);
    expect(container.querySelector('[data-sample-search-summary]')).toBeNull();
  });

  it('renders always-visible top and bottom fades around the conversation viewport', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView([
      { id: 'a1', role: 'assistant', content: '正文回复', timestamp: 1 },
    ]);
    roots.push(root);

    expect(container.querySelector('.conversation-scroll-shell')).not.toBeNull();
    expect(container.querySelector('[data-conversation-edge-fade="top"]')).not.toBeNull();
    expect(container.querySelector('[data-conversation-edge-fade="bottom"]')).not.toBeNull();
  });

  it('aligns assistant turn action icons with the reply text', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView([
      { id: 'assistant-1', role: 'assistant', content: '正文回复', timestamp: 1 },
    ]);
    roots.push(root);

    const actions = container.querySelector<HTMLElement>('[data-assistant-turn-actions]');
    expect(actions).not.toBeNull();
    expect(actions?.className).toContain('left-1');
    expect(actions?.className).not.toContain('left-0');
  });

  it('renders finished reasoning as markdown inside the collapsed reasoning window', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        role: 'user',
        content: '写一段 lo-fi',
        timestamp: 1,
      },
      {
        id: 'r1',
        role: 'progress',
        content: '# 思路\n先定 **BPM**，再选 `gm_electric_bass_finger`。',
        timestamp: 2,
        progressKind: 'reasoning',
      },
      {
        id: 'p1',
        role: 'progress',
        content: '编排段落…',
        timestamp: 3,
        progressKind: 'tool_call',
        toolName: 'setCode',
      },
    ];
    const { container, root } = renderConversationView(messages, vi.fn(), false);
    roots.push(root);

    const header = container.querySelector<HTMLButtonElement>('[data-reasoning-header]');
    expect(header).not.toBeNull();
    expect(header?.className).toContain('bg-conversation-surface');
    expect(header?.className).toContain('before:bg-conversation-surface');
    expect(header?.className).toContain('-mx-2');
    expect(header?.className).toContain('w-[calc(100%+1rem)]');
    expect(header?.className).toContain('px-2');
    expect(header?.className).not.toContain('reasoning-header--expanded');
    act(() => header!.click());
    expect(header?.className).toContain('reasoning-header--expanded');

    // Markdown is rendered inside a gray mono container.
    expect(container.textContent).not.toContain('**BPM**');
    expect(container.querySelector('[data-markdown-text] strong')?.textContent).toBe('BPM');
    expect(container.querySelector('[data-markdown-text] code')?.textContent).toBe(
      'gm_electric_bass_finger',
    );
    const wrapper = container.querySelector<HTMLElement>('[data-markdown-text]')?.parentElement;
    expect(wrapper?.classList.contains('text-text-secondary')).toBe(true);
    expect(wrapper?.classList.contains('border-l')).toBe(true);
    expect(wrapper?.classList.contains('text-sm')).toBe(true);
    expect(wrapper?.className).toContain('font-mono');

    // Muted headings stay gray.
    const heading = container.querySelector<HTMLElement>('[data-markdown-text] h1');
    expect(heading).not.toBeUndefined();
    expect(heading?.textContent).toBe('思路');
    expect(heading?.className).not.toContain('text-text-primary');
  });



  it('keeps ordered list items in one list when items have continuation lines', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: [
          '1. **Drums** - Lo-fi, loose drum pattern.',
          '   Kick on 1 and 3, snare on 2 and 4.',
          '   Probably use lpf to darken the drums.',
          '1. **Bass** - Warm melodic bass line.',
          '   Walks through a jazzy progression.',
          '1. **Pads** - Warm synth pad.',
        ].join('\n'),
        timestamp: 1,
      },
    ];
    const { container, root } = renderConversationView(messages, vi.fn());
    roots.push(root);

    expect(container.querySelectorAll('ol')).toHaveLength(1);
    expect(container.querySelectorAll('ol > li')).toHaveLength(3);
    expect(container.querySelector('ol > li')?.textContent).toContain('Kick on 1 and 3');
  });

  it('keeps ordered list items in one list when blank lines separate items', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: [
          '1. Bass: Bouncy, tight, synth bass line.',
          '   Root-fifth octave jumps.',
          '',
          '1. Chords/Pad: Warm synth pad for harmony.',
          '   Extended chords, bright but not cheesy.',
          '',
          '1. Lead/Melody: Bright synth lead.',
          '   Catchy but not overwhelming.',
        ].join('\n'),
        timestamp: 1,
      },
    ];
    const { container, root } = renderConversationView(messages, vi.fn());
    roots.push(root);

    expect(container.querySelectorAll('ol')).toHaveLength(1);
    expect(container.querySelectorAll('ol > li')).toHaveLength(3);
    expect(container.querySelectorAll('ol > li')[1].textContent).toContain('Extended chords');
  });

  it('keeps rendering when streaming markdown ends at an unfinished block marker', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'r1',
        role: 'progress',
        content: '>\n# \n- \n1. \n正文还在继续',
        timestamp: 1,
        progressKind: 'reasoning',
      },
    ];
    const { container, root } = renderConversationView(messages, vi.fn(), true);
    roots.push(root);

    expect(container.querySelector('[data-markdown-text]')).not.toBeNull();
    expect(container.textContent).toContain('正文还在继续');
  });

  it('renders a horizontal rule for thematic breaks instead of literal dashes', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '方向一\n\n---\n\n方向二',
        timestamp: 1,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    expect(container.querySelectorAll('hr')).toHaveLength(1);
    expect(container.textContent).not.toContain('---');
  });

  it('renders safe links and drops unsafe markdown hrefs', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '[官网](https://www.oddenova.com) [坏链接](javascript:alert(1))',
        timestamp: 1,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const link = container.querySelector<HTMLAnchorElement>('a');
    expect(link?.textContent).toBe('官网');
    expect(link?.href).toBe('https://www.oddenova.com/');
    expect(container.textContent).toContain('坏链接');
    expect(container.querySelectorAll('a')).toHaveLength(1);
  });

  it('keeps ordered list numbering and renders one break per continuation line', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: [
          '第一行',
          '第二行',
          '',
          '3. **Drums** - Lo-fi, loose drum pattern.',
          '   Kick on 1 and 3, snare on 2 and 4.',
          '4. Bass',
          '',
          '> a quoted line',
          '> a continuation line',
        ].join('\n'),
        timestamp: 1,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const markdown = container.querySelector('[data-markdown-text]')!;
    const list = markdown.querySelector('ol');
    expect(list?.getAttribute('start')).toBe('3');
    expect(list?.classList.contains('list-decimal')).toBe(true);
    expect(markdown.classList.contains('whitespace-normal')).toBe(true);
    for (const selector of ['p', 'ol > li', 'blockquote p']) {
      const block = markdown.querySelector(selector);
      expect(block?.querySelectorAll('br')).toHaveLength(1);
      expect(block?.closest('.whitespace-pre-wrap')).toBeNull();
    }
  });

  it('strips a spurious trailing newline the browser adds when copying a user message bubble', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        role: 'user',
        content: '来个简单的鼓点',
        timestamp: 1,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const bubble = container.querySelector<HTMLDivElement>('[data-rollback-bubble]');
    expect(bubble).not.toBeNull();

    // The stored content itself has no newlines (ChatInput.doSubmit trims
    // before storage) — this simulates the browser's own clipboard
    // serialization appending trailing blank lines past the last block.
    const getSelectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '来个简单的鼓点\n\n\n',
    } as unknown as Selection);

    const setData = vi.fn();
    const event = new Event('copy', { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { setData } });

    act(() => {
      bubble!.dispatchEvent(event);
    });

    expect(setData).toHaveBeenCalledWith('text/plain', '来个简单的鼓点');
    expect(event.defaultPrevented).toBe(true);

    getSelectionSpy.mockRestore();
  });

  it('preserves interior newlines in a multi-line user message when stripping the copy', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        role: 'user',
        content: 'line one\nline two',
        timestamp: 1,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const bubble = container.querySelector<HTMLDivElement>('[data-rollback-bubble]');
    const getSelectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '\nline one\nline two\n\n',
    } as unknown as Selection);

    const setData = vi.fn();
    const event = new Event('copy', { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { setData } });

    act(() => {
      bubble!.dispatchEvent(event);
    });

    expect(setData).toHaveBeenCalledWith('text/plain', 'line one\nline two');

    getSelectionSpy.mockRestore();
  });

  it('leaves an ordinary user-bubble copy alone when there is no leading/trailing newline to strip', () => {
    setMobileViewport(false);
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        role: 'user',
        content: '来个简单的鼓点',
        timestamp: 1,
      },
    ];
    const { container, root } = renderConversationView(messages);
    roots.push(root);

    const bubble = container.querySelector<HTMLDivElement>('[data-rollback-bubble]');
    const getSelectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '来个简单的鼓点',
    } as unknown as Selection);

    const setData = vi.fn();
    const event = new Event('copy', { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { setData } });

    act(() => {
      bubble!.dispatchEvent(event);
    });

    expect(setData).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);

    getSelectionSpy.mockRestore();
  });
});

/* The typist's own edit, standing at the end of the reading. It is the one
   version in the stream nobody generated — and the reason reading an older take
   no longer costs an unsaved change its only home. */
describe('ConversationView manual draft segment', () => {
  const roots: Root[] = [];

  const base = 'stack(\n/* @layer drums */\ns("bd")\n)';
  const edited = 'stack(\n/* @layer drums */\ns("bd*4")\n)';

  const committed: ChatMessage[] = [{
    id: 'assistant-1',
    role: 'assistant',
    content: '好了',
    code: base,
    revisionId: 'rev-1',
    timestamp: 1,
  }];
  const revisions: CodeRevision[] = [{
    id: 'rev-1',
    beforeCode: '',
    afterCode: base,
    playbackStatus: 'played',
    createdAt: 1,
  }];

  const segment = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-code-diff-variant="draft"]');

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('reports the edit against the last committed take', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView(
      committed, vi.fn(), false, revisions, { draftCode: edited },
    );
    roots.push(root);

    const drawn = segment(container)!;
    expect(drawn).not.toBeNull();
    expect(drawn.textContent).toContain(t('yourEdits'));
    // One line changed against the take above it, not against an empty script.
    expect(drawn.textContent).toContain('+1');
    expect(drawn.textContent).toContain('−1');
  });

  it('stays away while the draft still matches the take', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView(
      committed, vi.fn(), false, revisions, { draftCode: base },
    );
    roots.push(root);
    expect(segment(container)).toBeNull();
  });

  it('keeps the sent edit above the viewport while anchoring to the user message', () => {
    setMobileViewport(false);
    const { container, root, render } = renderConversationView(
      committed, vi.fn(), false, revisions, { draftCode: edited },
    );
    roots.push(root);
    const sent: ChatMessage[] = [
      ...committed,
      { id: 'u2', role: 'user', content: '再加个贝斯', manualEditCode: edited, timestamp: 2 },
    ];
    // Mount the sent row first so its layout can be supplied to Happy DOM.
    render({}, sent);
    const box = container.querySelector<HTMLElement>('.conversation-scroll')!;
    const saved = segment(container)!;
    const editRow = saved.closest<HTMLElement>('div.flex.justify-start')!;
    const bubble = container.querySelector<HTMLElement>('[data-rollback-bubble="u2"]')!;
    Object.defineProperties(box, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, value: 1500 },
    });
    box.style.paddingTop = '18px';
    box.scrollTo = ((options: ScrollToOptions) => { box.scrollTop = options.top ?? 0; }) as typeof box.scrollTo;
    Object.defineProperties(editRow, {
      offsetParent: { configurable: true, value: box },
      offsetTop: { configurable: true, value: 300 },
      offsetHeight: { configurable: true, value: 40 },
    });
    Object.defineProperties(bubble, {
      offsetParent: { configurable: true, value: box },
      offsetTop: { configurable: true, value: 380 },
    });

    const reasoning: ChatMessage = {
      id: 'r2', role: 'progress', content: '在鼓点上加贝斯', progressKind: 'reasoning', timestamp: 3,
    };
    render({ isLoading: true }, [...sent, reasoning]);
    expect(box.scrollTop).toBe(362);
    expect(editRow.offsetTop + editRow.offsetHeight).toBeLessThan(box.scrollTop);
    expect(saved.textContent).toContain(t('yourEdits'));
    expect(saved.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const reasoningWindow = box.querySelector<HTMLElement>('.reasoning-scroll')!;
    Object.defineProperties(reasoningWindow, {
      offsetParent: { configurable: true, value: box },
      offsetTop: { configurable: true, value: 730 },
      offsetHeight: { configurable: true, value: 160 },
    });
    render({ isLoading: true }, [...sent, { ...reasoning, content: '贝斯避开底鼓的落点' }]);
    expect(reasoningWindow.parentElement?.style.maxHeight).toBe('160px');
    expect(box.scrollTop).toBe(406);

    const nextTake = 'stack(s("bd*4"), note("c2"))';
    render({ draftCode: nextTake, isLoading: false }, [
      ...sent,
      { id: 'a2', role: 'assistant', content: '加好了', code: nextTake, timestamp: 3 },
    ]);
    expect(segment(container)).toBe(saved);
    expect(box.scrollTop).toBe(1000);
    expect(editRow.offsetTop + editRow.offsetHeight).toBeLessThan(box.scrollTop);
    expect(container.querySelector(`[data-code-diff="${DRAFT_SEGMENT_ID}"]`)).toBeNull();
  });

  it('never mounts a stale draft segment when an AI reply commits new code', async () => {
    vi.useFakeTimers();
    try {
      setMobileViewport(false);
      const { container, root, render } = renderConversationView(
        committed, vi.fn(), false, revisions, { draftCode: base },
      );
      roots.push(root);
      render({ draftCode: base, isLoading: true });
      const completed: ChatMessage[] = [
        ...committed,
        { id: 'u2', role: 'user', content: '加快鼓点', timestamp: 2 },
        { id: 'a2', role: 'assistant', content: '好了', code: edited, timestamp: 3 },
      ];
      render({ draftCode: edited, isLoading: false }, completed);

      // No transient widget can trigger a scroll reveal after the reply lands.
      expect(segment(container)).toBeNull();
      const rows = container.querySelectorAll<HTMLElement>('div.flex.justify-start');
      expect(rows[rows.length - 1].style.minHeight).toBe('');
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(segment(container)).toBeNull();

      // A real edit after completion still appears once its diff settles.
      render({ draftCode: base, isLoading: false }, completed);
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(segment(container)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('restores the correct manual diff on the rollback frame without replaying its entrance', async () => {
    vi.useFakeTimers();
    try {
      setMobileViewport(false);
      const nextTake = 'stack(s("bd*4"), note("c2"))';
      const sent: ChatMessage[] = [
        ...committed,
        { id: 'u2', role: 'user', content: '再加个贝斯', manualEditCode: edited, timestamp: 2 },
        { id: 'a2', role: 'assistant', content: '加好了', code: nextTake, timestamp: 3 },
      ];
      const onPlaySegment = vi.fn();
      const { container, root, render } = renderConversationView(
        sent, vi.fn(), false, revisions, { draftCode: nextTake, onPlaySegment },
      );
      roots.push(root);
      const box = container.querySelector<HTMLElement>('.conversation-scroll')!;
      box.scrollTo = vi.fn();

      render({ draftCode: edited, onPlaySegment }, committed);
      const restored = segment(container)!;
      expect(container.querySelectorAll('[data-code-diff-variant="draft"]')).toHaveLength(1);
      expect(restored.textContent).toContain('+1');
      expect(restored.textContent).toContain('−1');
      expect(restored.closest('.animate-fade-in')).toBeNull();
      expect(box.scrollTo).not.toHaveBeenCalled();
      act(() => restored.querySelector<HTMLButtonElement>('[data-code-diff-play]')!.click());
      expect(onPlaySegment).toHaveBeenCalledWith(DRAFT_SEGMENT_ID, edited);

      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(segment(container)).toBe(restored);
      expect(restored.closest('.animate-fade-in')).toBeNull();

      render({ draftCode: base }, committed);
      expect(segment(container)).toBeNull();
      render({ draftCode: edited }, committed);
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(segment(container)?.classList.contains('animate-fade-in')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes again once the edit is typed back out', async () => {
    vi.useFakeTimers();
    try {
      setMobileViewport(false);
      const { container, root, render } = renderConversationView(
        committed, vi.fn(), false, revisions, { draftCode: edited },
      );
      roots.push(root);
      expect(segment(container)).not.toBeNull();

      render({ draftCode: base });
      // The card stays gone after the draft diff settles.
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(segment(container)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('carries no retry and no branch: nothing generated it', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView(
      committed, vi.fn(), false, revisions, { draftCode: edited },
    );
    roots.push(root);

    const block = segment(container)!.closest('div.flex.justify-start')!;
    expect(block.querySelector('[data-assistant-turn-actions]')).toBeNull();
  });

  /* Write a script by hand into a session that has held no conversation and
     there is no earlier version for it to be a change from. The reading stays
     empty until a turn gives it something to say — and nothing is lost by that
     silence: the first turn takes the hand-written script as its own baseline,
     so it shows up as the thing that turn changed. */
  it('stays empty for a script hand-written into a session with no conversation', () => {
    setMobileViewport(false);
    const greeting: ChatMessage[] = [{
      id: 'greeting-1',
      role: 'assistant',
      content: '想做点什么？',
      isGreeting: true,
      timestamp: 1,
    }];
    const { container, root } = renderConversationView(
      greeting, vi.fn(), false, [], { draftCode: edited },
    );
    roots.push(root);
    expect(segment(container)).toBeNull();

    // And once a turn has committed a take, later edits are measured against it.
    const { container: after, root: afterRoot } = renderConversationView(
      committed, vi.fn(), false, revisions, { draftCode: edited },
    );
    roots.push(afterRoot);
    expect(segment(after)).not.toBeNull();
  });

  /* A session can also open already holding a script the reading never
     produced — the theme song does exactly that. */
  it('says nothing about a script the reading never committed', () => {
    setMobileViewport(false);
    const greetingOnly: ChatMessage[] = [{
      id: 'greeting-1',
      role: 'assistant',
      content: '主题曲',
      isGreeting: true,
      timestamp: 1,
    }];
    const { container, root } = renderConversationView(
      greetingOnly, vi.fn(), false, [], { draftCode: edited },
    );
    roots.push(root);
    expect(segment(container)).toBeNull();
  });

  it('keeps to itself for the length of a turn, whose baseline is already fixed', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView(
      committed, vi.fn(), true, revisions, { draftCode: edited },
    );
    roots.push(root);
    expect(segment(container)).toBeNull();
  });

  it('sounds the draft under its own id, which is the way back from a preview', () => {
    setMobileViewport(false);
    const onPlaySegment = vi.fn();
    const { container, root } = renderConversationView(
      committed, vi.fn(), false, revisions, { draftCode: edited, onPlaySegment },
    );
    roots.push(root);

    const key = container.querySelector<HTMLButtonElement>(
      `[data-code-diff-play="${DRAFT_SEGMENT_ID}"]`,
    )!;
    act(() => key.click());
    expect(onPlaySegment).toHaveBeenCalledWith(DRAFT_SEGMENT_ID, edited);
  });

  it('leaves no turn filler under the finished reply or a later draft segment', async () => {
    vi.useFakeTimers();
    setMobileViewport(false);
    const withTurn: ChatMessage[] = [
      { id: 'u-1', role: 'user', content: '来点鼓', timestamp: 1 },
      { id: 'assistant-1', role: 'assistant', content: '好了', code: base, revisionId: 'rev-1', timestamp: 2 },
    ];
    const { container, root, render } = renderConversationView(
      withTurn, vi.fn(), false, revisions, { draftCode: base },
    );
    roots.push(root);
    render({ draftCode: base, isLoading: true });
    render({ draftCode: base, isLoading: false });

    const replyRow = () => container
      .querySelector<HTMLElement>('[data-assistant-turn-actions]')!
      .closest<HTMLElement>('div.flex.justify-start')!;
    const draftRow = () => segment(container)!.closest<HTMLElement>('div.flex.justify-start')!;

    expect(replyRow().style.minHeight).toBe('');

    render({ draftCode: edited, isLoading: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(replyRow().style.minHeight).toBe('');
    expect(draftRow().style.minHeight).toBe('');
    vi.useRealTimers();
  });

  /* It should sit off the reply above by what a user bubble sits off one: the
     collapsed sibling margin, with nothing added on top. */
  it('adds no spacing of its own above the widget', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView(
      committed, vi.fn(), false, revisions, { draftCode: edited },
    );
    roots.push(root);

    // The top margin a widget wears when it hangs under a paragraph in a reply.
    expect(segment(container)!.className).not.toContain('mt-4');
    expect(segment(container)!.parentElement!.className).not.toContain('pt-2');
  });

  /* The segment arrives at the very end of the reading, under a reply the turn
     anchor is holding near the top — so without this it lands below the fold and
     a typist has no way of knowing their edit was recorded at all. That was the
     bug: the segment was there, and nothing ever brought it into view.

     What is asserted here is the contract that broke, not the arithmetic on top
     of it: the reading re-anchors when the segment APPEARS, and does not when it
     merely grows. The pixel the reveal lands on is layout, which happy-dom does
     not do. */
  it('re-anchors the reading when the segment appears, and not as it grows', async () => {
    vi.useFakeTimers();
    try {
      setMobileViewport(false);
      const { container, root, render } = renderConversationView(
        committed, vi.fn(), false, revisions, { draftCode: base },
      );
      roots.push(root);
      expect(segment(container)).toBeNull();

      // A window 300 tall over 1000 of reading — enough for an anchor to have
      // somewhere to move to. Set by hand: happy-dom lays nothing out.
      const box = container.querySelector<HTMLElement>('.conversation-scroll')!;
      Object.defineProperty(box, 'clientHeight', { configurable: true, value: 300 });
      Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 1000 });
      const scrollTo = vi.fn((options: { top: number }) => { box.scrollTop = options.top; });
      box.scrollTo = scrollTo as unknown as typeof box.scrollTo;

      // It appears: the reading goes to it.
      render({ draftCode: edited });
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(segment(container)).not.toBeNull();
      expect(scrollTo).toHaveBeenCalled();

      // It grows under a typist's hands: the reading stays where it is. A
      // reading that chased every keystroke would be unusable while editing.
      scrollTo.mockClear();
      const resting = box.scrollTop;
      render({ draftCode: edited + '\n\ns("hh*8")' });
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(scrollTo).not.toHaveBeenCalled();
      expect(box.scrollTop).toBe(resting);
    } finally {
      vi.useRealTimers();
    }
  });

  /* The edge follows the transport: whichever version is sounding wears it, and
     it moves as playback moves. */
  it('wears the edge while it is the one sounding', () => {
    setMobileViewport(false);
    const { container, root, render } = renderConversationView(
      committed, vi.fn(), false, revisions, { draftCode: edited },
    );
    roots.push(root);

    const sounding = () => [...container.querySelectorAll<HTMLElement>('[data-code-diff-sounding]')]
      .map((el) => el.getAttribute('data-code-diff-variant'));

    // Nothing playing: nothing wears it.
    expect(sounding()).toEqual([]);

    // The draft is put on from its own key: the draft's segment wears it.
    render({
      draftCode: edited,
      isPlaying: true,
      playingCode: edited,
      pressedSegmentId: DRAFT_SEGMENT_ID,
      pressedSegmentCode: edited,
    });
    expect(sounding()).toEqual(['draft']);

    // The take above is put on instead, and the edge moves with the sound.
    render({
      draftCode: edited,
      isPlaying: true,
      playingCode: base,
      pressedSegmentId: 'assistant-1',
      pressedSegmentCode: base,
    });
    expect(sounding()).toEqual(['turn']);
  });

  /* Two versions in one reading are often the same text — edit a take back to
     what an earlier one produced and they match exactly. Answering to the text
     lit both of them at once. */
  it('lights only the key that was pressed, where two versions share their text', () => {
    setMobileViewport(false);
    const sameText: ChatMessage[] = [
      { id: 'assistant-1', role: 'assistant', content: 'V1', code: base, revisionId: 'rev-1', timestamp: 1 },
      { id: 'assistant-2', role: 'assistant', content: 'V2', code: edited, revisionId: 'rev-2', timestamp: 2 },
    ];
    const bothRevisions: CodeRevision[] = [
      { id: 'rev-1', beforeCode: '', afterCode: base, playbackStatus: 'played', createdAt: 1 },
      { id: 'rev-2', beforeCode: base, afterCode: edited, playbackStatus: 'played', createdAt: 2 },
    ];
    // The draft has been edited back to exactly what the first take produced.
    const { container, root, render } = renderConversationView(
      sameText, vi.fn(), false, bothRevisions, { draftCode: base },
    );
    roots.push(root);

    const lit = () => [...container.querySelectorAll<HTMLElement>('[data-code-diff-sounding]')]
      .map((el) => el.getAttribute('data-code-diff-variant'));

    // Pressing the draft's key sounds text an older take holds too.
    render({
      draftCode: base,
      isPlaying: true,
      playingCode: base,
      pressedSegmentId: DRAFT_SEGMENT_ID,
      pressedSegmentCode: base,
    });
    expect(lit()).toEqual(['draft']);

    // And the other way round: the same text, the other key.
    render({
      draftCode: base,
      isPlaying: true,
      playingCode: base,
      pressedSegmentId: 'assistant-1',
      pressedSegmentCode: base,
    });
    expect(lit()).toEqual(['turn']);
  });

  /* A turn plays itself the moment it commits, and the studio's transport plays
     whatever the editor holds — neither goes through a key in the reading. The
     text is what is left to go on, and it still may only light one. */
  it('falls back to the text for a take nobody pressed, and lights one', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView(
      committed, vi.fn(), false, revisions, {
        draftCode: base,
        isPlaying: true,
        playingCode: base,
        pressedSegmentId: null,
      },
    );
    roots.push(root);

    expect(container.querySelectorAll('[data-code-diff-sounding]')).toHaveLength(1);
  });

  /* Typing on while a draft is still playing moves the segment's text away from
     what is sounding. The light must stay on the key that was pressed rather
     than wandering off to whichever older take now matches. */
  it('keeps the light on the pressed key when the draft is typed on past it', () => {
    setMobileViewport(false);
    const { container, root } = renderConversationView(
      committed, vi.fn(), false, revisions, {
        draftCode: edited,
        isPlaying: true,
        // The draft was played, then typed on: what sounds is no longer what
        // the segment shows, and it is the take above that now matches it.
        playingCode: base,
        pressedSegmentId: DRAFT_SEGMENT_ID,
        pressedSegmentCode: base,
      },
    );
    roots.push(root);

    const lit = [...container.querySelectorAll<HTMLElement>('[data-code-diff-sounding]')];
    expect(lit).toHaveLength(1);
    expect(lit[0].getAttribute('data-code-diff-variant')).toBe('draft');
  });
});

describe('ConversationView humming attachments', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders an audio-only message without a duplicate text placeholder and keeps its attachment visible', async () => {
    setMobileViewport(false);
    hummingMocks.getHummingAsset.mockResolvedValue(null);
    const messages: ChatMessage[] = [{
      id: 'user-humming',
      role: 'user',
      content: '',
      timestamp: 1,
      humming: {
        kind: 'humming', schemaVersion: 1,
        id: '11111111-1111-4111-8111-111111111111',
        recordingDurationSeconds: 12, trimStartSeconds: 0, melodyDurationSeconds: 11,
        transcription: {
          engine: 'basic-pitch', modelVersion: 'spotify-basic-pitch-ts@1.0.1',
          preprocessingVersion: 'mono-sinc-22050-v1', notes: [], warnings: [],
        },
      },
    }];
    const { container, root } = renderConversationView(messages, vi.fn(), false, undefined, {}, 'guest');
    roots.push(root);
    await act(async () => { await Promise.resolve(); });

    const bubble = container.querySelector<HTMLElement>('[data-rollback-bubble="user-humming"]')!;
    expect(bubble.textContent).not.toContain('Humming recording');
    expect(bubble.textContent).toContain('Humming 01');
    expect(bubble.textContent).toContain('The original recording is no longer on this device. The transcription is retained in the conversation.');
    expect(bubble.querySelector('audio')).not.toBeNull();
    expect(bubble.querySelector<HTMLButtonElement>('[aria-label="Play Humming 01"]')?.disabled).toBe(true);
  });

  it('keeps the recording player outside the five-line text clamp', async () => {
    setMobileViewport(false);
    hummingMocks.getHummingAsset.mockResolvedValue({
      blob: new Blob(['recording'], { type: 'audio/webm' }),
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:message-audio');
    const messages: ChatMessage[] = [{
      id: 'long-humming-user',
      role: 'user',
      content: Array.from({ length: 8 }, (_, index) => `Line ${index + 1}`).join('\n'),
      timestamp: 1,
      humming: {
        kind: 'humming', schemaVersion: 1,
        id: '11111111-1111-4111-8111-111111111111',
        recordingDurationSeconds: 12, trimStartSeconds: 0, melodyDurationSeconds: 11,
        transcription: {
          engine: 'basic-pitch', modelVersion: 'spotify-basic-pitch-ts@1.0.1',
          preprocessingVersion: 'mono-sinc-22050-v1', notes: [], warnings: [],
        },
      },
    }];
    const { container, root } = renderConversationView(messages, vi.fn(), false, undefined, {}, 'guest');
    roots.push(root);
    await act(async () => { await Promise.resolve(); });

    const bubble = container.querySelector<HTMLElement>('[data-rollback-bubble="long-humming-user"]')!;
    expect(bubble.querySelector('p')?.className).toContain('line-clamp-5');
    expect(bubble.querySelector('[data-humming-audio-player]')).not.toBeNull();
    const card = bubble.querySelector('[data-humming-audio-player]')!;
    const textBubble = bubble.querySelector('.bg-message-user')!;
    expect(textBubble.contains(card)).toBe(false);
    expect(card.compareDocumentPosition(textBubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders pending humming in the user turn and the read melody on the assistant side', async () => {
    setMobileViewport(false);
    hummingMocks.getHummingAsset.mockResolvedValue(null);
    const { container, root, render } = renderConversationView([], vi.fn(), false, undefined, {
      pendingHumming: {
        id: 'pending', text: 'Arrange this', timestamp: 1,
        images: [{ id: 'img', name: 'score.jpg', path: 'owner/img.jpg', mimeType: 'image/jpeg', width: 100, height: 100, size: 100 }],
        takes: [{ id: 'take', audioUrl: 'blob:take', durationSeconds: 2 }],
      },
    });
    roots.push(root);
    const pending = container.querySelector('[data-rollback-bubble="pending"]')!;
    expect(pending.querySelector('.bg-message-user')?.textContent).toBe('Arrange this');
    expect(pending.querySelector('[data-image-thumbnail="img"]')).not.toBeNull();
    expect(pending.querySelector('audio')?.getAttribute('src')).toBe('blob:take');

    // A take Router has not read has no melody to summarize.
    render({}, [
      { id: 'sent', role: 'user', content: 'Arrange this', timestamp: 1, humming: hummingRecording() },
      { id: 'reply', role: 'assistant', content: 'Start with a soft piano.', timestamp: 2 },
    ]);
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-message-id="reply"] [aria-label="Humming analysis"]')).toBeNull();

    render({}, [
      { id: 'sent', role: 'user', content: 'Arrange this', timestamp: 1, humming: hummingAttachment() },
      { id: 'reply', role: 'assistant', content: 'Start with a soft piano.', timestamp: 2 },
    ]);
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-message-id="reply"] [aria-label="Humming analysis"]')?.textContent).toContain('C4');
    expect(container.querySelector('[data-rollback-bubble="sent"] [aria-label="Humming analysis"]')).toBeNull();
  });
});
