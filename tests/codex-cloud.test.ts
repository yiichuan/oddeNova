import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { APIError, Sandbox } from '@vercel/sandbox';
import { CloudModels } from '../server/codex/cloud-models';
import { accountGate } from '../server/codex/cloud-account';
import { listen } from '../server/codex/http';
import { defaultAgent, codexSettings } from '../server/codex/settings';
import { MusicService } from '../server/codex/service';
import { codexCommand, prepareCloudWorkspace, Rpc } from '../server/codex/rpc';
import { launchSettings, type Runtime } from '../server/codex/runtime';
import { deleteCloudWorkspace, frames } from '../server/codex-gateway';
import { Project } from '../server/codex/project';
import handler from '../api/official/v1/chat/completions';
import { authenticateUser } from '../server/session-utils';
import { cloudPost } from '../src/services/cloud-codex';
import { getAccessToken } from '../src/services/auth-service';

vi.mock('../server/session-utils', () => ({ authenticateUser: vi.fn() }));
vi.mock('../src/services/auth-service', () => ({ getAccessToken: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('keeps the isolated thread profile on ChatGPT workspace config reload', () => {
  vi.stubEnv('NOVA_CHATGPT_ONLY', '1');
  const { config, permissions } = launchSettings('/tmp/song', '/tmp/queue');
  expect(config.default_permissions).toBe(permissions);
  expect(config.permissions).toHaveProperty(permissions + '.network.enabled', false);
  const paths = config.permissions.nova.filesystem;
  expect(paths[join(process.cwd(), '.tools/node_modules/@openai')]).toBe('read');
  expect(paths[join(process.cwd(), '.nova-codex')]).toBeUndefined();
});

it('denies non-admins before provisioning and derives sandbox identity only from verified users', async () => {
  vi.stubEnv('CODEX_SANDBOX_SNAPSHOT', 'template');
  vi.stubEnv('CONSOLE_ADMIN_USER_IDS', 'alice,bob');
  const get = vi.spyOn(Sandbox, 'get').mockRejectedValue(Error('offline'));
  const req = { headers: { 'content-type': 'application/json' }, method: 'POST',
    query: { resource: 'console', codex: 'login' }, body: { userId: 'alice', name: 'chosen' } } as unknown as VercelRequest;
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), end: vi.fn(), json: vi.fn() } as unknown as VercelResponse;
  for (const id of ['guest', 'alice', 'bob', 'alice']) {
    vi.mocked(authenticateUser).mockResolvedValue({ user: { id } } as Awaited<ReturnType<typeof authenticateUser>>);
    await handler(req, res);
  }
  expect(res.status).toHaveBeenNthCalledWith(1, 404);
  const names = get.mock.calls.map(([p]) => p.name);
  expect(names).toHaveLength(3);
  expect(names[0]).toEqual(names[2]);
  expect(names[0]).not.toEqual(names[1]);
  expect(names[0]).toMatch(/^nova-[a-f0-9]{32}$/);
});

it('does not provision a sandbox for cleanup or expose workspace deletion through the public gateway', async () => {
  vi.stubEnv('CODEX_SANDBOX_SNAPSHOT', 'template');
  vi.stubEnv('CONSOLE_ADMIN_USER_IDS', 'alice');
  const missing = Object.assign(Object.create(APIError.prototype), { response: { status: 404 } });
  const get = vi.spyOn(Sandbox, 'get').mockRejectedValueOnce(missing).mockRejectedValue(Error('offline'));
  const create = vi.spyOn(Sandbox, 'create').mockRejectedValue(Error('unexpected create'));
  vi.mocked(authenticateUser).mockResolvedValue({ user: { id: 'alice' } } as Awaited<ReturnType<typeof authenticateUser>>);
  const req = { headers: { 'content-type': 'application/json' }, method: 'POST',
    query: { resource: 'console', codex: 'delete-workspace' }, body: { id: 'song' } } as unknown as VercelRequest;
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), end: vi.fn() } as unknown as VercelResponse;
  await handler(req, res);
  expect(res.status).toHaveBeenCalledWith(404);
  expect(get).not.toHaveBeenCalled();
  await expect(deleteCloudWorkspace('alice', 'song')).resolves.toBeUndefined();
  await expect(deleteCloudWorkspace('alice', 'song')).rejects.toThrow('offline');
  expect(create).not.toHaveBeenCalled();
});

it('survives split encrypted command logs, keeps login alive and disconnects only after music requests finish', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nova-cloud-'));
  let connected = false;
  const request = vi.fn(async (method: string, params: { cursor?: string }): Promise<unknown> => {
    if (method === 'model/list') return params.cursor
      ? { data: [{ model: 'second' }], nextCursor: null }
      : { data: [{ model: 'first', isDefault: true }, { model: 'hidden', hidden: true }], nextCursor: 'more' };
    if (method === 'account/logout') connected = false;
    return { type: 'chatgptDeviceCode', verificationUrl: 'https://auth.openai.com/codex/device', loginId: 'login', userCode: 'TEST-1234' };
  });
  const rpc = Object.assign(new EventEmitter(), {
    connect: vi.fn(), account: async () => connected ? { type: 'chatgpt', email: 'me@example.org', planType: 'plus' } : null,
    close: vi.fn(async () => {}), request,
  });
  const finish = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const service = { status: async () => { started.resolve(); await finish.promise; return { latest: null }; } };
  const file = join(home, 'nova-model');
  const hash = 'a'.repeat(64);
  const song = join(home, hash, 'song');
  await mkdir(song, { recursive: true });
  await writeFile(join(song, 'piece.js'), 'note("a")');
  const api = await listen(service as unknown as MusicService, 0, undefined,
    accountGate(() => rpc as unknown as Rpc, new CloudModels(file)), { root: home, latest: () => song });
  try {
    await writeFile(join(home, '.nova-endpoint'), JSON.stringify(api));
    const run = async (route: string, body: object = { sessionId: 's' }) => {
      const key = randomBytes(32);
      const proc = spawn(process.execPath, ['server/codex/cloud-relay.mjs'], { env: { HOME: home } });
      proc.stdin.end(JSON.stringify({ key: key.toString('base64'), route, body }));
      async function* logs() {
        for await (const chunk of proc.stdout) {
          expect(String(chunk)).not.toContain('TEST-1234');
          for (const data of String(chunk).match(/.{1,10}/g)!) yield { stream: 'stdout', data };
        }
      }
      const output = [];
      for await (const frame of frames(logs(), key)) output.push(frame);
      return [Number(output.shift()), JSON.parse(Buffer.concat(output).toString())];
    };
    expect(await run('login')).toEqual([200, { state: 'pending', code: 'TEST-1234' }]);
    rpc.emit('event', 'account/login/completed', { loginId: 'another' });
    expect(await run('account')).toEqual([200, { state: 'pending', code: 'TEST-1234' }]);
    expect(await run('turn')).toEqual([401, { error: 'chatgpt_required' }]);
    expect(await run('model', { model: 'second' })).toEqual([401, { error: 'chatgpt_required' }]);
    connected = true;
    rpc.emit('event', 'account/login/completed', { loginId: 'login' });
    const settings = { models: ['first', 'second'], defaultModel: 'first', selected: '' };
    expect(await run('account')).toEqual([200, { state: 'connected', email: 'me@example.org', plan: 'plus', settings }]);
    expect(await run('files', { path: ['songs'] })).toMatchObject([200, { root: home, latest: song, entries: [{ name: hash }] }]);
    expect(await run('files', { path: ['songs', hash, 'piece.js'] })).toMatchObject([200, { content: 'note("a")' }]);
    expect(await run('files', { path: ['samples'] })).toMatchObject([200, {
      root: expect.stringMatching(/public\/sample-annotations$/), entries: expect.arrayContaining([{ name: 'guide.json', directory: false,
        size: expect.any(Number), modified: expect.any(Number) }]),
    }]);
    for (const path of [['src'], ['knowledge', '..'], ['samples', 'other.json'], ['songs', hash, '..'], ['songs', '.nova-endpoint']]) {
      expect(await run('files', { path })).toEqual([404, { error: 'file_unavailable' }]);
    }
    expect((await run('model', { model: 'second' }))[1].settings.selected).toBe('second');
    expect(await run('model', { model: 'hidden' })).toEqual([400, { error: 'model_unavailable' }]);
    expect((await run('model', {}))[0]).toBe(400);
    const restored = new CloudModels(file);
    expect(await restored.resolve(rpc as unknown as Rpc)).toBe('second');
    request.mockResolvedValueOnce({ data: [{ model: 'first', isDefault: true }], nextCursor: null });
    await expect(restored.resolve(rpc as unknown as Rpc)).rejects.toThrow('model_unavailable');
    request.mockRejectedValueOnce(Error('catalog offline'));
    expect(await run('account')).toMatchObject([200, { state: 'connected', settings: null }]);
    expect((await run('model', { model: '' }))[1].settings).toEqual(settings);
    expect(await restored.resolve(rpc as unknown as Rpc)).toBe('first');
    const status = run('status');
    await started.promise;
    expect(await run('model', { model: 'second' })).toEqual([409, { error: 'busy' }]);
    expect(await run('logout')).toEqual([409, { error: 'busy' }]);
    finish.resolve();
    expect(await status).toEqual([200, { latest: null }]);
    expect(await run('logout')).toEqual([200, { state: 'offline' }]);
    await run('login');
    expect(await run('logout')).toEqual([200, { state: 'offline' }]);
    expect(request).toHaveBeenCalledWith('account/login/cancel', { loginId: 'login' });
  } finally {
    finish.resolve();
    await api.close();
    await rm(home, { recursive: true, force: true });
  }
});

it('pins the request to the current owner and splits large UTF-8 turns below the gateway limit', async () => {
  const send = vi.fn(async (_url: string, _options: RequestInit) => new Response('{}'));
  vi.stubGlobal('fetch', send);
  const body = { sessionId: JSON.stringify(['user:alice', 'song']), text: '音'.repeat(1_400_000) };
  vi.mocked(getAccessToken).mockResolvedValueOnce(null).mockResolvedValue('token');
  const signal = AbortSignal.timeout(5000);
  expect((await cloudPost('turn', body, signal)).status).toBe(401);
  expect(send).not.toHaveBeenCalled();
  await cloudPost('turn', body, signal);
  expect(getAccessToken).toHaveBeenCalledWith('alice');
  expect(send.mock.calls.map(([url]) => url.split('=')[1])).toEqual(['chunk', 'chunk', 'turn']);
  const payloads = send.mock.calls.map(([, options]) => {
    expect(String(options.body).length).toBeLessThan(4_500_000);
    return JSON.parse(String(options.body));
  });
  expect(payloads[2].parts).toEqual({ id: payloads[0].id, count: 2 });
  expect(Buffer.concat(payloads.slice(0, 2).map(p => Buffer.from(p.data, 'base64'))).toString() === JSON.stringify(body)).toBe(true);
});

it('drops inherited VM privileges and prepares a real deny mount on new and existing cloud projects only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nova-cap-'));
  const mount = join(root, '.codex');
  try {
    vi.stubEnv('NOVA_CHATGPT_ONLY', '');
    expect(codexCommand()).toEqual({ cmd: 'codex', args: ['app-server', '--stdio'] });
    await prepareCloudWorkspace(root);
    await expect(lstat(mount)).rejects.toMatchObject({ code: 'ENOENT' });
    vi.stubEnv('NOVA_CHATGPT_ONLY', '1');
    expect(codexCommand()).toEqual({
      cmd: '/usr/bin/setpriv',
      args: ['--inh-caps=-all', '--ambient-caps=-all', '--bounding-set=-all', '--no-new-privs',
        join(process.cwd(), '.tools/node_modules/.bin/codex'), 'app-server', '--stdio'],
    });
    await prepareCloudWorkspace(root);
    await prepareCloudWorkspace(root);
    expect((await lstat(mount)).isDirectory()).toBe(true);
    await rm(mount, { recursive: true });
    await symlink(root, mount);
    await expect(prepareCloudWorkspace(root)).rejects.toMatchObject({ code: 'EEXIST' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('refuses API key fallback in the cloud while preserving local API key support', async () => {
  const rpc = Object.assign(Object.create(Rpc.prototype), {
    connect: vi.fn(), account: async () => ({ type: 'apiKey' }),
  }) as Rpc;
  vi.stubEnv('NOVA_CHATGPT_ONLY', '1');
  await expect(rpc.initialize()).rejects.toThrow('chatgpt_required');
  vi.stubEnv('NOVA_CHATGPT_ONLY', '');
  await expect(rpc.initialize()).resolves.toBe('apiKey');
});

it('runs both Codex DeepSeek models through the admin gateway without ChatGPT and lists their workspaces', async () => {
  vi.stubEnv('CODEX_SANDBOX_SNAPSHOT', 'template');
  vi.stubEnv('CONSOLE_ADMIN_USER_IDS', 'alice');
  vi.stubEnv('DEEPSEEK_API_KEY', '');
  vi.mocked(authenticateUser).mockResolvedValue({ user: { id: 'alice' } } as Awaited<ReturnType<typeof authenticateUser>>);
  const home = await mkdtemp(join(tmpdir(), 'nova-codex-'));
  const root = join(home, 'workspaces');
  const file = join(home, 'settings.json');
  await mkdir(root);
  let reader: Parameters<Runtime['open']>[5];
  const runtime = vi.fn((_cwd: string, ds?: { model: string }): Runtime => ({
    openedModel: ds?.model, open: async (_thread, _score, _locale, _web, _options, read) => {
      reader = read;
      return 'thread';
    }, latest: async () => undefined, close: async () => {}, revert: async () => {},
    run: async (_text: string, _signal: AbortSignal, start: (id: string) => Promise<void>) => {
      await start('turn');
      if (reader) expect(await reader([2])).toEqual('{"takes":[{"take":2}]}');
      return 'done';
    },
  }));
  const service = new MusicService(root, {
    defaultAgent: () => defaultAgent(file), acceptTimeout: 3000, runtime,
  });
  const api = await listen(service, 0, undefined,
    accountGate(() => { throw Error('unexpected ChatGPT'); }, new CloudModels(join(home, 'model'))), {
      root, latest: () => undefined,
      settings: (agent, configured) => codexSettings(agent, file, { PATH: home }, configured),
    });
  try {
    await writeFile(join(home, '.nova-endpoint'), JSON.stringify(api));
    const vm = {
      runCommand({ cmd, args, stdin }: { cmd: string; args: string[]; stdin: NodeJS.ReadableStream }) {
        if (cmd === 'flock') return {};
        const child = spawn(process.execPath, args, { env: { HOME: home } });
        const exit = new Promise(resolve => child.once('exit', resolve));
        stdin.pipe(child.stdin);
        return {
          async *logs() {
            for await (const chunk of child.stdout) yield { stream: 'stdout', data: String(chunk) };
          },
          wait: async () => ({ exitCode: await exit }),
        };
      },
    } as unknown as Awaited<ReturnType<typeof Sandbox.create>>;
    const missing = Object.assign(Object.create(APIError.prototype), { response: { status: 404 } });
    vi.spyOn(Sandbox, 'get').mockRejectedValueOnce(missing).mockRejectedValueOnce(missing).mockResolvedValue(vm);
    const create = vi.spyOn(Sandbox, 'create').mockResolvedValue(vm);
    const sessionId = JSON.stringify(['user:alice', 'song']);
    let reading: Promise<unknown> | undefined;
    const call = async (route: string, body: object): Promise<unknown> => {
      const req = { headers: { 'content-type': 'application/json' }, method: 'POST',
        query: { resource: 'console', codex: route }, body } as unknown as VercelRequest;
      let payload = '';
      const res = Object.assign(new EventEmitter(), {
        setHeader() {}, status() { return this; }, flushHeaders() {}, end() {},
        json(value: object) { payload = JSON.stringify(value); },
        write(chunk: Buffer) {
          payload += chunk.toString();
          if (route === 'turn' && payload.endsWith('\n')) {
            const lastLine = payload.trim().split('\n').filter(Boolean).at(-1);
            if (!lastLine) return;
            const event = JSON.parse(lastLine);
            if (event.type === 'readHumming') {
              expect(event.takes).toEqual([2]);
              reading = call('humming', { sessionId: (body as { sessionId: string }).sessionId,
                messageId: 'one', token: event.token, result: '{"takes":[{"take":2}]}' });
            }
            if (event.type === 'candidate') service.accept((body as { sessionId: string }).sessionId, 'one', {
              token: event.token, revisionId: null, code: '',
            });
          }
        },
      });
      await handler(req, res as unknown as VercelResponse);
      expect(payload).not.toContain('test-server-secret');
      return JSON.parse(payload.trim().split('\n').at(-1)!);
    };
    const agent = { engine: 'codex', provider: 'deepseek', model: 'deepseek-flash',
      options: { effort: 'max', pickerModel: 'deepseek-v4-pro', pickerEffort: 'none' } };
    expect(await call('agent', {})).toMatchObject({ keyConfigured: false });
    expect(create).not.toHaveBeenCalled();
    vi.stubEnv('DEEPSEEK_API_KEY', 'test-server-secret');
    expect(await call('agent', { agent })).toEqual({ agent, keyConfigured: true });
    expect(create).toHaveBeenCalledTimes(1);
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    expect(await call('agent', { agent, keyConfigured: true })).toMatchObject({ error: 'deepseek_unavailable' });
    vi.stubEnv('DEEPSEEK_API_KEY', 'test-server-secret');
    const history = [{ role: 'user', content: 'hello' }];
    const input = { sessionId, history, messageId: 'one', code: '', revisionId: null, text: 'test',
      deepSeekKey: 'fake', adminId: 'bob' };
    expect(await call('turn', { ...input, sessionId: JSON.stringify(['user:bob', 'song']) }))
      .toMatchObject({ error: 'deepseek_admin_required' });
    expect(await call('turn', input)).toMatchObject({ type: 'completed' });
    expect(runtime).toHaveBeenCalledWith(expect.any(String), { model: agent.model, options: agent.options, key: 'test-server-secret' });
    runtime.mockClear();
    const codex = { engine: 'codex', provider: 'deepseek', model: 'deepseek-v4-pro' };
    expect(await call('agent', { agent: codex })).toMatchObject({ agent: codex });
    const song = { ...input, hummingReader: true, text: '', sessionId: JSON.stringify(['user:alice', 'second']) };
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    expect(await call('turn', song)).toMatchObject({ error: 'deepseek_unavailable' });
    expect(runtime).not.toHaveBeenCalled();
    vi.stubEnv('DEEPSEEK_API_KEY', 'test-server-secret');
    expect(await call('turn', song)).toMatchObject({ type: 'completed' });
    expect(await reading).toEqual({ received: true });
    expect(runtime).toHaveBeenCalledWith(expect.any(String), { model: codex.model, key: 'test-server-secret' });
    expect(await call('runs', {})).toMatchObject({ runs: [
      { engine: 'codex', source: 'thread', models: [codex.model] },
      { engine: 'codex', source: 'thread', models: [agent.model] },
    ] });
    expect(await call('files', { path: ['songs'] })).toMatchObject({
      entries: expect.arrayContaining([expect.objectContaining({ agent }), expect.objectContaining({ agent: codex })]),
    });
    // Exercise the actual relay and private HTTP server with only Sandbox mocked.
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    await deleteCloudWorkspace('alice', 'song');
    await expect(lstat(new Project(root, sessionId).dir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await service.status(song.sessionId)).messageIds).toEqual(['one']);
    expect(create).toHaveBeenCalledTimes(1);
  } finally {
    await service.drain();
    await api.close();
    await rm(home, { recursive: true, force: true });
  }
}, 20000);
