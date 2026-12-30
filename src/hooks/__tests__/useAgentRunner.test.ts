import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createReadTools } from '../../agent/read-tools';
import { createAgentTurnDeps, runAgentTurn } from '../useAgentRunner';
import type { AgentTurnDeps, AgentTurnInput, UseAgentRunnerConfig } from '../useAgentRunner';
import type { RunAgentResult, ConversationTurn } from '../../services/llm';
import { t } from '../../lib/i18n';
import { setLanguagePreference } from '../../lib/language-preferences';
import { hummingAttachment, hummingRecording } from '../../lib/__tests__/fixtures/humming';

// services/strudel pulls in the audio/soundfont chain (@kabelsalat/web) at module
// eval; cut it the same way tools.test.ts does. Router is injected per test anyway.
vi.mock('../../services/strudel', () => ({
  validateCodeRuntime: vi.fn().mockReturnValue({ ok: true }),
  validateCodeTranspiler: vi.fn().mockReturnValue({ ok: true }),
  normalizeCode: vi.fn((code: string) => code),
}));

function makeResult(over: Partial<RunAgentResult> = {}): RunAgentResult {
  return { code: 'note("c3")', explanation: 'done', iterations: 1, committed: true, ...over };
}

/** A Router that hands the turn to Session and gets a candidate back; override per test. */
function makeRouter(over: Partial<AgentTurnDeps['router']> = {}): AgentTurnDeps['router'] {
  return {
    run: vi.fn().mockResolvedValue({ kind: 'execute', created: false, status: 'candidate', result: makeResult() }),
    snapshot: () => ({ id: 'S1', title: 'Song', messages: [], code: 'CURRENT', createdAt: 0, updatedAt: 0 }),
    commit: vi.fn(async (_commit, canCommit) => canCommit() ? 'revision-1' : null),
    updateReceipt: vi.fn(),
    flushLocalWrites: vi.fn(async () => undefined),
    getLiveEditorCode: () => 'CURRENT',
    setEditorCode: vi.fn(),
    ...over,
  };
}

/** Deps with sensible green-path defaults; override per test to steer one branch. */
function makeDeps(over: Partial<AgentTurnDeps> = {}): AgentTurnDeps {
  return {
    router: makeRouter(),
    makeProgressHandler: () => () => {},
    play: vi.fn(async () => true),
    engineStatus: () => 'ready',
    getCurrentId: () => 'S1',
    isCurrentSession: () => true,
    snapshotHistory: () => [],
    acceptTurn: vi.fn(async (_text, _options, request) => ({ id: request.retryId ?? 'message-1', isFirstUserMessage: false })),
    finalizeLastAssistantMessage: vi.fn(),
    checkpointSession: vi.fn(async () => undefined),
    beginLoading: (id) => {
      void id;
      return new AbortController();
    },
    endLoading: vi.fn(),
    isCurrentController: () => true,
    resetSuggestions: vi.fn(),
    setCommitSuggestions: vi.fn(),
    getModelConfig: () => ({ provider: 'p', model: 'm' }),
    trackAgentTurnStarted: vi.fn(),
    trackAgentTurnFinished: vi.fn(),
    ...over,
  };
}

function makeRoutedDeps(router: AgentTurnDeps['router'], over: Partial<AgentTurnDeps> = {}) {
  return makeDeps({ router, ...over });
}

/** The request the turn handed to Router. */
function routerRequest(deps: AgentTurnDeps) {
  return vi.mocked(deps.router.run).mock.calls[0][0];
}

function makeInput(over: Partial<AgentTurnInput> = {}): AgentTurnInput {
  return { text: 'make a beat', entryPoint: 'text', includeHistory: true, ...over };
}

describe('runAgentTurn', () => {
  beforeEach(() => vi.clearAllMocks());

  it('freezes the fallback before acceptance, including delayed submission, then uses the new UI for the next turn', async () => {
    setLanguagePreference('zh');
    try {
      let release!: () => void;
      const accepted = new Promise<void>(resolve => { release = resolve; });
      const deps = makeDeps({ acceptTurn: async () => {
        await accepted;
        return { id: 'msg', isFirstUserMessage: false };
      } });
      const pending = runAgentTurn(makeInput(), deps);
      setLanguagePreference('en');
      release();
      await pending;
      expect(routerRequest(deps).uiLanguage).toBe('zh');
      const delayed = makeDeps();
      await runAgentTurn(makeInput({ submission: { uiLanguage: 'zh' } }), delayed);
      expect(routerRequest(delayed).uiLanguage).toBe('zh');
      const next = makeDeps();
      await runAgentTurn(makeInput(), next);
      expect(routerRequest(next).uiLanguage).toBe('en');
    } finally {
      setLanguagePreference('system');
    }
  });

  it('does not block the turn while the engine is still initializing', async () => {
    const deps = makeDeps({ engineStatus: () => 'initializing' });

    await runAgentTurn(makeInput(), deps);

    expect(deps.router.run).toHaveBeenCalled();
  });

  it('passes submitting for text-only sends and preparing for attachment sends on first frame', async () => {
    const beginLoading = vi.fn(() => new AbortController());
    const deps = makeDeps({ beginLoading });
    await runAgentTurn(makeInput({ text: 'hello' }), deps);
    expect(beginLoading).toHaveBeenLastCalledWith('S1', expect.any(String), 'submitting');

    await runAgentTurn(makeInput({
      text: '',
      images: [{ id: 'img-1', name: 'a.png', path: 'u/a.png', width: 10, height: 10, size: 10, mimeType: 'image/png' }],
    }), deps);
    expect(beginLoading).toHaveBeenLastCalledWith('S1', expect.any(String), 'preparing');
  });

  it('names the first turn after its reply lands, carrying existing attachment summaries without re-reading', async () => {
    const title = vi.fn();
    const accepted = vi.fn();
    let answer!: () => void;
    const running = new Promise<void>(resolve => { answer = resolve; });
    const deps = makeDeps({
      isCurrentSession: () => false,
      acceptTurn: vi.fn(async () => ({ id: 'first', isFirstUserMessage: true })),
      router: makeRouter({ run: vi.fn(async request => {
        expect(accepted).toHaveBeenCalledOnce();
        expect(title).not.toHaveBeenCalled();
        request.onFindings?.({ imageReadings: [{ focus: 'mood', images: ['img-1'], observation: 'Warm sunset over sea' }] });
        await running;
        return { kind: 'reply', route: 'reply', text: 'Here is a warm sunset chord progression.' } as const;
      }) }),
    });
    const pending = runAgentTurn(makeInput({
      text: '',
      submission: { uiLanguage: 'zh', onAccepted: accepted },
      onFirstTurnCompleted: title,
    }), deps);
    await vi.waitFor(() => expect(accepted).toHaveBeenCalledOnce());
    expect(title).not.toHaveBeenCalled();
    answer();
    await pending;
    expect(title).toHaveBeenCalledOnce();
    expect(title).toHaveBeenCalledWith({
      messageId: 'first',
      turnId: expect.any(String),
      firstReply: 'Here is a warm sunset chord progression.',
      attachmentSummary: 'Warm sunset over sea',
      uiLanguage: 'zh',
    });
  });

  it('never lets a superseded turn name the session', async () => {
    const onFirstTurnCompleted = vi.fn();
    let active = true;
    const deps = makeDeps({
      isCurrentController: () => active,
      acceptTurn: vi.fn(async () => ({ id: 'same', isFirstUserMessage: true })),
      router: makeRouter({ run: vi.fn(async () => {
        active = false;
        return { kind: 'reply', route: 'reply', text: 'ok' } as const;
      }) }),
    });
    await runAgentTurn(makeInput({ onFirstTurnCompleted }), deps);
    expect(onFirstTurnCompleted).not.toHaveBeenCalled();
  });

  it('does not rename on later turns or non-first retry and strips legacy dirty headers in lastReceipt', async () => {
    const onFirstTurnCompleted = vi.fn();
    const run = vi.fn().mockResolvedValue({ kind: 'reply', route: 'reply', text: 'ok' });
    const deps = makeDeps({
      router: makeRouter({
        run,
        snapshot: () => ({
          id: 'S1',
          title: 'Session',
          code: 'CURRENT',
          createdAt: 1,
          updatedAt: 2,
          revisions: [{ id: 'rev-1', beforeCode: '', afterCode: 'CURRENT', playbackStatus: 'played', createdAt: 1 }],
          messages: [
            { id: 'm1', role: 'user', content: 'make music', timestamp: 1 },
            { id: 'a1', role: 'assistant', content: 'replyLanguage: en\nCreated a groove.', code: 'CURRENT', revisionId: 'rev-1', timestamp: 2 },
          ],
        }),
      }),
    });
    await runAgentTurn(makeInput({ onFirstTurnCompleted }), deps);
    await runAgentTurn(makeInput({ onFirstTurnCompleted, skipAddMessage: true, messageId: 'message-1', entryPoint: 'retry' }), deps);
    expect(onFirstTurnCompleted).not.toHaveBeenCalled();
    const receipt = JSON.parse(run.mock.calls[0][0].lastReceipt);
    expect(receipt.summary).toBe('Created a groove.');
  });

  it('adds the user message by default', async () => {
    const deps = makeDeps();
    await runAgentTurn(makeInput({ text: 'hello' }), deps);
    expect(deps.acceptTurn).toHaveBeenCalledWith('hello', { codeAtSend: 'CURRENT' }, expect.objectContaining({ turnId: expect.any(String) }));
  });

  it('marks messages sent from a stepwise choice', async () => {
    const deps = makeDeps();
    const text = 'Add a bass line';
    await runAgentTurn(makeInput({ text, selectedChoice: true, entryPoint: 'suggestion' }), deps);
    expect(deps.acceptTurn).toHaveBeenCalledWith(text, { selectedChoice: true, codeAtSend: 'CURRENT' }, expect.objectContaining({ turnId: expect.any(String) }));
  });

  it('hands images and a humming batch to Router with the user text', async () => {
    const deps = makeDeps();
    const first = hummingAttachment();
    const second = { ...first, id: '22222222-2222-4222-8222-222222222222' };

    const images = [{ id: 'img', name: 'score.jpg', path: 'owner/img.jpg', mimeType: 'image/jpeg', width: 100, height: 100, size: 100 }];
    await runAgentTurn(makeInput({ text: 'arrange both takes', images, humming: { ...first, additionalTakes: [second] } }), deps);

    expect(deps.router.run).toHaveBeenCalledOnce();
    expect(routerRequest(deps)).toMatchObject({
      text: 'arrange both takes', images,
      humming: { id: first.id, additionalTakes: [expect.objectContaining({ id: second.id })] },
    });
  });

  it('suppresses the user message when skipAddMessage is set', async () => {
    const deps = makeDeps();
    await runAgentTurn(makeInput({ skipAddMessage: true, messageId: 'message-0' }), deps);
    expect(deps.acceptTurn).toHaveBeenCalledWith(expect.any(String), expect.anything(), expect.objectContaining({ retryId: 'message-0' }));
    expect(routerRequest(deps).ref).toMatchObject({ messageId: 'message-0' });
  });

  it('stores the commit\'s layer notes with the saved revision', async () => {
    const layerNotes = { pad: '温暖pad铺出天空和声' };
    const router = makeRouter({
      run: vi.fn().mockResolvedValue({ kind: 'execute', created: false, status: 'candidate', result: makeResult({ layerNotes }) }),
    });
    const deps = makeDeps({ router });
    await runAgentTurn(makeInput(), deps);
    expect(router.commit).toHaveBeenCalledWith(expect.objectContaining({ layerNotes }), expect.any(Function));
  });

  it('on abort, posts the interrupted message and skips playback', async () => {
    const controller = new AbortController();
    const deps = makeDeps({
      beginLoading: () => controller,
      router: makeRouter({ run: vi.fn(async () => {
        controller.abort();
        return { kind: 'execute', created: false, status: 'candidate', result: makeResult() } as const;
      }) }),
    });
    await runAgentTurn(makeInput(), deps);
    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledWith(t('interrupted'), 'S1', expect.any(String), undefined, undefined, 'interrupted');
    expect(deps.play).not.toHaveBeenCalled();
    expect(deps.router.commit).not.toHaveBeenCalled();
    expect(deps.checkpointSession).toHaveBeenCalledOnce();
  });

  it('ignores late progress and cancellation after rollback takes ownership away', async () => {
    const controller = new AbortController();
    const onProgress = vi.fn();
    let ownsTurn = true;
    const deps = makeDeps({
      beginLoading: () => controller,
      isCurrentController: () => ownsTurn,
      makeProgressHandler: () => onProgress,
      router: makeRouter({ run: vi.fn(async request => {
        ownsTurn = false;
        controller.abort();
        request.onProgress?.({ kind: 'router_reply_delta', delta: 'late reply' });
        throw new DOMException('Aborted', 'AbortError');
      }) }),
    });
    await runAgentTurn(makeInput(), deps);
    expect(onProgress).not.toHaveBeenCalled();
    expect(deps.finalizeLastAssistantMessage).not.toHaveBeenCalled();
    expect(deps.checkpointSession).not.toHaveBeenCalled();
  });

  it('passes no history to Router when includeHistory is false', async () => {
    const deps = makeDeps({ snapshotHistory: () => [{ role: 'user', content: 'old' }] });
    await runAgentTurn(makeInput({ includeHistory: false }), deps);
    expect(routerRequest(deps).history).toBeUndefined();
  });

  it('passes the snapshot history to Router when includeHistory is true', async () => {
    const history: ConversationTurn[] = [{ role: 'user', content: 'old' }];
    const deps = makeDeps({ snapshotHistory: () => history });
    await runAgentTurn(makeInput({ includeHistory: true }), deps);
    expect(routerRequest(deps).history).toEqual(history);
  });

  it('prefers suppliedHistory over the snapshot', async () => {
    const supplied: ConversationTurn[] = [{ role: 'assistant', content: 'supplied' }];
    const deps = makeDeps({ snapshotHistory: () => [{ role: 'user', content: 'snap' }] });
    await runAgentTurn(makeInput({ includeHistory: true, suppliedHistory: supplied }), deps);
    expect(routerRequest(deps).history).toEqual(supplied);
  });

  it('uses initialCode as the turn\'s starting code when provided', async () => {
    const deps = makeDeps();
    await runAgentTurn(makeInput({ initialCode: 'OVERRIDE' }), deps);
    expect(routerRequest(deps).current.code).toBe('OVERRIDE');
    expect(deps.router.commit).toHaveBeenCalledWith(
      expect.objectContaining({ beforeCode: 'OVERRIDE', code: 'note("c3")' }), expect.any(Function),
    );
  });

  it('forwards moodContext to Router', async () => {
    const deps = makeDeps();
    await runAgentTurn(makeInput({ moodContext: 'feeling blue' }), deps);
    expect(routerRequest(deps).moodContext).toBe('feeling blue');
  });

  it('on a non-abort error, shows a retryable message and logs diagnostic details', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = makeDeps({ router: makeRouter({ run: vi.fn(async () => { throw new Error('boom'); }) }) });

    await runAgentTurn(makeInput(), deps);

    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledWith(
      t('agentResponseFailed'), 'S1', expect.any(String), undefined, expect.objectContaining({
        kind: 'agent', errorName: 'Error', errorMessage: 'boom', provider: 'p', model: 'm', sessionId: 'S1',
      }), 'agentResponseFailed',
    );
    expect(consoleError).toHaveBeenCalledWith('[agent] Request failed', {
      provider: 'p',
      model: 'm',
      errorName: 'Error',
      errorMessage: 'boom',
    });
    expect(deps.checkpointSession).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it('saves the revision and its receipt before checkpointing', async () => {
    const deps = makeDeps();

    await runAgentTurn(makeInput(), deps);

    const checkpointOrder = vi.mocked(deps.checkpointSession).mock.invocationCallOrder[0];
    expect(vi.mocked(deps.router.commit).mock.invocationCallOrder[0]).toBeLessThan(checkpointOrder);
    expect(vi.mocked(deps.router.updateReceipt).mock.invocationCallOrder[0]).toBeLessThan(checkpointOrder);
  });

  it('takes the thinking indicator down without waiting for the turn to be saved', async () => {
    // What a press of stop used to look like: "已中断" written above a spinner
    // that hung there until the cloud answered.
    const controller = new AbortController();
    let releaseCheckpoint!: () => void;
    const deps = makeDeps({
      beginLoading: () => controller,
      router: makeRouter({ run: vi.fn(async () => {
        controller.abort();
        throw new DOMException('Aborted', 'AbortError');
      }) }),
      checkpointSession: vi.fn(() => new Promise<void>((resolve) => {
        releaseCheckpoint = resolve;
      })),
    });

    const turn = runAgentTurn(makeInput(), deps);
    await vi.waitFor(() => expect(deps.checkpointSession).toHaveBeenCalledOnce());

    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledWith(t('interrupted'), 'S1', expect.any(String), undefined, undefined, 'interrupted');
    expect(deps.endLoading).toHaveBeenCalledWith('S1', controller);

    releaseCheckpoint();
    await expect(turn).resolves.toBe('cancelled');
  });

  it('always ends the loading lifecycle with the controller it began', async () => {
    const controller = new AbortController();
    const deps = makeDeps({ beginLoading: () => controller });
    await runAgentTurn(makeInput(), deps);
    expect(deps.endLoading).toHaveBeenCalledWith('S1', controller);
  });

  it('does nothing past message-add when there is no current session', async () => {
    const deps = makeDeps({ getCurrentId: () => null });
    await runAgentTurn(makeInput(), deps);
    expect(deps.router.run).not.toHaveBeenCalled();
    expect(deps.endLoading).not.toHaveBeenCalled();
    expect(deps.trackAgentTurnStarted).not.toHaveBeenCalled();
    expect(deps.trackAgentTurnFinished).not.toHaveBeenCalled();
  });

  it('captures one started event before the Router request with safe turn context', async () => {
    const priorHistory: ConversationTurn[] = [{ role: 'user', content: 'old turn' }];
    const trackAgentTurnStarted = vi.fn();
    const run = vi.fn(async () => {
      expect(trackAgentTurnStarted).toHaveBeenCalledOnce();
      return { kind: 'execute', created: false, status: 'candidate', result: makeResult() } as const;
    });
    const deps = makeDeps({
      router: makeRouter({ run }),
      snapshotHistory: () => priorHistory,
      trackAgentTurnStarted,
    });

    await runAgentTurn(makeInput({ entryPoint: 'suggestion' }), deps);

    expect(trackAgentTurnStarted).toHaveBeenCalledWith(expect.objectContaining({
      entry_point: 'suggestion',
      provider: 'p',
      model: 'm',
      has_existing_code: true,
      has_history: true,
      input_mode: 'revise',
    }));
  });

  it('captures played exactly once after a saved revision plays in the current session', async () => {
    const dateNow = vi.spyOn(Date, 'now')
      .mockReturnValueOnce(1_000)
      .mockReturnValue(1_450);
    const deps = makeDeps();

    await runAgentTurn(makeInput(), deps);

    expect(deps.trackAgentTurnFinished).toHaveBeenCalledOnce();
    expect(deps.trackAgentTurnFinished).toHaveBeenCalledWith(expect.objectContaining({
      entry_point: 'text',
      provider: 'p',
      model: 'm',
      has_existing_code: true,
      has_history: false,
      outcome: 'played',
      duration_ms: 450,
      iterations: 1,
      termination_reason: 'committed',
    }));
    dateNow.mockRestore();
  });

  it.each([
    {
      outcome: 'generated',
      overrides: () => ({ isCurrentSession: () => false }),
    },
    {
      outcome: 'playback_failed',
      overrides: () => ({ play: vi.fn(async () => false) }),
    },
    {
      outcome: 'not_committed',
      overrides: () => ({ router: makeRouter({ run: vi.fn().mockResolvedValue({
        kind: 'execute', created: false, status: 'no_change', result: makeResult({ committed: false }),
      }) }) }),
    },
    {
      outcome: 'agent_failed',
      overrides: () => ({ router: makeRouter({ run: vi.fn(async () => { throw new Error('boom'); }) }) }),
    },
  ] as const)('captures $outcome exactly once', async ({ outcome, overrides }) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = makeDeps(overrides());

    await runAgentTurn(makeInput({ entryPoint: 'retry' }), deps);

    expect(deps.trackAgentTurnFinished).toHaveBeenCalledOnce();
    expect(deps.trackAgentTurnFinished).toHaveBeenCalledWith(expect.objectContaining({
      entry_point: 'retry',
      outcome,
      iterations: outcome === 'agent_failed' ? 0 : 1,
    }));
    consoleError.mockRestore();
  });

  it('captures aborted exactly once when the completed request observes an aborted signal', async () => {
    const controller = new AbortController();
    const deps = makeDeps({
      beginLoading: () => controller,
      router: makeRouter({ run: vi.fn(async () => {
        controller.abort();
        return { kind: 'execute', created: false, status: 'candidate', result: makeResult() } as const;
      }) }),
    });

    await runAgentTurn(makeInput({ entryPoint: 'mood', includeHistory: false }), deps);

    expect(deps.trackAgentTurnFinished).toHaveBeenCalledOnce();
    expect(deps.trackAgentTurnFinished).toHaveBeenCalledWith(expect.objectContaining({
      entry_point: 'mood',
      outcome: 'aborted',
      iterations: 1,
    }));
  });

  it('preserves progress and pairs a failed turn after a provider retry', async () => {
    const deps = makeDeps({
      router: makeRouter({ run: vi.fn(async request => {
        request.onProgress?.({ kind: 'iteration', index: 2 });
        request.onProgress?.({ kind: 'request_retry' });
        request.onProgress?.({ kind: 'tool_result', name: 'validate', ok: false });
        throw Object.assign(new Error('private request details'), { status: 429 });
      }) }),
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(runAgentTurn(makeInput(), deps)).resolves.toBe('failed');
    consoleError.mockRestore();
    const [started] = vi.mocked(deps.trackAgentTurnStarted).mock.calls[0];
    const [finished] = vi.mocked(deps.trackAgentTurnFinished).mock.calls[0];
    expect(finished.context?.turn_id).toBe(started.context?.turn_id);
    expect(finished).toMatchObject({
      iterations: 2, request_retry_count: 1, tool_failure_count: 1,
      error_code: 'rate_limited', http_status: 429, failure_stage: 'request',
    });
    expect(JSON.stringify(finished)).not.toContain('private request details');
  });

  it('uses live uiLanguage and structured systemNotice when UI switches mid-turn before stop or error', async () => {
    setLanguagePreference('zh');
    try {
      const abortController = new AbortController();
      const depsAbort = makeDeps({
        beginLoading: () => abortController,
        router: makeRouter({
          run: vi.fn(async ({ signal }) => {
            setLanguagePreference('en');
            abortController.abort();
            signal.throwIfAborted();
            return { kind: 'reply', route: 'reply', text: 'never' } as const;
          }),
        }),
      });
      await expect(runAgentTurn(makeInput({ submission: { uiLanguage: 'zh' } }), depsAbort)).resolves.toBe('cancelled');
      expect(depsAbort.finalizeLastAssistantMessage).toHaveBeenCalledWith(
        'Interrupted', 'S1', expect.any(String), undefined, undefined, 'interrupted',
      );

      setLanguagePreference('zh');
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const depsError = makeDeps({
        router: makeRouter({
          run: vi.fn(async () => {
            setLanguagePreference('en');
            throw new Error('HTTP 400');
          }),
        }),
      });
      await expect(runAgentTurn(makeInput({ submission: { uiLanguage: 'zh' } }), depsError)).resolves.toBe('failed');
      consoleError.mockRestore();
      expect(depsError.finalizeLastAssistantMessage).toHaveBeenCalledWith(
        'Something went wrong. Please try again.',
        'S1',
        expect.any(String),
        undefined,
        expect.objectContaining({ kind: 'agent', errorMessage: 'HTTP 400' }),
        'agentResponseFailed',
      );
    } finally {
      setLanguagePreference('system');
    }
  });

  it.each([
    ['401 auth', Object.assign(new Error('Unauthorized'), { status: 401 }), 'agentAuthRequired', '登录状态已失效，请重新登录后重试。'],
    ['429 rate limit', Object.assign(new Error('Too Many Requests'), { status: 429 }), 'agentRateLimited', '请求过于频繁，请稍后再试。'],
    ['429 per-minute token limit', Object.assign(new Error('Per-minute token limit exceeded. Please retry in 30 seconds.'), { status: 429 }), 'agentRateLimited', '请求过于频繁，请稍后再试。'],
    ['context too long', Object.assign(new Error('maximum context length exceeded'), { status: 400 }), 'agentContextTooLong', '当前对话内容过长，请新建会话后继续。'],
    ['context too long with TPM remaining metadata', Object.assign(new Error('Maximum context length exceeded. TPM remaining: 50000.'), { status: 400, error: { code: 'context_length_exceeded', message: 'Maximum context length exceeded. TPM remaining: 50000.' } }), 'agentContextTooLong', '当前对话内容过长，请新建会话后继续。'],
    ['timeout', Object.assign(new Error('Gateway Timeout'), { status: 504 }), 'agentTimeout', '响应超时，请稍后重试。'],
    ['network', Object.assign(new Error('Connection closed'), { name: 'APIConnectionError' }), 'agentNetworkError', '网络连接失败，请检查网络后重试。'],
  ] as const)('classifies %s failures into specific SystemNoticeKey values', async (_label, err, expectedKey, expectedZh) => {
    setLanguagePreference('zh');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const deps = makeDeps({
        router: makeRouter({ run: vi.fn(async () => { throw err; }) }),
      });
      await expect(runAgentTurn(makeInput({ submission: { uiLanguage: 'zh' } }), deps)).resolves.toBe('failed');
      expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledWith(
        expectedZh,
        'S1',
        expect.any(String),
        undefined,
        expect.objectContaining({ kind: 'agent' }),
        expectedKey,
      );
    } finally {
      consoleError.mockRestore();
      setLanguagePreference('system');
    }
  });

  it('uses agentRouterCreateFailed instead of agentRouterExecutionFailed when a blank piece fails to create', async () => {
    const failedResult = makeResult({ committed: false, terminationReason: 'validation_failed' });
    const createRouter = makeRouter({
      run: vi.fn().mockResolvedValue({ kind: 'execute', created: true, status: 'failed', result: failedResult }),
    });
    const createDeps = makeDeps({ router: createRouter });
    await expect(runAgentTurn(makeInput({ submission: { uiLanguage: 'zh' } }), createDeps)).resolves.toBe('failed');
    expect(createDeps.finalizeLastAssistantMessage).toHaveBeenCalledWith(
      '这次没能完成创作，请重试。',
      'S1',
      expect.any(String),
      undefined,
      undefined,
      'agentRouterCreateFailed',
    );

    const editRouter = makeRouter({
      run: vi.fn().mockResolvedValue({ kind: 'execute', created: false, status: 'failed', result: failedResult }),
    });
    const editDeps = makeDeps({ router: editRouter });
    await expect(runAgentTurn(makeInput({ submission: { uiLanguage: 'zh' } }), editDeps)).resolves.toBe('failed');
    expect(editDeps.finalizeLastAssistantMessage).toHaveBeenCalledWith(
      '本轮未能完成改动，已保留当前版本。',
      'S1',
      expect.any(String),
      undefined,
      undefined,
      'agentRouterExecutionFailed',
    );
  });

  it.each(['off', 'failed', 'on'])('persists client receipt in uiLanguage with playback failure and synthesis %s', async mode => {
    const title = vi.fn();
    const router = makeRouter({ run: vi.fn().mockResolvedValue({
      kind: 'execute', created: false, status: 'candidate', result: makeResult(),
      synthesize: mode === 'off' ? undefined : async () => {
        if (mode === 'failed') throw new Error('synthesis');
        return '已调低鼓声。';
      },
    }) });
    const deps = makeDeps({
      acceptTurn: vi.fn(async () => ({ id: 'first', isFirstUserMessage: true })),
      router,
      play: async () => false,
    });
    await expect(runAgentTurn(makeInput({ submission: { uiLanguage: 'zh' }, onFirstTurnCompleted: title }), deps)).resolves.toBe('sent');
    expect(router.commit).toHaveBeenCalledWith(
      expect.objectContaining({ summary: '已保存音乐修改。', systemNotice: 'agentRevisionSaved' }),
      expect.any(Function),
    );
    expect(vi.mocked(router.updateReceipt).mock.calls.at(-1)?.[3]).toBe(
      (mode === 'on' ? '已调低鼓声。' : '已保存音乐修改。') + '\n\n修改已保存，播放失败。');
    if (mode === 'on') {
      expect(vi.mocked(router.updateReceipt).mock.calls.at(-1)?.[4]).toMatchObject({ systemNotice: null, playbackFailedNotice: true });
      expect(title).toHaveBeenCalledWith(expect.objectContaining({ firstReply: '已调低鼓声。' }));
    } else {
      expect(vi.mocked(router.updateReceipt).mock.calls.at(-1)?.[4]).toMatchObject({ playbackFailedNotice: true });
      expect(title).toHaveBeenCalledWith(expect.not.objectContaining({ firstReply: expect.any(String) }));
    }
  });

  it('keeps playback and saving successful when analytics throws', async () => {
    const deps = makeDeps({
      trackAgentTurnStarted: vi.fn(() => { throw new Error('analytics start failed'); }),
      trackAgentTurnFinished: vi.fn(() => { throw new Error('analytics finish failed'); }),
    });

    await expect(runAgentTurn(makeInput(), deps)).resolves.toBe('sent');

    expect(deps.play).toHaveBeenCalledWith('note("c3")', expect.objectContaining({ turn_id: expect.any(String) }), expect.any(AbortSignal));
    expect(deps.router.commit).toHaveBeenCalledOnce();
  });
});

describe('useAgentRunner production adapter', () => {
  it('forwards the input mode of a finished reply into session persistence', () => {
    const finalizeLastAssistantMessage = vi.fn();
    const config = {
      strudel: {},
      sessions: { finalizeLastAssistantMessage },
      abortControllersRef: { current: new Map() },
      currentIdRef: { current: 'S1' },
      setLoadingSessions: vi.fn(),
      setCommitSuggestions: vi.fn(),
      makeProgressHandler: () => () => {},
    } as unknown as UseAgentRunnerConfig;

    const deps = createAgentTurnDeps(config);
    deps.finalizeLastAssistantMessage('请选择', 'S1', 'turn-1', 'choice');
    deps.finalizeLastAssistantMessage('好的', 'S1', 'turn-2');

    expect(finalizeLastAssistantMessage).toHaveBeenNthCalledWith(1, '请选择', 'S1', 'turn-1', 'choice');
    expect(finalizeLastAssistantMessage).toHaveBeenNthCalledWith(2, '好的', 'S1', 'turn-2');
  });
});

describe('routed turns', () => {
  it('stores the original once and accepts exactly one Router reply', async () => {
    const router = makeRouter({ run: vi.fn().mockResolvedValue({ kind: 'reply', route: 'reply', text: 'Hi' }) });
    const deps = makeRoutedDeps(router);
    await runAgentTurn(makeInput({ text: 'Hello' }), deps);
    expect(deps.acceptTurn).toHaveBeenCalledOnce();
    expect(deps.acceptTurn).toHaveBeenCalledWith('Hello', { codeAtSend: 'CURRENT' }, expect.objectContaining({ turnId: expect.any(String) }));
    expect(router.run).toHaveBeenCalledWith(expect.objectContaining({
      text: 'Hello', ref: expect.objectContaining({ sessionId: 'S1', messageId: 'message-1' }),
    }));
    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledOnce();
    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledWith('Hi', 'S1', expect.any(String));
    expect(router.commit).not.toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
  });

  it('publishes only Router statuses and a standard receipt, including for the mood entry', async () => {
    const onProgress = vi.fn();
    const run: AgentTurnDeps['router']['run'] = vi.fn(async request => {
      request.onProgress?.({ kind: 'router_progress', entry: { kind: 'plan', title: 'Review the score' } });
      request.onProgress?.({ kind: 'reasoning_delta', delta: 'private reasoning' });
      request.onProgress?.({ kind: 'assistant_text_delta', delta: 'private narration' });
      request.onProgress?.({ kind: 'assistant_text', text: 'private working text' });
      request.onProgress?.({ kind: 'assistant_reply_delta', delta: 'private reply' });
      request.onProgress?.({ kind: 'warn', message: 'private error' });
      request.onProgress?.({ kind: 'tool_call', name: 'validate', args: { code: 'private code' } });
      return { kind: 'execute', created: false, status: 'candidate',
        result: makeResult({ explanation: 'private commit note' }) } as const;
    });
    const router = makeRouter({ run });
    const deps = makeRoutedDeps(router, { makeProgressHandler: () => onProgress });
    await runAgentTurn(makeInput({ entryPoint: 'mood', moodContext: 'context', includeHistory: false }), deps);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ entryPoint: 'mood', moodContext: 'context' }));
    expect(onProgress.mock.calls).toEqual([
      [{ kind: 'router_progress', entry: { kind: 'plan', title: 'Review the score' } }],
      [{ kind: 'router_stage', stage: 'playback' }],
    ]);
    expect(onProgress.mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(deps.play).mock.invocationCallOrder[0]);
    expect(router.commit).toHaveBeenCalledWith(expect.objectContaining({ summary: t('agentRevisionSaved') }), expect.any(Function));
    expect(router.updateReceipt).toHaveBeenCalledWith('S1', 'revision-1', 'played', t('agentRevisionSaved'));
  });

  it('keeps the last revision when the Session candidate fails validation', async () => {
    const router = makeRouter({ run: vi.fn().mockResolvedValue({
      kind: 'execute', created: false, status: 'failed', result: makeResult({ committed: false, terminationReason: 'validation_failed' }),
    }) });
    const deps = makeRoutedDeps(router);
    await runAgentTurn(makeInput(), deps);
    expect(router.commit).not.toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledOnce();
  });

  it('retains the saved revision and reports playback failure when synthesis fails', async () => {
    const synthesize = vi.fn().mockRejectedValue(new Error('network'));
    const router = makeRouter({ run: vi.fn().mockResolvedValue({ kind: 'execute', created: false, status: 'candidate', result: makeResult(), synthesize }) });
    const deps = makeRoutedDeps(router, { play: vi.fn(async () => false) });
    await runAgentTurn(makeInput(), deps);
    expect(router.commit).toHaveBeenCalledOnce();
    expect(router.updateReceipt).toHaveBeenCalledOnce();
    expect(router.updateReceipt).toHaveBeenCalledWith('S1', 'revision-1', 'failed',
      t('agentRevisionSaved') + '\n\n' + t('agentRevisionPlaybackFailed'),
      { playbackFailedNotice: true });
    expect(synthesize).toHaveBeenCalledWith(expect.objectContaining({ revisionId: 'revision-1', playback: 'failed' }));
    expect(deps.finalizeLastAssistantMessage).not.toHaveBeenCalled();
  });

  it('shows the Session suggestions as input hints, not as options on the receipt', async () => {
    const router = makeRouter({ run: vi.fn().mockResolvedValue({ kind: 'execute', created: false, status: 'candidate',
      result: makeResult({ suggestions: ['补一条低音线（推荐）', '让中段突然安静'] }) }) });
    const deps = makeRoutedDeps(router);
    await runAgentTurn(makeInput(), deps);
    expect(router.commit).toHaveBeenCalledWith(expect.objectContaining({ suggestions: ['补一条低音线', '让中段突然安静'] }), expect.any(Function));
    expect(router.updateReceipt).toHaveBeenCalledWith('S1', 'revision-1', 'played', t('agentRevisionSaved'));
    expect(deps.setCommitSuggestions).toHaveBeenCalledWith(
      ['补一条低音线', '让中段突然安静'], routerRequest(deps).ref, 'revision-1',
    );
  });

  it('keeps the Session suggestions as input hints after a synthesized reply', async () => {
    const synthesize = vi.fn().mockResolvedValue('贝斯更稳了。');
    const router = makeRouter({ run: vi.fn().mockResolvedValue({ kind: 'execute', created: false, status: 'candidate',
      result: makeResult({ suggestions: ['补一条低音线（推荐）'] }), synthesize }) });
    const deps = makeRoutedDeps(router);
    await runAgentTurn(makeInput(), deps);
    expect(router.updateReceipt).toHaveBeenLastCalledWith('S1', 'revision-1', 'played', '贝斯更稳了。',
      { inputMode: 'normal', suggestions: ['补一条低音线'], systemNotice: null });
  });

  it('saves background revisions without touching the active editor or playing', async () => {
    const router = makeRouter();
    const deps = makeRoutedDeps(router, { isCurrentSession: () => false });
    await runAgentTurn(makeInput(), deps);
    expect(router.commit).toHaveBeenCalledOnce();
    expect(router.updateReceipt).toHaveBeenCalledOnce();
    expect(router.updateReceipt).toHaveBeenCalledWith('S1', 'revision-1', 'not_attempted', t('agentRevisionSaved'));
    expect(router.setEditorCode).not.toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
  });

  it('does not publish a stale-revision warning or checkpoint after rollback replaced the turn', async () => {
    let discarded: string | undefined;
    const router = makeRouter({
      commit: async ({ ref }) => {
        discarded = ref.turnId;
        return null;
      },
    });
    const deps = makeRoutedDeps(router, {
      isCurrentController: (_id, _controller, turnId) => !discarded || discarded !== turnId,
    });
    expect(await runAgentTurn(makeInput(), deps)).toBe('cancelled');
    expect(discarded).toBeTruthy();
    expect(deps.finalizeLastAssistantMessage).not.toHaveBeenCalled();
    expect(deps.checkpointSession).not.toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
  });

  it('rejects a revision when the editor changes during generation', async () => {
    const getLiveEditorCode = vi.fn().mockReturnValueOnce('CURRENT').mockReturnValue('edited');
    const router = makeRouter({ getLiveEditorCode });
    const deps = makeRoutedDeps(router);
    await runAgentTurn(makeInput(), deps);
    expect(router.updateReceipt).not.toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledOnce();
    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledWith(
      t('agentRevisionStale'), 'S1', expect.any(String), undefined, undefined, 'agentRevisionStale',
    );
  });

  it('saves a revision while an older version is previewed, leaving the preview playing', async () => {
    // The editor shows an older take, but the draft it reports is unchanged.
    const router = makeRouter({ isPreviewing: () => true });
    const deps = makeRoutedDeps(router);
    await runAgentTurn(makeInput(), deps);
    expect(router.commit).toHaveBeenCalledOnce();
    expect(router.updateReceipt).toHaveBeenCalledWith('S1', 'revision-1', 'not_attempted', t('agentRevisionSaved'));
    expect(deps.finalizeLastAssistantMessage).not.toHaveBeenCalledWith(
      t('agentRevisionStale'), expect.anything(), expect.anything(),
    );
    expect(router.setEditorCode).not.toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
  });

  it('saves a hand edit as its own version before the turn builds on it', async () => {
    const take = 's("bd")';
    const edited = 's("bd*2")';
    const router = makeRouter({
      snapshot: () => ({
        id: 'S1', title: 'Song', code: edited, createdAt: 0, updatedAt: 0,
        messages: [{ id: 'reply-0', role: 'assistant', content: 'Done', code: take, revisionId: 'rev-0', timestamp: 1 }],
        revisions: [{ id: 'rev-0', beforeCode: '', afterCode: take, playbackStatus: 'played', createdAt: 1 }],
      }),
      getLiveEditorCode: () => edited,
    });
    const prepareManualEdit = vi.fn(() => ({ revisionId: 'rev-edit', messageId: 'edit-1' }));
    const deps = makeRoutedDeps(router, { prepareManualEdit });

    await runAgentTurn(makeInput({ text: 'Add a bass line', selectedChoice: true, entryPoint: 'suggestion' }), deps);

    expect(prepareManualEdit).toHaveBeenCalledWith('S1', take, edited);
    expect(prepareManualEdit.mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(deps.acceptTurn).mock.invocationCallOrder[0]);
    const request = vi.mocked(router.run).mock.calls[0][0];
    expect(request.current).toEqual({ code: edited, revisionId: 'rev-edit' });
    expect(request.previous).toEqual({ code: take, revisionId: 'rev-0' });
    expect(JSON.parse(request.lastReceipt!)).toMatchObject({ revisionId: 'rev-edit', manualEdit: true });
    // The commit follows the saved edit, so it is not mistaken for a stale turn.
    expect(router.commit).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRevisionId: 'rev-edit', beforeCode: edited }), expect.any(Function),
    );
  });

  it('lets Router read earlier hummed takes and keeps each reading on the message it came from', async () => {
    const earlier = hummingRecording();
    const read = hummingAttachment();
    const saveFindings = vi.fn();
    const router = makeRouter({
      run: vi.fn(async request => {
        request.onHummingRead?.('user-0', read);
        request.onHummingRead?.('message-1', read);
        return { kind: 'reply', route: 'reply', text: 'Heard it' } as const;
      }),
      saveFindings,
      snapshot: () => ({ id: 'S1', title: 'Song', code: 'CURRENT', createdAt: 0, updatedAt: 0,
        messages: [{ id: 'user-0', role: 'user', content: 'hum', humming: earlier, timestamp: 1 }] }),
    });
    const deps = makeRoutedDeps(router, { analyticsOwnerKey: 'user:me' });

    await runAgentTurn(makeInput({ text: 'Use the tune I hummed' }), deps);

    expect(router.run).toHaveBeenCalledWith(expect.objectContaining({
      ownerKey: 'user:me', earlierHumming: [{ messageId: 'user-0', humming: earlier }],
    }));
    expect(saveFindings).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'user-0' }), { humming: read });
    expect(saveFindings).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'message-1' }), { humming: read });
  });

  it('stores the plan beside the code and hands the newest one to the next turn', async () => {
    const intent = { form: [{ name: 'A', from: 1, to: 4 }], lead: 'RH' };
    const router = makeRouter({
      run: vi.fn().mockResolvedValue({ kind: 'execute', created: false, status: 'candidate', result: { ...makeResult(), intent } }),
      snapshot: () => ({
        id: 'S1', title: 'Song', code: 'B', createdAt: 0, updatedAt: 0,
        messages: [
          { id: 'reply-0', role: 'assistant', content: 'Done', code: 'A', revisionId: 'rev-0', intent, timestamp: 1 },
          { id: 'reply-1', role: 'assistant', content: 'Edited', code: 'B', revisionId: 'rev-1', timestamp: 2 },
        ],
        revisions: [
          { id: 'rev-0', beforeCode: '', afterCode: 'A', playbackStatus: 'played', createdAt: 1 },
          { id: 'rev-1', beforeCode: 'A', afterCode: 'B', playbackStatus: 'played', createdAt: 2 },
        ],
      }),
      getLiveEditorCode: () => 'B',
    });
    await runAgentTurn(makeInput({ text: 'Where is the climax?' }), makeRoutedDeps(router));
    expect(vi.mocked(router.run).mock.calls[0][0].current).toEqual({ code: 'B', revisionId: 'rev-1', intent });
    expect(router.commit).toHaveBeenCalledWith(expect.objectContaining({ intent }), expect.any(Function));
  });

  it('saves nothing when the editor still holds the last take', async () => {
    const take = 's("bd")';
    const router = makeRouter({
      snapshot: () => ({
        id: 'S1', title: 'Song', code: take, createdAt: 0, updatedAt: 0,
        messages: [{ id: 'reply-0', role: 'assistant', content: 'Done', code: take, revisionId: 'rev-0', timestamp: 1 }],
        revisions: [{ id: 'rev-0', beforeCode: '', afterCode: take, playbackStatus: 'played', createdAt: 1 }],
      }),
      getLiveEditorCode: () => take,
    });
    const prepareManualEdit = vi.fn(() => ({ revisionId: 'rev-edit', messageId: 'edit-1' }));
    await runAgentTurn(makeInput(), makeRoutedDeps(router, { prepareManualEdit }));
    expect(prepareManualEdit).not.toHaveBeenCalled();
  });

  it('keeps the receipt when cancelled after commit and avoids playback', async () => {
    const controller = new AbortController();
    const router = makeRouter({ flushLocalWrites: async () => controller.abort() });
    const deps = makeRoutedDeps(router, { beginLoading: () => controller });
    await runAgentTurn(makeInput(), deps);
    expect(router.updateReceipt).toHaveBeenCalledOnce();
    expect(router.updateReceipt).toHaveBeenCalledWith('S1', 'revision-1', 'not_attempted', t('agentRevisionSaved'));
    expect(router.setEditorCode).toHaveBeenCalledWith('note("c3")');
    expect(deps.play).not.toHaveBeenCalled();
  });
});

describe('local Codex Agent turns', () => {
  it('reads and saves Codex research under the existing message key', async () => {
    const previous = { sessionId: 'S1', id: 'a'.repeat(64) };
    const next = { sessionId: 'S1', id: 'b'.repeat(64) };
    const saveFindings = vi.fn();
    const router = makeRouter({
      snapshot: () => ({
        id: 'S1', title: 'Song', code: 'CURRENT', createdAt: 0, updatedAt: 0,
        messages: [{ id: 'earlier', role: 'user', content: 'Find a score', timestamp: 1, studioResearch: [previous] }],
      }),
      saveFindings,
      run: vi.fn(async request => {
        request.codexResearch!.receive({
          type: 'research', action: 'search', cached: false, durationMs: 10, id: next.id,
          record: { query: 'score', sources: [], answer: 'No matches.' },
        }, 'router');
        return { kind: 'reply', route: 'reply', text: 'No matches.' } as const;
      }),
    });
    const deps = makeDeps({ codex: true, router });
    await runAgentTurn(makeInput(), deps);
    expect(routerRequest(deps).codexResearch?.scope.refs).toEqual([previous, next]);
    expect(saveFindings).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'message-1' }), { studioResearch: [next] });
  });

  async function simulate(mode: 'music' | 'audition' | 'humming' | 'chat' | 'unchanged' | 'edit' | 'reject' | 'lost') {
    const routes: string[] = [];
    const readHumming = vi.fn(async () => '{"takes":[{"take":2}]}');
    const sessionProgress = vi.fn();
    let editor = 'CURRENT';
    const router = makeRouter({ getLiveEditorCode: () => editor });
    vi.mocked(router.run).mockImplementation(async request => {
      if (mode === 'chat') return { kind: 'reply', route: 'reply', text: '音乐' };
      if (mode === 'humming' || mode === 'audition') await request.nativeRouter!('decision').chatWithTools([], []);
      const brief = JSON.stringify({ userRequest: request.text, task: 'Write a beat' });
      if (mode === 'audition') {
        const preview = await request.auditionSession!({ userRequest: request.text, task: 'keys', query: {}, previous: [], persona: '' });
        expect(preview).toEqual({ status: 'ready', candidates: [{ variantId: '123456789abc', sound: 'keys:2' }] });
        return { kind: 'reply', route: 'inspect', text: '试听' };
      }
      const { explanation, ...result } = await request.executeSession!({
        locale: 'zh', instruction: brief, preparedUserContent: brief, currentCode: request.current.code,
        enableThinking: true, preparedHistory: [],
        readers: mode === 'humming' ? createReadTools({ readHumming }) : undefined,
        onProgress: event => {
          if (event.kind === 'session_progress') sessionProgress(event.entry);
          else request.onProgress?.(event);
        },
      });
      return { kind: 'execute', result, created: false, status: result.committed ? 'candidate' : 'no_change',
        synthesize: async receipt => 'Router ' + explanation + ' ' + receipt.playback };
    });
    if (mode === 'reject') vi.mocked(router.commit).mockResolvedValue(null);
    const progress = vi.fn();
    const deps = makeDeps({ codex: true, router, makeProgressHandler: () => progress });
    // A slow cloud checkpoint must not hold the next Codex retry or send.
    if (mode === 'chat') vi.mocked(deps.checkpointSession).mockReturnValueOnce(new Promise<void>(() => {}));
    const changed = mode !== 'unchanged' && mode !== 'audition';
    vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
      if (path === '/sample-annotations/catalog.json') return Response.json({ schemaVersion: 1,
        samples: [{ variants: [{ id: '123456789abc', playback: 's("keys:2")' }] }] });
      const route = path.split('/').at(-1)!;
      routes.push(route);
      const { messageId, webTurnId } = JSON.parse(String(options.body));
      const turnId = 'native';
      if (route === 'router' && JSON.parse(String(options.body)).phase === 'delivery') {
        expect(JSON.parse(JSON.parse(String(options.body)).input).audition.task).toBe('keys');
        const text = JSON.stringify({ status: 'ready', candidates: [
          { variantId: '123456789abc', sound: 'keys:2' }, { variantId: 'invalid', sound: 'other' },
        ] });
        return new Response(JSON.stringify({ type: 'result', text }) + '\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
      }
      if (route === 'router') return new Response(JSON.stringify({ type: 'result', text: '{"reply":"ok"}', deepSeekSession: true }) + '\n',
        { headers: { 'Content-Type': 'application/x-ndjson' } });
      if (route === 'humming') expect(JSON.parse(String(options.body))).toMatchObject({ token: 'read', result: '{"takes":[{"take":2}]}' });
      if (route === 'status') return Response.json({ latest: { messageId: 'message-1', turnId } });
      if (route !== 'turn') return Response.json({});
      expect(JSON.parse(JSON.parse(String(options.body)).sessionBrief)).toEqual({ userRequest: 'make a beat', task: 'Write a beat' });
      if (mode === 'humming') expect(JSON.parse(String(options.body))).toMatchObject({ recordings: [], hummingReader: true });
      if (mode === 'edit') editor = 'my edit';
      const events = [
        { type: 'started', turnId, threadId: 'thread' },
        ...(mode === 'humming' ? [{ type: 'readHumming', token: 'read', takes: [2] }] : []),
        { type: 'activity', kind: 'commandExecution', stage: 'started', command: 'nova samples private' },
        { type: 'musicStep', action: 'samples' },
        { type: 'candidate', token: 'ticket', changed, code: changed ? 'NEW' : editor, answer: '音乐',
          intent: { form: [{ name: 'A', from: 1, to: 4 }] }, layerNotes: { KEYS: '电钢' },
          scoreSource: { header: {}, voices: {}, generated: {} }, suggestions: ['加鼓'] },
        ...(mode === 'lost' ? [] : [{ type: 'completed', messageId, turnId, changed, revisionId: changed ? 'rev-' + webTurnId : null }]),
      ];
      return new Response(events.map(e => JSON.stringify(e)).join('\n'), { headers: { 'Content-Type': 'application/x-ndjson' } });
    });
    try {
      await runAgentTurn(makeInput(mode === 'humming' ? { humming: hummingRecording() } : {}), deps);
      expect(router.run).toHaveBeenCalledOnce();
      expect(JSON.stringify(progress.mock.calls)).not.toContain('private');
      return { routes, router, deps, progress, readHumming, sessionProgress };
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it('confirms verified audition results without playback, a revision or a draft', async () => {
    const { routes, router, deps, progress } = await simulate('audition');
    expect(routes).toEqual(['router', 'router']);
    expect(router.commit).not.toHaveBeenCalled();
    expect(router.setEditorCode).not.toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledWith('试听', 'S1', expect.anything());
    expect(progress).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'code_draft' }));
  });

  it('routes a DeepSeek tool request back to the delegated Session reader', async () => {
    const { routes, readHumming } = await simulate('humming');
    expect(routes).toEqual(['router', 'turn', 'humming', 'accept']);
    expect(readHumming.mock.calls).toEqual([[[2]]]);
  });

  it('commits the streamed candidate and records playback', async () => {
    const { routes, router, deps, sessionProgress } = await simulate('music');
    expect(routes).toEqual(['turn', 'accept']);
    // The injected Router receives Session facts and bypasses narration.
    expect(sessionProgress).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tool', codexToolAction: 'searchSamples' }));
    expect(router.commit).toHaveBeenCalledWith(expect.objectContaining({
      code: 'NEW', summary: t('agentRevisionSaved'), layerNotes: { KEYS: '电钢' },
      intent: { form: [{ name: 'A', from: 1, to: 4 }] }, suggestions: ['加鼓'],
      scoreSource: { header: {}, voices: {}, generated: {} },
    }), expect.any(Function));
    expect(deps.play).toHaveBeenCalledOnce();
    expect(router.updateReceipt).toHaveBeenLastCalledWith('S1', 'revision-1', 'played', 'Router 音乐 played', expect.anything());
  });

  it('lets Router deliver a no-change handoff without reverting the confirmed native turn', async () => {
    const { routes, router, deps, progress } = await simulate('unchanged');
    expect(routes).toEqual(['turn', 'accept']);
    expect(router.commit).not.toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledWith('Router 音乐 not_attempted', 'S1', expect.anything());
    expect(progress).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'router_reply_complete' }));
  });

  it('confirms chat without a music revision', async () => {
    const { routes, router, deps } = await simulate('chat');
    expect(routes).toEqual([]);
    expect(router.commit).not.toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledWith('音乐', 'S1', expect.anything());
  });

  it('triggers first-turn naming on completion on the Codex compatible path with 0ms initial stage and retry support', async () => {
    const title = vi.fn();
    let firstTurn = true;
    const router = makeRouter({
      run: vi.fn(async () => ({ kind: 'reply', route: 'reply', text: 'Sure thing.' } as const)),
    });
    const deps = makeDeps({
      codex: true,
      router,
      acceptTurn: vi.fn(async (_text, _options, request) => {
        const isFirstUserMessage = firstTurn && !request.retryId;
        firstTurn = false;
        return {
          id: request.retryId ?? 'first-codex',
          isFirstUserMessage,
          isFirstMessageRetry: request.retryId === 'first-codex',
        };
      }),
    });

    const beginLoadingSpy = vi.spyOn(deps, 'beginLoading');

    await runAgentTurn(makeInput({ text: 'warm lo-fi chords', onFirstTurnCompleted: title }), deps);
    expect(beginLoadingSpy).toHaveBeenCalledWith('S1', expect.any(String), 'submitting');
    expect(title).toHaveBeenCalledOnce();
    expect(title).toHaveBeenCalledWith(expect.objectContaining({
      messageId: 'first-codex',
      turnId: expect.any(String),
      firstReply: 'Sure thing.',
    }));

    // Retrying the unrenamed first message can name with its new turnId; later turns cannot.
    await runAgentTurn(makeInput({
      text: 'warm lo-fi chords',
      skipAddMessage: true,
      messageId: 'first-codex',
      entryPoint: 'retry',
      images: [{ id: 'img-1', name: 'a.png', width: 10, height: 10, mimeType: 'image/png', size: 1, path: 'p' }],
      onFirstTurnCompleted: title,
    }), deps);
    expect(beginLoadingSpy).toHaveBeenLastCalledWith('S1', expect.any(String), 'preparing');
    expect(title).toHaveBeenCalledTimes(2);
    expect(title.mock.calls[1][0].turnId).not.toBe(title.mock.calls[0][0].turnId);

    await runAgentTurn(makeInput({ text: 'add drums', onFirstTurnCompleted: title }), deps);
    expect(title).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['edit', ['turn', 'cancel']],
    ['reject', ['turn', 'accept', 'rewind']],
    ['lost', ['turn', 'accept', 'status', 'rewind']],
  ] as const)('protects editor changes on %s', async (mode, expected) => {
    const { routes, router, deps } = await simulate(mode);
    expect(routes).toEqual(expected);
    expect(router.setEditorCode).not.toHaveBeenCalled();
    expect(deps.play).not.toHaveBeenCalled();
  });
});

describe('local acceptance and completion', () => {
  it('ends loading but never runs the agent or consumes a draft when the write fails', async () => {
    const onAccepted = vi.fn();
    const deps = makeDeps({ acceptTurn: vi.fn(async () => { throw new Error('quota'); }) });
    await expect(runAgentTurn(makeInput({ submission: { onAccepted } }), deps)).rejects.toThrow('quota');
    expect(onAccepted).not.toHaveBeenCalled();
    expect(deps.router.run).not.toHaveBeenCalled();
    expect(deps.endLoading).toHaveBeenCalledOnce();
  });

  it('accepts once before clarification and checkpoint, without a music revision', async () => {
    let resume!: () => void;
    const checkpoint = new Promise<void>(resolve => { resume = resolve; });
    const onAccepted = vi.fn();
    const deps = makeDeps({
      router: makeRouter({ run: vi.fn().mockResolvedValue({
        kind: 'execute', created: false, status: 'no_change', result: makeResult({ clarification: 'Which one?', committed: false }),
      }) }),
      checkpointSession: vi.fn(() => checkpoint),
    });
    const send = runAgentTurn(makeInput({ submission: { onAccepted } }), deps);
    await vi.waitFor(() => expect(deps.checkpointSession).toHaveBeenCalledOnce());
    expect(onAccepted).toHaveBeenCalledOnce();
    expect(onAccepted.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(deps.router.run).mock.invocationCallOrder[0]);
    expect(deps.router.commit).not.toHaveBeenCalled();
    expect(deps.finalizeLastAssistantMessage).toHaveBeenCalledWith('Which one?', 'S1', expect.any(String));
    resume();
    await expect(send).resolves.toBe('sent');
  });

  it('keeps the accepted playback on late stop during synthesis', async () => {
    const controller = new AbortController();
    const onAccepted = vi.fn();
    const deps = makeDeps({
      beginLoading: () => controller,
      router: makeRouter({ run: vi.fn().mockResolvedValue({
        kind: 'execute', created: true, status: 'candidate', result: makeResult(),
        synthesize: async () => { controller.abort(); return 'late'; },
      }) }),
    });
    await expect(runAgentTurn(makeInput({ submission: { onAccepted } }), deps)).resolves.toBe('sent');
    expect(onAccepted).toHaveBeenCalledOnce();
    expect(deps.router.updateReceipt).toHaveBeenCalledOnce();
    expect(deps.router.updateReceipt).toHaveBeenCalledWith('S1', 'revision-1', 'played', expect.any(String));
  });

  it('finishes a background turn after the source input unmounts, without playing in another session', async () => {
    const scope = new AbortController();
    let active = true;
    const deps = makeDeps({ isCurrentSession: () => active });
    const onAccepted = vi.fn(() => { active = false; scope.abort(); });
    await expect(runAgentTurn(makeInput({ submission: { onAccepted, signal: scope.signal } }), deps)).resolves.toBe('sent');
    expect(onAccepted).toHaveBeenCalledOnce();
    expect(deps.router.commit).toHaveBeenCalledOnce();
    expect(deps.play).not.toHaveBeenCalled();
    expect(deps.router.updateReceipt).toHaveBeenCalledWith('S1', 'revision-1', 'not_attempted', expect.any(String));
  });
});
