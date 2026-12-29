import { randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import type { CodexActivity } from '../../src/lib/codex-progress';
import type { StopReason } from './decision-budget';

const events = channel('oddenova.codex.run');
const decisionEvents = channel('oddenova.codex.decision');

export type DecisionEntryPoint = 'router' | 'run' | 'direct';
export type DecisionDeliveryMode = 'normal' | 'delegated' | 'fallback' | 'locked_fallback' | 'failed' | 'cancelled';

export interface DecisionSummary {
  trace: string;
  phase: 'decision' | 'progress' | 'delivery';
  entry: DecisionEntryPoint;
  queueMs: number;
  initMs: number;
  totalMs: number;
  cumulativeGenerationWaitMs: number;
  maxContinuousGenerationWaitMs: number;
  nativeBatches: number;
  nativeSubcommands: number;
  dynamicCalls: {
    webPage: number;
    image: number;
    humming: number;
    piece: number;
    research: number;
  };
  upstreamCalls: number;
  cacheHits: number;
  successes: number;
  failures: number;
  rejections: number;
  maxConcurrency: number;
  corrections: number;
  firstStopReason: StopReason;
  delivery: DecisionDeliveryMode;
}

function nonNegativeInt(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

export function publishDecisionSummary(summary: Omit<DecisionSummary, 'trace'>) {
  if (!decisionEvents.hasSubscribers) return;
  const payload: DecisionSummary = {
    trace: randomUUID(),
    phase: summary.phase,
    entry: summary.entry,
    queueMs: nonNegativeInt(summary.queueMs),
    initMs: nonNegativeInt(summary.initMs),
    totalMs: nonNegativeInt(summary.totalMs),
    cumulativeGenerationWaitMs: nonNegativeInt(summary.cumulativeGenerationWaitMs),
    maxContinuousGenerationWaitMs: nonNegativeInt(summary.maxContinuousGenerationWaitMs),
    nativeBatches: nonNegativeInt(summary.nativeBatches),
    nativeSubcommands: nonNegativeInt(summary.nativeSubcommands),
    dynamicCalls: {
      webPage: nonNegativeInt(summary.dynamicCalls.webPage),
      image: nonNegativeInt(summary.dynamicCalls.image),
      humming: nonNegativeInt(summary.dynamicCalls.humming),
      piece: nonNegativeInt(summary.dynamicCalls.piece),
      research: nonNegativeInt(summary.dynamicCalls.research),
    },
    upstreamCalls: nonNegativeInt(summary.upstreamCalls),
    cacheHits: nonNegativeInt(summary.cacheHits),
    successes: nonNegativeInt(summary.successes),
    failures: nonNegativeInt(summary.failures),
    rejections: nonNegativeInt(summary.rejections),
    maxConcurrency: nonNegativeInt(summary.maxConcurrency),
    corrections: nonNegativeInt(summary.corrections),
    firstStopReason: summary.firstStopReason,
    delivery: summary.delivery,
  };
  decisionEvents.publish(payload);
}

export function attachDecisionLogger(write: (line: string) => void = line => console.info(line)) {
  const onDecision = (message: unknown) => {
    write('[codex.decision] ' + JSON.stringify(message));
  };
  decisionEvents.subscribe(onDecision);
  return () => { decisionEvents.unsubscribe(onDecision); };
}
type Stage = 'alignment' | 'decision' | 'open' | 'execution' | 'sounds' | 'score' |
  'validation' | 'snapshot' | 'confirmation' | 'commit' | 'receipt' | 'delivery';
type Outcome = 'started' | 'completed' | 'failed' | 'interrupted' | 'unknown' | 'disconnected';
const codes = new Set(['usageLimitExceeded', 'contextWindowExceeded', 'internalServerError',
  'unauthorized', 'badRequest', 'responseStreamDisconnected', 'responseStreamConnectionFailed',
  'httpConnectionFailed', 'responseTooManyFailedAttempts', 'sandboxError']);

function cliCode(info: unknown) {
  const name = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : undefined;
  return name && codes.has(name) ? name : 'unknown';
}

// An observation ID is local to this invocation. Never publish request IDs,
// tool arguments, provider messages or arbitrary exception properties.
export class RunDiagnostics {
  private readonly trace = randomUUID();
  private readonly start = performance.now();
  private stage: Stage = 'alignment';
  private since = this.start;

  static begin() {
    if (!events.hasSubscribers) return;
    const trace = new RunDiagnostics();
    trace.enter('alignment');
    return trace;
  }

  private write(source: 'service' | 'cli' | 'child' | 'picker' | 'picked' | 'validateTool' | 'progress',
    outcome: Outcome, reason = 'unknown', durationMs = performance.now() - this.since) {
    events.publish({ trace: this.trace, source, stage: this.stage, outcome, reason,
      elapsedMs: Math.round(performance.now() - this.start), durationMs: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0 });
  }

  enter(stage: Stage) {
    this.stage = stage;
    this.since = performance.now();
    this.write('service', 'started');
  }

  cli(child: boolean, status: unknown, info?: unknown, disconnected = false) {
    const outcome = status === 'completed' || status === 'failed' || status === 'interrupted' ? status : 'unknown';
    this.write(child ? 'child' : 'cli', disconnected ? 'disconnected' : outcome, cliCode(info));
  }

  activity(event: CodexActivity) {
    const source = event.kind === 'samples details' || event.kind === 'samples resolve' ? 'picker'
      : event.kind === 'samples picked' ? 'picked' : event.kind === 'music validate' ? 'validateTool' : undefined;
    if (source) this.write(source, event.error !== undefined ? 'failed' : event.stage === 'started' ? 'started' : 'completed',
      'unknown', event.durationMs ?? 0);
  }

  progress(signal: AbortSignal, start: number, failed: boolean) {
    this.write('progress', failed ? 'failed' : 'completed', signal.aborted ?
      (signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled') : 'unknown', performance.now() - start);
  }

  finish(signal: AbortSignal, error?: unknown, failed = false) {
    const reason = signal.aborted ? signal.reason : error;
    const category = reason instanceof Error && reason.name === 'TimeoutError' ? 'timeout'
      : signal.aborted ? 'cancelled'
      : error instanceof Error && error.message === 'Codex 未确认中断' ? 'interrupt_timeout'
      : error instanceof Error && error.message.startsWith('Codex RPC 超时 ') ? 'rpc_timeout'
      : error instanceof Error && error.message === 'usage_limit_exceeded' ? 'quota'
      : error instanceof Error && error.message === '编辑器版本已变化，取消本轮结果' ? 'conflict' : 'unknown';
    this.write('service', failed ? 'failed' : 'completed', category);
  }
}
