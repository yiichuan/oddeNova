import { agentTools } from '../../shared/codex-files';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter, once } from 'node:events';
import { resolve, dirname } from 'node:path';
import { lstat, mkdir } from 'node:fs/promises';

export function codexCommand() {
  // Vercel's non-root user inherits capabilities that bubblewrap refuses.
  // Drop them before Codex runs, including for every subprocess it starts.
  const args = ['app-server', '--stdio'];
  return process.env.NOVA_CHATGPT_ONLY === '1'
    ? { cmd: '/usr/bin/setpriv', args: ['--inh-caps=-all', '--ambient-caps=-all', '--bounding-set=-all', '--no-new-privs',
        resolve(import.meta.dirname, '../../.tools/node_modules/.bin/codex'), ...args] }
    : { cmd: 'codex', args };
}

export async function prepareCloudWorkspace(cwd: string) {
  if (process.env.NOVA_CHATGPT_ONLY !== '1') return;
  // Give the deny mount a real directory, including on pre-upgrade projects.
  const path = resolve(cwd, '.codex');
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !(await lstat(path)).isDirectory()) throw error;
  }
}

type Message = Record<string, unknown>;
type Pending = { resolve: (data: unknown) => void; reject: (err: Error) => void };
export class Rpc extends EventEmitter {
  private seq = 0;
  private pending = new Map<number, Pending>();
  private failure?: Error;
  private child;
  constructor(cwd: string) {
    super();
    const bin = resolve(import.meta.dirname, '../..', agentTools);
    const env = {
      ...process.env,
      PATH: [bin, dirname(process.execPath), process.env.PATH].join(':'),
    } as NodeJS.ProcessEnv;
    delete env.NOVA_TOKEN;
    const { cmd, args } = codexCommand();
    this.child = spawn(cmd, args, { cwd, env });
    const fail = (err: Error) => {
      if (this.failure) return;
      this.failure = err;
      for (const op of this.pending.values()) op.reject(err);
      this.pending.clear();
      this.emit('disconnected', err);
    };
    this.child.on('error', fail);
    this.child.stdin.on('error', fail);
    this.child.stderr.resume();
    this.child.on('exit', () => fail(Error('Codex App Server 已退出')));
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.method) {
          if (msg.id != null) {
            // No interactive permissions or external integrations in the music service.
            this.send({ id: msg.id, error: { code: -32601, message: 'Unsupported request' } });
          } else this.emit('event', msg.method, msg.params);
          return;
        }
        const op = this.pending.get(msg.id);
        if (!op) return;
        this.pending.delete(msg.id);
        if (msg.error) op.reject(Error(msg.error.message));
        else op.resolve(msg.result);
      } catch (e) {
        fail(e as Error);
      }
    });
  }
  private send(msg: Message) {
    this.child.stdin.write(JSON.stringify(msg) + '\n');
  }
  async request<T>(method: string, params: Message = {}): Promise<T> {
    if (this.failure) throw this.failure;
    const id = ++this.seq;
    const op = Promise.withResolvers<unknown>();
    this.pending.set(id, op);
    const timer = setTimeout(() => op.reject(Error('Codex RPC 超时 ' + method)), 45_000);
    try {
      this.send({ id, method, params });
      return (await op.promise) as T;
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }
  async connect() {
    await this.request('initialize', {
      clientInfo: { name: 'nova_music', version: '1.0' },
      capabilities: { experimentalApi: true },
    });
    this.send({ method: 'initialized', params: {} });
  }
  async account() {
    const { account } = await this.request<{ account: { type: string; email?: string; planType?: string } | null }>('account/read', {
      refreshToken: false,
    });
    return account;
  }
  async initialize() {
    await this.connect();
    const account = await this.account();
    if (process.env.NOVA_CHATGPT_ONLY === '1' && account?.type !== 'chatgpt') throw Error('chatgpt_required');
    if (!account || !['chatgpt', 'apiKey'].includes(account.type))
      throw Error('请先使用 codex login 登录 OpenAI');
    return account.type;
  }
  async close() {
    if (this.child.exitCode !== null || this.child.signalCode || !this.child.pid) return;
    const exited = once(this.child, 'exit');
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 2500);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }
}
