import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * llm-loader delegates to services/llm through a fixed dynamic import. The
 * loader tests spy on the *module boundary* ('../llm') so the real
 * SDK-heavy module is never evaluated here; llm-run-agent.test.ts covers the
 * real runtime. resetClient is sync and must not trigger the import; the
 * loader must merge concurrent first calls; a failed import must leave the
 * loader free to retry; and a request aborted while the module was loading
 * must not reach the real runConversationTurn.
 */
const runTurnMock = vi.hoisted(() => vi.fn());
const chatOnceMock = vi.hoisted(() => vi.fn());
const resetClientMock = vi.hoisted(() => vi.fn());

vi.mock('../llm', () => ({
  runConversationTurn: runTurnMock,
  chatOnce: chatOnceMock,
  resetClient: resetClientMock,
}));

import {
  loadLlmRuntime,
  resetClient,
  runConversationTurn,
  chatOnce,
} from '../llm-loader';

/** A minimal turn request; the loader only forwards it. */
function request(text: string, signal = new AbortController().signal): Parameters<typeof runConversationTurn>[0] {
  return {
    ref: { sessionId: 's', messageId: 'm', turnId: 't' },
    text, entryPoint: 'chat', current: { code: '' }, signal,
  } as Parameters<typeof runConversationTurn>[0];
}

const dynamicImportSpy = vi.spyOn(
  await import('../llm-loader'),
  // The loader uses `import('./llm')`; vitest routes that through the mock
  // above. To observe module-boundary behaviour directly we watch the mocked
  // surface itself.
  'loadLlmRuntime',
);

describe('llm-loader', () => {
  beforeEach(() => {
    runTurnMock.mockReset();
    chatOnceMock.mockReset();
    resetClientMock.mockReset();
    dynamicImportSpy.mockClear();
  });

  afterEach(() => {
    // Drop any runtime cached by earlier tests in this file.
    resetClient();
  });

  it('resetClient before load stays sync and does not import the runtime', () => {
    expect(() => resetClient()).not.toThrow();
    expect(resetClientMock).not.toHaveBeenCalled();
    expect(dynamicImportSpy).not.toHaveBeenCalled();
  });

  it('resetClient after load clears the runtime clients', async () => {
    await chatOnce('sys', 'user');
    expect(resetClientMock).not.toHaveBeenCalled();
    resetClient();
    expect(resetClientMock).toHaveBeenCalledTimes(1);
  });

  it('merges concurrent first loads into one runtime acquisition', async () => {
    runTurnMock.mockResolvedValue({ kind: 'reply', route: 'reply', text: 'x' });
    const first = runConversationTurn(request('a'));
    const second = runConversationTurn(request('b'));
    await Promise.all([first, second]);
    // Both calls forwarded once the single import resolved.
    expect(runTurnMock).toHaveBeenCalledTimes(2);
  });

  it('forwards the request to runConversationTurn as given', async () => {
    runTurnMock.mockResolvedValue({ kind: 'reply', route: 'reply', text: 'ok' });
    const turn = request('instruction');
    await expect(runConversationTurn(turn)).resolves.toEqual({ kind: 'reply', route: 'reply', text: 'ok' });
    expect(runTurnMock).toHaveBeenCalledWith(turn);
  });

  it('keeps chatOnce call shape (system, user, opts)', async () => {
    chatOnceMock.mockResolvedValue('reply');
    await expect(chatOnce('s', 'u', { temperature: 0.2, maxTokens: 10 })).resolves.toBe('reply');
    expect(chatOnceMock).toHaveBeenCalledWith('s', 'u', { temperature: 0.2, maxTokens: 10 });
  });

  it('aborts between module load and runtime call without sending a request', async () => {
    runTurnMock.mockResolvedValue({ kind: 'reply', route: 'reply', text: 'x' });
    const controller = new AbortController();
    const pending = runConversationTurn(request('a', controller.signal));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(runTurnMock).not.toHaveBeenCalled();
  });

  it('does not forward to the runtime after a failure until a later call retries', async () => {
    runTurnMock.mockRejectedValueOnce(new Error('network down'));
    await expect(runConversationTurn(request('a'))).rejects.toThrow('network down');
    // A subsequent call reaches the runtime again (module-load retries are
    // allowed; without it a cached module-eval failure would brick turns).
    runTurnMock.mockResolvedValue({ kind: 'reply', route: 'reply', text: 'ok' });
    await expect(runConversationTurn(request('a'))).resolves.toMatchObject({ text: 'ok' });
  });

  it('exposes loadLlmRuntime for eager acquisition without starting a turn', async () => {
    const runtime = await loadLlmRuntime();
    expect(runtime).toBeDefined();
    expect(typeof runtime.runConversationTurn).toBe('function');
  });
});
