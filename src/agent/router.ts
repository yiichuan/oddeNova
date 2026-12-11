import { ROUTER_PROMPT, ROUTER_RESULT_PROMPT } from '../prompts/router';
import type { PromptLanguage } from '../prompts/modules/types';
import { hasCandidateSoundMarker, isValidCandidateSoundId } from '../lib/conversation-sounds';
import { getRetryDelayMs, isRetryableRequestError, waitForRetryDelay } from '../lib/errors';
import type { ChatMsg, LLMCaller } from './loop';
import type { describeEditTargets } from './score-layout';
import type { PieceIntent } from './piece-form';
import type { ScoreSource } from './score-source';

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

export type RouterDecision =
  | { kind: 'reply'; text: string }
  | { kind: 'inspect'; question: string; includeSoundCandidates?: boolean }
  | { kind: 'execute'; task: SessionTask };

export interface SessionTask {
  instruction: string;
  needsSynthesis: boolean;
  /** A catalog variant explicitly adopted from a prior reply. */
  sampleCandidateId?: string;
}

interface RouterContext {
  hasCode: boolean;
  hasHumming: boolean;
  lastReceipt?: string;
  editTargets?: ReturnType<typeof describeEditTargets>;
  entryPoint?: string;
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

const ROUTER_TOOLS: Parameters<LLMCaller['chatWithTools']>[1] = [
  {
    type: 'function',
    function: {
      name: 'inspectSession',
      description: 'Read composition facts or request playable catalog candidates for the user to compare.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          includeSoundCandidates: { type: 'boolean', description: 'Include playable catalog candidates when the user asks to compare sounds.' },
        },
        required: ['question'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reply',
      description: 'Answer the user in words. The score stays as it is.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The reply to the user.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'executeSession',
      description: 'Hand a concrete music task to the Session Agent, which decides how to change the code.',
      parameters: {
        type: 'object',
        properties: {
          instruction: { type: 'string', description: 'Resolved implementation brief: the musical outcome, what must stay as it is, and for a stepwise step, the step (sketch, development or finish) and what it develops (a role, or a stretch of form).' },
          needsSynthesis: { type: 'boolean', description: 'True when the execution result needs additional synthesis to answer the user.' },
          sampleCandidateId: { type: 'string', description: 'Exact variant ID from an earlier {label@sample:ID} in this conversation, when the user has chosen it.' },
        },
        required: ['instruction', 'needsSynthesis'],
        additionalProperties: false,
      },
    },
  },
];

const BAR = { type: 'integer', minimum: 1, description: 'Bar number, counted from 1.' };
const LAYERS = { type: 'array', items: { type: 'string' }, description: 'Layer names to read; all layers when left out.' };

/** Read-only queries of the current piece; Router reads before it answers or briefs. */
const PIECE_TOOLS: Parameters<LLMCaller['chatWithTools']>[1] = [
  {
    type: 'function',
    function: {
      name: 'pieceOverview',
      description: 'Read the current piece: tempo, seconds per bar, number of bars and length; each layer\'s sound, range and the bars where it sounds; the sections planned when it was composed, with their bars and times; the lead voice and motif.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pieceContour',
      description: 'Read how the piece develops bar by bar (a few bars per row over long stretches): time, the layers sounding, onsets, range and loudness. Shows where the music builds, peaks, thins out, and where a layer enters or leaves.',
      parameters: { type: 'object', properties: { from: BAR, to: BAR, layers: LAYERS }, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pieceNotes',
      description: 'Read the notes and hits of up to 16 bars, beat by beat, with their time.',
      parameters: { type: 'object', properties: { from: BAR, to: BAR, layers: LAYERS }, required: ['from'], additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pieceTime',
      description: 'Convert bars to times and times to bars.',
      parameters: {
        type: 'object',
        properties: {
          bars: { type: 'array', items: BAR },
          times: { type: 'array', items: { type: 'string' }, description: 'Times as m:ss or seconds.' },
        },
        additionalProperties: false,
      },
    },
  },
];

/** Looks things up on the web; offered only when the provider can search. */
const WEB_SEARCH_TOOL: Parameters<LLMCaller['chatWithTools']>[1][number] = {
  type: 'function',
  function: {
    name: 'webSearch',
    description: 'Search the web and get a sourced answer: facts about songs, artists, albums, genres, instruments, music history, events, or anything else outside this session.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The question to look up, self-contained, in the language most likely to find good sources.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
};

/** Opens one web page; offered whenever pages can be read. */
const WEB_PAGE_TOOL: Parameters<LLMCaller['chatWithTools']>[1][number] = {
  type: 'function',
  function: {
    name: 'readWebPage',
    description: 'Open a web page and read it: its text, any notation written as text, and the images on it that are pages of a score, picked by looking at them.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The page address, http(s), exactly as given or found.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
};

/** Looks at images the user attached; offered only when the conversation has some. */
const IMAGE_TOOL: Parameters<LLMCaller['chatWithTools']>[1][number] = {
  type: 'function',
  function: {
    name: 'readImage',
    description: 'Have a vision model look at images the user attached (listed in session.images) and report what it sees for a focus.',
    parameters: {
      type: 'object',
      properties: {
        focus: { type: 'string', description: 'What to look for or read out, self-contained: e.g. "transcribe the score exactly, bar by bar" or "describe the mood, colours and setting".' },
        images: { type: 'array', items: { type: 'integer' }, description: 'Numbers from session.images; omit to read the images attached to this message.' },
      },
      required: ['focus'],
      additionalProperties: false,
    },
  },
};

/** Reads attached images for a focus; `images` are numbers from the Router context. */
export type ImageReader = (focus: string, images?: number[]) => Promise<string>;

/** Reads hummed takes the user recorded; offered only when the conversation has some. */
const HUMMING_TOOL: Parameters<LLMCaller['chatWithTools']>[1][number] = {
  type: 'function',
  function: {
    name: 'readHumming',
    description: 'Transcribe hummed takes the user recorded (listed in session.hummingTakes): the notes with their timing and rests, estimated tempo and meter, and a description of the melody style.',
    parameters: {
      type: 'object',
      properties: {
        takes: { type: 'array', items: { type: 'integer' }, description: 'Numbers from session.hummingTakes; omit to read the takes attached to this message.' },
      },
      additionalProperties: false,
    },
  },
};

/** Reads hummed takes; `takes` are numbers from the Router context. */
export type HummingReader = (takes?: number[]) => Promise<string>;

const READ_TOOL_NAMES = new Set([...PIECE_TOOLS, WEB_SEARCH_TOOL, WEB_PAGE_TOOL, IMAGE_TOOL, HUMMING_TOOL].map(tool => tool.function.name));

/** One read of the piece Router made before deciding, with its result. */
export interface PieceReading {
  tool: string;
  args: Record<string, unknown>;
  result: string;
}

/** Reads one view of the current piece. */
export type PieceReader = (tool: string, args: Record<string, unknown>) => Promise<string>;

/** Reads Router may make in one turn before it must answer or delegate. */
const MAX_READS = 6;

// Sent back for a read asked for after the reads of this turn ran out, so the
// model can still answer or delegate instead of the turn failing.
const NO_READS_LEFT = 'No reads are left in this turn. Call reply, executeSession or inspectSession with what you have read.';

const EMPTY_SCORE_INSPECT_TOOL: Parameters<LLMCaller['chatWithTools']>[1][number] = {
  type: 'function',
  function: {
    name: 'inspectSession',
    description: 'Request playable catalog sound candidates for the user to audition and compare. No score exists yet, so use this only with includeSoundCandidates: true when the user asks to hear or compare sounds.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        includeSoundCandidates: { type: 'boolean', description: 'Must be true on an empty score to request playable catalog sound candidates.' },
      },
      required: ['question', 'includeSoundCandidates'],
      additionalProperties: false,
    },
  },
};

const EMPTY_SCORE_ROUTER_TOOLS: Parameters<LLMCaller['chatWithTools']>[1] = [
  EMPTY_SCORE_INSPECT_TOOL,
  ...ROUTER_TOOLS.filter(tool => tool.function.name !== 'inspectSession'),
];

class InvalidRouterResponse extends Error {}

function decisionFrom(response: RouterResponse): RouterDecision {
  const text = response.content?.trim();
  // Plain text comes only from providers that cannot be required to call a tool (Kimi, GLM).
  if (response.toolCalls.length === 0 && text) return { kind: 'reply', text };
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
  const properties = args as Record<string, unknown>;
  if (name === 'reply'
    && Object.keys(properties).every(key => key === 'text')
    && typeof properties.text === 'string' && properties.text.trim()) {
    return { kind: 'reply', text: properties.text.trim() };
  }
  if (name === 'inspectSession'
    && Object.keys(properties).every(key => key === 'question' || key === 'includeSoundCandidates')
    && (properties.includeSoundCandidates === undefined || typeof properties.includeSoundCandidates === 'boolean')
    && typeof properties.question === 'string' && properties.question.trim()) {
    return { kind: 'inspect', question: properties.question.trim(),
      ...(properties.includeSoundCandidates && { includeSoundCandidates: true }) };
  }
  // depth was a former executeSession field; a call that still sends it is accepted and the field ignored.
  if (name === 'executeSession'
    && Object.keys(properties).every(key => ['instruction', 'needsSynthesis', 'sampleCandidateId', 'depth'].includes(key))
    && typeof properties.instruction === 'string' && properties.instruction.trim()
    && typeof properties.needsSynthesis === 'boolean'
    && (properties.sampleCandidateId === undefined || typeof properties.sampleCandidateId === 'string' && isValidCandidateSoundId(properties.sampleCandidateId))) {
    return { kind: 'execute', task: {
      instruction: properties.instruction.trim(),
      needsSynthesis: properties.needsSynthesis,
      ...(properties.sampleCandidateId && { sampleCandidateId: properties.sampleCandidateId }),
    } };
  }
  throw new InvalidRouterResponse('Invalid delegation');
}

const REQUEST_TIMEOUT_MS = 25_000;

async function requestRouter<T>(
  llm: LLMCaller,
  messages: ChatMsg[],
  tools: typeof ROUTER_TOOLS,
  parse: (response: RouterResponse) => T,
  signal?: AbortSignal,
  onRetry?: () => void,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      const response = await llm.chatWithTools(messages, tools, undefined, undefined, requestSignal, false, undefined, undefined, 'required');
      requestSignal.throwIfAborted();
      return parse(response);
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt > 0 || !(deadline.aborted || error instanceof InvalidRouterResponse || isRetryableRequestError(error, signal))) {
        if (deadline.aborted) throw new Error('Router request timed out');
        throw error;
      }
      onRetry?.();
      await waitForRetryDelay(getRetryDelayMs(1), signal);
    }
  }
}

export type RouterVoice = { name: string; prompt?: string };

const VOICE_NOTE: Record<PromptLanguage, string> = {
  zh: '面向用户的语气使用所选人格。遵循上面的说明。',
  en: 'Use the selected persona for user-facing tone. Follow the instructions above.',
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
const SELECTED_OPTION_CHECK = 'The user picked this option from the ones offered earlier; they have already chosen it, '
  + 'so asking them to confirm it again repeats the question. If it adds, extends or changes music, call executeSession now. '
  + 'If the option is itself a question or discussion, give your answer again.';

type RouterStep = { kind: 'read'; response: RouterResponse } | { kind: 'decide'; decision: RouterDecision };

function stepFrom(response: RouterResponse): RouterStep {
  if (response.toolCalls.length && response.toolCalls.every(call => READ_TOOL_NAMES.has(call.name))) return { kind: 'read', response };
  return { kind: 'decide', decision: decisionFrom(response) };
}

async function readAll(response: RouterResponse, read: PieceReader | undefined): Promise<{ messages: ChatMsg[]; readings: PieceReading[] }> {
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
  options: {
    signal?: AbortSignal;
    onRetry?: () => void;
    readPiece?: PieceReader;
    /** Web search; its tool is offered only when this is given. Returns the tool result text. */
    searchWeb?: (query: string) => Promise<string>;
    /** Reads one web page; its tool is offered only when this is given. Returns the tool result text. */
    readWebPage?: (url: string) => Promise<string>;
    /** Looks at attached images; its tool is offered only when this is given and the context lists images. */
    readImage?: ImageReader;
    /** Reads hummed takes; its tool is offered only when this is given and the context lists takes. */
    readHumming?: HummingReader;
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
  const tools = sessionContext.hasCode ? ROUTER_TOOLS : EMPTY_SCORE_ROUTER_TOOLS;
  const canReadPiece = sessionContext.hasCode && Boolean(options.readPiece);
  const canReadImage = Boolean(options.readImage && sessionContext.images?.length);
  const canReadHumming = Boolean(options.readHumming && sessionContext.hummingTakes?.length);
  const reading = [
    ...tools,
    ...(canReadPiece ? PIECE_TOOLS : []),
    ...(options.searchWeb ? [WEB_SEARCH_TOOL] : []),
    ...(options.readWebPage ? [WEB_PAGE_TOOL] : []),
    ...(canReadImage ? [IMAGE_TOOL] : []),
    ...(canReadHumming ? [HUMMING_TOOL] : []),
  ];
  const read: PieceReader = async (tool, args) => {
    if (tool === WEB_PAGE_TOOL.function.name) {
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      if (!/^https?:\/\//i.test(url) || !options.readWebPage) throw new Error('readWebPage needs an http(s) url');
      return options.readWebPage(url);
    }
    if (tool === IMAGE_TOOL.function.name) {
      const focus = typeof args.focus === 'string' ? args.focus.trim() : '';
      if (!focus || !canReadImage) throw new Error('readImage needs a focus');
      const numbers = Array.isArray(args.images)
        ? args.images.filter((n): n is number => Number.isInteger(n))
        : undefined;
      return options.readImage!(focus, numbers?.length ? numbers : undefined);
    }
    if (tool === HUMMING_TOOL.function.name) {
      if (!canReadHumming) throw new Error('This conversation has no hummed takes');
      const numbers = Array.isArray(args.takes)
        ? args.takes.filter((n): n is number => Number.isInteger(n))
        : undefined;
      return options.readHumming!(numbers?.length ? numbers : undefined);
    }
    if (tool === WEB_SEARCH_TOOL.function.name) {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query || !options.searchWeb) throw new Error('webSearch needs a query');
      return options.searchWeb(query);
    }
    if (!canReadPiece) throw new Error(`Unknown read ${tool}`);
    return options.readPiece!(tool, args);
  };
  const readings: PieceReading[] = [];
  let decision: RouterDecision | undefined;
  // One read asked for past the budget is answered with NO_READS_LEFT; a second fails the turn.
  let refusedRead = false;
  while (!decision) {
    const canRead = reading.length > tools.length && readings.length < MAX_READS;
    const step = await requestRouter(llm, messages, canRead ? reading : tools,
      canRead || !refusedRead ? stepFrom : response => ({ kind: 'decide' as const, decision: decisionFrom(response) }),
      options.signal, options.onRetry);
    if (step.kind === 'decide') {
      decision = step.decision;
      break;
    }
    if (!canRead) refusedRead = true;
    const done = await readAll(step.response, canRead ? read : undefined);
    messages.push(...done.messages);
    readings.push(...done.readings);
  }
  const resolved = decision.kind === 'reply' && sessionContext.entryPoint === 'suggestion'
    ? await requestRouter(llm, [
      ...messages,
      { role: 'assistant', content: decision.text },
      { role: 'user', content: SELECTED_OPTION_CHECK },
    ], tools, decisionFrom, options.signal, options.onRetry)
    : decision;
  if (resolved.kind === 'reply' && hasCandidateSoundMarker(resolved.text)) {
    // A reply cannot supply its own candidate IDs. Inspect using the user's request.
    return { kind: 'inspect', question: userContent.trim().slice(0, 500), includeSoundCandidates: true };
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
): Promise<string> {
  signal?.throwIfAborted();
  const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const response = await llm.chatWithTools([
      { role: 'system', content: withVoice(ROUTER_RESULT_PROMPT[locale], voice, locale) },
      ...history,
      { role: 'user', content: JSON.stringify({ message: userContent, sessionResult: result }) },
    ], [], onTextDelta && (delta => {
      if (!requestSignal.aborted) onTextDelta(delta);
    }), undefined, requestSignal, false);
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
