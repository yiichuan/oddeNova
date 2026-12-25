import { mkdirSync } from 'node:fs';
import type { CodexDeepSeek } from '../../shared/studio-agent';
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
export type DeepSeekRuntime = Pick<CodexDeepSeek, 'model' | 'options'> & { key?: string; home?: string; relay?: { url: string; token: string } };
export interface ToolRequest {
  threadId: string;
  turnId: string;
  tool: string;
  namespace?: string | null;
  arguments: Record<string, unknown>;
}
export type ToolResponse = { success: boolean; text: string };

export class Rpc extends EventEmitter {
  onTool?: (request: ToolRequest) => Promise<ToolResponse>;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private failure?: Error;
  private child;
  constructor(cwd: string, deepSeek?: DeepSeekRuntime) {
    super();
    const env = {
      ...process.env,
      PATH: [dirname(process.execPath), process.env.PATH].join(':'),
    } as NodeJS.ProcessEnv;
    delete env.NOVA_TOKEN;
    delete env.DEEPSEEK_API_KEY;
    const { cmd, args } = codexCommand();
    if (deepSeek) {
      // Keep provider history and credentials separate from the user's ChatGPT profile.
      env.CODEX_HOME = deepSeek.home ?? resolve(cwd, '../codex-deepseek');
      mkdirSync(env.CODEX_HOME, { recursive: true, mode: 0o700 });
      delete env.OPENAI_API_KEY;
      delete env.CODEX_API_KEY;
      delete env.OPENAI_BASE_URL;
      // Reopening history for a rollback never starts a model turn.
      env.DEEPSEEK_API_KEY = deepSeek.relay?.token ?? deepSeek.key ?? 'offline-rewind';
      args.push('-c', 'model_provider="deepseek"', '-c', 'model="' + deepSeek.model + '"',
        '-c', `model_providers.deepseek={ name="DeepSeek", base_url="${deepSeek.relay?.url ?? 'https://api.deepseek.com/'}", wire_api="responses", env_key="DEEPSEEK_API_KEY", supports_standalone_web_search=true }`,
        '-c', 'features.standalone_web_search=true');
    }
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
            if (msg.method === 'item/tool/call' && this.onTool) {
              const respond = ({ success, text }: ToolResponse) => {
                if (!this.failure && this.child.stdin.writable) this.send({
                  id: msg.id, result: { success, contentItems: [{ type: 'inputText', text }] },
                });
              };
              void this.onTool(msg.params).then(respond, () => respond({ success: false, text: 'Tool unavailable' }));
              return;
            }
            // Reject interactive permissions and unrelated server requests.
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
    const result = new Promise<unknown>((resolve, reject) => this.pending.set(id, { resolve, reject }));
    const timer = setTimeout(() => this.pending.get(id)?.reject(Error('Codex RPC 超时 ' + method)), 45_000);
    try {
      this.send({ id, method, params });
      return (await result) as T;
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
