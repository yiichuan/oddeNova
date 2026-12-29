import { isValidCandidateSoundId } from './candidate-sound-id';

export const routerTimeouts = {
  decision: { generation: 35_000, server: 210_000, client: 225_000 },
  progress: { generation: 8_000, server: 15_000, client: 20_000 },
  delivery: { generation: 35_000, server: 35_000, client: 45_000 },
};

export class DecisionError extends Error {}

export interface DecisionFailure {
  raw: string;
  reason: string;
  retryCount: number;
  durationMs: number;
}

export type RouterFunction = { name: string; description?: string; parameters: object };
export type RouterRead = {
  type: 'routerRead';
  token: string;
  tool: string;
  args: Record<string, unknown>;
  timeoutMs?: number;
};

// Track per-read deadlines by AbortSignal so both browser and server paths can
// propagate remaining time through shared readers without changing public signatures.
type ReadStartCutoff = {
  signal?: AbortSignal;
  isStopped?: () => boolean;
};

const readDeadlines = new WeakMap<AbortSignal, number>();
const readStartCutoffs = new WeakMap<AbortSignal, ReadStartCutoff>();
const signalMonotonicStopChecks = new WeakMap<AbortSignal, () => boolean>();

export function registerStopNewReadsCheck(signal: AbortSignal, isStopped: () => boolean) {
  signalMonotonicStopChecks.set(signal, isStopped);
}

function normalizeCutoff(stopNewReads: AbortSignal | ReadStartCutoff): ReadStartCutoff {
  if (stopNewReads instanceof AbortSignal) {
    const check = signalMonotonicStopChecks.get(stopNewReads);
    return { signal: stopNewReads, ...(check && { isStopped: check }) };
  }
  const registered = stopNewReads.signal ? signalMonotonicStopChecks.get(stopNewReads.signal) : undefined;
  const combinedCheck = stopNewReads.isStopped && registered
    ? () => stopNewReads.isStopped!() || registered()
    : stopNewReads.isStopped ?? registered;
  return { signal: stopNewReads.signal, ...(combinedCheck && { isStopped: combinedCheck }) };
}

function mergeCutoffs(a?: ReadStartCutoff, b?: ReadStartCutoff): ReadStartCutoff | undefined {
  if (!a) return b;
  if (!b) return a;
  const signal = b.signal ?? a.signal;
  const isStopped = a.isStopped && b.isStopped
    ? () => a.isStopped!() || b.isStopped!()
    : b.isStopped ?? a.isStopped;
  return { signal, ...(isStopped && { isStopped }) };
}

export function bindReadDeadline(
  signal: AbortSignal,
  timeoutMs?: number,
  stopNewReads?: AbortSignal | ReadStartCutoff,
): AbortSignal {
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)) {
    const next = performance.now() + Math.max(0, timeoutMs);
    const existing = readDeadlines.get(signal);
    readDeadlines.set(signal, existing !== undefined ? Math.min(existing, next) : next);
  }
  if (stopNewReads) {
    const merged = mergeCutoffs(readStartCutoffs.get(signal), normalizeCutoff(stopNewReads));
    if (merged) readStartCutoffs.set(signal, merged);
  }
  return signal;
}

export function combineReadSignal(parent: AbortSignal, child?: AbortSignal): AbortSignal {
  if (!child) return parent;
  const combined = AbortSignal.any([parent, child]);
  const parentDeadline = readDeadlines.get(parent);
  const childDeadline = readDeadlines.get(child);
  const earliest = parentDeadline !== undefined && childDeadline !== undefined
    ? Math.min(parentDeadline, childDeadline)
    : childDeadline ?? parentDeadline;
  if (earliest !== undefined) readDeadlines.set(combined, earliest);
  const merged = mergeCutoffs(readStartCutoffs.get(parent), readStartCutoffs.get(child));
  if (merged) readStartCutoffs.set(combined, merged);
  return combined;
}

export function isNewReadStopped(signal?: AbortSignal): boolean {
  if (!signal) return false;
  if (signal.aborted) return true;
  const deadline = readDeadlines.get(signal);
  if (deadline !== undefined && performance.now() >= deadline) return true;
  const cutoff = readStartCutoffs.get(signal);
  if (!cutoff) return false;
  const registered = cutoff.signal ? signalMonotonicStopChecks.get(cutoff.signal) : undefined;
  return Boolean(cutoff.signal?.aborted || cutoff.isStopped?.() || registered?.());
}

export function remainingReadTimeoutMs(signal?: AbortSignal): number | undefined {
  if (!signal) return undefined;
  const deadline = readDeadlines.get(signal);
  if (isNewReadStopped(signal)) return deadline !== undefined || readStartCutoffs.has(signal) ? 0 : undefined;
  if (deadline === undefined) return undefined;
  return Math.max(0, Math.ceil(deadline - performance.now()));
}

export class HummingFanoutLimiter {
  private readonly maxNew: number;
  private readonly maxConcurrency: number;
  private newUsed = 0;
  private inFlight = 0;
  private peakConcurrency = 0;
  private waiters: Array<() => void> = [];

  constructor(maxNew = 8, maxConcurrency = 2) {
    this.maxNew = maxNew;
    this.maxConcurrency = maxConcurrency;
  }

  stats() {
    return { newUsed: this.newUsed, inFlight: this.inFlight, peakConcurrency: this.peakConcurrency };
  }

  async run<T>(isCached: boolean, signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (isCached) return task();
    if (this.newUsed >= this.maxNew) {
      throw new Error('humming_transcription_limit_reached');
    }
    this.newUsed++;
    const release = await this.acquire(signal);
    try {
      signal.throwIfAborted();
      return await task();
    } finally {
      release();
    }
  }

  private acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    if (this.inFlight < this.maxConcurrency) {
      this.inFlight++;
      if (this.inFlight > this.peakConcurrency) this.peakConcurrency = this.inFlight;
      return Promise.resolve(this.makeRelease());
    }
    return new Promise<() => void>((resolve, reject) => {
      const onAbort = () => {
        const index = this.waiters.indexOf(grant);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(signal.reason);
      };
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          this.wakeNext();
          reject(signal.reason);
          return;
        }
        this.inFlight++;
        if (this.inFlight > this.peakConcurrency) this.peakConcurrency = this.inFlight;
        resolve(this.makeRelease());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(grant);
    });
  }

  private makeRelease() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlight = Math.max(0, this.inFlight - 1);
      this.wakeNext();
    };
  }

  private wakeNext() {
    while (this.inFlight < this.maxConcurrency && this.waiters.length) {
      const next = this.waiters.shift()!;
      next();
    }
  }
}
type Field = { type: string; minimum?: number; items?: Field; maxItems?: number };

// Router tools use scalar fields and arrays of scalars. Reject unknown types.
function matchesField(value: unknown, field: Field): boolean {
  switch (field.type) {
    case 'string': return typeof value === 'string' && !!value.trim();
    case 'boolean': return typeof value === 'boolean';
    case 'integer': return typeof value === 'number' && Number.isInteger(value) && value >= (field.minimum ?? -Infinity);
    case 'array': return Array.isArray(value) && value.length <= (field.maxItems ?? Infinity)
      && value.every(item => field.items && matchesField(item, field.items));
    default: return false;
  }
}

export function validateDecision(text: string, functions: RouterFunction[], zh: boolean) {
  function invalid(reasonZh: string, reasonEn: string): never {
    // Only application-owned diagnostics enter the retry instructions.
    throw new DecisionError(zh ? reasonZh : reasonEn);
  }
  if (text.length > 100000) invalid('输出超过 100000 个字符。', 'Output exceeded 100000 characters.');
  const trimmed = text.trim();
  const json = trimmed.length >= 6 && trimmed.startsWith('```') && trimmed.endsWith('```')
    ? trimmed.slice(3, -3).replace(/^json/i, '').trim() : trimmed;
  let data;
  try { data = JSON.parse(json); }
  catch (error) {
    // Never quote parser messages: they can contain model or retrieved text.
    const offset = error instanceof SyntaxError && /position (\d+)/.exec(error.message);
    if (offset) {
      const n = Number(offset[1]) + 1;
      if (/after JSON/.test(error.message)) {
        return invalid(`第 ${n} 个字符起有多余内容。`, `Unexpected content after JSON at character ${n}.`);
      }
      return invalid(`第 ${n} 个字符处 JSON 语法错误。`, `Invalid JSON at character ${n}.`);
    }
    return invalid('无法解析 JSON，需要完整的 JSON 对象。', 'Expected a complete JSON object.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) invalid('需要一个对象。', 'Expected an object.');
  const count = Object.keys(data).length;
  if ('reply' in data) {
    if (count !== 1 || typeof data.reply !== 'string' || !data.reply.trim()) {
      invalid('直接回答只含非空字符串 reply。', 'A direct answer contains only a nonempty reply string.');
    }
    return { reply: data.reply.trim() as string };
  }
  const fn = functions.find(f => f.name === data.name);
  if (!fn) return invalid('name 必须是本轮可用的函数名。', 'Use a function name available this turn.');
  const args = data.arguments;
  if (count !== 2 || !args || typeof args !== 'object' || Array.isArray(args)) {
    invalid('函数调用顶层只含 name 和 arguments，所有参数都放在 arguments 对象中。',
      'Use only name and arguments at the top level. Put all parameters inside the arguments object.');
  }
  const { properties, required = [] } = fn.parameters as { properties: Record<string, Field>; required?: string[] };
  for (const name of required) {
    if (!Object.hasOwn(args, name)) invalid(`缺少 arguments.${name}。`, `Missing arguments.${name}.`);
  }
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, name)) invalid('arguments 中含未定义的字段。', 'Unexpected field in arguments.');
    if (!matchesField(value, properties[name]) ||
      (name === 'sampleCandidateId' && !isValidCandidateSoundId(String(value)))) {
      invalid(`arguments.${name} 不符合参数定义。`, `Invalid arguments.${name}. Check its schema.`);
    }
  }
  return { name: fn.name, arguments: args as Record<string, unknown> };
}
