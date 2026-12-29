import { describe, expect, it, vi } from 'vitest';
import { createAgentProgressHandler, createBatchedAgentProgressHandler } from '../agent-progress-handler';
import { t, zh } from '../i18n';
import type { LiveRouterProgress } from '../../agent/progress';

function makeSessions() {
  return {
    addProgress: vi.fn(),
    addAssistantMessage: vi.fn(),
    appendToLastAssistant: vi.fn(),
    appendToLastThinking: vi.fn(),
    appendToLastReasoning: vi.fn(),
    discardAgentAttempt: vi.fn(),
    finalizeAgentAttempt: vi.fn(),
  };
}

describe('createAgentProgressHandler', () => {
  it('shows readable summaries for batched and legacy searches without exposing raw parameters', () => {
    const sessions = makeSessions();
    const handle = createAgentProgressHandler(sessions, 'S1');
    const kick = { query: ' Short kick ', category: 'kick', features: { attack: 'sharp', unknown: 'ignored' } };
    const expectedKick = { query: 'Short kick', labels: ['kick', zh ? '起音锐利' : 'Sharp attack'] };

    handle({ kind: 'tool_call', name: 'searchSamples', args: {
      queries: [{ ...kick, id: 'kick' }, { id: 'snare', query: 'Dry snare' }, { query: ' ' }],
    } });
    handle({ kind: 'tool_call', name: 'searchSamples', args: kick });
    handle({ kind: 'tool_call', name: 'searchSamples', args: {} });
    handle({ kind: 'tool_call', name: 'unknownTool', args: { internal: 'hidden' } });

    const options = { toolName: 'searchSamples', sessionId: 'S1' };
    expect(sessions.addProgress.mock.calls).toEqual([
      ['tool_call', t('searchingSamples'), {
        ...options, sampleSearchSummary: [expectedKick, { query: 'Dry snare', labels: [] }],
      }],
      ['tool_call', t('searchingSamples'), { ...options, sampleSearchSummary: [expectedKick] }],
      ['tool_call', t('searchingSamples'), options],
      ['tool_call', t('runningTool'), { toolName: 'unknownTool', sessionId: 'S1' }],
    ]);
  });

  it('keeps the current stage visible when a previous edit is narrated late', () => {
    let live: LiveRouterProgress = {};
    const sessions = {
      ...makeSessions(),
      updateLiveRouterProgress: (_sessionId: string, update?: (current: LiveRouterProgress) => LiveRouterProgress | undefined) => {
        live = update?.(live) ?? {};
      },
    };
    const handle = createAgentProgressHandler(sessions, 'S1');

    handle({ kind: 'router_stage', stage: 'validation' });
    const entry = { kind: 'operation' as const, title: 'Writing the drums', detail: 'Added a kick on the downbeat.' };
    handle({ kind: 'router_progress', entry });

    expect(live).toEqual({ stage: 'validation', operation: undefined });
    expect(sessions.addProgress).toHaveBeenCalledWith('router_progress', entry.title, { sessionId: 'S1', routerProgress: entry });
  });

  it('routes streamed chat replies directly into the assistant message', () => {
    const sessions = makeSessions();
    const handle = createAgentProgressHandler(sessions, 'S1');

    handle({
      kind: 'assistant_reply_delta',
      delta: '你好，很高兴遇见你。',
      attemptId: 'attempt-1',
    });

    expect(sessions.appendToLastAssistant)
      .toHaveBeenCalledWith('你好，很高兴遇见你。', 'S1', 'attempt-1');
    expect(sessions.appendToLastThinking).not.toHaveBeenCalled();
  });

  it('routes streamed and completed assistant narration into thinking progress', () => {
    const sessions = makeSessions();
    const handle = createAgentProgressHandler(sessions, 'S1');

    handle({
      kind: 'assistant_text_delta',
      delta: '先加一条贝斯线',
      attemptId: 'attempt-1',
    });
    handle({
      kind: 'reasoning_delta',
      delta: '分析节奏',
      attemptId: 'attempt-1',
    });
    handle({ kind: 'assistant_text', text: '让低音更有呼吸。' });

    expect(sessions.appendToLastThinking)
      .toHaveBeenCalledWith('先加一条贝斯线', 'S1', 'attempt-1');
    expect(sessions.appendToLastReasoning)
      .toHaveBeenCalledWith('分析节奏', 'S1', 'attempt-1');
    expect(sessions.addProgress).toHaveBeenCalledWith(
      'thinking',
      '让低音更有呼吸。',
      { sessionId: 'S1' },
    );
  });

  it('does not promote setCode explanation to an assistant message', () => {
    const sessions = makeSessions();
    const handle = createAgentProgressHandler(sessions, 'S1');

    handle({
      kind: 'tool_call',
      name: 'setCode',
      args: { code: 's("bd")', explanation: '先铺好底鼓。' },
    });

    expect(sessions.addProgress).toHaveBeenCalledTimes(1);
    expect(sessions.addAssistantMessage).not.toHaveBeenCalled();
    expect(sessions.addProgress).toHaveBeenCalledWith(
      'tool_call',
      expect.any(String),
      { toolName: 'setCode', sessionId: 'S1' },
    );
  });

  it('discards failed stream attempts and finalizes successful ones', () => {
    const sessions = makeSessions();
    const handle = createAgentProgressHandler(sessions, 'S1');

    handle({ kind: 'request_attempt_discarded', attemptId: 'attempt-1' });
    handle({ kind: 'request_attempt_succeeded', attemptId: 'attempt-2' });

    expect(sessions.discardAgentAttempt).toHaveBeenCalledWith('attempt-1', 'S1');
    expect(sessions.finalizeAgentAttempt).toHaveBeenCalledWith('attempt-2', 'S1');
  });

  it('logs internal warn events to console without pushing them into conversation progress', () => {
    const sessions = makeSessions();
    const handle = createAgentProgressHandler(sessions, 'S1');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      handle({ kind: 'warn', message: 'agent 未显式调用 commit，自动提交' });
      expect(sessions.addProgress).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith('[agent] warning:', 'agent 未显式调用 commit，自动提交');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('clears pending delta timers on dispose or when publishing is disabled and delivers static stage updates immediately', () => {
    vi.useFakeTimers();
    try {
      let live: LiveRouterProgress = {};
      const sessions = {
        ...makeSessions(),
        updateLiveRouterProgress: (_sessionId: string, update?: (current: LiveRouterProgress) => LiveRouterProgress | undefined) => {
          live = update?.(live) ?? {};
        },
      };
      let allowed = true;
      const handle = createBatchedAgentProgressHandler(sessions, 'S1', () => allowed);

      handle({ kind: 'router_stage', stage: 'routing' });
      expect(live).toEqual({ stage: 'routing', operation: undefined });

      handle({ kind: 'router_reply_delta', delta: 'pending text' });
      expect(live.reply).toBeUndefined();
      handle.dispose();
      vi.advanceTimersByTime(500);
      expect(live.reply).toBeUndefined();

      handle({ kind: 'router_reply_delta', delta: 'more text' });
      allowed = false;
      handle({ kind: 'router_stage', stage: 'reply' });
      vi.advanceTimersByTime(500);
      expect(live).toEqual({ stage: 'routing', operation: undefined });
    } finally {
      vi.useRealTimers();
    }
  });
});
