import { HummingFanoutLimiter, registerStopNewReadsCheck } from '../../shared/codex-decision';
import { normalizeWebUrl } from '../../shared/web-reader';

export const DECISION_BUDGET_LIMITS = {
  maxHeavy: 16,
  maxNative: 12,
  maxLight: 4,
  maxHeavyConcurrency: 2,
  maxHummingNew: 8,
  maxHummingConcurrency: 2,
  softReminderHeavyAt: 8,
  softReminderMs: 90_000,
  stopNewReadsMs: 120_000,
  inFlightCutoffMs: 145_000,
  convergeDeadlineMs: 180_000,
  serverHardDeadlineMs: 210_000,
  nativeSubcommandTimeoutMs: 25_000,
  webPageTimeoutMs: 60_000,
  mediaReadTimeoutMs: 100_000,
  lightReadTimeoutMs: 25_000,
  stallThreshold: 3,
  maxBatchCommands: 24,
} as const;

export type NativeTool = 'search_query' | 'open' | 'find';
export type DynamicHeavyTool = 'readWebPage' | 'readImage' | 'readHumming';
export type LightTool = 'pieceOverview' | 'pieceContour' | 'pieceNotes' | 'pieceTime' | 'readResearch';
export type HeavyTool = NativeTool | DynamicHeavyTool;
export type BudgetTool = HeavyTool | LightTool;

export type DenialReason =
  | 'read_deadline_reached'
  | 'search_stalled'
  | 'native_budget_exhausted'
  | 'heavy_budget_exhausted'
  | 'light_budget_exhausted'
  | 'reserved_for_required_read';

export type StopReason =
  | 'none'
  | 'completed'
  | 'delegated'
  | 'search_timeout'
  | 'read_timeout'
  | 'generation_timeout'
  | 'decision_deadline'
  | 'rpc_timeout'
  | 'cancelled'
  | 'disconnected'
  | 'budget_exhausted'
  | 'native_budget_exhausted'
  | 'light_budget_exhausted'
  | 'search_stalled'
  | 'read_deadline_reached'
  | 'converge_deadline'
  | 'repeated_violation'
  | 'decision_invalid'
  | 'error';

export type RequiredReadKind = 'search' | 'readWebPage' | 'readImage';
export type RequiredReadState = 'not_attempted' | 'succeeded' | 'failed' | 'budget_blocked';

export type AdmissionResult =
  | { allowed: true; seq: number; timeoutMs: number }
  | { allowed: false; reason: DenialReason; message: string; stopDrive: boolean };

export type VerifiedCandidate = { url: string; title: string };

export interface HeavyOutcome {
  tool: HeavyTool;
  success: boolean;
  cached?: boolean;
  timedOut?: boolean;
  /** Whether this outcome should update the required-read state for its tool (default true). */
  marksRequired?: boolean;
  sources?: { url: string; title?: string }[];
  imageUrls?: string[];
  contentDigest?: string;
  verifiedCandidates?: VerifiedCandidate[];
}

export interface DecisionBudgetMetrics {
  heavyUsed: number;
  nativeUsed: number;
  lightUsed: number;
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
  consecutiveNoNewEvidence: number;
  searchStalled: boolean;
  softReminderEmitted: boolean;
  firstStopReason: StopReason;
}

const NATIVE_TOOLS = new Set<string>(['search_query', 'open', 'find']);
const DYNAMIC_HEAVY_TOOLS = new Set<string>(['readWebPage', 'readImage', 'readHumming']);
const LIGHT_TOOLS = new Set<string>(['pieceOverview', 'pieceContour', 'pieceNotes', 'pieceTime', 'readResearch']);

export function isNativeTool(tool: string): tool is NativeTool {
  return NATIVE_TOOLS.has(tool);
}

export function isDynamicHeavyTool(tool: string): tool is DynamicHeavyTool {
  return DYNAMIC_HEAVY_TOOLS.has(tool);
}

export function isLightTool(tool: string): tool is LightTool {
  return LIGHT_TOOLS.has(tool);
}

function violationCategoryOf(reason: DenialReason): string {
  switch (reason) {
    case 'native_budget_exhausted': return 'native_budget';
    case 'heavy_budget_exhausted': return 'heavy_budget';
    case 'light_budget_exhausted': return 'light_budget';
    case 'search_stalled': return 'search_stalled';
    case 'read_deadline_reached': return 'read_deadline';
    case 'reserved_for_required_read': return 'reserved_required';
  }
}

function denialToStopReason(reason: DenialReason): StopReason {
  switch (reason) {
    case 'native_budget_exhausted': return 'native_budget_exhausted';
    case 'heavy_budget_exhausted': return 'budget_exhausted';
    case 'light_budget_exhausted': return 'light_budget_exhausted';
    case 'search_stalled': return 'search_stalled';
    case 'read_deadline_reached': return 'read_deadline_reached';
    case 'reserved_for_required_read': return 'budget_exhausted';
  }
}

function sanitizeTitle(title: string, fallbackUrl: string): string {
  const cleaned = title
    .replace(/\{[^}]*@sample:[^}]*\}/g, '')
    .replace(/[{}[\]\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || fallbackUrl.slice(0, 120);
}

function sanitizeUrl(raw: string): string | undefined {
  if (typeof raw !== 'string' || raw.length > 2000 || /[\s()<>[\]`"']/.test(raw)) return undefined;
  return normalizeWebUrl(raw) ?? undefined;
}

export interface DecisionBudgetOptions {
  locale: 'zh' | 'en';
  now?: () => number;
  limits?: Partial<typeof DECISION_BUDGET_LIMITS>;
}

/**
 * Per-Run budget, concurrency, stall detection, stepped deadlines and
 * deterministic fallback controller for NativeRouter `decision` wakes.
 */
export class DecisionBudget {
  readonly locale: 'zh' | 'en';
  readonly limits: typeof DECISION_BUDGET_LIMITS;
  readonly hummingLimiter: HummingFanoutLimiter;
  private readonly now: () => number;
  private readonly startedAt: number;

  private heavyUsed = 0;
  private nativeUsed = 0;
  private lightUsed = 0;
  private admissionSeq = 0;
  private progressSeq = 0;

  private heavyInFlight = 0;
  private lightInFlight = 0;
  private maxConcurrency = 0;
  private heavyWaiters: Array<() => void> = [];

  private nativeBatches = 0;
  private nativeSubcommands = 0;
  private dynamicCalls = { webPage: 0, image: 0, humming: 0, piece: 0, research: 0 };
  private upstreamCalls = 0;
  private cacheHits = 0;
  private successes = 0;
  private failures = 0;
  private timedOutReads = 0;
  private rejections = 0;
  private attemptedReads = 0;

  private softReminderEmitted = false;
  private consecutiveNoNewEvidence = 0;
  private searchStalled = false;
  private seenSourceUrls = new Set<string>();
  private seenImageUrls = new Set<string>();
  private seenEvidenceDigests = new Set<string>();

  private verifiedCandidates: VerifiedCandidate[] = [];
  private verifiedCandidateUrls = new Set<string>();

  private requiredReads = new Set<RequiredReadKind>();
  private requiredStates: Record<RequiredReadKind, RequiredReadState> = {
    search: 'not_attempted',
    readWebPage: 'not_attempted',
    readImage: 'not_attempted',
  };

  private violations = new Map<string, { count: number; groupId: string; progressSeq: number }>();
  private firstStopReason: StopReason = 'none';
  private driveStopReason?: StopReason;

  private readonly stopNewReadsController = new AbortController();
  private readonly inFlightCutoffController = new AbortController();
  private readonly convergeController = new AbortController();
  private readonly driveStopController = new AbortController();
  private stopNewReadsTimer?: ReturnType<typeof setTimeout>;
  private inFlightCutoffTimer?: ReturnType<typeof setTimeout>;
  private convergeTimer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(options: DecisionBudgetOptions) {
    this.locale = options.locale;
    this.now = options.now ?? (() => performance.now());
    this.limits = { ...DECISION_BUDGET_LIMITS, ...options.limits };
    this.hummingLimiter = new HummingFanoutLimiter(
      this.limits.maxHummingNew,
      this.limits.maxHummingConcurrency,
    );
    this.startedAt = this.now();

    registerStopNewReadsCheck(
      this.stopNewReadsController.signal,
      () => this.isStopNewReadsReached() || this.isInFlightCutOff() || this.isConvergeReached(),
    );

    this.stopNewReadsTimer = setTimeout(() => {
      if (this.closed) return;
      this.stopNewReadsController.abort(new DOMException('Stop new reads deadline', 'TimeoutError'));
    }, this.limits.stopNewReadsMs);
    this.stopNewReadsTimer.unref?.();

    this.inFlightCutoffTimer = setTimeout(() => {
      if (this.closed) return;
      this.recordStopReason('read_deadline_reached');
      this.inFlightCutoffController.abort(new DOMException('In-flight read deadline', 'TimeoutError'));
    }, this.limits.inFlightCutoffMs);
    this.inFlightCutoffTimer.unref?.();

    this.convergeTimer = setTimeout(() => {
      if (this.closed) return;
      this.recordStopReason('converge_deadline');
      this.convergeController.abort(new DOMException('Decision converge deadline', 'TimeoutError'));
    }, this.limits.convergeDeadlineMs);
    this.convergeTimer.unref?.();
  }

  get stopNewReadsSignal() { return this.stopNewReadsController.signal; }
  get inFlightCutoffSignal() { return this.inFlightCutoffController.signal; }
  get convergeSignal() { return this.convergeController.signal; }
  get driveStopSignal() { return this.driveStopController.signal; }
  get stopReason() { return this.firstStopReason; }
  get driveStop() { return this.driveStopReason; }
  get totalInFlight() { return this.heavyInFlight + this.lightInFlight; }
  get hasReadActivity() { return this.attemptedReads > 0 || this.rejections > 0 || this.verifiedCandidates.length > 0; }
  get candidates(): readonly VerifiedCandidate[] { return this.verifiedCandidates; }

  markExternalReadActivity(succeeded?: boolean) {
    this.attemptedReads++;
    if (succeeded === true) this.successes++;
    else if (succeeded === false) this.failures++;
  }

  elapsedMs(): number {
    return Math.max(0, this.now() - this.startedAt);
  }

  isStopNewReadsReached(): boolean {
    return this.elapsedMs() >= this.limits.stopNewReadsMs
      || this.stopNewReadsController.signal.aborted
      || this.inFlightCutoffController.signal.aborted;
  }

  isInFlightCutOff(): boolean {
    return this.elapsedMs() >= this.limits.inFlightCutoffMs || this.inFlightCutoffController.signal.aborted;
  }

  isConvergeReached(): boolean {
    return this.elapsedMs() >= this.limits.convergeDeadlineMs || this.convergeController.signal.aborted;
  }

  remainingInFlightReadMs(): number {
    return Math.max(0, Math.floor(this.limits.inFlightCutoffMs - this.elapsedMs()));
  }

  timeoutFor(tool: BudgetTool): number {
    const remaining = this.remainingInFlightReadMs();
    if (remaining <= 0) return 0;
    if (isNativeTool(tool)) return Math.min(this.limits.nativeSubcommandTimeoutMs, remaining);
    if (tool === 'readWebPage') return Math.min(this.limits.webPageTimeoutMs, remaining);
    if (tool === 'readImage' || tool === 'readHumming') return Math.min(this.limits.mediaReadTimeoutMs, remaining);
    return Math.min(this.limits.lightReadTimeoutMs, remaining);
  }

  setRequiredReads(requirements: Partial<Record<RequiredReadKind, boolean>>) {
    this.requiredReads.clear();
    for (const kind of ['search', 'readWebPage', 'readImage'] as const) {
      if (requirements[kind]) this.requiredReads.add(kind);
    }
  }

  getRequiredState(kind: RequiredReadKind): RequiredReadState {
    return this.requiredStates[kind];
  }

  markRequiredRead(kind: RequiredReadKind, state: RequiredReadState) {
    const current = this.requiredStates[kind];
    if (current === 'succeeded') return;
    if (state === 'succeeded') {
      this.requiredStates[kind] = 'succeeded';
      return;
    }
    if (state === 'failed') {
      this.requiredStates[kind] = 'failed';
      return;
    }
    if (state === 'budget_blocked' && current === 'not_attempted') {
      this.requiredStates[kind] = 'budget_blocked';
    }
  }

  private reservedHeavySlotsForOtherRequired(tool: HeavyTool): number {
    let reserved = 0;
    if (this.requiredReads.has('readImage') && this.requiredStates.readImage === 'not_attempted' && tool !== 'readImage') {
      reserved++;
    }
    if (this.requiredReads.has('readWebPage') && this.requiredStates.readWebPage === 'not_attempted'
      && tool !== 'readWebPage' && tool !== 'readImage') {
      reserved++;
    }
    if (this.requiredReads.has('search') && this.requiredStates.search === 'not_attempted' && tool !== 'search_query') {
      reserved++;
    }
    return reserved;
  }

  /** Dry-run check used by 4-state validation to see whether a legal read opportunity remains. */
  canAdmit(tool: BudgetTool): boolean {
    if (this.closed || this.isStopNewReadsReached() || this.isConvergeReached() || this.driveStopController.signal.aborted) {
      return false;
    }
    if (isLightTool(tool)) {
      return this.lightUsed < this.limits.maxLight;
    }
    if (tool === 'search_query' && this.searchStalled) return false;
    if (isNativeTool(tool) && this.nativeUsed >= this.limits.maxNative) return false;
    const reserved = this.reservedHeavySlotsForOtherRequired(tool);
    return this.heavyUsed + 1 <= this.limits.maxHeavy - reserved;
  }

  recordNativeBatch() {
    this.nativeBatches++;
  }

  recordStopReason(reason: StopReason) {
    if (this.firstStopReason === 'none' && reason !== 'none') {
      this.firstStopReason = reason;
    }
  }

  requestDriveStop(reason: StopReason) {
    this.recordStopReason(reason);
    if (!this.driveStopReason) this.driveStopReason = reason;
    if (!this.driveStopController.signal.aborted) {
      this.driveStopController.abort(new DOMException(reason, 'AbortError'));
    }
  }

  /**
   * Synchronously check and reserve quota BEFORE the first `await`.
   * Never double-charged; denials never trigger upstream calls.
   */
  admit(tool: BudgetTool, groupId: string): AdmissionResult {
    if (this.isStopNewReadsReached() || this.isConvergeReached() || this.driveStopController.signal.aborted) {
      return this.deny(tool, 'read_deadline_reached', groupId);
    }
    if (isLightTool(tool)) {
      if (this.lightUsed >= this.limits.maxLight) {
        return this.deny(tool, 'light_budget_exhausted', groupId);
      }
      this.lightUsed++;
      if (tool === 'readResearch') this.dynamicCalls.research++;
      else this.dynamicCalls.piece++;
      this.attemptedReads++;
      return { allowed: true, seq: ++this.admissionSeq, timeoutMs: this.timeoutFor(tool) };
    }

    if (tool === 'search_query' && this.searchStalled) {
      return this.deny(tool, 'search_stalled', groupId);
    }
    if (isNativeTool(tool) && this.nativeUsed >= this.limits.maxNative) {
      return this.deny(tool, 'native_budget_exhausted', groupId);
    }
    if (this.heavyUsed >= this.limits.maxHeavy) {
      return this.deny(tool, 'heavy_budget_exhausted', groupId);
    }
    const reserved = this.reservedHeavySlotsForOtherRequired(tool);
    if (this.heavyUsed + 1 > this.limits.maxHeavy - reserved) {
      return this.deny(tool, 'reserved_for_required_read', groupId);
    }

    this.heavyUsed++;
    if (isNativeTool(tool)) {
      this.nativeUsed++;
      this.nativeSubcommands++;
    } else if (tool === 'readWebPage') {
      this.dynamicCalls.webPage++;
    } else if (tool === 'readImage') {
      this.dynamicCalls.image++;
    } else if (tool === 'readHumming') {
      this.dynamicCalls.humming++;
    }
    this.attemptedReads++;
    return { allowed: true, seq: ++this.admissionSeq, timeoutMs: this.timeoutFor(tool) };
  }

  private deny(tool: BudgetTool, reason: DenialReason, groupId: string): AdmissionResult {
    this.rejections++;
    this.recordStopReason(denialToStopReason(reason));
    if (tool === 'search_query') this.markRequiredRead('search', 'budget_blocked');
    else if (tool === 'readWebPage') this.markRequiredRead('readWebPage', 'budget_blocked');
    else if (tool === 'readImage') this.markRequiredRead('readImage', 'budget_blocked');

    const category = violationCategoryOf(reason);
    const effectiveGroup = this.totalInFlight > 0 ? `inflight:${this.progressSeq}` : groupId;
    const prev = this.violations.get(category);
    let stopDrive = false;
    if (!prev || prev.progressSeq !== this.progressSeq) {
      this.violations.set(category, { count: 1, groupId: effectiveGroup, progressSeq: this.progressSeq });
    } else if (prev.groupId !== effectiveGroup) {
      prev.count++;
      prev.groupId = effectiveGroup;
      stopDrive = true;
      this.requestDriveStop('repeated_violation');
    }
    return { allowed: false, reason, message: this.denialMessage(reason), stopDrive };
  }

  private denialMessage(reason: DenialReason): string {
    const zh = this.locale === 'zh';
    const remainingOtherHeavy = Math.max(0, this.limits.maxHeavy - this.heavyUsed);
    switch (reason) {
      case 'native_budget_exhausted':
        return zh
          ? (remainingOtherHeavy > 0
            ? `本轮原生搜索次数已达上限，仍可使用 readWebPage/readImage/readResearch 核验已有候选（剩余 ${remainingOtherHeavy} 次重读），或直接基于已有证据回答。`
            : '本轮检索配额已用完，请直接基于已有证据回答。')
          : (remainingOtherHeavy > 0
            ? `Native search limit reached for this turn. You can still verify existing candidates with readWebPage/readImage/readResearch (${remainingOtherHeavy} heavy reads left), or answer from current evidence.`
            : 'Research budget reached for this turn. Answer directly from the evidence already gathered.');
      case 'heavy_budget_exhausted':
        return zh
          ? '本轮重型读取配额已用完，请停止继续检索并基于已有证据直接回答。'
          : 'Heavy read budget exhausted for this turn. Stop reading and answer from the evidence already gathered.';
      case 'light_budget_exhausted':
        return zh
          ? '本轮作品/资料索引读取次数已达上限，请直接基于已有证据作答或委派。'
          : 'Light read limit reached for this turn. Answer or delegate using the evidence already gathered.';
      case 'search_stalled':
        return zh
          ? '连续 3 次检索未带来新证据，已停止继续扩搜。请优先用 readWebPage/readImage/readResearch 核验已有候选，或直接基于现有资料回答。'
          : 'Three consecutive lookups yielded no new evidence; further broad searches are stopped. Verify existing candidates with readWebPage/readImage/readResearch, or answer from current evidence.';
      case 'read_deadline_reached':
        return zh
          ? '本轮研究已进入收束阶段，不再发起新的读取。请直接总结已有证据并回复用户。'
          : 'This turn has entered wrap-up and will not start new reads. Summarize the evidence gathered so far and answer the user directly.';
      case 'reserved_for_required_read':
        return zh
          ? '剩余读取名额已预留给本轮必需的候选页或谱图核验，请先完成必读项或直接回答。'
          : 'Remaining read slots are reserved for the required score page or image verification. Perform the required read or answer directly.';
    }
  }

  /**
   * Check whether the one-time soft reminder should be attached to the model-bound
   * copy of an admitted tool response. Triggers on 8th heavy op OR 90s elapsed,
   * whichever comes first, deduplicated if simultaneous.
   */
  consumeSoftReminder(): string | undefined {
    if (this.softReminderEmitted) return undefined;
    if (this.heavyUsed < this.limits.softReminderHeavyAt && this.elapsedMs() < this.limits.softReminderMs) {
      return undefined;
    }
    this.softReminderEmitted = true;
    const heavyLeft = Math.max(0, this.limits.maxHeavy - this.heavyUsed);
    const nativeLeft = Math.max(0, this.limits.maxNative - this.nativeUsed);
    return this.locale === 'zh'
      ? `研究进度提醒：已接近收束窗口（剩余重读 ${heavyLeft} 次，其中原生搜索 ${nativeLeft} 次），请优先核验已有候选/谱图并准备收束作答。`
      : `Research wrap-up notice: nearing the turn limit (${heavyLeft} heavy reads left, ${nativeLeft} native). Prioritize verifying existing candidates/scores and prepare to conclude.`;
  }

  /**
   * Re-check start eligibility AFTER acquiring a concurrency slot and immediately
   * BEFORE launching an upstream/reader request. Enforces the 120s stop-new-reads
   * boundary and stall state at actual launch time.
   */
  canStartAfterAcquire(tool: HeavyTool): { ok: true } | { ok: false; reason: 'read_deadline_reached' | 'search_stalled'; message: string } {
    if (this.isStopNewReadsReached() || this.isConvergeReached() || this.driveStopController.signal.aborted) {
      this.recordStopReason('read_deadline_reached');
      return { ok: false, reason: 'read_deadline_reached', message: this.denialMessage('read_deadline_reached') };
    }
    if (tool === 'search_query' && this.searchStalled) {
      this.recordStopReason('search_stalled');
      return { ok: false, reason: 'search_stalled', message: this.denialMessage('search_stalled') };
    }
    return { ok: true };
  }

  /** Shared heavy concurrency semaphore (peak <= 2 across native & dynamic heavy reads). */
  acquireHeavySlot(signal: AbortSignal): Promise<() => void> {
    const combined = AbortSignal.any([
      signal,
      this.stopNewReadsController.signal,
      this.inFlightCutoffController.signal,
      this.convergeController.signal,
    ]);
    combined.throwIfAborted();
    if (this.isStopNewReadsReached()) {
      this.recordStopReason('read_deadline_reached');
      throw new DOMException('Stop new reads deadline', 'TimeoutError');
    }
    if (this.heavyInFlight < this.limits.maxHeavyConcurrency) {
      this.heavyInFlight++;
      if (this.heavyInFlight > this.maxConcurrency) this.maxConcurrency = this.heavyInFlight;
      return Promise.resolve(this.makeHeavyRelease());
    }
    return new Promise<() => void>((resolve, reject) => {
      const onAbort = () => {
        const index = this.heavyWaiters.indexOf(grant);
        if (index >= 0) this.heavyWaiters.splice(index, 1);
        reject(combined.reason);
      };
      const grant = () => {
        combined.removeEventListener('abort', onAbort);
        if (combined.aborted || this.isStopNewReadsReached()) {
          this.wakeNextHeavy();
          if (this.isStopNewReadsReached()) this.recordStopReason('read_deadline_reached');
          reject(combined.aborted ? combined.reason : new DOMException('Stop new reads deadline', 'TimeoutError'));
          return;
        }
        this.heavyInFlight++;
        if (this.heavyInFlight > this.maxConcurrency) this.maxConcurrency = this.heavyInFlight;
        resolve(this.makeHeavyRelease());
      };
      combined.addEventListener('abort', onAbort, { once: true });
      this.heavyWaiters.push(grant);
    });
  }

  private makeHeavyRelease() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.heavyInFlight = Math.max(0, this.heavyInFlight - 1);
      this.wakeNextHeavy();
    };
  }

  private wakeNextHeavy() {
    while (this.heavyInFlight < this.limits.maxHeavyConcurrency && this.heavyWaiters.length) {
      const next = this.heavyWaiters.shift()!;
      next();
    }
  }

  enterLightInFlight(): () => void {
    this.lightInFlight++;
    const total = this.heavyInFlight + this.lightInFlight;
    if (total > this.maxConcurrency) this.maxConcurrency = total;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.lightInFlight = Math.max(0, this.lightInFlight - 1);
    };
  }

  recordLightOutcome(success: boolean, cached = false, timedOut = false) {
    if (cached) this.cacheHits++;
    else this.upstreamCalls++;
    if (success) {
      this.successes++;
      this.progressSeq++;
    } else {
      this.failures++;
      if (timedOut) this.timedOutReads++;
    }
  }

  /**
   * Records a completed heavy operation in deterministic settlement order
   * (serial request order within native batches; completion order across
   * concurrent heavy ops up to peak 2). Updates stall state and verified candidates.
   */
  recordHeavyOutcome(outcome: HeavyOutcome): { hasNewEvidence: boolean; searchStalled: boolean } {
    if (outcome.cached) this.cacheHits++;
    else this.upstreamCalls++;

    if (outcome.success) {
      this.successes++;
      this.progressSeq++;
    } else {
      this.failures++;
      if (outcome.timedOut) this.timedOutReads++;
    }

    if (outcome.marksRequired !== false) {
      if (outcome.tool === 'search_query') {
        this.markRequiredRead('search', outcome.success ? 'succeeded' : 'failed');
      } else if (outcome.tool === 'readWebPage') {
        this.markRequiredRead('readWebPage', outcome.success ? 'succeeded' : 'failed');
      } else if (outcome.tool === 'readImage') {
        this.markRequiredRead('readImage', outcome.success ? 'succeeded' : 'failed');
      }
    }

    if (outcome.success && outcome.verifiedCandidates?.length) {
      for (const candidate of outcome.verifiedCandidates) {
        this.addVerifiedCandidate(candidate.url, candidate.title);
      }
    }

    let hasNewEvidence = false;
    if (outcome.success && !outcome.cached) {
      if (outcome.sources?.length) {
        for (const source of outcome.sources) {
          const normalized = sanitizeUrl(source.url);
          if (normalized && !this.seenSourceUrls.has(normalized)) {
            this.seenSourceUrls.add(normalized);
            hasNewEvidence = true;
          }
        }
      }
      if (outcome.imageUrls?.length) {
        for (const imageUrl of outcome.imageUrls) {
          const normalized = sanitizeUrl(imageUrl);
          if (normalized && !this.seenImageUrls.has(normalized)) {
            this.seenImageUrls.add(normalized);
            hasNewEvidence = true;
          }
        }
      }
      if (outcome.contentDigest && !this.seenEvidenceDigests.has(outcome.contentDigest)) {
        this.seenEvidenceDigests.add(outcome.contentDigest);
        hasNewEvidence = true;
      }
    }

    if (hasNewEvidence) {
      this.consecutiveNoNewEvidence = 0;
      this.searchStalled = false;
    } else {
      this.consecutiveNoNewEvidence++;
      if (this.consecutiveNoNewEvidence >= this.limits.stallThreshold) {
        this.searchStalled = true;
        this.recordStopReason('search_stalled');
      }
    }
    return { hasNewEvidence, searchStalled: this.searchStalled };
  }

  addVerifiedCandidate(rawUrl: string, rawTitle?: string) {
    const url = sanitizeUrl(rawUrl);
    if (!url || this.verifiedCandidateUrls.has(url)) return;
    this.verifiedCandidateUrls.add(url);
    this.verifiedCandidates.push({ url, title: sanitizeTitle(rawTitle ?? '', url) });
  }

  /**
   * Builds a deterministic, grounded fallback reply strictly from this Run's
   * verified receipts. Lists at most 3 deduplicated candidate links in order,
   * never invents HD/transcription/edit/save/playback claims.
   */
  buildFallbackReply(locale: 'zh' | 'en' = this.locale): string {
    const zh = locale === 'zh';
    const topCandidates = this.verifiedCandidates.slice(0, 3);
    const hadAnyAttempt = this.attemptedReads > 0;
    const hadFailures = this.failures > 0;
    const hadSuccesses = this.successes > 0;

    if (topCandidates.length > 0) {
      const list = topCandidates
        .map((item, i) => `${i + 1}. [${item.title}](${item.url})`)
        .join('\n');
      if (zh) {
        const note = hadFailures
          ? '部分页面或图片读取未能及时完成，以下仅列出本轮已获取的候选参考链接（尚未完成高清确认或识谱），你可以挑选其中一条让我继续核对或告诉我下一步需求：'
          : '本轮检索已到达收束上限，尚未完成全部核验或识谱。以下是本轮找到的候选参考链接，你可以指定其中一条让我继续查看：';
        return `${note}\n${list}`;
      }
      const note = hadFailures
        ? 'Some page or image reads did not finish in time. Below are the candidate reference links retrieved this turn (not yet verified for resolution or transcribed). Let me know which one you want me to check next:'
        : 'Research reached the turn limit before full verification or transcription. Here are the candidate reference links found this turn—let me know which one you want me to inspect next:';
      return `${note}\n${list}`;
    }

    if (!hadAnyAttempt) {
      return zh
        ? '本轮尚未完成资料查询即已到达处理上限，目前没有可核验的候选链接，也未对作品做任何修改。请直接提供目标链接或缩小查询范围后再试。'
        : 'This turn reached its limit before any lookup could run, so no candidate links were gathered and the piece was not changed. Share a direct link or narrow the request and try again.';
    }
    if (hadFailures && !hadSuccesses) {
      return zh
        ? '本轮资料检索或页面读取失败/超时，未能获取到可核验的候选链接，也未对作品做任何修改。你可以稍后重试，或直接贴出你想查看的链接或图片。'
        : 'Lookups or page reads failed or timed out this turn, so no verifiable candidate links were obtained and the piece was not changed. Try again shortly, or share a specific link or image directly.';
    }
    return zh
      ? '本轮已尝试查找相关资料，但未能确认可用的候选链接，也未完成高清核验或识谱，作品保持原样。你可以提供更具体的曲名、来源链接或直接上传谱图。'
      : 'Lookups ran this turn, but no usable candidate links could be confirmed and no verification or transcription was completed; the piece remains unchanged. Share a more specific title, a direct link, or upload the score image.';
  }

  metrics(): DecisionBudgetMetrics {
    return {
      heavyUsed: this.heavyUsed,
      nativeUsed: this.nativeUsed,
      lightUsed: this.lightUsed,
      nativeBatches: this.nativeBatches,
      nativeSubcommands: this.nativeSubcommands,
      dynamicCalls: { ...this.dynamicCalls },
      upstreamCalls: this.upstreamCalls,
      cacheHits: this.cacheHits,
      successes: this.successes,
      failures: this.failures,
      rejections: this.rejections,
      maxConcurrency: this.maxConcurrency,
      consecutiveNoNewEvidence: this.consecutiveNoNewEvidence,
      searchStalled: this.searchStalled,
      softReminderEmitted: this.softReminderEmitted,
      firstStopReason: this.firstStopReason,
    };
  }

  close() {
    this.closed = true;
    clearTimeout(this.stopNewReadsTimer);
    clearTimeout(this.inFlightCutoffTimer);
    clearTimeout(this.convergeTimer);
    this.stopNewReadsTimer = undefined;
    this.inFlightCutoffTimer = undefined;
    this.convergeTimer = undefined;
    // Wake any remaining waiters so they exit cleanly.
    const waiters = this.heavyWaiters.splice(0);
    for (const waiter of waiters) waiter();
  }
}
