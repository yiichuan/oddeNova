import { auditionFields, readAuditionQuery, type AuditionQuery } from '../../shared/studio-audition';
import { parseReplyLanguage } from '../lib/reply-language';
import { ROUTER_PROMPT, ROUTER_RESULT_PROMPT } from '../prompts/router';
import type { PromptLanguage } from '../prompts/modules/types';
import { hasCandidateSoundMarker, isValidCandidateSoundId } from '../lib/conversation-sounds';
import { getRetryDelayMs, isRetryableRequestError, waitForRetryDelay } from '../lib/errors';
import type { ChatMsg, LLMCaller } from './loop';
import type { describeEditTargets } from './score-layout';
import type { PieceIntent } from './piece-form';
import type { ScoreSource } from './score-source';
import { createReadTools, READ_TOOL_NAMES, type ReadCallbacks } from './read-tools';

export interface TurnRef {
  sessionId: string;
  messageId: string;
  turnId: string;
}

export interface SessionVersion {
  code: string;
  revisionId?: string;
  /** The composer's plan for this version, stored beside the code. */
  intent?: PieceIntent;
  /** The score this version's score layers were written from, stored beside the code. */
  scoreSource?: ScoreSource;
}

export type RouterDecision = { replyLanguage?: string } & (
  | { kind: 'reply'; text: string }
  | { kind: 'inspect'; question: string; includeSoundCandidates?: boolean; audition?: AuditionQuery }
  | { kind: 'execute'; task: SessionTask });

export interface SessionTask {
  instruction: string;
  needsSynthesis: boolean;
  /** A catalog variant explicitly adopted from a prior reply. */
  sampleCandidateId?: string;
}

interface RouterContext {
  uiLanguage?: PromptLanguage;
  defaultHummingInstruction?: boolean;
  hasCode: boolean;
  hasHumming: boolean;
  lastReceipt?: string;
  editTargets?: ReturnType<typeof describeEditTargets>;
  entryPoint?: string;
  webAccess?: { mode: 'user_links_only'; allowedUrls: string[] };
  /** Searches made for earlier messages in this conversation. */
  earlierWebResearch?: unknown[];
  /** Images in this conversation that readImage can look at, numbered. */
  images?: RouterImage[];
  /** What readImage saw in images for earlier messages. */
  earlierImageReadings?: unknown[];
  /** Hummed takes in this conversation that readHumming can read, numbered. */
  hummingTakes?: RouterHummingTake[];
}

/** A hummed take Router can have read, by the number readHumming takes. */
export interface RouterHummingTake {
  number: number;
  from: 'this message' | 'an earlier message';
  durationSeconds: number;
  /** Whether its melody was read before; a read take returns its reading again. */
  read: boolean;
}

/** An image Router can have read, by the number readImage takes. */
export interface RouterImage {
  number: number;
  from: 'this message' | 'an earlier message';
  name?: string;
}

type RouterResponse = Awaited<ReturnType<LLMCaller['chatWithTools']>>;

const replyLanguage = { type: 'string', description: 'BCP 47 language tag chosen for this turn, e.g. ja.' };

const ROUTER_TOOLS: Parameters<LLMCaller['chatWithTools']>[1] = [
  {
    type: 'function',
    function: {
      name: 'inspectSession',
      description: 'Answer from a read-only inspection and end the turn: a comparison of the current and previous versions, or, with includeSoundCandidates, playable catalog sounds for the user to audition. The piece stays as it is. Auditioning a sound is listening to it, not choosing it.',
      parameters: {
        type: 'object',
        properties: {
          replyLanguage,
          question: { type: 'string', description: 'What to inspect, or which sounds the user wants to hear, in one sentence.' },
          includeSoundCandidates: { type: 'boolean', description: 'True to return playable catalog sounds for the user to audition and compare.' },
        },
        required: ['replyLanguage', 'question'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'executeSession',
      description: 'Hand a music task to the Session Agent as a brief and end the turn; the Session Agent decides how to write it and changes the code. The app also supplies the original user message and material references.',
      parameters: {
        type: 'object',
        properties: {
          replyLanguage,
          instruction: { type: 'string', description: 'The brief: the audible outcome, what stays as it is, and any reference resolved from the conversation. For a stepwise step, also the step (sketch, development or finish), what it develops (a role, or a stretch of form) and whether it is a checkpoint.' },
          needsSynthesis: { type: 'boolean', description: 'True to write the reply from the Session\'s result, so it can say what was heard and changed. False leaves the reply to the app\'s receipt of the saved music.' },
          sampleCandidateId: { type: 'string', description: 'The exact ID from an earlier {label@sample:ID} in this conversation, when the user has chosen that candidate.' },
        },
        required: ['replyLanguage', 'instruction', 'needsSynthesis'],
        additionalProperties: false,
      },
    },
  },
];


/** One read of the piece Router made before deciding, with its result. */
export interface PieceReading {
  tool: string;
  args: Record<string, unknown>;
  result: string;
}

/** Reads one view of the current piece. */
export type RouterReader = (tool: string, args: Record<string, unknown>) => Promise<string>;

/** Reads Router may make in one turn before it must answer or delegate. */
const MAX_READS = 6;

// Sent back for a read asked for after the reads of this turn ran out, so the
// model can still answer or delegate instead of the turn failing.
const NO_READS_LEFT = 'This turn has no reads left. End it now with what you have read: answer the user, or call executeSession or inspectSession.';

const EMPTY_SCORE_INSPECT_TOOL: Parameters<LLMCaller['chatWithTools']>[1][number] = {
  type: 'function',
  function: {
    name: 'inspectSession',
    description: 'Return playable catalog sounds for the user to audition and compare, and end the turn. No score exists yet, so this is only for hearing or comparing sounds. Auditioning a sound is listening to it, not choosing it.',
    parameters: {
      type: 'object',
      properties: {
        replyLanguage,
        question: { type: 'string', description: 'Which sounds the user wants to hear, in one sentence.' },
        includeSoundCandidates: { type: 'boolean', description: 'Always true while the score is empty.' },
      },
      required: ['replyLanguage', 'question', 'includeSoundCandidates'],
      additionalProperties: false,
    },
  },
};

const EMPTY_SCORE_ROUTER_TOOLS: Parameters<LLMCaller['chatWithTools']>[1] = [
  EMPTY_SCORE_INSPECT_TOOL,
  ...ROUTER_TOOLS.filter(tool => tool.function.name !== 'inspectSession'),
];

export class InvalidRouterResponse extends Error {}

const REPLY_LANGUAGE_HEADER = /^replyLanguage:[ \t]*([^\r\n]*)\r?\n/i;

function decisionFrom(response: RouterResponse): RouterDecision {
  const text = response.content?.trim();
  // A response without a tool call is Router's answer to the user.
  if (response.toolCalls.length === 0 && text) {
    const header = REPLY_LANGUAGE_HEADER.exec(text);
    const body = text.slice(header?.[0].length ?? 0).trim();
    if (!body) throw new InvalidRouterResponse('Empty reply');
    const language = parseReplyLanguage(header?.[1].trim());
    return { kind: 'reply', text: body, ...(language && { replyLanguage: language }) };
  }
  if (response.toolCalls.length !== 1) throw new InvalidRouterResponse('Expected one answer or delegation');

  const { name, arguments: json } = response.toolCalls[0];
  let args: unknown;
  try {
    args = JSON.parse(json);
  } catch {
    throw new InvalidRouterResponse('Invalid delegation arguments');
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new InvalidRouterResponse('Expected a delegation object');
  }
  const { replyLanguage: rawLanguage, ...properties } = args as Record<string, unknown>;
  const language = parseReplyLanguage(rawLanguage);
  const metadata = language ? { replyLanguage: language } : {};
  if (name === 'inspectSession'
    && Object.keys(properties).every(key => key === 'question' || key === 'includeSoundCandidates' || Object.hasOwn(auditionFields(false), key))
    && (properties.includeSoundCandidates === undefined || typeof properties.includeSoundCandidates === 'boolean')
    && typeof properties.question === 'string' && properties.question.trim()) {
    const audition = readAuditionQuery(properties);
    return { ...metadata, kind: 'inspect', question: properties.question.trim(),
      ...(properties.includeSoundCandidates && Object.keys(audition).length && { audition }),
      ...(properties.includeSoundCandidates && { includeSoundCandidates: true }) };
  }
  // depth was a former executeSession field; a call that still sends it is accepted and the field ignored.
  if (name === 'executeSession'
    && Object.keys(properties).every(key => ['instruction', 'needsSynthesis', 'sampleCandidateId', 'depth'].includes(key))
    && typeof properties.instruction === 'string' && properties.instruction.trim()
    && typeof properties.needsSynthesis === 'boolean'
    && (properties.sampleCandidateId === undefined || typeof properties.sampleCandidateId === 'string' && isValidCandidateSoundId(properties.sampleCandidateId))) {
    return { ...metadata, kind: 'execute', task: {
      instruction: properties.instruction.trim(),
      needsSynthesis: properties.needsSynthesis,
      ...(properties.sampleCandidateId && { sampleCandidateId: properties.sampleCandidateId }),
    } };
  }
  throw new InvalidRouterResponse('Invalid delegation');
}

function routerDeadline(llm: LLMCaller, signal?: AbortSignal) {
  if (llm.managesRouterRequest) return signal ?? AbortSignal.any([]);
  const timeout = AbortSignal.timeout(25_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

const isMaterialRead = (name: string) => name === 'readImage' || name === 'readHumming';

type PreviewLanguage = (language: string | null) => void;
interface RouterRequestOptions {
  signal?: AbortSignal;
  onRetry?: () => void;
  onLanguagePreview?: PreviewLanguage;
}

// Router can spend seconds finishing a brief after its first field. Only
// preview a complete header or a closed leading field on a language-bearing
// tool. Material reads also get a parsed fallback before the reader starts.
function languagePreview(publish: PreviewLanguage, signal: AbortSignal, tools: typeof ROUTER_TOOLS) {
  const acceptsLanguage = (name: string) => tools.some(({ function: tool }) =>
    tool.name === name && Array.isArray(tool.parameters.required) && tool.parameters.required.includes('replyLanguage'));
  const limit = 96; // Only inspect the start of the stream, never buffer a whole brief.
  let prefix = '';
  let listening = true;
  function show(tag?: string) {
    if (!listening || signal.aborted) return;
    const language = parseReplyLanguage(tag);
    if (!language) return;
    listening = false;
    publish(language);
  }
  return {
    text(delta: string) {
      if (!listening || prefix.length >= limit) return;
      prefix += delta.slice(0, limit - prefix.length);
      show(REPLY_LANGUAGE_HEADER.exec(prefix.trimStart())?.[1].trim());
    },
    tool(name: string, args: string) {
      if (!listening || !acceptsLanguage(name)) return;
      show(/^\s*\{\s*"replyLanguage"\s*:\s*"([a-zA-Z0-9-]+)"/.exec(args.slice(0, limit))?.[1]);
    },
    material(name: string, args: string) {
      if (!listening || !isMaterialRead(name) || !acceptsLanguage(name)) return;
      let input;
      try { input = JSON.parse(args); } catch { return; }
      show(input?.replyLanguage);
    },
    close() { listening = false; },
  };
}

async function requestRouter<T>(
  llm: LLMCaller,
  messages: ChatMsg[],
  tools: typeof ROUTER_TOOLS,
  parse: (response: RouterResponse) => T,
  { signal, onRetry, onLanguagePreview }: RouterRequestOptions,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const deadline = routerDeadline(llm, signal);
    const preview = onLanguagePreview && languagePreview(onLanguagePreview, deadline, tools);
    try {
      const response = await llm.chatWithTools(
        messages, tools, preview?.text, undefined, deadline, false, undefined, preview?.tool,
      );
      deadline.throwIfAborted();
      const result = parse(response);
      for (const call of response.toolCalls) preview?.material(call.name, call.arguments);
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      onLanguagePreview?.(null);
      if (llm.managesRouterRequest && error instanceof Error && error.name === 'TimeoutError') throw error;
      const invalid = error instanceof InvalidRouterResponse && !llm.managesRouterRequest;
      if (attempt > 0 || !(deadline.aborted || invalid || isRetryableRequestError(error, signal))) {
        if (deadline.aborted) throw new Error('Router request timed out');
        throw error;
      }
    } finally {
      preview?.close();
    }
    onRetry?.();
    await waitForRetryDelay(getRetryDelayMs(1), signal);
  }
}

export type RouterVoice = { name: string; prompt?: string };

const VOICE_NOTE: Record<PromptLanguage, string> = {
  zh: '所选人格（下面的 JSON）只决定面向用户的语气和用词；写什么、怎样写，仍按上面的说明。',
  en: 'The selected persona (the JSON below) sets only the user-facing tone and wording; what to write, and how, still follows the instructions above.',
};

/** Appends the persona to a Router prompt, in the prompt's own language. */
export function withVoice(instructions: string, voice?: RouterVoice, locale: PromptLanguage = 'en'): string {
  if (!voice) return instructions;
  return `${instructions}

${VOICE_NOTE[locale]}
${JSON.stringify({ name: voice.name, prompt: voice.prompt })}`;
}

// Sent back when Router answers a picked option in words. Answering in words is
// right for an option that is a question; for a music change it leaves the user
// confirming a choice they already made, and nothing gets written.
const SELECTED_OPTION_CHECK = 'The message you answered is an option the user picked from the ones offered earlier, so the choice is already made '
  + 'and asking them to confirm it repeats the question. If the option adds, extends or changes music, call executeSession now. '
  + 'If it is a question or a topic for discussion, give your answer again.';

type RouterStep = { kind: 'read'; response: RouterResponse } | { kind: 'decide'; decision: RouterDecision };

function stepFrom(response: RouterResponse): RouterStep {
  if (response.toolCalls.length && response.toolCalls.every(call => READ_TOOL_NAMES.has(call.name))) return { kind: 'read', response };
  return { kind: 'decide', decision: decisionFrom(response) };
}

async function readAll(response: RouterResponse, read: RouterReader | undefined): Promise<{ messages: ChatMsg[]; readings: PieceReading[] }> {
  const readings: PieceReading[] = [];
  const results: ChatMsg[] = [];
  for (const call of response.toolCalls) {
    let args: Record<string, unknown> = {};
    let result: string;
    if (!read) {
      results.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: NO_READS_LEFT });
      continue;
    }
    try {
      const parsed: unknown = call.arguments.trim() ? JSON.parse(call.arguments) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
      result = await read(call.name, args);
    } catch (error) {
      result = `Read failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    readings.push({ tool: call.name, args, result });
    results.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: result });
  }
  return {
    messages: [{ role: 'assistant', content: response.content ?? null, tool_calls: response.toolCalls.map(call => ({
      id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.arguments },
    })) }, ...results],
    readings,
  };
}

export async function routeConversation(
  llm: LLMCaller,
  history: ChatMsg[],
  userContent: string,
  sessionContext: RouterContext,
  options: ReadCallbacks & RouterRequestOptions & {
    /** Language of the Router prompt sent; only that language's text reaches the model. */
    locale?: PromptLanguage;
  } = {},
): Promise<RouterDecision & { readings?: PieceReading[] }> {
  const messages: ChatMsg[] = [
    { role: 'system', content: ROUTER_PROMPT[options.locale ?? 'en'] },
    ...history,
    { role: 'user', content: JSON.stringify({ session: sessionContext, message: userContent }) },
  ];
  // With no score there are no composition facts to inspect, so narrow
  // inspectSession to sound-candidate auditions instead of hiding it.
  const base = sessionContext.hasCode ? ROUTER_TOOLS : EMPTY_SCORE_ROUTER_TOOLS;
  const tools = !llm.bindRouterReader ? base : base.map(tool => {
    if (tool.function.name !== 'inspectSession') return tool;
    const { parameters } = tool.function;
    const properties = { ...parameters.properties as object, ...auditionFields(options.locale === 'zh') };
    return { ...tool, function: { ...tool.function, parameters: { ...parameters, properties } } };
  });
  const reader = createReadTools({
    ...options,
    readPiece: sessionContext.hasCode ? options.readPiece : undefined,
    readImage: sessionContext.images?.length ? options.readImage : undefined,
    readHumming: sessionContext.hummingTakes?.length ? options.readHumming : undefined,
  }, options.locale);
  // Only Router chooses the language. Keep the shared Session readers unchanged.
  const reading = [...tools, ...reader.schemas.map(tool => {
    const { name } = tool.function;
    if (!isMaterialRead(name) || (name === 'readImage' && !sessionContext.images?.length)) return tool;
    const parameters = tool.function.parameters as { properties: Record<string, unknown>; required?: string[] };
    return { ...tool, function: { ...tool.function, parameters: {
      ...parameters,
      properties: { replyLanguage, ...parameters.properties },
      required: ['replyLanguage', ...(parameters.required ?? [])],
    } } };
  })];
  const readings: PieceReading[] = [];
  llm.bindRouterReader?.(async (tool, args) => {
    const result = await reader.read(tool, args);
    readings.push({ tool, args, result });
    return result;
  });
  let decision: RouterDecision | undefined;
  // One read asked for past the budget is answered with NO_READS_LEFT; a second fails the turn.
  let refusedRead = false;
  while (!decision) {
    const canRead = reading.length > tools.length && readings.length < MAX_READS;
    const step = await requestRouter(llm, messages, canRead ? reading : tools,
      canRead || !refusedRead ? stepFrom : response => ({ kind: 'decide' as const, decision: decisionFrom(response) }),
      options);
    if (step.kind === 'decide') {
      decision = step.decision;
      break;
    }
    if (llm.bindRouterReader) throw new InvalidRouterResponse('Expected a final reply or delegation');
    if (!canRead) refusedRead = true;
    const done = await readAll(step.response, canRead ? reader.read : undefined);
    messages.push(...done.messages);
    readings.push(...done.readings);
  }
  const checked = decision.kind === 'reply' && sessionContext.entryPoint === 'suggestion'
    ? await requestRouter(llm, [
      ...messages,
      { role: 'assistant', content: decision.text },
      { role: 'user', content: SELECTED_OPTION_CHECK },
    ], tools, decisionFrom, options)
    : decision;
  const resolved = checked.replyLanguage || !decision.replyLanguage
    ? checked : { ...checked, replyLanguage: decision.replyLanguage };
  if (resolved.kind === 'reply' && hasCandidateSoundMarker(resolved.text)) {
    // A reply cannot supply its own candidate IDs. Inspect using the user's request.
    return { ...(resolved.replyLanguage && { replyLanguage: resolved.replyLanguage }), kind: 'inspect', question: userContent.trim().slice(0, 500), includeSoundCandidates: true };
  }
  return readings.length ? { ...resolved, readings } : resolved;
}

export async function answerWithSessionResult(
  llm: LLMCaller,
  history: ChatMsg[],
  userContent: string,
  result: unknown,
  signal?: AbortSignal,
  voice?: RouterVoice,
  onTextDelta?: (delta: string) => void,
  locale: PromptLanguage = 'en',
  replyLanguage: string = locale,
): Promise<string> {
  signal?.throwIfAborted();
  const deadline = routerDeadline(llm, signal);
  try {
    const response = await llm.chatWithTools([
      { role: 'system', content: withVoice(ROUTER_RESULT_PROMPT[locale], voice, locale) },
      ...history,
      { role: 'user', content: JSON.stringify({ message: userContent, sessionResult: result, replyLanguage }) },
    ], [], onTextDelta && (delta => {
      if (!deadline.aborted) onTextDelta(delta);
    }), undefined, deadline, false);
    signal?.throwIfAborted();
    if (deadline.aborted) throw new Error('Router answer timed out');
    const text = response.content?.trim();
    if (!text || response.toolCalls.length) throw new InvalidRouterResponse('Expected a final answer');
    return text;
  } catch (error) {
    signal?.throwIfAborted();
    if (deadline.aborted) throw new Error('Router answer timed out');
    throw error;
  }
}
