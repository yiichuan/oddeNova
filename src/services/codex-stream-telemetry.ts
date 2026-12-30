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

export function subscribeCodexStreamTelemetry(listener: CodexStreamTelemetryListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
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
  private uiFinishedAtMs?: number;
  private closeReason: CodexStreamCloseReason = 'unknown';
  private keepaliveNegotiatedMs?: number;
  private keepalivePings = 0;
  private frameCount = 0;
  private byteCount = 0;
  private httpStatus?: number;
  private published = false;

  constructor(options: { route: string; phase?: CodexStreamPhase; traceId?: string }) {
    this.traceId = sanitizeTraceId(options.traceId) ?? createCodexTraceId();
    this.route = normalizeStreamRoute(options.route);
    this.phase = options.phase;
    this.startMs = performance.now();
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
      uiFinishedAtMs: this.uiFinishedAtMs,
      closeReason: this.closeReason,
      keepaliveNegotiatedMs: this.keepaliveNegotiatedMs,
      keepalivePings: this.keepalivePings,
      frameCount: this.frameCount,
      byteCount: this.byteCount,
      httpStatus: this.httpStatus,
    });
  }

  finish(): ClientStreamTelemetry {
    this.markUiFinished();
    const snap = this.snapshot();
    if (!this.published) {
      this.published = true;
      return publishClientStreamTelemetry(snap);
    }
    return snap;
  }
}
