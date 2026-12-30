// @vitest-environment happy-dom
import { EventEmitter } from 'node:events';
import { channel } from 'node:diagnostics_channel';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { Sandbox } from '@vercel/sandbox';
import {
  CODEX_TRACE_ID_HEADER,
  READER_CANCEL_TIMEOUT_MS,
  sanitizeClientStreamTelemetry,
  type ClientStreamTelemetry,
  type ServerStreamTelemetry,
} from '../shared/codex-stream';
import {
  CodexStreamError,
  cancelReaderBounded,
  readEvents,
  subscribeCodexStreamTelemetry,
} from '../src/services/codex-client';
import { CodexHttpError } from '../src/services/codex-error';
import { notifyComposerInteractive } from '../src/services/codex-stream-telemetry';
import { createCodexRouter } from '../src/services/codex-router';
import { routeConversation } from '../src/agent/router';
import { runAgentTurn, type AgentTurnDeps } from '../src/hooks/useAgentRunner';
import { isAbortError } from '../src/lib/errors';
import { listen } from '../server/codex/http';
import type { MusicService } from '../server/codex/service';
import gateway from '../server/codex-gateway';
import { authenticateUser } from '../server/session-utils';

vi.mock('../server/session-utils', () => ({ authenticateUser: vi.fn() }));

const FORBIDDEN_USER_JARGON =
  /Codex\s*Agent|\bCodex\b|\bDeepSeek\b|\bFlash\b|\bChatGPT\b|\bRouter\b|\/console|Sign\s+in\s+required/i;

function ndjsonResponse(chunks: Array<string | Uint8Array>, options?: { keepOpen?: boolean; headers?: Record<string, string> }) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      }
      if (!options?.keepOpen) controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', ...options?.headers },
  });
}

function makeFakeReaderResponse(opts: {
  reads: Array<() => Promise<ReadableStreamReadResult<Uint8Array>>>;
  cancel: () => Promise<void>;
}) {
  let idx = 0;
  const reader = {
    read: vi.fn(() => {
      const fn = opts.reads[idx++];
      return fn ? fn() : new Promise<ReadableStreamReadResult<Uint8Array>>(() => {});
    }),
    cancel: vi.fn(() => opts.cancel()),
    releaseLock: vi.fn(),
    closed: new Promise<void>(() => {}),
  };
  return {
    reader,
    response: {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/x-ndjson; charset=utf-8' }),
      body: { getReader: () => reader },
    } as unknown as Response,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('P0: Router early progression on first terminal frame, bounded cancel, framing, no blind retry, and sanitized telemetry', () => {
  it('advances immediately (<=200ms) on first valid result without waiting for EOF, releases serial tail, records client_close, and never calls server cancel', async () => {
    const telemetry: ClientStreamTelemetry[] = [];
    const unsubscribe = subscribeCodexStreamTelemetry(t => telemetry.push(t));
    const routes: string[] = [];
    let callCount = 0;
    let cancelCalls = 0;
    const encoder = new TextEncoder();

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      routes.push(url);
      callCount++;
      const payload = callCount === 1
        ? JSON.stringify({ type: 'result', text: JSON.stringify({ reply: '第一轮完成' }) }) + '\n'
        : JSON.stringify({ type: 'result', text: '交付回复完成' }) + '\n';
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(payload));
          // Intentionally never call controller.close() — simulates proxy holding HTTP stream open after terminal frame.
        },
        cancel() {
          cancelCalls++;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
      });
    }));

    try {
      const router = createCodexRouter({
        ref: { sessionId: 's1', messageId: 'm1', turnId: 't1' },
        text: '测试不等待EOF',
        uiLanguage: 'zh',
        signal: AbortSignal.timeout(5000),
        current: { code: '' },
      });

      const started = performance.now();
      const decisionPromise = router('decision').chatWithTools([{ role: 'system', content: 'sys' }], []);
      const deliveryPromise = router('delivery').chatWithTools([{ role: 'system', content: 'sys' }], []);

      const [decision, delivery] = await Promise.all([decisionPromise, deliveryPromise]);
      const elapsed = performance.now() - started;

      expect(elapsed).toBeLessThan(200);
      expect(decision).toEqual({ content: '第一轮完成', toolCalls: [] });
      expect(delivery).toEqual({ content: '交付回复完成', toolCalls: [] });
      expect(cancelCalls).toBe(2);
      // Must never trigger server business /cancel or /run-control
      expect(routes.every(r => r.endsWith('/router'))).toBe(true);
      expect(telemetry).toHaveLength(2);
      for (const item of telemetry) {
        expect(item.streamClose).toBe('client_close');
        expect(item.streamClose).not.toBe('eof');
        expect(item.terminalFrameType).toBe('result');
        expect(item.closeReason).toBe('terminal_frame');
        expect(item.readerCancelMs).toBeGreaterThanOrEqual(0);
        expect(item.readerCancelTimedOut).toBe(false);
        expect(item.serviceFinishedAtMs).toBeGreaterThanOrEqual(0);
        // Direct service call must NOT fabricate uiFinishedAtMs before real UI settlement.
        expect(item.uiFinishedAtMs).toBeUndefined();
      }
    } finally {
      unsubscribe();
    }
  });

  it('bounds a permanently hanging reader.cancel() to READER_CANCEL_TIMEOUT_MS (1s) and swallows sync/async rejections without unhandled rejections', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    const telemetry: ClientStreamTelemetry[] = [];
    const unsubscribe = subscribeCodexStreamTelemetry(t => telemetry.push(t));
    const encoder = new TextEncoder();

    try {
      // 1) Hanging reader.cancel() -> resolves at exactly 1000ms
      const hanging = makeFakeReaderResponse({
        reads: [
          async () => ({ value: encoder.encode(JSON.stringify({ type: 'result', text: '完成' }) + '\n'), done: false }),
          () => new Promise(() => {}), // Never EOF
        ],
        cancel: () => new Promise(() => {}), // Permanently hangs
      });
      vi.stubGlobal('fetch', vi.fn(async () => hanging.response));

      const router = createCodexRouter({
        ref: { sessionId: 's', messageId: 'm', turnId: 't' },
        text: 'hang cancel',
        uiLanguage: 'zh',
        signal: new AbortController().signal,
        current: { code: '' },
      });

      let settled = false;
      const promise = router('delivery').chatWithTools([{ role: 'system', content: 'sys' }], []).then(res => {
        settled = true;
        return res;
      });

      await vi.advanceTimersByTimeAsync(READER_CANCEL_TIMEOUT_MS - 1);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      const res = await promise;
      expect(settled).toBe(true);
      expect(res).toEqual({ content: '完成', toolCalls: [] });
      expect(telemetry.at(-1)).toMatchObject({
        streamClose: 'client_close',
        readerCancelTimedOut: true,
        readerCancelMs: READER_CANCEL_TIMEOUT_MS,
      });

      // 2) Async-rejecting reader.cancel() -> exits immediately, zero unhandled rejection
      const asyncReject = makeFakeReaderResponse({
        reads: [
          async () => ({ value: encoder.encode(JSON.stringify({ type: 'result', text: '异步拒绝清理' }) + '\n'), done: false }),
        ],
        cancel: () => Promise.reject(new Error('cancel async boom')),
      });
      vi.stubGlobal('fetch', vi.fn(async () => asyncReject.response));
      const res2 = await router('delivery').chatWithTools([{ role: 'system', content: 'sys' }], []);
      expect(res2).toEqual({ content: '异步拒绝清理', toolCalls: [] });
      expect(telemetry.at(-1)).toMatchObject({
        streamClose: 'client_close',
        readerCancelTimedOut: false,
      });

      // 3) Sync-throwing reader.cancel() -> exits immediately, zero unhandled rejection
      const syncThrowReader = {
        cancel: () => { throw new Error('cancel sync boom'); },
      } as unknown as ReadableStreamDefaultReader<Uint8Array>;
      const syncRes = await cancelReaderBounded(syncThrowReader, READER_CANCEL_TIMEOUT_MS);
      expect(syncRes).toMatchObject({ timedOut: false, rejected: true });

      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      unsubscribe();
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('handles split lines, coalesced frames, multi-byte UTF-8 split across chunks, EOF without trailing newline, duplicate terminal frames, late errors, and invalid/truncated JSON', async () => {
    const encoder = new TextEncoder();

    // A) Split line + coalesced lines + 3-byte Chinese + 4-byte emoji split mid-character + blank keepalive + EOF without trailing \n
    const chineseAndEmoji = JSON.stringify({ type: 'delta', text: '烟雨江南🎵🎼' });
    const chineseBytes = encoder.encode(chineseAndEmoji + '\n\n' + JSON.stringify({ type: 'result', text: '尾行无换行' }));
    // Split right in the middle of the multi-byte UTF-8 characters
    const split1 = chineseBytes.slice(0, 26);
    const split2 = chineseBytes.slice(26, 31);
    const split3 = chineseBytes.slice(31);
    const collected: Array<{ type: string; text?: string }> = [];
    for await (const frame of readEvents<{ type: string; text?: string }>(ndjsonResponse([split1, split2, split3]))) {
      collected.push(frame);
    }
    expect(collected).toEqual([
      { type: 'delta', text: '烟雨江南🎵🎼' },
      { type: 'result', text: '尾行无换行' },
    ]);

    // B) Same-chunk duplicate terminal frames AND late error after valid result -> accepts first result, ignores trailing duplicate/error
    const coalescedTerminal =
      JSON.stringify({ type: 'result', text: JSON.stringify({ reply: '首个合法结果' }) }) + '\n' +
      JSON.stringify({ type: 'result', text: JSON.stringify({ reply: '重复终帧不应采纳' }) }) + '\n' +
      JSON.stringify({ type: 'error', error: 'router_failed', code: 'router_failed' }) + '\n';

    vi.stubGlobal('fetch', vi.fn(async () => ndjsonResponse([coalescedTerminal], { keepOpen: true })));
    const router = createCodexRouter({
      ref: { sessionId: 's', messageId: 'm', turnId: 't' },
      text: 'dup',
      uiLanguage: 'zh',
      signal: AbortSignal.timeout(5000),
      current: { code: '' },
    });
    const out = await router('decision').chatWithTools([{ role: 'system', content: 'sys' }], []);
    expect(out).toEqual({ content: '首个合法结果', toolCalls: [] });

    // C) Malformed complete JSON line -> throws CodexStreamError('invalid_json'), never succeeds
    await expect(async () => {
      for await (const _ of readEvents(ndjsonResponse(['{"type":"broken"\n{"type":"result","text":"ok"}\n']))) {
        // consume
      }
    }).rejects.toMatchObject({
      name: 'CodexStreamError',
      streamKind: 'invalid_json',
      noRetry: true,
      systemNotice: 'codexResultUnconfirmed',
    });

    // D) Truncated incomplete JSON at EOF without newline -> throws CodexStreamError('truncated_line'), never succeeds
    await expect(async () => {
      for await (const _ of readEvents(ndjsonResponse(['{"type":"delta","text":"hi"}\n{"type":"res']))) {
        // consume
      }
    }).rejects.toMatchObject({
      name: 'CodexStreamError',
      streamKind: 'truncated_line',
      noRetry: true,
      systemNotice: 'codexResultUnconfirmed',
    });

    // E) F6 + F6-ext: Invalid UTF-8 inside a frame is rejected as read_error (noRetry),
    // while valid terminal result + '\n' + trailing 0xFF in the SAME chunk MUST still
    // succeed because line framing splits on raw 0x0a before per-line fatal UTF-8 decoding!
    const validLineBytes = encoder.encode(JSON.stringify({ type: 'result', text: JSON.stringify({ reply: '好😀' }) }) + '\n');
    const sameChunkTrailingCorrupt = new Uint8Array([...validLineBytes, 0xff]);
    const fetchTrailing = vi.fn(async () => ndjsonResponse([sameChunkTrailingCorrupt]));
    vi.stubGlobal('fetch', fetchTrailing);
    const onRetryUtf = vi.fn();
    const routerAfter = createCodexRouter({
      ref: { sessionId: 's', messageId: 'm', turnId: 't' },
      text: 'same chunk trailing corrupt',
      uiLanguage: 'zh',
      signal: AbortSignal.timeout(5000),
      current: { code: '' },
    });
    const afterDecision = await routeConversation(
      routerAfter('decision'),
      [],
      'test',
      { hasCode: false, hasHumming: false, uiLanguage: 'zh' },
      { onRetry: onRetryUtf, locale: 'zh' },
    );
    expect(afterDecision).toEqual({ kind: 'reply', text: '好😀' });
    expect(fetchTrailing).toHaveBeenCalledTimes(1);
    expect(onRetryUtf).not.toHaveBeenCalled();

    // Byte-by-byte split valid UTF-8 (Chinese + 4-byte emoji) succeeds
    const byteByByteChunks = Array.from(validLineBytes, b => Uint8Array.from([b]));
    const parsedByteByByte: Array<{ type: string; text?: string }> = [];
    for await (const frame of readEvents<{ type: string; text?: string }>(ndjsonResponse(byteByByteChunks))) {
      parsedByteByByte.push(frame);
    }
    expect(parsedByteByByte).toEqual([{ type: 'result', text: JSON.stringify({ reply: '好😀' }) }]);

    // Frame-internal corrupt UTF-8 (single 0xFF, mid-sequence 0xe4 0xb8 0x20, truncated tail 0xe4 0xb8 at EOF) -> read_error, noRetry!
    const invalidUtf8Cases: Array<Uint8Array[]> = [
      [new Uint8Array([...encoder.encode('{"type":"result","text":"'), 0xff, ...encoder.encode('"}\n')])],
      [encoder.encode('{"type":"result","text":"'), Uint8Array.from([0xe4]), Uint8Array.from([0xb8]), Uint8Array.from([0x20])],
      [encoder.encode('{"type":"result","text":"'), Uint8Array.from([0xe4]), Uint8Array.from([0xb8])],
    ];
    for (const chunks of invalidUtf8Cases) {
      const fetchBad = vi.fn(async () => ndjsonResponse(chunks));
      vi.stubGlobal('fetch', fetchBad);
      const retryBad = vi.fn();
      const routerUtf = createCodexRouter({
        ref: { sessionId: 's', messageId: 'm', turnId: 't' },
        text: 'corrupt utf8',
        uiLanguage: 'zh',
        signal: AbortSignal.timeout(5000),
        current: { code: '' },
      });
      await expect(routeConversation(
        routerUtf('decision'),
        [],
        'test',
        { hasCode: false, hasHumming: false, uiLanguage: 'zh' },
        { onRetry: retryBad, locale: 'zh' },
      )).rejects.toMatchObject({
        name: 'CodexStreamError',
        streamKind: 'read_error',
        noRetry: true,
        systemNotice: 'codexResultUnconfirmed',
      });
      expect(fetchBad).toHaveBeenCalledTimes(1);
      expect(retryBad).not.toHaveBeenCalled();
    }
  });

  it.each([
    'empty_stream',
    'progress_only_eof',
    'truncated_line',
    'read_error',
    'user_abort',
  ] as const)('classifies %s explicitly and blocks outer router.ts blind retry (strictly 1 request)', async fault => {
    const telemetry: ClientStreamTelemetry[] = [];
    const unsubscribe = subscribeCodexStreamTelemetry(t => telemetry.push(t));
    const userStop = new AbortController();
    const fetchMock = vi.fn(async () => {
      if (fault === 'empty_stream') {
        return ndjsonResponse([]);
      }
      if (fault === 'progress_only_eof') {
        return ndjsonResponse([
          JSON.stringify({ type: 'researchStatus', action: 'search', phase: 'started' }) + '\n',
        ]);
      }
      if (fault === 'truncated_line') {
        return ndjsonResponse([
          JSON.stringify({ type: 'researchStatus', action: 'search', phase: 'started' }) + '\n{"type":"result","te',
        ]);
      }
      if (fault === 'read_error') {
        const stream = new ReadableStream<Uint8Array>({
          pull() {
            throw new TypeError('network connection reset');
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
        });
      }
      // user_abort
      const stream = new ReadableStream<Uint8Array>({
        pull() {
          queueMicrotask(() => userStop.abort(new DOMException('User stopped', 'AbortError')));
          return new Promise<void>((_, reject) => {
            if (userStop.signal.aborted) {
              reject(userStop.signal.reason);
              return;
            }
            userStop.signal.addEventListener('abort', () => reject(userStop.signal.reason), { once: true });
          });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const onRetry = vi.fn();
    try {
      const codexRouter = createCodexRouter({
        ref: { sessionId: 's', messageId: 'm', turnId: 't' },
        text: '测试缺终帧归类',
        uiLanguage: 'zh',
        signal: userStop.signal,
        current: { code: '' },
      });
      const promise = routeConversation(
        codexRouter('decision'),
        [],
        '写一段钢琴',
        { hasCode: false, hasHumming: false, uiLanguage: 'zh' },
        { signal: userStop.signal, onRetry, locale: 'zh' },
      );

      if (fault === 'user_abort') {
        const err = await promise.catch(e => e);
        expect(isAbortError(err, userStop.signal)).toBe(true);
        expect(telemetry.at(-1)).toMatchObject({
          streamClose: 'aborted',
          closeReason: 'user_abort',
        });
      } else {
        const err = await promise.catch(e => e);
        expect(err).toBeInstanceOf(CodexStreamError);
        expect(err).toMatchObject({
          streamKind: fault,
          noRetry: true,
          systemNotice: 'codexResultUnconfirmed',
          message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
        });
        expect((err as Error).message).not.toMatch(FORBIDDEN_USER_JARGON);
        expect(telemetry.at(-1)?.closeReason).toBe(fault);
      }

      // Strictly 1 request total across outer router.ts + codex-router.ts, zero blind retries!
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(onRetry).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it('propagates sanitized X-Codex-Trace-Id across client -> gateway -> relay -> http and publishes zero-secret telemetry', async () => {
    const secretPrompt = 'SUPER_SECRET_USER_PROMPT_XYZ';
    const secretAuth = 'Bearer TOP_SECRET_JWT_TOKEN_999';
    const secretApiKey = 'sk-secret-deepseek-key-888';

    const home = await mkdtemp(join(tmpdir(), 'nova-p0-trace-'));
    const serverEvents: ServerStreamTelemetry[] = [];
    const clientEvents: ClientStreamTelemetry[] = [];
    const streamChan = channel('oddenova.codex.stream');
    const onServerEvent = (msg: unknown) => serverEvents.push(msg as ServerStreamTelemetry);
    streamChan.subscribe(onServerEvent);
    const unsubClient = subscribeCodexStreamTelemetry(e => clientEvents.push(e));

    const fakeService = {
      wakeRouter: async (_wake: unknown, _signal: AbortSignal, delta: (t: string) => void) => {
        delta('第一段');
        return JSON.stringify({ reply: '最终回复内容' });
      },
    } as unknown as MusicService;

    const api = await listen(fakeService, 0, undefined, async () => true);
    try {
      await writeFile(join(home, '.nova-endpoint'), JSON.stringify(api));
      vi.stubEnv('CODEX_SANDBOX_SNAPSHOT', 'snap-p0');
      vi.stubEnv('CONSOLE_ADMIN_USER_IDS', 'alice');
      vi.stubEnv('DEEPSEEK_API_KEY', secretApiKey);
      vi.mocked(authenticateUser).mockResolvedValue({ user: { id: 'alice' } } as Awaited<ReturnType<typeof authenticateUser>>);

      const relayStderr: string[] = [];
      const vm = {
        runCommand({ cmd, args, stdin }: { cmd: string; args: string[]; stdin: NodeJS.ReadableStream }) {
          if (cmd === 'flock') return {};
          const child = spawn(process.execPath, args, { env: { HOME: home, NOVA_CODEX_STREAM_LOG: '1' } });
          child.stderr.on('data', chunk => relayStderr.push(String(chunk)));
          const exit = new Promise(resolve => child.once('exit', resolve));
          stdin.pipe(child.stdin);
          return {
            async *logs() {
              for await (const chunk of child.stdout) yield { stream: 'stdout', data: String(chunk) };
            },
            wait: async () => ({ exitCode: await exit }),
            kill: async () => { child.kill(); },
          };
        },
      } as unknown as Awaited<ReturnType<typeof Sandbox.get>>;
      vi.spyOn(Sandbox, 'get').mockResolvedValue(vm);

      // Intercept client fetch and pipe through real Vercel gateway -> real cloud-relay.mjs -> real http.ts!
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
        const headersObj = init?.headers as Record<string, string>;
        const incomingTrace = headersObj?.[CODEX_TRACE_ID_HEADER];
        expect(incomingTrace).toMatch(/^[a-zA-Z0-9_-]{8,64}$/);

        const req = {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: secretAuth,
            'x-codex-trace-id': incomingTrace,
          },
          query: { codex: 'router' },
          body: JSON.parse(String(init?.body ?? '{}')),
        } as unknown as VercelRequest;

        const respHeaders = new Headers();
        let statusCode = 200;
        const chunks: Uint8Array[] = [];
        const res = Object.assign(new EventEmitter(), {
          writableEnded: false,
          headersSent: false,
          destroyed: false,
          setHeader(name: string, value: string) { respHeaders.set(name, value); },
          status(code: number) { statusCode = code; return this; },
          flushHeaders() { this.headersSent = true; },
          write(chunk: Buffer | string) {
            chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk));
            return true;
          },
          end(chunk?: Buffer | string) {
            if (chunk) this.write(chunk);
            this.writableEnded = true;
            this.emit('close');
          },
          json(obj: unknown) {
            this.end(JSON.stringify(obj));
          },
          destroy() {
            this.destroyed = true;
          },
        });

        await gateway(req, res as unknown as VercelResponse);
        return new Response(new ReadableStream<Uint8Array>({
          start(c) {
            for (const ch of chunks) c.enqueue(ch);
            c.close();
          },
        }), { status: statusCode, headers: respHeaders });
      }));

      const router = createCodexRouter({
        ref: { sessionId: 's-trace', messageId: 'm-trace', turnId: 't-trace' },
        text: secretPrompt,
        uiLanguage: 'zh',
        signal: AbortSignal.timeout(10_000),
        current: { code: '' },
      });
      const result = await router('decision').chatWithTools(
        [{ role: 'system', content: 'sys' }, { role: 'user', content: secretPrompt }],
        [],
      );
      expect(result).toEqual({ content: '最终回复内容', toolCalls: [] });

      expect(clientEvents).toHaveLength(1);
      const clientRow = clientEvents[0];
      expect(clientRow.traceId).toMatch(/^[a-zA-Z0-9_-]{8,64}$/);
      expect(clientRow).toMatchObject({
        hop: 'client',
        route: 'router',
        phase: 'decision',
        requestStartMs: 0,
        terminalFrameType: 'result',
        closeReason: 'terminal_frame',
      });
      expect(clientRow.headersAtMs).toBeGreaterThanOrEqual(0);
      expect(clientRow.firstByteAtMs).toBeGreaterThanOrEqual(0);
      expect(clientRow.firstFrameAtMs).toBeGreaterThanOrEqual(0);
      expect(clientRow.lastByteAtMs).toBeGreaterThanOrEqual(0);
      expect(clientRow.lastFrameAtMs).toBeGreaterThanOrEqual(0);
      expect(clientRow.terminalFrameAtMs).toBeGreaterThanOrEqual(0);
      expect(clientRow.streamEndAtMs).toBeGreaterThanOrEqual(0);
      expect(clientRow.serviceFinishedAtMs).toBeGreaterThanOrEqual(0);
      expect(clientRow.uiFinishedAtMs).toBeUndefined();

      // Both gateway and http hops share the exact same traceId and include frame/chunk milestones!
      const httpRow = serverEvents.find(e => e.hop === 'http' && e.route === 'router');
      const gwRow = serverEvents.find(e => e.hop === 'gateway' && e.route === 'router');
      expect(httpRow?.traceId).toBe(clientRow.traceId);
      expect(gwRow?.traceId).toBe(clientRow.traceId);
      expect(gwRow).toMatchObject({
        hop: 'gateway',
        closeReason: 'eof',
        streamClose: 'eof',
      });
      expect(gwRow?.chunkCount).toBeGreaterThanOrEqual(1);
      expect(gwRow?.frameCount).toBeGreaterThanOrEqual(1);
      expect(gwRow?.keepalivePings).toBeGreaterThanOrEqual(1);
      expect(gwRow?.firstFrameAtMs).toBeGreaterThanOrEqual(0);
      expect(gwRow?.lastFrameAtMs).toBeGreaterThanOrEqual(gwRow!.firstFrameAtMs!);

      // Relay hop stderr telemetry also carries matching traceId + chunk/frame milestones with zero secrets!
      const relayLogLine = relayStderr.join('').split('\n').find(l => l.startsWith('[codex.stream.relay] '));
      expect(relayLogLine).toBeDefined();
      const relayRow = JSON.parse(relayLogLine!.slice('[codex.stream.relay] '.length)) as Record<string, unknown>;
      expect(relayRow).toMatchObject({
        traceId: clientRow.traceId,
        hop: 'relay',
        route: 'router',
        streamClose: 'eof',
        closeReason: 'eof',
      });
      expect(relayRow.chunkCount).toBeGreaterThanOrEqual(1);
      expect(relayRow.frameCount).toBeGreaterThanOrEqual(1);
      expect(relayRow.keepalivePings).toBeGreaterThanOrEqual(1);
      expect(relayRow.firstFrameAtMs).toBeGreaterThanOrEqual(0);
      expect(relayRow.lastFrameAtMs).toBeGreaterThanOrEqual(relayRow.firstFrameAtMs as number);

      // Zero sensitive data anywhere in client, gateway, relay, or http telemetry!
      const serializedAll = JSON.stringify({ clientEvents, serverEvents, relayRow });
      expect(serializedAll).not.toContain(secretPrompt);
      expect(serializedAll).not.toContain(secretAuth);
      expect(serializedAll).not.toContain(secretApiKey);
      expect(serializedAll).not.toContain('TOP_SECRET');
      expect(serializedAll).not.toContain('最终回复内容');
      expect(serializedAll).not.toContain('alice');
    } finally {
      streamChan.unsubscribe(onServerEvent);
      unsubClient();
      await api.close();
      await rm(home, { recursive: true, force: true });
    }
  }, 15_000);

  it('distinguishes serviceFinishedAtMs from real uiFinishedAtMs settled in useAgentRunner after endLoading', async () => {
    const events: ClientStreamTelemetry[] = [];
    const unsubscribe = subscribeCodexStreamTelemetry(e => events.push(e));
    let currentController: AbortController | null = null;
    const finalized: string[] = [];

    vi.stubGlobal('fetch', vi.fn(async () => ndjsonResponse([
      JSON.stringify({ type: 'result', text: JSON.stringify({ reply: '页面真正结算的回复' }) }) + '\n',
    ])));

    const deps: AgentTurnDeps = {
      codex: true,
      router: {
        run: async request => {
          const decision = await request.nativeRouter!('decision').chatWithTools(
            [{ role: 'system', content: 'sys' }], [],
          );
          // Simulate brief UI/controller work between service completion and UI settlement
          await new Promise(resolve => setTimeout(resolve, 15));
          return { kind: 'reply', route: 'reply', text: decision.content ?? '' };
        },
        snapshot: () => ({ id: 'S1', title: 'Song', code: '', createdAt: 0, updatedAt: 0, messages: [] }),
        commit: vi.fn(async () => 'rev-1'),
        updateReceipt: vi.fn(),
        flushLocalWrites: vi.fn(async () => {}),
        getLiveEditorCode: () => '',
        setEditorCode: vi.fn(),
      },
      makeProgressHandler: () => vi.fn(),
      play: vi.fn(async () => true),
      engineStatus: () => 'ready',
      getCurrentId: () => 'S1',
      isCurrentSession: () => true,
      snapshotHistory: () => [],
      acceptTurn: vi.fn(async () => ({ id: 'u1', isFirstUserMessage: false, isFirstMessageRetry: false })),
      finalizeLastAssistantMessage: vi.fn(text => { finalized.push(text); }),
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

    try {
      const outcome = await runAgentTurn(
        { text: 'hello', entryPoint: 'text', includeHistory: false },
        deps,
      );
      expect(outcome).toBe('sent');
      expect(finalized).toEqual(['页面真正结算的回复']);
      // First event: serviceFinishedAtMs only (telemetryStage: 'service', uiFinishedAtMs NOT set yet)
      // Second event: stamped after browser paint frame following endLoading (telemetryStage: 'ui')
      await vi.waitFor(() => expect(events).toHaveLength(2));
      expect(events[0].telemetryStage).toBe('service');
      expect(events[0].serviceFinishedAtMs).toBeGreaterThanOrEqual(0);
      expect(events[0].uiStateSettledAtMs).toBeUndefined();
      expect(events[0].uiFinishedAtMs).toBeUndefined();
      expect(events[1].telemetryStage).toBe('ui');
      expect(events[1].traceId).toBe(events[0].traceId);
      expect(events[1].serviceFinishedAtMs).toBe(events[0].serviceFinishedAtMs);
      expect(events[1].uiStateSettledAtMs).toBeGreaterThanOrEqual(events[1].serviceFinishedAtMs!);
      expect(events[1].uiFinishedAtMs).toBeGreaterThanOrEqual(events[1].uiStateSettledAtMs!);
      expect(JSON.stringify(events)).not.toContain('页面真正结算的回复');
    } finally {
      unsubscribe();
    }
  });

  it('never leaks raw HTTP 500 error bodies, echoed Bearer/Authorization tokens, or prompts into trace callbacks', async () => {
    const traces: unknown[] = [];
    const secretToken = 'sk-secret-token-999';
    const secretPrompt = 'SECRET_USER_PROMPT_BODY';
    const secretCode = 'Bearer leaked-code-value';

    vi.stubGlobal('fetch', vi.fn(async () => Response.json(
      {
        error: `Upstream failed: Authorization: Bearer ${secretToken} prompt=${secretPrompt}`,
        code: secretCode,
      },
      { status: 500 },
    )));

    const req = {
      ref: { sessionId: 'song-trace', messageId: 'msg-trace', turnId: 'turn-trace' },
      ownerKey: 'user:alice',
      text: secretPrompt,
      uiLanguage: 'zh' as const,
      current: { code: '' },
      signal: new AbortController().signal,
      trace: (event: unknown) => traces.push(event),
    };
    const router = createCodexRouter(req);

    await expect(
      router('decision').chatWithTools([{ role: 'system', content: 'sys' }], []),
    ).rejects.toThrow();

    const httpTrace = traces.find(
      t => typeof t === 'object' && t !== null && (t as { label?: string }).label === 'Codex Agent HTTP · router',
    ) as { failed?: boolean; data?: Record<string, unknown> } | undefined;
    expect(httpTrace).toMatchObject({
      failed: true,
      data: {
        httpStatus: 500,
        errorKind: 'turn_failed',
        closeReason: 'http_error',
      },
    });
    expect(httpTrace?.data).not.toHaveProperty('error');
    expect(httpTrace?.data).not.toHaveProperty('code');

    const serialized = JSON.stringify(traces);
    expect(serialized).not.toContain(secretToken);
    expect(serialized).not.toContain(secretPrompt);
    expect(serialized).not.toContain(secretCode);
    expect(serialized).not.toContain('Bearer');
    expect(serialized).not.toContain('Authorization');
  });

  it('defers uiFinishedAtMs strictly until composer DOM textarea recovers disabled === false', async () => {
    const events: Array<{ event: ClientStreamTelemetry; disabledAtEmit: boolean; emittedAtMs: number }> = [];
    const fakeTextarea = { disabled: true };
    const observerCallbacks: Array<() => void> = [];
    let disconnected = false;

    class MockMutationObserver {
      private readonly cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        observerCallbacks.push(this.cb);
      }
      disconnect() {
        disconnected = true;
      }
    }

    vi.stubGlobal('window', {
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 5),
    });
    vi.stubGlobal('document', {
      querySelectorAll: (selector: string) => (selector === '[data-chat-input-textarea]' ? [fakeTextarea] : []),
    });
    vi.stubGlobal('MutationObserver', MockMutationObserver);

    const unsubscribe = subscribeCodexStreamTelemetry(e => {
      events.push({ event: e, disabledAtEmit: fakeTextarea.disabled, emittedAtMs: performance.now() });
    });

    let currentController: AbortController | null = null;
    vi.stubGlobal('fetch', vi.fn(async () => ndjsonResponse([
      JSON.stringify({ type: 'result', text: JSON.stringify({ reply: '等待输入恢复后打点' }) }) + '\n',
    ])));

    const deps: AgentTurnDeps = {
      codex: true,
      router: {
        run: async request => {
          const decision = await request.nativeRouter!('decision').chatWithTools(
            [{ role: 'system', content: 'sys' }], [],
          );
          return { kind: 'reply', route: 'reply', text: decision.content ?? '' };
        },
        snapshot: () => ({ id: 'S1', title: 'Song', code: '', createdAt: 0, updatedAt: 0, messages: [] }),
        commit: vi.fn(async () => 'rev-1'),
        updateReceipt: vi.fn(),
        flushLocalWrites: vi.fn(async () => {}),
        getLiveEditorCode: () => '',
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

    try {
      const outcome = await runAgentTurn(
        { text: 'hello', entryPoint: 'text', includeHistory: false },
        deps,
      );
      expect(outcome).toBe('sent');

      // Wait past initial rAF + setTimeout(0) while sendBusy still holds textarea.disabled === true:
      // UI telemetry MUST NOT fire prematurely while the input is still disabled!
      await new Promise(resolve => setTimeout(resolve, 35));
      expect(events.map(e => e.event.telemetryStage)).toEqual(['service']);
      expect(observerCallbacks.length).toBeGreaterThanOrEqual(1);

      // Now simulate sendBusy clearing and React committing textarea.disabled = false
      const recoveredAtMs = performance.now();
      fakeTextarea.disabled = false;
      for (const cb of observerCallbacks) cb();

      await vi.waitFor(() => expect(events).toHaveLength(2));
      expect(disconnected).toBe(true);
      expect(events[0].event.uiInteractiveConfirmed).toBeUndefined();
      expect(events[0].event.uiFinishedFallbackReason).toBeUndefined();
      expect(events[1].event.telemetryStage).toBe('ui');
      expect(events[1].event.uiInteractiveConfirmed).toBe(true);
      expect(events[1].event.uiFinishedFallbackReason).toBeUndefined();
      expect(events[1].disabledAtEmit).toBe(false);
      expect(events[1].emittedAtMs).toBeGreaterThanOrEqual(recoveredAtMs);
      expect(events[1].event.uiFinishedAtMs).toBeGreaterThanOrEqual(events[1].event.uiStateSettledAtMs!);
      expect(events[1].event.uiStateSettledAtMs).toBeGreaterThanOrEqual(events[1].event.serviceFinishedAtMs!);
    } finally {
      unsubscribe();
    }
  });

  it('marks 2s uiFinishedAtMs fallback with uiInteractiveConfirmed: false and timeout_still_disabled, cleans up observers, and enforces whitelist sanitization', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const events: ClientStreamTelemetry[] = [];
    const fakeTextarea = { disabled: true };
    let observerCount = 0;
    let disconnectCount = 0;
    let queryCount = 0;

    class MockMutationObserver {
      constructor() {
        observerCount++;
      }
      observe() {}
      disconnect() {
        disconnectCount++;
      }
    }

    vi.stubGlobal('window', {
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
    });
    vi.stubGlobal('document', {
      querySelectorAll: (selector: string) => {
        if (selector === '[data-chat-input-textarea]') {
          queryCount++;
          return [fakeTextarea];
        }
        return [];
      },
    });
    vi.stubGlobal('MutationObserver', MockMutationObserver);

    const unsubscribe = subscribeCodexStreamTelemetry(e => events.push(e));
    let currentController: AbortController | null = null;
    vi.stubGlobal('fetch', vi.fn(async () => ndjsonResponse([
      JSON.stringify({ type: 'result', text: JSON.stringify({ reply: '兜底验证' }) }) + '\n',
    ])));

    const deps: AgentTurnDeps = {
      codex: true,
      router: {
        run: async request => {
          const decision = await request.nativeRouter!('decision').chatWithTools(
            [{ role: 'system', content: 'sys' }], [],
          );
          return { kind: 'reply', route: 'reply', text: decision.content ?? '' };
        },
        snapshot: () => ({ id: 'S1', title: 'Song', code: '', createdAt: 0, updatedAt: 0, messages: [] }),
        commit: vi.fn(async () => 'rev-1'),
        updateReceipt: vi.fn(),
        flushLocalWrites: vi.fn(async () => {}),
        getLiveEditorCode: () => '',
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

    try {
      const outcome = await runAgentTurn(
        { text: 'hello', entryPoint: 'text', includeHistory: false },
        deps,
      );
      expect(outcome).toBe('sent');
      await vi.advanceTimersByTimeAsync(1_999);
      expect(events).toHaveLength(1);
      expect(events[0].telemetryStage).toBe('service');
      expect(observerCount).toBe(1);
      expect(disconnectCount).toBe(0);

      await vi.advanceTimersByTimeAsync(1);
      expect(events).toHaveLength(2);
      expect(events[1].telemetryStage).toBe('ui');
      expect(events[1].uiInteractiveConfirmed).toBe(false);
      expect(events[1].uiFinishedFallbackReason).toBe('timeout_still_disabled');
      expect(observerCount).toBe(1);
      expect(disconnectCount).toBe(1);

      const readsAfterFallback = queryCount;
      notifyComposerInteractive();
      expect(queryCount).toBe(readsAfterFallback);

      // Whitelist sanitization: arbitrary fallback reasons must be stripped.
      const sanitized = sanitizeClientStreamTelemetry({
        ...events[1],
        uiFinishedFallbackReason: 'Bearer secret-reason' as never,
      });
      expect(sanitized.uiFinishedFallbackReason).toBeUndefined();
      expect(JSON.stringify(sanitized)).not.toContain('secret-reason');
    } finally {
      unsubscribe();
    }
  });

  it('preserves original CodexHttpError (HTTP 400) from router readResult instead of misclassifying as total_timeout / reply_timeout', async () => {
    const events: ClientStreamTelemetry[] = [];
    const unsubscribe = subscribeCodexStreamTelemetry(e => events.push(e));
    const encoder = new TextEncoder();

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}'));
      if (payload.phase === 'readResult') {
        return new Response(JSON.stringify({ error: 'stale_router_read' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(
            JSON.stringify({
              type: 'routerRead',
              token: 'tok-400',
              tool: 'pieceOverview',
              args: {},
            }) + '\n',
          ));
          init?.signal?.addEventListener('abort', () => {
            try { controller.error(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')); } catch { /* already closed */ }
          }, { once: true });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson' },
      });
    }));

    try {
      const router = createCodexRouter({
        ownerKey: 'user:admin-1',
        ref: { sessionId: 'S1', turnId: 'turn-400' },
        signal: new AbortController().signal,
        uiLanguage: 'zh',
      } as unknown as Parameters<typeof createCodexRouter>[0]);
      const decisionCaller = router('decision');
      decisionCaller.bindRouterReader?.(async () => 'overview text');

      let caught: unknown;
      try {
        await decisionCaller.chatWithTools(
          [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }],
          [{ type: 'function', function: { name: 'pieceOverview', description: 'read', parameters: { type: 'object' } } }],
        );
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(CodexHttpError);
      expect(caught).not.toBeInstanceOf(CodexStreamError);
      expect((caught as CodexHttpError).status).toBe(400);
      expect((caught as CodexHttpError).reason).toBe('revision_stale');
      expect((caught as CodexHttpError).reason).not.toBe('reply_timeout');
      expect(events.some(e => e.streamClose === 'total_timeout')).toBe(false);
    } finally {
      unsubscribe();
    }
  });
});
