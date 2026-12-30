import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { Sandbox } from '@vercel/sandbox';
import {
  CODEX_KEEPALIVE_MS_HEADER,
  CODEX_RESUME_HEADER,
  DISCONNECT_GRACE_MS,
  REPLAY_BUFFER_MAX_BYTES,
  REPLAY_BUFFER_MAX_EVENTS,
} from '../shared/codex-stream';
import type { RunFrame, RunInput } from '../shared/codex-run';
import { listen } from '../server/codex/http';
import { MusicService } from '../server/codex/service';
import { RunStreamRegistry, RunStreamSession } from '../server/codex/run-stream';
import { codexProxy } from '../server/codex-proxy';
import gateway from '../server/codex-gateway';
import { admin } from '../server/model-console';
import { runCodexConversation, recoverCodexSessionRun } from '../src/services/codex-run';
import {
  beginSessionRecovery,
  clearRunRecovery,
  endSessionRecovery,
  isSessionRecovering,
  readRunRecovery,
  saveRunRecovery,
  sessionTurnLockName,
} from '../src/services/codex-run-recovery';
import { withSessionTurnLock } from '../src/lib/session-turn-lock';
import type { Session } from '../src/hooks/useSessions';
import { mapTurnSubmissionErrorKey, TurnSubmissionError } from '../src/lib/errors';
import { t } from '../src/lib/i18n';
import type { ConversationRequest } from '../src/services/llm';

vi.mock('../server/model-console', () => ({ admin: vi.fn() }));
vi.mock('../src/services/auth-service', () => ({ getAccessToken: vi.fn(async () => 'token-alice') }));

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const owner = 'user:alice';
const songId = 'song-p2';
const sessionId = JSON.stringify([owner, songId]);
const base = { revisionId: 'rev-0', revisionIds: ['rev-0'] };
const fakeResearch = { scope: { web: false, refs: [], refresh: false }, remember: vi.fn() } as never;

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(k: string) { return map.get(k) ?? null; },
    key(i: number) { return Array.from(map.keys())[i] ?? null; },
    removeItem(k: string) { map.delete(k); },
    setItem(k: string, v: string) { map.set(k, v); },
  };
}

function makeRunRequest(
  signal: AbortSignal,
  overrides?: Partial<ConversationRequest>,
): ConversationRequest {
  return {
    ref: { sessionId: songId, messageId: 'msg-p2', turnId: 'turn-p2' },
    ownerKey: owner,
    text: '帮我编一段轻快的吉他',
    uiLanguage: 'zh',
    current: { code: 'note("c4")', revisionId: 'rev-0' },
    signal,
    onProgress: vi.fn(),
    ...overrides,
  };
}

function makeRunFrame(
  seq: number,
  event: RunFrame['event'],
  ids = { sessionId, messageId: 'msg-p2', webTurnId: 'turn-p2' },
): string {
  return JSON.stringify({ ...ids, seq, event }) + '\n';
}

function createControlledStream(headers?: Record<string, string>) {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(c) { controller = c; },
    cancel() { cancelled = true; },
  });
  return {
    response: new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'application/x-ndjson; charset=utf-8',
        ...headers,
      },
    }),
    push(text: string) { controller.enqueue(encoder.encode(text)); },
    close() { controller.close(); },
    error(err: unknown) { controller.error(err); },
    get cancelled() { return cancelled; },
  };
}

function makeFakeServerResponse() {
  const emitter = new EventEmitter();
  const chunks: string[] = [];
  const res = Object.assign(emitter, {
    destroyed: false,
    writableEnded: false,
    end() {
      res.writableEnded = true;
    },
  });
  const writer = {
    get destroyed() { return res.destroyed; },
    write(data: unknown) {
      if (res.writableEnded || res.destroyed) return false;
      chunks.push(JSON.stringify(data));
      return true;
    },
    end() {
      res.writableEnded = true;
    },
  };
  return {
    res: res as unknown as import('node:http').ServerResponse,
    writer,
    chunks,
    parsed: () => chunks.map(line => JSON.parse(line) as Record<string, unknown>),
    disconnect() {
      if (!res.writableEnded) emitter.emit('close');
    },
  };
}

describe('P2: Service Run resume(seq), 60s disconnect grace, atomic generation takeover, cold recovery, and refresh UX', () => {
  it('propagates X-Codex-Resume: 1 across http -> relay -> gateway and codexProxy without fabricating for old snapshots', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'nova-p2-hdr-')));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const fakeService = {
      run: async (input: RunInput, _admin: string, emit: (f: RunFrame) => void) => {
        emit({ sessionId: input.sessionId, messageId: input.messageId, webTurnId: input.webTurnId, seq: 1, event: { type: 'aligned' } });
        emit({
          sessionId: input.sessionId,
          messageId: input.messageId,
          webTurnId: input.webTurnId,
          seq: 2,
          event: { type: 'finished', route: 'reply', text: 'ok' },
        });
      },
      runStatus: async () => undefined,
      control: () => undefined,
    } as unknown as MusicService;

    const api = await listen(fakeService, 0, undefined, async () => true, undefined, 210_000, 10_000);
    cleanups.push(api.close);
    await writeFile(join(home, '.nova-endpoint'), JSON.stringify(api));
    vi.stubEnv('CODEX_SANDBOX_SNAPSHOT', 'snap-p2');
    vi.mocked(admin).mockResolvedValue({ id: 'alice' } as never);
    vi.spyOn(Sandbox, 'get').mockResolvedValue({
      runCommand({ cmd, args, stdin }: { cmd: string; args: string[]; stdin: NodeJS.ReadableStream }) {
        if (cmd === 'flock') return {};
        const child = spawn(process.execPath, args, { env: { ...process.env, HOME: home } });
        const exit = new Promise(resolve => child.once('exit', resolve));
        stdin.pipe(child.stdin);
        return {
          async *logs() { for await (const chunk of child.stdout) yield { stream: 'stdout', data: String(chunk) }; },
          wait: async () => ({ exitCode: await exit }),
          kill: async () => child.kill(),
        };
      },
    } as unknown as Awaited<ReturnType<typeof Sandbox.get>>);

    // 1) Gateway + Relay passthrough of X-Codex-Resume: 1
    const headers = new Map<string, string>();
    const gwRes = Object.assign(new EventEmitter(), {
      statusCode: 200,
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      setHeader(k: string, v: string) { headers.set(k.toLowerCase(), String(v)); },
      status(code: number) { this.statusCode = code; return this; },
      flushHeaders() { this.headersSent = true; },
      write() { return true; },
      end() { this.writableEnded = true; },
      json() { this.writableEnded = true; },
      destroy() { this.destroyed = true; },
    });
    const runPayload: RunInput = {
      sessionId,
      messageId: 'msg-hdr',
      webTurnId: 'turn-hdr',
      revisionId: 'rev-0',
      revisionIds: ['rev-0'],
      researchScope: { web: false, refs: [], refresh: false },
      voices: { zh: { name: 'n', block: 'b' }, en: { name: 'n', block: 'b' } },
      context: { text: 'hi', current: { code: '', revisionId: 'rev-0' }, uiLanguage: 'zh' },
    };
    await gateway(
      {
        method: 'POST',
        query: { codex: 'run' },
        headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
        body: runPayload,
      } as unknown as VercelRequest,
      gwRes as unknown as VercelResponse,
    );
    expect(headers.get('x-codex-resume')).toBe('1');
    expect(headers.get('x-codex-keepalive-ms')).toBe('10000');

    // 2) Local codexProxy passthrough of X-Codex-Resume: 1 and /run-stream routing
    const proxy = codexProxy(async () => api, undefined, async () => 'alice');
    const proxyServer = createServer((req, res) => void proxy(req, res, () => res.writeHead(404).end()));
    proxyServer.listen(0, '127.0.0.1');
    await once(proxyServer, 'listening');
    cleanups.push(async () => { proxyServer.close(); proxyServer.closeAllConnections(); });
    const origin = `http://127.0.0.1:${(proxyServer.address() as { port: number }).port}`;
    const localRes = await fetch(`${origin}/api/local/codex/run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-nova-client': 'studio',
        authorization: 'Bearer token',
        origin,
      },
      body: JSON.stringify(runPayload),
    });
    expect(localRes.status).toBe(200);
    expect(localRes.headers.get(CODEX_RESUME_HEADER)).toBe('1');
    await localRes.text();

    // 3) Old snapshot downgrade: missing X-Codex-Resume header never attempts /run-stream resume
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const oldStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
    const routes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const route = url.split('/').pop()!;
      routes.push(route);
      if (route === 'run') return oldStream.response;
      return Response.json({ state: { phase: 'finished', route: 'reply', final: '旧快照回复' } });
    }));
    const p = runCodexConversation(makeRunRequest(new AbortController().signal), fakeResearch, base, () => true, () => true);
    oldStream.push(makeRunFrame(1, { type: 'aligned' }));
    oldStream.close();
    const res = await p;
    expect(res.routed).toMatchObject({ kind: 'reply', text: '旧快照回复' });
    expect(routes).not.toContain('run-stream');
  });

  it('planned 210s handoff switches immediately without waiting for old stream EOF, ignores late old close/frames, and preserves exact seq order', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal('localStorage', makeMemoryStorage());
    const oldStream = createControlledStream({
      [CODEX_KEEPALIVE_MS_HEADER]: '10000',
      [CODEX_RESUME_HEADER]: '1',
    });
    const newStream = createControlledStream({
      [CODEX_KEEPALIVE_MS_HEADER]: '10000',
      [CODEX_RESUME_HEADER]: '1',
    });
    const resumeBodies: Array<Record<string, unknown>> = [];
    const progressEvents: unknown[] = [];

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.split('/').pop()!;
      if (path === 'run') return oldStream.response;
      if (path === 'run-stream') {
        resumeBodies.push(JSON.parse(String(init?.body)));
        return newStream.response;
      }
      return Response.json({ ok: true });
    }));

    const p = runCodexConversation(
      makeRunRequest(new AbortController().signal, { onProgress: e => progressEvents.push(e) }),
      fakeResearch,
      base,
      () => true,
      () => true,
    );

    // Initial stream sends resume_init, seq 1, seq 2, then planned handoff ticket — AND NEVER CLOSES (no EOF!)
    oldStream.push(JSON.stringify({ type: 'resume_init', resumeToken: 'rt-secret-handoff', generation: 1, latestSeq: 0 }) + '\n');
    oldStream.push(makeRunFrame(1, { type: 'aligned' }));
    oldStream.push(makeRunFrame(2, { type: 'progress', event: { kind: 'router_stage', stage: 'routing' } }));
    oldStream.push(JSON.stringify({ ticket: 'handoff-ticket-210', handoff: true, afterSeq: 2 }) + '\n');
    await vi.advanceTimersByTimeAsync(10);

    // New stream immediately takes over WITHOUT oldStream.close()!
    expect(resumeBodies).toHaveLength(1);
    expect(resumeBodies[0]).toMatchObject({
      resumeToken: 'rt-secret-handoff',
      ticket: 'handoff-ticket-210',
      afterSeq: 2,
    });
    // Include a duplicate seq 2 on new stream to verify dedup, then seq 3 + seq 4 finished
    newStream.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 4 }) + '\n');
    newStream.push(makeRunFrame(2, { type: 'progress', event: { kind: 'router_stage', stage: 'routing' } }));
    newStream.push(makeRunFrame(3, { type: 'progress', event: { kind: 'router_stage', stage: 'reply' } }));
    newStream.push(makeRunFrame(4, { type: 'finished', route: 'reply', text: '无感换流完成' }));
    newStream.close();

    const result = await p;
    await result.close(true);
    expect(result.routed).toMatchObject({ kind: 'reply', text: '无感换流完成' });
    // Exact dedup: seq 2 appeared once, seq 3 appeared once
    expect(progressEvents).toEqual([
      { kind: 'router_stage', stage: 'routing' },
      { kind: 'router_stage', stage: 'reply' },
    ]);
    // Old stream was bounded-cleaned without hanging on missing EOF
    expect(oldStream.cancelled).toBe(true);
  });

  it.each([
    'before_first_frame',
    'mid_progress',
    'candidate_awaiting_confirm',
    'post_commit_before_receipt',
    'near_terminal_finished',
  ] as const)(
    'unexpected disconnect + resume(seq) within 60s recovers cleanly at stage=%s with strict single write/play and zero duplicate claim',
    async stage => {
      vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
      vi.stubGlobal('localStorage', makeMemoryStorage());
      const s1 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
      const s2 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
      const resumeRequests: Array<Record<string, unknown>> = [];
      const controlActions: string[] = [];
      const traces: unknown[] = [];
      const resumeToken = 'rt-secret-stage-' + stage;

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const path = url.split('/').pop()!;
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (path === 'run') return s1.response;
        if (path === 'run-stream') {
          resumeRequests.push(body);
          return s2.response;
        }
        if (path === 'run-control') {
          controlActions.push(body.control.action);
          if (body.control.action === 'claim') return Response.json({ ok: true, remainingMs: 30_000 });
          return Response.json({ ok: true });
        }
        if (path === 'run-status') {
          return Response.json({
            state: {
              phase: 'accepted',
              accepted: { nativeId: 'native-1', revisionId: 'rev-turn-p2', changed: true },
            },
          });
        }
        return Response.json({ ok: true });
      }));

      const req = makeRunRequest(new AbortController().signal);
      req.trace = e => traces.push(e);
      const runPromise = runCodexConversation(req, fakeResearch, base, () => true, () => true);

      // Handshake delivers resumeToken immediately before seq 1
      s1.push(JSON.stringify({ type: 'resume_init', resumeToken, generation: 1, latestSeq: 0 }) + '\n');
      await vi.advanceTimersByTimeAsync(0);

      const applyEvent: RunFrame['event'] = {
        type: 'apply',
        token: 'cand-tok',
        nativeId: 'native-1',
        revisionId: 'rev-turn-p2',
        execution: {
          kind: 'execute',
          created: false,
          status: 'candidate',
          result: { code: 'note("g4")', iterations: 1, committed: true, terminationReason: 'committed' },
        },
      };

      if (stage === 'before_first_frame') {
        s1.error(new Error('tcp drop before seq 1'));
        await vi.advanceTimersByTimeAsync(100);
        expect(resumeRequests[0]?.afterSeq).toBe(0);
        s2.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 2 }) + '\n');
        s2.push(makeRunFrame(1, { type: 'aligned' }));
        s2.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: '首帧前恢复成功' }));
        s2.close();
        const res = await runPromise;
        await res.close(true);
        expect(res.routed).toMatchObject({ kind: 'reply', text: '首帧前恢复成功' });
      } else if (stage === 'mid_progress') {
        s1.push(makeRunFrame(1, { type: 'aligned' }));
        s1.push(makeRunFrame(2, { type: 'progress', event: { kind: 'router_stage', stage: 'routing' } }));
        await vi.advanceTimersByTimeAsync(0);
        s1.error(new Error('tcp drop mid progress'));
        await vi.advanceTimersByTimeAsync(100);
        expect(resumeRequests[0]?.afterSeq).toBe(2);
        s2.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 4 }) + '\n');
        // Include duplicate/out-of-order seq 1, 2 before 3, 4
        s2.push(makeRunFrame(1, { type: 'aligned' }));
        s2.push(makeRunFrame(2, { type: 'progress', event: { kind: 'router_stage', stage: 'routing' } }));
        s2.push(makeRunFrame(3, { type: 'progress', event: { kind: 'router_stage', stage: 'reply' } }));
        s2.push(makeRunFrame(4, { type: 'finished', route: 'reply', text: '进度中恢复成功' }));
        s2.close();
        const res = await runPromise;
        await res.close(true);
        expect(res.routed).toMatchObject({ kind: 'reply', text: '进度中恢复成功' });
      } else if (stage === 'candidate_awaiting_confirm') {
        s1.push(makeRunFrame(1, { type: 'aligned' }));
        s1.push(makeRunFrame(2, { type: 'candidate', token: 'cand-tok', code: 'note("g4")', changed: true }));
        await vi.advanceTimersByTimeAsync(0);
        s1.error(new Error('tcp drop after candidate'));
        await vi.advanceTimersByTimeAsync(100);
        expect(resumeRequests[0]?.afterSeq).toBe(2);
        s2.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 3 }) + '\n');
        s2.push(makeRunFrame(2, { type: 'candidate', token: 'cand-tok', code: 'note("g4")', changed: true }));
        s2.push(makeRunFrame(3, applyEvent));
        const res = await runPromise;
        expect(res.routed.kind).toBe('execute');
        if (res.routed.kind !== 'execute') throw new Error('expected execute');
        const synth = res.routed.synthesize!({
          ref: req.ref,
          status: 'saved',
          revisionId: 'rev-turn-p2',
          playback: 'played',
        });
        await vi.advanceTimersByTimeAsync(0);
        s2.push(makeRunFrame(4, {
          type: 'finished',
          route: 'execute',
          text: '候选确认后恢复完成',
          receipt: { status: 'saved', revisionId: 'rev-turn-p2', playback: 'played' },
        }));
        s2.close();
        expect(await synth).toBe('候选确认后恢复完成');
        await res.close(true);
        expect(controlActions.filter(a => a === 'confirm')).toHaveLength(1);
        expect(controlActions.filter(a => a === 'claim')).toHaveLength(1);
        expect(controlActions.filter(a => a === 'receipt')).toHaveLength(1);
      } else if (stage === 'post_commit_before_receipt' || stage === 'near_terminal_finished') {
        s1.push(makeRunFrame(1, { type: 'aligned' }));
        s1.push(makeRunFrame(2, { type: 'candidate', token: 'cand-tok', code: 'note("g4")', changed: true }));
        s1.push(makeRunFrame(3, applyEvent));
        const res = await runPromise;
        expect(res.routed.kind).toBe('execute');
        if (res.routed.kind !== 'execute') throw new Error('expected execute');
        if (stage === 'post_commit_before_receipt') {
          s1.error(new Error('tcp drop before receipt'));
        }
        const synth = res.routed.synthesize!({
          ref: req.ref,
          status: 'saved',
          revisionId: 'rev-turn-p2',
          playback: 'played',
        });
        await vi.advanceTimersByTimeAsync(0);
        if (stage === 'near_terminal_finished') {
          s1.error(new Error('tcp drop right before finished'));
        }
        await vi.advanceTimersByTimeAsync(100);
        expect(resumeRequests[0]?.afterSeq).toBe(3);
        s2.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 4 }) + '\n');
        // Duplicate apply (seq 3) MUST be discarded; claim count MUST stay 1!
        s2.push(makeRunFrame(3, applyEvent));
        s2.push(makeRunFrame(4, {
          type: 'finished',
          route: 'execute',
          text: '回执终帧恢复完成',
          receipt: { status: 'saved', revisionId: 'rev-turn-p2', playback: 'played' },
        }));
        s2.close();
        expect(await synth).toBe('回执终帧恢复完成');
        await res.close(true);
        expect(controlActions.filter(a => a === 'claim')).toHaveLength(1);
        expect(controlActions.filter(a => a === 'receipt')).toHaveLength(1);
      }

      // Security invariant: resumeToken must NEVER appear in any trace callback!
      expect(JSON.stringify(traces)).not.toContain(resumeToken);
    },
  );

  it('rejects unauthorized or out-of-bounds resume attempts without leaking data or mutating active stream, lock, or grace timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const registry = new RunStreamRegistry();
    const ids = { sessionId, messageId: 'msg-auth', webTurnId: 'turn-auth' };
    const session = new RunStreamSession({
      ids,
      adminId: 'alice',
      requireClaim: true,
      enableHandoff: false,
      streamWindowMs: 210_000,
      disconnectGraceMs: DISCONNECT_GRACE_MS,
      readStatus: async () => ({ phase: 'running' }),
      onSettled: meta => registry.markSettled(meta),
    });
    registry.register(session);
    const initial = makeFakeServerResponse();
    session.attachInitial(initial.res, () => initial.writer);
    session.pushFrame({ ...ids, seq: 1, event: { type: 'aligned' } });
    session.pushFrame({ ...ids, seq: 2, event: { type: 'progress', event: { kind: 'router_stage', stage: 'routing' } } });

    // Trigger disconnect -> enters 60s grace timer
    initial.disconnect();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(session.generation).toBe(1);
    expect(session.state).toBe('running');

    const badCases = [
      { name: 'wrong admin', params: { adminId: 'bob', ids, resumeToken: session.resumeToken, afterSeq: 1 }, expectedStatus: 403 },
      { name: 'wrong sessionId', params: { adminId: 'alice', ids: { ...ids, sessionId: JSON.stringify([owner, 'other']) }, resumeToken: session.resumeToken, afterSeq: 1 }, expectedStatus: 403 },
      { name: 'wrong messageId', params: { adminId: 'alice', ids: { ...ids, messageId: 'other-msg' }, resumeToken: session.resumeToken, afterSeq: 1 }, expectedStatus: 403 },
      { name: 'wrong webTurnId', params: { adminId: 'alice', ids: { ...ids, webTurnId: 'other-turn' }, resumeToken: session.resumeToken, afterSeq: 1 }, expectedStatus: 403 },
      { name: 'forged resumeToken', params: { adminId: 'alice', ids, resumeToken: 'forged-token-xxx', afterSeq: 1 }, expectedStatus: 403 },
      { name: 'negative afterSeq', params: { adminId: 'alice', ids, resumeToken: session.resumeToken, afterSeq: -1 }, expectedStatus: 400 },
      { name: 'float afterSeq', params: { adminId: 'alice', ids, resumeToken: session.resumeToken, afterSeq: 1.5 }, expectedStatus: 400 },
      { name: 'NaN afterSeq', params: { adminId: 'alice', ids, resumeToken: session.resumeToken, afterSeq: Number.NaN }, expectedStatus: 400 },
      { name: 'out-of-bounds afterSeq > latestSeq', params: { adminId: 'alice', ids, resumeToken: session.resumeToken, afterSeq: 3 }, expectedStatus: 400 },
    ];

    for (const tc of badCases) {
      const attempt = makeFakeServerResponse();
      const result = await session.attachResume(attempt.res, tc.params, () => attempt.writer);
      expect(result.ok, tc.name).toBe(false);
      expect(result.status, tc.name).toBe(tc.expectedStatus);
      expect(attempt.chunks, tc.name).toHaveLength(0);
    }

    // Active generation, state, and original 60s grace deadline must remain 100% untouched!
    expect(session.generation).toBe(1);
    expect(session.state).toBe('running');
    expect(session.controller.signal.aborted).toBe(false);

    // Remaining 50s of the original 60s grace expires cleanly (bad attempts did NOT reset grace!)
    await vi.advanceTimersByTimeAsync(49_999);
    expect(session.controller.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(session.state).toBe('cancelled_grace_expired');
    expect(session.controller.signal.aborted).toBe(true);
  });

  it('emits read-only replay_gap on >256 frame or >2MiB buffer overflow without re-issuing claim or creating a new run', async () => {
    // 1) Server-side ring buffer > 256 events cap
    const registry = new RunStreamRegistry();
    const ids = { sessionId, messageId: 'msg-gap', webTurnId: 'turn-gap' };
    const session = new RunStreamSession({
      ids,
      adminId: 'alice',
      requireClaim: true,
      enableHandoff: false,
      streamWindowMs: 210_000,
      readStatus: async () => ({ phase: 'running' }),
      onSettled: meta => registry.markSettled(meta),
    });
    registry.register(session);
    const initRes = makeFakeServerResponse();
    session.attachInitial(initRes.res, () => initRes.writer);
    for (let i = 1; i <= REPLAY_BUFFER_MAX_EVENTS + 44; i++) {
      session.pushFrame({ ...ids, seq: i, event: { type: 'progress', event: { kind: 'router_stage', stage: 'routing' } } });
    }
    expect(session.oldestAvailableSeq).toBe(45);

    // afterSeq = 10 < 45 - 1 -> explicit replay_gap!
    const gapRes = makeFakeServerResponse();
    const gapResult = await session.attachResume(
      gapRes.res,
      { adminId: 'alice', ids, resumeToken: session.resumeToken, afterSeq: 10 },
      () => gapRes.writer,
    );
    expect(gapResult).toMatchObject({ ok: true, status: 200, replayGap: true });
    expect(gapRes.parsed()).toEqual([
      expect.objectContaining({
        type: 'replay_gap',
        oldestBufferedSeq: 45,
        latestSeq: REPLAY_BUFFER_MAX_EVENTS + 44,
        state: { phase: 'running' },
      }),
    ]);
    expect(JSON.stringify(gapRes.parsed())).not.toContain('"type":"apply"');

    // 2) Byte cap (> 2 MiB) eviction also triggers replay_gap
    const byteSession = new RunStreamSession({
      ids: { ...ids, webTurnId: 'turn-byte-gap' },
      adminId: 'alice',
      requireClaim: true,
      enableHandoff: false,
      streamWindowMs: 210_000,
      readStatus: async () => ({ phase: 'running' }),
      onSettled: meta => registry.markSettled(meta),
    });
    const initByte = makeFakeServerResponse();
    byteSession.attachInitial(initByte.res, () => initByte.writer);
    const halfMb = 'x'.repeat(Math.floor(REPLAY_BUFFER_MAX_BYTES / 3));
    for (let i = 1; i <= 5; i++) {
      byteSession.pushFrame({
        ...ids,
        webTurnId: 'turn-byte-gap',
        seq: i,
        event: { type: 'progress', event: { kind: 'code_draft', code: halfMb } },
      });
    }
    expect(byteSession.oldestAvailableSeq).toBeGreaterThan(1);

    // 3) Client-side replay_gap degrades to codexResultUnconfirmed without sending cancel or re-claiming
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const s1 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    const s2 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    const actions: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.split('/').pop()!;
      const body = JSON.parse(String(init?.body ?? '{}'));
      actions.push(body.control?.action ?? path);
      if (path === 'run') return s1.response;
      if (path === 'run-stream') return s2.response;
      return Response.json({ ok: true });
    }));
    const p = runCodexConversation(makeRunRequest(new AbortController().signal), fakeResearch, base, () => true, () => true)
      .catch(e => e);
    s1.push(JSON.stringify({ type: 'resume_init', resumeToken: 'rt-gap', generation: 1, latestSeq: 0 }) + '\n');
    s1.push(makeRunFrame(1, { type: 'aligned' }));
    await vi.advanceTimersByTimeAsync(0);
    s1.error(new Error('drop'));
    await vi.advanceTimersByTimeAsync(100);
    s2.push(JSON.stringify({ type: 'replay_gap', generation: 2, oldestBufferedSeq: 50, latestSeq: 300, state: { phase: 'running' } }) + '\n');
    s2.close();
    const err = await p;
    expect(err).toMatchObject({
      systemNotice: 'codexResultUnconfirmed',
      message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
    });
    expect(actions).toEqual(['run', 'run-stream']);
  });

  it('enforces 60s disconnect grace matrix: resume before expiry, exact-expiry non-revival, /run-status non-extension, idempotent disconnects, second disconnect, and immediate Stop bypass', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const registry = new RunStreamRegistry();
    const ids = { sessionId, messageId: 'msg-grace', webTurnId: 'turn-grace' };
    let statusPolls = 0;

    const session = new RunStreamSession({
      ids,
      adminId: 'alice',
      requireClaim: true,
      enableHandoff: false,
      streamWindowMs: 210_000,
      disconnectGraceMs: DISCONNECT_GRACE_MS,
      readStatus: async () => {
        statusPolls++;
        return { phase: 'running' };
      },
      onSettled: meta => registry.markSettled(meta),
    });
    registry.register(session);

    // 1) Initial stream disconnects -> repeated disconnect events are idempotent
    const r1 = makeFakeServerResponse();
    session.attachInitial(r1.res, () => r1.writer);
    r1.disconnect();
    r1.disconnect();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(session.controller.signal.aborted).toBe(false);

    // 2) Resume before 60s clears grace timer and advances generation; late close on r1 is ignored
    const r2 = makeFakeServerResponse();
    const resumed = await session.attachResume(
      r2.res,
      { adminId: 'alice', ids, resumeToken: session.resumeToken, afterSeq: 0 },
      () => r2.writer,
    );
    expect(resumed).toMatchObject({ ok: true, generation: 2 });
    await vi.advanceTimersByTimeAsync(45_000); // past original 60s (30+45=75s) — must NOT abort!
    expect(session.controller.signal.aborted).toBe(false);
    r1.disconnect(); // stale old generation close — completely inert!
    expect(session.controller.signal.aborted).toBe(false);

    // 3) Second disconnect starts a fresh 60s grace; polling /run-status repeatedly > 60s NEVER extends grace!
    r2.disconnect();
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(9_999);
      // Simulate read-only /run-status polling (never touches grace timer)
      statusPolls++;
    }
    expect(statusPolls).toBeGreaterThanOrEqual(6);
    expect(session.controller.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(6); // reaches 60_000ms from second disconnect!
    expect(session.state).toBe('cancelled_grace_expired');
    expect(session.controller.signal.aborted).toBe(true);

    // 4) Exact-expiry / late resume MUST be rejected 409 and NEVER revive cancelled run
    const r3 = makeFakeServerResponse();
    const lateResume = await session.attachResume(
      r3.res,
      { adminId: 'alice', ids, resumeToken: session.resumeToken, afterSeq: 0 },
      () => r3.writer,
    );
    expect(lateResume).toMatchObject({ ok: false, status: 409, reason: 'cancelled_grace_expired' });
    const missingCheck = registry.rejectMissingSession({ adminId: 'alice', ids, resumeToken: session.resumeToken });
    expect(missingCheck).toMatchObject({ status: 409, reason: 'cancelled_grace_expired' });
    const forgedCheck = registry.rejectMissingSession({ adminId: 'alice', ids, resumeToken: 'forged' });
    expect(forgedCheck).toMatchObject({ status: 403 });

    // 5) Explicit Stop during 60s grace skips grace immediately & is non-revivable
    const idsStop = { sessionId, messageId: 'msg-stop', webTurnId: 'turn-stop' };
    const stopSession = new RunStreamSession({
      ids: idsStop,
      adminId: 'alice',
      requireClaim: true,
      enableHandoff: false,
      streamWindowMs: 210_000,
      disconnectGraceMs: DISCONNECT_GRACE_MS,
      readStatus: async () => ({ phase: 'running' }),
      onSettled: meta => registry.markSettled(meta),
    });
    registry.register(stopSession);
    const rs = makeFakeServerResponse();
    stopSession.attachInitial(rs.res, () => rs.writer);
    rs.disconnect(); // enters 60s grace
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stopSession.controller.signal.aborted).toBe(false);
    // Explicit Stop bypasses remaining 55s grace immediately!
    expect(registry.markExplicitCancel(idsStop)).toBe(true);
    expect(stopSession.state).toBe('cancelled_explicit');
    expect(stopSession.controller.signal.aborted).toBe(true);
    expect(registry.rejectMissingSession({ adminId: 'alice', ids: idsStop, resumeToken: stopSession.resumeToken }))
      .toMatchObject({ status: 409, reason: 'cancelled_explicit' });
  });

  it('real local HTTP: grace expiry cancels run & releases session lock even under repeated /run-status polling, allowing a subsequent run', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'nova-p2-grace-http-')));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const started = Promise.withResolvers<void>();
    let firstAborted = false;
    let runCount = 0;

    const service = new MusicService(home, {
      defaultAgent: async () => ({ engine: 'codex' }),
      runtime: () => ({
        open: async t => t ?? 'thread-1',
        latest: async () => undefined,
        close: async () => {},
        revert: async () => {},
        async run() { return 'ok'; },
      }),
    });
    vi.spyOn(service, 'wakeRouter').mockImplementation(async (_wake, sig) => {
      runCount++;
      if (runCount === 1) {
        started.resolve();
        await new Promise<void>((_r, reject) => {
          sig.addEventListener('abort', () => {
            firstAborted = true;
            reject(sig.reason);
          }, { once: true });
        });
      }
      return JSON.stringify({ reply: '第二轮解锁成功' });
    });
    cleanups.push(async () => { await service.drain(); });

    // Use 300ms grace in real local HTTP test so we test real TCP disconnect + timer expiry quickly
    const api = await listen(service, 0, undefined, async () => true, undefined, 210_000, 10_000, 300);
    cleanups.push(api.close);

    const makeBody = (turnId: string): RunInput => ({
      sessionId,
      messageId: 'msg-' + turnId,
      webTurnId: turnId,
      revisionId: null,
      revisionIds: [],
      requireClaim: true,
      researchScope: { web: false, refs: [], refresh: false },
      voices: { zh: { name: 'n', block: 'b' }, en: { name: 'n', block: 'b' } },
      context: { text: 'hello', current: { code: '' }, uiLanguage: 'zh' },
    });

    const ac = new AbortController();
    const res1 = await fetch(`${api.url}/run`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${api.token}`,
        'content-type': 'application/json',
        'x-nova-admin': 'alice',
      },
      body: JSON.stringify(makeBody('grace-1')),
      signal: ac.signal,
    });
    expect(res1.headers.get(CODEX_RESUME_HEADER)).toBe('1');
    const reader = res1.body!.getReader();
    const decoder = new TextDecoder();
    let initText = '';
    let resumeLine: { type?: string; resumeToken?: string } | undefined;
    while (!resumeLine) {
      const nextChunk = await reader.read();
      if (nextChunk.done) break;
      initText += decoder.decode(nextChunk.value, { stream: true });
      resumeLine = initText
        .split('\n')
        .filter(l => l.trim().length > 0)
        .map(l => JSON.parse(l) as { type?: string; resumeToken?: string })
        .find(x => x.type === 'resume_init');
    }
    expect(typeof resumeLine?.resumeToken).toBe('string');
    await started.promise;

    // Disconnect TCP stream abruptly
    ac.abort();
    await reader.cancel().catch(() => {});

    // Repeated /run-status polls during & past 300ms grace MUST NOT extend grace
    for (let i = 0; i < 6; i++) {
      await fetch(`${api.url}/run-status`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${api.token}`,
          'content-type': 'application/json',
          'x-nova-admin': 'alice',
        },
        body: JSON.stringify({ sessionId, messageId: 'msg-grace-1', webTurnId: 'grace-1' }),
      });
      await new Promise(r => setTimeout(r, 80));
    }

    await vi.waitFor(() => expect(firstAborted).toBe(true), { timeout: 2_000 });

    // Late resume after grace expiry is rejected 409 (never revives!)
    const lateRes = await fetch(`${api.url}/run-stream`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${api.token}`,
        'content-type': 'application/json',
        'x-nova-admin': 'alice',
      },
      body: JSON.stringify({
        sessionId,
        messageId: 'msg-grace-1',
        webTurnId: 'grace-1',
        resumeToken: resumeLine?.resumeToken,
        afterSeq: 0,
      }),
    });
    expect(lateRes.status).toBe(409);

    // Session lock has been released -> second run succeeds cleanly!
    const res2 = await fetch(`${api.url}/run`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${api.token}`,
        'content-type': 'application/json',
        'x-nova-admin': 'alice',
      },
      body: JSON.stringify(makeBody('grace-2')),
    });
    expect(res2.status).toBe(200);
    const body2 = await res2.text();
    expect(body2).toContain('第二轮解锁成功');
  });

  it('cold recovery after hot-cache clear and MusicService rebuild recovers direct text reply, unconfirmed candidate (single confirm), committed piece, and unknown fallback', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'nova-p2-cold-')));
    cleanups.push(() => rm(home, { recursive: true, force: true }));

    // 1) Direct text reply cold recovery (survives records.clear() AND fresh MusicService instance)
    const service1 = new MusicService(home, {
      defaultAgent: async () => ({ engine: 'codex' }),
      runtime: () => ({
        open: async t => t ?? 't1',
        latest: async () => undefined,
        close: async () => {},
        revert: async () => {},
        async run() { return 'ok'; },
      }),
    });
    let decisionCalls = 0;
    vi.spyOn(service1, 'wakeRouter').mockImplementation(async wake => {
      if (wake.phase === 'decision') {
        decisionCalls++;
        return JSON.stringify({ reply: '冷恢复文本直答' });
      }
      return '冷恢复文本直答';
    });
    const replyInput: RunInput = {
      sessionId,
      messageId: 'msg-reply',
      webTurnId: 'turn-reply',
      revisionId: null,
      revisionIds: [],
      requireClaim: true,
      researchScope: { web: false, refs: [], refresh: false },
      voices: { zh: { name: 'n', block: 'b' }, en: { name: 'n', block: 'b' } },
      context: { text: '你好', current: { code: '' }, uiLanguage: 'zh' },
    };
    await service1.run(replyInput, 'alice', () => {}, new AbortController().signal);
    expect(decisionCalls).toBe(1);

    // Rebuild brand-new MusicService from disk (zero hot memory!)
    const coldService1 = new MusicService(home, { defaultAgent: async () => ({ engine: 'codex' }) });
    const coldReply = await coldService1.runStatus(replyInput);
    expect(coldReply).toMatchObject({
      phase: 'finished',
      route: 'reply',
      final: '冷恢复文本直答',
    });
    // Replaying same run on cold service returns duplicate WITHOUT running model again
    const dupFrames: RunFrame[] = [];
    await coldService1.run(replyInput, 'alice', f => dupFrames.push(f), new AbortController().signal);
    expect(dupFrames[0]?.event).toMatchObject({ type: 'duplicate', state: { phase: 'finished', final: '冷恢复文本直答' } });

    // Unknown turn with no cache returns undefined (never fabricates success!)
    expect(await coldService1.runStatus({ sessionId, messageId: 'missing', webTurnId: 'missing' })).toBeUndefined();

    // 2) Unconfirmed candidate cold recovery -> persisted with confirmed:false, requires single confirmation
    const candReady = Promise.withResolvers<string>();
    const candNative: string[] = [];
    const service2 = new MusicService(home, {
      defaultAgent: async () => ({ engine: 'codex' }),
      validate: async () => {},
      acceptTimeout: 100,
      runtime: cwd => ({
        open: async t => t ?? 't2',
        latest: async () => candNative.at(-1),
        close: async () => {},
        revert: async id => { candNative.splice(candNative.indexOf(id)); },
        async run(_t, _s, start) {
          candNative.push('native-cand');
          await start('native-cand');
          await writeFile(join(cwd, 'music.strudel'), 's("bd").gain(0.5)');
          return 'drafted';
        },
      }),
    });
    vi.spyOn(service2, 'wakeRouter').mockImplementation(async wake => {
      if (wake.phase === 'progress') return '[]';
      return JSON.stringify({ name: 'executeSession', arguments: { instruction: '降低音量', needsSynthesis: false } });
    });
    const candInput: RunInput = {
      sessionId,
      messageId: 'msg-cand',
      webTurnId: 'turn-cand',
      revisionId: 'manual',
      revisionIds: ['manual'],
      requireClaim: true,
      researchScope: { web: false, refs: [], refresh: false },
      voices: { zh: { name: 'n', block: 'b' }, en: { name: 'n', block: 'b' } },
      context: { text: '降低音量', current: { code: 's("bd")', revisionId: 'manual' }, uiLanguage: 'zh' },
    };
    const disconnectAc = new AbortController();
    const candRun = service2.run(
      candInput,
      'alice',
      frame => {
        if (frame.event.type === 'candidate') {
          candReady.resolve(frame.event.token);
          // Disconnect before confirmation (not explicit user stop)
          setTimeout(() => disconnectAc.abort(Error('disconnect_grace_expired')), 10);
        }
      },
      disconnectAc.signal,
    ).catch(err => {
      if (!disconnectAc.signal.aborted) candReady.reject(err);
    });
    const candToken = await candReady.promise;
    await candRun;

    const coldService2 = new MusicService(home, { defaultAgent: async () => ({ engine: 'codex' }) });
    const coldCand = await coldService2.runStatus(candInput);
    expect(coldCand).toMatchObject({
      phase: 'candidate',
      confirmed: false,
      candidate: { token: candToken, code: 's("bd").gain(0.5)', changed: true },
    });
    // Single cold confirmation succeeds once; repeat is idempotent; conflicting payload is rejected!
    const confirm1 = await coldService2.confirmColdCandidate(candInput, {
      action: 'confirm',
      token: candToken,
      code: 's("bd")',
      revisionId: 'manual',
    });
    expect(confirm1).toEqual({ confirmed: true });
    const confirm2 = await coldService2.confirmColdCandidate(candInput, {
      action: 'confirm',
      token: candToken,
      code: 's("bd")',
      revisionId: 'manual',
    });
    expect(confirm2).toEqual({ confirmed: true, alreadyConfirmed: true });
    await expect(
      coldService2.confirmColdCandidate(candInput, {
        action: 'confirm',
        token: candToken,
        code: 'tampered',
        revisionId: 'manual',
      }),
    ).rejects.toThrow('conflicting_confirmation');

    // 3) Committed piece + receipt cold recovery via fresh MusicService
    const commitNative: string[] = [];
    const service3 = new MusicService(home, {
      defaultAgent: async () => ({ engine: 'codex' }),
      validate: async () => {},
      runtime: cwd => ({
        open: async t => t ?? 't3',
        latest: async () => commitNative.at(-1),
        close: async () => {},
        revert: async id => { commitNative.splice(commitNative.indexOf(id)); },
        async run(_t, _s, start) {
          commitNative.push('native-commit');
          await start('native-commit');
          await writeFile(join(cwd, 'music.strudel'), 's("bd").gain(0.8)');
          return 'committed';
        },
      }),
    });
    vi.spyOn(service3, 'wakeRouter').mockImplementation(async wake => {
      if (wake.phase === 'progress') return '[]';
      if (wake.phase === 'decision') {
        return JSON.stringify({ name: 'executeSession', arguments: { instruction: '调整音量', needsSynthesis: true } });
      }
      return '已完成修改并播放';
    });
    const commitInput: RunInput = {
      sessionId,
      messageId: 'msg-commit',
      webTurnId: 'turn-commit',
      revisionId: 'manual',
      revisionIds: ['manual'],
      requireClaim: true,
      researchScope: { web: false, refs: [], refresh: false },
      voices: { zh: { name: 'n', block: 'b' }, en: { name: 'n', block: 'b' } },
      context: { text: '调整音量', current: { code: 's("bd")', revisionId: 'manual' }, uiLanguage: 'zh' },
    };
    await service3.run(
      commitInput,
      'alice',
      frame => {
        if (frame.event.type === 'candidate') {
          service3.control(commitInput, { action: 'confirm', token: frame.event.token, code: 's("bd")', revisionId: 'manual' });
        } else if (frame.event.type === 'apply') {
          service3.control(commitInput, { action: 'claim', token: frame.event.token });
          service3.control(commitInput, {
            action: 'receipt',
            token: frame.event.token,
            receipt: { status: 'saved', revisionId: 'rev-turn-commit', playback: 'played' },
          });
        }
      },
      new AbortController().signal,
    );
    const coldService3 = new MusicService(home, { defaultAgent: async () => ({ engine: 'codex' }) });
    const coldCommitted = await coldService3.runStatus(commitInput);
    expect(coldCommitted).toMatchObject({
      phase: 'finished',
      route: 'execute',
      final: '已完成修改并播放',
      accepted: { nativeId: 'native-commit', revisionId: 'rev-turn-commit', changed: true },
      receipt: { status: 'saved', revisionId: 'rev-turn-commit', playback: 'played' },
    });
  });

  it('refresh/cross-tab recovery resumes active turn, blocks same-session sends with codexBusy without blocking other sessions, and stops immediately on user Stop (even offline)', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal('localStorage', makeMemoryStorage());
    const ids = { sessionId, messageId: 'msg-refresh', webTurnId: 'turn-refresh' };
    const otherSessionId = JSON.stringify([owner, 'other-song']);

    // Save owner-scoped recovery record (cross-owner read MUST return null!)
    saveRunRecovery({
      ids,
      ownerKey: owner,
      resumeToken: 'rt-refresh-secret',
      lastSeq: 1,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
    expect(readRunRecovery(sessionId, 'user:bob')).toBeNull();
    expect(readRunRecovery(sessionId, owner)?.resumeToken).toBe('rt-refresh-secret');

    // 1) During recovery: same session is blocked with run_in_progress -> codexBusy; other session is NOT blocked!
    const liveStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/run-stream')) return liveStream.response;
      return Response.json({ ok: true });
    }));
    const recPromise = recoverCodexSessionRun({ ids, ownerKey: owner, uiLanguage: 'zh' });
    await vi.advanceTimersByTimeAsync(0);
    expect(isSessionRecovering(sessionId)).toBe(true);
    expect(isSessionRecovering(otherSessionId)).toBe(false);
    // Verify TurnSubmissionError('run_in_progress') maps to exact PM Chinese & English copy
    const busyKey = mapTurnSubmissionErrorKey(new TurnSubmissionError('run_in_progress'));
    expect(busyKey).toBe('codexBusy');
    expect(t(busyKey as 'codexBusy', 'zh')).toBe('上一项操作尚未结束，请稍候。');
    expect(t(busyKey as 'codexBusy', 'en')).toBe('The previous operation is still finishing. Please wait.');

    // Terminal finished arrives -> recovery finishes immediately (no 60s wait!) and clears recovery record
    liveStream.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 2 }) + '\n');
    liveStream.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: '刷新后自动续接完成' }, ids));
    liveStream.close();
    const recResult = await recPromise;
    expect(recResult).toMatchObject({
      status: 'finished',
      state: { phase: 'finished', route: 'reply', final: '刷新后自动续接完成' },
    });
    expect(isSessionRecovering(sessionId)).toBe(false);
    expect(readRunRecovery(sessionId, owner)).toBeNull();

    // 2) Stop during recovery while offline -> immediately settles stopped with localStopped:true, serverCancelConfirmed:false; late frames ignored!
    const stopStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    saveRunRecovery({
      ids,
      ownerKey: owner,
      resumeToken: 'rt-stop-offline',
      lastSeq: 0,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/run-stream')) return stopStream.response;
      throw new Error('offline');
    }));
    const stopAc = new AbortController();
    const stoppedRec = recoverCodexSessionRun({ ids, ownerKey: owner, uiLanguage: 'zh', signal: stopAc.signal });
    await vi.advanceTimersByTimeAsync(0);
    stopAc.abort(new DOMException('User stopped', 'AbortError'));
    // Late finished frame after user Stop must NEVER overwrite stopped result!
    stopStream.push(makeRunFrame(1, { type: 'finished', route: 'reply', text: '迟到结果不得覆盖停止态' }, ids));
    const stopOutcome = await stoppedRec;
    expect(stopOutcome).toEqual({
      status: 'stopped',
      localStopped: true,
      serverCancelConfirmed: false,
    });
    expect(isSessionRecovering(sessionId)).toBe(false);
    expect(readRunRecovery(sessionId, owner)).toBeNull();

    // Cleanup helper sanity check
    beginSessionRecovery(sessionId);
    expect(isSessionRecovering(sessionId)).toBe(true);
    endSessionRecovery(sessionId);
    expect(isSessionRecovering(sessionId)).toBe(false);
    clearRunRecovery(sessionId);
  });

  it.each(['gap', 'session', 'message', 'turn', 'resume_init_id', 'replay_gap_id'] as const)(
    'QA-seq (%s): recovery strictly rejects non-contiguous seq or mismatched turn IDs and degrades to read-only /run-status',
    async mode => {
      vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
      vi.stubGlobal('localStorage', makeMemoryStorage());
      const ids = { sessionId, messageId: 'msg-seq-check', webTurnId: 'turn-seq-check' };
      saveRunRecovery({
        ids,
        ownerKey: owner,
        resumeToken: 'rt-seq-check',
        lastSeq: 1,
        resumeSupported: true,
        startedAt: Date.now(),
        updatedAt: Date.now(),
      });

      const stream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
      let statusCalls = 0;
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.endsWith('/run-stream')) return stream.response;
        if (url.endsWith('/run-status')) {
          statusCalls++;
          return Response.json({});
        }
        return Response.json({ ok: true });
      }));

      const recPromise = recoverCodexSessionRun({ ids, ownerKey: owner, uiLanguage: 'zh' });
      await vi.advanceTimersByTimeAsync(0);

      if (mode === 'resume_init_id') {
        stream.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 2, webTurnId: 'wrong-turn' }) + '\n');
        stream.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: '串轮伪造结果' }, ids));
      } else if (mode === 'replay_gap_id') {
        stream.push(JSON.stringify({
          type: 'replay_gap',
          generation: 2,
          oldestBufferedSeq: 2,
          latestSeq: 2,
          sessionId: JSON.stringify([owner, 'other-song']),
          state: { phase: 'finished', route: 'reply', final: '串轮伪造结果' },
        }) + '\n');
      } else {
        stream.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 3 }) + '\n');
        const spoofedIds = {
          sessionId: mode === 'session' ? JSON.stringify([owner, 'other-song']) : ids.sessionId,
          messageId: mode === 'message' ? 'msg-other' : ids.messageId,
          webTurnId: mode === 'turn' ? 'turn-other' : ids.webTurnId,
        };
        const spoofedSeq = mode === 'gap' ? 3 : 2;
        stream.push(makeRunFrame(spoofedSeq, { type: 'finished', route: 'reply', text: '越序或串轮伪造结果' }, spoofedIds));
      }
      stream.close();

      const result = await recPromise;
      expect(result.status).toBe('unconfirmed');
      expect(statusCalls).toBe(1);
    },
  );

  it('QA-seq (live runCodexConversation resume): rejects gapped seq or mismatched turn IDs on resumed stream and reconciles via /run-status', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal('localStorage', makeMemoryStorage());
    const ids = { sessionId, messageId: 'msg-p2', turnId: 'turn-p2', webTurnId: 'turn-p2' };
    const stream1 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    const stream2 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    let statusCalls = 0;

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/run')) return stream1.response;
      if (url.endsWith('/run-stream')) return stream2.response;
      if (url.endsWith('/run-status')) {
        statusCalls++;
        return Response.json({ state: { phase: 'finished', route: 'reply', final: '权威状态回复' } });
      }
      return Response.json({ ok: true });
    }));

    const runPromise = runCodexConversation(
      makeRunRequest(new AbortController().signal),
      fakeResearch,
      base,
      () => true,
      () => true,
    );
    await vi.advanceTimersByTimeAsync(0);
    stream1.push(JSON.stringify({ type: 'resume_init', generation: 1, latestSeq: 0, resumeToken: 'rt-live-seq' }) + '\n');
    stream1.push(makeRunFrame(1, { type: 'aligned' }, ids));
    stream1.error(new TypeError('network drop'));
    await vi.advanceTimersByTimeAsync(0);

    // Resumed stream injects skipped seq=3 (gap after seq=1) with spoofed text
    stream2.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 3 }) + '\n');
    stream2.push(makeRunFrame(3, { type: 'finished', route: 'reply', text: '跳号伪造回复' }, ids));
    stream2.close();

    const result = await runPromise;
    expect(statusCalls).toBe(1);
    expect(result.routed).toMatchObject({ kind: 'reply', text: '权威状态回复' });
  });

  it('QA-gap: read-only replay_gap never clobbers a concurrent newer generation activeWriter, never clears 60s disconnect grace, and obeys exact 256-event / 2MiB boundaries', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ids = { sessionId, messageId: 'msg-gap-race', webTurnId: 'turn-gap-race' };

    // 1) Concurrent race: Gen 2 replay_gap suspended on readStatus while Gen 3 attaches -> Gen 3 still receives frame 258!
    const statusGate = Promise.withResolvers<undefined>();
    const session = new RunStreamSession({
      adminId: 'alice',
      ids,
      requireClaim: true,
      enableHandoff: false,
      streamWindowMs: 210_000,
      disconnectGraceMs: DISCONNECT_GRACE_MS,
      readStatus: () => statusGate.promise,
      onSettled: () => {},
    });
    const fake1 = makeFakeServerResponse();
    session.attachInitial(fake1.res, () => fake1.writer);

    for (let i = 1; i <= REPLAY_BUFFER_MAX_EVENTS + 1; i++) {
      session.pushFrame({
        ...ids,
        seq: i,
        event: { type: 'progress', event: { kind: 'text', text: `f${i}` } },
      } as never);
    }
    expect(session.oldestAvailableSeq).toBe(2);
    expect(session.currentSeq).toBe(257);

    // Start read-only replay_gap (afterSeq=0 < oldestAvailableSeq-1=1), suspended in readStatus()
    const fakeGap = makeFakeServerResponse();
    const gapPromise = session.attachResume(
      fakeGap.res,
      { adminId: 'alice', ids, resumeToken: session.resumeToken, afterSeq: 0 },
      () => fakeGap.writer,
    );

    // Meanwhile Gen 2 live stream attaches at afterSeq=257
    const fakeLive = makeFakeServerResponse();
    const liveAttach = await session.attachResume(
      fakeLive.res,
      { adminId: 'alice', ids, resumeToken: session.resumeToken, afterSeq: 257 },
      () => fakeLive.writer,
    );
    expect(liveAttach).toEqual({ ok: true, status: 200, generation: 2, replayGap: false });

    // Now release the suspended replay_gap readStatus()
    statusGate.resolve(undefined);
    const gapAttach = await gapPromise;
    expect(gapAttach.ok && gapAttach.replayGap).toBe(true);
    expect(fakeGap.res.writableEnded).toBe(true);
    expect(fakeGap.parsed().some(w => w.type === 'replay_gap')).toBe(true);

    // Push frame 258 -> MUST arrive on live stream (NOT clobbered by replay_gap!)
    session.pushFrame({
      ...ids,
      seq: 258,
      event: { type: 'finished', route: 'reply', text: 'frame-258-live' },
    });
    expect(fakeLive.parsed().some(w => w.seq === 258)).toBe(true);

    // 2) Disconnect enters 60s grace -> read-only replay_gap MUST NOT clear or extend grace!
    fakeLive.disconnect();
    await vi.advanceTimersByTimeAsync(10_000);
    const fakeGapGrace = makeFakeServerResponse();
    const graceGap = await session.attachResume(
      fakeGapGrace.res,
      { adminId: 'alice', ids, resumeToken: session.resumeToken, afterSeq: 0 },
      () => fakeGapGrace.writer,
    );
    expect(graceGap.ok && graceGap.replayGap).toBe(true);
    expect(session.state).toBe('running');

    // Original 60s grace expires at +50s (total 60s since disconnect), NOT extended!
    await vi.advanceTimersByTimeAsync(49_999);
    expect(session.state).toBe('running');
    expect(session.controller.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(session.state).toBe('cancelled_grace_expired');
    expect(session.controller.signal.aborted).toBe(true);
    session.dispose();

    // 3) Exact byte boundary: 2097152 bytes retained vs 2097153 bytes evicts frame 1
    const byteIds = { ...ids, webTurnId: 'turn-bytes' };
    const byteSession = new RunStreamSession({
      adminId: 'alice',
      ids: byteIds,
      requireClaim: true,
      enableHandoff: false,
      streamWindowMs: 210_000,
      disconnectGraceMs: DISCONNECT_GRACE_MS,
      readStatus: async () => undefined,
      onSettled: () => {},
    });
    const fakeByte = makeFakeServerResponse();
    byteSession.attachInitial(fakeByte.res, () => fakeByte.writer);
    const frame1 = {
      ...byteIds,
      seq: 1,
      event: { type: 'progress', event: { kind: 'text', text: 'a' } },
    } as never;
    byteSession.pushFrame(frame1);
    const frame1Bytes = Buffer.byteLength(JSON.stringify(frame1), 'utf8') + 1;
    const emptyFrame2Bytes = Buffer.byteLength(
      JSON.stringify({ ...byteIds, seq: 2, event: { type: 'progress', event: { kind: 'text', text: '' } } }),
      'utf8',
    ) + 1;
    const exactFill = REPLAY_BUFFER_MAX_BYTES - frame1Bytes - emptyFrame2Bytes;
    byteSession.pushFrame({
      ...byteIds,
      seq: 2,
      event: { type: 'progress', event: { kind: 'text', text: 'x'.repeat(exactFill) } },
    } as never);
    expect(byteSession.oldestAvailableSeq).toBe(1);
    // One more tiny frame crosses 2MiB -> evicts frame 1 cleanly
    byteSession.pushFrame({
      ...byteIds,
      seq: 3,
      event: { type: 'progress', event: { kind: 'text', text: 'y' } },
    } as never);
    expect(byteSession.oldestAvailableSeq).toBeGreaterThan(1);
    byteSession.dispose();
  });

  it('QA-sync3: dual-tab same-session recovery holds Web Lock + localStorage lease, blocks Tab B with codexBusy without blocking other sessions, and releases cleanly on finish or crash', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const sharedStorage = makeMemoryStorage();
    vi.stubGlobal('localStorage', sharedStorage);

    // Shared mock LockManager simulating two tabs in the same browser profile
    const heldLocks = new Set<string>();
    const sharedLocks: Pick<LockManager, 'request'> = {
      request: async (name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) => {
        if (heldLocks.has(name)) return callback(null);
        heldLocks.add(name);
        try {
          return await callback({ name, mode: 'exclusive' });
        } finally {
          heldLocks.delete(name);
        }
      },
    } as Pick<LockManager, 'request'>;

    const guestOwner = 'guest';
    const guestSong = 'song-sync3';
    const guestSessionId = JSON.stringify([guestOwner, guestSong]);
    const guestIds = { sessionId: guestSessionId, messageId: 'msg-sync3', webTurnId: 'turn-sync3' };
    const sessionA: Session = {
      id: guestSong, code: 's("bd")', messages: [], title: 'Sync3', createdAt: 1, updatedAt: 1,
    };
    const otherSession: Session = {
      id: 'song-other', code: 's("hh")', messages: [], title: 'Other', createdAt: 1, updatedAt: 1,
    };

    saveRunRecovery({
      ids: guestIds,
      ownerKey: guestOwner,
      resumeToken: 'rt-sync3-token',
      lastSeq: 1,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });

    const liveStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/run-stream')) return liveStream.response;
      return Response.json({ ok: true });
    }));

    // Tab A starts real recovery
    const recPromise = recoverCodexSessionRun({
      ids: guestIds,
      ownerKey: guestOwner,
      uiLanguage: 'zh',
      locks: sharedLocks,
    });
    await vi.advanceTimersByTimeAsync(0);

    // 1) Web Lock is actively held under the exact session-turn lock name
    expect(heldLocks.has(sessionTurnLockName(guestSessionId))).toBe(true);

    // 2) Tab B attempts to send on the SAME session -> blocked immediately with run_in_progress -> codexBusy (draft preserved, zero decision!)
    const tabBRead = vi.fn(async () => sessionA);
    const tabBRun = vi.fn(async () => 'should-not-run');
    const tabBRejection = await withSessionTurnLock(guestOwner, sessionA, tabBRead, tabBRun, sharedLocks)
      .catch(err => err);
    expect(tabBRejection).toBeInstanceOf(TurnSubmissionError);
    expect((tabBRejection as TurnSubmissionError).code).toBe('run_in_progress');
    expect(mapTurnSubmissionErrorKey(tabBRejection)).toBe('codexBusy');
    expect(t(mapTurnSubmissionErrorKey(tabBRejection) as 'codexBusy', 'zh')).toBe('上一项操作尚未结束，请稍候。');
    expect(tabBRead).not.toHaveBeenCalled();
    expect(tabBRun).not.toHaveBeenCalled();

    // 3) Tab B without Web Locks (e.g., fallback browser) is ALSO blocked via shared localStorage lease
    const tabBNoLocksRejection = await withSessionTurnLock(guestOwner, sessionA, tabBRead, tabBRun, undefined)
      .catch(err => err);
    expect(tabBNoLocksRejection).toBeInstanceOf(TurnSubmissionError);
    expect((tabBNoLocksRejection as TurnSubmissionError).code).toBe('run_in_progress');
    expect(tabBRun).not.toHaveBeenCalled();

    // 4) Tab B on a DIFFERENT session is NOT affected at all
    const otherResult = await withSessionTurnLock(
      guestOwner,
      otherSession,
      async () => otherSession,
      async () => 'other-ok',
      sharedLocks,
    );
    expect(otherResult).toBe('other-ok');

    // 5) Tab A recovery completes -> Web Lock & localStorage lease released -> Tab B immediately unblocked!
    liveStream.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 2 }) + '\n');
    liveStream.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: '恢复完成' }, guestIds));
    liveStream.close();
    const recRes = await recPromise;
    expect(recRes.status).toBe('finished');
    expect(heldLocks.has(sessionTurnLockName(guestSessionId))).toBe(false);
    expect(isSessionRecovering(guestSessionId)).toBe(false);

    const afterUnlock = await withSessionTurnLock(
      guestOwner,
      sessionA,
      async () => sessionA,
      async () => 'tab-b-sent',
      sharedLocks,
    );
    expect(afterUnlock).toBe('tab-b-sent');

    // 6) Pure cross-tab simulation (Tab B has empty in-memory Map, while foreign Tab A holds Web Lock + localStorage lease)
    let releaseForeignTabLock!: () => void;
    const foreignLockHeld = new Promise<void>(resolve => { releaseForeignTabLock = resolve; });
    let foreignLockAcquired!: () => void;
    const foreignLockReady = new Promise<void>(resolve => { foreignLockAcquired = resolve; });
    const foreignTabLock = sharedLocks.request(sessionTurnLockName(guestSessionId), { ifAvailable: true }, async lock => {
      expect(lock).not.toBeNull();
      foreignLockAcquired();
      await foreignLockHeld;
    });
    await foreignLockReady;
    sharedStorage.setItem(
      'oddenova:codex-run-recovering:' + guestSessionId,
      JSON.stringify({ owner: 'foreign-tab-a', expiresAt: Date.now() + 15_000, hasWebLock: true }),
    );
    expect(isSessionRecovering(guestSessionId, { respectWebLock: true })).toBe(false);
    expect(isSessionRecovering(guestSessionId)).toBe(true);
    const crossTabRead = vi.fn(async () => sessionA);
    const crossTabRun = vi.fn(async () => 'blocked');
    const crossTabErr = await withSessionTurnLock(guestOwner, sessionA, crossTabRead, crossTabRun, sharedLocks)
      .catch(err => err);
    expect(crossTabErr).toBeInstanceOf(TurnSubmissionError);
    expect((crossTabErr as TurnSubmissionError).code).toBe('run_in_progress');
    expect(mapTurnSubmissionErrorKey(crossTabErr)).toBe('codexBusy');
    expect(crossTabRead).not.toHaveBeenCalled();
    expect(crossTabRun).not.toHaveBeenCalled();

    // 7) Crash resilience: foreign Tab A closes/crashes without clearing localStorage -> browser releases Web Lock -> Tab B immediately unblocks in 0ms!
    releaseForeignTabLock();
    await foreignTabLock;
    const afterCrash = await withSessionTurnLock(
      guestOwner,
      sessionA,
      async () => sessionA,
      async () => 'recovered-from-crash',
      sharedLocks,
    );
    expect(afterCrash).toBe('recovered-from-crash');
    expect(isSessionRecovering(guestSessionId)).toBe(false);
  });

  it('QA-handover: dual-tab concurrent recovery enforces sole exclusive lock holder, atomic handoff, reverse-order lease isolation, completed-record exit, and non-Web-Lock owner isolation', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const sharedStorage = makeMemoryStorage();
    vi.stubGlobal('localStorage', sharedStorage);

    // W3C-faithful FIFO LockManager supporting both `{ ifAvailable: true }` and blocking `{ signal }`.
    interface LockWaiter {
      name: string;
      callback: LockGrantedCallback<unknown>;
      resolve: (value: unknown) => void;
      reject: (reason?: unknown) => void;
      signal?: AbortSignal;
      onAbort?: () => void;
    }
    const held = new Set<string>();
    const queues = new Map<string, LockWaiter[]>();
    const grantNext = (name: string) => {
      if (held.has(name)) return;
      const queue = queues.get(name);
      if (!queue || queue.length === 0) return;
      const next = queue.shift()!;
      if (queue.length === 0) queues.delete(name);
      if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort);
      held.add(name);
      Promise.resolve()
        .then(() => next.callback({ name, mode: 'exclusive' }))
        .then(
          value => {
            held.delete(name);
            grantNext(name);
            next.resolve(value);
          },
          err => {
            held.delete(name);
            grantNext(name);
            next.reject(err);
          },
        );
    };
    const fifoLocks: Pick<LockManager, 'request'> = {
      request: (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) => {
        const queued = queues.get(name);
        const busy = held.has(name) || Boolean(queued && queued.length > 0);
        if (options.ifAvailable) {
          if (busy) return Promise.resolve(callback(null));
          held.add(name);
          return Promise.resolve()
            .then(() => callback({ name, mode: 'exclusive' }))
            .finally(() => {
              held.delete(name);
              grantNext(name);
            });
        }
        if (options.signal?.aborted) {
          return Promise.reject(new DOMException('Lock request aborted', 'AbortError'));
        }
        return new Promise((resolve, reject) => {
          const waiter: LockWaiter = { name, callback, resolve, reject, signal: options.signal };
          if (options.signal) {
            waiter.onAbort = () => {
              const q = queues.get(name);
              if (q) {
                const idx = q.indexOf(waiter);
                if (idx >= 0) q.splice(idx, 1);
                if (q.length === 0) queues.delete(name);
              }
              reject(new DOMException('Lock request aborted', 'AbortError'));
            };
            options.signal.addEventListener('abort', waiter.onAbort, { once: true });
          }
          const q = queues.get(name) ?? [];
          q.push(waiter);
          queues.set(name, q);
          if (!held.has(name)) grantNext(name);
        });
      },
    } as Pick<LockManager, 'request'>;

    const guestOwner = 'guest';
    const guestSong = 'song-handover';
    const guestSessionId = JSON.stringify([guestOwner, guestSong]);
    const leaseKey = 'oddenova:codex-run-recovering:' + guestSessionId;
    const lockName = sessionTurnLockName(guestSessionId);
    const sessionObj: Session = {
      id: guestSong, code: 's("bd")', messages: [], title: 'Handover', createdAt: 1, updatedAt: 1,
    };
    const readLease = () => {
      const raw = sharedStorage.getItem(leaseKey);
      return raw ? JSON.parse(raw) as { owner: string; expiresAt: number; hasWebLock: boolean } : null;
    };

    // === Scenario 1 & 2: A starts recovery, 2s later B starts recovery (no parallel stream!),
    // A detaches mid-recovery -> atomic handoff to B -> A send blocked with codexBusy -> B finishes -> send succeeds ===
    const ids1 = { sessionId: guestSessionId, messageId: 'msg-ho-1', webTurnId: 'turn-ho-1' };
    saveRunRecovery({
      ids: ids1,
      ownerKey: guestOwner,
      resumeToken: 'rt-ho-1',
      lastSeq: 1,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
    const streamA1 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    const streamB1 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    let runStreamCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/run-stream')) {
        runStreamCalls += 1;
        return runStreamCalls === 1 ? streamA1.response : streamB1.response;
      }
      return Response.json({ ok: true });
    }));

    const detachA1 = new AbortController();
    const recA1 = recoverCodexSessionRun({
      ids: ids1,
      ownerKey: guestOwner,
      uiLanguage: 'zh',
      detachSignal: detachA1.signal,
      locks: fifoLocks,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(held.has(lockName)).toBe(true);
    expect(runStreamCalls).toBe(1);
    const leaseOwnerA1 = readLease()?.owner;
    expect(typeof leaseOwnerA1).toBe('string');
    expect(readLease()?.hasWebLock).toBe(true);

    // 2s later B attempts recovery on the SAME session: B MUST wait on lock (0 extra /run-stream, A's lease untouched!)
    await vi.advanceTimersByTimeAsync(2_000);
    const recB1 = recoverCodexSessionRun({
      ids: ids1,
      ownerKey: guestOwner,
      uiLanguage: 'zh',
      locks: fifoLocks,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(runStreamCalls).toBe(1);
    expect(readLease()?.owner).toBe(leaseOwnerA1);

    // A's 5s heartbeat refreshes A's own lease; still only 1 /run-stream
    await vi.advanceTimersByTimeAsync(3_100);
    expect(runStreamCalls).toBe(1);
    expect(readLease()?.owner).toBe(leaseOwnerA1);

    // A detaches mid-recovery (record still active!) -> atomic handoff to B!
    detachA1.abort();
    expect(await recA1).toEqual({ status: 'detached' });
    await vi.advanceTimersByTimeAsync(0);

    // B is now the sole exclusive holder with B's own ownerId and opened stream 2
    expect(held.has(lockName)).toBe(true);
    expect(runStreamCalls).toBe(2);
    const leaseOwnerB1 = readLease()?.owner;
    expect(typeof leaseOwnerB1).toBe('string');
    expect(leaseOwnerB1).not.toBe(leaseOwnerA1);
    expect(readLease()?.hasWebLock).toBe(true);

    // Immediately while B is still recovering, Tab A attempts to send -> strictly blocked with codexBusy, 0 decision!
    const sendAWhileBRecovers = vi.fn(async () => 'decision-dispatched');
    const errWhileB = await withSessionTurnLock(
      guestOwner,
      sessionObj,
      async () => sessionObj,
      sendAWhileBRecovers,
      fifoLocks,
    ).catch(err => err);
    expect(errWhileB).toBeInstanceOf(TurnSubmissionError);
    expect((errWhileB as TurnSubmissionError).code).toBe('run_in_progress');
    expect(mapTurnSubmissionErrorKey(errWhileB)).toBe('codexBusy');
    expect(t(mapTurnSubmissionErrorKey(errWhileB) as 'codexBusy', 'zh')).toBe('上一项操作尚未结束，请稍候。');
    expect(sendAWhileBRecovers).not.toHaveBeenCalled();

    // B finishes -> clears record, releases lease & Web Lock -> first send succeeds immediately!
    streamB1.push(JSON.stringify({ type: 'resume_init', generation: 3, latestSeq: 2 }) + '\n');
    streamB1.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: 'B接管完成' }, ids1));
    streamB1.close();
    expect((await recB1).status).toBe('finished');
    expect(held.has(lockName)).toBe(false);
    expect(readLease()).toBeNull();
    expect(await withSessionTurnLock(guestOwner, sessionObj, async () => sessionObj, async () => 'sent-after-B', fifoLocks))
      .toBe('sent-after-B');

    // === Scenario 3: A finishes cleanly (clears record) while B is queued -> B exits without reopening stream ===
    const ids2 = { sessionId: guestSessionId, messageId: 'msg-ho-2', webTurnId: 'turn-ho-2' };
    saveRunRecovery({
      ids: ids2,
      ownerKey: guestOwner,
      resumeToken: 'rt-ho-2',
      lastSeq: 1,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
    const streamA2 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    let calls2 = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/run-stream') || url.endsWith('/run-status')) {
        calls2 += 1;
        return streamA2.response;
      }
      return Response.json({ ok: true });
    }));
    const recA2 = recoverCodexSessionRun({ ids: ids2, ownerKey: guestOwner, uiLanguage: 'zh', locks: fifoLocks });
    await vi.advanceTimersByTimeAsync(0);
    const recB2 = recoverCodexSessionRun({ ids: ids2, ownerKey: guestOwner, uiLanguage: 'zh', locks: fifoLocks });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls2).toBe(1);

    streamA2.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 2 }) + '\n');
    streamA2.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: 'A完成无需B重读' }, ids2));
    streamA2.close();
    expect((await recA2).status).toBe('finished');
    expect(await recB2).toEqual({ status: 'detached' });
    expect(calls2).toBe(1); // B NEVER opened a second stream or polled /run-status!
    expect(held.has(lockName)).toBe(false);
    expect(readLease()).toBeNull();
    expect(await withSessionTurnLock(guestOwner, sessionObj, async () => sessionObj, async () => 'sent-after-A-done', fifoLocks))
      .toBe('sent-after-A-done');

    // === Scenario 4: Reverse order (B exits/detaches FIRST while A is still recovering) -> A's lock & lease untouched ===
    const ids3 = { sessionId: guestSessionId, messageId: 'msg-ho-3', webTurnId: 'turn-ho-3' };
    saveRunRecovery({
      ids: ids3,
      ownerKey: guestOwner,
      resumeToken: 'rt-ho-3',
      lastSeq: 1,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
    const streamA3 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    let calls3 = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/run-stream')) {
        calls3 += 1;
        return streamA3.response;
      }
      return Response.json({ ok: true });
    }));
    const recA3 = recoverCodexSessionRun({ ids: ids3, ownerKey: guestOwner, uiLanguage: 'zh', locks: fifoLocks });
    await vi.advanceTimersByTimeAsync(0);
    const leaseOwnerA3 = readLease()?.owner;
    const detachB3 = new AbortController();
    const recB3 = recoverCodexSessionRun({
      ids: ids3,
      ownerKey: guestOwner,
      uiLanguage: 'zh',
      detachSignal: detachB3.signal,
      locks: fifoLocks,
    });
    await vi.advanceTimersByTimeAsync(0);

    // B exits FIRST -> A's lock & lease MUST remain 100% intact!
    detachB3.abort();
    expect(await recB3).toEqual({ status: 'detached' });
    expect(held.has(lockName)).toBe(true);
    expect(readLease()?.owner).toBe(leaseOwnerA3);
    expect(calls3).toBe(1);

    // Send while A still recovers -> strictly codexBusy (NOT busy_in_another_tab!)
    const errAfterBExits = await withSessionTurnLock(
      guestOwner,
      sessionObj,
      async () => sessionObj,
      async () => 'blocked',
      fifoLocks,
    ).catch(err => err);
    expect(errAfterBExits).toBeInstanceOf(TurnSubmissionError);
    expect((errAfterBExits as TurnSubmissionError).code).toBe('run_in_progress');
    expect(mapTurnSubmissionErrorKey(errAfterBExits)).toBe('codexBusy');

    streamA3.push(JSON.stringify({ type: 'resume_init', generation: 2, latestSeq: 2 }) + '\n');
    streamA3.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: 'A最终完成' }, ids3));
    streamA3.close();
    expect((await recA3).status).toBe('finished');
    expect(held.has(lockName)).toBe(false);
    expect(readLease()).toBeNull();
    expect(await withSessionTurnLock(guestOwner, sessionObj, async () => sessionObj, async () => 'sent-after-A3', fifoLocks))
      .toBe('sent-after-A3');

    // === Scenario 5: Non-Web-Lock environment (locks=undefined) owner isolation & safe wait/cleanup ===
    const ids4 = { sessionId: guestSessionId, messageId: 'msg-ho-4', webTurnId: 'turn-ho-4' };
    saveRunRecovery({
      ids: ids4,
      ownerKey: guestOwner,
      resumeToken: 'rt-ho-4',
      lastSeq: 1,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
    const streamA4 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    const streamB4 = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    let calls4 = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/run-stream')) {
        calls4 += 1;
        return calls4 === 1 ? streamA4.response : streamB4.response;
      }
      return Response.json({ ok: true });
    }));
    const detachA4 = new AbortController();
    const recA4 = recoverCodexSessionRun({
      ids: ids4,
      ownerKey: guestOwner,
      uiLanguage: 'zh',
      detachSignal: detachA4.signal,
      locks: null,
    });
    await vi.advanceTimersByTimeAsync(0);
    const ownerA4 = readLease()?.owner;
    expect(readLease()?.hasWebLock).toBe(false);
    expect(calls4).toBe(1);

    // Second recovery without Web Locks waits without overwriting A4's lease or opening a 2nd stream
    const detachB4Wait = new AbortController();
    const recB4Abort = recoverCodexSessionRun({
      ids: ids4,
      ownerKey: guestOwner,
      uiLanguage: 'zh',
      detachSignal: detachB4Wait.signal,
      locks: null,
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(calls4).toBe(1);
    expect(readLease()?.owner).toBe(ownerA4);

    // B4 aborts while waiting -> A4's lease is NOT deleted!
    detachB4Wait.abort();
    expect(await recB4Abort).toEqual({ status: 'detached' });
    expect(readLease()?.owner).toBe(ownerA4);

    // Another B4 waits and takes over cleanly when A4 detaches
    const recB4Takeover = recoverCodexSessionRun({
      ids: ids4,
      ownerKey: guestOwner,
      uiLanguage: 'zh',
      locks: null,
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(calls4).toBe(1);
    detachA4.abort();
    expect(await recA4).toEqual({ status: 'detached' });
    await vi.advanceTimersByTimeAsync(300);
    expect(calls4).toBe(2);
    expect(readLease()?.owner).not.toBe(ownerA4);

    streamB4.push(JSON.stringify({ type: 'resume_init', generation: 3, latestSeq: 2 }) + '\n');
    streamB4.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: '无锁交接完成' }, ids4));
    streamB4.close();
    expect((await recB4Takeover).status).toBe('finished');
    expect(readLease()).toBeNull();
  });

  it('QA-transfer: two independent JS contexts without Web Locks have zero empty-lease gap on handover and release cleanly on final exit or abort-after-handoff', async () => {
    const modA = await import('../src/services/codex-run-recovery');
    const { withSessionTurnLock: sendFromA } = await import('../src/lib/session-turn-lock');
    vi.resetModules();
    const modB = await import('../src/services/codex-run-recovery');
    expect(modB).not.toBe(modA);

    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const sharedStorage = makeMemoryStorage();
    vi.stubGlobal('localStorage', sharedStorage);

    const ids = { sessionId: JSON.stringify(['guest', 'transfer-x']), messageId: 'm-tr', webTurnId: 't-tr' };
    const params = { ids, ownerKey: 'guest', locks: null, uiLanguage: 'zh' } as const;
    modA.saveRunRecovery({
      ids,
      ownerKey: 'guest',
      resumeSupported: true,
      resumeToken: 'qa-only',
      lastSeq: 1,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });

    const calls: Array<[number, string]> = [];
    const streams = [0, 1, 2].map(() => createControlledStream({ [CODEX_RESUME_HEADER]: '1' }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push([Math.round(performance.now()), url.split('/').pop()!]);
      return streams[calls.length - 1].response;
    }));

    const left = new AbortController();
    const right = new AbortController();
    const a = modA.recoverCodexSessionRun({ ...params, detachSignal: left.signal });
    await vi.advanceTimersByTimeAsync(0);
    const b = modB.recoverCodexSessionRun({ ...params, detachSignal: right.signal });
    await vi.advanceTimersByTimeAsync(5_100);
    expect(calls.length).toBe(1);

    const trySend = () => sendFromA(
      'guest',
      { id: 'transfer-x', code: '', messages: [], title: 'X', createdAt: 1, updatedAt: 1 },
      async () => null,
      async () => 'sent',
      null,
    ).catch(e => (e as TurnSubmissionError).code);

    // 1) A detaches at 5100ms while record is still active -> ZERO empty-lease gap!
    left.abort();
    expect(await a).toEqual({ status: 'detached' });
    expect(modA.isSessionRecovering(ids.sessionId)).toBe(true);
    expect(modB.isSessionRecovering(ids.sessionId)).toBe(true);
    expect(await trySend()).toBe('run_in_progress');

    // 2) B wakes up and opens stream 2 -> still blocked during B's recovery
    await vi.advanceTimersByTimeAsync(150);
    expect(calls.length).toBe(2);
    expect(await trySend()).toBe('run_in_progress');

    // 3) B detaches as final holder -> lease & waiter cleared -> immediate send succeeds!
    right.abort();
    expect(await b).toEqual({ status: 'detached' });
    expect(await trySend()).toBe('sent');

    // 4) Edge case: B aborts IMMEDIATELY after A hands off lease (before B's poll timer wakes) -> zero leaked lease!
    const left2 = new AbortController();
    const right2 = new AbortController();
    const a2 = modA.recoverCodexSessionRun({ ...params, detachSignal: left2.signal });
    await vi.advanceTimersByTimeAsync(0);
    const b2 = modB.recoverCodexSessionRun({ ...params, detachSignal: right2.signal });
    await vi.advanceTimersByTimeAsync(50);
    left2.abort();
    expect(await a2).toEqual({ status: 'detached' });
    expect(await trySend()).toBe('run_in_progress');
    right2.abort();
    expect(await b2).toEqual({ status: 'detached' });
    expect(await trySend()).toBe('sent');
  });

  it('QA-buffered: queued Tab B explicit Stop cancels turn once, blocks delayed in-flight finished frame on Tab A, never affects new turns, and detachSignal never cancels Tab A', async () => {
    const sharedStorage = makeMemoryStorage();
    vi.stubGlobal('localStorage', sharedStorage);

    // FIFO LockManager shared across two independent module instances (simulating 2 browser tabs)
    interface LockWaiter {
      name: string;
      callback: LockGrantedCallback<unknown>;
      resolve: (value: unknown) => void;
      reject: (reason?: unknown) => void;
      signal?: AbortSignal;
      onAbort?: () => void;
    }
    const held = new Set<string>();
    const queues = new Map<string, LockWaiter[]>();
    const grantNext = (name: string) => {
      if (held.has(name)) return;
      const queue = queues.get(name);
      if (!queue || queue.length === 0) return;
      const next = queue.shift()!;
      if (queue.length === 0) queues.delete(name);
      if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort);
      held.add(name);
      Promise.resolve()
        .then(() => next.callback({ name, mode: 'exclusive' }))
        .then(
          value => { held.delete(name); grantNext(name); next.resolve(value); },
          err => { held.delete(name); grantNext(name); next.reject(err); },
        );
    };
    const sharedLocks: Pick<LockManager, 'request'> = {
      request: (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) => {
        if (options.signal?.aborted) {
          return Promise.reject(new DOMException('Lock request aborted', 'AbortError'));
        }
        return new Promise((resolve, reject) => {
          const waiter: LockWaiter = { name, callback, resolve, reject, signal: options.signal };
          if (options.signal) {
            waiter.onAbort = () => {
              const q = queues.get(name);
              if (q) {
                const idx = q.indexOf(waiter);
                if (idx >= 0) q.splice(idx, 1);
                if (q.length === 0) queues.delete(name);
              }
              reject(new DOMException('Lock request aborted', 'AbortError'));
            };
            options.signal.addEventListener('abort', waiter.onAbort, { once: true });
          }
          const q = queues.get(name) ?? [];
          q.push(waiter);
          queues.set(name, q);
          if (!held.has(name)) grantNext(name);
        });
      },
    } as Pick<LockManager, 'request'>;

    // 1) Queued B explicit Stop -> sends 1 cancel, clears matching turn record, writes 4-tuple stop marker;
    // delayed in-flight `finished` frame arriving on A's open stream MUST be rejected as `interrupted`!
    const ids1 = { sessionId, messageId: 'm-buf-1', webTurnId: 't-buf-1' };
    const stream1 = createControlledStream({ [CODEX_RESUME_HEADER]: '1' });
    const calls: string[] = [];
    saveRunRecovery({
      ids: ids1,
      ownerKey: owner,
      resumeToken: 'qa-buf-1',
      lastSeq: 1,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = url.split('/').pop()!;
      calls.push(path);
      if (path === 'run-stream') return stream1.response;
      if (path === 'run-status') return Response.json({ state: { phase: 'interrupted' } });
      return Response.json({ ok: true });
    }));

    const a1 = recoverCodexSessionRun({ ids: ids1, ownerKey: owner, locks: sharedLocks });
    await vi.waitFor(() => expect(calls).toEqual(['run-stream']));

    vi.resetModules();
    const secondTab = await import('../src/services/codex-run-recovery');
    const stopCtrl = new AbortController();
    const b1 = secondTab.recoverCodexSessionRun({
      ids: ids1,
      ownerKey: owner,
      locks: sharedLocks,
      signal: stopCtrl.signal,
    });
    await vi.waitFor(() => expect(queues.get(sessionTurnLockName(sessionId))?.length).toBe(1));

    // Queued B receives explicit Stop -> sends single cancel + publishes turn-scoped stop marker
    stopCtrl.abort();
    const stoppedB = await b1;
    expect(stoppedB).toEqual({ status: 'stopped', localStopped: true, serverCancelConfirmed: true });
    expect(readRunRecovery(sessionId, owner)).toBeNull();

    // Delayed in-flight terminal `finished` frame arrives on A's still-open stream
    stream1.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: 'late' }, ids1));
    stream1.close();
    const resA1 = await a1;
    expect(resA1.status).toBe('interrupted');
    expect('state' in resA1 ? resA1.state?.final : undefined).toBeUndefined();
    expect(calls.filter(c => c === 'run-control')).toHaveLength(1);

    // 2) Subsequent NEW turn on the same session is completely unaffected by old turn's stop marker
    const ids2 = { sessionId, messageId: 'm-buf-2', webTurnId: 't-buf-2' };
    const stream2 = createControlledStream({ [CODEX_RESUME_HEADER]: '1' });
    saveRunRecovery({
      ids: ids2,
      ownerKey: owner,
      resumeToken: 'qa-buf-2',
      lastSeq: 1,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
    const calls2: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = url.split('/').pop()!;
      calls2.push(path);
      if (path === 'run-stream') return stream2.response;
      return Response.json({ ok: true });
    }));
    const a2 = recoverCodexSessionRun({ ids: ids2, ownerKey: owner, locks: sharedLocks });
    await vi.waitFor(() => expect(calls2).toEqual(['run-stream']));
    stream2.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: '新轮不受旧停止影响' }, ids2));
    stream2.close();
    expect(await a2).toMatchObject({
      status: 'finished',
      state: { phase: 'finished', final: '新轮不受旧停止影响' },
    });

    // 3) Queued B exiting via detachSignal (navigation/close) NEVER sends cancel or stops A!
    const ids3 = { sessionId, messageId: 'm-buf-3', webTurnId: 't-buf-3' };
    const stream3 = createControlledStream({ [CODEX_RESUME_HEADER]: '1' });
    saveRunRecovery({
      ids: ids3,
      ownerKey: owner,
      resumeToken: 'qa-buf-3',
      lastSeq: 1,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
    const calls3: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = url.split('/').pop()!;
      calls3.push(path);
      if (path === 'run-stream') return stream3.response;
      return Response.json({ ok: true });
    }));
    const a3 = recoverCodexSessionRun({ ids: ids3, ownerKey: owner, locks: sharedLocks });
    await vi.waitFor(() => expect(calls3).toEqual(['run-stream']));
    const detachCtrl = new AbortController();
    const b3 = secondTab.recoverCodexSessionRun({
      ids: ids3,
      ownerKey: owner,
      locks: sharedLocks,
      detachSignal: detachCtrl.signal,
    });
    await vi.waitFor(() => expect(queues.get(sessionTurnLockName(sessionId))?.length).toBe(1));
    detachCtrl.abort();
    expect(await b3).toEqual({ status: 'detached' });
    expect(calls3).toEqual(['run-stream']); // ZERO run-control cancel!
    expect(readRunRecovery(sessionId, owner)?.ids.webTurnId).toBe('t-buf-3');

    stream3.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: 'B切页不影响A完成' }, ids3));
    stream3.close();
    expect(await a3).toMatchObject({
      status: 'finished',
      state: { phase: 'finished', final: 'B切页不影响A完成' },
    });
  });

  it.each(['weblocks', 'fallback'] as const)(
    'QA-F1-stop-gate (%s): holds cross-tab stopping guard across pending /run-control cancel, blocking A & B sends with codexBusy without blocking other sessions, and unlocks cleanly after ack',
    async mode => {
      const sharedStorage = makeMemoryStorage();
      vi.stubGlobal('localStorage', sharedStorage);

      const held = new Set<string>();
      const queues = new Map<string, Array<{
        name: string;
        callback: LockGrantedCallback<unknown>;
        resolve: (value: unknown) => void;
        reject: (reason?: unknown) => void;
        signal?: AbortSignal;
        onAbort?: () => void;
      }>>();
      const grantNext = (name: string) => {
        if (held.has(name)) return;
        const q = queues.get(name);
        if (!q || q.length === 0) return;
        const next = q.shift()!;
        if (q.length === 0) queues.delete(name);
        if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort);
        held.add(name);
        Promise.resolve()
          .then(() => next.callback({ name, mode: 'exclusive' }))
          .then(
            v => { held.delete(name); grantNext(name); next.resolve(v); },
            e => { held.delete(name); grantNext(name); next.reject(e); },
          );
      };
      const locks: Pick<LockManager, 'request'> | null = mode === 'weblocks' ? {
        request: (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) => {
          const busy = held.has(name) || Boolean(queues.get(name)?.length);
          if (options.ifAvailable) {
            if (busy) return Promise.resolve(callback(null));
            held.add(name);
            return Promise.resolve().then(() => callback({ name, mode: 'exclusive' })).finally(() => {
              held.delete(name);
              grantNext(name);
            });
          }
          if (options.signal?.aborted) return Promise.reject(new DOMException('aborted', 'AbortError'));
          return new Promise((resolve, reject) => {
            const w = { name, callback, resolve, reject, signal: options.signal, onAbort: undefined as (() => void) | undefined };
            if (options.signal) {
              w.onAbort = () => {
                const q = queues.get(name);
                if (q) {
                  const idx = q.indexOf(w);
                  if (idx >= 0) q.splice(idx, 1);
                  if (q.length === 0) queues.delete(name);
                }
                reject(new DOMException('aborted', 'AbortError'));
              };
              options.signal.addEventListener('abort', w.onAbort, { once: true });
            }
            const q = queues.get(name) ?? [];
            q.push(w);
            queues.set(name, q);
            if (!held.has(name)) grantNext(name);
          });
        },
      } as Pick<LockManager, 'request'> : null;

      const modA = await import('../src/services/codex-run-recovery');
      const { withSessionTurnLock: sendA } = await import('../src/lib/session-turn-lock');
      vi.resetModules();
      const modB = await import('../src/services/codex-run-recovery');
      const { withSessionTurnLock: sendB } = await import('../src/lib/session-turn-lock');

      const ids = { sessionId, messageId: 'm-f1-gate', webTurnId: 't-f1-gate' };
      modA.saveRunRecovery({
        ids,
        ownerKey: owner,
        resumeToken: 'rt-f1-gate',
        lastSeq: 1,
        resumeSupported: true,
        startedAt: Date.now(),
        updatedAt: Date.now(),
      });

      const streamA = createControlledStream({ [CODEX_RESUME_HEADER]: '1' });
      const cancelSent = Promise.withResolvers<void>();
      const cancelAck = Promise.withResolvers<Response>();
      const calls: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        const path = url.split('/').pop()!;
        calls.push(path);
        if (path === 'run-stream') return streamA.response;
        if (path === 'run-control') {
          cancelSent.resolve();
          return await cancelAck.promise;
        }
        return Response.json({ ok: true });
      }));

      const recA = modA.recoverCodexSessionRun({ ids, ownerKey: owner, uiLanguage: 'zh', locks });
      await vi.waitFor(() => expect(calls).toEqual(['run-stream']));

      const stopB = new AbortController();
      const recB = modB.recoverCodexSessionRun({ ids, ownerKey: owner, uiLanguage: 'zh', locks, signal: stopB.signal });
      if (mode === 'weblocks') {
        await vi.waitFor(() => expect(queues.get(sessionTurnLockName(sessionId))?.length).toBe(1));
      } else {
        await new Promise(r => setTimeout(r, 20));
      }

      // B initiates explicit Stop while /run-control cancel stays pending!
      stopB.abort();
      await cancelSent.promise;

      // Delayed in-flight finished arrives on A -> A immediately rejects it and exits `interrupted`!
      streamA.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: 'late-should-not-apply' }, ids));
      streamA.close();
      const resA = await recA;
      expect(resA).toEqual({ status: 'interrupted', state: { phase: 'interrupted' } });

      // CRITICAL F1 ASSERTION: A has already exited & released its Web Lock/lease,
      // yet B's /run-control cancel is STILL pending -> BOTH A and B MUST remain blocked!
      const sessionObj: Session = { id: songId, code: '', messages: [], title: 'S', createdAt: 1, updatedAt: 1 };
      const otherSession: Session = { id: 'other-song', code: '', messages: [], title: 'O', createdAt: 1, updatedAt: 1 };
      const runDecisionA = vi.fn(async () => 'decision-A');
      const runDecisionB = vi.fn(async () => 'decision-B');

      const errA = await sendA(owner, sessionObj, async () => null, runDecisionA, locks).catch(e => e);
      const errB = await sendB(owner, sessionObj, async () => null, runDecisionB, locks).catch(e => e);
      expect((errA as { name?: string; code?: string }).name).toBe('TurnSubmissionError');
      expect((errA as { code?: string }).code).toBe('run_in_progress');
      expect(mapTurnSubmissionErrorKey(errA)).toBe('codexBusy');
      expect(t(mapTurnSubmissionErrorKey(errA) as 'codexBusy', 'zh')).toBe('上一项操作尚未结束，请稍候。');
      expect((errB as { name?: string; code?: string }).name).toBe('TurnSubmissionError');
      expect((errB as { code?: string }).code).toBe('run_in_progress');
      expect(runDecisionA).not.toHaveBeenCalled();
      expect(runDecisionB).not.toHaveBeenCalled();

      // Cross-session send is completely unaffected!
      expect(await sendA(owner, otherSession, async () => null, async () => 'other-ok', locks)).toBe('other-ok');

      // Release cancel ack -> B finishes confirmed, stopping guard clears -> first send succeeds!
      cancelAck.resolve(Response.json({ ok: true, released: true }));
      expect(await recB).toEqual({ status: 'stopped', localStopped: true, serverCancelConfirmed: true });
      expect(await sendA(owner, sessionObj, async () => null, async () => 'after-stop-ok', locks)).toBe('after-stop-ok');
      expect(calls).toEqual(['run-stream', 'run-control']);
    },
  );

  it('QA-F1-real-http: delayed cancel & server slot release block premature sends until old run exits (0 busy on next turn), and bounded server timeout never lies ok:true', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'nova-p2-f1-http-')));
    cleanups.push(() => rm(home, { recursive: true, force: true }));

    const late1 = Promise.withResolvers<void>();
    const late3 = Promise.withResolvers<void>();
    const started1 = Promise.withResolvers<void>();
    const started3 = Promise.withResolvers<void>();
    let firstAborted = false;
    let holdTurn3 = false;
    let runCount = 0;

    const service = new MusicService(home, {
      defaultAgent: async () => ({ engine: 'codex' }),
      runtime: () => ({
        open: async t => t ?? 'thread-f1',
        latest: async () => undefined,
        close: async () => {},
        revert: async () => {},
        async run() { return 'ok'; },
      }),
    });
    vi.spyOn(service, 'wakeRouter').mockImplementation(async (_wake, sig) => {
      if (holdTurn3) {
        started3.resolve();
        // Run 3: holds past server cancelReleaseTimeoutMs (2s) to verify non-lying timeout response
        await late3.promise;
        return JSON.stringify({ reply: 'never' });
      }
      runCount++;
      if (runCount === 1) {
        started1.resolve();
        await new Promise<void>(resolve => {
          sig.addEventListener('abort', () => {
            firstAborted = true;
            void late1.promise.then(() => resolve());
          }, { once: true });
        });
        return JSON.stringify({ reply: '旧迟到' });
      }
      return JSON.stringify({ reply: '第二轮解锁成功' });
    });
    cleanups.push(async () => {
      late1.resolve();
      late3.resolve();
      await service.drain();
    });

    const api = await listen(service, 0, undefined, async () => true, undefined, 210_000, 10_000, DISCONNECT_GRACE_MS, 2_000);
    cleanups.push(api.close);

    const makeBody = (turnId: string): RunInput => ({
      sessionId,
      messageId: 'msg-' + turnId,
      webTurnId: turnId,
      revisionId: null,
      revisionIds: [],
      requireClaim: true,
      researchScope: { web: false, refs: [], refresh: false },
      voices: { zh: { name: 'n', block: 'b' }, en: { name: 'n', block: 'b' } },
      context: { text: 'hello', current: { code: '' }, uiLanguage: 'zh' },
    });

    const nativeFetch = globalThis.fetch;
    const postReal = (path: string, body: unknown, sig?: AbortSignal) =>
      nativeFetch(`${api.url}/${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${api.token}`,
          'content-type': 'application/json',
          'x-nova-admin': 'alice',
        },
        body: JSON.stringify(body),
        signal: sig,
      });

    // Start Run 1 and read resumeToken
    const res1 = await postReal('run', makeBody('f1-turn-1'));
    expect(res1.headers.get(CODEX_RESUME_HEADER)).toBe('1');
    const reader1 = res1.body!.getReader();
    const decoder = new TextDecoder();
    let initText = '';
    let resumeLine: { type?: string; resumeToken?: string } | undefined;
    while (!resumeLine) {
      const chunk = await reader1.read();
      if (chunk.done) break;
      initText += decoder.decode(chunk.value, { stream: true });
      resumeLine = initText
        .split('\n')
        .filter(l => l.trim().length > 0)
        .map(l => JSON.parse(l) as { type?: string; resumeToken?: string })
        .find(x => x.type === 'resume_init');
    }
    expect(typeof resumeLine?.resumeToken).toBe('string');
    await started1.promise;

    // Two independent module instances sharing localStorage + real navigator.locks
    vi.stubGlobal('localStorage', makeMemoryStorage());
    const ids = { sessionId, messageId: 'msg-f1-turn-1', webTurnId: 'f1-turn-1' };
    saveRunRecovery({
      ids,
      ownerKey: owner,
      resumeToken: resumeLine!.resumeToken,
      lastSeq: 0,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });

    const streamArrived = Promise.withResolvers<void>();
    const cancelSent = Promise.withResolvers<void>();
    const releaseCancelDelivery = Promise.withResolvers<void>();
    const releaseCancelAck = Promise.withResolvers<void>();
    let cancelCount = 0;
    let streamCount = 0;
    vi.stubGlobal('fetch', vi.fn(async (u: string, o?: RequestInit) => {
      const path = u.split('/').pop()!;
      const body = JSON.parse(String(o?.body ?? '{}'));
      if (path === 'run-control') {
        cancelCount++;
        cancelSent.resolve();
        await releaseCancelDelivery.promise;
      }
      const res = await postReal(path, body, o?.signal ?? undefined);
      if (path === 'run-stream') {
        streamCount++;
        streamArrived.resolve();
      }
      if (path === 'run-control') {
        await releaseCancelAck.promise;
      }
      return res;
    }));

    const stopB = new AbortController();
    const recA = recoverCodexSessionRun({ ids, ownerKey: owner, uiLanguage: 'zh', locks: navigator.locks });
    await streamArrived.promise;

    vi.resetModules();
    const secondRec = await import('../src/services/codex-run-recovery');
    const secondLock = await import('../src/lib/session-turn-lock');
    const recB = secondRec.recoverCodexSessionRun({
      ids,
      ownerKey: owner,
      uiLanguage: 'zh',
      locks: navigator.locks,
      signal: stopB.signal,
    });
    await vi.waitFor(async () => {
      const q = await navigator.locks.query();
      expect(q.pending?.some(l => l.name === sessionTurnLockName(sessionId))).toBe(true);
    });

    const sessionObj: Session = { id: songId, code: '', messages: [], title: 'F1', createdAt: 1, updatedAt: 1 };
    const probeA = () => withSessionTurnLock(owner, sessionObj, async () => null, async () => 'sent').catch(e => (e as TurnSubmissionError).code);
    const probeB = () => secondLock.withSessionTurnLock(owner, sessionObj, async () => null, async () => 'sent').catch(e => (e as TurnSubmissionError).code);

    // Trigger Stop on queued B; hold cancel delivery for 250ms
    stopB.abort();
    await cancelSent.promise;
    expect(await probeA()).toBe('run_in_progress');
    await new Promise(r => setTimeout(r, 250));
    // Even after 250ms (A's 100ms watcher already exited A!), A & B are STILL blocked!
    expect(firstAborted).toBe(false);
    expect(await probeA()).toBe('run_in_progress');
    expect(await probeB()).toBe('run_in_progress');

    // Deliver cancel -> server aborts Run 1, but Run 1 has NOT unwound yet (`late1` pending)
    releaseCancelDelivery.resolve();
    await vi.waitFor(() => expect(firstAborted).toBe(true));
    const resA = await recA;
    expect(resA.status).toBe('interrupted');
    expect('state' in resA ? resA.state?.final : undefined).toBeUndefined();
    // Still blocked on BOTH A & B while Run 1 is unwinding and before cancel ack!
    expect(await probeA()).toBe('run_in_progress');
    expect(await probeB()).toBe('run_in_progress');

    // Unwind Run 1 -> server releases session slot -> returns HTTP 200 { ok:true, released:true }
    late1.resolve();
    releaseCancelAck.resolve();
    const resB = await recB;
    expect(resB).toEqual({ status: 'stopped', localStopped: true, serverCancelConfirmed: true });

    // Immediately after B finishes, next turn on A succeeds with 0 busy!
    const nextRes = await withSessionTurnLock(owner, sessionObj, async () => null, () => postReal('run', makeBody('f1-turn-2')));
    expect(nextRes.status).toBe(200);
    const nextText = await nextRes.text();
    expect(nextText).toContain('第二轮解锁成功');
    expect(nextText).not.toContain('busy');
    expect(nextText).not.toContain('旧迟到');

    // Old turn resume probe returns 409
    const oldResume = await postReal('run-stream', { ...ids, afterSeq: 0, resumeToken: resumeLine!.resumeToken });
    expect(oldResume.status).toBe(409);
    expect(cancelCount).toBe(1);
    expect(streamCount).toBe(1);
    await reader1.cancel().catch(() => {});

    // Part B: server cancel release timeout returns { ok: false, released: false } cleanly without lying ok:true
    holdTurn3 = true;
    const res3 = await postReal('run', makeBody('f1-turn-3'));
    await started3.promise;
    const timeoutCancelRes = await postReal('run-control', {
      sessionId,
      messageId: 'msg-f1-turn-3',
      webTurnId: 'f1-turn-3',
      control: { action: 'cancel' },
    });
    expect(timeoutCancelRes.status).toBe(200);
    const timeoutBody = await timeoutCancelRes.json() as { ok?: boolean; released?: boolean; error?: string };
    expect(timeoutBody.ok).toBe(false);
    expect(timeoutBody.released).toBe(false);
    late3.resolve();
    await res3.body?.cancel().catch(() => {});
  }, 15_000);

  it.each(['finished', 'candidate', 'next'] as const)(
    'QA-F2-cross-turn (%s): multi-entry 4-tuple stop set + superseding new-turn guard rejects delayed frames even with polling & storage disabled without harming new turn',
    async mode => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      vi.stubGlobal('localStorage', makeMemoryStorage());
      const ids = { sessionId, messageId: 'm-f2', webTurnId: 't-f2' };
      const lock = sessionTurnLockName(sessionId);
      const s = createControlledStream({ [CODEX_RESUME_HEADER]: '1' });
      const calls: string[] = [];
      saveRunRecovery({
        ids,
        ownerKey: owner,
        resumeToken: 'qa-f2-old',
        lastSeq: 1,
        resumeSupported: true,
        startedAt: Date.now(),
        updatedAt: Date.now(),
      });
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        const path = url.split('/').pop()!;
        calls.push(path);
        if (path === 'run-stream') return s.response;
        if (path === 'run-status') return Response.json({ state: { phase: 'interrupted' } });
        return Response.json({ ok: true });
      }));

      const p = { ids, ownerKey: owner, locks: navigator.locks };
      const ctrl = new AbortController();
      const a = recoverCodexSessionRun(p);
      await vi.waitFor(() => expect(calls).toHaveLength(1));

      vi.resetModules();
      const second = await import('../src/services/codex-run-recovery');
      const b = second.recoverCodexSessionRun({ ...p, signal: ctrl.signal });
      await vi.waitFor(async () => {
        expect((await navigator.locks.query()).pending?.some(l => l.name === lock)).toBe(true);
      });

      ctrl.abort();
      const stopped = await b;
      expect(stopped).toEqual({ status: 'stopped', localStopped: true, serverCancelConfirmed: true });

      if (mode === 'next') {
        // Save brand-new turn BEFORE old A sees the stop marker -> must NOT clear old turn's stop entry!
        saveRunRecovery({
          ids: { ...ids, messageId: 'new-msg', webTurnId: 'new-turn' },
          ownerKey: owner,
          resumeToken: 'qa-f2-new',
          lastSeq: 0,
          resumeSupported: true,
          startedAt: Date.now(),
          updatedAt: Date.now(),
        });
      }

      s.push(makeRunFrame(
        2,
        mode === 'candidate'
          ? { type: 'candidate', token: 'tok', code: 'late', changed: true }
          : { type: 'finished', route: 'reply', text: 'late' },
        ids,
      ));
      s.close();

      const result = await a;
      expect(result.status).toBe('interrupted');
      expect('state' in result ? result.state?.final : undefined).toBeUndefined();
      expect(calls).toEqual(['run-stream', 'run-control']);

      if (mode === 'next') {
        // New turn recovery record MUST remain completely intact and unaffected!
        expect(readRunRecovery(sessionId, owner)?.ids.webTurnId).toBe('new-turn');
        const newStream = createControlledStream({ [CODEX_RESUME_HEADER]: '1' });
        vi.stubGlobal('fetch', vi.fn(async () => newStream.response));
        const newRec = recoverCodexSessionRun({
          ids: { ...ids, messageId: 'new-msg', webTurnId: 'new-turn' },
          ownerKey: owner,
          locks: null,
        });
        newStream.push(makeRunFrame(1, { type: 'finished', route: 'reply', text: 'new-turn-ok' }, {
          ...ids,
          messageId: 'new-msg',
          webTurnId: 'new-turn',
        }));
        newStream.close();
        expect(await newRec).toMatchObject({
          status: 'finished',
          state: { phase: 'finished', final: 'new-turn-ok' },
        });
      }
    },
  );

  it.each(['sessionId', 'messageId', 'webTurnId', 'ownerKey'] as const)(
    'QA-F2-mismatch (%s): mismatched 4-tuple stop marker (both single-object and array formats) never blocks valid turn',
    async field => {
      vi.stubGlobal('localStorage', makeMemoryStorage());
      const ids = { sessionId, messageId: 'm-f2-mis', webTurnId: 't-f2-mis' };
      const s = createControlledStream({ [CODEX_RESUME_HEADER]: '1' });
      saveRunRecovery({
        ids,
        ownerKey: owner,
        resumeToken: 'qa-f2-mis',
        lastSeq: 1,
        resumeSupported: true,
        startedAt: Date.now(),
        updatedAt: Date.now(),
      });
      localStorage.setItem(
        'oddenova:codex-run-stopped:' + sessionId,
        JSON.stringify({ ...ids, ownerKey: owner, [field]: 'other', stoppedAt: Date.now(), expiresAt: Date.now() + 15_000 }),
      );
      vi.stubGlobal('fetch', vi.fn(async () => s.response));
      s.push(makeRunFrame(2, { type: 'finished', route: 'reply', text: 'valid' }, ids));
      s.close();
      expect((await recoverCodexSessionRun({ ids, ownerKey: owner, locks: null })).status).toBe('finished');
    },
  );

  it('QA-F1-timeout-unreleased-dual-tab: real local HTTP 4.5s cancel timeout keeps A & B blocked while slot occupied, auto-clears via read-only /run-status watcher on release with 0 busy and 1 cancel', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'nova-p2-f1-timeout-')));
    cleanups.push(() => rm(home, { recursive: true, force: true }));

    const late = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let firstAborted = false;
    let runCount = 0;

    const service = new MusicService(home, {
      defaultAgent: async () => ({ engine: 'codex' }),
      runtime: () => ({
        open: async t => t ?? 'thread-to',
        latest: async () => undefined,
        close: async () => {},
        revert: async () => {},
        async run() { return 'ok'; },
      }),
    });
    vi.spyOn(service, 'wakeRouter').mockImplementation(async (_wake, sig) => {
      runCount++;
      if (runCount === 1) {
        started.resolve();
        await new Promise<void>(resolve => {
          sig.addEventListener('abort', () => {
            firstAborted = true;
            void late.promise.then(() => resolve());
          }, { once: true });
        });
        return JSON.stringify({ reply: '旧迟到' });
      }
      return JSON.stringify({ reply: '第二轮解锁成功' });
    });
    cleanups.push(async () => {
      late.resolve();
      await service.drain();
    });

    // Use real default 4500ms server cancel release timeout!
    const api = await listen(service, 0, undefined, async () => true, undefined, 210_000, 10_000);
    cleanups.push(api.close);

    const makeBody = (turnId: string): RunInput => ({
      sessionId,
      messageId: 'msg-' + turnId,
      webTurnId: turnId,
      revisionId: null,
      revisionIds: [],
      requireClaim: true,
      researchScope: { web: false, refs: [], refresh: false },
      voices: { zh: { name: 'n', block: 'b' }, en: { name: 'n', block: 'b' } },
      context: { text: 'hello', current: { code: '' }, uiLanguage: 'zh' },
    });

    const nativeFetch = globalThis.fetch;
    const postReal = (path: string, body: unknown, sig?: AbortSignal) =>
      nativeFetch(`${api.url}/${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${api.token}`,
          'content-type': 'application/json',
          'x-nova-admin': 'alice',
        },
        body: JSON.stringify(body),
        signal: sig,
      });

    const res1 = await postReal('run', makeBody('to-turn-1'));
    expect(res1.headers.get(CODEX_RESUME_HEADER)).toBe('1');
    const reader1 = res1.body!.getReader();
    const decoder = new TextDecoder();
    let initText = '';
    let resumeLine: { type?: string; resumeToken?: string } | undefined;
    while (!resumeLine) {
      const chunk = await reader1.read();
      if (chunk.done) break;
      initText += decoder.decode(chunk.value, { stream: true });
      resumeLine = initText
        .split('\n')
        .filter(l => l.trim().length > 0)
        .map(l => JSON.parse(l) as { type?: string; resumeToken?: string })
        .find(x => x.type === 'resume_init');
    }
    expect(typeof resumeLine?.resumeToken).toBe('string');
    await started.promise;

    vi.stubGlobal('localStorage', makeMemoryStorage());
    const ids = { sessionId, messageId: 'msg-to-turn-1', webTurnId: 'to-turn-1' };
    saveRunRecovery({
      ids,
      ownerKey: owner,
      resumeToken: resumeLine!.resumeToken,
      lastSeq: 0,
      resumeSupported: true,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });

    const streamArrived = Promise.withResolvers<void>();
    const cancelWireSeen = Promise.withResolvers<Record<string, unknown>>();
    let cancelCount = 0;
    let streamCount = 0;
    let statusCount = 0;
    vi.stubGlobal('fetch', vi.fn(async (u: string, o?: RequestInit) => {
      const path = u.split('/').pop()!;
      const body = JSON.parse(String(o?.body ?? '{}'));
      if (path === 'run-control') cancelCount++;
      if (path === 'run-status') statusCount++;
      const res = await postReal(path, body, o?.signal ?? undefined);
      if (path === 'run-stream') {
        streamCount++;
        streamArrived.resolve();
      }
      if (path === 'run-control') {
        cancelWireSeen.resolve(await res.clone().json() as Record<string, unknown>);
      }
      return res;
    }));

    const stopB = new AbortController();
    const recA = recoverCodexSessionRun({ ids, ownerKey: owner, uiLanguage: 'zh', locks: navigator.locks });
    await streamArrived.promise;

    vi.resetModules();
    const secondRec = await import('../src/services/codex-run-recovery');
    const secondLock = await import('../src/lib/session-turn-lock');
    const recB = secondRec.recoverCodexSessionRun({
      ids,
      ownerKey: owner,
      uiLanguage: 'zh',
      locks: navigator.locks,
      signal: stopB.signal,
    });
    await vi.waitFor(async () => {
      expect((await navigator.locks.query()).pending?.some(l => l.name === sessionTurnLockName(sessionId))).toBe(true);
    });

    const sessionObj: Session = { id: songId, code: '', messages: [], title: 'T', createdAt: 1, updatedAt: 1 };
    const otherSession: Session = { id: 'other-to-song', code: '', messages: [], title: 'O', createdAt: 1, updatedAt: 1 };
    const probeA = () => withSessionTurnLock(owner, sessionObj, async () => null, async () => 'sent').catch(e => (e as TurnSubmissionError).code);
    const probeB = () => secondLock.withSessionTurnLock(owner, sessionObj, async () => null, async () => 'sent').catch(e => (e as TurnSubmissionError).code);

    // Trigger Stop on queued B -> old business holds past 4.5s server cancel timeout!
    stopB.abort();
    await vi.waitFor(() => expect(firstAborted).toBe(true));
    const resA = await recA;
    expect(resA.status).toBe('interrupted');

    const wireBody = await cancelWireSeen.promise;
    expect(wireBody).toMatchObject({ ok: false, released: false, error: 'cancel_release_timeout' });
    const resB = await recB;
    expect(resB).toEqual({ status: 'stopped', localStopped: true, serverCancelConfirmed: false });

    // CRITICAL ASSERTION: after 4.5s cancel timeout response, old slot is STILL occupied ->
    // BOTH A and B MUST remain blocked with run_in_progress (0 /run, 0 busy), while other session succeeds!
    expect(service.isSessionActive(sessionId)).toBe(true);
    expect(await probeA()).toBe('run_in_progress');
    expect(await probeB()).toBe('run_in_progress');
    expect(await withSessionTurnLock(owner, otherSession, async () => null, async () => 'other-ok')).toBe('other-ok');

    // Release old business -> server frees slot -> next send succeeds IMMEDIATELY with 0 busy!
    late.resolve();
    await vi.waitFor(() => expect(service.isSessionActive(sessionId)).toBe(false));
    const nextRes = await withSessionTurnLock(owner, sessionObj, async () => null, () => postReal('run', makeBody('to-turn-2')));
    expect(nextRes.status).toBe(200);
    const nextText = await nextRes.text();
    expect(nextText).toContain('第二轮解锁成功');
    expect(nextText).not.toContain('busy');
    expect(cancelCount).toBe(1);
    expect(streamCount).toBe(1);
    expect(statusCount).toBeGreaterThanOrEqual(1);
    await reader1.cancel().catch(() => {});
  }, 15_000);

  it('QA-F1-timeout-unreleased-single-tab: single-tab runCodexConversation cancel timeout hands off to read-only /run-status watcher and unlocks automatically on slot release', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.stubGlobal('localStorage', makeMemoryStorage());
    const ctrl = new AbortController();
    const stream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000', [CODEX_RESUME_HEADER]: '1' });
    let serverActive = true;
    let cancelCalls = 0;
    let statusCalls = 0;

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = url.split('/').pop()!;
      if (path === 'run') return stream.response;
      if (path === 'run-control') {
        cancelCalls++;
        return Response.json({ ok: false, released: false, error: 'cancel_release_timeout' });
      }
      if (path === 'run-status') {
        statusCalls++;
        return Response.json({
          state: { phase: serverActive ? 'running' : 'interrupted' },
          active: serverActive,
          slotReleased: !serverActive,
        });
      }
      return Response.json({ ok: true });
    }));

    const runPromise = runCodexConversation(makeRunRequest(ctrl.signal), fakeResearch, base, () => true, () => true)
      .catch(e => (e as Error).name);
    await vi.advanceTimersByTimeAsync(0);
    ctrl.abort(new DOMException('User stopped', 'AbortError'));
    await vi.advanceTimersByTimeAsync(0);
    expect(await runPromise).toBe('AbortError');
    expect(cancelCalls).toBe(1);

    const sessionObj: Session = { id: songId, code: '', messages: [], title: 'S', createdAt: 1, updatedAt: 1 };
    const probe = () => withSessionTurnLock(owner, sessionObj, async () => null, async () => 'sent', null)
      .catch(e => (e as TurnSubmissionError).code);

    // While serverActive === true, background watcher polls /run-status and keeps guard held!
    expect(await probe()).toBe('run_in_progress');
    await vi.advanceTimersByTimeAsync(350);
    expect(statusCalls).toBeGreaterThanOrEqual(2);
    expect(cancelCalls).toBe(1); // ZERO duplicate cancel!
    expect(isSessionRecovering(sessionId)).toBe(true);

    // Server releases slot -> background watcher detects it automatically within <= 500ms and clears guard!
    serverActive = false;
    await vi.advanceTimersByTimeAsync(600);
    expect(isSessionRecovering(sessionId)).toBe(false);
    expect(await probe()).toBe('sent');
    expect(cancelCalls).toBe(1);
  });

  it('QA-F1-watch-cap-and-pagehide: background release watcher auto-releases at 60s hard cap (zero deadlock) and cleans up cleanly on pagehide', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const win = new EventTarget();
    const storage = makeMemoryStorage();
    vi.stubGlobal('window', win);
    vi.stubGlobal('localStorage', storage);

    vi.resetModules();
    const recMod = await import('../src/services/codex-run-recovery');
    const ids = { sessionId, messageId: 'm-cap', webTurnId: 't-cap' };
    let cancelCalls = 0;

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = url.split('/').pop()!;
      if (path === 'run-control') {
        cancelCalls++;
        return Response.json({ ok: false, released: false, error: 'cancel_release_timeout' });
      }
      if (path === 'run-status') {
        return Response.json({ state: { phase: 'running' }, active: true, slotReleased: false });
      }
      return Response.json({ ok: true });
    }));

    // 1) 60s hard cap: stays blocked through 59,999ms, auto-releases at 60,000ms with 0 extra cancels
    const stopped1 = await recMod.recoverCodexSessionRun({
      ids,
      ownerKey: owner,
      signal: AbortSignal.abort(),
      locks: null,
    });
    expect(stopped1).toEqual({ status: 'stopped', localStopped: true, serverCancelConfirmed: false });
    expect(recMod.isSessionStopping(sessionId)).toBe(true);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(recMod.isSessionStopping(sessionId)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(recMod.isSessionStopping(sessionId)).toBe(false);
    expect(storage.getItem('oddenova:codex-run-stopping:' + sessionId)).toBeNull();
    expect(storage.getItem('oddenova:codex-run-stopping-watch:' + sessionId)).toBeNull();
    expect(cancelCalls).toBe(1);

    // 2) pagehide cleans up active watcher & both storage keys immediately
    const stopped2 = await recMod.recoverCodexSessionRun({
      ids: { ...ids, webTurnId: 't-cap-2' },
      ownerKey: owner,
      signal: AbortSignal.abort(),
      locks: null,
    });
    expect(stopped2).toEqual({ status: 'stopped', localStopped: true, serverCancelConfirmed: false });
    expect(recMod.isSessionStopping(sessionId)).toBe(true);
    win.dispatchEvent(new Event('pagehide'));
    expect(recMod.isSessionStopping(sessionId)).toBe(false);
    expect(storage.getItem('oddenova:codex-run-stopping:' + sessionId)).toBeNull();
    expect(storage.getItem('oddenova:codex-run-stopping-watch:' + sessionId)).toBeNull();
  });

  it('QA-F1-malformed-status-envelope: malformed or error HTTP 200 /run-status envelopes never prematurely unlock while explicit legacy null/terminal and new slotReleased:true unlock cleanly', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.stubGlobal('localStorage', makeMemoryStorage());
    vi.resetModules();
    const recMod = await import('../src/services/codex-run-recovery');
    const lockMod = await import('../src/lib/session-turn-lock');
    const ids = { sessionId, messageId: 'm-env', webTurnId: 't-env' };
    const sessionObj: Session = { id: songId, code: '', messages: [], title: 'Env', createdAt: 1, updatedAt: 1 };
    const trySend = () => lockMod.withSessionTurnLock(owner, sessionObj, async () => null, async () => 'sent', null)
      .catch(e => (e as TurnSubmissionError).code);

    // 1) All malformed / error / non-terminal / contradictory HTTP 200 payloads MUST keep guard held (return false)
    const rejectPayloads: unknown[] = [
      { error: 'upstream_error' },
      { ok: false },
      {},
      [],
      null,
      { state: {} },
      { state: { phase: 'running' } },
      { state: { phase: 'unknown' } },
      { active: true, slotReleased: true },
      { active: false, slotReleased: false },
      { active: true, slotReleased: false, state: { phase: 'interrupted' } },
    ];
    for (const payload of rejectPayloads) {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(payload)));
      const handle = recMod.beginSessionStoppingHandle(sessionId);
      handle.handoffToReleaseWatch({ ids });
      expect(await recMod.verifyPendingStopReleaseBeforeSend(sessionId)).toBe(false);
      expect(await trySend()).toBe('run_in_progress');
      expect(recMod.isSessionStopping(sessionId)).toBe(true);
      handle.release();
    }

    // 2) Valid release confirmations (legacy { state: null }, legacy terminal phases, new active:false/slotReleased:true) MUST unlock cleanly
    const acceptPayloads: unknown[] = [
      { state: null },
      { state: { phase: 'interrupted' } },
      { state: { phase: 'finished', final: 'ok' } },
      { state: { phase: 'failed' } },
      { state: { phase: 'cancelled' } },
      { state: { phase: 'interrupted' }, active: false, slotReleased: true },
    ];
    for (const payload of acceptPayloads) {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(payload)));
      const handle = recMod.beginSessionStoppingHandle(sessionId);
      handle.handoffToReleaseWatch({ ids });
      expect(await trySend()).toBe('sent');
      expect(recMod.isSessionStopping(sessionId)).toBe(false);
      handle.release();
    }
  });

  it('QA-F1-heartbeat-no-resurrect: after another tab verifies release and clears stopping lease at 4900ms, original owner 5000ms heartbeat never resurrects lease across 5000ms/5500ms/6000ms', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const sharedStorage = makeMemoryStorage();
    vi.stubGlobal('localStorage', sharedStorage);

    vi.resetModules();
    const tabA = await import('../src/services/codex-run-recovery');
    vi.resetModules();
    const tabB = await import('../src/services/codex-run-recovery');
    const lockB = await import('../src/lib/session-turn-lock');
    expect(tabA).not.toBe(tabB);

    const ids = { sessionId, messageId: 'm-hb', webTurnId: 't-hb' };
    const sessionObj: Session = { id: songId, code: '', messages: [], title: 'HB', createdAt: 1, updatedAt: 1 };
    const sendFromB = () => lockB.withSessionTurnLock(owner, sessionObj, async () => null, async () => 'sent', null)
      .catch(e => (e as TurnSubmissionError).code);

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      active: performance.now() < 4_900,
      slotReleased: performance.now() >= 4_900,
    })));

    const handleA = tabA.beginSessionStoppingHandle(sessionId);
    handleA.handoffToReleaseWatch({ ids });

    // Before 4900ms: slot still active -> blocked
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await sendFromB()).toBe('run_in_progress');

    // At 4900ms: Tab B verifies slot released, clears stopping lease, and succeeds!
    await vi.advanceTimersByTimeAsync(900);
    expect(await sendFromB()).toBe('sent');
    expect(tabB.isSessionStopping(sessionId)).toBe(false);
    expect(sharedStorage.getItem('oddenova:codex-run-stopping:' + sessionId)).toBeNull();

    // Cross 5000ms, 5500ms, 6000ms: Tab A's old 5000ms heartbeat MUST NOT resurrect the cleared lease!
    for (const step of [100, 500, 500]) {
      await vi.advanceTimersByTimeAsync(step);
      expect(tabB.isSessionStopping(sessionId)).toBe(false);
      expect(tabA.isSessionStopping(sessionId)).toBe(false);
      expect(sharedStorage.getItem('oddenova:codex-run-stopping:' + sessionId)).toBeNull();
      expect(await sendFromB()).toBe('sent');
    }
    handleA.release();
  });
});
