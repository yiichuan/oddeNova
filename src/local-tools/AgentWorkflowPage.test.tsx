// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../hooks/useChat';
import type { LiveRouterProgress } from '../agent/progress';
import type { ConversationRequest } from '../services/llm';
import { changeImageOwner } from '../lib/image-owner';
import AgentWorkflowPage from './AgentWorkflowPage';

const { run, audio, image, conversation } = vi.hoisted(() => ({
  run: vi.fn(),
  audio: { setRoot: vi.fn(), setCode: vi.fn(), stop: vi.fn(), pause: vi.fn(), play: vi.fn(async () => true),
    engineReady: true, engineStatus: 'ready' },
  image: { id: 'original', name: 'original.jpg', path: 'owner/original.jpg', width: 100, height: 100, size: 100, mimeType: 'image/jpeg' },
  conversation: { liveRouterProgress: undefined as LiveRouterProgress | undefined, messages: [] as ChatMessage[], onRetry: vi.fn(), onRollback: vi.fn(), onBranch: vi.fn() },
}));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }));
vi.mock('../hooks/useStrudel', () => ({ useStrudel: () => audio }));
vi.mock('../hooks/useDailySuggestions', () => ({ useDailySuggestions: () => [] }));
vi.mock('../hooks/useSuggestions', () => ({ useSuggestions: () => ({ suggestions: [], startersOnly: false }) }));
vi.mock('../services/llm-config', () => ({
  allowProviderChoice: vi.fn(), getActiveModelConfig: () => ({ provider: 'test', model: 'test' }),
  hasApiKeyConfigured: () => true, getActiveProvider: () => 'test',
}));
vi.mock('../services/llm-loader', () => ({ runConversationTurn: run, resetClient: vi.fn() }));
vi.mock('../services/airjelly', () => ({ checkAirJellyAvailable: async () => false, fetchMoodContext: vi.fn() }));
vi.mock('../components/overlays/AccountModal', () => ({ default: () => null }));
vi.mock('../components/overlays/ApiKeyModal', () => ({ default: () => null }));
vi.mock('./AgentTraceTimeline', () => ({ default: () => null }));
vi.mock('../components/conversation/ConversationView', () => ({
  default: (props: typeof conversation) => { Object.assign(conversation, props); return null; },
}));
vi.mock('../lib/humming-storage', () => ({
  readHummingDrafts: async () => ({ takes: [], missing: false, version: null }), deleteHummingDataForSession: async () => {},
}));
vi.mock('../lib/image-cache', () => ({ previewImageUrl: vi.fn(() => new Promise(() => {})) }));
vi.mock('../lib/image-preview-memory', () => ({ rememberUploadedImagePreview: async () => {}, uploadedImagePreview: () => undefined }));
vi.mock('../lib/image-attachments', () => ({ uploadImage: async () => image, SIGN_IN_REQUIRED_MESSAGE: 'sign in' }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let el: HTMLElement;
const text = () => el.querySelector('textarea')!;
const attached = () => !!el.querySelector('[title^="Remove"]');
function edit(value: string) {
  const field = text();
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function send(value: string, img = false) {
  edit(value);
  if (img) {
    const file = el.querySelector('input[type=file]')!;
    Object.defineProperty(file, 'files', { configurable: true, value: [new File(['image'], 'test.png', { type: 'image/png' })] });
    await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })); });
  }
  await act(async () => { el.querySelector<HTMLButtonElement>('button[type=submit]')!.click(); });
}
beforeEach(async () => {
  changeImageOwner('owner');
  run.mockReset().mockResolvedValue({ kind: 'reply', route: 'reply', text: 'OK', replyLanguage: 'en' });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => { root.render(<AgentWorkflowPage />); });
});
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); });

it('retries a received failure with its own attachment, leaving unrelated composer text alone', async () => {
  run.mockRejectedValueOnce(new Error('provider error'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await send('first', true);
  const reply = conversation.messages.at(-1)!;
  expect(reply.failure).toBeDefined();
  expect(text().value).toBe('');
  expect(attached()).toBe(false);
  edit('unrelated');
  await act(async () => { conversation.onRetry(reply.id); });
  expect(conversation.messages.at(-1)?.content).toBe('OK');
  expect(run.mock.calls[1][0].ref.messageId).toBe(run.mock.calls[0][0].ref.messageId);
  expect(run.mock.calls[1][0].ref.turnId).not.toBe(run.mock.calls[0][0].ref.turnId);
  expect(run.mock.calls[1][0].images).toEqual([image]);
  expect(text().value).toBe('unrelated');
  await send('next');
  expect(run.mock.calls.at(-1)?.[0].images).toBeUndefined();
});

it('identifies the built-in workflow independently of its selected model', () => {
  expect(el.querySelector('h1')?.textContent).toBe('内置 Agent 工作流');
});

it('does not carry a rollback attachment into a branch', async () => {
  await send('first');
  await send('second', true);
  const old = conversation.messages.findLast(message => message.role === 'user')!;
  await act(async () => { conversation.onRollback(old.id); });
  expect(text().value).toBe('second');
  expect(attached()).toBe(true);
  await act(async () => { conversation.onBranch(conversation.messages.at(-1)!.id); });
  expect(text().value).toBe('');
  expect(attached()).toBe(false);
});

it('consumes the submitted image even for a clarification', async () => {
  run.mockResolvedValueOnce({ kind: 'execute', status: 'no_change', created: false,
    result: { code: '', clarification: 'Which image?', iterations: 1, committed: false } });
  await send('first', true);
  expect(conversation.messages.at(-1)?.content).toBe('Which image?');
  expect(text().value).toBe('');
  expect(attached()).toBe(false);
});

it('resets the live language for each attempt and stores it on the right user message', async () => {
  let request!: ConversationRequest;
  let finish!: () => void;
  for (const [index, language] of ['en', 'zh'].entries()) {
    run.mockImplementationOnce((input: ConversationRequest) => {
      request = input;
      input.onProgress?.({ kind: 'router_stage', stage: 'routing' });
      return new Promise(resolve => {
        finish = () => resolve({ kind: 'reply', route: 'reply', text: language, replyLanguage: language });
      });
    });
    await send('same');
    expect(conversation.liveRouterProgress).toMatchObject({ replyLanguage: null, stage: 'routing' });
    const previous = run.mock.calls[0][0];
    if (index) act(() => {
      previous.onReplyLanguage('ja');
      previous.onLanguagePreview('ja');
    });
    expect(conversation.liveRouterProgress?.replyLanguage).toBeNull();
    act(() => request.onLanguagePreview?.(language));
    expect(conversation.liveRouterProgress).toMatchObject({ replyLanguage: language, stage: 'routing' });
    expect(conversation.messages.at(-1)?.replyLanguage).toBeUndefined();
    act(() => {
      request.onReplyLanguage?.(language);
      request.onLanguagePreview?.(null);
      request.onProgress?.({ kind: 'router_stage', stage: 'search' });
    });
    expect(conversation.liveRouterProgress).toMatchObject({ replyLanguage: language, stage: 'search' });
    await act(async () => finish());
    expect(conversation.liveRouterProgress).toBeUndefined();
  }
  expect(conversation.messages.filter(m => m.role === 'user').map(m => m.replyLanguage)).toEqual(['en', 'zh']);
});
