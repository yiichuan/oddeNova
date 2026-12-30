import { channel } from 'node:diagnostics_channel';
import { RunDiagnostics } from '../server/codex/diagnostics';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Sandbox } from '@vercel/sandbox';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { MusicService } from '../server/codex/service';
import { NativeRouter } from '../server/codex/native-router';
import { listen } from '../server/codex/http';
import { codexProxy } from '../server/codex-proxy';
import gateway from '../server/codex-gateway';
import { runAgentTurn, type AgentTurnDeps } from '../src/hooks/useAgentRunner';
import type { Session } from '../src/hooks/useSessions';
import { hummingAttachment, hummingRecording } from '../src/lib/__tests__/fixtures/humming';
import { sample, scenarios } from './fixtures/codex-round';
import type { RunControl, RunFrame, RunInput, RunState } from '../shared/codex-run';
import { stageCodexRollback } from '../src/services/codex-rollback';
import { assistRun } from '../src/services/codex-assistance';
import { serviceRunEnabled } from '../src/lib/codex-mode';
import { withSessionTurnLock } from '../src/lib/session-turn-lock';

const target = vi.hoisted(() => ({ cloud: false }));
vi.mock('../src/lib/codex-mode', async importOriginal => ({
  ...await importOriginal<typeof import('../src/lib/codex-mode')>(), get cloudCodex() { return target.cloud; },
}));
vi.mock('../src/services/auth-service', () => ({ getAccessToken: async (uid: string) => uid === 'alice' ? 'test' : null }));
vi.mock('../server/model-console', () => ({ admin: async () => ({ id: 'alice' }) }));
vi.mock('../src/services/humming-reader', () => ({ readHummingTake: async () => hummingAttachment() }));
vi.mock('../src/services/strudel', () => ({ soundingEvents: async () => ({}) }));
vi.mock('../src/lib/image-attachments', () => ({ imageUrl: async () => 'fixture:missing-image' }));
vi.mock('../src/services/image-understanding', () => ({ describeImages: async () => ({ missing: 0, observation: 'test reading' }) }));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const owner = 'user:alice';
const song = '33d3c829-df40-436d-a00c-af1da5180d6f';
const sessionId = JSON.stringify([owner, song]);
const preference = 'oddenova:codex-run:' + sessionId;
const fresh = () => new AbortController().signal;
const realFetch = globalThis.fetch;
const voice = { name: 'test', block: 'test' };
function runInput(id = 'web', text = scenarios[3].text): RunInput {
  return { sessionId, messageId: 'msg-' + id, webTurnId: id, revisionId: sample.current.revisionId,
    revisionIds: [sample.current.revisionId], voices: { zh: voice, en: voice },
    context: { text, current: sample.current, previous: sample.previous, uiLanguage: 'zh' },
    researchScope: { web: false, refresh: false, refs: [] } };
}

type Settings = {
  cloud?: boolean; deepSeek?: boolean; legacy?: boolean; failPlayback?: boolean; saveUnknown?: boolean; drop?: string;
  afterClaim?: () => Promise<void>;
  relayMs?: number; graceMs?: number; reject?: number; accepted?: boolean; afterExpiry?: () => Promise<void>; deliveryFailure?: boolean; timeout?: number; pauseProgress?: boolean; read?: 'piece' | 'image' | 'web' | 'take' | 'report';
  edit?: () => string; beforeCandidate?: () => void; onConfirm?: () => void; beforeWrite?: () => void; onDecision?: () => void; onDelivery?: () => void;
  injectLegacyLanguageFrame?: boolean; dirtyDelivery?: boolean; dirtyRecoveredFinal?: boolean;
};

// The external models and the Sandbox allocation are the only remote dependencies.
// Exercise Studio, auth boundaries, HTTP proxies, real relay process, service,
// Router validation, Git workspace, candidate and receipt protocols together.
async function harness(settings: Settings = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'nova-round-')));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const keys = new Map<string, string>();
  if (!settings.legacy) keys.set(preference, '1');
  vi.stubGlobal('localStorage', keysStorage(keys));
  vi.stubGlobal('window', { location: { search: '', hostname: '127.0.0.1' } });
  target.cloud = !!settings.cloud;
  const phases: string[] = [], tools: string[] = [], routes: string[] = [], native: string[] = [];
  const requests: RunInput[] = [], controls: RunControl[] = [], deliveries: Record<string, unknown>[] = [];
  const timings: Record<string, number> = {};
  const started = performance.now();
  const mark = (name: string) => { timings[name] ??= Math.round(performance.now() - started); };
  let sequence = 0;
  const agent = settings.deepSeek ? { engine: 'codex' as const, provider: 'deepseek' as const, model: 'deepseek-v4-pro' as const }
    : { engine: 'codex' as const };
  const service = new MusicService(home, {
    defaultAgent: async () => agent,
    acceptTimeout: settings.timeout ?? 5000, deepSeekKey: 'fixture', validate: async () => { if (settings.drop === 'validation') throw Error('secret-validation'); },
    runtime: cwd => ({
      open: async thread => thread ?? 'thread', latest: async () => native.at(-1),
      close: async () => {}, revert: async id => { native.splice(native.indexOf(id)); },
      async run(text, signal, start, emit, media, diagnostics) {
        if (settings.drop === 'validation') {
          emit({ type: 'activity', kind: 'samples resolve', stage: 'completed', error: 'secret-tool', id: 'secret-id' });
          diagnostics?.cli(true, 'failed', { httpConnectionFailed: { detail: 'secret-provider' } });
          diagnostics?.cli(false, 'completed');
        }
        expect(JSON.parse(media!.sessionBrief!).userRequest).toBe(text);
        expect(signal.aborted).toBe(false);
        if (settings.deepSeek) {
          expect(media?.recordings).toEqual([]);
          expect(media?.images).toEqual([]);
          expect(JSON.parse(media!.sessionBrief!)).toHaveProperty(settings.read === 'image' ? 'imageReadings' : 'hummingReadings');
        }
        phases.push('compose');
        const id = 'native-' + ++sequence;
        native.push(id);
        await start(id);
        if (text !== scenarios[4].text) {
          tools.push('write');
          const edit = settings.edit?.() ?? sample.edit;
          await writeFile(join(cwd, 'music.strudel'), edit);
          emit({ type: 'draft', code: edit });
        }
        if (settings.pauseProgress) await vi.waitFor(() => expect(phases).toContain('progress'));
        if (settings.relayMs) await vi.waitFor(() => expect(routes).toContain('run-stream'));
        await settings.beforeCandidate?.();
        return 'test note';
      },
    }),
  });
  const router = new NativeRouter(async () => agent, async (_, wake, signal, delta, key) => {
    expect(key).toBe('fixture');
    phases.push(wake.phase);
    const payload = JSON.parse(wake.input);
    const query = JSON.parse(payload.messages.at(-1).content);
    if (wake.phase === 'decision') {
      expect(payload.functions.some((item: {name: string}) => item.name === 'webSearch')).toBe(false);
      if (settings.read) {
        const [tool, args] = settings.read === 'take' || settings.read === 'report' ? ['readHumming', { takes: [1] }] as const :
          settings.read === 'piece' ? ['pieceOverview', {}] as const :
          settings.read === 'web' ? ['readWebPage', { url: 'https://example.org/blocked' }] as const :
          ['readImage', { focus: 'test', images: [1] }] as const;
        tools.push(tool);
        if (settings.read === 'web') {
          expect(payload.functions.some((fn: { name: string }) => fn.name === tool)).toBe(false);
          await expect(wake.read!(tool, args, signal)).rejects.toThrow('invalid_read');
        } else {
          const read = await wake.read!(tool, args, signal);
          expect(read.success).toBe(true);
          if (tool === 'readHumming') expect((await wake.read!(tool, args, signal)).text).toBe(read.text);
        }
      }
      settings.onDecision?.();
      const base = scenarios.find(s => query.message.startsWith(s.text))!.decision;
      return JSON.stringify(base);
    }
    if (wake.phase === 'progress') {
      if (settings.pauseProgress) { await once(signal, 'abort'); signal.throwIfAborted(); }
      return '[]';
    }
    deliveries.push(query.sessionResult);
    if (settings.deliveryFailure) throw Error('no delivery');
    if (settings.onDelivery) {
      settings.onDelivery();
      return 'late answer\n[[options]]\n- stale suggestion\n- stale option';
    }
    if (settings.dirtyDelivery) {
      for (const chunk of ['reply', 'Language: zh\n', '烟雨', '江南']) delta(chunk);
      return 'replyLanguage: zh\n烟雨江南';
    }
    return 'answer ' + (query.sessionResult.playback ?? 'read-only');
  });
  vi.spyOn(service, 'wakeRouter').mockImplementation((wake, signal, delta, key) => router.wake(wake, signal, delta, key ?? 'fixture'));
  cleanups.push(async () => { await router.drain(); await service.drain(); });
  const api = await listen(service, 0, undefined, async () => true,
    { root: home, latest: () => undefined, settings: async () => { throw Error('unused'); } }, settings.relayMs, undefined, settings.graceMs);
  cleanups.push(api.close);
  if (settings.cloud) {
    vi.stubEnv('CODEX_SANDBOX_SNAPSHOT', 'fixture');
    vi.stubEnv('DEEPSEEK_API_KEY', 'fixture');
    await writeFile(join(home, '.nova-endpoint'), JSON.stringify(api));
    vi.spyOn(Sandbox, 'get').mockResolvedValue({
      runCommand({ cmd, args, stdin }: { cmd: string; args: string[]; stdin: NodeJS.ReadableStream }) {
        if (cmd === 'flock') return {};
        const child = spawn(process.execPath, args, { env: { HOME: home } });
        const exit = new Promise(resolve => child.once('exit', resolve));
        stdin.pipe(child.stdin);
        return { async *logs() { for await (const chunk of child.stdout) yield { stream: 'stdout', data: String(chunk) }; },
          wait: async () => ({ exitCode: await exit }), kill: async () => child.kill() };
      },
    } as unknown as Awaited<ReturnType<typeof Sandbox.get>>);
  }
  const proxy = codexProxy(async () => api, undefined, async req => req.headers.authorization === 'Bearer test' ? 'alice' : undefined);
  const server = createServer(async (req, res) => {
    if (!settings.cloud) return proxy(req, res, () => res.writeHead(404).end());
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const codex = new URL(req.url!, 'http://localhost').searchParams.get('codex');
    const request = Object.assign(req, { query: { codex }, body: JSON.parse(raw) });
    const response = Object.assign(res, { status(code: number) { res.statusCode = code; return this; } });
    await gateway(request as unknown as VercelRequest, response as unknown as VercelResponse);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(async () => { server.close(); server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + (server.address() as {port: number}).port;
  const streamCut = new AbortController();
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    if (path === 'fixture:missing-image') return new Response(null, { status: 404 });
    if (!path.startsWith('/api/')) throw Error('unexpected outbound request');
    const route = path.split(/[=/]/).at(-1)!;
    const body = JSON.parse(String(options.body));
    routes.push(route);
    if (route === 'run') requests.push(body);
    if (route === 'run' && settings.drop === 'second-start' && requests.length === 2) {
      await once(options.signal!, 'abort');
      options.signal!.throwIfAborted();
    }
    if (body.control) controls.push(body.control);
    if (route === 'accept' || body.control?.action === 'confirm') mark('candidate');
    if (settings.reject && route === 'run') return Response.json({
      error: settings.reject === 401 ? 'chatgpt_required' : 'codex_unavailable',
    }, { status: settings.reject });
    if (settings.accepted && route === 'run-status') return Response.json({ state: {
      phase: 'interrupted', accepted: { changed: true, revisionId: 'r', nativeId: 'seen' },
    } });
    if (settings.dirtyRecoveredFinal && route === 'run-status') return Response.json({ state: {
      phase: 'finished', route: 'reply', final: 'replyLanguage: zh\n恢复后的干净回复',
    } });
    if (body.control?.action === 'confirm' && (settings.drop === 'uplink' || settings.drop === 'all-uploads')) {
      if (settings.drop === 'uplink') settings.drop = undefined;
      throw Error('simulated lost upload');
    }
    if (settings.afterClaim && route === 'run') options.signal = streamCut.signal;
    const response = await realFetch(origin + path, { ...options, headers: { ...options.headers, origin } });
    if (route === 'run' && settings.drop === 'hold-second' && requests.length === 2) {
      if (!options.signal!.aborted) await once(options.signal!, 'abort');
      options.signal!.throwIfAborted();
    }
    if (route === 'run' && settings.injectLegacyLanguageFrame) {
      const stream = await response.text();
      const parsed = stream.split('\n').filter(Boolean).map(line => JSON.parse(line) as RunFrame | { type: string });
      const controls = parsed.filter(item => !('seq' in item));
      const lines = parsed.filter((item): item is RunFrame => 'seq' in item);
      const first = lines[0];
      const injected: RunFrame[] = [
        { ...first, seq: 1, event: { type: 'language', language: 'zh' } },
        ...lines.map((frame, index) => ({ ...frame, seq: index + 2 })),
      ];
      return new Response([...controls, ...injected].map(frame => JSON.stringify(frame)).join('\n') + '\n', { headers: response.headers });
    }
    if (route === 'run' && settings.drop === 'inspection-final') {
      const stream = await response.text();
      expect(stream).toContain('"type":"finished"');
      return new Response(stream.split('\n').filter(line => !line.includes('"type":"finished"')).join('\n'));
    }
    if (route === 'run' && (settings.drop === 'apply' || settings.drop === 'late-apply')) {
      // Drop the stream only after the native journal has committed. No apply
      // lease reaches Studio, even though a status request can see acceptance.
      const body = response.body!.pipeThrough(new TextDecoderStream())
        .pipeThrough(new TransformStream<string, string>({
          async transform(chunk, out) {
            if (chunk.includes('"type":"apply"')) {
              if (settings.drop === 'apply') return out.terminate();
              await vi.waitFor(async () => expect((await service.runStatus(requests[0]))?.phase).toBe('finished'));
              await settings.afterExpiry?.();
            }
            out.enqueue(chunk);
          },
        })).pipeThrough(new TextEncoderStream());
      const dropHeaders = new Headers(response.headers);
      if (settings.drop === 'apply') dropHeaders.delete('x-codex-resume');
      return new Response(body, { headers: dropHeaders });
    }
    if (settings.afterClaim && body.control?.action === 'claim') {
      const buffered = await response.text();
      streamCut.abort();
      await settings.afterClaim();
      return new Response(buffered);
    }
    if (settings.drop === 'late-claim' && body.control?.action === 'claim')
      await vi.waitFor(async () => expect((await service.runStatus(requests[0]))?.phase).toBe('finished'));
    if (body.control?.action === 'confirm') settings.onConfirm?.();
    if (settings.drop && settings.drop === body.control?.action) {
      settings.drop = undefined;
      await response.text();
      throw Error('simulated lost HTTP response');
    }
    return response;
  });
  return { service, native, phases, tools, deliveries, requests, controls, routes, timings, keys, mark };
}

function keysStorage(keys: Map<string, string>) {
  return { getItem: (key: string) => keys.get(key) ?? null, setItem: (k: string, v: string) => keys.set(k, v),
    removeItem: (key: string) => keys.delete(key) };
}

async function studio(settings: Settings, scenario = scenarios[3]) {
  const h = await harness(settings);
  const controller = new AbortController();
  const session: Session = { id: song, title: 'test', code: sample.current.code, messages: [], createdAt: 0, updatedAt: 0,
    revisions: [{ id: sample.current.revisionId, beforeCode: sample.previous.code, afterCode: sample.current.code,
      playbackStatus: 'not_attempted', createdAt: 0 }] };
  let editor: string = session.code;
  let current = true, active = true;
  const commit = vi.fn<AgentTurnDeps['router']['commit']>(async (task, canCommit) => {
    settings.beforeWrite?.();
    if (!canCommit()) return null;
    const id = 'rev-' + task.ref.turnId;
    session.revisions!.push({ id, beforeCode: task.beforeCode, afterCode: task.code, playbackStatus: 'not_attempted', createdAt: 0 });
    session.code = task.code;
    session.messages.push({ id: 'reply-' + task.ref.turnId, role: 'assistant', code: task.code, revisionId: id, content: task.summary, timestamp: 1 });
    return id;
  });
  const run = vi.fn<AgentTurnDeps['router']['run']>(async request => (await import('../src/services/llm')).runConversationTurn(request));
  const progress = vi.fn((event: { kind: string }) => {
    if (event.kind === 'router_progress' || event.kind === 'code_draft') h.mark('progress');
  });
  const deps: AgentTurnDeps = {
    codex: true, analyticsOwnerKey: owner, liveSession: () => session,
    router: { snapshot: () => session, getLiveEditorCode: () => editor, run, commit,
      updateReceipt: vi.fn(), setEditorCode: vi.fn(code => { editor = code; }), verifyCodexRevision: async () => !settings.saveUnknown,
      flushLocalWrites: async () => {} },
    play: vi.fn(async () => { h.mark('play'); return !settings.failPlayback; }),
    engineStatus: () => 'ready', getCurrentId: () => song, isCurrentSession: () => current,
    isCurrentController: () => active, makeProgressHandler: () => progress, beginLoading: vi.fn(() => controller),
    endLoading: vi.fn(), checkpointSession: async () => {}, snapshotHistory: () => [],
    finalizeLastAssistantMessage: vi.fn(), setCommitSuggestions: vi.fn(), resetSuggestions: vi.fn(),
    acceptTurn: async (text, _, { turnId }) => {
      session.localTurnId = turnId;
      const id = session.messages.filter(m => m.role === 'user').length > 1 ? 'third' : session.messages.length ? 'next' : 'm';
      session.messages.push({ id, role: 'user', content: text, timestamp: 0 });
      return { id, isFirstUserMessage: id === 'm' };
    },
    getModelConfig: () => ({ provider: 'openai', model: 'fixture' }), trackAgentTurnStarted: vi.fn(), trackAgentTurnFinished: vi.fn(),
  };
  const changes = { edit: () => { editor = 'manual'; }, switch: () => { current = false; },
    account: () => { active = false; }, cancel: () => controller.abort(),
    revision: () => { session.revisions![0].id = 'different'; } };
  const title = vi.fn();
  const execute = (next = scenario) => runAgentTurn({ text: next.text, entryPoint: 'text', includeHistory: true, onFirstTurnCompleted: title,
    ...(settings.read === 'take' && { humming: hummingRecording() }),
    ...(settings.read === 'report' && { humming: hummingAttachment() }),
    ...(settings.read === 'image' && { images: [{ id: 'image', name: 'test', width: 10, height: 10, mimeType: 'image/jpeg', size: 1, path: 'alice/image' }] }),
  }, deps);
  return { ...h, deps, run, session, changes, execute, progress, title };
}

describe('Codex service-owned rounds', () => {
  it('correlates CLI, picker and service failure without publishing request or error content', async () => {
    const events = channel('oddenova.codex.run');
    const rows: Record<string, unknown>[] = [];
    const receive = (row: unknown) => rows.push(row as Record<string, unknown>);
    events.subscribe(receive);
    try {
      const h = await studio({ drop: 'validation' });
      expect(await h.execute()).toBe('failed');
      expect(h.deps.router.commit).not.toHaveBeenCalled();
      expect(new Set(rows.map(row => row.trace)).size).toBe(1);
      expect(rows[0].trace).toMatch(/^[a-f0-9-]{36}$/);
      expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ source: 'picker', outcome: 'failed' }),
        expect.objectContaining({ source: 'child', outcome: 'failed', reason: 'httpConnectionFailed' }),
        expect.objectContaining({ source: 'cli', outcome: 'completed' }),
        expect.objectContaining({ source: 'service', stage: 'validation', outcome: 'failed', reason: 'unknown' }),
      ]));
      const other = RunDiagnostics.begin()!;
      other.cli(false, 'secret-status', 'secret-info');
      expect(rows.at(-1)).toMatchObject({ outcome: 'unknown', reason: 'unknown' });
      expect(rows.at(-1)?.trace).not.toBe(rows[0].trace);
      for (const [signal, error, reason] of [
        [AbortSignal.abort(), Error('secret'), 'cancelled'],
        [AbortSignal.abort(new DOMException('secret', 'TimeoutError')), undefined, 'timeout'],
        [fresh(), Error('Codex RPC 超时 secret'), 'rpc_timeout'],
        [fresh(), Error('usage_limit_exceeded'), 'quota'],
      ] as const) {
        other.finish(signal, error, true);
        expect(rows.at(-1)?.reason).toBe(reason);
      }
      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual(['durationMs', 'elapsedMs', 'outcome', 'reason', 'source', 'stage', 'trace']);
        expect(row.elapsedMs).toBeGreaterThanOrEqual(0);
        expect(row.durationMs).toBeGreaterThanOrEqual(0);
      }
      expect(JSON.stringify(rows)).not.toMatch(/secret|alice|降低音量/);
      expect(JSON.stringify(rows)).not.toContain(h.requests[0].webTurnId);
    } finally { events.unsubscribe(receive); }
  }, 15000);

  it.each(scenarios)('routes $text through Studio once', async scenario => {
    const h = await studio({}, scenario);
    await h.execute();
    expect(h.run).not.toHaveBeenCalled();
    expect(h.routes.filter(r => r === 'run')).toHaveLength(1);
    expect(h.routes).not.toContain('router');
    expect(h.routes).not.toContain('turn');
    expect(h.phases.filter(p => p !== 'progress')).toEqual(scenario.compose ? ['decision', 'compose', 'delivery'] : ['decision', 'delivery']);
    const changed = scenario.text === scenarios[3].text;
    expect(h.deps.router.commit).toHaveBeenCalledTimes(+changed);
    expect(h.deps.play).toHaveBeenCalledTimes(+changed);
    expect(h.session.revisions).toHaveLength(1 + Number(changed));
    if (scenario.compose) expect(h.deliveries[0]).toMatchObject(changed ? { status: 'saved', playback: 'played' } : { status: 'no_change' });
    else expect(h.deliveries[0]).toMatchObject({ scoreChanged: false });
    if (scenario.text === '比较两版') expect(h.deliveries[0].previous).toMatchObject({ source: sample.previous.code });
  });

  it('recovers a lost inspection final without a second decision or a composition', async () => {
    const h = await studio({ drop: 'inspection-final' }, scenarios[2]);
    await h.execute();
    expect(h.routes).toEqual(['run', 'run-status']);
    expect(h.deps.trackAgentTurnFinished).toHaveBeenCalledWith(expect.objectContaining({ termination_reason: 'session_inspection' }));
    expect(h.phases.filter(p => p !== 'progress')).toEqual(['decision', 'delivery']);
    expect(h.deps.play).not.toHaveBeenCalled();
    expect(h.deps.router.commit).not.toHaveBeenCalled();
  });

  it.each([false, true])('checks playback failure after a lost confirmation response (cloud=%s)', async cloud => {
    const h = await studio({ cloud, failPlayback: true, drop: 'confirm' });
    await h.execute();
    expect(h.routes).toContain('run-status');
    expect(h.deps.router.commit).toHaveBeenCalledOnce();
    expect(h.deps.play).toHaveBeenCalledOnce();
    expect(h.controls.filter(c => c.action === 'confirm')).toHaveLength(1);
    expect(h.deliveries[0]).toMatchObject({ status: 'saved', playback: 'failed' });
    expect((await h.service.runStatus(h.requests[0]))?.receipt).toMatchObject({ status: 'saved', playback: 'failed' });
    expect(h.native).toHaveLength(1);
  });

  it.each([false, true])('queries a disconnected accepted turn without writing or replaying it (cloud=%s)', async cloud => {
    const h = await studio({ cloud, drop: 'apply' });
    await h.execute();
    expect(h.routes).toContain('run-status');
    expect((await h.service.runStatus(h.requests[0]))?.accepted).toMatchObject({ changed: true });
    expect(h.deps.router.commit).not.toHaveBeenCalled();
    expect(h.deps.play).not.toHaveBeenCalled();
    expect(h.requests).toHaveLength(1);
    expect(h.native).toHaveLength(1);
  });

  it('does not publish a late answer, suggestions, or title after the turn is replaced during delivery', async () => {
    const settings: Settings = {};
    const h = await studio(settings);
    settings.onDelivery = h.changes.account;
    await h.execute();
    expect(h.title).not.toHaveBeenCalled();
    expect(h.deps.setCommitSuggestions).not.toHaveBeenCalled();
    expect(h.deps.router.updateReceipt).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(h.deps.router.updateReceipt).mock.calls)).not.toContain('late answer');
    expect(h.deps.play).toHaveBeenCalledOnce();
  });

  it('names the first Codex service turn upon completion with uiLanguage, skips later turns, and suppresses naming when replaced', async () => {
    const h = await studio({});
    await h.execute();
    expect(h.deps.beginLoading).toHaveBeenCalledWith(song, expect.any(String), 'submitting');
    expect(h.title).toHaveBeenCalledOnce();
    expect(h.title).toHaveBeenCalledWith(expect.objectContaining({
      messageId: 'm',
      turnId: expect.any(String),
      firstReply: 'answer played',
      uiLanguage: 'en',
    }));
    // A second turn in the same session must not re-trigger first-message naming.
    await h.execute(scenarios[0]);
    expect(h.title).toHaveBeenCalledOnce();

    // If the turn is replaced during decision, title naming must not fire.
    const replacedSettings: Settings = {};
    const replaced = await studio(replacedSettings);
    replacedSettings.onDecision = replaced.changes.account;
    await replaced.execute();
    expect(replaced.title).not.toHaveBeenCalled();
  });

  it.each([scenarios[0], scenarios[2], scenarios[4]])('keeps the cloud $text branch free of writes and playback', async scenario => {
    const h = await studio({ cloud: true }, scenario);
    await h.execute();
    expect(h.requests).toHaveLength(1);
    expect(h.routes).not.toContain('router');
    expect(h.phases.filter(p => p !== 'progress')).toEqual(scenario.compose
      ? ['decision', 'compose', 'delivery'] : ['decision', 'delivery']);
    expect(h.deps.router.commit).not.toHaveBeenCalled();
    expect(h.deps.play).not.toHaveBeenCalled();
  });

  it('does not replay or regenerate when delivery fails or the receipt reply is lost', async () => {
    const h = await studio({ deliveryFailure: true, drop: 'receipt' });
    await h.execute();
    expect(h.routes).toContain('run-status');
    expect(h.deps.play).toHaveBeenCalledOnce();
    expect(h.phases.filter(p => p === 'compose')).toHaveLength(1);
    const finalState = await h.service.runStatus(h.requests[0]);
    expect(finalState?.phase).toBe('finished');
    expect(finalState?.finalSystemNotice).toBe('agentRevisionSaved');
    expect(vi.mocked(h.deps.router.updateReceipt).mock.calls.at(-1)?.[4]).toMatchObject({
      systemNotice: 'agentRevisionSaved',
    });
  });

  it('discards a hung progress call before delivery without holding up play', async () => {
    const h = await studio({ pauseProgress: true });
    await h.execute();
    expect(h.phases).toContain('progress');
    expect(h.deliveries[0]).toMatchObject({ status: 'saved', playback: 'played' });
  });

  it.each([false, true])('retries only a lost confirmation upload (cloud=%s)', async cloud => {
    const h = await studio({ cloud, timeout: cloud ? 1800 : 500, drop: 'uplink' });
    await h.execute();
    const confirms = h.controls.filter(c => c.action === 'confirm');
    expect(confirms).toEqual([expect.anything(), confirms[0]]);
    expect(h.requests).toHaveLength(1);
    expect(h.native).toHaveLength(1);
    expect(h.deps.router.commit).toHaveBeenCalledOnce();
    expect(h.deps.play).toHaveBeenCalledOnce();
    expect(h.deliveries).toHaveLength(1);
  });

  it('bounds repeated confirmation upload failures and releases the writer', async () => {
    const h = await studio({ drop: 'all-uploads' });
    await h.execute();
    expect(h.controls.filter(c => c.action === 'confirm')).toHaveLength(2);
    expect(h.controls.filter(c => c.action === 'cancel')).toHaveLength(1);
    expect(h.phases.filter(p => p === 'compose')).toHaveLength(1);
    expect(h.deps.play).not.toHaveBeenCalled();
    expect((await h.service.status(sessionId)).messageIds).toEqual([]);
  });

  it.each(['late-apply', 'late-claim', 'after-rewind'])('does not apply or play an expired frame from a buffered stream (%s)', async drop => {
    const settings: Settings = { drop: drop === 'after-rewind' ? 'late-apply' : drop, timeout: 180 };
    const h = await studio(settings);
    let rewound = false;
    if (drop === 'after-rewind') settings.afterExpiry = async () => {
      await vi.waitFor(async () => expect((await h.service.status(sessionId)).messageIds).toEqual(['m']));
      await drive(h.service, runInput('newer'));
      expect((await h.service.status(sessionId)).messageIds).toEqual(['msg-newer']);
      rewound = true;
    };
    await h.execute();
    expect(rewound).toBe(drop === 'after-rewind');
    expect(h.deps.router.commit).not.toHaveBeenCalled();
    expect(h.deps.play).not.toHaveBeenCalled();
    expect(h.controls.filter(c => c.action === 'claim')).toHaveLength(1);
    expect(h.requests).toHaveLength(1);
  });

  it.each([400, 401, 403, 413])('reports explicit rejection %s without recovering an unstarted turn', async reject => {
    const h = await studio({ reject, cloud: reject === 401 || reject === 413 });
    await h.execute();
    expect(h.routes).toEqual(['run']);
    expect(h.deps.play).not.toHaveBeenCalled();
    const result = JSON.stringify(vi.mocked(h.deps.finalizeLastAssistantMessage).mock.calls);
    expect(result).not.toMatch(/待核对|unconfirmed/i);
    if (reject === 401) {
      expect(result).toMatch(/尚未就绪|isn’t ready/);
      expect(result).not.toContain('/console');
    }
  });

  it.each([true, false])('checks for acceptance before reporting a proxy 502 (accepted=%s)', async accepted => {
    const h = await studio({ reject: 502, cloud: true, accepted });
    await h.execute();
    expect(h.routes.slice(0, 2)).toEqual(['run', 'run-status']);
    const result = JSON.stringify(vi.mocked(h.deps.finalizeLastAssistantMessage).mock.calls);
    expect(result).toMatch(accepted ? /candidate accepted|候选已确认/i : /unavailable|无法连接/i);
    expect(h.deps.play).not.toHaveBeenCalled();
  });

  it('clears the last draft when composition finishes', async () => {
    const h = await studio({});
    await h.execute();
    const drafts = h.progress.mock.calls.map(([p]) => p).filter(p => p.kind === 'code_draft');
    expect(drafts.length).toBeGreaterThan(0);
    expect(drafts.at(-1)).not.toHaveProperty('draft', expect.anything());
  });

  it('never substitutes an old image reading for an unread current image', async () => {
    const h = await studio({ deepSeek: true, read: 'image' });
    h.deps.snapshotHistory = () => [{ role: 'user', content: 'old',
      images: [{ id: 'old', name: 'test', width: 10, height: 10, mimeType: 'image/jpeg', size: 1, path: 'alice/old' }],
      imageReadings: [{ images: ['old'], focus: 'test', observation: 'old only' }] }];
    await h.execute();
    expect(h.phases).not.toContain('compose');
    expect(h.deps.play).not.toHaveBeenCalled();
    const calls = JSON.stringify(vi.mocked(h.deps.finalizeLastAssistantMessage).mock.calls);
    expect(calls).toMatch(/不支持图片|doesn’t support images/);
    expect(calls).not.toMatch(/Flash|DeepSeek/i);
  });

  it('keeps the actionable attachment error on the device', async () => {
    const h = await studio({ read: 'image' });
    await h.execute();
    expect(JSON.stringify(vi.mocked(h.deps.finalizeLastAssistantMessage).mock.calls)).toMatch(/upload it again|重新上传/);
    expect(JSON.stringify(h.controls)).not.toMatch(/missing-image|alice\/image|upload it again|重新上传/);
    expect(h.native).toHaveLength(0);
  });

  it('renews a live cloud stream within the same turn without a second run', async () => {
    const h = await studio({ cloud: true, relayMs: 350 });
    await h.execute();
    expect(h.routes).toContain('run-stream');
    expect(h.requests).toHaveLength(1);
    expect(h.phases.filter(p => p !== 'progress')).toEqual(['decision', 'compose', 'delivery']);
    expect(h.deps.router.commit).toHaveBeenCalledOnce();
    expect(h.deps.play).toHaveBeenCalledOnce();
  });

  it('reuses an existing transcription when the original recording is unavailable', async () => {
    const h = await studio({ read: 'report' });
    await h.execute();
    expect(h.controls.filter(c => c.action === 'assist')).toHaveLength(0);
    expect(h.deps.router.commit).toHaveBeenCalledOnce();
  });

  it('keeps adoption distinct from persistence', async () => {
    const h = await studio({ saveUnknown: true });
    await h.execute();
    expect(h.deps.router.commit).toHaveBeenCalledOnce();
    expect(h.deps.play).not.toHaveBeenCalled();
    expect(h.deps.router.setEditorCode).toHaveBeenCalledWith(sample.edit);
    expect((await h.service.runStatus(h.requests[0]))?.receipt?.status).toBe('save_unknown');
    expect(h.phases).not.toContain('delivery');
    // The App mirror runs after loading ends. Its first value cannot undo B.
    h.session.code = h.deps.router.getLiveEditorCode();
    expect(h.session.code).toBe(sample.edit);
    h.deps.prepareManualEdit = vi.fn();
    await vi.waitFor(async () => expect((await h.service.status(sessionId)).messageIds).toEqual(['m']));
    await h.execute(scenarios[0]);
    expect(h.requests[1].context.current.code).toBe(sample.edit);
    expect(h.deps.prepareManualEdit).not.toHaveBeenCalled();
    expect(h.requests[1].revisionIds).toHaveLength(2);
    expect(h.native).toHaveLength(1);
  });

  it.each(['edit', 'switch', 'account', 'cancel', 'revision'] as const)('protects %s before confirmation', async action => {
    const settings: Settings = {};
    const h = await studio(settings);
    settings.beforeCandidate = h.changes[action];
    await h.execute();
    expect(h.deps.router.commit).not.toHaveBeenCalled();
    expect(h.deps.play).not.toHaveBeenCalled();
    expect(h.controls.some(c => c.action === 'confirm')).toBe(false);
    expect(h.deps.setCommitSuggestions).not.toHaveBeenCalled();
  });

  it.each([false, true])('reopens the winning pre-opened editor through HTTP (pending=%s)', async pending => {
    const { Window } = await import('happy-dom');
    const { createElement, useLayoutEffect } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { useSessions } = await import('../src/hooks/useSessions');
    const { createAgentTurnDeps } = await import('../src/hooks/useAgentRunner');
    const { getSession, putSession } = await import('../src/lib/session-storage');
    await import('fake-indexeddb/auto');
    const code = (bpm: number) => {
      const notes = pending ? bpm === 92 || bpm === 120 ? 'd4 f4 a4' : 'a4 f4 d4' : bpm === 96 ? 'g4 e4 c4' : 'c4 d4 e4';
      return 'setcpm(' + bpm / 4 + ')\nnote("' + notes + '").s("triangle")';
    };
    const composing = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let bpm = pending ? 120 : 110;
    const h = await harness({ edit: () => code(bpm), beforeCandidate: async () => {
      composing.resolve();
      if (pending) await resume.promise;
    } });
    const dom = new Window({ url: 'http://127.0.0.1/' });
    vi.stubGlobal('window', dom);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('navigator', dom.navigator);
    cleanups.push(async () => { await dom.happyDOM.close(); });
    await putSession({ id: song, code: code(pending ? 92 : 90), title: 'CE', messages: [], createdAt: 1, updatedAt: 1 }, owner);
    const remote = new Map<string, Session>();
    const cloud = { saveSession: async (s: Session) => { remote.set(s.id, s); }, deleteSession: vi.fn() };
    const mount = async () => {
      let state!: ReturnType<typeof useSessions>;
      function Tab() {
        const value = useSessions({ ownerKey: owner, codex: true, cloud, syncEnabled: true });
        useLayoutEffect(() => { state = value; });
        return null;
      }
      const root = createRoot(document.createElement('div'));
      let open = true;
      const close = () => { if (open) root.unmount(); open = false; };
      cleanups.push(async () => close());
      root.render(createElement(Tab));
      await vi.waitFor(() => expect(state?.isReadyForOwner).toBe(true));
      state.switchTo(song);
      await vi.waitFor(() => expect(state.currentSession?.id).toBe(song));
      let editor = state.currentSession!.code;
      const play = vi.fn(async () => true);
      const send = () => runAgentTurn({ text: scenarios[3].text + ' ' + bpm, entryPoint: 'text', includeHistory: true },
        createAgentTurnDeps({
          codex: true, localDiagnostics: true, analyticsOwnerKey: owner, sessions: state,
          liveSession: () => state.currentSession, getLiveEditorCode: () => editor,
          strudel: { play, setCode: (value: string) => { editor = value; }, engineStatus: 'ready' } as unknown as Parameters<typeof createAgentTurnDeps>[0]['strudel'],
          currentIdRef: { current: song }, abortControllersRef: { current: new Map() },
          setLoadingSessions: vi.fn(), setCommitSuggestions: vi.fn(), makeProgressHandler: () => vi.fn(),
        }));
      return { send, play, close, current: () => state.currentSession!, edit: async (value: string) => {
        editor = value;
        await state.setManualCode(value, song);
        await state.flushLocalWrites(song);
        await state.flushCloudSaves(song);
      } };
    };
    const a = await mount();
    const b = await mount();
    expect(b.current().localTurnId).toBeUndefined();
    const first = a.send();
    if (pending) await composing.promise;
    else await first;
    await b.edit(code(pending ? 100 : 96));
    resume.resolve();
    await first;
    expect((await getSession(song, owner))?.code).toBe(code(pending ? 100 : 110));
    await vi.waitFor(() => expect(remote.get(song)?.code).toBe(code(pending ? 100 : 110)));
    expect(a.play).toHaveBeenCalledTimes(pending ? 0 : 1);
    if (!pending) {
      await vi.waitFor(() => expect(b.current().id).not.toBe(song));
      expect((await getSession(b.current().id, owner))?.code).toBe(code(96));
      expect((await h.service.status(sessionId)).code).toBe(code(110));
      return;
    }
    expect(h.controls.some(control => control.action === 'confirm')).toBe(false);
    await vi.waitFor(async () => expect((await h.service.status(sessionId)).messageIds).toEqual([]));
    bpm = 108;
    await b.send();
    expect((await getSession(song, owner))?.code).toBe(code(108));
    a.close();
    b.close();
    const reopened = await mount();
    bpm = 112;
    await reopened.send();
    await vi.waitFor(() => expect(remote.get(song)?.code).toBe(code(112)));
    expect((await getSession(song, owner))?.revisions).toHaveLength(2);
    expect((await h.service.status(sessionId)).code).toBe(code(112));
    expect(h.phases.filter(phase => phase === 'compose')).toHaveLength(3);
  }, 25_000);

  it.each([1, 2])('rejects a shared-store change at durable check %i and permits another round', async at => {
    const h = await studio({});
    let checks = 0;
    h.deps.router.checkCodexBase = async () => ++checks !== at;
    await h.execute();
    expect(h.deps.router.commit).not.toHaveBeenCalled();
    expect(h.deps.play).not.toHaveBeenCalled();
    expect(h.controls.some(c => c.action === 'confirm')).toBe(at === 2);
    if (at === 2) expect((await h.service.runStatus(h.requests[0]))?.receipt?.status).toBe('not_applied');
    await vi.waitFor(async () => expect((await h.service.status(sessionId)).messageIds).toEqual(at === 2 ? ['m'] : []));
    const followup = runInput('continue');
    followup.context = { ...followup.context, current: { code: 'manual' } };
    await drive(h.service, followup);
    expect((await h.service.status(sessionId)).messageIds).toEqual(['msg-continue']);
  });

  it.each(['onConfirm', 'beforeWrite'] as const)('refuses an edit at %s and realigns before the next write', async boundary => {
    const settings: Settings = {};
    const h = await studio(settings);
    settings[boundary] = h.changes.edit;
    await h.execute();
    expect(h.deps.play).not.toHaveBeenCalled();
    expect((await h.service.runStatus(h.requests[0]))?.receipt?.status).toBe('not_applied');
    await vi.waitFor(async () => expect((await h.service.status(sessionId)).messageIds).toEqual(['m']));
    const followup = runInput('followup');
    followup.context = { ...followup.context, current: { code: 'manual' } };
    await drive(h.service, followup);
    expect(h.native).toEqual(['native-2']);
    expect((await h.service.status(sessionId)).messageIds).toEqual(['msg-followup']);
  });

  it.each(['piece', 'image', 'web', 'take', 'report'] as const)('limits %s reads to authorized material', async read => {
    const h = await studio({ read }, scenarios[0]);
    await h.execute();
    expect(h.phases).toContain('delivery');
    const asks = h.controls.filter(c => c.action === 'assist');
    expect(asks).toHaveLength(read === 'web' || read === 'report' ? 0 : 1);
    expect(JSON.stringify(h.requests)).not.toContain('alice/image');
    expect(h.native).toHaveLength(0);
  });

  it.each(['take', 'image'] as const)('uses the %s report instead of forwarding unsupported media', async read => {
    const h = await studio({ read, deepSeek: true });
    await h.execute();
    expect(h.deps.play).toHaveBeenCalledOnce();
    expect(h.controls.filter(c => c.action === 'assist')).toHaveLength(1);
  });

  it('rejects unoffered takes, images and web URLs on the client too', async () => {
    const request = { ref: { sessionId: song, messageId: 'm', turnId: 't' }, current: sample.current, signal: fresh(), text: 'offline' };
    await expect(assistRun(request, { kind: 'take', id: 'outside' }, false)).rejects.toThrow('unknown_take');
    await expect(assistRun(request, { kind: 'images', ids: ['outside'], focus: '' }, false)).rejects.toThrow('unknown_image');
    await expect(assistRun(request, { kind: 'page', url: 'https://example.org' }, false)).rejects.toThrow('link_not_authorized');
  });

  it('deduplicates starts, candidate confirmations and receipts, even across reconnects', async () => {
    const { service, native, phases } = await harness();
    const input = runInput();
    const { frames, receipt, confirmation } = await drive(service, input);
    expect(frames.map(f => f.seq)).toEqual(frames.map((_, i) => i + 1));
    expect(service.control(input, confirmation)).toBeUndefined();
    expect(service.control(input, receipt)).toBeUndefined();
    expect(() => service.control({ ...input, webTurnId: 'next' }, receipt)).toThrow();
    expect(() => service.control(input, { ...receipt, receipt: { ...sample.receipt, revisionId: 'wrong' } })).toThrow();
    const duplicate = vi.fn();
    await service.run(input, 'alice', duplicate, fresh());
    expect(duplicate.mock.calls[0][0].event.type).toBe('duplicate');
    await expect(service.run({ ...input, revisionId: null }, 'alice', duplicate, fresh())).rejects.toThrow('conflicting_run');
    await expect(service.turn({ ...input, code: '', text: 'another' }, vi.fn())).rejects.toThrow('消息已处理');
    expect(native).toHaveLength(1);
    expect(phases.filter(p => p === 'delivery')).toHaveLength(1);
  });

  it('releases an unconfirmed and a receipt-less round and accepts late facts only once', async () => {
    const { service, phases } = await harness({ timeout: 40 });
    const first = runInput('late');
    await expect(service.run(first, 'alice', () => {}, fresh())).rejects.toThrow();
    expect((await service.status(sessionId)).messageIds).toEqual([]);
    const input = runInput();
    const { receipt } = await drive(service, input, true);
    const state = await service.runStatus(input);
    expect(state).toMatchObject({ accepted: { changed: true }, phase: 'finished' });
    expect(state?.finalSystemNotice).toBe('codexCandidateUnconfirmed');
    expect(state?.final).toContain('未核实');
    service.control(input, receipt);
    expect((await service.runStatus(input))?.receipt).toMatchObject(sample.receipt);
    expect(phases).not.toContain('delivery');
  });

  it('holds the writer from decision through delivery and prevents old results after deletion', async () => {
    const { service } = await harness();
    const started = Promise.withResolvers<void>();
    const input = runInput();
    const pending = service.run(input, 'alice', f => { if (f.event.type === 'candidate') started.resolve(); }, fresh());
    await started.promise;
    await expect(service.run(runInput('another'), 'alice', vi.fn(), fresh())).rejects.toThrow('正在处理');
    await expect(service.turn({ ...input, webTurnId: 'other', code: '', text: 'other' }, vi.fn())).rejects.toThrow('正在处理');
    const rejected = expect(pending).rejects.toThrow();
    await service.deleteWorkspace(sessionId);
    await rejected;
    expect(await service.runStatus(input)).toBeUndefined();
    await expect(service.run(runInput('next'), 'alice', vi.fn(), fresh())).rejects.toThrow();
  });

  it('keeps edits made while checking a save and never plays an unknown save', async () => {
    const h = await studio({});
    h.deps.router.verifyCodexRevision = async () => { h.changes.edit(); return false; };
    await h.execute();
    expect(h.deps.router.setEditorCode).not.toHaveBeenCalled();
    expect(h.deps.play).not.toHaveBeenCalled();
    expect(h.deps.router.getLiveEditorCode()).toBe('manual');
  });

  it('waits for an admitted second writer stopped before its first frame reaches the tab', async () => {
    const gates = [0, 1].map(() => ({ entered: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>() }));
    let index = 0;
    const h = await studio({ drop: 'hold-second', beforeCandidate: async () => {
      const gate = gates[index++];
      if (gate) {
        gate.entered.resolve();
        await gate.finish.promise;
      }
    } });
    try {
      let controller = new AbortController();
      h.deps.beginLoading = () => controller;
      for (const gate of gates) {
        const turn = h.execute();
        await gate.entered.promise;
        controller.abort();
        expect(await turn).toBe('cancelled');
        controller = new AbortController();
        if (gate === gates[0]) {
          gate.finish.resolve();
          await vi.waitFor(() => expect(h.service['active'].size).toBe(0), { timeout: 3000 });
        }
      }
      await expect(drive(h.service, runInput('foreign'))).rejects.toThrow('正在处理');
      const third = h.execute();
      await vi.waitFor(() => expect(h.requests).toHaveLength(3));
      await new Promise(resolve => setTimeout(resolve, 80));
      expect(h.phases.filter(p => p === 'decision')).toHaveLength(2);
      gates[1].finish.resolve();
      expect(await third).toBe('sent');
      expect(h.requests[2].previousTurnId).toBe(h.requests[1].webTurnId);
      expect(h.deps.router.commit).toHaveBeenCalledOnce();
      expect(h.deps.play).toHaveBeenCalledOnce();
    } finally { for (const gate of gates) gate.finish.resolve(); }
  }, 30000);

  it.each([false, true, 'unregistered'] as const)('waits for the cancelled writer when sending again after Stop (double=%s)', async double => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const settings: Settings = { beforeCandidate: async () => {
      entered.resolve();
      await finish.promise;
    } };
    const h = await studio(settings);
    const first = h.execute();
    await entered.promise;
    h.changes.cancel();
    try {
      expect(await first).toBe('cancelled');
      expect(h.deps.play).not.toHaveBeenCalled();
      await expect(drive(h.service, runInput('unrelated'))).rejects.toThrow('正在处理');
      let controller = new AbortController();
      h.deps.beginLoading = () => controller;
      if (double === 'unregistered') settings.drop = 'second-start';
      let next = h.execute();
      await vi.waitFor(() => expect(h.requests).toHaveLength(2));
      await new Promise(resolve => setTimeout(resolve, 80));
      expect(h.phases.filter(p => p === 'decision')).toHaveLength(1);
      if (double) {
        controller.abort();
        expect(await next).toBe('cancelled');
        controller = new AbortController();
        next = h.execute();
        await vi.waitFor(() => expect(h.requests).toHaveLength(3));
        await new Promise(resolve => setTimeout(resolve, 80));
        expect(h.phases.filter(p => p === 'decision')).toHaveLength(1);
      }
      finish.resolve();
      expect(await next).toBe('sent');
      expect(h.phases.filter(p => p === 'decision')).toHaveLength(2);
      expect(h.deps.router.commit).toHaveBeenCalledOnce();
      expect(h.deps.play).toHaveBeenCalledOnce();
      expect(h.session.messages.filter(m => m.role === 'user')).toHaveLength(double ? 3 : 2);
      await vi.waitFor(async () => expect((await h.service.status(sessionId)).messageIds).toEqual([double ? 'third' : 'next']));
    } finally { finish.resolve(); }
  }, 20000);

  it('fences a buffered claim after HTTP disconnect while another writer attempts replacement', async () => {
    const settings: Settings = { timeout: 3500, graceMs: 50 };
    const h = await studio(settings);
    let attempted = false;
    let locked = false;
    let released = false;
    settings.afterClaim = async () => {
      await vi.waitFor(async () => expect((await h.service.runStatus(h.requests[0]))?.phase).toBe('interrupted'));
      attempted = true;
      const { messageId, webTurnId } = h.requests[0];
      try {
        await h.service.rewind(sessionId, messageId, messageId, 'native-1', [webTurnId]);
        await drive(h.service, runInput('replacement'));
        released = true;
      } catch (error) {
        locked = String(error).includes('正在处理');
      }
    };
    await h.execute();
    expect(attempted).toBe(true);
    expect(h.deps.router.commit).not.toHaveBeenCalled();
    expect(h.deps.play).not.toHaveBeenCalled();
    expect(released).toBe(false);
    expect(locked).toBe(true);
    await vi.waitFor(async () => expect((await h.service.status(sessionId)).messageIds).toEqual(['m']));
    await drive(h.service, runInput('replacement'));
    expect((await h.service.status(sessionId)).messageIds).toEqual(['msg-replacement']);
  });

  it('reports non-adoption on lost claim response and permits another round', async () => {
    const h = await studio({ drop: 'claim', timeout: 800 });
    await h.execute();
    expect(h.deps.router.commit).not.toHaveBeenCalled();
    expect(h.deps.play).not.toHaveBeenCalled();
    await vi.waitFor(async () => expect((await h.service.status(sessionId)).messageIds).toEqual(['m']));
    h.service['records'].clear();
    expect((await h.service.runStatus(h.requests[0]))?.receipt?.status).toBe('not_applied');
    await drive(h.service, runInput('replacement'));
  });

  it('does not let a new retry remove an unidentifiable legacy generation', async () => {
    const { service } = await harness();
    const input = { sessionId, messageId: 'old', code: sample.current.code, revisionId: sample.current.revisionId, text: scenarios[3].text, sessionBrief: JSON.stringify({ userRequest: scenarios[3].text }) };
    await service.turn(input, event => {
      if (event.type === 'candidate') service.accept(sessionId, 'old', { token: event.token, code: input.code, revisionId: input.revisionId });
    });
    await expect(service.rewind(sessionId, 'old', 'old', 'native-1', ['wrong'])).rejects.toThrow('版本');
    await expect(drive(service, { ...runInput('replacement'), removed: ['old'], removedTurns: ['wrong'] })).rejects.toThrow('版本');
    expect((await service.status(sessionId)).messageIds).toEqual(['old']);
    // Clients predating generation proofs retain the original native-head check.
    await service.rewind(sessionId, 'old', 'old', 'native-1');
  });

  it('accepts only the active receipt while deletion drains a claimed round', async () => {
    const { service } = await harness({ timeout: 800 });
    const input = runInput();
    const claimed = Promise.withResolvers<string>();
    const operation = service.run(input, 'alice', ({ event }) => {
      if (event.type === 'candidate') service.control(input, { action: 'confirm', token: event.token, code: input.context.current.code, revisionId: input.revisionId });
      if (event.type === 'apply') {
        service.control(input, { action: 'claim', token: event.token });
        claimed.resolve(event.token);
      }
    }, fresh()).catch(() => {});
    const token = await claimed.promise;
    const deletion = service.deleteWorkspace(sessionId);
    try {
      await expect(service.status(sessionId)).rejects.toThrow();
      expect(() => service.control(input, { action: 'claim', token })).toThrow();
      service.control(input, { action: 'receipt', token, receipt: { status: 'not_applied', playback: 'not_attempted' } });
    } finally { await Promise.all([operation, deletion]); }
    expect(await service.runStatus(input)).toBeUndefined();
  });

  it('refuses an unrelated new run on a changed legacy head', async () => {
    const h = await studio({ legacy: true });
    await h.execute();
    const head = await h.service.status(sessionId);
    expect(head.latest?.legacyWebTurnId).toBeTruthy();
    await expect(drive(h.service, runInput('foreign'))).rejects.toThrow('版本');
    expect((await h.service.status(sessionId)).messageIds).toEqual(['m']);
  });

  it.each(['rewind', 'retry', 'mixed', 'unchanged'] as const)('protects a legacy generation from stale %s', async mode => {
    const h = await studio({ legacy: true });
    const first = runInput('first');
    if (mode !== 'mixed') first.messageId = 'm';
    await drive(h.service, first);
    if (mode !== 'mixed') await h.service.rewind(sessionId, 'm', 'm', 'native-1', [first.webTurnId]);
    else h.session.revisions!.push({ id: 'rev-first', beforeCode: sample.current.code,
      afterCode: sample.edit, playbackStatus: 'played', createdAt: 1 });
    await h.execute(mode === 'unchanged' ? scenarios[4] : scenarios[3]);
    expect(h.routes).toContain('turn');
    const head = await h.service.status(sessionId);
    const removed = head.messageIds;
    const latest = head.latest!;
    expect(removed).toEqual(mode === 'mixed' ? ['msg-first', 'm'] : ['m']);
    const stale = [first.webTurnId];
    const emptyRetry = { sessionId, messageId: 'legacy-retry', text: 'edit', code: 'manual', revisionId: 'manual',
      rewind: { messageIds: removed, latestTurnId: latest.turnId, removedTurns: [] } };
    if (mode === 'retry' || mode === 'mixed') {
      await expect(drive(h.service, { ...runInput('replacement'), removed, removedTurns: stale })).rejects.toThrow('版本');
    } else {
      await expect(h.service.rewind(sessionId, removed[0], latest.messageId, latest.turnId, stale)).rejects.toThrow('版本');
    }
    await expect(h.service.turn(emptyRetry, vi.fn())).rejects.toThrow('版本');
    expect((await h.service.status(sessionId)).messageIds).toEqual(removed);
    await h.service.rewind(sessionId, removed[0], latest.messageId, latest.turnId, [...stale, h.session.localTurnId!]);
    expect((await h.service.status(sessionId)).messageIds).toEqual([]);
  });

  it('does not let an old retry erase the newer turn for the same user message', async () => {
    const { service, native } = await harness();
    const input = runInput('newer');
    await drive(service, input);
    await expect(drive(service, { ...input, webTurnId: 'retry', removed: [input.messageId] })).rejects.toThrow();
    expect(native).toEqual(['native-1']);
    expect((await service.status(sessionId)).messageIds).toEqual([input.messageId]);
  });

  it('rejects stale generations on direct and legacy rollbacks even after reading the current native id', async () => {
    const { service, native } = await harness();
    const input = runInput('newer');
    await drive(service, input);
    await expect(service.rewind(sessionId, input.messageId, input.messageId, 'native-1', ['stale'])).rejects.toThrow('版本');
    await expect(service.turn({ sessionId, messageId: 'retry', text: 'edit', code: 'manual', revisionId: 'manual',
      rewind: { messageIds: [input.messageId], removedTurns: ['stale'] } }, vi.fn())).rejects.toThrow('版本');
    expect(native).toEqual(['native-1']);
    await service.rewind(sessionId, input.messageId, input.messageId, 'native-1', [input.webTurnId]);
    expect(native).toEqual([]);
  });

  it('aligns a known non-adoption on the old path after eviction, even with a manual revision', async () => {
    const settings: Settings = {};
    const h = await studio(settings);
    settings.onConfirm = h.changes.edit;
    await h.execute();
    await vi.waitFor(async () => expect((await h.service.status(sessionId)).messageIds).toEqual(['m']));
    h.service['records'].clear();
    expect((await h.service.runStatus(h.requests[0]))?.receipt?.status).toBe('not_applied');
    h.keys.delete(preference);
    h.session.code = 'manual';
    h.session.revisions!.push({ id: 'manual', beforeCode: sample.current.code, afterCode: 'manual',
      playbackStatus: 'not_attempted', createdAt: 1 });
    await h.execute();
    expect(h.routes).toContain('turn');
    expect(h.native).toEqual(['native-2']);
    expect(h.deps.play).toHaveBeenCalledOnce();
  });

  it('preserves uncertain adoption and refuses an older draft in either route after eviction', async () => {
    const h = await studio({ saveUnknown: true });
    await h.execute();
    await vi.waitFor(async () => expect((await h.service.status(sessionId)).messageIds).toEqual(['m']));
    h.service['records'].clear();
    expect((await h.service.runStatus(h.requests[0]))?.receipt?.status).toBe('save_unknown');
    await expect(drive(h.service, runInput('stale'))).rejects.toThrow('版本');
    await expect(h.service.turn({ sessionId, messageId: 'legacy', code: 'manual', text: 'edit',
      revisionId: 'manual', revisionIds: ['manual'] }, vi.fn())).rejects.toThrow('版本');
    expect(h.native).toEqual(['native-1']);
  });

  it('keeps the saved workspace when the hot run cache is lost', async () => {
    const { service, native } = await harness();
    await drive(service, runInput('saved'));
    service['records'].clear();
    await expect(drive(service, runInput('older-tab'))).rejects.toThrow();
    expect(native).toEqual(['native-1']);
  });

  it('cannot mask the original durable result by replaying a different fingerprint', async () => {
    const { service, native } = await harness();
    const input = runInput('saved');
    await drive(service, input);
    service['records'].clear();
    await expect(drive(service, { ...input, revisionId: null })).rejects.toThrow('conflicting_run');
    expect((await service.runStatus(input))?.accepted?.changed).toBe(true);
    const emit = vi.fn();
    await service.run(input, 'alice', emit, fresh());
    expect(emit.mock.calls[0][0].event.state.accepted.changed).toBe(true);
    expect(native).toEqual(['native-1']);
  });

  it('aligns staged rollback before the next decision and pins the rollout for this turn', async () => {
    const settings: Settings = {};
    const h = await studio(settings);
    await drive(h.service, runInput('old'));
    stageCodexRollback(owner, song, ['msg-old'], ['old']);
    settings.beforeCandidate = () => h.keys.delete(preference);
    await h.execute();
    expect(h.requests[0].removed).toEqual(['msg-old']);
    expect(h.routes).not.toContain('router');
    expect(h.native).toEqual(['native-2']);
    expect(serviceRunEnabled(owner, song)).toBe(false);
  });

  it('blocks a second tab with a stale generation before dispatch', async () => {
    const h = await studio({});
    const lock = { request: async (_: string, _opts: object, run: (lock: object) => unknown) => run({}) };
    await expect(withSessionTurnLock(owner, h.session, async () => ({ ...h.session, localTurnId: 'newer' }),
      h.execute, lock as LockManager)).rejects.toThrow();
    expect(h.requests).toHaveLength(0);
  });

  it.each([true, false])('replays identical offline inputs and records model/tool counts and milestones (legacy=%s)', async legacy => {
    const h = await studio({ legacy });
    await h.execute();
    const mandatory = h.phases.filter(p => p !== 'progress');
    expect(mandatory).toEqual(['decision', 'compose', 'delivery']);
    expect(h.tools).toEqual(['write']);
    expect(h.timings).toMatchObject({ candidate: expect.any(Number), play: expect.any(Number), progress: expect.any(Number) });
    console.info('round-replay', { legacy, phases: h.phases, tools: h.tools, routes: h.routes, ms: h.timings });
  });

  it('ignores legacy language NDJSON frames safely without throwing', async () => {
    const h = await studio({ injectLegacyLanguageFrame: true }, scenarios[0]);
    expect(await h.execute()).toBe('sent');
    expect(h.deps.finalizeLastAssistantMessage).toHaveBeenCalledWith('answer read-only', song, expect.any(String));
  });

  it('strips split legacy replyLanguage headers across /run streaming, finished.text, and status recovery', async () => {
    const h = await studio({ dirtyDelivery: true }, scenarios[0]);
    expect(await h.execute()).toBe('sent');
    const events = h.progress.mock.calls.map(([event]) => event) as Array<{ kind: string; delta?: string; text?: string }>;
    const deltas = events.filter(event => event.kind === 'router_reply_delta').map(event => event.delta ?? '').join('');
    const complete = events.find(event => event.kind === 'router_reply_complete')?.text;
    expect(deltas).toBe('烟雨江南');
    expect(deltas).not.toContain('replyLanguage');
    expect(complete).toBe('烟雨江南');
    expect(h.deps.finalizeLastAssistantMessage).toHaveBeenCalledWith('烟雨江南', song, expect.any(String));

    const recovered = await studio({ drop: 'inspection-final', dirtyRecoveredFinal: true }, scenarios[0]);
    expect(await recovered.execute()).toBe('sent');
    expect(recovered.deps.finalizeLastAssistantMessage).toHaveBeenCalledWith('恢复后的干净回复', song, expect.any(String));
  });

  it('marks Codex /run commit with codexSaveUnconfirmed and updates receipt with playbackFailedNotice on playback failure', async () => {
    const h = await studio({ failPlayback: true });
    expect(await h.execute()).toBe('sent');
    expect(h.deps.router.commit).toHaveBeenCalledWith(expect.objectContaining({
      systemNotice: 'codexSaveUnconfirmed',
    }), expect.any(Function));
    expect(h.deps.router.updateReceipt).toHaveBeenNthCalledWith(
      1,
      song,
      expect.any(String),
      'failed',
      expect.any(String),
      expect.objectContaining({ systemNotice: 'agentRevisionSaved', playbackFailedNotice: true }),
    );
    expect(h.deps.router.updateReceipt).toHaveBeenNthCalledWith(
      2,
      song,
      expect.any(String),
      'failed',
      expect.stringContaining('answer failed'),
      expect.objectContaining({ systemNotice: null, playbackFailedNotice: true }),
    );
  });
});

async function drive(service: MusicService, input: RunInput, loseReceipt = false) {
  const frames: RunFrame[] = [];
  let confirmation!: Extract<RunControl, {action: 'confirm'}>;
  let receipt!: Extract<RunControl, {action: 'receipt'}>;
  await service.run(input, 'alice', frame => {
    frames.push(frame);
    const { event } = frame;
    if (event.type === 'candidate') {
      confirmation = { action: 'confirm', token: event.token, code: input.context.current.code, revisionId: input.revisionId };
      service.control(input, confirmation);
    }
    if (event.type === 'apply') {
      const facts: RunState['receipt'] = { ...sample.receipt, revisionId: event.revisionId! };
      receipt = { action: 'receipt', token: event.token, receipt: facts };
      if (!loseReceipt) service.control(input, receipt);
    }
  }, fresh());
  return { frames, receipt, confirmation };
}
