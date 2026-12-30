import { RunDiagnostics } from './diagnostics';
import { conductRun } from './run';
import { recordReceipt, RunChannel, type RecordOfRun } from './run-channel';
import { digest } from './research';
import type { RunControl, RunFrame, RunIds, RunInput, RunState } from '../../shared/codex-run';
import { Research } from './research';
import { alphaRelay } from './alpha-search';
import type { ResearchEvent, ResearchScope, Reading } from '../../shared/codex-research';
import { soundPreview } from './sound-preview';
import { codexDelivery } from './delivery';
import { storedAgent } from './settings';
import { parseCodexAgentConfig, type CodexAgentConfig, type CodexRun } from '../../shared/codex-agent';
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
import { NativeRouter } from './native-router';
import { MissingProject, Project, type PersistedRunRecord } from './project';
import { removeWorkspaceDir } from './workspace';

const turnTimeout = 15 * 60_000;

export interface RequestTurn extends Materials {
  researchScope?: ResearchScope;
  sessionId: string;
  adminId?: string;
  sessionTitle?: string;
  webTurnId?: string;
  revisionIds?: string[];
  rewind?: { messageIds: string[]; removedTurns?: string[]; latestTurnId?: string };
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
  channel?: RunChannel;
  diagnostics?: RunDiagnostics;
  committed?: Project;
  waiting?: { id: string; messageId: string; stop: AbortController };
  cancelledWaiter?: string;
  released?: ReturnType<typeof Promise.withResolvers<void>>;
  webTurnId?: string;
  messageId: string;
  stop: AbortController;
  humming?: { token: string; finish: (text: string, failed: boolean) => void };
  accept?: (receipt: Receipt) => void;
  settled?: boolean;
};
type Options = {
  defaultAgent?: () => Promise<CodexAgentConfig>;
  deepSeekKey?: string;
  runtime?: (cwd: string, deepSeek?: DeepSeekRuntime) => Runtime;
  validate?: (code: string, signal: AbortSignal) => Promise<unknown>;
  acceptTimeout?: number;
};

export class MusicService {
  readonly router: NativeRouter;
  readonly runs: RunHistory;
  private records = new Map<string, RecordOfRun>();
  private active = new Map<string, Active>();
  private openingResearch = new Map<string, number>();
  private deletions = new Map<string, Promise<void>>();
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
          const session = parseCodexAgentConfig(state.agent ?? { engine: 'codex' });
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
    if (this.deletions.has(sessionId)) throw new MissingProject('会话已删除');
    if (this.active.has(sessionId)) throw Error('当前作品正在处理另一项操作');
    const entry: Active = { messageId, stop: new AbortController() };
    this.active.set(sessionId, entry);
    return entry;
  }
  async research(sessionId: string, admin: string | undefined, turn: string, scope: ResearchScope) {
    if (!admin || !sessionId.startsWith('[' + JSON.stringify('user:' + admin) + ',')) throw Error('router_admin_required');
    if (this.deletions.has(sessionId)) throw new MissingProject('会话已删除');
    // Router reads can initialize song/ and research/ without a /turn lock.
    this.openingResearch.set(sessionId, (this.openingResearch.get(sessionId) ?? 0) + 1);
    try {
      const project = await this.project(sessionId, true);
      return await Research.open(project, 'user:' + admin, turn, scope);
    } finally {
      const count = this.openingResearch.get(sessionId)! - 1;
      if (count) this.openingResearch.set(sessionId, count);
      else this.openingResearch.delete(sessionId);
    }
  }
  wakeRouter(input: Parameters<NativeRouter['wake']>[0], signal: AbortSignal, delta: (text: string) => void, key = this.deepSeekKey) {
    if (this.deletions.has(input.sessionId)) throw new MissingProject('会话已删除');
    return this.router.wake(input, signal, delta, key);
  }
  async deleteWorkspace(sessionId: string) {
    const pending = this.deletions.get(sessionId);
    if (pending) return pending;
    // Close admission before aborting. An in-flight turn may still be restoring
    // its checkpoint, and a late Router request must not recreate the folder.
    const deletion = Promise.resolve().then(async () => {
      const active = this.active.get(sessionId);
      if (active) this.cancel(sessionId, active.messageId, active.webTurnId);
      await this.router.drain(sessionId);
      while (this.active.has(sessionId) || this.openingResearch.has(sessionId)) await waitFor(30);
      await removeWorkspaceDir(this.root, sessionId);
      for (const id of this.records.keys()) if (JSON.parse(id)[0] === sessionId) this.records.delete(id);
    });
    this.deletions.set(sessionId, deletion);
    try {
      await deletion;
      // Session IDs are unique. Keep a bounded guard for delayed requests from this turn.
      setTimeout(() => this.deletions.delete(sessionId), turnTimeout).unref();
    } catch (error) {
      this.deletions.delete(sessionId);
      throw error;
    }
  }
  async drain() {
    await this.router.drain();
    for (const [id, turn] of this.active) this.cancel(id, turn.messageId, turn.webTurnId);
    while (this.active.size) await waitFor(30);
    await Promise.allSettled(this.deletions.values());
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
      (entry.channel && !webTurnId) ||
      (webTurnId && entry.webTurnId !== webTurnId)
    )
      return false;
    entry.stop.abort(Error('已取消本轮创作'));
    return true;
  }
  accept(sessionId: string, messageId: string, receipt: Receipt) {
    const entry = this.active.get(sessionId);
    if (!entry?.accept || entry.channel || entry.messageId !== messageId) throw Error('待确认的轮次不存在');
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
      const agent = parseCodexAgentConfig(project.state.agent ?? { engine: 'codex' });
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
  // Retries reuse a user message ID. A rollback may remove only the
  // generations the device actually saw, including no-change rounds.
  private checkRemoved(entries: Project['state']['entries'], turns?: string[], requireGeneration = false) {
    const known = new Set(turns);
    for (const entry of entries) {
      // Changed legacy turns also carry the browser generation in their
      // revision. Earlier clients without webTurnId used the message ID.
      const revision = entry.revisionId;
      const prior = revision && revision !== entry.baseRevisionId && revision.startsWith('rev-')
        && revision !== 'rev-' + entry.messageId ? revision.slice(4) : undefined;
      const generation = entry.round?.id ?? entry.legacyWebTurnId ?? prior;
      // Only an old caller with no generation protocol can fall back to
      // the native head. An unprovable entry never matches a supplied proof.
      if (generation ? !known.has(generation) : requireGeneration || known.size > 0) throw Error('回滚目标不存在或版本已变化');
    }
  }
  async rewind(sessionId: string, messageId: string, latestMessageId: string, latestTurnId?: string, removedTurns?: string[]) {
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
      this.checkRemoved(entries.slice(index), removedTurns);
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
  private runKey(ids: RunIds) { return JSON.stringify([ids.sessionId, ids.webTurnId]); }

  private async persistRunSnapshot(project: Project, ids: RunIds, record: RecordOfRun): Promise<void> {
    const runs = project.state.runs ?? (project.state.runs = []);
    const clonedState = structuredClone(record.state);
    // Keep pending candidate metadata only while awaiting confirmation; once
    // accepted/finished/interrupted, strip any transient candidate token.
    if (clonedState.phase !== 'candidate') {
      delete clonedState.candidate;
    }
    const next: PersistedRunRecord = {
      webTurnId: ids.webTurnId,
      messageId: ids.messageId,
      fingerprint: record.fingerprint,
      ...(record.confirmation && { confirmation: record.confirmation }),
      state: clonedState,
      updatedAt: Date.now(),
    };
    const idx = runs.findIndex(r => r.webTurnId === ids.webTurnId && r.messageId === ids.messageId);
    if (idx >= 0) runs[idx] = next;
    else runs.push(next);
    if (runs.length > 64) runs.splice(0, runs.length - 64);
    await project.save();
  }

  isSessionActive(sessionId: string): boolean {
    return this.active.has(sessionId);
  }

  async runStatus(ids: RunIds): Promise<RunState | undefined> {
    const record = this.records.get(this.runKey(ids));
    if (record) return record.messageId === ids.messageId ? record.state : undefined;
    if (this.deletions.has(ids.sessionId)) return;
    try {
      const project = await this.project(ids.sessionId);
      const persisted = project.state.runs?.find(
        r => r.webTurnId === ids.webTurnId && r.messageId === ids.messageId,
      );
      if (persisted) return persisted.state;
      const found = project.state.entries.find(e => e.round?.id === ids.webTurnId && e.messageId === ids.messageId);
      if (found) return { phase: 'interrupted', receipt: found.round?.receipt, accepted: { nativeId: found.turnId,
        changed: found.revisionId !== found.baseRevisionId, revisionId: found.revisionId } };
    } catch (error) {
      if (!(error instanceof MissingProject)) throw error;
    }
  }

  /**
   * Cold single-confirmation for an unconfirmed candidate persisted in
   * `ledger.json` after hot cache eviction or service restart. Never
   * auto-applies or starts a new run; enforces idempotent single confirmation.
   */
  async confirmColdCandidate(
    ids: RunIds,
    control: Extract<RunControl, { action: 'confirm' }>,
  ): Promise<{ confirmed: true; alreadyConfirmed?: true }> {
    if (this.deletions.has(ids.sessionId)) throw Error('stale_run');
    const project = await this.project(ids.sessionId).catch(error => {
      if (error instanceof MissingProject) throw Error('stale_run');
      throw error;
    });
    const persisted = project.state.runs?.find(
      r => r.webTurnId === ids.webTurnId && r.messageId === ids.messageId,
    );
    if (!persisted || persisted.state.phase !== 'candidate' || !persisted.state.candidate) {
      throw Error('stale_run');
    }
    const confirmDigest = digest(JSON.stringify([control.token, control.code, control.revisionId]));
    if (persisted.confirmation) {
      if (persisted.confirmation !== confirmDigest) throw Error('conflicting_confirmation');
      return { confirmed: true, alreadyConfirmed: true };
    }
    if (control.token !== persisted.state.candidate.token) throw Error('stale_candidate');
    persisted.state.confirmed = true;
    persisted.confirmation = confirmDigest;
    persisted.updatedAt = Date.now();
    await project.save();
    return { confirmed: true };
  }

  control(ids: RunIds, control: RunControl) {
    const record = this.records.get(this.runKey(ids));
    const entry = this.active.get(ids.sessionId);
    const waiting = entry?.waiting;
    if (control.action === 'cancel') {
      if (waiting?.id === ids.webTurnId && waiting.messageId === ids.messageId) {
        waiting.stop.abort();
        return;
      }
      if (entry && entry.webTurnId === ids.webTurnId && entry.messageId === ids.messageId) {
        entry.stop.abort(Error('已取消本轮创作'));
        return entry.released?.promise;
      }
    }
    if (!record || record.messageId !== ids.messageId) throw Error('stale_run');
    const channel = entry?.channel?.record === record ? entry.channel : undefined;
    // Deletion closes admission, but the live writer can still finish its lease.
    if (this.deletions.has(ids.sessionId) && !(control.action === 'receipt' && channel?.claimed)) throw Error('stale_run');
    if (control.action === 'receipt') {
      recordReceipt(record, control.token, control.receipt);
      channel?.notifyReceipt();
      return;
    }
    if (control.action === 'confirm' && record.confirmation) {
      if (record.confirmation !== digest(JSON.stringify([control.token, control.code, control.revisionId])))
        throw Error('conflicting_confirmation');
      return;
    }
    if (!entry || !channel) throw Error('stale_run');
    if (control.action === 'cancel') {
      entry.stop.abort(Error('已取消本轮创作'));
      return entry.released?.promise;
    }
    channel.signal.throwIfAborted();
    switch (control.action) {
      case 'claim': {
        const remainingMs = Math.floor(channel.applyUntil - performance.now());
        if (record.state.phase !== 'accepted' || record.token !== control.token || channel.claimed
          || record.state.receipt || remainingMs <= 0) throw Error('stale_candidate');
        channel.claimed = true;
        return { remainingMs };
      }
      case 'assist':
        return channel.respond(control.token, control.data, !!control.failed);
      case 'confirm':
        if (!entry.accept || control.token !== record.token) throw Error('stale_candidate');
        entry.accept(control);
        record.state.confirmed = true;
        record.confirmation = digest(JSON.stringify([control.token, control.code, control.revisionId]));
        return;
      default: throw Error('invalid_control');
    }
  }

  async run(input: RunInput, adminId: string, send: (frame: RunFrame) => void, disconnect: AbortSignal, key = this.deepSeekKey) {
    const { sessionId, messageId, webTurnId } = input;
    const ids = { sessionId, messageId, webTurnId };
    const id = this.runKey(ids);
    const deadline = AbortSignal.any([disconnect, AbortSignal.timeout(turnTimeout)]);
    const prior = this.active.get(sessionId);
    // Stop can restore the composer before a slow runtime has unwound.
    // Only a successor of that exact cancelled generation can wait. It
    // still competes for the normal lock and passes all replay checks.
    if (prior?.released && prior.channel?.signal.aborted && input.previousTurnId && !prior.waiting
      && (input.previousTurnId === prior.webTurnId || input.previousTurnId === prior.cancelledWaiter
        || (input.cancelledWriterId && input.cancelledWriterId === prior.webTurnId))
      && prior.webTurnId !== webTurnId && !this.deletions.has(sessionId)) {
      const waiter = prior.waiting = { id: webTurnId, messageId, stop: new AbortController() };
      const signal = AbortSignal.any([deadline, waiter.stop.signal]);
      const cancelled = Promise.withResolvers<void>();
      const stop = () => cancelled.reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      try {
        signal.throwIfAborted();
        await Promise.race([prior.released.promise, cancelled.promise]);
        signal.throwIfAborted();
      } finally {
        signal.removeEventListener('abort', stop);
        prior.waiting = undefined;
        if (signal.aborted) prior.cancelledWaiter = webTurnId;
      }
    }
    const fingerprint = digest(JSON.stringify(input));
    const old = this.records.get(id);
    if (old) {
      if (old.fingerprint !== fingerprint) throw Error('conflicting_run');
      return send({ ...ids, seq: 1, event: { type: 'duplicate', state: old.state } });
    }
    const entry = this.lock(sessionId, messageId);
    entry.released = Promise.withResolvers<void>();
    entry.webTurnId = webTurnId;
    const signal = AbortSignal.any([entry.stop.signal, deadline]);
    const record: RecordOfRun = { fingerprint, messageId, state: { phase: 'running' } };
    const channel = entry.channel = new RunChannel(ids, signal, record, send);
    const diagnostics = entry.diagnostics = RunDiagnostics.begin();
    let activeProject: Project | undefined;
    let shouldPersistOnExit = false;
    let persistedFinished = false;
    try {
      const project = await this.project(sessionId, true);
      activeProject = project;
      await this.recover(project);
      signal.throwIfAborted();
      const { entries } = project.state;
      const previous = entries.find(e => e.round?.id === webTurnId);
      if (previous) {
        if (previous.round?.fingerprint !== fingerprint) throw Error('conflicting_run');
        const persisted = project.state.runs?.find(r => r.webTurnId === webTurnId && r.messageId === messageId);
        record.state = persisted?.state ?? { phase: 'interrupted', receipt: previous.round.receipt, accepted: { nativeId: previous.turnId, revisionId: previous.revisionId,
          changed: previous.revisionId !== previous.baseRevisionId } };
        diagnostics?.finish(signal);
        return channel.emit({ type: 'duplicate', state: record.state });
      }
      const persistedRun = project.state.runs?.find(r => r.webTurnId === webTurnId);
      if (persistedRun) {
        if (persistedRun.fingerprint !== fingerprint) throw Error('conflicting_run');
        record.state = persistedRun.state;
        diagnostics?.finish(signal);
        return channel.emit({ type: 'duplicate', state: record.state });
      }
      this.records.set(id, record);
      shouldPersistOnExit = true;
      if (input.removed?.length) {
        const removed = new Set(input.removed);
        const first = entries.findIndex(e => removed.has(e.messageId));
        if (first >= 0) {
          if (entries.slice(first).some(e => !removed.has(e.messageId))) throw Error('回滚目标不存在或版本已变化');
          this.checkRemoved(entries.slice(first), input.removedTurns, true);
          await this.rewindFrom(project, first);
        }
      }
      if (entries.some(e => e.messageId === messageId)) throw Error('消息已处理');
      channel.emit({ type: 'aligned' });
      const research = await this.research(sessionId, adminId, webTurnId, input.researchScope);
      await conductRun({
        diagnostics, wakeRouter: this.wakeRouter.bind(this), finishHumming: this.finishHumming.bind(this),
        compose: (task, emit) => this.compose(task, emit, entry, signal, key, input.revisionIds),
        receiptTimeout: this.acceptTimeout,
        persistState: async () => {
          // Always save through `entry.committed` once compose has committed
          // so `entries`, `head.round.receipt`, and `runs` stay atomic in one
          // ledger.json write without stale Project instances overwriting each other.
          const target = entry.committed ?? project;
          const head = target.state.entries.at(-1);
          if (entry.committed && head?.round?.id === webTurnId && record.state.receipt) {
            head.round.receipt = record.state.receipt;
          }
          await this.persistRunSnapshot(target, ids, record);
          if (record.state.phase === 'finished') persistedFinished = true;
        },
      }, channel, input, adminId, research, key);
      diagnostics?.finish(signal);
    } catch (error) {
      diagnostics?.finish(signal, error, true);
      if (entry.stop.signal.aborted || record.state.phase !== 'candidate' || !record.state.candidate) {
        record.state.phase = 'interrupted';
        delete record.state.candidate;
      }
      throw error;
    } finally {
      entry.stop.abort();
      // A dropped stream cannot authorize a new write. Preserve the observed
      // disposition in the existing journal while this run still owns the lock.
      const project = entry.committed ?? activeProject;
      const head = project?.state.entries.at(-1);
      if (entry.committed && head?.round?.id === webTurnId) {
        if (input.requireClaim && !channel.claimed && head.revisionId !== head.baseRevisionId && !record.state.receipt)
          record.state.receipt = { status: 'not_applied', playback: 'not_attempted' };
        if (record.state.receipt) {
          head.round.receipt = record.state.receipt;
        }
      }
      if (project && shouldPersistOnExit && !persistedFinished) {
        // Persist cold-recoverable state (candidate awaiting confirmation,
        // interrupted disposition, or late receipt). Finished turns were
        // already persisted atomically (with both `entries` and `runs`) prior
        // to emitting the terminal `finished` frame so releasing `this.active`
        // has zero disk-I/O lag for rapid next turns.
        await this.persistRunSnapshot(project, ids, record).catch(() => {});
      }
      this.active.delete(sessionId);
      entry.released.resolve();
      // Accepted turns also have a journal entry. Never evict a live channel.
      if (this.records.size > 256) {
        for (const [key, item] of this.records) {
          if (['interrupted', 'finished'].includes(item.state.phase)) this.records.delete(key);
          if (this.records.size <= 256) break;
        }
      }
    }
  }

  async turn(input: RequestTurn, send: (e: Update) => void, disconnect?: AbortSignal, deepSeekKey = this.deepSeekKey) {
    const { sessionId, messageId, webTurnId } = input;
    if (webTurnId && this.records.has(this.runKey({ sessionId, messageId, webTurnId }))) throw Error('消息已处理');
    const entry = this.lock(sessionId, messageId);
    entry.webTurnId = webTurnId;
    try {
      return await this.compose(input, send, entry, disconnect, deepSeekKey, input.revisionIds);
    } finally {
      this.active.delete(sessionId);
    }
  }

  private async compose(input: RequestTurn, send: (e: Update) => void, entry: Active,
    disconnect?: AbortSignal, deepSeekKey = this.deepSeekKey, revisionIds?: string[]) {
    const { sessionId, messageId, code, revisionId, text } = input;
    const signal = AbortSignal.any([
      entry.stop.signal,
      AbortSignal.timeout(turnTimeout),
      ...(disconnect ? [disconnect] : []),
    ]);
    let project: Project | undefined;
    let run: CodexRun | undefined;
    const record = runMetrics();
    // Measure the first published form once per Session turn, including tool work.
    let compositionStarted: number | undefined;
    const { diagnostics } = entry;
    const emit = (event: Update) => {
      if (event.type === 'activity') diagnostics?.activity(event);
      if (event.type === 'started') compositionStarted = performance.now();
      if (event.type === 'form' && event.form.length && compositionStarted !== undefined) {
        const durationMs = performance.now() - compositionStarted;
        compositionStarted = undefined;
        send({ ...event, durationMs });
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
      const agent = parseCodexAgentConfig(state.agent ?? (state.threadId || state.entries.length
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
          this.checkRemoved(state.entries.slice(index), input.rewind.removedTurns);
          await this.rewindFrom(project, index);
        }
      }
      // A workspace commit can outlive a lost receipt. The browser's revision
      // history, including manual edits after that turn, is authoritative.
      const head = state.entries.findLast(e => e.revisionId !== e.baseRevisionId);
      if ((head?.round || entry.channel) && head?.revisionId && revisionId !== head.revisionId
        && !revisionIds?.includes(head.revisionId)) {
        if (!head.round) throw Error('编辑器版本已变化');
        const receipt = this.records.get(this.runKey({ sessionId, messageId: head.messageId, webTurnId: head.round.id }))?.state.receipt
          ?? head.round.receipt;
        if (receipt?.status !== 'not_applied' || head !== state.entries.at(-1)) throw Error('编辑器版本已变化');
        await this.rewindFrom(project, state.entries.length - 1);
      }
      if (state.entries.some((e) => e.messageId === messageId || (e.round && e.round.id === input.webTurnId))) throw Error('消息已处理');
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
        diagnostics?.enter('open');
        const threadId = await rt.open(state.threadId, score, input.locale, input.web, deepSeek ? undefined : agent.openai, readHumming, readMaterial);
        if (state.threadId && (await rt.latest()) !== state.entries.at(-1)?.turnId)
          throw Error('Codex 历史与会话不一致');
        state.pending = pending;
        await project.save();
        journal = true;
        const current = project;
        diagnostics?.enter('execution');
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
          diagnostics,
        );
      } finally {
        relay?.close();
        entry.humming?.finish('humming_cancelled', true);
        await rt.close();
      }
      signal.throwIfAborted();
      diagnostics?.enter('sounds');
      score.requireSounds();
      const next = await project.code();
      const changed = code !== next;
      if (score.auditionOnly && changed) throw Error('Read-only audition');
      const audition = score.auditionOnly ? soundPreview(score.picks, answer, input.choices) : undefined;
      let metadata;
      if (changed) {
        if (!next.trim()) throw Error('音乐作品为空');
        diagnostics?.enter('score');
        metadata = score.check(next);
        if (metadata.suggestions?.length) {
          const delivery = codexDelivery(answer, metadata.suggestions);
          answer = delivery.answer;
          metadata.suggestions = delivery.suggestions;
        }
        score.preview(next);
        diagnostics?.enter('validation');
        emit({ type: 'validating' });
        if (this.validate && score.validationAction === 'validate') await this.validate(next, signal);
        else await score.validate(next, signal);
        if (await project.code() !== next) throw Error('校验期间作品已变化');
      }
      if (!pending.turnId) throw Error('未收到 Codex 轮次标识');
      diagnostics?.enter('snapshot');
      if (!score.auditionOnly) await project.publishScore(score.view(next));
      const after = await project.snapshot('Complete music turn');
      if (score.auditionOnly && after !== before) throw Error('Read-only audition');
      const token = randomUUID();
      diagnostics?.enter('confirmation');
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
      if (!entry.channel) entry.settled = true;
      const record = {
        ...(!entry.channel && input.webTurnId && { legacyWebTurnId: input.webTurnId }),
        ...(entry.channel && { round: { id: entry.channel.ids.webTurnId, fingerprint: entry.channel.record.fingerprint } }),
        messageId,
        turnId: pending.turnId,
        before,
        after,
        baseRevisionId: revisionId,
        revisionId: changed ? 'rev-' + (input.webTurnId ?? messageId) : revisionId,
      };
      diagnostics?.enter('commit');
      await this.commit(project, record);
      if (entry.channel) entry.committed = project;
      if (run) await this.runs.finish(run, 'completed');
      return { type: 'completed' as const, threadId: state.threadId, ...record, changed };
    } catch (error) {
      if (run) await this.runs.finish(run, signal.aborted ? 'cancelled' : 'failed');
      if (project && journal) await this.recover(project);
      throw error;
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
