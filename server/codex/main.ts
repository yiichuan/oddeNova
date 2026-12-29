import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdir, symlink, unlink, readlink } from 'node:fs/promises';
import { MusicService } from './service';
import { listen } from './http';
import { AppRuntime, localEnvironment } from './runtime';
import { defaultAgent } from './settings';
import { Rpc } from './rpc';
import { attachDecisionLogger } from './diagnostics';

const detachDecisionLogger = attachDecisionLogger();

const deepSeekKey = process.env.DEEPSEEK_API_KEY?.trim();
delete process.env.DEEPSEEK_API_KEY;
const root = join(homedir(), '.oddenova', 'workspaces');
await mkdir(root, { recursive: true, mode: 0o700 });
const lock = join(root, '.service');
const pid = String(process.pid);
try {
  await symlink(pid, lock);
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  const owner = Number(await readlink(lock));
  if (!Number.isSafeInteger(owner) || owner <= 0) throw Error('无效的服务锁');
  try {
    process.kill(owner, 0);
    throw Error('本机已有音乐服务');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
  await unlink(lock);
  await symlink(pid, lock);
}
try {
  const rpc = new Rpc(root);
  let login: string;
  try {
    login = await rpc.initialize();
    console.log('Codex 登录方式', login);
  } catch {
    login = 'unavailable';
  } finally {
    await rpc.close();
  }
  const environment = localEnvironment(root, login);
  const service = new MusicService(root, {
    deepSeekKey,
    runtime: (cwd, ds) => new AppRuntime(cwd, environment.opened, undefined, ds),
    defaultAgent,
  });
  const api = await listen(service, Number(process.env.NOVA_PORT ?? 0), process.env.NOVA_TOKEN, async (path, res) => {
    if (path !== '/environment') return true;
    res.end(JSON.stringify(environment.read()));
    return false;
  });
  console.log('nova local', api.url);
  if (process.send) process.send({ url: api.url, token: api.token });
  else if (!process.env.NOVA_TOKEN) console.log('本机临时令牌，请勿分享', api.token);
  await new Promise<void>((done) => {
    if (process.send) {
      process.once('disconnect', done);
      if (!process.connected) done();
    }
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
  await api.close();
  await service.drain();
  if (process.connected) process.disconnect();
} finally {
  detachDecisionLogger();
  if ((await readlink(lock)) === pid) await unlink(lock);
}
