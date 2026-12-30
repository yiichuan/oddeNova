import { afterEach, expect, it, vi } from 'vitest';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultAgent, codexSettings } from '../server/codex/settings';
import { musicOperation } from '../server/codex/music-tools';
import { MusicService } from '../server/codex/service';
import { Project } from '../server/codex/project';
import { defaultRouterSettings } from '../shared/codex-agent';

const dirs: string[] = [];
async function temp() {
  const dir = await mkdtemp(join(tmpdir(), 'codex-agent-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { force: true, recursive: true });
});
const flash = { engine: 'codex', provider: 'deepseek', model: 'deepseek-flash' } as const;
const input = {
  sessionId: JSON.stringify(['user:admin', 'a']), adminId: 'admin', messageId: 'm1',
  text: 'music', code: '', revisionId: null,
};

it('uses the local daemon to delete only the signed-in owner’s workspace, including chat-only sessions', async () => {
  const { localCodex } = await import('../server/codex-proxy');
  const { listen } = await import('../server/codex/http');
  const dir = await temp();
  const service = new MusicService(dir);
  const api = await listen(service);
  try {
    const scope = { refs: [], refresh: false, web: false };
    const id = 'db1df692-00df-4329-9bb3-a100e19e6494';
    const a = JSON.stringify(['user:admin', id]);
    const b = JSON.stringify(['user:other', id]);
    await service.research(a, 'admin', 'one', scope);
    await service.research(b, 'other', 'two', scope);
    const denied = await fetch(api.url + '/delete-workspace', {
      method: 'POST', headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + api.token },
      body: JSON.stringify({ id, adminId: 'admin' }),
    });
    expect(denied.status).toBe(404);
    expect((await lstat(new Project(dir, a).dir)).isDirectory()).toBe(true);
    vi.stubEnv('NOVA_TOKEN', api.token);
    vi.stubEnv('NOVA_PORT', new URL(api.url).port);
    const plugin = localCodex();
    plugin.configureServer.call({} as never, { config: { root: dir }, middlewares: { use: vi.fn() } } as never);
    await plugin.api.deleteWorkspace('admin', id);
    await expect(lstat(new Project(dir, a).dir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await lstat(new Project(dir, b).dir)).isDirectory()).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    await api.close();
    await service.drain();
  }
});

it('reads retired preferences as Codex DeepSeek but only accepts Codex on save', async () => {
  const dir = await temp();
  const file = join(dir, 'settings.json');
  const env = { DEEPSEEK_API_KEY: 'secret' };
  expect(await defaultAgent(file)).toEqual({ engine: 'codex' });
  const retired = { engine: 'claude-code', model: flash.model };
  await writeFile(file, JSON.stringify(retired));
  expect(await defaultAgent(file)).toEqual(flash);
  await expect(codexSettings(retired, file, env)).rejects.toThrow('invalid_agent');
  await expect(codexSettings({ ...flash, model: 'other' }, file, env)).rejects.toThrow('invalid_agent');
  const status = await codexSettings({ ...flash, key: 'secret' }, file, env);
  expect(status).toEqual({ agent: flash, keyConfigured: true });
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(flash);
  expect(await defaultAgent(file)).toEqual(flash);
});

it('starts a Codex thread for a stored DeepSeek song and rewinds across the thread boundary', async () => {
  const { Project } = await import('../server/codex/project');
  const { realpath } = await import('node:fs/promises');
  const dir = await realpath(await temp());
  const project = new Project(dir, input.sessionId);
  await project.load(true);
  const before = await project.snapshot('initial');
  const code = '// saved arrangement';
  const after = await project.sync(code, 'zh');
  const ledger = join(project.dir, 'ledger.json');
  await writeFile(ledger, JSON.stringify({
    agent: { engine: 'claude-code', model: flash.model },
    entries: [{ messageId: 'old', turnId: 'local', before, after, baseRevisionId: null, revisionId: 'rev-old' }],
  }));
  const open = vi.fn(async () => 'new-thread');
  const revert = vi.fn();
  const runtime = vi.fn(() => ({
    open, revert, latest: async () => undefined, close: async () => {},
    run: async (_text: string, _signal: AbortSignal, start: (id: string) => Promise<void>) => {
      await start('new-turn');
      return 'ok';
    },
  }));
  const service = new MusicService(dir, { runtime, deepSeekKey: 'mock' });
  const request = { ...input, code, revisionId: 'rev-old' };
  await service.turn(request, e => {
    if (e.type === 'candidate') service.accept(input.sessionId, input.messageId, { ...request, token: e.token });
  });
  expect(runtime).toHaveBeenCalledWith(project.cwd, expect.objectContaining({ model: flash.model }));
  expect(JSON.parse(await readFile(ledger, 'utf8'))).toMatchObject({ agent: flash, threadStart: 1, threadId: 'new-thread' });
  const restarted = new MusicService(dir, { runtime });
  expect(await restarted.rewind(input.sessionId, input.messageId, input.messageId)).toMatchObject({ code, latestMessageId: 'old' });
  expect((await restarted.status(input.sessionId)).threadId).toBeUndefined();
  expect(await restarted.rewind(input.sessionId, 'old', 'old')).toMatchObject({ code: '', latestMessageId: null });
  expect(revert).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledTimes(1);
}, 20000);

it('validates all Router phases and requires the server key even for ChatGPT composition', async () => {
  const file = join(await temp(), 'settings.json');
  const agent = { engine: 'codex', router: { ...defaultRouterSettings, progress: { model: 'deepseek-v4-pro', effort: 'max' } } };
  await expect(codexSettings(agent, file, {})).rejects.toThrow('deepseek_unavailable');
  await codexSettings(agent, file, {}, true);
  for (const progress of [undefined, { model: 'unknown', effort: 'none' }, { model: 'deepseek-flash', effort: 'bad' }]) {
    await expect(codexSettings({ ...agent, router: { ...agent.router, progress } }, file, {}, true)).rejects.toThrow('invalid_agent');
  }
  expect(await defaultAgent(file)).toEqual(agent);
});

it('requires trusted admin identity from the loopback proxy and ignores body and header forgeries', async () => {
  const { createServer } = await import('node:http');
  const { listen } = await import('../server/codex/http');
  const { codexProxy } = await import('../server/codex-proxy');
  const dir = await temp();
  const runtime = vi.fn(() => ({
    open: async () => 'thread', latest: async () => undefined, close: async () => {}, revert: async () => {},
    run: async (_text: string, _signal: AbortSignal, start: (id: string) => Promise<void>) => {
      await start('turn');
      return 'ok';
    },
  }));
  const service = new MusicService(dir, { defaultAgent: async () => flash, runtime, deepSeekKey: 'mock' });
  const api = await listen(service);
  const proxy = codexProxy(async () => api, undefined, async req =>
    req.headers.authorization === 'Bearer signed' ? 'admin' : undefined);
  const server = createServer((req, res) => void proxy(req, res, () => res.writeHead(404).end()));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    const origin = 'http://127.0.0.1:' + address.port;
    function post(route: string, body: object, signed = false) {
      return fetch(origin + '/api/local/codex/' + route, {
        method: 'POST', headers: {
          origin, 'X-Nova-Client': 'studio', 'Content-Type': 'application/json', 'x-nova-admin': 'admin',
          ...(signed && { Authorization: 'Bearer signed' }),
        }, body: JSON.stringify(body),
      });
    }
    expect((await post('agent', { agent: flash })).status).toBe(404);
    expect((await post('delete-workspace', { id: 'a' }, true)).status).toBe(403);
    expect((await post('runs', { adminId: 'admin' })).status).toBe(404);
    expect(await (await post('turn', input)).text()).toContain('deepseek_admin_required');
    expect(runtime).not.toHaveBeenCalled();
    const turn = await post('turn', { ...input, sessionTitle: 'Test song', adminId: 'forged', history: [{ role: 'user', content: 'previous' }] }, true);
    let buffer = '';
    for await (const chunk of turn.body!.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === 'candidate') expect((await post('accept', { ...input, token: event.token })).ok).toBe(true);
        if (event.type === 'error') throw Error(event.error);
      }
    }
    const history = await (await post('runs', {}, true)).json();
    expect(history.runs).toHaveLength(1);
    expect(history.runs[0]).toMatchObject({ engine: 'codex', title: 'Test song', source: 'requested', status: 'completed' });
    expect(JSON.stringify(history)).not.toContain('previous');
  } finally {
    server.closeAllConnections();
    server.close();
    await api.close();
  }
}, 10000);

it('allows Codex DeepSeek without ChatGPT, rejects forged settings and pins the provider on rewind', async () => {
  const dir = await temp();
  const file = join(dir, 'settings.json');
  const agent = { engine: 'codex', provider: 'deepseek', model: 'deepseek-flash' } as const;
  await expect(codexSettings(agent, file, {})).rejects.toThrow('deepseek_unavailable');
  for (const invalid of [{ ...agent, model: 'other' }, { ...agent, provider: 'custom' }, { engine: 'codex', model: 'other' }])
    await expect(codexSettings(invalid, file, {})).rejects.toThrow('invalid_agent');
  const env = { DEEPSEEK_API_KEY: 'mock-key' };
  expect(await codexSettings({ ...agent, key: 'fake' }, file, env))
    .toEqual({ agent, keyConfigured: true });
  const options = { effort: 'max', pickerModel: 'deepseek-v4-pro', pickerEffort: 'low' };
  for (const bad of [{ effort: 'other' }, { pickerModel: 'unknown' }, { pickerEffort: 'medium' }])
    await expect(codexSettings({ ...agent, options: { ...options, ...bad } }, file, env)).rejects.toThrow('invalid_agent');
  await codexSettings({ ...agent, options }, file, env);
  expect(await defaultAgent(file)).toEqual({ ...agent, options });
  let last: string | undefined;
  const runtime = vi.fn(() => ({
    openedModel: 'deepseek-flash', open: async () => 'thread', latest: async () => last, close: async () => {},
    revert: async () => { last = undefined; },
    run: async (_text: string, _signal: AbortSignal, start: (id: string) => Promise<void>) => {
      await start(last = 'turn');
      return 'ok';
    },
  }));
  const make = (deepSeekKey?: string) => new MusicService(dir, { defaultAgent: () => defaultAgent(file), runtime, deepSeekKey });
  await expect(make().turn(input, vi.fn())).rejects.toThrow('deepseek_unavailable');
  const service = make(env.DEEPSEEK_API_KEY);
  await expect(service.turn({ ...input, adminId: 'other' }, vi.fn())).rejects.toThrow('deepseek_admin_required');
  expect(runtime).not.toHaveBeenCalled();
  const result = await service.turn(input, e => {
    if (e.type === 'candidate') service.accept(input.sessionId, input.messageId, { ...input, token: e.token });
  });
  expect(runtime).toHaveBeenLastCalledWith(expect.any(String), { model: agent.model, options, key: env.DEEPSEEK_API_KEY });
  await codexSettings({ engine: 'codex' }, file, env);
  await make().rewind(input.sessionId, input.messageId, input.messageId, result.turnId);
  expect(runtime).toHaveBeenLastCalledWith(expect.any(String), { model: agent.model, options });
  expect(last).toBeUndefined();
  expect(await make().runs.list()).toMatchObject([{ engine: 'codex', provider: 'deepseek', source: 'thread',
    status: 'completed', models: ['deepseek-flash'] }]);
  expect(result).not.toHaveProperty('models');
});

it('projects legacy songs into tracked score files, refreshes manual edits and rewinds the projections', async () => {
  const { Project } = await import('../server/codex/project');
  const { ScoreTurn } = await import('../server/codex/score');
  const { realpath } = await import('node:fs/promises');
  const project = new Project(await realpath(await temp()), 'song');
  await project.load(true);
  const score = new ScoreTurn(project, { code: '' }, () => {});
  const before = await project.sync('', 'zh', score.view(''));
  const file = (name: string) => readFile(join(project.cwd, 'score', name), 'utf8');
  await musicOperation(project, score, { mode: 'score', plan: { form: [{ name: 'A', bars: 1 }] },
    abc: 'M:4/4\nL:1/8\nQ:1/4=96\nK:C\nV:keys sound=triangle\nC2 E2 G3 z |',
    drums: 'M:4/4\nV:kick sound=bd\nX... .... x... .... |' });
  const code = await project.code();
  const saved = await project.snapshot('score');
  expect(await file('voices.abc')).toContain('C2 E2');
  expect(await file('drums.grid')).toContain('X...');
  expect(JSON.parse(await file('arrangement.json')).scored.sort()).toEqual(['KEYS', 'KICK']);
  const edited = code.replace('E4@2', 'F4@2');
  const next = new ScoreTurn(project, { code: edited, ...score.check(code) }, () => {});
  await project.sync(edited, 'zh', next.view(edited));
  expect(await file('voices.abc')).toContain('C2 F2');
  await musicOperation(project, next, { mode: 'score', bpm: 108 });
  expect(await file('voices.abc')).toContain('Q:1/4=108');
  expect(await project.restore(saved)).toBe(code);
  expect(await file('voices.abc')).toContain('C2 E2');
  await project.restore(before);
  expect(await file('voices.abc')).toBe('');
  expect(await file('drums.grid')).toBe('');
}, 20000);

it('records native work, cache hits and successfully generated listening clips', async () => {
  const { runMetrics } = await import('../server/codex/run-history');
  const record = runMetrics();
  const start = Date.now() - 500;
  const step = { type: 'activity', stage: 'completed' } as const;
  record(start, { ...step, kind: 'agent spawnAgent', stage: 'started' });
  record(start, { ...step, kind: 'samples details', sampleSearch: true, resultChars: 500, picker: true });
  record(start, { ...step, kind: 'samples resolve', sampleSearch: true, candidates: 2, resultChars: 100, picker: false });
  record(start, { ...step, kind: 'music score', adopted: 1, bound: true });
  record(start, { type: 'draft' });
  record(start, { ...step, kind: 'music piece', reused: true });
  record(start, { ...step, kind: 'listen', error: 'not ready' });
  record(start, { ...step, kind: 'listen' });
  expect(record(start, { type: 'scoreWritten' })).toMatchObject({
    scores: 1, listeningClips: 1, queries: 2, resolved: 2, adopted: 1, lookupChars: 600, mainLookupChars: 100,
    pieceReads: 1, pieceReused: 1, firstDraftMs: expect.any(Number), firstBindingMs: expect.any(Number),
    pickerStartedMs: expect.any(Number), firstScoreMs: expect.any(Number),
  });
});

it('persists both Codex role preferences and rejects unsupported effort names', async () => {
  const file = join(await temp(), 'settings.json');
  const openai = { mainModel: 'model-one', effort: 'ultra', pickerModel: 'model-two', pickerEffort: 'medium' };
  const agent = { engine: 'codex', openai };
  await codexSettings(agent, file, {}, true);
  await expect(codexSettings({ ...agent, openai: { ...openai, effort: 'bad' } }, file)).rejects.toThrow('invalid_agent');
  expect(await defaultAgent(file)).toEqual(agent);
});

it.each(['deepseek-flash', 'deepseek-v4-pro'] as const)('bridges %s reads by turn, rejects stale replies and allows retry', async model => {
  let read: ((takes?: number[]) => Promise<string>) | undefined;
  const service = new MusicService(await temp(), {
    defaultAgent: async () => ({ engine: 'codex', provider: 'deepseek', model }),
    deepSeekKey: 'mock', runtime: () => ({
      async open(_id, _score, _locale, _web, _options, reader) { read = reader; return 'thread'; },
      async latest() { return undefined; }, async revert() {}, async close() {},
      async run(_text, _signal, started, _emit, media) {
        await started('turn');
        expect(media?.recordings).toBeUndefined();
        await expect(read!([2])).rejects.toThrow('missing');
        expect(await read!([2])).toBe('notes');
        return 'ok';
      },
    }),
  });
  let previous = '';
  await service.turn({ ...input, hummingReader: true }, event => {
    if (event.type === 'readHumming') {
      expect(event.takes).toEqual([2]);
      const finish = (token: string) => service.finishHumming(input.sessionId, input.messageId, token, previous ? 'notes' : 'missing', !previous);
      expect(() => finish(previous)).toThrow('stale_humming');
      finish(event.token);
      expect(() => finish(event.token)).toThrow('stale_humming');
      previous = event.token;
    }
    if (event.type === 'candidate') service.accept(input.sessionId, input.messageId, { ...input, token: event.token });
  });
  expect(previous).toBeTruthy();
});
