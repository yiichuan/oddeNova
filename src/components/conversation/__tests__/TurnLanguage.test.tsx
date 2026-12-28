// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../hooks/useChat';
import type { LiveRouterProgress, RouterStage } from '../../../agent/progress';
import { isSafeChatMessageTransfer, projectChatMessageForTransfer } from '../../../lib/humming-transfer';
import { t } from '../../../lib/i18n';
import { hummingAttachment } from '../../../lib/__tests__/fixtures/humming';
import { routerStageLabels, liveStatusLabel } from '../router-progress-display';
import { turnStatus } from '../../../lib/turn-status';
import ConversationView from '../ConversationView';
import ArchivedConversationView from '../ArchivedConversationView';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const env = vi.hoisted(() => ({ mobile: false, ui: 'zh' }));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => env.mobile }));
vi.mock('../../../lib/i18n', async importOriginal => {
  const original = await importOriginal<typeof import('../../../lib/i18n')>();
  return { ...original, t: (key: string, lang?: string) => original.t(key, lang ?? env.ui) };
});

let node: HTMLDivElement;
let root: Root;
const user: ChatMessage = { id: 'same', role: 'user', content: 'try some music', timestamp: 1 };
const render = (live?: LiveRouterProgress, messages: ChatMessage[] = [user]) => {
  act(() => root.render(<ConversationView messages={messages} liveRouterProgress={live}
    isLoading={!!live} onRollback={vi.fn()} onRetry={vi.fn()} onBranch={vi.fn()} />));
};
const status = () => node.querySelector('[data-live-reply-heading]')?.textContent;

beforeEach(() => {
  env.mobile = false;
  env.ui = 'zh';
  node = document.createElement('div');
  document.body.append(node);
  root = createRoot(node);
});
afterEach(() => {
  act(() => root.unmount());
  node.remove();
  vi.useRealTimers();
});

it.each([false, true])('uses the current turn for every stage in both UI directions (mobile: %s)', mobile => {
  env.mobile = mobile;
  for (const [ui, replyLanguage] of [['zh', 'en-US'], ['en', 'zh-CN']]) {
    env.ui = ui;
    for (const [stage, key] of Object.entries(routerStageLabels)) {
      render({ turnId: ui + stage, stage: stage as RouterStage, replyLanguage });
      expect(status()).toBe(t(key, replyLanguage));
      expect(status()).not.toBe(t(key));
      if (stage === 'structure') expect(status()).toBe(ui === 'zh' ? 'Thinking…' : '正在构思…');
      if (stage === 'search') expect(status()).toBe(ui === 'zh' ? 'Searching for sounds…' : '正在搜索音色…');
    }
  }
});

it('never flashes the previous language or operation during a retry with the same message ID', () => {
  vi.useFakeTimers();
  env.ui = 'en';
  render({ turnId: 'old', replyLanguage: 'zh', stage: 'composition', operation: '编写和弦' });
  expect(status()).toBe('编写和弦');
  render({ turnId: 'retry', uiLanguage: 'en', systemPhase: 'processing', replyLanguage: null, stage: 'image' }, [{ ...user, replyLanguage: 'zh' }]);
  expect(status()).toBe('Looking at the image…');
  expect(node.querySelector('[data-agent-stage-animation="image"]')).not.toBeNull();
  render({ turnId: 'retry', uiLanguage: 'en', systemPhase: 'processing', replyLanguage: 'en', stage: 'search' });
  expect(status()).toBe('Searching for sounds…');
  act(() => { vi.advanceTimersByTime(500); });
  expect(status()).toBe('Searching for sounds…');
  render({ turnId: 'next', uiLanguage: 'en', systemPhase: 'processing', replyLanguage: null, stage: 'routing' }, [{ ...user, id: 'next' }]);
  expect(status()).toBe('Processing your request…');
});

it.each([
  ['ja-JP', '構想中…'], ['fr-CA', 'Réflexion…'], ['es', 'Pensando…'], ['ko', '…'],
])('uses local copy or a neutral indicator for %s', (replyLanguage, expected) => {
  render({ turnId: 'id', replyLanguage, stage: 'structure' });
  expect(status()).toBe(expected);
});

it('uses the tool identity rather than a stale translated label when a stage is absent', () => {
  const previous: ChatMessage = { id: 'p', role: 'progress', content: '上一轮', timestamp: 2, progressKind: 'tool_call' };
  for (const [toolName, key] of [['styleGuide', 'readingStyleGuide'], ['searchSamples', 'searchingSamples'],
    ['readImage', 'routerStageImage'], ['webSearch', 'routerStageWeb'], ['setCode', 'routerStageComposition']]) {
    render({ turnId: toolName, replyLanguage: 'en' }, [user, { ...previous, toolName }]);
    expect(status()).toBe(t(key, 'en'));
  }
  render({ turnId: 'commit', replyLanguage: 'en' }, [user, { ...previous, progressKind: 'commit' }]);
  expect(status()).toBe('Preparing to play…');
});

it.each([false, true])('keeps each saved turn’s own process labels through transfer (archive: %s)', archive => {
  env.ui = 'en';
  const messages = ['zh-CN', 'en', undefined].flatMap((replyLanguage, i): ChatMessage[] => [
    { ...user, id: 'u' + i, replyLanguage },
    { id: 'p' + i, role: 'progress', timestamp: 2, content: 'plan', progressKind: 'router_progress',
      routerProgress: { kind: 'strategy', title: 'plan', detail: 'detail' } },
    { id: 'o' + i, role: 'progress', timestamp: 3, content: 'edit', progressKind: 'router_progress',
      routerProgress: { kind: 'operation', title: 'edit', summary: 'edit' } },
    { id: 't' + i, role: 'progress', timestamp: 4, content: 'finish', progressKind: 'router_progress',
      routerProgress: { kind: 'tool', title: 'finish', toolAction: 'commit' } },
    { id: 'a' + i, role: 'assistant', timestamp: 5, content: 'Original reply' },
  ]).map(projectChatMessageForTransfer);
  if (archive) act(() => root.render(<ArchivedConversationView messages={messages}
    onSelectCode={vi.fn()} onPlayCode={vi.fn()} onStopCode={vi.fn()} playingCodeMessageId={null} selectedCodeMessageId={null} />));
  else render(undefined, messages);
  const buttons = Array.from(node.querySelectorAll<HTMLButtonElement>('[data-action-process-toggle]'));
  expect(buttons.map(button => button.querySelector('span')?.textContent)).toEqual(['行动过程', 'Process', 'Process']);
  act(() => { buttons.forEach(button => button.click()); });
  const captions = (kind: string) => Array.from(node.querySelectorAll('[data-router-progress="' + kind + '"] summary'), el => el.textContent);
  expect(captions('strategy')).toEqual(['构思', 'Ideation', 'Ideation']);
  expect(captions('arrangement')).toEqual(['编排', 'Arrangement', 'Arrangement']);
  expect(captions('completion')).toEqual(['完成', 'Completion', 'Completion']);
  expect(node.textContent).toContain('Original reply');
  expect(t('retry')).toBe('Retry');
});

it('rejects invalid language metadata and language tags on non-user messages', () => {
  expect(isSafeChatMessageTransfer({ ...user, replyLanguage: 'bad tag' })).toBe(false);
  expect(isSafeChatMessageTransfer({ ...user, replyLanguage: 'en', role: 'assistant' })).toBe(false);
});

it('localizes completed humming tool results but leaves feedback controls in the UI language', () => {
  env.ui = 'en';
  render(undefined, [
    { ...user, replyLanguage: 'zh', humming: hummingAttachment() },
    { id: 'a', role: 'assistant', content: '已完成', timestamp: 5 },
  ]);
  expect(node.querySelector('[data-humming-analysis]')?.textContent).toContain('已识别音高、音符长短和停顿');
  expect(node.querySelector('[data-humming-analysis]')?.textContent).toContain('估计速度');
  expect(node.querySelector('button[title="Retry"]')).not.toBeNull();
});

it('localizes archived composition reasoning per turn and preserves the UI fallback on old records', () => {
  const messages = ['en', undefined].flatMap((replyLanguage, index): ChatMessage[] => [
    { ...user, id: 'user' + index, replyLanguage },
    { id: 'idea' + index, role: 'progress', progressKind: 'reasoning', content: 'Idea', timestamp: 2 },
    { id: 'tool' + index, role: 'progress', progressKind: 'tool_call', toolName: 'setCode', content: 'Edit', timestamp: 3 },
    { id: 'answer' + index, role: 'assistant', content: 'OK', timestamp: 4 },
  ]);
  act(() => root.render(<ArchivedConversationView messages={messages}
    onSelectCode={vi.fn()} onPlayCode={vi.fn()} onStopCode={vi.fn()} playingCodeMessageId={null} selectedCodeMessageId={null} />));
  expect(Array.from(node.querySelectorAll('[data-reasoning-header]'), entry => entry.textContent))
    .toEqual(['Ideation process', '构思过程']);
});

it.each([false, true])('shows a resolved stage immediately while the first progress paragraph is delayed (mobile: %s)', mobile => {
  vi.useFakeTimers();
  env.mobile = mobile;
  env.ui = 'en';
  render({ turnId: 'next', uiLanguage: 'en', systemPhase: 'processing', replyLanguage: null, stage: 'routing' });
  expect(status()).toBe('Processing your request…');
  act(() => vi.advanceTimersByTime(1738));
  render({ turnId: 'next', uiLanguage: 'en', systemPhase: 'processing', replyLanguage: 'zh', stage: 'structure', reply: '第一段\n\n' }, [{ ...user, replyLanguage: 'zh' }]);
  expect(status()).toBe('正在构思…');
  expect(node.querySelector('[data-live-router-reply]')).toBeNull();
  act(() => vi.advanceTimersByTime(400));
  expect(node.querySelector('[data-live-router-reply]')?.textContent).toContain('第一段');
});

it.each([false, true])('shows immediate submission and routing system status in both UI languages before switching on preview (mobile: %s)', mobile => {
  env.mobile = mobile;
  const active = () => node.querySelector('[data-live-reply-heading] .soft-blur-layer:not([aria-hidden])')?.textContent;
  for (const [ui, sending, processing, routingLabel, structureLabel] of [
    ['zh', '正在提交…', '正在处理请求…', '正在理解…', '正在构思…'],
    ['en', 'Sending…', 'Processing your request…', 'Figuring out what you need…', 'Thinking…'],
  ] as const) {
    env.ui = ui;
    render({ turnId: `same-${ui}`, attemptSeq: 1, uiLanguage: ui, systemPhase: 'submitting', replyLanguage: null });
    expect(status()).toBe(sending);
    expect(status()).not.toBe('…');
    render({ turnId: `same-${ui}`, attemptSeq: 1, uiLanguage: ui, systemPhase: 'processing', stage: 'routing', replyLanguage: null });
    expect(active()).toBe(processing);
    expect(active()).not.toBe('…');
    render({ turnId: `same-${ui}`, attemptSeq: 1, uiLanguage: ui, systemPhase: 'processing', stage: 'routing', replyLanguage: ui });
    expect(status()).toBe(routingLabel);
    render({ turnId: `same-${ui}`, attemptSeq: 1, uiLanguage: ui, systemPhase: 'processing', stage: 'structure', replyLanguage: ui });
    expect(active()).toBe(structureLabel);
  }
});

it('freezes submission uiLanguage during temporary system status and switches immediately on cross-language preview and final override', () => {
  env.ui = 'en';
  render({ turnId: 'cross-1', attemptSeq: 1, uiLanguage: 'en', systemPhase: 'submitting', replyLanguage: null });
  expect(status()).toBe('Sending…');
  // Switching UI language mid-turn must not flip the frozen submission system status.
  env.ui = 'zh';
  render({ turnId: 'cross-1', attemptSeq: 1, uiLanguage: 'en', systemPhase: 'processing', stage: 'routing', replyLanguage: null });
  expect(node.querySelector('[data-live-reply-heading] .soft-blur-layer:not([aria-hidden])')?.textContent).toBe('Processing your request…');
  // Valid early preview switches immediately to the turn language.
  render({ turnId: 'cross-1', attemptSeq: 1, uiLanguage: 'en', systemPhase: 'processing', stage: 'routing', replyLanguage: 'zh' });
  expect(status()).toBe('正在理解…');
  // Final decision overrides preview cleanly.
  render({ turnId: 'cross-1', attemptSeq: 1, uiLanguage: 'en', systemPhase: 'processing', stage: 'reply', replyLanguage: 'ja' });
  expect(status()).toBe('返信を書いています…');
});

it('shows matching icon and non-ellipsis copy for mixed image and humming tools and withdraws preview cleanly on retry', () => {
  env.ui = 'en';
  render({ turnId: 'mix', attemptSeq: 1, uiLanguage: 'en', systemPhase: 'submitting', replyLanguage: null });
  expect(status()).toBe('Sending…');
  // Even if a tool starts while replyLanguage is still null, never show an ellipsis beside the tool icon.
  render({ turnId: 'mix', attemptSeq: 1, uiLanguage: 'en', systemPhase: 'processing', stage: 'image', replyLanguage: null });
  expect(node.querySelector('[data-agent-stage-animation="image"]')).not.toBeNull();
  expect(node.querySelector('[data-live-reply-heading] .soft-blur-layer:not([aria-hidden])')?.textContent).toBe('Looking at the image…');
  // Once preview language arrives, tool stages immediately render in the turn language.
  render({ turnId: 'mix', attemptSeq: 1, uiLanguage: 'en', systemPhase: 'processing', stage: 'humming', replyLanguage: 'zh' });
  expect(node.querySelector('[data-agent-stage-animation="humming"]')).not.toBeNull();
  expect(status()).toBe('收听哼唱中…');
  // On internal retry, attemptSeq increments and preview withdraws back to submission uiLanguage system status (not '…').
  render({ turnId: 'mix', attemptSeq: 2, uiLanguage: 'en', systemPhase: 'processing', stage: 'routing', replyLanguage: null });
  expect(status()).toBe('Processing your request…');
  render({ turnId: 'mix', attemptSeq: 2, uiLanguage: 'en', systemPhase: 'processing', stage: 'routing', replyLanguage: 'fr' });
  expect(status()).toBe('Analyse de la demande…');
});

it('supplies non-ellipsis system status labels for all supported i18n languages and never claims disk persistence', () => {
  for (const [lang, expectedSending, expectedProcessing] of [
    ['zh', '正在提交…', '正在处理请求…'],
    ['en', 'Sending…', 'Processing your request…'],
    ['ja', '送信中…', 'リクエストを処理中…'],
    ['fr', 'Envoi…', 'Traitement de la demande…'],
    ['es', 'Enviando…', 'Procesando tu solicitud…'],
  ] as const) {
    const sending = turnStatus('routerSystemSending', lang);
    const processing = turnStatus('routerSystemProcessing', lang);
    expect(sending).toBe(expectedSending);
    expect(processing).toBe(expectedProcessing);
    expect(sending).not.toBe('…');
    expect(processing).not.toBe('…');
    expect(sending).not.toMatch(/saved|落盘|已保存/i);
    expect(processing).not.toMatch(/saved|落盘|已保存/i);
  }
  expect(liveStatusLabel({ uiLanguage: 'zh', systemPhase: 'submitting', replyLanguage: null })).toBe('正在提交…');
  expect(liveStatusLabel({ uiLanguage: 'en', systemPhase: 'processing', replyLanguage: null })).toBe('Processing your request…');
});

it.each([false, true])('shows the current routing language before decision, never the old turn or a guessed phase (mobile: %s)', mobile => {
  vi.useFakeTimers();
  env.mobile = mobile;
  const active = () => node.querySelector('[data-live-reply-heading] .soft-blur-layer:not([aria-hidden])')?.textContent;
  render({ turnId: 'old', replyLanguage: 'zh', stage: 'composition' });
  render({ turnId: 'retry', replyLanguage: null, stage: 'routing' });
  act(() => vi.advanceTimersByTime(250));
  render({ turnId: 'retry', replyLanguage: 'en', stage: 'routing' });
  expect(status()).toBe(t('routerStageRouting', 'en'));
  expect(node.querySelector('[data-agent-stage-animation="understanding"]')).not.toBeNull();
  act(() => vi.advanceTimersByTime(1488));
  render({ turnId: 'retry', replyLanguage: 'en', stage: 'structure' });
  expect(active()).toBe('Thinking…');
  expect(node.querySelector('[data-agent-stage-animation="planning"]')).not.toBeNull();
  act(() => vi.advanceTimersByTime(18_040));
  expect(status()).toBe('Thinking…');
  render({ turnId: 'retry', replyLanguage: 'en', stage: 'search' });
  expect(active()).toBe('Searching for sounds…');
});
