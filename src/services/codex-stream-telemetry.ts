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
  type UiFinishedFallbackReason,
} from '../../shared/codex-stream';

export type CodexStreamTelemetryListener = (telemetry: ClientStreamTelemetry) => void;

const listeners = new Set<CodexStreamTelemetryListener>();
const activeTurnTrackers = new Map<string, ClientStreamTracker[]>();
const composerInteractiveWaiters = new Set<() => void>();
const UI_INTERACTIVE_WAIT_MAX_MS = 2_000;

export function subscribeCodexStreamTelemetry(listener: CodexStreamTelemetryListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function queryComposerTextareas(): HTMLTextAreaElement[] {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return [];
  return Array.from(document.querySelectorAll<HTMLTextAreaElement>('[data-chat-input-textarea]'));
}

function isComposerInteractiveInDom(): boolean {
  const textareas = queryComposerTextareas();
  if (textareas.length === 0) return true;
  return textareas.every(el => !el.disabled);
}

/**
 * Called by ChatInput's post-commit effect once `!inputDisabled && !isLoading`
 * has committed to the DOM, waking any pending UI telemetry settlement waiters.
 */
export function notifyComposerInteractive(): void {
  for (const notify of Array.from(composerInteractiveWaiters)) {
    try {
      notify();
    } catch {
      // Never interfere with React effects.
    }
  }
}

/**
 * Registers an active UI turn scope (called from useAgentRunner) so stream
 * trackers created during this turn receive the real UI settlement timestamps
 * (`uiStateSettledAtMs` after `endLoading` and `uiFinishedAtMs` after the
 * composer DOM actually recovers interactivity).
 */
export function beginTurnUiTelemetry(turnId: string): void {
  activeTurnTrackers.set(turnId, []);
}

export function markTurnUiStateSettled(turnId: string): void {
  const trackers = activeTurnTrackers.get(turnId);
  if (!trackers) return;
  for (const tracker of trackers) {
    tracker.markUiStateSettled();
  }
}

export function finishTurnUiTelemetry(turnId: string): void {
  const trackers = activeTurnTrackers.get(turnId);
  if (!trackers) return;
  activeTurnTrackers.delete(turnId);
  for (const tracker of trackers) {
    tracker.markUiStateSettled();
  }
  const emitUiFinished = (interactiveConfirmed: boolean, fallbackReason?: UiFinishedFallbackReason) => {
    for (const tracker of trackers) {
      tracker.finishUi({ interactiveConfirmed, fallbackReason });
    }
  };
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    emitUiFinished(true);
    return;
  }

  // Ensure `uiFinishedAtMs` is stamped strictly AFTER React commits both
  // `endLoading` and `withSubmission` (`sendBusy = false`) so the actual DOM
  // composer textarea has `disabled === false` before emitting UI completion.
  let settled = false;
  let scheduledEmit = false;
  let observers: MutationObserver[] = [];
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;

  const cleanup = () => {
    composerInteractiveWaiters.delete(onPotentialInteractive);
    for (const obs of observers) {
      try {
        obs.disconnect();
      } catch {
        // Ignore observer teardown errors.
      }
    }
    observers = [];
    if (fallbackTimer !== undefined) {
      clearTimeout(fallbackTimer);
      fallbackTimer = undefined;
    }
  };

  const finalize = (fromFallback = false) => {
    if (settled) return;
    settled = true;
    cleanup();
    if (fromFallback && !isComposerInteractiveInDom()) {
      emitUiFinished(false, 'timeout_still_disabled');
    } else {
      emitUiFinished(true);
    }
  };

  const scheduleFinalizeAfterMutation = () => {
    if (settled || scheduledEmit) return;
    scheduledEmit = true;
    cleanup();
    // Run in a fresh macrotask strictly after DOM mutation & MutationObserver microtasks.
    setTimeout(() => finalize(false), 0);
  };

  const onPotentialInteractive = () => {
    if (settled || scheduledEmit) return;
    if (isComposerInteractiveInDom()) {
      scheduleFinalizeAfterMutation();
    }
  };

  composerInteractiveWaiters.add(onPotentialInteractive);
  fallbackTimer = setTimeout(() => finalize(true), UI_INTERACTIVE_WAIT_MAX_MS);
  (fallbackTimer as { unref?: () => void }).unref?.();

  window.requestAnimationFrame(() => {
    if (settled || scheduledEmit) return;
    setTimeout(() => {
      if (settled || scheduledEmit) return;
      const disabledInputs = queryComposerTextareas().filter(el => el.disabled);
      if (disabledInputs.length === 0) {
        finalize(false);
      } else if (observers.length === 0 && typeof MutationObserver === 'function') {
        for (const el of disabledInputs) {
          const obs = new MutationObserver(() => {
            if (isComposerInteractiveInDom()) {
              scheduleFinalizeAfterMutation();
            }
          });
          obs.observe(el, { attributes: true, attributeFilter: ['disabled'] });
          observers.push(obs);
        }
      }
    }, 0);
  });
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
  private uiStateSettledAtMs?: number;
  private uiFinishedAtMs?: number;
  private uiInteractiveConfirmed?: boolean;
  private uiFinishedFallbackReason?: UiFinishedFallbackReason;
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

  markUiStateSettled() {
    if (this.uiStateSettledAtMs === undefined) this.uiStateSettledAtMs = this.elapsed();
  }

  markUiFinished() {
    if (this.uiFinishedAtMs === undefined) this.uiFinishedAtMs = this.elapsed();
  }

  snapshot(telemetryStage?: 'service' | 'ui'): ClientStreamTelemetry {
    return sanitizeClientStreamTelemetry({
      traceId: this.traceId,
      hop: 'client',
      telemetryStage,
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
      uiStateSettledAtMs: this.uiStateSettledAtMs,
      uiFinishedAtMs: this.uiFinishedAtMs,
      uiInteractiveConfirmed: this.uiInteractiveConfirmed,
      uiFinishedFallbackReason: this.uiFinishedFallbackReason,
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
    const snap = this.snapshot('service');
    if (!this.publishedService) {
      this.publishedService = true;
      return publishClientStreamTelemetry(snap);
    }
    return snap;
  }

  /** Called after React DOM commit/paint once user-facing UI has settled (or fallback timeout). */
  finishUi(options?: {
    interactiveConfirmed?: boolean;
    fallbackReason?: UiFinishedFallbackReason;
  }): ClientStreamTelemetry {
    this.markServiceFinished();
    this.markUiStateSettled();
    this.markUiFinished();
    const confirmed = options?.interactiveConfirmed ?? true;
    this.uiInteractiveConfirmed = confirmed;
    this.uiFinishedFallbackReason = !confirmed && options?.fallbackReason
      ? options.fallbackReason
      : undefined;
    const snap = this.snapshot('ui');
    if (!this.publishedUi) {
      this.publishedUi = true;
      return publishClientStreamTelemetry(snap);
    }
    return snap;
  }
}
