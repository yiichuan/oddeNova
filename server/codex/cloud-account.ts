import type { ServerResponse } from 'node:http';
import { Rpc } from './rpc';

type Login = { type: string; loginId: string; verificationUrl: string; userCode: string };
type Connection = Pick<Rpc, 'connect' | 'account' | 'request' | 'close' | 'on'>;

// One instance per administrator VM. Keep the login RPC alive while the
// administrator switches tabs. Music operations use their own fresh RPCs.
export function accountGate(create: () => Connection) {
  let pending: { rpc: Connection; login: Login; timer: NodeJS.Timeout } | undefined;
  let active = 0;
  let queue = Promise.resolve();
  function clear(rpc: Connection) {
    if (pending?.rpc !== rpc) return;
    clearTimeout(pending.timer);
    pending = undefined;
    void rpc.close().catch(() => {});
  }

  async function handle(path: string, res: ServerResponse) {
    const reply = (body: object, status = 200) => {
      res.writeHead(status).end(JSON.stringify(body));
      return false;
    };
    const control = ['/account', '/login', '/logout'].includes(path);
    if (!control) {
      if (pending) return reply({ error: 'chatgpt_required' }, 401);
      // The runtime checks account/read before opening every music thread.
      active++;
      res.once('close', () => active--);
      return true;
    }
    if (active && path !== '/account') return reply({ error: 'busy' }, 409);
    if (pending) {
      if (path !== '/logout') return reply({ state: 'pending', code: pending.login.userCode });
      const { rpc, login } = pending;
      try {
        await rpc.request('account/login/cancel', { loginId: login.loginId });
      } finally {
        clear(rpc);
      }
    }
    const rpc = create();
    try {
      await rpc.connect();
      if (path === '/logout') await rpc.request('account/logout', {});
      const account = await rpc.account();
      if (account?.type === 'chatgpt') {
        if (path === '/logout') throw Error();
        return reply({ state: 'connected', email: account.email, plan: account.planType });
      }
      if (path !== '/login') return reply({ state: 'offline' });
      const login = await rpc.request<Login>('account/login/start', { type: 'chatgptDeviceCode' });
      if (login.type !== 'chatgptDeviceCode' || login.verificationUrl !== 'https://auth.openai.com/codex/device'
        || !/^[A-Z0-9-]{4,32}$/i.test(login.userCode)) throw Error();
      pending = { rpc, login, timer: setTimeout(() => clear(rpc), 15 * 60_000).unref() };
      rpc.on('event', (method, params) => {
        if (method === 'account/login/completed' && params.loginId === login.loginId) clear(rpc);
      });
      rpc.on('disconnected', () => clear(rpc));
      return reply({ state: 'pending', code: login.userCode });
    } catch {
      return reply({ error: 'account_failed' }, 502);
    } finally {
      if (pending?.rpc !== rpc) await rpc.close().catch(() => {});
    }
  }
  return (path: string, res: ServerResponse) => {
    const result = queue.then(() => handle(path, res));
    queue = result.then(() => {}, () => {});
    return result;
  };
}
