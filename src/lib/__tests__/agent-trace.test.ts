import { describe, expect, it, vi } from 'vitest';
import type { LLMCaller } from '../../agent/loop';
import { traceModel, type AgentTraceSink } from '../agent-trace';

describe('agent workflow model trace', () => {
  it('records ordered request and response data and the reply reasoning, keeping credentials and echoed reasoning out', async () => {
    const response = {
      content: 'Lowered the kick.',
      toolCalls: [{ id: 'commit-1', name: 'commit', arguments: '{}' }],
      reasoning_content: 'Drafted the whole piece first.',
      usage: { inputTokens: 42, outputTokens: 3 },
    };
    const caller: LLMCaller = { chatWithTools: vi.fn(async () => response) };
    const events: Parameters<AgentTraceSink>[0][] = [];
    const config = { provider: 'test', model: 'test-model', apiKey: 'private-key' };
    const traced = traceModel(caller, event => events.push(event), 'session', '测试请求', config);
    await expect(traced.chatWithTools([
      { role: 'assistant', content: 'Earlier reply', reasoning_content: 'earlier continuation' },
      { role: 'assistant', content: null, thinking_blocks: [{ type: 'thinking', thinking: 'older thought', signature: 'sig-secret' }] },
      { role: 'tool', name: 'validate', tool_call_id: 'validate-1', content: '{"ok":true}' },
    ], [])).resolves.toEqual(response);
    expect(events).toMatchObject([
      { from: 'session', to: 'model', data: { provider: 'test', model: 'test-model' } },
      { from: 'model', to: 'session', data: { content: response.content, usage: response.usage, reasoning: 'Drafted the whole piece first.' } },
    ]);
    expect((events[0].data as { messages: unknown[] }).messages).toMatchObject([
      { role: 'assistant', echoedReasoningChars: 'earlier continuation'.length },
      { role: 'assistant', echoedReasoningChars: 'older thought'.length },
      { role: 'tool' },
    ]);
    expect(JSON.stringify(events)).toContain('validate-1');
    expect(JSON.stringify(events)).not.toMatch(/private-key|earlier continuation|older thought|sig-secret/);
  });

  it('names the model that answered beside the one asked for', async () => {
    const caller: LLMCaller = { chatWithTools: vi.fn(async () => ({
      content: 'ok', toolCalls: [], servedBy: { model: 'anthropic/claude-opus-5.5', provider: 'Anthropic' },
    })) };
    const events: Parameters<AgentTraceSink>[0][] = [];
    await traceModel(caller, event => events.push(event), 'session', '音乐模型', { provider: 'official', model: 'deepseek-flash' }).chatWithTools([], []);
    expect(events[0].data).toMatchObject({ model: 'deepseek-flash' });
    expect(events[1].label).toBe('音乐模型 · 响应 1 · anthropic/claude-opus-5.5');
    expect(events[1].data).toMatchObject({ servedBy: { model: 'anthropic/claude-opus-5.5', provider: 'Anthropic' } });
  });

  it('records Anthropic thinking text without its signature', async () => {
    const caller: LLMCaller = { chatWithTools: vi.fn(async () => ({
      content: null, toolCalls: [],
      thinking_blocks: [
        { type: 'thinking' as const, thinking: 'First idea.', signature: 'sig-a' },
        { type: 'thinking' as const, thinking: 'Second idea.', signature: 'sig-b' },
      ],
    })) };
    const events: Parameters<AgentTraceSink>[0][] = [];
    await traceModel(caller, event => events.push(event), 'session', '测试', { provider: 'anthropic', model: 'm' }).chatWithTools([], []);
    expect(events[1].data).toMatchObject({ reasoning: 'First idea.\n\nSecond idea.' });
    expect(JSON.stringify(events)).not.toMatch(/sig-/);
  });

  it('records failures and rethrows the original error', async () => {
    const failure = new Error('Timed out');
    const caller: LLMCaller = { chatWithTools: vi.fn(async () => { throw failure; }) };
    const trace = vi.fn();
    const traced = traceModel(caller, trace, 'router', '路由', { provider: 'test', model: 'test-model' });
    await expect(traced.chatWithTools([], [])).rejects.toBe(failure);
    expect(trace).toHaveBeenLastCalledWith(expect.objectContaining({
      from: 'model', to: 'router', failed: true, data: expect.objectContaining({ message: 'Timed out' }),
    }));
  });
});
