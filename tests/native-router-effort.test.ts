import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MusicService } from '../server/codex/service';
import { Project } from '../server/codex/project';
import { defaultRouterSettings, type RouterSettings } from '../shared/studio-agent';

import type { ToolRequest, ToolResponse } from '../server/codex/rpc';
import { NativeRouter } from '../server/codex/native-router';

type Call = (request: ToolRequest) => Promise<ToolResponse>;
let simulate: ((call: Call) => Promise<string>) | undefined;
const registrations: unknown[] = [];
const turns: { threadId: string; model: string; effort: string }[] = [];
vi.mock('../server/codex/rpc', () => ({
  Rpc: class extends EventEmitter {
    onTool?: Call;
    async connect() {}
    async close() {}
    async request(method: string, params: typeof turns[number]) {
      if (method === 'config/read') return { config: {} };
      if (method.startsWith('thread/')) {
        expect(params).toMatchObject({ modelProvider: 'deepseek' });
        if (method === 'thread/start') registrations.push(params);
        if (method === 'thread/resume') expect(params.threadId).toBe('t');
        return { thread: { id: 't' } };
      }
      if (method !== 'turn/start') throw Error(method);
      expect(params).not.toHaveProperty('outputSchema');
      turns.push(params);
      const text = simulate ? await simulate(this.onTool!) : 'ok';
      this.emit('event', 'item/completed', { threadId: 't', item: { type: 'agentMessage', text } });
      this.emit('event', 'turn/completed', { threadId: 't', turn: { status: 'completed' } });
    }
  },
}));

it('pins DeepSeek phase settings for one thread and refreshes them on the next turn', async () => {
  turns.length = 0;
  const custom: RouterSettings = {
    decision: { model: 'deepseek-v4-pro', effort: 'high' },
    progress: { model: 'deepseek-flash', effort: 'none' },
    delivery: { model: 'deepseek-v4-pro', effort: 'low' },
  };
  let settings = custom;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'router-test-')));
  const sessionId = '["user:a","song"]';
  const project = new Project(root, sessionId);
  const service = new MusicService(root, {
    defaultAgent: async () => ({ engine: 'codex', provider: 'deepseek', model: 'deepseek-flash', router: settings }),
  });
  const onSession = vi.fn();
  try {
    await project.load(true);
    project.state.agent = { engine: 'codex', router: defaultRouterSettings };
    await project.save();
    for (const runId of ['first', 'next']) {
      let sequence = 0;
      for (const phase of ['decision', 'progress', 'delivery']) {
        await service.wakeRouter({ sessionId, onSession, adminId: 'a', runId, webTurnId: runId, sequence: ++sequence,
          phase, locale: 'zh', input: '{}' }, new AbortController().signal, vi.fn(), 'dummy');
        settings = defaultRouterSettings;
      }
    }
    expect(onSession.mock.calls).toEqual([[false], [false]]);
    expect(turns.map(({ model, effort }) => ({ model, effort }))).toEqual([
      ...Object.values(custom), ...Object.values(defaultRouterSettings),
    ]);
    expect(turns.every(turn => turn.threadId === 't')).toBe(true);
  } finally {
    await service.router.drain();
    await rm(root, { recursive: true, force: true });
  }
});

const parameters = { type: 'object', required: ['url'], properties: { url: { type: 'string' } } };
const tools = [
  { name: 'readWebPage', parameters },
  { name: 'executeSession', parameters: { type: 'object', properties: {} } },
];
const nativeWake = {
  sessionId: '["user:a","song"]', adminId: 'a', webTurnId: 'web', runId: 'test', sequence: 1,
  phase: 'decision', locale: 'zh' as const, input: JSON.stringify({ functions: tools, instructions: '本轮任务' }),
};
const page = { threadId: 't', turnId: 'turn', tool: 'readWebPage', arguments: { url: 'https://example.org/' } };

it('registers actual schemas, returns reader evidence and accepts a single native delegation', async () => {
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const read = vi.fn(async () => ({ success: true, text: 'page evidence' }));
  const onDecisionFailure = vi.fn();
  simulate = async call => {
    await expect(call({ ...page, threadId: 'other' })).rejects.toThrow('invalid_router_call');
    expect(await call({ ...page, arguments: {} })).toMatchObject({ success: false });
    expect(await call(page)).toEqual({ success: true, text: 'page evidence' });
    expect(await call({ ...page, tool: 'executeSession', arguments: {} })).toMatchObject({ success: true });
    await expect(call(page)).rejects.toThrow('invalid_router_call');
    return 'ignored';
  };
  try {
    const result = await router.wake({ ...nativeWake, read, onDecisionFailure }, AbortSignal.timeout(5000), vi.fn(), 'dummy');
    expect(JSON.parse(result)).toEqual({ name: 'executeSession', arguments: {} });
    expect(registrations.at(-1)).toMatchObject({ developerInstructions: expect.stringContaining('本轮任务'),
      dynamicTools: tools.map(tool => ({ name: tool.name, inputSchema: tool.parameters })) });
    expect(read).toHaveBeenCalledOnce();
    expect(onDecisionFailure).toHaveBeenCalledOnce();
  } finally { simulate = undefined; await router.drain(); }
});

it('shares three corrections across invalid native calls and text masquerading as a delegation', async () => {
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const onDecisionFailure = vi.fn();
  const read = vi.fn();
  simulate = async call => {
    await call({ ...page, arguments: {} });
    return JSON.stringify({ name: 'executeSession', arguments: {} });
  };
  try {
    await expect(router.wake({ ...nativeWake, read, onDecisionFailure }, AbortSignal.timeout(5000), vi.fn(), 'dummy'))
      .rejects.toThrow('decision_invalid');
    expect(onDecisionFailure.mock.calls.map(([f]) => f.retryCount)).toEqual([0, 1, 2, 3]);
    expect(read).not.toHaveBeenCalled();
  } finally { simulate = undefined; await router.drain(); }
});
