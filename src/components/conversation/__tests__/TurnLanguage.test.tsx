// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../hooks/useChat';
import type { LiveRouterProgress, RouterStage } from '../../../agent/progress';
import { isSafeChatMessageTransfer, projectChatMessageForTransfer } from '../../../lib/humming-transfer';
import { t } from '../../../lib/i18n';
import { turnStatus } from '../../../lib/turn-status';
import { formatExecutionReceipt, turnMessage } from '../../../agent/router-presentation';
import { hummingAttachment } from '../../../lib/__tests__/fixtures/humming';
import { routerStageLabels } from '../router-progress-display';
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

it.each([false, true])('shows first-frame real status immediately in zh/en UI without ellipsis lock or premature arranging (mobile: %s)', mobile => {
  env.mobile = mobile;
  for (const [ui, submitting, preparing, routing] of [
    ['zh', '正在提交…', '正在准备附件…', '正在理解…'],
    ['en', 'Sending…', 'Preparing attachments…', 'Figuring out what you need…'],
  ] as const) {
    env.ui = ui;
    render({ turnId: ui + '-submit', stage: 'submitting' });
    expect(status()).toBe(submitting);
    expect(status()).not.toBe('…');
    expect(status()).not.toBe(t('routerStageComposition', ui));

    render({ turnId: ui + '-prepare', stage: 'preparing' });
    expect(status()).toBe(preparing);
    expect(status()).not.toBe('…');
    expect(status()).not.toBe(t('routerStageComposition', ui));

    render({ turnId: ui + '-route', stage: 'routing' });
    expect(status()).toBe(routing);
    expect(node.querySelector('[data-agent-stage-animation="understanding"]')).not.toBeNull();
  }
});

it.each([false, true])('renders every static stage in uiLanguage even on cross-language turns (mobile: %s)', mobile => {
  env.mobile = mobile;
  for (const ui of ['zh', 'en'] as const) {
    env.ui = ui;
    for (const [stage, key] of Object.entries(routerStageLabels)) {
      render({ turnId: ui + stage, stage: stage as RouterStage }, [
        { ...user, content: ui === 'zh' ? 'Make a jazz piano groove' : '来一段温暖的爵士钢琴' },
      ]);
      expect(status()).toBe(t(key, ui));
    }
  }
});

it('falls back to English for non-zh/en UI locales without ja/fr/es static stage or receipt tables', () => {
  for (const locale of ['ja-JP', 'fr-CA', 'es', 'ko']) {
    expect(turnStatus('routerStageStructure', locale)).toBe(t('routerStageStructure', 'en'));
    expect(turnStatus('routerStageRouting', locale)).toBe(t('routerStageRouting', 'en'));
    expect(turnStatus('actionsTitle', locale)).toBe(t('actionsTitle', 'en'));
    expect(turnMessage('interrupted', locale)).toBe(t('interrupted', 'en'));
    expect(formatExecutionReceipt(false, { ref: { sessionId: 's', messageId: 'm', turnId: 't' }, status: 'saved', playback: 'played' }, locale))
      .toBe(t('agentRevisionSaved', 'en'));
  }
});

it('keeps dynamic AI operation text in conversation language while static stages follow uiLanguage on retry', () => {
  vi.useFakeTimers();
  env.ui = 'en';
  render({ turnId: 'old', stage: 'composition', operation: '编写和弦' });
  expect(status()).toBe('编写和弦');

  render({ turnId: 'retry', stage: 'submitting' }, [user]);
  expect(status()).toBe('Sending…');

  render({ turnId: 'retry', stage: 'image' }, [user]);
  expect(node.querySelector('[data-live-reply-heading] .soft-blur-layer:not([aria-hidden])')?.textContent)
    .toBe('Looking at the image…');
  expect(node.querySelector('[data-agent-stage-animation="image"]')).not.toBeNull();

  render({ turnId: 'retry', stage: 'search' });
  act(() => { vi.advanceTimersByTime(500); });
  expect(node.querySelector('[data-live-reply-heading] .soft-blur-layer:not([aria-hidden])')?.textContent)
    .toBe('Searching for sounds…');
});

it('uses the tool identity in uiLanguage when a stage is absent', () => {
  env.ui = 'en';
  const previous: ChatMessage = { id: 'p', role: 'progress', content: '上一轮', timestamp: 2, progressKind: 'tool_call' };
  for (const [toolName, key] of [['styleGuide', 'readingStyleGuide'], ['searchSamples', 'searchingSamples'],
    ['readImage', 'routerStageImage'], ['webSearch', 'routerStageWeb'], ['setCode', 'routerStageComposition']]) {
    render({ turnId: toolName }, [user, { ...previous, toolName }]);
    expect(status()).toBe(t(key, 'en'));
  }
  render({ turnId: 'commit' }, [user, { ...previous, progressKind: 'commit' }]);
  expect(status()).toBe('Preparing to play…');
});

it.each([false, true])('renders process labels in uiLanguage while preserving dynamic replies and legacy transfer compatibility (archive: %s)', archive => {
  env.ui = 'en';
  const rawMessages: ChatMessage[] = [
    { ...user, id: 'u0', content: '写一段慢板钢琴', replyLanguage: 'zh-CN' } as ChatMessage,
    { id: 'p0', role: 'progress', timestamp: 2, content: '构思', progressKind: 'router_progress',
      routerProgress: { kind: 'strategy', title: '构思', detail: '用温暖电钢琴起头' } },
    { id: 'o0', role: 'progress', timestamp: 3, content: '编写和弦', progressKind: 'router_progress',
      routerProgress: { kind: 'operation', title: '编写和弦', summary: '铺了一组慢板和弦' } },
    { id: 't0', role: 'progress', timestamp: 4, content: '完成', progressKind: 'router_progress',
      routerProgress: { kind: 'tool', title: '完成', toolAction: 'commit' } },
    { id: 'a0', role: 'assistant', timestamp: 5, content: '已为你写出温暖的慢板钢琴。' },
  ];
  const messages = rawMessages.map(projectChatMessageForTransfer);

  expect('replyLanguage' in messages[0]).toBe(false);
  if (archive) act(() => root.render(<ArchivedConversationView messages={messages}
    onSelectCode={vi.fn()} onPlayCode={vi.fn()} onStopCode={vi.fn()} playingCodeMessageId={null} selectedCodeMessageId={null} />));
  else render(undefined, messages);

  const buttons = Array.from(node.querySelectorAll<HTMLButtonElement>('[data-action-process-toggle]'));
  expect(buttons.map(button => button.querySelector('span')?.textContent)).toEqual(['Process']);
  act(() => { buttons.forEach(button => button.click()); });
  const captions = (kind: string) => Array.from(node.querySelectorAll('[data-router-progress="' + kind + '"] summary'), el => el.textContent);
  expect(captions('strategy')).toEqual(['Ideation']);
  expect(captions('arrangement')).toEqual(['Arrangement']);
  expect(captions('completion')).toEqual(['Completion']);
  expect(node.textContent).toContain('已为你写出温暖的慢板钢琴。');
  expect(t('retry')).toBe('Retry');
});

it('accepts legacy string replyLanguage fields safely and rejects non-string malformed values', () => {
  expect(isSafeChatMessageTransfer({ ...user, replyLanguage: 'zh-CN' })).toBe(true);
  expect(isSafeChatMessageTransfer({ ...user, replyLanguage: 42 })).toBe(false);
});

it('keeps humming analysis fixed field names and feedback controls in uiLanguage while keeping user/assistant text intact', () => {
  env.ui = 'en';
  render(undefined, [
    { ...user, content: '帮我把这段哼唱编出来', humming: hummingAttachment() },
    { id: 'a', role: 'assistant', content: '已按你的哼唱写出主旋律。', timestamp: 5 },
  ]);
  expect(node.querySelector('[data-humming-analysis]')?.textContent).toContain(t('hummingWaveformReadComplete', 'en'));
  expect(node.querySelector('[data-humming-analysis]')?.textContent).toContain(t('hummingReportTempo', 'en'));
  expect(node.textContent).toContain('已按你的哼唱写出主旋律。');
  expect(node.querySelector('button[title="Retry"]')).not.toBeNull();
});

it('renders archived composition reasoning headers in uiLanguage', () => {
  env.ui = 'zh';
  const messages: ChatMessage[] = [
    { ...user, id: 'user0' },
    { id: 'idea0', role: 'progress', progressKind: 'reasoning', content: 'Idea in English', timestamp: 2 },
    { id: 'tool0', role: 'progress', progressKind: 'tool_call', toolName: 'setCode', content: 'Edit', timestamp: 3 },
    { id: 'answer0', role: 'assistant', content: 'OK', timestamp: 4 },
  ];
  act(() => root.render(<ArchivedConversationView messages={messages}
    onSelectCode={vi.fn()} onPlayCode={vi.fn()} onStopCode={vi.fn()} playingCodeMessageId={null} selectedCodeMessageId={null} />));
  expect(Array.from(node.querySelectorAll('[data-reasoning-header]'), entry => entry.textContent))
    .toEqual(['构思过程']);
});

it.each([false, true])('shows static stage updates immediately without prose batching delay (mobile: %s)', mobile => {
  vi.useFakeTimers();
  env.mobile = mobile;
  env.ui = 'en';
  render({ turnId: 'next', stage: 'submitting' });
  expect(status()).toBe('Sending…');
  render({ turnId: 'next', stage: 'structure', reply: '第一段\n\n' }, [user]);
  expect(node.querySelector('[data-live-reply-heading] .soft-blur-layer:not([aria-hidden])')?.textContent)
    .toBe('Thinking…');
  expect(node.querySelector('[data-live-router-reply]')).toBeNull();
  act(() => vi.advanceTimersByTime(400));
  expect(node.querySelector('[data-live-router-reply]')?.textContent).toContain('第一段');
});

it.each([false, true])('re-renders static notices live when uiLanguage switches while keeping AI prose unchanged (archive: %s)', archive => {
  const turns: Array<Omit<ChatMessage, 'role' | 'timestamp'>> = [
    { id: 'a-stop', content: 'Interrupted', systemNotice: 'interrupted' },
    { id: 'a-err', content: '请求未能完成，请稍后重试。', systemNotice: 'agentResponseFailed' },
    { id: 'a-auth', content: 'Your session has expired. Please sign in and try again.', systemNotice: 'agentAuthRequired' },
    { id: 'a-rate', content: 'Too many requests. Please wait a moment and try again.', systemNotice: 'agentRateLimited' },
    { id: 'a-long', content: 'This conversation is too long. Start a new session to continue.', systemNotice: 'agentContextTooLong' },
    { id: 'a-timeout', content: 'The request timed out. Please try again.', systemNotice: 'agentTimeout' },
    { id: 'a-net', content: 'Connection failed. Check your network and try again.', systemNotice: 'agentNetworkError' },
    { id: 'a-saved', content: '已保存音乐修改。\n\n修改已保存，播放失败。', systemNotice: 'agentRevisionSaved', playbackFailedNotice: true },
    { id: 'a-created', content: 'New composition saved.', systemNotice: 'agentRouterCreated' },
    { id: 'a-create-failed', content: 'I couldn’t finish the piece. Please try again.', systemNotice: 'agentRouterCreateFailed' },
    { id: 'a-nochange', content: '本轮没有产生新的作品改动。', systemNotice: 'agentRouterNoChange' },
    { id: 'a-failed', content: '本轮未能完成改动，已保留当前版本。', systemNotice: 'agentRouterExecutionFailed' },
    { id: 'a-stale', content: '作品在处理期间已更新，请基于当前版本重试。', systemNotice: 'agentRevisionStale' },
    { id: 'a-recovered', content: '上次处理已中断，你可以重试。', systemNotice: 'agentTurnRecovered' },
    { id: 'a-codex-turn', content: '本轮已中断，结果待核对。', systemNotice: 'codexTurnUnconfirmed' },
    { id: 'a-codex-save', content: '已采用修订，保存状态待核对。', systemNotice: 'codexSaveUnconfirmed' },
    { id: 'a-codex-playback', content: '修订已保存，播放状态待核对。', systemNotice: 'codexPlaybackUnconfirmed' },
    { id: 'a-codex-candidate', content: '候选已确认，未核实本机保存和播放结果。', systemNotice: 'codexCandidateUnconfirmed' },
    { id: 'a-manual', content: '已在编辑器中手动修改代码。', systemNotice: 'manualEditSaved', manualEdit: true },
    { id: 'a-manual-legacy', content: '已在编辑器中手动修改代码', manualEdit: true },
    { id: 'a-unknown-key', content: 'Readable legacy fallback text', systemNotice: 'futureUnknownNotice' as ChatMessage['systemNotice'] },
    { id: 'a-synth-playback-failed', content: '已调低鼓声。\n\n修改已保存，播放失败。', playbackFailedNotice: true },
    { id: 'a-quoted-prose', content: '这是原文：\n\n修改已保存，播放失败。' },
    { id: 'a-prose', content: '已为你保留温和的电钢琴铺底。' },
  ];
  const messages: ChatMessage[] = turns.flatMap((reply, index): ChatMessage[] => [
    { ...user, id: 'u-' + index, content: 'turn ' + index, timestamp: index * 2 + 1 },
    { ...reply, role: 'assistant', timestamp: index * 2 + 2 },
  ]);
  const renderView = () => {
    if (archive) {
      act(() => root.render(<ArchivedConversationView messages={messages}
        onSelectCode={vi.fn()} onPlayCode={vi.fn()} onStopCode={vi.fn()} playingCodeMessageId={null} selectedCodeMessageId={null} />));
    } else {
      render(undefined, messages);
    }
  };

  env.ui = 'zh';
  renderView();
  expect(node.textContent).toContain('已中断');
  expect(node.textContent).not.toContain('Interrupted');
  expect(node.textContent).toContain('请求未能完成，请稍后重试。');
  expect(node.textContent).toContain('登录状态已失效，请重新登录后重试。');
  expect(node.textContent).toContain('请求过于频繁，请稍后再试。');
  expect(node.textContent).toContain('当前对话内容过长，请新建会话后继续。');
  expect(node.textContent).toContain('响应超时，请稍后重试。');
  expect(node.textContent).toContain('网络连接失败，请检查网络后重试。');
  expect(node.textContent).toContain('已保存音乐修改。');
  expect(node.textContent).toContain('修改已保存，播放失败。');
  expect(node.textContent).toContain('已保存新作品。');
  expect(node.textContent).toContain('这次没能完成创作，请重试。');
  expect(node.textContent).toContain('本轮没有产生新的作品改动。');
  expect(node.textContent).toContain('本轮未能完成改动，已保留当前版本。');
  expect(node.textContent).toContain('作品在处理期间已更新，请基于当前版本重试。');
  expect(node.textContent).toContain('上次处理已中断，你可以重试。');
  expect(node.textContent).toContain('本轮已中断，结果待核对。');
  expect(node.textContent).toContain('已采用修订，保存状态待核对。');
  expect(node.textContent).toContain('修订已保存，播放状态待核对。');
  expect(node.textContent).toContain('候选已确认，未核实本机保存和播放结果。');
  if (archive) expect(node.textContent).toContain('已在编辑器中手动修改代码。');
  expect(node.textContent).toContain('Readable legacy fallback text');
  expect(node.textContent).not.toContain('futureUnknownNotice');
  expect(node.textContent).toContain('已调低鼓声。');
  expect(node.textContent).toContain('这是原文：');
  expect(node.textContent).toContain('已为你保留温和的电钢琴铺底。');

  env.ui = 'en';
  renderView();
  expect(node.textContent).toContain('Interrupted');
  expect(node.textContent).not.toContain('已中断');
  expect(node.textContent).toContain('Something went wrong. Please try again.');
  expect(node.textContent).not.toContain('请求未能完成，请稍后重试。');
  expect(node.textContent).toContain('Your session has expired. Please sign in and try again.');
  expect(node.textContent).toContain('Too many requests. Please wait a moment and try again.');
  expect(node.textContent).toContain('This conversation is too long. Start a new session to continue.');
  expect(node.textContent).toContain('The request timed out. Please try again.');
  expect(node.textContent).toContain('Connection failed. Check your network and try again.');
  expect(node.textContent).toContain('Music revision saved.');
  expect(node.textContent).toContain('Changes saved. Playback failed.');
  expect(node.textContent).toContain('New composition saved.');
  expect(node.textContent).toContain('I couldn’t finish the piece. Please try again.');
  expect(node.textContent).toContain('This turn produced no changes to the composition.');
  expect(node.textContent).toContain('The edit could not be completed. Your current version is preserved.');
  expect(node.textContent).toContain('The composition changed during this turn. Retry from the current version.');
  expect(node.textContent).toContain('The last turn was interrupted. You can retry it.');
  expect(node.textContent).toContain('The turn was interrupted. Its result is unconfirmed.');
  expect(node.textContent).toContain('Revision applied. Save status is unconfirmed.');
  expect(node.textContent).toContain('Revision saved. Playback is unconfirmed.');
  expect(node.textContent).toContain('Candidate accepted. Local save and playback are unconfirmed.');
  if (archive) expect(node.textContent).toContain('Edited the code in the editor.');
  expect(node.textContent).toContain('Readable legacy fallback text');
  expect(node.textContent).not.toContain('futureUnknownNotice');
  // Real playback-failed notice on synthesized prose switches while prose stays original.
  expect(node.textContent).toContain('已调低鼓声。');
  // Unmarked normal AI prose quoting the exact phrase must NEVER be rewritten.
  const quotedText = Array.from(node.querySelectorAll('[data-message-id="a-quoted-prose"], [data-favorites-turn="a-quoted-prose"]'))
    .map(el => el.textContent)
    .join('');
  expect(quotedText).toContain('这是原文：');
  expect(quotedText).toContain('修改已保存，播放失败。');
  expect(quotedText).not.toContain('Changes saved. Playback failed.');
  // AI-generated prose stays untouched in its original language.
  expect(node.textContent).toContain('已为你保留温和的电钢琴铺底。');
});

it('renders Codex stages (scoring, adjusting, mixing, preview) and initial submitting/preparing in uiLanguage without ellipsis lock', () => {
  const cases = [
    ['submitting', '正在提交…', 'Sending…'],
    ['preparing', '正在准备附件…', 'Preparing attachments…'],
    ['routing', '正在理解…', 'Figuring out what you need…'],
    ['scoring', '正在编排…', 'Arranging…'],
    ['adjusting', '正在编排…', 'Arranging…'],
    ['mixing', '正在编排…', 'Arranging…'],
    ['preview', '正在试听…', 'Listening…'],
  ] as const;

  const activeStatus = () => node.querySelector('[data-live-reply-heading] .soft-blur-layer:not([aria-hidden])')?.textContent?.trim();

  for (const [stage, zhLabel, enLabel] of cases) {
    env.ui = 'zh';
    render({ turnId: `codex-zh-${stage}`, stage });
    expect(activeStatus()).toBe(zhLabel);
    expect(activeStatus()).not.toBe('…');

    env.ui = 'en';
    render({ turnId: `codex-en-${stage}`, stage });
    expect(activeStatus()).toBe(enLabel);
    expect(activeStatus()).not.toBe('…');
  }
});

it('distinguishes blank new piece failure from existing piece failure and validates transfer allowlist for all new SystemNoticeKeys', () => {
  expect(formatExecutionReceipt(true, { ref: { sessionId: 's', messageId: 'm', turnId: 't' }, status: 'failed', playback: 'not_attempted' }, 'zh'))
    .toBe('这次没能完成创作，请重试。');
  expect(formatExecutionReceipt(true, { ref: { sessionId: 's', messageId: 'm', turnId: 't' }, status: 'failed', playback: 'not_attempted' }, 'en'))
    .toBe('I couldn’t finish the piece. Please try again.');
  expect(formatExecutionReceipt(false, { ref: { sessionId: 's', messageId: 'm', turnId: 't' }, status: 'failed', playback: 'not_attempted' }, 'zh'))
    .toBe('本轮未能完成改动，已保留当前版本。');

  for (const key of [
    'agentRouterCreateFailed',
    'agentAuthRequired',
    'agentRateLimited',
    'agentContextTooLong',
    'agentTimeout',
    'agentNetworkError',
    'manualEditSaved',
    'codexTurnUnconfirmed',
    'codexSaveUnconfirmed',
    'codexPlaybackUnconfirmed',
    'codexCandidateUnconfirmed',
    'codexTurnFailed',
    'codexServiceUnavailable',
    'codexSignInRequired',
    'codexPermissionDenied',
    'codexUsageLimitExceeded',
    'codexServiceNotReady',
    'codexModelUnavailable',
    'codexReplyFailed',
    'codexReplyTimeout',
    'codexRequestTooLarge',
    'codexImageReadFailed',
    'codexImageUnsupported',
    'codexRecordingNotFound',
    'codexHummingFailed',
    'codexHummingSettingsChanged',
    'codexMaterialUnavailable',
    'codexBusy',
    'codexUpdatedInAnotherTab',
    'codexCheckPreviousResult',
    'codexSessionDeleted',
  ] as const) {
    expect(isSafeChatMessageTransfer({ ...user, role: 'assistant', systemNotice: key })).toBe(true);
  }
  expect(isSafeChatMessageTransfer({ ...user, role: 'assistant', systemNotice: 'unknownFutureKey' })).toBe(false);
});
