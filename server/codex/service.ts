import { Research } from './research';
import { alphaRelay } from './alpha-search';
import type { ResearchEvent, ResearchScope, Reading } from '../../shared/studio-research';
import { soundPreview } from './sound-preview';
import { studioDelivery } from './delivery';
import { storedAgent } from './studio-settings';
import { parseStudioAgent, type StudioAgent } from '../../shared/studio-agent';
import type { DeepSeekRuntime } from './rpc';
import { ScoreTurn } from './score';
import type { Materials } from './materials';
import type { PieceIntent } from '../../src/agent/piece-form';
import type { ScoreSource } from '../../src/agent/score-source-schema';
import { mkdir, realpath } from 'node:fs/promises';
import { setTimeout as waitFor } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { AppRuntime, type Runtime, type Progress } from './runtime';
import { RunHistory, runMetrics } from './run-history';
import type { StudioRun } from '../../shared/studio-agent';
import { NativeRouter } from './native-router';
import { MissingProject, Project } from './project';

export interface RequestTurn extends Materials {
  researchScope?: ResearchScope;
  sessionId: string;
  adminId?: string;
  sessionTitle?: string;
  webTurnId?: string;
  rewind?: { messageIds: string[]; latestTurnId?: string };
  messageId: string;
  text: string;
  locale?: 'zh' | 'en';
  intent?: PieceIntent;
  scoreSource?: ScoreSource;
  code: string;
  revisionId: string | null;
}
export type Candidate = Partial<ReturnType<ScoreTurn['check']>> & { audition?: ReturnType<typeof soundPreview>; type: 'candidate'; token: string; answer: string; code: string; changed: boolean };
export type Update =
  ResearchEvent | { type: 'readMaterial'; token: string; tool: Reading; args: Record<string, unknown> } |
  Progress | Candidate | { type: 'readHumming'; token: string; takes?: number[] } | { type: 'started'; threadId: string; turnId: string; runId: string; engine: string; provider: string; model?: string } | { type: 'validating' };
type Receipt = { token: string; code: string; revisionId: string | null };
type Active = {
  webTurnId?: string;
  messageId: string;
  stop: AbortController;
  humming?: { token: string; finish: (text: string, failed: boolean) => void };
  accept?: (receipt: Receipt) => void;
  settled?: boolean;
};
type Options = {
  defaultAgent?: () => Promise<StudioAgent>;
  deepSeekKey?: string;
  runtime?: (cwd: string, deepSeek?: DeepSeekRuntime) => Runtime;
  validate?: (code: string, signal: AbortSignal) => Promise<unknown>;
  acceptTimeout?: number;
};

export class MusicService {
  readonly router: NativeRouter;
  readonly runs: RunHistory;
  private active = new Map<string, Active>();
  private readonly root: string;
  private readonly defaultAgent?: Options['defaultAgent'];
  private readonly deepSeekKey?: string;
  private readonly runtime: NonNullable<Options['runtime']>;
  private readonly validate?: Options['validate'];
  private readonly acceptTimeout: number;
  constructor(root: string, opts: Options = {}) {
    this.root = root;
    this.runs = new RunHistory(root);
    this.router = new NativeRouter(async id => {
      const defaults = await this.defaultAgent?.() ?? { engine: 'codex' as const };
      try {
        const { state } = await this.project(id);
        if (state.agent || state.threadId || state.entries.length) {
          const session = parseStudioAgent(state.agent ?? { engine: 'codex' });
          return { ...session, router: defaults.router };
        }
      } catch (error) {
        if (!(error instanceof MissingProject)) throw error;
      }
      return defaults;
    });
    this.defaultAgent = opts.defaultAgent;
    this.deepSeekKey = opts.deepSeekKey;
    this.runtime = opts.runtime ?? ((cwd, ds) => new AppRuntime(cwd, undefined, undefined, ds));
    this.validate = opts.validate;
    this.acceptTimeout = opts.acceptTimeout ?? 60000;
  }
  private async project(id: string, create = false) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const project = new Project(await realpath(this.root), id);
    await project.load(create);
    if (project.state.agent && !project.state.threadId) project.state.agent = storedAgent(project.state.agent);
    return project;
  }
  private lock(sessionId: string, messageId: string) {
    if (this.active.has(sessionId)) throw Error('当前作品正在处理另一项操作');
    const entry: Active = { messageId, stop: new AbortController() };
    this.active.set(sessionId, entry);
    return entry;
  }
  async research(sessionId: string, admin: string | undefined, turn: string, scope: ResearchScope) {
    if (!admin || !sessionId.startsWith('[' + JSON.stringify('user:' + admin) + ',')) throw Error('router_admin_required');
    const project = await this.project(sessionId, true);
    return Research.open(project, 'user:' + admin, turn, scope);
  }
  wakeRouter(input: Parameters<NativeRouter['wake']>[0], signal: AbortSignal, delta: (text: string) => void, key = this.deepSeekKey) {
    return this.router.wake(input, signal, delta, key);
  }
  async drain() {
    await this.router.drain();
    for (const [id, turn] of this.active) this.cancel(id, turn.messageId);
    while (this.active.size) await waitFor(30);
  }
  async status(sessionId: string) {
    const lock = this.lock(sessionId, '');
    lock.settled = true;
    try {
      const p = await this.project(sessionId);
      await this.recover(p);
      return {
        messageIds: p.state.entries.map((e) => e.messageId),
        threadId: p.state.threadId,
        latest: p.state.entries.at(-1) ?? null,
        code: await p.code(),
      };
    } finally {
      this.active.delete(sessionId);
    }
  }
  cancel(sessionId: string, messageId: string, webTurnId?: string) {
    const entry = this.active.get(sessionId);
    if (
      !entry ||
      entry.messageId !== messageId ||
      entry.settled ||
      (webTurnId && entry.webTurnId !== webTurnId)
    )
      return false;
    entry.stop.abort(Error('已取消本轮创作'));
    return true;
  }
  accept(sessionId: string, messageId: string, receipt: Receipt) {
    const entry = this.active.get(sessionId);
    if (!entry?.accept || entry.messageId !== messageId) throw Error('待确认的轮次不存在');
    entry.accept(receipt);
  }
  // A journal survives process death on either side of thread/revert. A new
  // turn cannot start until history and disk agree with the same checkpoint.
  private async recover(project: Project) {
    const { pending, entries, threadId } = project.state;
    if (!pending) return;
    const code = await project.restore(pending.before);
    if (project.state.threadStart !== undefined && pending.keep <= project.state.threadStart) {
      // Rewinding into a pre-thread snapshot must never send its turn ID to Codex.
      delete project.state.threadId;
      delete project.state.threadStart;
    } else if (threadId) {
      const agent = parseStudioAgent(project.state.agent ?? { engine: 'codex' });
      const rt = this.runtime(project.cwd, agent.provider === 'deepseek'
        ? { model: agent.model, options: agent.options } : undefined);
      try {
        await rt.open(threadId);
        const expected = entries[pending.keep - 1]?.turnId;
        const latest = await rt.latest();
        if (latest !== expected) {
          const target = pending.turnId;
          const recordedHead = pending.keep < entries.length ? entries.at(-1)?.turnId : target;
          if (!target || latest !== recordedHead) throw Error('Codex 历史已在其他位置修改');
          await rt.revert(target);
          if ((await rt.latest()) !== expected) throw Error('Codex 未恢复到预期轮次');
        }
      } finally {
        await rt.close();
      }
    }
    entries.length = pending.keep;
    delete project.state.pending;
    await project.save();
    return code;
  }
  private async rewindFrom(project: Project, index: number) {
    const { before, turnId } = project.state.entries[index];
    project.state.pending = { before, turnId, keep: index };
    await project.save();
    return this.recover(project);
  }
  async rewind(sessionId: string, messageId: string, latestMessageId: string, latestTurnId?: string) {
    const lock = this.lock(sessionId, messageId);
    lock.settled = true;
    try {
      const project = await this.project(sessionId);
      await this.recover(project);
      const { entries } = project.state;
      const index = entries.findIndex((e) => e.messageId === messageId);
      if (
        index < 0 ||
        entries.at(-1)?.messageId !== latestMessageId ||
        (latestTurnId && entries.at(-1)?.turnId !== latestTurnId)
      )
        throw Error('回滚目标不存在或版本已变化');
      const { baseRevisionId } = entries[index];
      const code = await this.rewindFrom(project, index);
      return { code, revisionId: baseRevisionId, latestMessageId: entries.at(-1)?.messageId ?? null };
    } finally {
      this.active.delete(sessionId);
    }
  }
  finishHumming(sessionId: string, messageId: string, token: string, text: string, failed: boolean) {
    const entry = this.active.get(sessionId);
    if (!entry?.humming || entry.messageId !== messageId || entry.humming.token !== token) throw Error('stale_humming');
    entry.humming.finish(text, failed);
  }
  async turn(input: RequestTurn, send: (e: Update) => void, disconnect?: AbortSignal, deepSeekKey = this.deepSeekKey) {
    const { sessionId, messageId, code, revisionId, text } = input;
    const entry = this.lock(sessionId, messageId);
    entry.webTurnId = input.webTurnId;
    const signal = AbortSignal.any([
      entry.stop.signal,
      AbortSignal.timeout(15 * 60_000),
      ...(disconnect ? [disconnect] : []),
    ]);
    let project: Project | undefined;
    let run: StudioRun | undefined;
    const record = runMetrics();
    // Studio exposes tool boundaries instead of the Session loop's iteration start.
    let iterationStarted: number | undefined;
    const emit = (event: Update) => {
      if (event.type === 'started' || (event.type === 'activity' && event.stage === 'completed'
        && event.kind !== 'tokens' && !event.kind.startsWith('agent '))) iterationStarted = performance.now();
      if (event.type === 'form' && iterationStarted !== undefined) {
        send({ ...event, durationMs: performance.now() - iterationStarted });
        return;
      }
      if (run && (event.type === 'activity' || event.type === 'scoreWritten' || event.type === 'draft')) run.metrics = record(run.startedAt, event);
      if (event.type !== 'activity' || event.kind !== 'tokens') send(event);
    };
    let journal = false;
    try {
      project = await this.project(sessionId, true);
      await this.recover(project);
      const state = project.state;
      // Legacy workspaces belong to Codex even after reverting to zero entries.
      const agent = parseStudioAgent(state.agent ?? (state.threadId || state.entries.length
        ? { engine: 'codex' } : await this.defaultAgent?.() ?? { engine: 'codex' }));
      const deepSeek = agent.provider === 'deepseek';
      if (deepSeek) {
        if (!input.adminId || !sessionId.startsWith('[' + JSON.stringify('user:' + input.adminId) + ','))
          throw Error('deepseek_admin_required');
        if (!deepSeekKey) throw Error('deepseek_unavailable');
        if (input.recordings?.length) throw Error('humming_agent_changed');
        if (input.images?.length && agent.model !== 'deepseek-flash') throw Error('deepseek_material');
      }
      if (input.hummingReader && !deepSeek) throw Error('humming_agent_changed');
      // Router preferences are read at the next turn, never pinned to the song.
      delete agent.router;
      state.agent = agent;
      signal.throwIfAborted();
      if (input.rewind) {
        // Some removed messages never reached Codex. Only discard a suffix
        // wholly covered by the client, under the same lock as the new turn.
        const removed = new Set(input.rewind.messageIds);
        const index = state.entries.findIndex(e => removed.has(e.messageId));
        if (index >= 0) {
          const latest = state.entries.at(-1);
          if (state.entries.slice(index).some(e => !removed.has(e.messageId))
            || (input.rewind.latestTurnId && latest?.turnId !== input.rewind.latestTurnId))
            throw Error('回滚目标不存在或版本已变化');
          await this.rewindFrom(project, index);
        }
      }
      if (state.entries.some((e) => e.messageId === messageId)) throw Error('消息已处理');
      signal.throwIfAborted();
      const score = new ScoreTurn(project, input, emit);
      if (input.selectedId) await score.select(input.selectedId);
      const before = await project.sync(code, input.locale, score.view(code));
      const pending: NonNullable<typeof state.pending> = { before, keep: state.entries.length };
      let answer: string;
      const research = input.researchScope && input.webTurnId && !score.auditionOnly && deepSeek
        ? await this.research(sessionId, input.adminId, input.webTurnId, input.researchScope) : undefined;
      const relay = deepSeek && research?.scope.web && input.web
        ? await alphaRelay(deepSeekKey!, research, emit, signal) : undefined;
      const rt = this.runtime(project.cwd, deepSeek ? { model: agent.model, options: agent.options, key: deepSeekKey, ...(relay && { relay }) } : undefined);
      try {
        const askReader = (request: { type: 'readHumming'; takes?: number[] } |
          { type: 'readMaterial'; tool: Reading; args: Record<string, unknown> }) => {
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
          deadline.throwIfAborted();
          if (entry.humming) throw Error('humming_busy');
          return new Promise<string>((resolve, reject) => {
            const token = randomUUID();
            const abort = () => finish('humming_cancelled', true);
            const finish = (result: string, failed: boolean) => {
              deadline.removeEventListener('abort', abort);
              delete entry.humming;
              if (failed) reject(Error(result));
              else resolve(result);
            };
            entry.humming = { token, finish };
            deadline.addEventListener('abort', abort, { once: true });
            emit({ ...request, token });
          });
        };
        const readHumming = deepSeek && input.hummingReader
          ? (takes?: number[]) => askReader({ type: 'readHumming', takes }) : undefined;
        const readMaterial = research ? (tool: Reading, args: Record<string, unknown>) =>
          askReader({ type: 'readMaterial', tool, args }) : undefined;
        const threadId = await rt.open(state.threadId, score, input.locale, input.web, deepSeek ? undefined : agent.openai, readHumming, readMaterial);
        if (state.threadId && (await rt.latest()) !== state.entries.at(-1)?.turnId)
          throw Error('Codex 历史与会话不一致');
        state.pending = pending;
        await project.save();
        journal = true;
        const current = project;
        answer = await rt.run(
          text,
          signal,
          async (id) => {
            run = this.runs.start(current.dir, input.sessionTitle, agent, rt.openedModel);
            if (!state.threadId && state.entries.length) state.threadStart = state.entries.length;
            state.threadId = threadId;
            pending.turnId = id;
            await current.save();
            emit({ type: 'started', threadId, turnId: id, runId: run.id, engine: run.engine, provider: run.provider, model: run.models[0] });
          },
          emit,
          research ? { ...input, researchIndex: research.summary() } : input,
        );
      } finally {
        relay?.close();
        entry.humming?.finish('humming_cancelled', true);
        await rt.close();
      }
      signal.throwIfAborted();
      score.requireSounds();
      const next = await project.code();
      const changed = code !== next;
      if (score.auditionOnly && changed) throw Error('Read-only audition');
      const audition = score.auditionOnly ? soundPreview(score.picks, answer, input.choices) : undefined;
      let metadata;
      if (changed) {
        if (!next.trim()) throw Error('音乐作品为空');
        metadata = score.check(next);
        if (metadata.suggestions?.length) {
          const delivery = studioDelivery(answer, metadata.suggestions);
          answer = delivery.answer;
          metadata.suggestions = delivery.suggestions;
        }
        score.preview(next);
        emit({ type: 'validating' });
        if (this.validate && score.validationAction === 'validate') await this.validate(next, signal);
        else await score.validate(next, signal);
        if (await project.code() !== next) throw Error('校验期间作品已变化');
      }
      if (!pending.turnId) throw Error('未收到 Codex 轮次标识');
      if (!score.auditionOnly) await project.publishScore(score.view(next));
      const after = await project.snapshot('Complete music turn');
      if (score.auditionOnly && after !== before) throw Error('Read-only audition');
      const token = randomUUID();
      const ready = Promise.withResolvers<void>();
      void ready.promise.catch(() => {});
      const wait = AbortSignal.any([signal, AbortSignal.timeout(this.acceptTimeout)]);
      const abort = () => ready.reject(wait.reason);
      wait.throwIfAborted();
      wait.addEventListener('abort', abort, { once: true });
      entry.accept = (receipt) => {
        if (receipt.token !== token) throw Error('确认标识已失效');
        delete entry.accept;
        if (receipt.code !== code || receipt.revisionId !== revisionId) {
          const error = Error('编辑器版本已变化，取消本轮结果');
          ready.reject(error);
          throw error;
        }
        ready.resolve();
      };
      try {
        emit({ type: 'candidate', token, answer: audition ? '' : answer, code: next, changed, ...metadata, ...(audition && { audition }) });
        await ready.promise;
        wait.throwIfAborted();
      } finally {
        wait.removeEventListener('abort', abort);
        delete entry.accept;
      }
      entry.settled = true;
      const record = {
        messageId,
        turnId: pending.turnId,
        before,
        after,
        baseRevisionId: revisionId,
        revisionId: changed ? 'rev-' + (input.webTurnId ?? messageId) : revisionId,
      };
      await this.commit(project, record);
      if (run) await this.runs.finish(run, 'completed');
      return { type: 'completed' as const, threadId: state.threadId, ...record, changed };
    } catch (error) {
      if (run) await this.runs.finish(run, signal.aborted ? 'cancelled' : 'failed');
      if (project && journal) await this.recover(project);
      throw error;
    } finally {
      this.active.delete(sessionId);
    }
  }
  private async commit(project: Project, record: Project['state']['entries'][number]) {
    const old = project.state;
    project.state = { agent: old.agent, threadId: old.threadId, threadStart: old.threadStart, entries: [...old.entries, record] };
    try {
      await project.save();
    } catch (error) {
      project.state = old;
      throw error;
    }
  }
}
