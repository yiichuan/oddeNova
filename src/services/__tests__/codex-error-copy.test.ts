// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CodexClientError,
  CodexHttpError,
  CODEX_REASON_TO_NOTICE,
  localError,
  post,
  resolveCodexErrorReason,
  runCodexTurn,
  type CodexErrorReason,
} from '../codex-client';
import { createCodexRouter, parseCodexDecision } from '../codex-router';
import { cloudPost } from '../cloud-codex';
import { runCodexConversation } from '../codex-run';
import { CodexMaterialError, codexMaterials } from '../codex-materials';
import { assistRun } from '../codex-assistance';
import { conductConversation, type ConversationRequest } from '../conversation';
import { runAgentTurn, type AgentTurnDeps, type AgentTurnInput } from '../../hooks/useAgentRunner';
import { t } from '../../lib/i18n';
import { isSafeChatMessageTransfer } from '../../lib/humming-transfer';
import { setLanguagePreference } from '../../lib/language-preferences';
import { SYSTEM_NOTICE_KEYS, isSystemNoticeKey, type SystemNoticeKey } from '../../lib/system-notice';
import { resolveAssistantNoticeContent } from '../../lib/turn-status';
import { studioAccessDeniedView } from '../../lib/entry-view';
import { InvalidRouterResponse } from '../../agent/router';

const FORBIDDEN_USER_JARGON =
  /Codex\s*Agent|\bCodex\b|\bDeepSeek\b|\bFlash\b|\bChatGPT\b|codex\s+login|DEEPSEEK_API_KEY|对话\s*Agent|\bRouter\b|\/console|Sign\s+in\s+required|千问|\bQwen\b|Supabase|oddenova-strudel|桥接\s*helper|终端/i;

afterEach(() => {
  setLanguagePreference('system');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Codex user-facing error copy & structured reason codes', () => {
  it('maps every Codex reason/server code and HTTP status to the exact bilingual notice without internal jargon', () => {
    const cases: Array<{
      reason: unknown;
      status?: number;
      code?: string;
      expectedReason: CodexErrorReason;
      expectedNotice: SystemNoticeKey;
      zh: string;
      en: string;
    }> = [
      {
        reason: 'run_failed',
        expectedReason: 'turn_failed',
        expectedNotice: 'codexTurnFailed',
        zh: '这次没能完成，请稍后重试。',
        en: 'I couldn’t finish this request. Please try again later.',
      },
      {
        reason: 'codex_unavailable',
        expectedReason: 'service_unavailable',
        expectedNotice: 'codexServiceUnavailable',
        zh: '暂时无法连接创作服务，请稍后重试。',
        en: 'The music service is unavailable. Please try again later.',
      },
      {
        reason: undefined,
        status: 502,
        expectedReason: 'service_unavailable',
        expectedNotice: 'codexServiceUnavailable',
        zh: '暂时无法连接创作服务，请稍后重试。',
        en: 'The music service is unavailable. Please try again later.',
      },
      {
        reason: undefined,
        status: 503,
        expectedReason: 'service_unavailable',
        expectedNotice: 'codexServiceUnavailable',
        zh: '暂时无法连接创作服务，请稍后重试。',
        en: 'The music service is unavailable. Please try again later.',
      },
      {
        reason: 'Sign in required',
        expectedReason: 'sign_in_required',
        expectedNotice: 'codexSignInRequired',
        zh: '请登录后继续。',
        en: 'Sign in to continue.',
      },
      {
        reason: undefined,
        status: 401,
        expectedReason: 'sign_in_required',
        expectedNotice: 'codexSignInRequired',
        zh: '请登录后继续。',
        en: 'Sign in to continue.',
      },
      {
        reason: 'admin_required',
        expectedReason: 'permission_denied',
        expectedNotice: 'codexPermissionDenied',
        zh: '当前账号无权使用此功能。',
        en: 'This account doesn’t have access to this feature.',
      },
      {
        reason: 'deepseek_admin_required',
        expectedReason: 'permission_denied',
        expectedNotice: 'codexPermissionDenied',
        zh: '当前账号无权使用此功能。',
        en: 'This account doesn’t have access to this feature.',
      },
      {
        reason: 'router_admin_required',
        expectedReason: 'permission_denied',
        expectedNotice: 'codexPermissionDenied',
        zh: '当前账号无权使用此功能。',
        en: 'This account doesn’t have access to this feature.',
      },
      {
        reason: undefined,
        status: 403,
        expectedReason: 'permission_denied',
        expectedNotice: 'codexPermissionDenied',
        zh: '当前账号无权使用此功能。',
        en: 'This account doesn’t have access to this feature.',
      },
      {
        reason: 'usage_limit_exceeded',
        status: 429,
        expectedReason: 'usage_limit_exceeded',
        expectedNotice: 'codexUsageLimitExceeded',
        zh: '当前额度已用完，请在额度恢复后重试。',
        en: 'You’ve reached the usage limit. Try again when it resets.',
      },
      {
        reason: undefined,
        status: 429,
        expectedReason: 'rate_limited',
        expectedNotice: 'agentRateLimited',
        zh: '请求过于频繁，请稍后再试。',
        en: 'Too many requests. Please wait a moment and try again.',
      },
      {
        reason: 'chatgpt_required',
        status: 401,
        expectedReason: 'service_not_ready',
        expectedNotice: 'codexServiceNotReady',
        zh: '创作服务尚未就绪，请联系管理员。',
        en: 'The music service isn’t ready. Contact an administrator.',
      },
      {
        reason: 'deepseek_unavailable',
        expectedReason: 'service_not_ready',
        expectedNotice: 'codexServiceNotReady',
        zh: '创作服务尚未就绪，请联系管理员。',
        en: 'The music service isn’t ready. Contact an administrator.',
      },
      {
        reason: 'model_unavailable',
        expectedReason: 'model_unavailable',
        expectedNotice: 'codexModelUnavailable',
        zh: '当前创作服务不可用，请联系管理员。',
        en: 'The selected music service is unavailable. Contact an administrator.',
      },
      {
        reason: 'decision_invalid',
        expectedReason: 'reply_failed',
        expectedNotice: 'codexReplyFailed',
        zh: '这次没能生成回复，请重试。',
        en: 'I couldn’t generate a reply. Please try again.',
      },
      {
        reason: 'router_failed',
        expectedReason: 'reply_failed',
        expectedNotice: 'codexReplyFailed',
        zh: '这次没能生成回复，请重试。',
        en: 'I couldn’t generate a reply. Please try again.',
      },
      {
        reason: 'router_timeout',
        expectedReason: 'reply_timeout',
        expectedNotice: 'codexReplyTimeout',
        zh: '等待回复超时，请重试。',
        en: 'The reply timed out. Please try again.',
      },
      {
        reason: undefined,
        status: 413,
        expectedReason: 'request_too_large',
        expectedNotice: 'codexRequestTooLarge',
        zh: '内容过大，请缩短消息或减少附件后重试。',
        en: 'Shorten your message or remove attachments and try again.',
      },
      {
        reason: '消息过长',
        code: 'request_too_large',
        expectedReason: 'request_too_large',
        expectedNotice: 'codexRequestTooLarge',
        zh: '内容过大，请缩短消息或减少附件后重试。',
        en: 'Shorten your message or remove attachments and try again.',
      },
      {
        reason: 'invalid_image',
        expectedReason: 'image_read_failed',
        expectedNotice: 'codexImageReadFailed',
        zh: '无法读取图片，请重新上传。',
        en: 'I couldn’t read the image. Please upload it again.',
      },
      {
        reason: 'deepseek_material',
        expectedReason: 'image_unsupported',
        expectedNotice: 'codexImageUnsupported',
        zh: '当前模式不支持图片，请移除图片后重试。',
        en: 'This mode doesn’t support images. Remove the images and try again.',
      },
      {
        reason: 'unknown_take',
        expectedReason: 'recording_not_found',
        expectedNotice: 'codexRecordingNotFound',
        zh: '此设备找不到录音，请重新录制。',
        en: 'Recording not found on this device. Please record again.',
      },
      {
        reason: 'humming_failed',
        expectedReason: 'humming_failed',
        expectedNotice: 'codexHummingFailed',
        zh: '未能识别哼唱，请重试或重新录制。',
        en: 'I couldn’t transcribe the humming. Try again or record a new take.',
      },
      {
        reason: 'humming_agent_changed',
        expectedReason: 'humming_settings_changed',
        expectedNotice: 'codexHummingSettingsChanged',
        zh: '录音处理方式已变化，请先保留录音，再刷新重试。',
        en: 'Recording settings changed. Keep your recording, then refresh and try again.',
      },
      {
        reason: 'material_unavailable',
        expectedReason: 'material_unavailable',
        expectedNotice: 'codexMaterialUnavailable',
        zh: '无法读取所需素材，请检查后重试。',
        en: 'I couldn’t read the required material. Check it and try again.',
      },
      {
        reason: 'invalid_media',
        expectedReason: 'material_unavailable',
        expectedNotice: 'codexMaterialUnavailable',
        zh: '无法读取所需素材，请检查后重试。',
        en: 'I couldn’t read the required material. Check it and try again.',
      },
      {
        reason: '当前作品正在处理另一项操作',
        code: 'busy',
        expectedReason: 'busy',
        expectedNotice: 'codexBusy',
        zh: '上一项操作尚未结束，请稍候。',
        en: 'The previous operation is still finishing. Please wait.',
      },
      {
        reason: 'duplicate',
        expectedReason: 'updated_in_another_tab',
        expectedNotice: 'codexUpdatedInAnotherTab',
        zh: '另一页已更新此作品，请先保留手改并核对最新版本。',
        en: 'Another tab updated this piece. Keep your edits and review the latest version.',
      },
      {
        reason: 'conflicting_run',
        expectedReason: 'check_previous_result',
        expectedNotice: 'codexCheckPreviousResult',
        zh: '请先核对上一轮结果，暂勿重复发送。',
        en: 'Check the previous result before sending again.',
      },
      {
        reason: 'stale_run',
        expectedReason: 'check_previous_result',
        expectedNotice: 'codexCheckPreviousResult',
        zh: '请先核对上一轮结果，暂勿重复发送。',
        en: 'Check the previous result before sending again.',
      },
      {
        reason: '会话已删除',
        code: 'session_deleted',
        expectedReason: 'session_deleted',
        expectedNotice: 'codexSessionDeleted',
        zh: '此会话已删除。',
        en: 'This conversation was deleted.',
      },
    ];

    for (const c of cases) {
      const actualReason = resolveCodexErrorReason(c.reason, { status: c.status, code: c.code });
      expect(actualReason).toBe(c.expectedReason);
      expect(CODEX_REASON_TO_NOTICE[actualReason]).toBe(c.expectedNotice);

      const errZh = c.status !== undefined
        ? new CodexHttpError(c.status, c.reason, c.code, 'zh')
        : localError(c.reason, c.code, 'zh');
      const errEn = c.status !== undefined
        ? new CodexHttpError(c.status, c.reason, c.code, 'en')
        : localError(c.reason, c.code, 'en');

      expect(errZh).toBeInstanceOf(CodexClientError);
      expect(errZh.systemNotice).toBe(c.expectedNotice);
      expect(errZh.message).toBe(c.zh);
      expect(errEn.message).toBe(c.en);
      expect(errZh.message).not.toMatch(FORBIDDEN_USER_JARGON);
      expect(errEn.message).not.toMatch(FORBIDDEN_USER_JARGON);
    }
  });

  it('preserves HTTP status across all Codex endpoints for 401/403/413/429/502/503', async () => {
    const routes = ['run', 'turn', 'router', 'accept', 'status', 'rewind', 'run-control', 'run-status', 'run-stream', 'humming'];
    const statuses: Array<[number, SystemNoticeKey]> = [
      [401, 'codexSignInRequired'],
      [403, 'codexPermissionDenied'],
      [413, 'codexRequestTooLarge'],
      [429, 'agentRateLimited'],
      [502, 'codexServiceUnavailable'],
      [503, 'codexServiceUnavailable'],
    ];

    for (const route of routes) {
      for (const [status, expectedNotice] of statuses) {
        vi.stubGlobal('fetch', async () => new Response(JSON.stringify({}), { status }));
        try {
          await post(route, {}, AbortSignal.timeout(2000));
          expect.unreachable('Expected CodexHttpError');
        } catch (error) {
          expect(error).toBeInstanceOf(CodexHttpError);
          const httpError = error as CodexHttpError;
          expect(httpError.status).toBe(status);
          expect(httpError.systemNotice).toBe(expectedNotice);
          expect(httpError.message).not.toMatch(FORBIDDEN_USER_JARGON);
        }
      }
    }
  });

  it('retries recovery status check on structured busy reason regardless of UI language and falls back cleanly', async () => {
    setLanguagePreference('en');
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const route = url.split('/').pop()!;
      calls.push(route);
      if (route === 'turn') {
        const events = [
          { type: 'started', threadId: 't', turnId: 'native' },
          { type: 'candidate', code: 'note("c4")', answer: 'ok', changed: true, token: 'tok' },
          // Stream ends without completed event so recovery runs.
        ];
        return new Response(events.map(e => JSON.stringify(e)).join('\n'), {
          headers: { 'content-type': 'application/x-ndjson' },
        });
      }
      if (route === 'accept') return Response.json({ accepted: true });
      if (route === 'status') {
        const statusCalls = calls.filter(c => c === 'status').length;
        if (statusCalls === 1) {
          return new Response(JSON.stringify({ error: '当前作品正在处理另一项操作', code: 'busy' }), { status: 409 });
        }
        return Response.json({ latest: { messageId: 'm', turnId: 'native' } });
      }
      if (route === 'rewind') return Response.json({ code: '' });
      return Response.json({});
    });

    await expect(runCodexTurn({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
      text: 'test',
      uiLanguage: 'en',
      signal: AbortSignal.timeout(5000),
    } as ConversationRequest, { code: '', revisionId: null }, () => true)).rejects.toMatchObject({
      reason: 'service_unavailable',
      systemNotice: 'codexServiceUnavailable',
    });
    expect(calls.filter(c => c === 'status')).toHaveLength(2);
    expect(calls).toContain('rewind');
  });

  it('strips internal jargon from codex-router stream errors, empty results, and parseCodexDecision', async () => {
    for (const [serverError, expectedNotice] of [
      ['decision_invalid', 'codexReplyFailed'],
      ['router_timeout', 'codexReplyTimeout'],
      ['deepseek_unavailable', 'codexServiceNotReady'],
      ['router_admin_required', 'codexPermissionDenied'],
      ['router_failed', 'codexReplyFailed'],
    ] as const) {
      vi.stubGlobal('fetch', async () => new Response(
        JSON.stringify({ type: 'error', error: serverError, code: serverError }) + '\n',
        { headers: { 'content-type': 'application/x-ndjson' } },
      ));
      const router = createCodexRouter({
        ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
        text: 'hello',
        uiLanguage: 'zh',
        signal: AbortSignal.timeout(3000),
        current: { code: '' },
      });
      await expect(router('delivery').chatWithTools([{ role: 'system', content: 'sys' }], [])).rejects.toMatchObject({
        systemNotice: expectedNotice,
      });
    }

    // Empty delivery response -> codexReplyFailed (no "对话 Agent" / "Router")
    vi.stubGlobal('fetch', async () => new Response(
      JSON.stringify({ type: 'result', text: '   ' }) + '\n',
      { headers: { 'content-type': 'application/x-ndjson' } },
    ));
    const router = createCodexRouter({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
      text: 'hello',
      uiLanguage: 'en',
      signal: AbortSignal.timeout(3000),
      current: { code: '' },
    });
    await expect(router('delivery').chatWithTools([{ role: 'system', content: 'sys' }], [])).rejects.toMatchObject({
      systemNotice: 'codexReplyFailed',
      message: 'I couldn’t generate a reply. Please try again.',
    });

    // Invalid decision JSON -> InvalidRouterResponse with structured systemNotice
    try {
      parseCodexDecision('not-json', [], 'zh');
      expect.unreachable('Expected InvalidRouterResponse');
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidRouterResponse);
      expect((error as Error & { systemNotice?: SystemNoticeKey }).systemNotice).toBe('codexReplyFailed');
      expect((error as Error).message).toBe('这次没能生成回复，请重试。');
      expect((error as Error).message).not.toMatch(FORBIDDEN_USER_JARGON);
    }
  });

  it('replaces bare Sign in required in cloud-codex and codex-run with localized codexSignInRequired', async () => {
    await expect(
      cloudPost('turn', { sessionId: JSON.stringify(['guest', 'song']) }, AbortSignal.timeout(2000)),
    ).rejects.toMatchObject({
      status: 401,
      reason: 'sign_in_required',
      systemNotice: 'codexSignInRequired',
    });

    await expect(
      runCodexConversation(
        {
          ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
          ownerKey: 'guest',
          text: 'hello',
          uiLanguage: 'zh',
          current: { code: '' },
          signal: AbortSignal.timeout(2000),
        },
        { scope: { web: false, refs: [], refresh: false } } as never,
        { revisionId: null, revisionIds: [] },
        () => true,
        () => true,
      ),
    ).rejects.toMatchObject({
      status: 401,
      reason: 'sign_in_required',
      systemNotice: 'codexSignInRequired',
      message: '请登录后继续。',
    });
  });

  it('surfaces structured systemNotice from codex-materials, codex-assistance, and conversation audition unavailable', async () => {
    const imgErr = new CodexMaterialError('invalid_image', 'en');
    expect(imgErr.systemNotice).toBe('codexImageReadFailed');
    expect(imgErr.message).toBe('I couldn’t read the image. Please upload it again.');

    const takeErr = new CodexMaterialError('unknown_take', 'zh');
    expect(takeErr.systemNotice).toBe('codexRecordingNotFound');
    expect(takeErr.message).toBe('此设备找不到录音，请重新录制。');

    // Missing recording in codexMaterials -> structured codexRecordingNotFound
    await expect(codexMaterials({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
      text: 'hum',
      uiLanguage: 'zh',
      ownerKey: '',
      current: { code: '' },
      humming: { kind: 'humming', schemaVersion: 1, id: 'missing-take', recordingDurationSeconds: 3 },
      signal: AbortSignal.timeout(2000),
    })).rejects.toMatchObject({
      code: 'unknown_take',
      systemNotice: 'codexRecordingNotFound',
      message: '此设备找不到录音，请重新录制。',
    });

    // assistRun preserves machine code message while attaching systemNotice
    await expect(assistRun({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
      text: 'hum',
      ownerKey: 'user:alice',
      current: { code: '' },
      signal: AbortSignal.timeout(2000),
    }, { kind: 'take', id: 'missing' }, false)).rejects.toMatchObject({
      message: 'unknown_take',
      systemNotice: 'codexRecordingNotFound',
    });

    // conversation.ts missing auditionSession -> structured codexServiceUnavailable (no "Codex Agent")
    const fakeCaller = () => ({
      managesRouterRequest: true,
      async chatWithTools() {
        return {
          content: null,
          toolCalls: [{
            id: 'tc-1',
            name: 'inspectSession',
            arguments: JSON.stringify({ question: '找个钢琴音色', includeSoundCandidates: true }),
          }],
        };
      },
    });
    await expect(conductConversation(
      {
        ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
        text: '推荐个钢琴',
        uiLanguage: 'zh',
        current: { code: '' },
        signal: AbortSignal.timeout(2000),
        nativeRouter: fakeCaller,
      },
      {
        demo: false,
        voice: () => ({ name: 'Nova', block: '' }),
        describeImages: vi.fn(),
        readHummingTake: vi.fn(),
        soundingEvents: vi.fn(),
        findCandidateSound: vi.fn(),
      },
    )).rejects.toMatchObject({
      reason: 'service_unavailable',
      systemNotice: 'codexServiceUnavailable',
      message: '暂时无法连接创作服务，请稍后重试。',
    });
  });

  it('guards useAgentRunner Codex branch against raw errMsg leaks, separates blank vs existing failures, and keeps receipt systemNotice', async () => {
    const makeBaseDeps = (code: string, run: AgentTurnDeps['router']['run']): AgentTurnDeps => {
      let currentController: AbortController | null = null;
      return {
        codex: true,
        router: {
          run,
          snapshot: () => ({
            id: 'S1', title: 'Song', code, createdAt: 0, updatedAt: 0, messages: [],
          }),
          commit: vi.fn(async () => 'rev-1'),
          updateReceipt: vi.fn(),
          flushLocalWrites: vi.fn(async () => {}),
          getLiveEditorCode: () => code,
          setEditorCode: vi.fn(),
        },
        makeProgressHandler: () => vi.fn(),
        play: vi.fn(async () => true),
        engineStatus: () => 'ready',
        getCurrentId: () => 'S1',
        isCurrentSession: () => true,
        snapshotHistory: () => [],
        acceptTurn: vi.fn(async () => ({ id: 'u1', isFirstUserMessage: false, isFirstMessageRetry: false })),
        finalizeLastAssistantMessage: vi.fn(),
        checkpointSession: vi.fn(async () => {}),
        beginLoading: () => {
          currentController = new AbortController();
          return currentController;
        },
        endLoading: vi.fn(),
        isCurrentController: (_id, c) => c === currentController,
        resetSuggestions: vi.fn(),
        setCommitSuggestions: vi.fn(),
        getModelConfig: () => ({ provider: 'codex', model: 'codex' }),
        trackAgentTurnStarted: vi.fn(),
        trackAgentTurnFinished: vi.fn(),
      };
    };

    const input: AgentTurnInput = {
      text: 'write a melody',
      entryPoint: 'text',
      includeHistory: false,
    };

    // 1. Raw internal error never leaks into user bubble in Codex mode.
    setLanguagePreference('zh');
    const leakDeps = makeBaseDeps('', vi.fn(async () => {
      throw new Error('DEEPSEEK_API_KEY missing for Codex Agent Router at /console via codex login');
    }));
    await runAgentTurn(input, leakDeps);
    const leakCall = vi.mocked(leakDeps.finalizeLastAssistantMessage).mock.calls[0];
    expect(leakCall[0]).toBe('这次没能完成，请稍后重试。');
    expect(leakCall[0]).not.toMatch(FORBIDDEN_USER_JARGON);
    expect(leakCall[5]).toBe('codexTurnFailed');

    // 2. Blank piece failure -> agentRouterCreateFailed; existing piece failure -> agentRouterExecutionFailed.
    const blankDeps = makeBaseDeps('', vi.fn(async () => ({
      kind: 'execute',
      created: true,
      status: 'failed',
      result: { code: '', committed: false, iterations: 1, terminationReason: 'validation_failed' },
    } as const)));
    await runAgentTurn(input, blankDeps);
    expect(vi.mocked(blankDeps.finalizeLastAssistantMessage).mock.calls[0][5]).toBe('agentRouterCreateFailed');

    const editDeps = makeBaseDeps('note("c4")', vi.fn(async () => ({
      kind: 'execute',
      created: false,
      status: 'failed',
      result: { code: 'note("c4")', committed: false, iterations: 1, terminationReason: 'validation_failed' },
    } as const)));
    await runAgentTurn(input, editDeps);
    expect(vi.mocked(editDeps.finalizeLastAssistantMessage).mock.calls[0][5]).toBe('agentRouterExecutionFailed');

    // 3. Standard execution receipt returned by synthesize preserves systemNotice (not cleared to null).
    const receiptDeps = makeBaseDeps('', vi.fn(async () => ({
      kind: 'execute',
      created: true,
      status: 'candidate',
      result: { code: 'note("c4")', committed: true, iterations: 1, terminationReason: 'committed' },
      synthesize: async () => ({ text: '已保存新作品。', systemNotice: 'agentRouterCreated' as const }),
    } as const)));
    await runAgentTurn(input, receiptDeps);
    expect(vi.mocked(receiptDeps.router.updateReceipt).mock.calls.at(-1)?.[4]).toMatchObject({
      systemNotice: 'agentRouterCreated',
    });
  });

  it('renders bilingual studio entry fallback without admin/Codex jargon and cleans rollbackSyncFailed', () => {
    setLanguagePreference('zh');
    const zhHtml = renderToStaticMarkup(studioAccessDeniedView());
    expect(zhHtml).toContain('暂时无法打开工作室，请稍后重试。');
    expect(zhHtml).not.toMatch(FORBIDDEN_USER_JARGON);

    setLanguagePreference('en');
    const enHtml = renderToStaticMarkup(studioAccessDeniedView());
    expect(enHtml).toContain('The studio is temporarily unavailable. Please try again later.');
    expect(enHtml).not.toMatch(FORBIDDEN_USER_JARGON);

    expect(t('rollbackSyncFailed', 'zh')).toBe('已在本地回滚，下次创作前将重试同步。');
    expect(t('rollbackSyncFailed', 'en')).toBe('Rolled back locally. Sync will retry before your next edit.');
    expect(t('rollbackSyncFailed', 'zh')).not.toMatch(FORBIDDEN_USER_JARGON);
    expect(t('rollbackSyncFailed', 'en')).not.toMatch(FORBIDDEN_USER_JARGON);
  });

  it('validates all SYSTEM_NOTICE_KEYS for transfer allowlist, live language switching, and unknown-key fallback', () => {
    expect(SYSTEM_NOTICE_KEYS.length).toBeGreaterThanOrEqual(40);
    for (const key of SYSTEM_NOTICE_KEYS) {
      expect(isSystemNoticeKey(key)).toBe(true);
      expect(isSafeChatMessageTransfer({
        id: 'a-' + key,
        role: 'assistant',
        content: t(key, 'zh'),
        systemNotice: key,
        timestamp: 1,
      })).toBe(true);

      const zhText = resolveAssistantNoticeContent({ content: 'stale', systemNotice: key }, 'zh');
      const enText = resolveAssistantNoticeContent({ content: 'stale', systemNotice: key }, 'en');
      expect(zhText).toBe(t(key, 'zh'));
      expect(enText).toBe(t(key, 'en'));
      expect(zhText).not.toBe(key);
      expect(enText).not.toBe(key);
      expect(zhText).not.toMatch(FORBIDDEN_USER_JARGON);
      expect(enText).not.toMatch(FORBIDDEN_USER_JARGON);
    }

    // Unknown future key safely degrades to stored fallback content.
    expect(resolveAssistantNoticeContent({
      content: 'Stored fallback message',
      systemNotice: 'unknownFutureCodexNotice' as SystemNoticeKey,
    }, 'zh')).toBe('Stored fallback message');
    expect(isSafeChatMessageTransfer({
      id: 'a-future',
      role: 'assistant',
      content: 'Stored fallback message',
      systemNotice: 'unknownFutureCodexNotice',
      timestamp: 1,
    })).toBe(false);
  });
});
