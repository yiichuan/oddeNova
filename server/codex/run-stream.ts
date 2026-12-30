import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { RunFrame, RunIds, RunState } from '../../shared/codex-run';
import {
  DISCONNECT_GRACE_MS,
  REPLAY_BUFFER_MAX_BYTES,
  REPLAY_BUFFER_MAX_EVENTS,
} from '../../shared/codex-stream';

export interface RunStreamWriter {
  readonly destroyed: boolean;
  write(data: unknown): boolean;
  end(): void;
}

export type RunStreamLifecycleState =
  | 'running'
  | 'completed'
  | 'cancelled_grace_expired'
  | 'cancelled_explicit';

type ReplayEntry = {
  seq: number;
  frame: RunFrame;
  bytes: number;
};

type SettledSessionMeta = {
  adminId: string;
  ids: RunIds;
  resumeTokenHash: Buffer;
  finalReason: Exclude<RunStreamLifecycleState, 'running'>;
};

function hashSecret(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function safeHashEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function runStreamKey(ids: RunIds): string {
  return JSON.stringify([ids.sessionId, ids.messageId, ids.webTurnId]);
}

export interface AttachResumeResult {
  ok: boolean;
  status: number;
  error?: string;
  reason?: Exclude<RunStreamLifecycleState, 'running'>;
  generation?: number;
  replayGap?: boolean;
}

/**
 * Owns one logical Service Run stream session:
 * - High-entropy per-run `resumeToken` (never logged)
 * - Strictly monotonic `generation` with atomic half-open takeover
 * - Bounded replay buffer (256 frames / 2 MiB) with explicit `replay_gap` downgrade
 * - Exact 60s disconnect grace period with atomic expiry vs resume race resolution
 * - Immediate grace bypass on explicit Stop (`/run-control cancel`)
 */
export class RunStreamSession {
  readonly ids: RunIds;
  readonly adminId: string;
  readonly resumeToken: string;
  readonly resumeTokenHash: Buffer;
  readonly controller = new AbortController();

  private readonly maxEvents: number;
  private readonly maxBytes: number;
  private readonly disconnectGraceMs: number;
  private readonly streamWindowMs: number;
  private readonly requireClaim: boolean;
  private readonly enableHandoff: boolean;
  private readonly onSettled: (meta: SettledSessionMeta) => void;
  private readonly readStatus: () => Promise<RunState | undefined>;

  private lifecycle: RunStreamLifecycleState = 'running';
  private activeGeneration = 0;
  private activeWriter?: RunStreamWriter;
  private graceTimer?: ReturnType<typeof setTimeout>;
  private handoffTimer?: ReturnType<typeof setTimeout>;
  private pendingTicketHash?: Buffer;

  private readonly buffer: ReplayEntry[] = [];
  private bufferedBytes = 0;
  private evicted = false;
  private latestSeq = 0;

  constructor(options: {
    ids: RunIds;
    adminId: string;
    requireClaim: boolean;
    enableHandoff: boolean;
    streamWindowMs: number;
    disconnectGraceMs?: number;
    maxEvents?: number;
    maxBytes?: number;
    readStatus: () => Promise<RunState | undefined>;
    onSettled: (meta: SettledSessionMeta) => void;
  }) {
    this.ids = options.ids;
    this.adminId = options.adminId;
    this.resumeToken = randomBytes(32).toString('hex');
    this.resumeTokenHash = hashSecret(this.resumeToken);
    this.requireClaim = options.requireClaim;
    this.enableHandoff = options.enableHandoff;
    this.streamWindowMs = options.streamWindowMs;
    this.disconnectGraceMs = options.disconnectGraceMs ?? DISCONNECT_GRACE_MS;
    this.maxEvents = options.maxEvents ?? REPLAY_BUFFER_MAX_EVENTS;
    this.maxBytes = options.maxBytes ?? REPLAY_BUFFER_MAX_BYTES;
    this.readStatus = options.readStatus;
    this.onSettled = options.onSettled;
  }

  get state(): RunStreamLifecycleState {
    return this.lifecycle;
  }

  get generation(): number {
    return this.activeGeneration;
  }

  get currentSeq(): number {
    return this.latestSeq;
  }

  get oldestAvailableSeq(): number {
    if (!this.evicted) return 1;
    if (this.buffer.length > 0) return this.buffer[0].seq;
    return this.latestSeq + 1;
  }

  private clearGraceTimer() {
    if (this.graceTimer !== undefined) {
      clearTimeout(this.graceTimer);
      this.graceTimer = undefined;
    }
  }

  private clearHandoffTimer() {
    if (this.handoffTimer !== undefined) {
      clearTimeout(this.handoffTimer);
      this.handoffTimer = undefined;
    }
  }

  private scheduleHandoff(gen: number) {
    this.clearHandoffTimer();
    if (!this.requireClaim || !this.enableHandoff || this.lifecycle !== 'running') return;
    if (!Number.isFinite(this.streamWindowMs) || this.streamWindowMs <= 0) return;
    this.handoffTimer = setTimeout(() => {
      if (this.lifecycle !== 'running' || this.activeGeneration !== gen || this.controller.signal.aborted) return;
      const ticket = randomUUID();
      this.pendingTicketHash = hashSecret(ticket);
      this.activeWriter?.write({ ticket, handoff: true, afterSeq: this.latestSeq });
    }, this.streamWindowMs);
    this.handoffTimer.unref?.();
  }

  private startGraceTimer(gen: number) {
    if (this.lifecycle !== 'running' || this.activeGeneration !== gen) return;
    if (this.graceTimer !== undefined) return; // Idempotent for duplicate disconnect events.
    const graceGen = gen;
    this.graceTimer = setTimeout(() => {
      this.graceTimer = undefined;
      // Atomic race resolution: if a newer generation attached or run already
      // completed/cancelled before this callback executed, this timer is stale.
      if (this.lifecycle !== 'running' || this.activeGeneration !== graceGen || this.activeWriter) return;
      this.lifecycle = 'cancelled_grace_expired';
      this.clearHandoffTimer();
      this.pendingTicketHash = undefined;
      this.onSettled({
        adminId: this.adminId,
        ids: this.ids,
        resumeTokenHash: this.resumeTokenHash,
        finalReason: 'cancelled_grace_expired',
      });
      this.controller.abort(Error('disconnect_grace_expired'));
    }, Math.max(0, this.disconnectGraceMs));
    this.graceTimer.unref?.();
  }

  private handleStreamClose(gen: number, res: ServerResponse, onDisconnectMetric?: () => void) {
    // Late close from a superseded/half-open old generation is completely inert.
    if (this.activeGeneration !== gen) return;
    if (res.writableEnded || this.lifecycle !== 'running') return;
    this.activeWriter = undefined;
    this.clearHandoffTimer();
    onDisconnectMetric?.();
    this.startGraceTimer(gen);
  }

  attachInitial(
    res: ServerResponse,
    createWriter: (res: ServerResponse) => RunStreamWriter,
    onDisconnectMetric?: () => void,
  ): number {
    this.activeGeneration = 1;
    const gen = this.activeGeneration;
    const writer = createWriter(res);
    this.activeWriter = writer;
    res.on('close', () => this.handleStreamClose(gen, res, onDisconnectMetric));
    // Deliver high-entropy resumeToken on initial stream start (before seq 1)
    // so disconnects even before the first business frame can resume(0).
    writer.write({ type: 'resume_init', resumeToken: this.resumeToken, generation: gen, latestSeq: this.latestSeq });
    this.scheduleHandoff(gen);
    return gen;
  }

  pushFrame(frame: RunFrame): void {
    this.latestSeq = frame.seq;
    const serializedBytes = Buffer.byteLength(JSON.stringify(frame)) + 1;
    this.buffer.push({ seq: frame.seq, frame, bytes: serializedBytes });
    this.bufferedBytes += serializedBytes;
    while (
      this.buffer.length > this.maxEvents
      || (this.buffer.length > 0 && this.bufferedBytes > this.maxBytes)
    ) {
      const removed = this.buffer.shift()!;
      this.bufferedBytes -= removed.bytes;
      this.evicted = true;
    }
    this.activeWriter?.write(frame);
  }

  /**
   * Validates credentials and `afterSeq` without mutating any state on failure.
   */
  validateResume(params: {
    adminId: string;
    ids: RunIds;
    resumeToken?: string;
    ticket?: string;
    afterSeq?: unknown;
  }): { ok: true; afterSeq: number } | { ok: false; status: number; error: string; reason?: Exclude<RunStreamLifecycleState, 'running'> } {
    if (
      params.adminId !== this.adminId
      || params.ids.sessionId !== this.ids.sessionId
      || params.ids.messageId !== this.ids.messageId
      || params.ids.webTurnId !== this.ids.webTurnId
    ) {
      return { ok: false, status: 403, error: 'invalid_resume' };
    }
    const tokenOk = typeof params.resumeToken === 'string' && params.resumeToken.length > 0
      && safeHashEqual(hashSecret(params.resumeToken), this.resumeTokenHash);
    const ticketOk = typeof params.ticket === 'string' && params.ticket.length > 0
      && this.pendingTicketHash !== undefined
      && safeHashEqual(hashSecret(params.ticket), this.pendingTicketHash);
    if (!tokenOk && !ticketOk) {
      return { ok: false, status: 403, error: 'invalid_resume' };
    }
    if (this.lifecycle === 'cancelled_grace_expired' || this.lifecycle === 'cancelled_explicit') {
      return { ok: false, status: 409, error: 'run_cancelled', reason: this.lifecycle };
    }
    let afterSeq: number;
    if (params.afterSeq === undefined) {
      // Backward compatibility for legacy planned handoff ticket without afterSeq.
      if (!ticketOk) return { ok: false, status: 400, error: 'invalid_after_seq' };
      afterSeq = this.latestSeq;
    } else {
      if (
        typeof params.afterSeq !== 'number'
        || !Number.isInteger(params.afterSeq)
        || params.afterSeq < 0
        || params.afterSeq > this.latestSeq
      ) {
        return { ok: false, status: 400, error: 'invalid_after_seq' };
      }
      afterSeq = params.afterSeq;
    }
    return { ok: true, afterSeq };
  }

  async attachResume(
    res: ServerResponse,
    params: {
      adminId: string;
      ids: RunIds;
      resumeToken?: string;
      ticket?: string;
      afterSeq?: unknown;
    },
    createWriter: (res: ServerResponse) => RunStreamWriter,
    onDisconnectMetric?: () => void,
  ): Promise<AttachResumeResult> {
    const check = this.validateResume(params);
    if (!check.ok) {
      return check;
    }
    if (res.destroyed) {
      return { ok: false, status: 409, error: 'stream_destroyed' };
    }
    const { afterSeq } = check;
    const isGap = afterSeq < this.oldestAvailableSeq - 1;

    if (isGap) {
      // Replay buffer overflowed: strictly read-only gap notification.
      // Never mutate activeGeneration, activeWriter, graceTimer, handoffTimer,
      // or pendingTicketHash so concurrent/newer live streams and any active
      // 60s disconnect grace timer are completely unaffected.
      const observedGeneration = this.activeGeneration;
      const state = await this.readStatus().catch(() => undefined);
      if (res.destroyed) {
        return { ok: false, status: 409, error: 'stream_destroyed' };
      }
      const gapWriter = createWriter(res);
      gapWriter.write({
        type: 'replay_gap',
        generation: observedGeneration,
        oldestBufferedSeq: this.oldestAvailableSeq,
        latestSeq: this.latestSeq,
        ...(state && { state }),
      });
      gapWriter.end();
      return { ok: true, status: 200, generation: observedGeneration, replayGap: true };
    }

    // Atomically clear disconnect grace & advance generation BEFORE ending old
    // writer so any half-open old stream is cleanly superseded without triggering
    // a disconnect abort or stale grace timer.
    this.clearGraceTimer();
    this.clearHandoffTimer();
    this.pendingTicketHash = undefined;

    const priorWriter = this.activeWriter;
    this.activeGeneration += 1;
    const gen = this.activeGeneration;

    const nextWriter = createWriter(res);
    // Emit handshake + replay slice synchronously BEFORE assigning activeWriter
    // so live pushFrame() calls can never interleave ahead of replayed frames.
    nextWriter.write({ type: 'resume_init', generation: gen, latestSeq: this.latestSeq });
    for (const entry of this.buffer) {
      if (entry.seq > afterSeq) {
        nextWriter.write(entry.frame);
      }
    }

    if (this.lifecycle === 'completed') {
      nextWriter.end();
      return { ok: true, status: 200, generation: gen, replayGap: false };
    }

    this.activeWriter = nextWriter;
    res.on('close', () => this.handleStreamClose(gen, res, onDisconnectMetric));

    if (priorWriter && priorWriter !== nextWriter) {
      try {
        priorWriter.end();
      } catch {
        // Ignore already closed prior writer.
      }
    }

    this.scheduleHandoff(gen);
    return { ok: true, status: 200, generation: gen, replayGap: false };
  }

  markExplicitCancel(): void {
    if (this.lifecycle === 'cancelled_explicit') return;
    this.lifecycle = 'cancelled_explicit';
    this.clearGraceTimer();
    this.clearHandoffTimer();
    this.pendingTicketHash = undefined;
    this.onSettled({
      adminId: this.adminId,
      ids: this.ids,
      resumeTokenHash: this.resumeTokenHash,
      finalReason: 'cancelled_explicit',
    });
    this.controller.abort(Error('explicit_cancel'));
    const writer = this.activeWriter;
    this.activeWriter = undefined;
    try {
      writer?.end();
    } catch {
      // Ignore already closed writer.
    }
  }

  markCompleted(): void {
    this.clearGraceTimer();
    this.clearHandoffTimer();
    this.pendingTicketHash = undefined;
    if (this.lifecycle === 'running') {
      this.lifecycle = 'completed';
      this.onSettled({
        adminId: this.adminId,
        ids: this.ids,
        resumeTokenHash: this.resumeTokenHash,
        finalReason: 'completed',
      });
    }
    const writer = this.activeWriter;
    this.activeWriter = undefined;
    try {
      writer?.end();
    } catch {
      // Ignore already closed writer.
    }
  }

  dispose(): void {
    this.clearGraceTimer();
    this.clearHandoffTimer();
    this.pendingTicketHash = undefined;
    const writer = this.activeWriter;
    this.activeWriter = undefined;
    try {
      writer?.end();
    } catch {
      // Ignore already closed writer.
    }
  }
}

/**
 * Tracks active and recently-settled Service Run stream sessions inside `http.ts`.
 * Keeps completed sessions briefly replayable (bounded to 64 completed sessions)
 * and prevents cancelled runs from ever being revived by a late resume.
 */
export class RunStreamRegistry {
  private readonly sessions = new Map<string, RunStreamSession>();
  private readonly settled = new Map<string, SettledSessionMeta>();
  private readonly maxRetainedCompleted = 64;
  private readonly maxSettled = 256;

  register(session: RunStreamSession): void {
    const key = runStreamKey(session.ids);
    this.settled.delete(key);
    this.sessions.set(key, session);
    this.prune();
  }

  get(ids: RunIds): RunStreamSession | undefined {
    return this.sessions.get(runStreamKey(ids));
  }

  markSettled(meta: SettledSessionMeta): void {
    const key = runStreamKey(meta.ids);
    this.settled.set(key, meta);
    if (meta.finalReason !== 'completed') {
      // Cancelled sessions must never be resumed or revived.
      this.sessions.delete(key);
    }
    this.prune();
  }

  markExplicitCancel(ids: RunIds): boolean {
    const session = this.sessions.get(runStreamKey(ids));
    if (!session) return false;
    session.markExplicitCancel();
    return true;
  }

  /**
   * Checks a resume attempt when no active session exists:
   * - Valid credentials for a recently cancelled session -> 409 (never revive)
   * - Any invalid/forged/unknown credentials -> 403 (zero info leak)
   */
  rejectMissingSession(params: {
    adminId: string;
    ids: RunIds;
    resumeToken?: string;
  }): { status: number; error: string; reason?: Exclude<RunStreamLifecycleState, 'running'> } {
    const meta = this.settled.get(runStreamKey(params.ids));
    if (
      meta
      && meta.adminId === params.adminId
      && typeof params.resumeToken === 'string'
      && params.resumeToken.length > 0
      && safeHashEqual(hashSecret(params.resumeToken), meta.resumeTokenHash)
    ) {
      if (meta.finalReason === 'cancelled_grace_expired' || meta.finalReason === 'cancelled_explicit') {
        return { status: 409, error: 'run_cancelled', reason: meta.finalReason };
      }
    }
    return { status: 403, error: 'invalid_resume' };
  }

  disposeAll(): void {
    for (const session of this.sessions.values()) {
      session.dispose();
    }
    this.sessions.clear();
    this.settled.clear();
  }

  private prune(): void {
    let completedCount = 0;
    for (const session of this.sessions.values()) {
      if (session.state !== 'running') completedCount++;
    }
    if (completedCount > this.maxRetainedCompleted) {
      for (const [key, session] of this.sessions) {
        if (session.state !== 'running') {
          session.dispose();
          this.sessions.delete(key);
          completedCount--;
          if (completedCount <= this.maxRetainedCompleted) break;
        }
      }
    }
    while (this.settled.size > this.maxSettled) {
      const oldest = this.settled.keys().next().value;
      if (oldest === undefined) break;
      this.settled.delete(oldest);
    }
  }
}
