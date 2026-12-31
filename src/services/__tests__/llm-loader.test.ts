import { setImmediate as nextTurn } from 'node:timers/promises';
import { Script } from 'node:vm';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import loaderSource from '../llm-loader.ts?raw';

type Loader = typeof import('../llm-loader');
type TurnRequest = Parameters<Loader['runConversationTurn']>[0];

function request(text: string, signal = new AbortController().signal): TurnRequest {
  return {
    ref: { sessionId: 's', messageId: 'm', turnId: 't' },
    text, entryPoint: 'chat', current: { code: '' }, signal,
  } as TurnRequest;
}

function mockRuntime() {
  return { runConversationTurn: vi.fn(), chatOnce: vi.fn(), resetClient: vi.fn() };
}

// Exercise the regular ES module path for the two forwarding contracts.
async function importLoader() {
  vi.resetModules();
  const runtime = mockRuntime();
  vi.doMock('../llm', () => runtime);
  onTestFinished(() => { vi.doUnmock('../llm'); });
  return { loader: await import('../llm-loader'), runtime };
}

// A Vitest factory counts module evaluations, which can be cached across
// imports. Compile the real loader once and give each cache test a fresh
// module with a private require to observe every attempt to import('./llm').
const script = new Script(transpileModule(loaderSource, {
  compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.CommonJS, esModuleInterop: false },
}).outputText, { filename: 'llm-loader.js' });

function coldLoader() {
  const runtime = mockRuntime();
  const acquire = vi.fn(async () => runtime);
  const loader = {} as Loader;
  script.runInNewContext({
    exports: loader,
    require(id: string) {
      if (id !== './llm') throw new Error(`Unexpected loader dependency: ${id}`);
      return acquire();
    },
  });

  function delayLoad() {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    acquire.mockImplementation(async () => {
      await gate;
      return runtime;
    });
    return release;
  }

  return { loader, runtime, acquire, delayLoad };
}

describe('llm-loader', () => {
  it('resetClient before load stays sync and does not import the runtime', async () => {
    const { loader, runtime, acquire } = coldLoader();
    expect(loader.resetClient()).toBeUndefined();
    await nextTurn();
    expect(acquire).not.toHaveBeenCalled();
    expect(runtime.resetClient).not.toHaveBeenCalled();
  });

  it('resetClient after load clears the runtime clients synchronously', async () => {
    const { loader, runtime } = coldLoader();
    await loader.chatOnce('sys', 'user');
    expect(runtime.resetClient).not.toHaveBeenCalled();
    loader.resetClient();
    expect(runtime.resetClient).toHaveBeenCalledTimes(1);
  });

  it('merges concurrent first loads into one runtime acquisition and forwards both turns', async () => {
    const { loader, runtime, acquire, delayLoad } = coldLoader();
    const release = delayLoad();
    const first = request('a');
    const second = request('b');
    const pending = Promise.all([loader.runConversationTurn(first), loader.runConversationTurn(second)]);
    try {
      await nextTurn();
      expect(acquire).toHaveBeenCalledTimes(1);
      expect(runtime.runConversationTurn).not.toHaveBeenCalled();
    } finally {
      release();
    }
    await pending;
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(runtime.runConversationTurn).toHaveBeenCalledTimes(2);
    expect(runtime.runConversationTurn).toHaveBeenCalledWith(first);
    expect(runtime.runConversationTurn).toHaveBeenCalledWith(second);
  });

  it('forwards the request to runConversationTurn as given', async () => {
    const { loader, runtime } = await importLoader();
    runtime.runConversationTurn.mockResolvedValue({ kind: 'reply', route: 'reply', text: 'ok' });
    const turn = request('instruction');
    await expect(loader.runConversationTurn(turn)).resolves.toEqual({ kind: 'reply', route: 'reply', text: 'ok' });
    expect(runtime.runConversationTurn).toHaveBeenCalledWith(turn);
  });

  it('keeps chatOnce call shape (system, user, opts)', async () => {
    const { loader, runtime } = await importLoader();
    runtime.chatOnce.mockResolvedValue('reply');
    await expect(loader.chatOnce('s', 'u', { temperature: 0.2, maxTokens: 10 })).resolves.toBe('reply');
    expect(runtime.chatOnce).toHaveBeenCalledWith('s', 'u', { temperature: 0.2, maxTokens: 10 });
  });

  it('aborts during module load without sending a request', async () => {
    const { loader, runtime, acquire, delayLoad } = coldLoader();
    const release = delayLoad();
    const controller = new AbortController();
    const pending = loader.runConversationTurn(request('a', controller.signal));
    try {
      await nextTurn();
      expect(acquire).toHaveBeenCalledTimes(1);
      controller.abort();
    } finally {
      release();
    }
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(runtime.runConversationTurn).not.toHaveBeenCalled();
  });

  it('drops a rejected import and retries only on the next request', async () => {
    const { loader, runtime, acquire } = coldLoader();
    const failure = new Error('chunk unavailable');
    acquire.mockRejectedValueOnce(failure);
    await expect(loader.runConversationTurn(request('a'))).rejects.toBe(failure);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(runtime.runConversationTurn).not.toHaveBeenCalled();

    const retry = request('b');
    runtime.runConversationTurn.mockResolvedValue({ kind: 'reply', route: 'reply', text: 'ok' });
    await expect(loader.runConversationTurn(retry)).resolves.toMatchObject({ text: 'ok' });
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(runtime.runConversationTurn).toHaveBeenCalledTimes(1);
    expect(runtime.runConversationTurn).toHaveBeenCalledWith(retry);
  });

  it('forwards the next turn after a runtime call fails without retrying the failed turn', async () => {
    const { loader, runtime, acquire } = coldLoader();
    runtime.runConversationTurn.mockRejectedValueOnce(new Error('network down'));
    await expect(loader.runConversationTurn(request('a'))).rejects.toThrow('network down');
    expect(runtime.runConversationTurn).toHaveBeenCalledTimes(1);

    runtime.runConversationTurn.mockResolvedValue({ kind: 'reply', route: 'reply', text: 'ok' });
    await expect(loader.runConversationTurn(request('b'))).resolves.toMatchObject({ text: 'ok' });
    expect(runtime.runConversationTurn).toHaveBeenCalledTimes(2);
    expect(acquire).toHaveBeenCalledTimes(1);
  });

  it('preloads the runtime without starting a turn or a chat', async () => {
    const { loader, runtime, acquire } = coldLoader();
    const loaded = await loader.loadLlmRuntime();
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(loaded.runConversationTurn).toBe(runtime.runConversationTurn);
    expect(runtime.runConversationTurn).not.toHaveBeenCalled();
    expect(runtime.chatOnce).not.toHaveBeenCalled();
  });
});
