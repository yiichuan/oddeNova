import { agentTools, agentKnowledge, agentSamples, sampleFiles } from '../../shared/codex-files';
import type { CodexEnvironment } from '../../shared/codex-environment';
import { materialGuidance, turnInput, type Materials } from './materials';
import type { ScoreTurn } from './score';
import type { MusicStep, ScoreEvent } from '../../src/lib/codex-progress';
import { toolSteps } from './progress';
import { dirname, resolve } from 'node:path';
import { audioQueue } from './audio';
import { prepareCloudWorkspace, Rpc } from './rpc';

export type Progress =
  | ScoreEvent
  | MusicStep
  | { type: 'commentary'; text: string }
  | { type: 'text'; delta: string }
  | { type: 'activity'; kind: string; stage: 'started' | 'completed'; sampleSearch?: boolean; command?: string; files?: string[] };
export interface Runtime {
  open(threadId?: string, score?: ScoreTurn, locale?: 'zh' | 'en', web?: boolean): Promise<string>;
  latest(): Promise<string | undefined>;
  run(
    text: string,
    signal: AbortSignal,
    started: (id: string) => Promise<void>,
    emit: (event: Progress) => void,
    media?: Materials,
  ): Promise<string>;
  revert(turnId: string): Promise<void>;
  close(): Promise<void>;
}
type Item = {
  type: string;
  action?: { type: string; url?: string; query?: string };
  query?: string;
  output?: unknown;
  phase?: string;
  text?: string;
  exitCode?: number | null;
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

const audioExample = `const r = await tools.exec_command({cmd:'nova listen --start 0 --seconds 8 --purpose "<purpose>"',yield_time_ms:30000,max_output_tokens:300000}); if(r.exit_code===0 && r.output.startsWith('data:audio/')) audio(r.output.trim()); else text(r.session_id ?? r.output.slice(0,200))`;

export const listeningInstructions = {
  zh: `## 按音乐判断决定是否试听
先判断还需要听清什么。用户要求试听，或需要听声音才能判断声部遮蔽、律动或衔接时，自主选取有代表性的片段。谱面和读数足以核对的改动（如指定速度）、纯讨论或用户要求跳过时，直接完成。按听感修改后可复听同一处比较。
用 --purpose 给听众说明要判断什么。听到音频后，把实际听感和取舍作为 feedback 随下一次写谱说明或定稿提交。仅评价或直接编辑代码前用 nova listen feedback 单独记录。复听后说清前后差别，未经复听只说调整目的。
只描述实际听到的范围。若无法感知音频，就停止重复试听，用谱面和读数核对可验证的部分，简述仍无法判断的听感。网页直接播放作品，回复不附试听链接。
在 functions.exec 中按下面的示例传递音频，按需填写目的、起点和时长（秒），避免输出音频字符串。
${audioExample.replace("<purpose>", "检查鼓进入后旋律是否清楚")}`,
  en: `## Listening for a musical decision
Decide what still needs to be heard. Select a representative passage when asked to listen or when judging masking, groove or transitions requires sound. Skip listening for discussion, when requested to skip, or when notation and measurements suffice, such as a specific tempo change. After an audible adjustment you may compare the same passage again.
Use --purpose to explain what to check. After hearing audio attach feedback with your observation and decision to the next write or finish. For evaluation alone or before a direct code edit use nova listen feedback. Compare only after listening again, otherwise describe the intended change.
Describe only what you heard. If you cannot perceive the audio, stop retrying, check what the score and measurements establish and briefly state what remains uncertain. Playback is in the studio. Omit preview links.
Use this functions.exec example to pass audio, adjusting the purpose, start and duration in seconds. Keep audio strings out of text.
${audioExample.replace("<purpose>", "Check melody clarity when drums enter")}`,
};

export const webWorkflow = {
  zh: `## 网页会话的创作流程
讨论和澄清直接回复。查询作品只读。创作时简述听感目标与要保留的部分，按需查风格和音色。用听众能听见的变化说明进度和下一步。省略内部技能、命令、文件名和查资料的过程，用户询问实现时再解释。
网页采用以下写法，替代独立工程的自由写入方式。先读 nova --help。涉及已有谱面时用 nova score show 核对本轮原稿和声部归属，工程中的旧谱文件仅供参考。
新作或重写曲式先用 nova score plan 单独提交段落和听感取舍，让用户在写谱前看到构思。收到曲式后用 nova score write 将有音高的声部写成 ABC，打击乐写成鼓谱。在 plan 里用 summary 和 rationale 说明目标与音乐选择。按音乐关系分批写谱，紧密配合的声部一起写。每批随 write --notes 提交 arrangements，按声部组合写清这次怎样安排和为什么。网页会立即显示这些说明，普通进度和最终回复避免重复。局部修改只交变动声部，核对读数和警告。速度、附加效果、噪声和已有手写层可直接编辑 music.strudel。按试听结果修改时沿用同一写法。
最终文件通过 nova validate 后，涉及编排时用 nova score finish 交声部说明和后续建议。每条说明用听众熟悉的乐器或角色名写清怎样演奏、带来什么听感。只改指定速度等明确参数时，直接核对改动并交付。回复说明听感变化和未完成之处。保存与播放由网页随后确认。`,
  en: `## Composing in the web studio
Answer discussion and clarification directly. Inspect without editing for questions about a piece. For music requests, briefly state the sound to achieve and what to preserve. Look up styles and sounds as needed. Describe progress and next steps through audible changes. Leave out internal skills, commands, filenames and reference lookups unless the user asks about implementation.
In the studio these rules supersede standalone editing. Read nova --help. When working with existing notation, use nova score show for the current notation and layer ownership. Treat older notation files as references.
For a new piece or a new form, use nova score plan on its own so the listener sees the sections and musical choices before scoring. Once confirmed by the tool, use nova score write for pitched voices in ABC and percussion as a grid. Include summary and rationale in the plan. Write in musical groups, keeping interdependent parts together. Send arrangements with each write --notes to explain the choice for each group as it is written. The studio displays these immediately. Avoid repeating them in commentary or the final answer. Resend only changed voices for local edits. Check the readout and warnings. Edit tempo, added effects, noise and existing hand-coded layers in music.strudel. Apply the same rules to revisions after listening.
After nova validate passes, deliver precise parameter edits such as a requested tempo directly. For arrangement changes use nova score finish for suggestions and layer notes. Name the instrument or role in everyday language and explain how each part sounds and what it contributes. Describe audible changes and unmet requests. The studio confirms saving and playback afterwards.`,
};

async function profile(rpc: Rpc, cwd: string, queue: string, locale: 'zh' | 'en' = 'zh', web = false) {
  const { config } = await rpc.request<{ config: { mcp_servers?: object; plugins?: object } }>(
    'config/read',
    { includeLayers: false },
  );
  const disabled = (entries?: object) =>
    Object.fromEntries(Object.keys(entries ?? {}).map((key) => [key, { enabled: false }]));
  const settings = launchSettings(cwd, queue);
  return {
    ...settings,
    developerInstructions: webWorkflow[locale] + '\n\n' + listeningInstructions[locale] + '\n\n' + materialGuidance[locale],
    config: {
      ...settings.config,
      web_search: web ? 'live' : 'disabled',
      mcp_servers: disabled(config.mcp_servers),
      plugins: disabled(config.plugins),
    },
  };
}

export function launchSettings(cwd: string, queue: string) {
  const bin = dirname(process.execPath);
  const filesystem: Record<string, string | Record<string, string>> = {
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
    // bubblewrap re-executes Codex's bundled helper inside the restricted filesystem.
    ...(process.env.NOVA_CHATGPT_ONLY === '1' ? { [resolve(root, '.tools/node_modules/@openai')]: 'read' } : {}),
    ...(process.platform === 'darwin' ? { '/System/Library/OpenSSL/openssl.cnf': 'read' } : {}),
  };
  for (const path of [agentTools, agentKnowledge, ...sampleFiles.map(name => agentSamples + '/' + name)])
    filesystem[resolve(root, path)] = 'read';
  return {
    cwd,
    modelProvider: 'openai',
    permissions: 'nova',
    approvalPolicy: 'never',
    config: {
      // ChatGPT reloads the retained config without the thread's permission override.
      default_permissions: 'nova',
      permissions: { nova: { filesystem, network: { enabled: false } } },
      features: { apps: false, multi_agent: false, file_backed_tool_audio: true },
      shell_environment_policy: {
        inherit: 'none',
        set: {
          PATH: [resolve(root, agentTools), bin, '/usr/bin', '/bin', '/usr/sbin'].join(':'),
          NOVA_AUDIO_QUEUE: queue,
          HOME: cwd,
          TMPDIR: queue,
          LANG: 'en_US.UTF-8',
        },
      },
    },
  };
}

function describeSettings(settings: ReturnType<typeof launchSettings>) {
  const { config, cwd, modelProvider, permissions, approvalPolicy } = settings;
  const { filesystem, network } = config.permissions.nova;
  const { PATH, HOME, LANG, TMPDIR, NOVA_AUDIO_QUEUE } = config.shell_environment_policy.set;
  const paths: Record<string, string> = {};
  for (const [path, access] of Object.entries(filesystem)) {
    if (typeof access === 'string') paths[path] = access;
    else for (const [name, mode] of Object.entries(access)) paths[resolve(cwd, name)] = mode;
  }
  return {
    cwd, provider: modelProvider, permissions, approval: approvalPolicy, network: network.enabled,
    shell: { PATH, HOME, LANG, TMPDIR, NOVA_AUDIO_QUEUE }, filesystem: paths,
  };
}

export function localEnvironment(workspaceRoot: string, login: string) {
  const host = { host: process.platform + ' / ' + process.arch, node: process.version, workspaceRoot, login };
  let latest: CodexEnvironment | undefined;
  return {
    read: () => latest ?? {
      ...host, ...describeSettings(launchSettings(resolve(workspaceRoot, '<会话哈希>/song'), '<临时队列>')),
    },
    opened(settings: ReturnType<typeof launchSettings>, thread: NonNullable<CodexEnvironment['thread']>) {
      latest = { ...host, ...describeSettings(settings), thread };
      return () => { thread.closedAt = Date.now(); };
    },
  };
}

export class AppRuntime implements Runtime {
  private rpc: Rpc;
  private report?: (step: MusicStep) => void;
  private id = '';
  private queue?: Awaited<ReturnType<typeof audioQueue>>;
  private readonly cwd: string;
  private readonly observe?: ReturnType<typeof localEnvironment>['opened'];
  private markClosed?: () => void;
  constructor(cwd: string, observe?: ReturnType<typeof localEnvironment>['opened']) {
    this.observe = observe;
    this.cwd = cwd;
    this.rpc = new Rpc(cwd);
  }
  async open(threadId?: string, score?: ScoreTurn, locale?: 'zh' | 'en', web?: boolean) {
    await prepareCloudWorkspace(this.cwd);
    await this.rpc.initialize();
    this.queue = await audioQueue(this.cwd, (step) => this.report?.(step), score);
    const params = await profile(this.rpc, this.cwd, this.queue.dir, locale, web);
    const r = await this.rpc.request<{
      thread: { id: string; historyMode: string; path?: string };
      cwd: string;
      model?: string;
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
    this.markClosed = this.observe?.(params, {
      openedAt: Date.now(), model: r.model, instructions: r.instructionSources, webSearch: params.config.web_search,
    });
    if (score) score.auditions.path = r.thread.path;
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
    media?: Materials,
  ) {
    signal.throwIfAborted();
    this.report = emit;
    this.queue?.setMessage(text);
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
      if (item.type === 'webSearch') {
        const page = item.action?.type === 'openPage' || item.action?.type === 'findInPage';
        emit({ type: 'musicStep', action: page ? 'webpage' : 'web', started: method === 'item/started',
          purpose: (page ? item.action?.url : item.action?.query ?? item.query)?.slice(0, page ? 2000 : 256) });
      }
      if (item.type === 'functionCallOutput' && method === 'item/completed') {
        for (const step of toolSteps(item.output)) emit(step);
      }
      if (['commandExecution', 'fileChange'].includes(item.type)) {
        const sampleSearch = item.type === 'commandExecution'
          && /\bnova\s+samples\s+(search|info|list)\b/.test(item.command ?? '');
        emit({
          type: 'activity',
          kind: item.type,
          stage: method === 'item/started' ? 'started' : 'completed',
          sampleSearch,
          command: item.command?.slice(0, 2000),
          files: item.changes?.map((x) => x.path),
        });
        if (sampleSearch && method === 'item/completed' && item.exitCode === 0)
          emit({ type: 'musicStep', action: 'samples' });
      }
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
        input: turnInput(text, media ?? {}),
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
      this.markClosed?.();
      await this.queue?.close();
    }
  }
}
