import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { lstat, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { Sandbox } from '@vercel/sandbox';
import { accountGate } from '../server/codex/cloud-account';
import { listen } from '../server/codex/http';
import type { MusicService } from '../server/codex/service';
import { codexCommand, prepareCloudWorkspace, Rpc } from '../server/codex/rpc';
import { launchSettings } from '../server/codex/runtime';
import { frames } from '../server/codex-gateway';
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

it('survives split encrypted command logs, keeps login alive and disconnects only after music requests finish', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nova-cloud-'));
  let connected = false;
  const request = vi.fn(async (method: string) => {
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
  const api = await listen(service as unknown as MusicService, 0, undefined, accountGate(() => rpc as unknown as Rpc));
  try {
    await writeFile(join(home, '.nova-endpoint'), JSON.stringify(api));
    const run = async (route: string) => {
      const key = randomBytes(32);
      const proc = spawn(process.execPath, ['server/codex/cloud-relay.mjs'], { env: { HOME: home } });
      proc.stdin.end(JSON.stringify({ key: key.toString('base64'), route, body: { sessionId: 's' } }));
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
    connected = true;
    rpc.emit('event', 'account/login/completed', { loginId: 'login' });
    expect(await run('account')).toEqual([200, { state: 'connected', email: 'me@example.org', plan: 'plus' }]);
    const status = run('status');
    await started.promise;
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
