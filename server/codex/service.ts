import { ScoreTurn } from './score';
import type { Materials } from './materials';
import type { PieceIntent } from '../../src/agent/piece-form';
import type { ScoreSource } from '../../src/agent/score-source-schema';
import { mkdir, realpath } from 'node:fs/promises';
import { setTimeout as waitFor } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { execute } from '../../music/runtime/headless';
import { AppRuntime, type Runtime, type Progress } from './runtime';
import { Project } from './project';

export interface RequestTurn extends Materials {
  sessionId: string;
  webTurnId?: string;
  messageId: string;
  text: string;
  locale?: 'zh' | 'en';
  intent?: PieceIntent;
  scoreSource?: ScoreSource;
  code: string;
  revisionId: string | null;
}
export type Candidate = Partial<ReturnType<ScoreTurn['check']>> & { type: 'candidate'; token: string; answer: string; code: string; changed: boolean };
export type Update =
  Progress | Candidate | { type: 'started'; threadId: string; turnId: string } | { type: 'validating' };
type Receipt = { token: string; code: string; revisionId: string | null };
type Active = {
  webTurnId?: string;
  messageId: string;
  stop: AbortController;
  accept?: (receipt: Receipt) => void;
  settled?: boolean;
};
type Options = {
  runtime?: (cwd: string) => Runtime;
  validate?: (code: string, signal: AbortSignal) => Promise<unknown>;
  acceptTimeout?: number;
};

export class MusicService {
  private active = new Map<string, Active>();
  private readonly root: string;
  private readonly runtime: (cwd: string) => Runtime;
  private readonly validate: (code: string, signal: AbortSignal) => Promise<unknown>;
  private readonly acceptTimeout: number;
  constructor(root: string, opts: Options = {}) {
    this.root = root;
    this.runtime = opts.runtime ?? ((cwd) => new AppRuntime(cwd));
    this.validate = opts.validate ?? ((code, signal) => execute(code, 'validate', undefined, signal));
    this.acceptTimeout = opts.acceptTimeout ?? 60000;
  }
  private async project(id: string, create = false) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const project = new Project(await realpath(this.root), id);
    await project.load(create);
    return project;
  }
  private lock(sessionId: string, messageId: string) {
    if (this.active.has(sessionId)) throw Error('当前作品正在处理另一项操作');
    const entry: Active = { messageId, stop: new AbortController() };
    this.active.set(sessionId, entry);
    return entry;
  }
  async drain() {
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
    if (threadId) {
      const rt = this.runtime(project.cwd);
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
      const { before, turnId, baseRevisionId } = entries[index];
      project.state.pending = { before, turnId, keep: index };
      await project.save();
      const code = await this.recover(project);
      return { code, revisionId: baseRevisionId, latestMessageId: entries.at(-1)?.messageId ?? null };
    } finally {
      this.active.delete(sessionId);
    }
  }
  async turn(input: RequestTurn, emit: (e: Update) => void, disconnect?: AbortSignal) {
    const { sessionId, messageId, code, revisionId, text } = input;
    const entry = this.lock(sessionId, messageId);
    entry.webTurnId = input.webTurnId;
    const signal = AbortSignal.any([
      entry.stop.signal,
      AbortSignal.timeout(15 * 60_000),
      ...(disconnect ? [disconnect] : []),
    ]);
    let project: Project | undefined;
    let journal = false;
    try {
      project = await this.project(sessionId, true);
      await this.recover(project);
      const state = project.state;
      if (state.entries.some((e) => e.messageId === messageId)) throw Error('消息已处理');
      signal.throwIfAborted();
      const before = await project.sync(code, input.locale);
      const pending: NonNullable<typeof state.pending> = { before, keep: state.entries.length };
      const score = new ScoreTurn(project, input, emit);
      const rt = this.runtime(project.cwd);
      let answer: string;
      try {
        const threadId = await rt.open(state.threadId, score, input.locale, input.web);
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
            state.threadId = threadId;
            pending.turnId = id;
            await current.save();
            emit({ type: 'started', threadId, turnId: id });
          },
          emit,
          input,
        );
      } finally {
        await rt.close();
      }
      signal.throwIfAborted();
      const next = await project.code();
      const changed = code !== next;
      let metadata;
      if (changed) {
        if (!next.trim()) throw Error('音乐作品为空');
        metadata = score.check(next);
        score.preview(next);
        emit({ type: 'validating' });
        if (score.validationAction === 'verifySound') {
          const { result } = await execute(next, score.validationAction, undefined, signal);
          score.verifySound(next, result);
        } else await this.validate(next, signal);
        if (await project.code() !== next) throw Error('校验期间作品已变化');
      }
      if (!pending.turnId) throw Error('未收到 Codex 轮次标识');
      const after = await project.snapshot('Complete music turn');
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
        emit({ type: 'candidate', token, answer, code: next, changed, ...metadata });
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
      return { type: 'completed' as const, threadId: state.threadId, ...record, changed };
    } catch (error) {
      if (project && journal) await this.recover(project);
      throw error;
    } finally {
      this.active.delete(sessionId);
    }
  }
  private async commit(project: Project, record: Project['state']['entries'][number]) {
    const old = project.state;
    project.state = { threadId: old.threadId, entries: [...old.entries, record] };
    try {
      await project.save();
    } catch (error) {
      project.state = old;
      throw error;
    }
  }
}
