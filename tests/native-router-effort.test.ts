import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MusicService } from '../server/codex/service';
import { Project } from '../server/codex/project';
import { defaultRouterSettings, type RouterSettings } from '../shared/codex-agent';

import type { ToolRequest, ToolResponse } from '../server/codex/rpc';
import { NativeRouter, requestedImageNumbers, routerInstructions } from '../server/codex/native-router';
import { Research } from '../server/codex/research';

type Call = (request: ToolRequest) => Promise<ToolResponse>;
let simulate: ((call: Call) => Promise<string>) | undefined;
const registrations: unknown[] = [];
const turns: {
  threadId: string; model: string; effort: string;
  additionalContext: { router_phase: { kind: string; value: string } };
  input: { text: string }[];
}[] = [];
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
    expect(registrations.at(-1)).toMatchObject({ developerInstructions: routerInstructions.zh,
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
    expect(turns.at(-1)?.additionalContext.router_phase.value).toContain('上次决策未通过校验');
  } finally { simulate = undefined; await router.drain(); }
});

it.each(['zh', 'en'] as const)('sends each phase through turn context on the same thread (%s)', async locale => {
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const phases = ['decision', 'progress', 'progress', 'delivery'];
  const start = turns.length;
  try {
    for (const [index, phase] of phases.entries()) {
      const messages = [{ role: 'user', content: String(index) }];
      const input = JSON.stringify({ phase: 'ignored', instructions: 'template-' + phase, messages });
      await router.wake({ ...nativeWake, phase, locale, input, sequence: index + 1 }, AbortSignal.timeout(5000), vi.fn(), 'dummy');
      const turn = turns[start + index];
      expect(turn.additionalContext).toEqual({
        router_phase: { kind: 'application', value: phase + '\n' + 'template-' + phase },
      });
      expect(JSON.parse(turn.input[0].text)).toEqual({ phase, messages });
    }
    expect(registrations.at(-1)).toMatchObject({ developerInstructions: routerInstructions[locale] });
  } finally { await router.drain(); }
});

it('merges same-wave overlapping refusals and stops drive on 2nd independent violation via rpc.onTool with zero underlying read calls', async () => {
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const read = vi.fn(async () => ({ success: true, text: JSON.stringify({ url: 'https://example.org/', title: 'Score', text: 'Content' }) }));
  const onDecisionFailure = vi.fn();
  const readTools = [
    { name: 'readWebPage', parameters },
    { name: 'pieceOverview', parameters: { type: 'object', properties: {} } },
    { name: 'executeSession', parameters: { type: 'object', properties: {} } },
  ];
  simulate = async call => {
    // Exhaust the 4-call light bucket with 4 legitimate pieceOverview calls
    for (let i = 0; i < 4; i++) {
      expect(await call({ ...page, tool: 'pieceOverview', arguments: {} })).toMatchObject({ success: true });
    }
    // Wave 1: 2 overlapping parallel refusals in the SAME tick -> merged into 1 violation, drive stays alive!
    const [r1, r2] = await Promise.all([
      call({ ...page, tool: 'pieceOverview', arguments: {} }),
      call({ ...page, tool: 'pieceOverview', arguments: {} }),
    ]);
    expect(r1.success).toBe(false);
    expect(r2.success).toBe(false);
    // Wave 2 (after microtask): 2nd independent refusal with no progress -> stops drive immediately!
    const r3 = await call({ ...page, tool: 'pieceOverview', arguments: {} });
    expect(r3.success).toBe(false);
    return 'model tried to keep talking';
  };
  try {
    const result = await router.wake({
      ...nativeWake,
      runId: 'rpc-violation',
      input: JSON.stringify({ functions: readTools, instructions: '本轮任务' }),
      read,
      onDecisionFailure,
    }, AbortSignal.timeout(5000), vi.fn(), 'dummy');
    // Budget denials MUST NOT consume MAX_CORRECTIONS / onDecisionFailure!
    expect(onDecisionFailure).not.toHaveBeenCalled();
    // Only the 4 admitted calls reached read(); the 3 refused calls made ZERO underlying calls!
    expect(read).toHaveBeenCalledTimes(4);
    // Deterministic fallback reply locked!
    const parsed = JSON.parse(result) as { reply: string };
    expect(parsed.reply).toContain('作品');
  } finally { simulate = undefined; await router.drain(); }
});

it('requires reading the specifically requested image number (image #2 cannot be satisfied by reading image #1)', async () => {
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const read = vi.fn(async (_tool: string, args: Record<string, unknown>) => ({
    success: true,
    text: `read images ${JSON.stringify(args.images)}`,
  }));
  const onDecisionFailure = vi.fn();
  const imageTool = {
    name: 'readImage',
    parameters: {
      type: 'object',
      required: ['focus'],
      properties: {
        focus: { type: 'string' },
        images: { type: 'array', items: { type: 'integer' } },
      },
    },
  };
  let turnCount = 0;
  simulate = async call => {
    turnCount++;
    if (turnCount === 1) {
      // First attempt reads ONLY image #1 even though user asked for 图2!
      const res = await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [1] } });
      expect(res.success).toBe(true);
      return '完成1';
    }
    // Correction attempt reads image #2!
    const res = await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [2] } });
    expect(res.success).toBe(true);
    return '完成2';
  };
  const input = JSON.stringify({
    functions: [imageTool],
    instructions: '本轮任务',
    messages: [{
      role: 'user',
      content: JSON.stringify({
        message: '请识谱图2',
        session: {
          images: [
            { number: 1, from: 'this message', name: 'first.png' },
            { number: 2, from: 'this message', name: 'second.png' },
          ],
        },
      }),
    }],
  });
  try {
    const result = await router.wake(
      { ...nativeWake, runId: 'target-img-2', input, read, onDecisionFailure },
      AbortSignal.timeout(5000),
      vi.fn(),
      'dummy',
    );
    expect(turnCount).toBe(2);
    expect(onDecisionFailure).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(JSON.parse(result).reply).toBe('完成2');
  } finally { simulate = undefined; await router.drain(); }
});

it('does not swallow the soft reminder when the 8th dynamic readWebPage fails; delivers it once on the 9th success', async () => {
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  let callIndex = 0;
  const read = vi.fn(async () => {
    callIndex++;
    if (callIndex === 8) return { success: false, text: '本次读取失败，未取得资料。' };
    return {
      success: true,
      text: JSON.stringify({ url: `https://example.org/p${callIndex}`, title: `Page ${callIndex}`, text: `Body ${callIndex}` }),
    };
  });
  const responses: ToolResponse[] = [];
  simulate = async call => {
    for (let i = 1; i <= 9; i++) {
      responses.push(await call({ ...page, tool: 'readWebPage', arguments: { url: `https://example.org/p${i}` } }));
    }
    return '总结完毕';
  };
  try {
    const result = await router.wake(
      { ...nativeWake, runId: 'soft-reminder-8th-fail', read },
      AbortSignal.timeout(5000),
      vi.fn(),
      'dummy',
    );
    expect(JSON.parse(result).reply).toBe('总结完毕');
    expect(responses).toHaveLength(9);
    // Calls 1..7 have no reminder
    for (let i = 0; i < 7; i++) {
      expect(responses[i].success).toBe(true);
      expect(responses[i].text).not.toContain('研究进度提醒');
    }
    // Call 8 failed and did NOT swallow the reminder
    expect(responses[7].success).toBe(false);
    expect(responses[7].text).not.toContain('研究进度提醒');
    // Call 9 succeeded and carries the one-time reminder!
    expect(responses[8].success).toBe(true);
    expect(responses[8].text).toContain('研究进度提醒');
    expect(responses.filter(r => r.text.includes('研究进度提醒'))).toHaveLength(1);
  } finally { simulate = undefined; await router.drain(); }
});

it('parses Chinese and English multi-image shorthand enumerations while excluding musical/page units without dropping earlier image numbers (QA #2a)', () => {
  expect(requestedImageNumbers('请识谱图1、2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱图1, 2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱图1，2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱图1/2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱图1、2、3')).toEqual([1, 2, 3]);
  expect(requestedImageNumbers('请识谱图1、2和3')).toEqual([1, 2, 3]);
  expect(requestedImageNumbers('请识谱图1和2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱图1和图2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱图1、图2和图3')).toEqual([1, 2, 3]);
  expect(requestedImageNumbers('请识谱图片1、2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱谱图1、2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱照片1、2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱第1、2张')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱第1和第2张')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱#1、#2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱#1, 2')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱#1, #2, and #3')).toEqual([1, 2, 3]);
  expect(requestedImageNumbers('transcribe images 1, 2')).toEqual([1, 2]);
  expect(requestedImageNumbers('transcribe images 1 and 2')).toEqual([1, 2]);
  expect(requestedImageNumbers('transcribe images 1, 2, and 3')).toEqual([1, 2, 3]);
  expect(requestedImageNumbers('transcribe images 1, 2, & 3')).toEqual([1, 2, 3]);
  expect(requestedImageNumbers('transcribe image 1, 2, 3')).toEqual([1, 2, 3]);
  // Trailing musical/page clauses MUST NOT erase earlier valid image numbers!
  expect(requestedImageNumbers('请识谱图1、2，第3小节')).toEqual([1, 2]);
  expect(requestedImageNumbers('图2，第1、3拍')).toEqual([2]);
  expect(requestedImageNumbers('请识谱图1、2，3小节')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱图1、2，3、4小节')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱图1、2，3-4小节')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱图1、2和3-4小节')).toEqual([1, 2]);
  expect(requestedImageNumbers('请识谱图1、2，第3小节，还有图4')).toEqual([1, 2, 4]);
  expect(requestedImageNumbers('请识谱第1、2张，第3小节')).toEqual([1, 2]);
  expect(requestedImageNumbers('transcribe images 1, 2, bar 4')).toEqual([1, 2]);
  expect(requestedImageNumbers('transcribe images 1, 2, 3-4 bars')).toEqual([1, 2]);
  expect(requestedImageNumbers('transcribe images 1, 2, and 3 bars')).toEqual([1, 2]);
  // Pure non-image units MUST be excluded!
  expect(requestedImageNumbers('请识谱第1、2小节')).toEqual([]);
  expect(requestedImageNumbers('请识谱第1、3拍')).toEqual([]);
  expect(requestedImageNumbers('请识谱第2拍')).toEqual([]);
  expect(requestedImageNumbers('请识谱第1、2段')).toEqual([]);
  expect(requestedImageNumbers('请识谱第2页')).toEqual([]);
  expect(requestedImageNumbers('请识谱图1、2的第1、3小节')).toEqual([1, 2]);
});

it('requires reading BOTH images for "请识谱图1、2，第3小节" with real Research (reading only image 1 triggers correction) (QA #2a)', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'router-shorthand-clause-')));
  const project = new Project(root, nativeWake.sessionId);
  await project.load(true);
  const research = await Research.open(project, 'user:a', 'web', { web: true, refresh: false, refs: [] });
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const read = vi.fn(async (_tool: string, args: Record<string, unknown>) => ({
    success: true,
    text: `read ${JSON.stringify(args.images)}`,
  }));
  const onDecisionFailure = vi.fn();
  const imageTool = {
    name: 'readImage',
    parameters: {
      type: 'object',
      required: ['focus'],
      properties: {
        focus: { type: 'string' },
        images: { type: 'array', items: { type: 'integer' } },
      },
    },
  };
  let turnCount = 0;
  simulate = async call => {
    turnCount++;
    if (turnCount === 1) {
      await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [1] } });
      return '只读了图1';
    }
    await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [2] } });
    return '图1和图2的第3小节都读完了';
  };
  const input = JSON.stringify({
    functions: [imageTool],
    instructions: '本轮任务',
    messages: [{
      role: 'user',
      content: JSON.stringify({
        message: '请识谱图1、2，第3小节',
        session: {
          images: [
            { number: 1, from: 'this message', name: 'A.png' },
            { number: 2, from: 'this message', name: 'B.png' },
          ],
        },
      }),
    }],
  });
  try {
    const result = await router.wake(
      { ...nativeWake, runId: 'shorthand-1-2-clause', research, input, read, onDecisionFailure },
      AbortSignal.timeout(5000),
      vi.fn(),
      'dummy',
    );
    expect(turnCount).toBe(2);
    expect(onDecisionFailure).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result).reply).toBe('图1和图2的第3小节都读完了');
  } finally {
    simulate = undefined;
    await router.drain();
    await rm(root, { recursive: true, force: true });
  }
});

it('requires reading BOTH images for shorthand "请识谱图1、2" (reading only image 1 triggers correction) (QA #2a)', async () => {
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const read = vi.fn(async (_tool: string, args: Record<string, unknown>) => ({
    success: true,
    text: `read ${JSON.stringify(args.images)}`,
  }));
  const onDecisionFailure = vi.fn();
  const imageTool = {
    name: 'readImage',
    parameters: {
      type: 'object',
      required: ['focus'],
      properties: {
        focus: { type: 'string' },
        images: { type: 'array', items: { type: 'integer' } },
      },
    },
  };
  let turnCount = 0;
  simulate = async call => {
    turnCount++;
    if (turnCount === 1) {
      await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [1] } });
      return '只读了图1';
    }
    await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [2] } });
    return '图1和图2都读完了';
  };
  const input = JSON.stringify({
    functions: [imageTool],
    instructions: '本轮任务',
    messages: [{
      role: 'user',
      content: JSON.stringify({
        message: '请识谱图1、2',
        session: {
          images: [
            { number: 1, from: 'this message', name: 'A.png' },
            { number: 2, from: 'this message', name: 'B.png' },
          ],
        },
      }),
    }],
  });
  try {
    const result = await router.wake(
      { ...nativeWake, runId: 'shorthand-1-2', input, read, onDecisionFailure },
      AbortSignal.timeout(5000),
      vi.fn(),
      'dummy',
    );
    expect(turnCount).toBe(2);
    expect(onDecisionFailure).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result).reply).toBe('图1和图2都读完了');
  } finally { simulate = undefined; await router.drain(); }
});

it('tracks readResearch readings per target image so a historical reading for A.png alone does NOT satisfy B.png (QA #2b)', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'router-readings-')));
  const project = new Project(root, nativeWake.sessionId);
  await project.load(true);
  const research = await Research.open(project, 'user:a', 'web', { web: true, refresh: false, refs: [] });
  const { entry: readingA } = await research.resolve('key-a', async () => ({
    kind: 'readings',
    key: 'key-a',
    title: 'transcribe · A.png',
    value: JSON.stringify({ observation: 'A melody' }),
  }));
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const read = vi.fn(async (tool: string, args: Record<string, unknown>) => ({
    success: true,
    text: tool === 'readResearch' ? 'A melody' : `read ${JSON.stringify(args.images)}`,
  }));
  const onDecisionFailure = vi.fn();
  const toolsList = [
    {
      name: 'readImage',
      parameters: {
        type: 'object',
        required: ['focus'],
        properties: { focus: { type: 'string' }, images: { type: 'array', items: { type: 'integer' } } },
      },
    },
    {
      name: 'readResearch',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
      },
    },
  ];
  let turnCount = 0;
  simulate = async call => {
    turnCount++;
    if (turnCount === 1) {
      // Only reads historical reading for A.png -> covers image 1, NOT image 2 (B.png)!
      const res = await call({ ...page, tool: 'readResearch', arguments: { id: readingA.id } });
      expect(res.success).toBe(true);
      return '只用历史记录A回答';
    }
    // Correction turn reads image 2 (B.png) -> now BOTH target images are covered!
    const res = await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [2] } });
    expect(res.success).toBe(true);
    return 'A和B均已核对完成';
  };
  const input = JSON.stringify({
    functions: toolsList,
    instructions: '本轮任务',
    messages: [{
      role: 'user',
      content: JSON.stringify({
        message: '请识谱图1和图2',
        session: {
          images: [
            { number: 1, from: 'this message', name: 'A.png' },
            { number: 2, from: 'this message', name: 'B.png' },
          ],
        },
      }),
    }],
  });
  try {
    const result = await router.wake(
      { ...nativeWake, runId: 'readings-a-not-b', research, input, read, onDecisionFailure },
      AbortSignal.timeout(5000),
      vi.fn(),
      'dummy',
    );
    expect(turnCount).toBe(2);
    expect(onDecisionFailure).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result).reply).toBe('A和B均已核对完成');
  } finally {
    simulate = undefined;
    await router.drain();
    await rm(root, { recursive: true, force: true });
  }
});

it('rejects substring filename match in readResearch: BA.png historical reading covers ONLY #1 and does NOT satisfy A.png (#2) (QA #2b)', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'router-readings-ba-')));
  const project = new Project(root, nativeWake.sessionId);
  await project.load(true);
  const research = await Research.open(project, 'user:a', 'web', { web: true, refresh: false, refs: [] });
  const { entry: readingBA } = await research.resolve('key-ba', async () => ({
    kind: 'readings',
    key: 'key-ba',
    title: 'transcribe · BA.png',
    value: JSON.stringify({ observation: 'BA melody' }),
  }));
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const read = vi.fn(async (tool: string, args: Record<string, unknown>) => ({
    success: true,
    text: tool === 'readResearch' ? 'BA melody' : `read ${JSON.stringify(args.images)}`,
  }));
  const onDecisionFailure = vi.fn();
  const toolsList = [
    {
      name: 'readImage',
      parameters: {
        type: 'object',
        required: ['focus'],
        properties: { focus: { type: 'string' }, images: { type: 'array', items: { type: 'integer' } } },
      },
    },
    {
      name: 'readResearch',
      parameters: { type: 'object', properties: { id: { type: 'string' } } },
    },
  ];
  let turnCount = 0;
  simulate = async call => {
    turnCount++;
    if (turnCount === 1) {
      await call({ ...page, tool: 'readResearch', arguments: { id: readingBA.id } });
      return '试图用BA覆盖A';
    }
    await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [2] } });
    return '补读了图2 A.png';
  };
  const input = JSON.stringify({
    functions: toolsList,
    instructions: '本轮任务',
    messages: [{
      role: 'user',
      content: JSON.stringify({
        message: '请识谱图1和图2',
        session: {
          images: [
            { number: 1, from: 'this message', name: 'BA.png' },
            { number: 2, from: 'this message', name: 'A.png' },
          ],
        },
      }),
    }],
  });
  try {
    const result = await router.wake(
      { ...nativeWake, runId: 'readings-ba-not-a', research, input, read, onDecisionFailure },
      AbortSignal.timeout(5000),
      vi.fn(),
      'dummy',
    );
    expect(turnCount).toBe(2);
    expect(onDecisionFailure).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result).reply).toBe('补读了图2 A.png');
  } finally {
    simulate = undefined;
    await router.drain();
    await rm(root, { recursive: true, force: true });
  }
});

it('forbids ambiguous duplicate-filename readResearch without unique ID from satisfying either duplicate A.png image (QA #2b)', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'router-readings-dup-')));
  const project = new Project(root, nativeWake.sessionId);
  await project.load(true);
  const research = await Research.open(project, 'user:a', 'web', { web: true, refresh: false, refs: [] });
  const { entry: readingDup } = await research.resolve('key-dup-a', async () => ({
    kind: 'readings',
    key: 'key-dup-a',
    title: 'transcribe · A.png',
    value: JSON.stringify({ observation: 'ambiguous A melody' }),
  }));
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const read = vi.fn(async (tool: string, args: Record<string, unknown>) => ({
    success: true,
    text: tool === 'readResearch' ? 'ambiguous A melody' : `read ${JSON.stringify(args.images)}`,
  }));
  const onDecisionFailure = vi.fn();
  const toolsList = [
    {
      name: 'readImage',
      parameters: {
        type: 'object',
        required: ['focus'],
        properties: { focus: { type: 'string' }, images: { type: 'array', items: { type: 'integer' } } },
      },
    },
    {
      name: 'readResearch',
      parameters: { type: 'object', properties: { id: { type: 'string' } } },
    },
  ];
  let turnCount = 0;
  simulate = async call => {
    turnCount++;
    if (turnCount === 1) {
      // Ambiguous reading for A.png MUST NOT satisfy image 1 OR image 2!
      await call({ ...page, tool: 'readResearch', arguments: { id: readingDup.id } });
      return '试图用同名历史覆盖两张A.png';
    }
    if (turnCount === 2) {
      // Reading only image 2 still leaves image 1 uncovered because the ambiguous history did NOT cover image 1!
      await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [2] } });
      return '只补读了图2';
    }
    await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [1] } });
    return '两张同名A.png均已逐张读取';
  };
  const input = JSON.stringify({
    functions: toolsList,
    instructions: '本轮任务',
    messages: [{
      role: 'user',
      content: JSON.stringify({
        message: '请识谱图1和图2',
        session: {
          images: [
            { number: 1, from: 'this message', name: 'A.png' },
            { number: 2, from: 'this message', name: 'A.png' },
          ],
        },
      }),
    }],
  });
  try {
    const result = await router.wake(
      { ...nativeWake, runId: 'readings-dup-no-id', research, input, read, onDecisionFailure },
      AbortSignal.timeout(5000),
      vi.fn(),
      'dummy',
    );
    expect(turnCount).toBe(3);
    expect(onDecisionFailure).toHaveBeenCalledTimes(2);
    expect(JSON.parse(result).reply).toBe('两张同名A.png均已逐张读取');
  } finally {
    simulate = undefined;
    await router.drain();
    await rm(root, { recursive: true, force: true });
  }
});

it('matches duplicate-filename A.png by unique ID when present, covering ONLY that image and requiring readImage for the other (QA #2b)', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'router-readings-dupid-')));
  const project = new Project(root, nativeWake.sessionId);
  await project.load(true);
  const research = await Research.open(project, 'user:a', 'web', { web: true, refresh: false, refs: [] });
  const { entry: readingImg1 } = await research.resolve('key-img1', async () => ({
    kind: 'readings',
    key: 'key-img1',
    title: 'transcribe · img-uniq-1 · A.png',
    value: JSON.stringify({ observation: 'img1 melody' }),
  }));
  const router = new NativeRouter(async () => ({ engine: 'codex' }));
  const read = vi.fn(async (tool: string, args: Record<string, unknown>) => ({
    success: true,
    text: tool === 'readResearch' ? 'img1 melody' : `read ${JSON.stringify(args.images)}`,
  }));
  const onDecisionFailure = vi.fn();
  const toolsList = [
    {
      name: 'readImage',
      parameters: {
        type: 'object',
        required: ['focus'],
        properties: { focus: { type: 'string' }, images: { type: 'array', items: { type: 'integer' } } },
      },
    },
    {
      name: 'readResearch',
      parameters: { type: 'object', properties: { id: { type: 'string' } } },
    },
  ];
  let turnCount = 0;
  simulate = async call => {
    turnCount++;
    if (turnCount === 1) {
      await call({ ...page, tool: 'readResearch', arguments: { id: readingImg1.id } });
      return '只读了带唯一ID的历史1';
    }
    await call({ ...page, tool: 'readImage', arguments: { focus: 'transcribe', images: [2] } });
    return '图1由唯一ID命中，图2已补读';
  };
  const input = JSON.stringify({
    functions: toolsList,
    instructions: '本轮任务',
    messages: [{
      role: 'user',
      content: JSON.stringify({
        message: '请识谱图1和图2',
        session: {
          images: [
            { number: 1, from: 'this message', name: 'A.png', id: 'img-uniq-1' },
            { number: 2, from: 'this message', name: 'A.png', id: 'img-uniq-2' },
          ],
        },
      }),
    }],
  });
  try {
    const result = await router.wake(
      { ...nativeWake, runId: 'readings-dup-with-id', research, input, read, onDecisionFailure },
      AbortSignal.timeout(5000),
      vi.fn(),
      'dummy',
    );
    expect(turnCount).toBe(2);
    expect(onDecisionFailure).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result).reply).toBe('图1由唯一ID命中，图2已补读');
  } finally {
    simulate = undefined;
    await router.drain();
    await rm(root, { recursive: true, force: true });
  }
});
