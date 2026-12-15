import type { MusicStep } from '../../src/lib/codex-progress';
import { toolSteps } from './progress';
import { dirname, resolve } from 'node:path';
import { audioQueue } from './audio';
import { Rpc } from './rpc';

export type Progress =
  | MusicStep
  | { type: 'commentary'; text: string }
  | { type: 'text'; delta: string }
  | { type: 'activity'; kind: string; stage: 'started' | 'completed'; command?: string; files?: string[] };
export interface Runtime {
  open(threadId?: string): Promise<string>;
  latest(): Promise<string | undefined>;
  run(
    text: string,
    signal: AbortSignal,
    started: (id: string) => Promise<void>,
    emit: (event: Progress) => void,
  ): Promise<string>;
  revert(turnId: string): Promise<void>;
  close(): Promise<void>;
}
type Item = {
  type: string;
  output?: unknown;
  phase?: string;
  text?: string;
  command?: string;
  changes?: { path: string }[];
};
type Turn = {
  id: string;
  status: string;
  error?: { message: string; codexErrorInfo?: unknown };
  items?: Item[];
};
type Event = { threadId: string; turnId?: string; turn?: Turn; item?: Item; delta?: string };
const root = resolve(import.meta.dirname, '../..');

export const listeningInstructions = `## 在 oddeNova 中试听与修改
创作或调整音乐时，选最能体现用户要求的一段实际试听，听主次、律动与音色是否符合目标。根据听到的问题修改，再听同一段比较，保留更符合要求的版本。纯讨论或用户要求跳过试听时直接回应。只描述实际收到的音频范围，试听失败时说明限制。网页内可直接播放作品，回复不附试听链接。
在 functions.exec 中用以下方式把 nova listen 的音频送入当前对话，按需调整起点和时长（秒）。不要把音频字符串作为文本输出。
const r = await tools.exec_command({cmd:'nova listen --start 0 --seconds 8',yield_time_ms:30000,max_output_tokens:300000}); if(r.exit_code===0 && r.output.startsWith('data:audio/')) audio(r.output.trim()); else text(r.session_id ?? r.output.slice(0,200))`;

async function profile(rpc: Rpc, cwd: string, queue: string) {
  const { config } = await rpc.request<{ config: { mcp_servers?: object; plugins?: object } }>(
    'config/read',
    { includeLayers: false },
  );
  const disabled = (entries?: object) =>
    Object.fromEntries(Object.keys(entries ?? {}).map((key) => [key, { enabled: false }]));
  const bin = dirname(process.execPath);
  const filesystem: Record<string, unknown> = {
    ':minimal': 'read',
    ':workspace_roots': {
      '.': 'write',
      '.git': 'read',
      '.agents': 'read',
      'AGENTS.md': 'read',
      '.codex': 'deny',
      '.gitignore': 'read',
    },
    [bin]: 'read',
    [queue]: 'write',
    ...(process.platform === 'darwin' ? { '/System/Library/OpenSSL/openssl.cnf': 'read' } : {}),
  };
  for (const path of [
    'music',
    'src',
    'node_modules',
    'public/sample-annotations',
    'package.json',
    'tsconfig.json',
    'server/vcsl-proxy.ts',
  ])
    filesystem[resolve(root, path)] = 'read';
  return {
    cwd,
    modelProvider: 'openai',
    developerInstructions: listeningInstructions,
    permissions: 'nova',
    approvalPolicy: 'never',
    config: {
      permissions: { nova: { filesystem, network: { enabled: false } } },
      web_search: 'disabled',
      features: { apps: false, multi_agent: false, file_backed_tool_audio: true },
      mcp_servers: disabled(config.mcp_servers),
      plugins: disabled(config.plugins),
      shell_environment_policy: {
        inherit: 'none',
        set: {
          PATH: [resolve(root, 'music'), bin, '/usr/bin', '/bin', '/usr/sbin'].join(':'),
          NOVA_AUDIO_QUEUE: queue,
          HOME: cwd,
          TMPDIR: queue,
          LANG: 'en_US.UTF-8',
        },
      },
    },
  };
}

export class AppRuntime implements Runtime {
  private rpc: Rpc;
  private report?: (step: MusicStep) => void;
  private id = '';
  private queue?: Awaited<ReturnType<typeof audioQueue>>;
  private readonly cwd: string;
  constructor(cwd: string) {
    this.cwd = cwd;
    this.rpc = new Rpc(cwd);
  }
  async open(threadId?: string) {
    await this.rpc.initialize();
    this.queue = await audioQueue(this.cwd, (step) => this.report?.(step));
    const params = await profile(this.rpc, this.cwd, this.queue.dir);
    const r = await this.rpc.request<{
      thread: { id: string; historyMode: string };
      cwd: string;
      modelProvider: string;
      approvalPolicy: string;
      activePermissionProfile?: { id: string };
      sandbox: { networkAccess: boolean };
      instructionSources: string[];
    }>(
      threadId ? 'thread/resume' : 'thread/start',
      threadId
        ? { ...params, threadId, excludeTurns: true }
        : { ...params, historyMode: 'paginated', ephemeral: false },
    );
    if (
      r.thread.historyMode !== 'paginated' ||
      r.cwd !== this.cwd ||
      r.modelProvider !== 'openai' ||
      (threadId && threadId !== r.thread.id) ||
      r.activePermissionProfile?.id !== 'nova' ||
      r.approvalPolicy !== 'never' ||
      r.sandbox.networkAccess ||
      !r.instructionSources.includes(resolve(this.cwd, 'AGENTS.md'))
    )
      throw Error('Codex 未加载指定工程、权限或历史模式');
    this.id = r.thread.id;
    return this.id;
  }
  async latest() {
    const r = await this.rpc.request<{ data: Turn[] }>('thread/turns/list', {
      threadId: this.id,
      limit: 1,
      sortDirection: 'desc',
      itemsView: 'notLoaded',
    });
    return r.data[0]?.id;
  }
  async revert(turnId: string) {
    await this.rpc.request('thread/revert', { threadId: this.id, beforeTurnId: turnId });
  }
  async run(
    text: string,
    signal: AbortSignal,
    started: (id: string) => Promise<void>,
    emit: (event: Progress) => void,
  ) {
    signal.throwIfAborted();
    this.report = emit;
    const done = Promise.withResolvers<Turn>();
    // Disconnection may race the response to turn/start.
    void done.promise.catch(() => {});
    let id = '',
      answer = '',
      fallback = '';
    const disconnected = (e: Error) => done.reject(e);
    const event = (method: string, p: Event) => {
      if (p?.threadId !== this.id) return;
      if (method === 'turn/started' && p.turn && !id) id = p.turn.id;
      if (!id || id !== (p.turnId ?? p.turn?.id)) return;
      if (method === 'turn/completed' && p.turn) done.resolve(p.turn);
      if (method === 'item/agentMessage/delta' && p.delta) emit({ type: 'text', delta: p.delta });
      const item = p.item;
      if (!item || !['item/started', 'item/completed'].includes(method)) return;
      if (item.type === 'agentMessage' && item.text) {
        if (method !== 'item/completed') return;
        if (item.phase === 'commentary') {
          emit({ type: 'commentary', text: item.text });
          return;
        }
        fallback = item.text;
        if (item.phase === 'final_answer') answer = item.text;
      }
      if (item.type === 'functionCallOutput' && method === 'item/completed') {
        for (const step of toolSteps(item.output)) emit(step);
      }
      if (['commandExecution', 'fileChange'].includes(item.type))
        emit({
          type: 'activity',
          kind: item.type,
          stage: method === 'item/started' ? 'started' : 'completed',
          command: item.command?.slice(0, 2000),
          files: item.changes?.map((x) => x.path),
        });
    };
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      timer = setTimeout(() => done.reject(Error('Codex 未确认中断')), 10000);
      void this.rpc.request('turn/interrupt', { threadId: this.id, turnId: id }).catch(disconnected);
    };
    this.rpc.on('event', event).on('disconnected', disconnected);
    try {
      const { turn } = await this.rpc.request<{ turn: Turn }>('turn/start', {
        threadId: this.id,
        input: [{ type: 'text', text, text_elements: [] }],
      });
      id = turn.id;
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      await started(id);
      const result = await done.promise;
      signal.throwIfAborted();
      if (result.status !== 'completed') {
        if (result.error?.codexErrorInfo === 'usageLimitExceeded') throw Error('usage_limit_exceeded');
        throw Error(result.error?.message || result.status);
      }
      return (
        answer ||
        fallback ||
        result.items?.findLast((x) => x.type === 'agentMessage' && x.phase !== 'commentary')?.text ||
        ''
      );
    } finally {
      this.report = undefined;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      this.rpc.off('event', event).off('disconnected', disconnected);
    }
  }
  async close() {
    try {
      await this.rpc.close();
    } finally {
      await this.queue?.close();
    }
  }
}
