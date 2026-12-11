import type { ImageAttachment, UserContent } from '../lib/image-types';
import type { WebResearch } from '../lib/web-research';
import type { ImageReading } from '../lib/image-readings';
import { layersByName, scoreTracksIn, sharedCode } from './score-integrity';
import { describeSource, followingLayers, type ScoreSource } from './score-source';
import { syncScore } from './abc-writeback';
import type { LiveCodeDraft, RouterProgress, RouterStage, SessionProgress } from './progress';
import { streamedCodePreview } from './streamed-code';
import { describeEditTargets } from './score-layout';
import type { AgentTraceSink } from '../lib/agent-trace';
// Agent loop. Repeatedly calls the model with the tool schemas, dispatches
// each returned tool_call, feeds results back, and terminates when:
//   - the model invokes `commit` (CommitSignal)
//   - the model returns no tool_calls
//   - max_iter / timeout safety net trips
//
// The loop is LLM-agnostic — it accepts a callable injected by services/llm.ts
// so this module stays free of the openai SDK.

import { dispatchToolCall, type ToolCallRequest, type ToolCallOutcome } from './executor';
import { parseToolArguments } from './tool-arguments';
import { READ_TOOL_NAMES, type ReadTools } from './read-tools';
import { toolProgressFacts } from './router-progress';
import {
  CommitSignal,
  getOpenAIToolSchemas,
  parseLayerNotes,
  parseSuggestions,
  validateCommittedCode,
  type AgentState,
  type ToolContext,
} from './tools';
import type { HummingAttachment } from '../types/humming';
import type { PlanShape } from './score-plan';
import { parseScore, summariseScore } from './parser';
import { describeSounding } from './groove';
import type { PieceIntent } from './piece-form';
import { getStrudelLoopCycles } from '../lib/strudel-timing';
import {
  getErrorMessage,
  getErrorStatus,
  getRetryDelayMs,
  isRetryableRequestError,
  waitForRetryDelay,
} from '../lib/errors';

/** Anthropic extended thinking block, must be echoed back verbatim in multi-turn. */
export type ThinkingBlock = { type: 'thinking'; thinking: string; signature: string };

/** User-selected reasoning depth for a compose-intent turn (see CONTEXT.md: Thinking level). */
export type ThinkingLevel = 'low' | 'medium' | 'high';

// OpenAI ChatCompletion message shape (only the bits we use).
export interface ChatMsg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: UserContent | null;
  /** Internal hint: cache through this static prefix; stripped from OpenAI payloads. */
  cachePrefix?: boolean;
  /** DeepSeek thinking mode: must be echoed back on every subsequent turn. */
  reasoning_content?: string | null;
  /** Anthropic extended thinking: thinking blocks must be echoed back verbatim. */
  thinking_blocks?: ThinkingBlock[];
  /** OpenRouter reasoning: the pieces a model's reasoning came in, echoed back verbatim. */
  reasoning_details?: Record<string, unknown>[];
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
}

export interface LLMCaller {
  chatWithTools(
    messages: ChatMsg[],
    tools: ReturnType<typeof getOpenAIToolSchemas>,
    onTextDelta?: (delta: string) => void,
    onReasoningDelta?: (delta: string) => void,
    signal?: AbortSignal,
    /** When false, suppress the reasoning/thinking chain for this call (default true). */
    enableThinking?: boolean,
    /** How deep to think when enabled; ignored when enableThinking is false (default 'medium'). */
    thinkingLevel?: ThinkingLevel,
    onToolArguments?: (name: string, args: string) => void,
  ): Promise<{
    content: string | null;
    /** DeepSeek thinking mode: pass through so the loop can echo it back. */
    reasoning_content?: string | null;
    thinking_blocks?: ThinkingBlock[];
    reasoning_details?: Record<string, unknown>[];
    toolCalls: ToolCallRequest[];
    usage?: LLMUsage;
    /** The model that actually answered, as the upstream names it, and through whom (OpenRouter). */
    servedBy?: ServedBy;
  }>;
}

export interface ServedBy {
  model: string;
  provider?: string;
}

export type ProgressEvent =
  | { kind: 'code_draft'; draft?: LiveCodeDraft }
  | { kind: 'router_progress'; entry: RouterProgress }
  | { kind: 'router_stage'; stage: RouterStage }
  | { kind: 'router_reply_delta'; delta: string; attemptId?: never }
  | { kind: 'router_reply_complete'; text: string }
  | { kind: 'router_reply_reset' }
  | { kind: 'session_progress'; entry: SessionProgress }
  | { kind: 'router_request'; durationMs: number; usage?: LLMUsage }
  | { kind: 'route_decision'; route: 'reply' | 'inspect' | 'execute'; preparationMs: number }
  | { kind: 'request_retry' }
  | { kind: 'iteration'; index: number }
  | { kind: 'tool_call'; name: string; args: Record<string, unknown> }
  | { kind: 'tool_result'; name: string; ok: boolean; error?: string }
  | { kind: 'commit'; code: string }
  | { kind: 'assistant_text'; text: string }
  | { kind: 'assistant_text_delta'; delta: string; attemptId?: string }
  | { kind: 'assistant_reply_delta'; delta: string; attemptId?: string }
  | { kind: 'reasoning_delta'; delta: string; attemptId?: string }
  | { kind: 'request_attempt_discarded'; attemptId: string }
  | { kind: 'request_attempt_succeeded'; attemptId: string }
  | { kind: 'warn'; message: string };

export type ConversationTurn = {
  role: 'user' | 'assistant';
  content: string;
  images?: ImageAttachment[];
  /** The hummed takes of this user message, with their melody once read. */
  humming?: HummingAttachment;
  /** What Router looked up on the web for this user message. */
  webResearch?: WebResearch[];
  /** What Router had read from images for this user message. */
  imageReadings?: ImageReading[];
};

export interface RunAgentOptions {
  initialCode: string;
  instruction: string;
  trace?: AgentTraceSink;
  /** Running a Router task: report structured progress to Router instead of publishing model text. */
  delegated?: boolean;
  preparedUserContent?: UserContent;
  preparedHistory?: ChatMsg[];
  locale: 'zh' | 'en';
  systemPrompt: string;
  /** The writeScore plan shape the system prompt teaches; the schema offers only its fields (default 'sections'). */
  planShape?: PlanShape;
  llm: LLMCaller;
  selectedSound?: AgentState['selectedSound'];
  sampleSearch?: ToolContext['sampleSearch'];
  readers?: ReadTools;
  /** Queries what the code's layers play; the existing groove is shown to the model and writeScore checks against it. */
  sounding?: ToolContext['sounding'];
  /** The score the starting code's score layers were written from, as kept with its version. */
  scoreSource?: ScoreSource;
  maxIter?: number;
  timeoutMs?: number;
  onProgress?: (e: ProgressEvent) => void;
  signal?: AbortSignal;
  conversationHistory?: ConversationTurn[];
  /** When false, the model's reasoning/thinking chain is disabled for this run (default true). */
  enableThinking?: boolean;
  /** How deep to think when enabled; ignored when enableThinking is false (default 'medium'). */
  thinkingLevel?: ThinkingLevel;
  /**
   * Which rounds think when thinking is enabled: every round (default), or
   * only 'writing' rounds: each round until a write lands cleanly, and each
   * round after a write or validate that failed or warned.
   */
  thinkingRounds?: 'all' | 'writing';
}

export interface TokenUsage {
  promptTokens: number;
  systemEstimate: number;
}

export class EmptyAgentResponseError extends Error {
  constructor() {
    super('Model returned no text or tool calls');
    this.name = 'EmptyAgentResponseError';
  }
}

const MAX_REQUEST_ATTEMPTS = 3;
let requestAttemptSequence = 0;

function nextRequestAttemptId(iteration: number, attempt: number): string {
  requestAttemptSequence += 1;
  return `agent-${Date.now()}-${iteration}-${attempt}-${requestAttemptSequence}`;
}

// Wrap a streaming-delta progress event, or undefined when there's no listener.
function makeProgressDelta(
  onProgress: ((e: ProgressEvent) => void) | undefined,
  kind: 'assistant_text_delta' | 'assistant_reply_delta' | 'reasoning_delta',
  attemptId: string,
  onDelta: () => void,
): ((delta: string) => void) | undefined {
  return onProgress
    ? (delta: string) => {
        onDelta();
        onProgress({ kind, delta, attemptId });
      }
    : undefined;
}

type LLMResponse = Awaited<ReturnType<LLMCaller['chatWithTools']>>;

interface ChatWithToolsRetryOptions {
  llm: LLMCaller;
  messages: ChatMsg[];
  tools: ReturnType<typeof getOpenAIToolSchemas>;
  iteration: number;
  onProgress?: (event: ProgressEvent) => void;
  signal?: AbortSignal;
  enableThinking: boolean;
  thinkingLevel: ThinkingLevel;
  publishModelText: boolean;
  onToolArguments?: (name: string, args: string) => void;
  onDiscardDraft?: () => void;
}

async function chatWithToolsWithRetry(
  opts: ChatWithToolsRetryOptions,
): Promise<LLMResponse> {
  const {
    llm,
    messages,
    tools,
    iteration,
    onProgress,
    signal,
    enableThinking,
    thinkingLevel,
    publishModelText,
    onToolArguments,
    onDiscardDraft,
  } = opts;

  const onModelText = publishModelText ? onProgress : undefined;
  for (let attempt = 1; attempt <= MAX_REQUEST_ATTEMPTS; attempt++) {
    const attemptId = nextRequestAttemptId(iteration, attempt);
    let receivedPartial = false;
    const markPartial = () => {
      receivedPartial = true;
    };

    try {
      const response = await llm.chatWithTools(
        messages,
        tools,
        makeProgressDelta(
          onModelText,
          enableThinking ? 'assistant_text_delta' : 'assistant_reply_delta',
          attemptId,
          markPartial,
        ),
        makeProgressDelta(onModelText, 'reasoning_delta', attemptId, markPartial),
        signal,
        enableThinking,
        thinkingLevel,
        ...(onToolArguments ? [onToolArguments] as const : []),
      );

      if (!response.content?.trim() && response.toolCalls.length === 0) {
        throw new EmptyAgentResponseError();
      }

      onProgress?.({ kind: 'request_attempt_succeeded', attemptId });
      return response;
    } catch (error) {
      onDiscardDraft?.();
      onProgress?.({ kind: 'request_attempt_discarded', attemptId });
      if (
        attempt === MAX_REQUEST_ATTEMPTS
        || !isRetryableRequestError(error, signal)
      ) {
        throw error;
      }

      const retryAttempt = attempt as 1 | 2;
      const delayMs = getRetryDelayMs(retryAttempt);
      console.warn('[agent] Retrying request', {
        iteration,
        retryAttempt,
        maxRetries: MAX_REQUEST_ATTEMPTS - 1,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: getErrorMessage(error),
        status: getErrorStatus(error),
        delayMs,
        receivedPartial,
      });
      await waitForRetryDelay(delayMs, signal);
      onProgress?.({ kind: 'request_retry' });
    }
  }

  throw new Error('Agent request retry loop exited unexpectedly');
}

// Count CJK code points (≈1 token/char) for the system-prompt token estimate.
function countCJK(s: string): number {
  let count = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3000 && cp <= 0x9fff)) count++;
  }
  return count;
}

export interface RunAgentResult {
  /** Separate from the main context occupancy shown by tokenUsage. */
  retrievalUsage?: LLMUsage & { calls: number };
  code: string;
  explanation: string;
  /** Short per-layer notes from `commit`, printed only on the share card. */
  layerNotes?: Record<string, string>;
  /** Next steps from `commit`, most recommended first; one may end with （推荐）/(recommended). */
  suggestions?: string[];
  /** From `commit`: where the result departs from the brief or the initial plan, and why. */
  deviation?: string;
  sourceUrls?: string[];
  clarification?: string;
  /** The plan's form, lead and motif, when a plan landed this run; stored beside the code. */
  intent?: PieceIntent;
  /** The score the committed code's score layers were written from; stored beside the code. */
  scoreSource?: ScoreSource;
  iterations: number;
  committed: boolean;
  tokenUsage?: TokenUsage;
  terminationReason?: 'committed' | 'text_reply' | 'no_commit' | 'iteration_limit' | 'timeout' | 'aborted' | 'validation_failed' | 'needs_clarification';
}

const DEFAULT_MAX_ITER = 30;
const DEFAULT_TIMEOUT = 10 * 60_000;
let sampleDebugRunSequence = 0;

function formatTimeoutMinutes(timeoutMs: number, isZh: boolean): string {
  const minutes = Math.ceil(timeoutMs / 60_000);
  if (isZh) return `${minutes} 分钟`;
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** Code with its whitespace collapsed, for showing the narrator. */
function compactCode(code: string): string {
  return code.replace(/\s+/g, ' ').trim();
}

/**
 * What a layer's code does regardless of layout and comments: comments and the
 * whitespace outside strings dropped, whitespace inside strings collapsed.
 */
function layoutFree(code: string): string {
  return code.replace(/`[^`]*`|"[^"]*"|'[^']*'|\/\/[^\n]*|\/\*[\s\S]*?\*\/|\s+/g,
    part => (/^(?:\s|\/[/*])/.test(part) ? '' : compactCode(part)));
}

/** Layer code with its patterns elided: what is left is how the layer sounds — instrument, level, effects. */
function soundSettings(code: string): string {
  return compactCode(code.replace(/`[^`]*`/g, '`…`'));
}

/** A layer's patterns (the backtick strings), whitespace-insensitive. */
function patternsOf(code: string): string {
  return JSON.stringify((code.match(/`[^`]*`/g) ?? []).map(compactCode));
}

/** Code length handed to the narrator; the same for before and after, so a cut never reads as a change. */
const OPERATION_CODE_CHARS = 1800;

/**
 * What one accepted write did to each layer (or, for a score without layers,
 * each section). Layers are matched by their @layer name when names are
 * unique, so removing a layer does not report its renumbered neighbours.
 *
 * A layer written from the score is described by what it plays: its bars in
 * the readout's terms (only the bars that changed, before → after, for an
 * edit), with the code cut down to its sound settings. Raw pattern code would
 * invite reading its layout — where the lines break — as musical phrasing.
 * Any other layer is compared with whitespace collapsed: unchanged patterns are
 * stated rather than shown, and changed sound settings are listed on their own,
 * so an edit to the end of a long chain is never cut out of view.
 */
function draftOperations(beforeCode: string, afterCode: string, bars: { before?: Record<string, string[]>; after?: Record<string, string[]> } = {}) {
  const before = describeEditTargets(beforeCode, Infinity);
  const after = describeEditTargets(afterCode, Infinity);
  const useLayers = after.layers.length > 0 || before.layers.length > 0;
  const keyed = (items: typeof after.layers) => {
    const labels = items.map(item => item.label);
    const unique = labels.every(label => label && labels.indexOf(label) === labels.lastIndexOf(label));
    return new Map(items.map(item => [unique ? item.label! : item.id, item]));
  };
  const previous = keyed(useLayers ? before.layers : before.sections);
  const next = keyed(useLayers ? after.layers : after.sections);
  const operations: Record<string, unknown>[] = [];
  for (const [key, item] of previous) {
    if (!next.has(key)) operations.push({ layer: item.label ?? item.id, action: 'removed from draft', before: compactCode(item.preview).slice(0, OPERATION_CODE_CHARS) });
  }
  for (const [key, item] of next) {
    const old = previous.get(key);
    if (old?.preview === item.preview) continue;
    const layer = item.label ?? item.id;
    const played = item.label ? bars.after?.[item.label.toUpperCase()] : undefined;
    const wasPlayed = item.label ? bars.before?.[item.label.toUpperCase()] : undefined;
    if (played && (!old || wasPlayed)) {
      const settings = { before: old && soundSettings(old.preview), after: soundSettings(item.preview) };
      const changedBars = wasPlayed
        ? played.flatMap((content, index) => (content === wasPlayed[index] ? []
          : [`${index + 1}| ${wasPlayed[index] ?? '—'} → ${content}`]))
          .concat(wasPlayed.slice(played.length).map((content, index) => `${played.length + index + 1}| ${content} → —`))
        : undefined;
      operations.push({
        layer, action: old ? 'changed in draft' : 'added to draft',
        ...(old
          ? { changedBars: changedBars!.length ? changedBars : 'none: the notes are as before' }
          : { bars: played.map((content, index) => `${index + 1}| ${content}`) }),
        ...(old && layoutFree(settings.before!) !== layoutFree(settings.after) ? { soundBefore: settings.before, soundAfter: settings.after } : {}),
        ...(!old && { sound: settings.after }),
      });
      continue;
    }
    if (!old) {
      operations.push({ layer, action: 'added to draft', after: compactCode(item.preview).slice(0, OPERATION_CODE_CHARS) });
      continue;
    }
    if (layoutFree(old.preview) === layoutFree(item.preview)) continue;
    const soundBefore = soundSettings(old.preview);
    const soundAfter = soundSettings(item.preview);
    operations.push({
      layer, action: 'changed in draft',
      ...(patternsOf(old.preview) === patternsOf(item.preview)
        ? { patterns: 'unchanged: the notes and rhythms are as before' }
        : {
          before: compactCode(old.preview).slice(0, OPERATION_CODE_CHARS),
          after: compactCode(item.preview).slice(0, OPERATION_CODE_CHARS),
        }),
      ...(layoutFree(soundBefore) !== layoutFree(soundAfter) && { soundBefore, soundAfter }),
    });
  }
  return operations;
}

/** Tools that write the draft score. */
const writesCode = (name: string) => name === 'setCode' || name === 'editCode' || name === 'writeScore';

const TOOL_NUDGE_ZH = '你的回复把代码或工具调用写进了正文，并没有真正调用工具，代码不会被保存或播放。请直接调用写代码的工具（有音高的声部用 writeScore 交出 ABC 谱子，setCode 写完整代码，定向修改用 editCode），然后 validate、commit；如果任务确实无法完成，只用一两句话说明原因。';
const TOOL_NUDGE_EN = 'Your reply put the code or the tool call in the text instead of calling the tool, so nothing was saved or played. Call the code-writing tool (writeScore for pitched parts written as an ABC score, setCode for a whole script, editCode for a targeted edit), then validate and commit; if the task really cannot be done, say why in one or two sentences.';

// Strudel code, an ABC score or a tool call written out as text: a fenced block
// of pattern code or score, a JSON object with a "code" or "abc" field, or a
// function-call object naming a tool.
const UNSENT_TOOL_CALL = [
  /```[a-z]*\s*\n[\s\S]*?(?:setcp[sm]\s*\(|stack\s*\(|^\s*_?\$\s*:|\b(?:note|n|s|sound)\s*\(\s*["'`])/m,
  /```[a-z]*\s*\n(?:[A-Z]:.*\n)*K:.*\n[\s\S]*?\|/,
  /"(?:code|abc)"\s*:\s*"/,
  /"name"\s*:\s*"(?:setCode|editCode|writeScore|validate|commit|strudelDocs|searchSamples|styleGuide|readImage|readHumming|readWebPage|webSearch|pieceOverview|pieceContour|pieceNotes|pieceTime|requestClarification)"/,
  /\b(?:setCode|editCode|writeScore|commit)\s*\(\s*\{/,
];
const PLANNING_DUMP_LENGTH = 600;

/**
 * Whether a text-only reply is probably a failed tool call rather than a real
 * answer: code or a tool call written as text, or — in a delegated session run,
 * where the only legitimate text is a short note — a long plan with nothing written.
 */
export function needsToolNudge(text: string, context: { delegated: boolean; wroteCode: boolean }): boolean {
  if (!text) return false;
  if (UNSENT_TOOL_CALL.some(pattern => pattern.test(text))) return true;
  return context.delegated && !context.wroteCode && text.length > PLANNING_DUMP_LENGTH;
}

/** The longest stretch of the existing piece shown bar by bar to the model. */
const SOUNDING_BARS = 64;

/**
 * The existing layers, bar by bar as queried from the code (4 beats a bar;
 * score tracks play one bar per cycle). Nothing when the query fails: the
 * code itself is still there to read.
 */
async function describeExisting(code: string, sounding: NonNullable<ToolContext['sounding']>, zh: boolean): Promise<string | undefined> {
  try {
    const bars = Math.min(SOUNDING_BARS, Math.max(1, Math.ceil(getStrudelLoopCycles(code))));
    return describeSounding(await sounding(code, bars), bars, 4, zh);
  } catch {
    return undefined;
  }
}

export async function runAgentLoop(opts: RunAgentOptions): Promise<RunAgentResult> {
  const sampleDebugRunId = ++sampleDebugRunSequence;
  let sampleSearchCalls = 0;
  const sampleDebug = (stage: string, details: unknown) => {
    if (import.meta.env.DEV) console.info(`[searchSamples] run ${sampleDebugRunId} ${stage}`, details);
  };
  sampleDebug('start', { instruction: opts.instruction });
  const {
    initialCode,
    instruction,
    trace,
    locale,
    systemPrompt,
    llm,
    maxIter = DEFAULT_MAX_ITER,
    timeoutMs = DEFAULT_TIMEOUT,
    onProgress,
    signal,
    conversationHistory,
    enableThinking = true,
    thinkingLevel = 'medium',
    thinkingRounds = 'all',
  } = opts;
  // For thinkingRounds 'writing': whether a write has landed without problems,
  // and whether the last round left a write or validate problem to repair.
  let wroteCleanly = false;
  let needsRepair = false;

  const state: AgentState = {
    code: initialCode || '',
    selectedSound: opts.selectedSound,
    finalCode: null,
    // Score tracks and layers the run starts with: validate keeps score tracks
    // as written and leaves untouched layers of older pieces alone.
    scoreTracks: scoreTracksIn(initialCode || ''),
    baselineLayers: layersByName(initialCode || ''),
    baselineShared: sharedCode(initialCode || ''),
  };
  // The kept score, brought up to the code: hand edits it can hold are written
  // back, and a layer it cannot hold belongs to the code from now on.
  const synced = syncScore(opts.scoreSource, initialCode || '');
  const startingSource = synced.source;
  // With a kept score, only what it produced is locked; the code chained on after it, and layers it does not cover, may change.
  if (opts.scoreSource || startingSource) state.scoreTracks = { ...startingSource?.generated };
  if (Object.keys(synced.layers).length) trace?.({ from: 'client', label: '谱子与代码同步', data: synced.layers });
  if (startingSource) {
    state.scoreSource = startingSource;
    const { M, L, K } = startingSource.header;
    state.scoreHeader = { ...(M && { M }), ...(L && { L }), ...(K && { K }) };
  }
  const isZh = locale === 'zh';
  const draftBaseline = initialCode.trim() ? initialCode : undefined;
  let checkingCode = false;
  let acceptedDraft: LiveCodeDraft | undefined;
  let visibleDraft: LiveCodeDraft | undefined;
  const previewDraft = (draft?: LiveCodeDraft) => {
    if (draft?.code === visibleDraft?.code && draft?.phase === visibleDraft?.phase) return;
    visibleDraft = draft;
    onProgress?.({ kind: 'code_draft', draft });
  };
  let iterationStarted = performance.now();
  const reportSession = opts.delegated
    ? (entry: SessionProgress) => onProgress?.({
      kind: 'session_progress',
      entry: entry.kind === 'strategy' ? { ...entry, durationMs: performance.now() - iterationStarted } : entry,
    }) : undefined;
  const ctx: ToolContext = {
    state, isZh, sampleSearch: opts.sampleSearch, sounding: opts.sounding, reportSession,
  };
  const userText = typeof opts.preparedUserContent === 'string' ? opts.preparedUserContent : instruction;
  // A delegated run carries Router's brief; a direct run carries the user's own words.
  const requestLabel = opts.delegated ? (isZh ? '任务简报' : 'Brief') : (isZh ? '用户指令' : 'User instruction');
  let userTurn: string;
  if (initialCode) {
    const score = parseScore(initialCode);
    const { bpm, layers } = summariseScore(score);
    const layerLabel = (l: { name: string; envelope?: string }) =>
      l.envelope ? `${l.name}[${l.envelope}]` : l.name;
    const bpmStr = bpm != null ? `BPM: ${bpm}` : '';
    const layersStr = isZh
      ? layers.length > 0 ? `音层: ${layers.map(layerLabel).join(' / ')}` : '（无音层）'
      : layers.length > 0 ? `Layers: ${layers.map(layerLabel).join(' / ')}` : '(no layers)';
    const meta = [bpmStr, layersStr].filter(Boolean).join(isZh ? '，' : ', ');
    // What the layers actually play, so a new voice is written against the real groove, not one read from the source.
    const sounding = opts.sounding ? await describeExisting(initialCode, opts.sounding, isZh) : undefined;
    const heard = sounding ? `\n\n${sounding}` : '';
    const source = describeSource(state.scoreSource, initialCode, isZh, synced.layers);
    const scored = source ? `\n\n${source}` : '';
    userTurn = isZh
      ? `当前正在播放的代码（${meta}）:\n\`\`\`\n${initialCode}\n\`\`\`${scored}${heard}\n\n${requestLabel}: ${userText}`
      : `Current playing code (${meta}):\n\`\`\`\n${initialCode}\n\`\`\`${scored}${heard}\n\n${requestLabel}: ${userText}`;
  } else {
    userTurn = `${requestLabel}: ${userText}`;
  }

  const messages: ChatMsg[] = [
    { role: 'system', content: systemPrompt },
    ...(opts.preparedHistory ?? conversationHistory?.map(({ role, content }) => ({ role, content })) ?? []),
    { role: 'user', content: Array.isArray(opts.preparedUserContent) ? opts.preparedUserContent.map((block, index) => index === 0 && block.type === 'text' ? { ...block, text: userTurn } : block) : userTurn },
  ];

  const clarificationTool = 'requestClarification';
  const tools: Parameters<LLMCaller['chatWithTools']>[1] = [
    ...getOpenAIToolSchemas(isZh, Boolean(opts.delegated), opts.planShape)
      .filter(tool => ctx.sampleSearch || tool.function.name !== 'searchSamples'),
    ...(opts.readers?.schemas ?? []),
  ];
  if (opts.delegated) tools.push({
    type: 'function',
    function: {
      name: clarificationTool,
      description: isZh
        ? '交给 Router 一个必须由用户回答的问题，并结束本次创作。草稿不会保存。'
        : 'End the music task with one question the user must answer. Router asks it and the draft is discarded.',
      parameters: {
        type: 'object',
        properties: { question: { type: 'string', maxLength: 600 } },
        required: ['question'],
        additionalProperties: false,
      },
    },
  });
  let remainingReads = 12;
  let clarification: string | undefined;
  let sourceUrls: string[] | undefined;
  const start = Date.now();
  let iterations = 0;
  let explanation = '';
  let layerNotes: Record<string, string> | undefined;
  let suggestions: string[] | undefined;
  let deviation: string | undefined;
  let committed = false;
  let finalCode = state.code;
  let isChatReply = false;
  let toolNudged = false;
  let terminationReason: RunAgentResult['terminationReason'] = 'iteration_limit';
  // Only keep usage from the last iteration: each call accumulates the full message history,
  // so the final inputTokens reflects the true size of the current complete context.
  let lastUsage: LLMUsage | undefined;

  outer: for (let i = 0; i < maxIter; i++) {
    if (Date.now() - start > timeoutMs) {
      terminationReason = 'timeout';
      const timeoutLabel = formatTimeoutMinutes(timeoutMs, isZh);
      onProgress?.({ kind: 'warn', message: isZh ? `超时 ${timeoutLabel}，强制结束` : `Timed out after ${timeoutLabel}, force-stopping` });
      break;
    }
    if (signal?.aborted) {
      terminationReason = 'aborted';
      onProgress?.({ kind: 'warn', message: isZh ? '已中断' : 'Interrupted' });
      break;
    }
    iterations = i + 1;
    iterationStarted = performance.now();
    onProgress?.({ kind: 'iteration', index: iterations });

    const thinkThisRound = enableThinking
      && (thinkingRounds === 'all' || needsRepair || (thinkingRounds === 'writing' && !wroteCleanly));
    needsRepair = false;
    const resp = await chatWithToolsWithRetry({
      llm,
      messages,
      tools,
      iteration: iterations,
      onProgress,
      signal,
      enableThinking: thinkThisRound,
      thinkingLevel,
      publishModelText: !opts.delegated,
      // A partial replacement has no evidence about which existing layers
      // it will keep. For edits, preview the diff once setCode has accepted it.
      onToolArguments: !draftBaseline && !checkingCode && onProgress ? (name, args) => {
        if (name !== 'setCode') return;
        const code = streamedCodePreview(args);
        if (code) previewDraft({ code, phase: 'writing' });
      } : undefined,
      onDiscardDraft: () => previewDraft(acceptedDraft),
    });
    if (resp.usage) lastUsage = resp.usage;

    if (resp.content && resp.content.trim()) {
      console.debug(`[loop] iter ${i + 1} assistant_text:`, resp.content.trim());
    }

    // Push the assistant message so subsequent tool messages link back to it
    // (OpenAI requires assistant tool_calls to be present in history before
    // the matching tool replies).
    // DeepSeek thinking mode: reasoning_content must be echoed back verbatim.
    messages.push({
      role: 'assistant',
      content: resp.content,
      ...(resp.reasoning_content ? { reasoning_content: resp.reasoning_content } : {}),
      ...(resp.thinking_blocks?.length ? { thinking_blocks: resp.thinking_blocks } : {}),
      ...(resp.reasoning_details?.length ? { reasoning_details: resp.reasoning_details } : {}),
      tool_calls:
        resp.toolCalls.length > 0
          ? resp.toolCalls.map((c) => ({
              id: c.id,
              type: 'function',
              function: { name: c.name, arguments: c.arguments },
            }))
          : undefined,
    });

    if (resp.toolCalls.length === 0) {
      previewDraft(acceptedDraft);
      // No tools requested. A substantive text response is a legal chat turn
      // in unified-agent mode; empty responses were rejected by the request
      // retry boundary before reaching this point.
      const text = resp.content?.trim() || '';
      // Some models write the code or the tool call into the text instead of
      // calling the tool, which would end the run with nothing committed.
      // Ask once to use the tools before accepting the text as the answer.
      if (!toolNudged && needsToolNudge(text, { delegated: Boolean(opts.delegated), wroteCode: state.code !== initialCode })) {
        toolNudged = true;
        messages.push({ role: 'user', content: isZh ? TOOL_NUDGE_ZH : TOOL_NUDGE_EN });
        continue;
      }
      if (text) {
        explanation = text;
        if (state.code === initialCode) {
          isChatReply = true;
        }
      }
      terminationReason = isChatReply ? 'text_reply' : 'no_commit';
      break;
    }

    // Per-iteration dedup cache: key = `${name}\0${arguments}`, value = tool result JSON.
    // Prevents duplicate tool_calls (same name + args) in a single LLM response from
    // being executed twice — a known LLM parallel tool-call duplication bug.
    // Uses \0 as separator to avoid any ambiguity with tool names or argument strings.
    const iterResultCache = new Map<string, string>();

    // A clarification ends the task even if the model also proposed a write or commit.
    const clarificationCall = opts.delegated && resp.toolCalls.find(call => call.name === clarificationTool);
    if (clarificationCall) {
      const parsed = parseToolArguments(clarificationCall.arguments);
      const question = parsed.ok && parsed.args.question;
      if (typeof question === 'string' && question.trim() && question.length <= 600) {
        clarification = question.trim();
        finalCode = initialCode;
        previewDraft();
        terminationReason = 'needs_clarification';
        trace?.({ from: 'session', to: 'router', label: '请求澄清', data: { question: clarification } });
        break outer;
      }
    }

    const outcomes: ToolCallOutcome[] = [];
    for (const call of resp.toolCalls) {
      const parsedCall = parseToolArguments(call.arguments);
      const parsedArgs: Record<string, unknown> = parsedCall.ok ? parsedCall.args : { _raw: call.arguments };
      const dedupKey = `${call.name}\0${call.arguments}`;
      const cachedResult = iterResultCache.get(dedupKey);
      if (cachedResult !== undefined) {
        if (call.name === 'searchSamples') {
          sampleDebug('deduplicated', { iteration: i + 1, callId: call.id, args: parsedArgs, result: cachedResult });
        }
        trace?.({ from: 'session', to: 'tool', label: '复用工具结果 · ' + call.name,
          data: { callId: call.id, iteration: i + 1, result: JSON.parse(cachedResult) } });
        // Intentionally skip onProgress — duplicate calls should be invisible to the UI.
        console.debug(`[loop] iter ${i + 1} dedup: skipping duplicate tool_call "${call.name}"`);
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: cachedResult,
        });
        continue;
      }

      console.debug(`[loop] iter ${i + 1} tool_call: ${call.name}`, parsedArgs);
      onProgress?.({ kind: 'tool_call', name: call.name, args: parsedArgs });
      if (call.name === 'validate' || call.name === 'commit') checkingCode = true;
      const toolStarted = performance.now();
      const beforeEdit = state.code;
      const barsBefore = state.scoreBars;
      const startFacts = reportSession && toolProgressFacts(call.name, parsedArgs);
      if (startFacts) reportSession!({ kind: 'tool', facts: startFacts });
      trace?.({ from: 'session', to: 'tool', label: '调用 · ' + call.name,
        data: { callId: call.id, iteration: i + 1, arguments: parsedArgs } });
      if (call.name === 'searchSamples') {
        sampleSearchCalls++;
        sampleDebug('call', { iteration: i + 1, callId: call.id, args: parsedArgs });
      }

      try {
        let outcome: ToolCallOutcome;
        if (READ_TOOL_NAMES.has(call.name)) {
          let result: ToolCallOutcome['result'];
          if (!opts.readers || !opts.readers.schemas.some(tool => tool.function.name === call.name)) {
            result = { ok: false, error: 'Read tool unavailable this turn' };
          } else if (!parsedCall.ok) {
            result = { ok: false, error: parsedCall.error };
          } else if (remainingReads === 0) {
            result = { ok: false, error: 'No more reads this turn. Use the evidence already available or ask for clarification.' };
          } else {
            remainingReads--;
            try {
              result = { ok: true, data: { reading: await opts.readers.read(call.name, parsedArgs) } };
            } catch (error) {
              signal?.throwIfAborted();
              result = { ok: false, error: getErrorMessage(error) };
            }
          }
          outcome = { id: call.id, name: call.name, result };
        } else if (call.name === clarificationTool && opts.delegated) {
          outcome = { id: call.id, name: call.name, result: { ok: false, error: 'Supply one nonempty question of up to 600 characters' } };
        } else {
          outcome = await dispatchToolCall(call, ctx, undefined, trace);
        }
        if (writesCode(call.name)) {
          if (outcome.result.ok && (acceptedDraft || state.code !== draftBaseline)) {
            acceptedDraft = {
              code: state.code,
              phase: checkingCode ? 'repair' : 'writing',
              ...(draftBaseline !== undefined && { baseline: draftBaseline }),
            };
          }
          previewDraft(acceptedDraft);
        }
        if (call.name === 'searchSamples') {
          sampleDebug('result', { iteration: i + 1, callId: call.id,
            durationMs: Math.round(performance.now() - toolStarted), result: outcome.result });
        }
        // Only writeScore keeps the per-bar record; code written any other way leaves it stale.
        if (writesCode(call.name) && call.name !== 'writeScore' && outcome.result.ok && beforeEdit !== state.code) state.scoreBars = undefined;
        if (reportSession && writesCode(call.name) && outcome.result.ok && beforeEdit !== state.code) {
          const bars = call.name === 'writeScore' ? { before: barsBefore, after: state.scoreBars } : {};
          for (const facts of draftOperations(beforeEdit, state.code, bars)) reportSession({ kind: 'operation', facts });
        }
        const finishFacts = reportSession && toolProgressFacts(call.name, parsedArgs, outcome.result);
        if (finishFacts) reportSession!({ kind: 'tool', facts: finishFacts });
        if (writesCode(call.name) && sampleSearchCalls > 0 && outcome.result.ok) {
          sampleDebug('setCode after search', { iteration: i + 1, code: state.code });
        }
        outcomes.push(outcome);
        if (writesCode(call.name) || call.name === 'validate') {
          const warned = Boolean((outcome.result.data as { warnings?: unknown[] } | undefined)?.warnings?.length);
          if (!outcome.result.ok || warned) needsRepair = true;
          else if (writesCode(call.name)) wroteCleanly = true;
        }
        if (!outcome.result.ok) {
          console.error(`[loop] iter ${i + 1} tool "${outcome.name}" returned failure:`, outcome.result.error);
          if (outcome.name === 'validate') {
            console.error(`[loop] code at validate failure:\n${ctx.state.code}`);
          }
        }
        // Cache the result JSON so duplicate calls in the same iteration can reuse it.
        const resultJson = JSON.stringify(
          outcome.result.ok
            ? { ok: true, ...(outcome.result.data as object || {}) }
            : { ok: false, error: outcome.result.error }
        );
        iterResultCache.set(dedupKey, resultJson);
        trace?.({ from: 'tool', to: 'session', label: '返回 · ' + call.name,
          data: { callId: call.id, result: outcome.result }, durationMs: performance.now() - toolStarted, failed: !outcome.result.ok });
        onProgress?.({
          kind: 'tool_result',
          name: outcome.name,
          ok: outcome.result.ok,
          error: outcome.result.error,
        });
      } catch (e) {
        if (signal?.aborted) {
          terminationReason = 'aborted';
          break outer;
        }
        if (writesCode(call.name)) previewDraft(acceptedDraft);
        if (e instanceof CommitSignal) {
          // Commit terminates the loop. Record the tool reply so the
          // assistant's tool_calls are paired before exit.
          finalCode = e.code;
          state.finalCode = e.code;
          committed = true;
          if (call.name === 'commit') {
            // Try to lift `explanation` from the commit args.
            try {
              const commitArgs = JSON.parse(call.arguments || '{}');
              if (typeof commitArgs.explanation === 'string') {
                explanation = commitArgs.explanation;
              }
              const notes = parseLayerNotes(commitArgs.layerNotes, e.code);
              if (Object.keys(notes).length > 0) layerNotes = notes;
              const nextSteps = parseSuggestions(commitArgs.suggestions);
              if (nextSteps.length > 0) suggestions = nextSteps;
              if (Array.isArray(commitArgs.sourceUrls)) {
                sourceUrls = [...new Set<string>((commitArgs.sourceUrls as unknown[]).filter((url: unknown): url is string =>
                  typeof url === 'string' && url.length <= 2000 && /^https?:\/\//i.test(url)))].slice(0, 8);
              }
              if (typeof commitArgs.deviation === 'string' && commitArgs.deviation.trim()) deviation = commitArgs.deviation.trim();
            } catch {
              /* ignore */
            }
          }
          const commitResultJson = JSON.stringify({ ok: true, committed: true });
          iterResultCache.set(dedupKey, commitResultJson);
          trace?.({ from: 'tool', to: 'session', label: '提交候选版本 · ' + call.name,
            data: { callId: call.id, code: e.code, explanation, layerNotes, suggestions, deviation }, durationMs: performance.now() - toolStarted });
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            name: call.name,
            content: commitResultJson,
          });
          onProgress?.({ kind: 'commit', code: e.code });
          terminationReason = 'committed';
          break outer;
        }
        const msg = getErrorMessage(e);
        if (writesCode(call.name) || call.name === 'validate') needsRepair = true;
        trace?.({ from: 'tool', to: 'session', label: '执行失败 · ' + call.name,
          data: { callId: call.id, error: msg }, durationMs: performance.now() - toolStarted, failed: true });
        if (call.name === 'searchSamples') sampleDebug('error', { callId: call.id, error: msg });
        outcomes.push({
          id: call.id,
          name: call.name,
          result: { ok: false, error: msg },
        });
        const errorResultJson = JSON.stringify({ ok: false, error: msg });
        iterResultCache.set(dedupKey, errorResultJson);
        onProgress?.({ kind: 'tool_result', name: call.name, ok: false, error: msg });
      }
    }

    previewDraft(acceptedDraft);
    for (const o of outcomes) {
      messages.push({
        role: 'tool',
        tool_call_id: o.id,
        name: o.name,
        content: JSON.stringify(
          o.result.ok
            ? { ok: true, ...(o.result.data as object || {}), ...(o.result.notice && { notice: o.result.notice }) }
            : { ok: false, error: o.result.error }
        ),
      });
    }
  }

  // ----- implicit commit fallback -------------------------------------------
  // DeepSeek frequently stops without invoking `commit` (returns no tool_calls
  // after the last edit, or just runs out of iterations). If the agent did
  // mutate `state.code` AND the result still parses as valid JS, treat it as
  // a committed turn so the UI doesn't show a misleading "No code changes made" while
  // the player is in fact about to hot-reload that very code. If validation
  // fails we keep `committed=false` so App.tsx can surface the runtime error.
  // Skip the fallback entirely if the user explicitly aborted.
  if (!clarification && !committed && !signal?.aborted) {
    const codeChanged = !!state.code && state.code !== initialCode;
    if (codeChanged) {
      const validationStarted = performance.now();
      trace?.({ from: 'session', to: 'tool', label: '校验隐式提交', data: { code: state.code } });
      const v = await validateCommittedCode(state.code, isZh, state);
      const finalFacts = reportSession && toolProgressFacts('validate final draft', {}, v);
      if (finalFacts) reportSession!({ kind: 'tool', facts: finalFacts });
      trace?.({ from: 'tool', to: 'session', label: '隐式提交校验结果',
        data: v, durationMs: performance.now() - validationStarted, failed: !v.ok });
      if (v.ok) {
        committed = true;
        finalCode = state.code;
        state.finalCode = state.code;
        onProgress?.({
          kind: 'warn',
          message: isZh ? 'agent 未显式调用 commit，已自动收尾并播放' : 'Agent did not call commit — auto-finalised and playing',
        });
        onProgress?.({ kind: 'commit', code: state.code });
      } else {
        onProgress?.({
          kind: 'warn',
          message: isZh ? `agent 未调用 commit 且最后代码校验失败: ${v.error || '未知'}` : `Agent did not call commit and final code failed validation: ${v.error || 'unknown'}`,
        });
        if (terminationReason === 'no_commit') terminationReason = 'validation_failed';
        finalCode = state.code;
      }
    } else if (isChatReply) {
      finalCode = initialCode;
    } else {
      onProgress?.({
        kind: 'warn',
        message: isZh ? 'agent 未产出任何代码改动' : 'Agent produced no code changes',
      });
      finalCode = initialCode;
    }
  }

  if (!explanation) {
    if (committed) {
      explanation = isZh ? '已更新' : 'Updated';
    } else if (finalCode && finalCode !== initialCode) {
      explanation = isZh ? '已生成新代码，但校验未通过，请检查' : 'Code generated but validation failed — please check';
    } else {
      explanation = isZh ? '未生成新代码' : 'No code changes made';
    }
  }

  // Estimate token count for system prompt + tools.
  // CJK characters are ~1 token each; all other characters are ~4 chars/token.
  const systemRaw = systemPrompt + JSON.stringify(tools);
  const cjkCount = countCJK(systemRaw);
  const systemEstimate = Math.ceil(cjkCount + (systemRaw.length - cjkCount) / 4);

  const tokenUsage: TokenUsage | undefined = lastUsage
    ? {
        promptTokens: lastUsage.inputTokens,
        systemEstimate,
      }
    : undefined;

  const resultCode = committed || finalCode !== initialCode ? finalCode : '';
  const committedSource = committed ? followingLayers(state.scoreSource, finalCode).source : undefined;
  sampleDebug('finished', {
    searchCalls: sampleSearchCalls, committed, aborted: signal?.aborted ?? false,
    code: resultCode,
  });

  return {
    code: resultCode,
    explanation,
    ...(committed && layerNotes ? { layerNotes } : {}),
    ...(committed && suggestions ? { suggestions } : {}),
    ...(committed && deviation ? { deviation } : {}),
    ...(committed && sourceUrls?.length ? { sourceUrls } : {}),
    ...(clarification ? { clarification } : {}),
    ...(committed && state.intent ? { intent: state.intent } : {}),
    ...(committedSource && { scoreSource: committedSource }),
    iterations,
    committed,
    tokenUsage,
    terminationReason: signal?.aborted ? 'aborted' : committed && terminationReason !== 'timeout' && terminationReason !== 'iteration_limit'
      ? 'committed' : terminationReason,
  };
}
