import {
  createCodexTraceId,
  normalizeStreamRoute,
  sanitizeClientStreamTelemetry,
  sanitizeTraceId,
  type ClientStreamTelemetry,
  type CodexStreamCloseKind,
  type CodexStreamCloseReason,
  type CodexStreamPhase,
  type CodexStreamRoute,
  type CodexStreamTerminalType,
} from '../../shared/codex-stream';

export type CodexStreamTelemetryListener = (telemetry: ClientStreamTelemetry) => void;

const listeners = new Set<CodexStreamTelemetryListener>();
const activeTurnTrackers = new Map<string, ClientStreamTracker[]>();

export function subscribeCodexStreamTelemetry(listener: CodexStreamTelemetryListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Registers an active UI turn scope (called from useAgentRunner) so stream
 * trackers created during this turn receive the real UI settlement timestamp
 * (`uiFinishedAtMs`) after chat state and loading indicator settle.
 */
export function beginTurnUiTelemetry(turnId: string): void {
  activeTurnTrackers.set(turnId, []);
}

export function finishTurnUiTelemetry(turnId: string): void {
  const trackers = activeTurnTrackers.get(turnId);
  if (!trackers) return;
  activeTurnTrackers.delete(turnId);
  for (const tracker of trackers) {
    tracker.finishUi();
  }
}

export function publishClientStreamTelemetry(
  telemetry: ClientStreamTelemetry,
): ClientStreamTelemetry {
  const sanitized = sanitizeClientStreamTelemetry(telemetry);
  for (const listener of listeners) {
    try {
      listener(sanitized);
    } catch {
      // Telemetry observers must never interfere with stream execution.
    }
  }
  return sanitized;
}

export class ClientStreamTracker {
  readonly traceId: string;
  readonly route: CodexStreamRoute;
  readonly phase?: CodexStreamPhase;
  private readonly turnId?: string;
  private readonly startMs: number;
  private headersAtMs?: number;
  private firstByteAtMs?: number;
  private firstFrameAtMs?: number;
  private lastByteAtMs?: number;
  private lastFrameAtMs?: number;
  private terminalFrameAtMs?: number;
  private terminalFrameType?: CodexStreamTerminalType;
  private streamEndAtMs?: number;
  private streamClose?: CodexStreamCloseKind;
  private readerCancelMs?: number;
  private readerCancelTimedOut?: boolean;
  private serviceFinishedAtMs?: number;
  private uiFinishedAtMs?: number;
  private closeReason: CodexStreamCloseReason = 'unknown';
  private keepaliveNegotiatedMs?: number;
  private keepalivePings = 0;
  private frameCount = 0;
  private byteCount = 0;
  private httpStatus?: number;
  private publishedService = false;
  private publishedUi = false;

  constructor(options: { route: string; phase?: CodexStreamPhase; traceId?: string; turnId?: string }) {
    this.traceId = sanitizeTraceId(options.traceId) ?? createCodexTraceId();
    this.route = normalizeStreamRoute(options.route);
    this.phase = options.phase;
    this.turnId = options.turnId;
    this.startMs = performance.now();
    if (this.turnId && activeTurnTrackers.has(this.turnId)) {
      activeTurnTrackers.get(this.turnId)!.push(this);
    }
  }

  private elapsed(): number {
    return Math.max(0, performance.now() - this.startMs);
  }

  markHeaders(status?: number, keepaliveNegotiatedMs?: number) {
    if (this.headersAtMs === undefined) this.headersAtMs = this.elapsed();
    if (status !== undefined) this.httpStatus = status;
    if (keepaliveNegotiatedMs !== undefined && keepaliveNegotiatedMs > 0) {
      this.keepaliveNegotiatedMs = keepaliveNegotiatedMs;
    }
  }

  markBytes(byteLength: number) {
    if (byteLength <= 0) return;
    const now = this.elapsed();
    if (this.firstByteAtMs === undefined) this.firstByteAtMs = now;
    this.lastByteAtMs = now;
    this.byteCount += byteLength;
  }

  markKeepalivePing() {
    this.keepalivePings++;
  }

  markFrame() {
    const now = this.elapsed();
    if (this.firstFrameAtMs === undefined) this.firstFrameAtMs = now;
    this.lastFrameAtMs = now;
    this.frameCount++;
  }

  markTerminalFrame(type: CodexStreamTerminalType) {
    if (this.terminalFrameAtMs === undefined) {
      this.terminalFrameAtMs = this.elapsed();
      this.terminalFrameType = type;
    }
  }

  markStreamClose(kind: CodexStreamCloseKind, reason?: CodexStreamCloseReason) {
    if (this.streamEndAtMs === undefined) this.streamEndAtMs = this.elapsed();
    if (this.streamClose === undefined) this.streamClose = kind;
    if (reason && this.closeReason === 'unknown') this.closeReason = reason;
  }

  setCloseReason(reason: CodexStreamCloseReason) {
    this.closeReason = reason;
  }

  markReaderCancel(durationMs: number, timedOut: boolean) {
    this.readerCancelMs = durationMs;
    this.readerCancelTimedOut = timedOut;
  }

  markServiceFinished() {
    if (this.serviceFinishedAtMs === undefined) this.serviceFinishedAtMs = this.elapsed();
  }

  markUiFinished() {
    if (this.uiFinishedAtMs === undefined) this.uiFinishedAtMs = this.elapsed();
  }

  snapshot(): ClientStreamTelemetry {
    return sanitizeClientStreamTelemetry({
      traceId: this.traceId,
      hop: 'client',
      route: this.route,
      phase: this.phase,
      requestStartMs: 0,
      headersAtMs: this.headersAtMs,
      firstByteAtMs: this.firstByteAtMs,
      firstFrameAtMs: this.firstFrameAtMs,
      lastByteAtMs: this.lastByteAtMs,
      lastFrameAtMs: this.lastFrameAtMs,
      terminalFrameAtMs: this.terminalFrameAtMs,
      terminalFrameType: this.terminalFrameType,
      streamEndAtMs: this.streamEndAtMs,
      streamClose: this.streamClose,
      readerCancelMs: this.readerCancelMs,
      readerCancelTimedOut: this.readerCancelTimedOut,
      serviceFinishedAtMs: this.serviceFinishedAtMs,
      uiFinishedAtMs: this.uiFinishedAtMs,
      closeReason: this.closeReason,
      keepaliveNegotiatedMs: this.keepaliveNegotiatedMs,
      keepalivePings: this.keepalivePings,
      frameCount: this.frameCount,
      byteCount: this.byteCount,
      httpStatus: this.httpStatus,
    });
  }

  /** Marks service-layer completion (without fabricating UI completion). */
  finish(): ClientStreamTelemetry {
    this.markServiceFinished();
    const snap = this.snapshot();
    if (!this.publishedService) {
      this.publishedService = true;
      return publishClientStreamTelemetry(snap);
    }
    return snap;
  }

  /** Called by the UI runner once user-facing state and loading indicator settle. */
  finishUi(): ClientStreamTelemetry {
    this.markServiceFinished();
    this.markUiFinished();
    const snap = this.snapshot();
    if (!this.publishedUi) {
      this.publishedUi = true;
      return publishClientStreamTelemetry(snap);
    }
    return snap;
  }
}
