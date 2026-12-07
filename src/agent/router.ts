import { ROUTER_PROMPT, ROUTER_RESULT_PROMPT } from '../prompts/router';
import { hasCandidateSoundMarker, isValidCandidateSoundId } from '../lib/conversation-sounds';
import { getRetryDelayMs, isRetryableRequestError, waitForRetryDelay } from '../lib/errors';
import type { ChatMsg, LLMCaller } from './loop';
import type { describeEditTargets } from './score-layout';

export interface TurnRef {
  sessionId: string;
  messageId: string;
  turnId: string;
}

export interface SessionVersion {
  code: string;
  revisionId?: string;
}

export type RouterDecision =
  | { kind: 'reply'; text: string }
  | { kind: 'inspect'; question: string; includeSoundCandidates?: boolean }
  | { kind: 'execute'; task: SessionTask };

export type SessionDepth = 'light' | 'full';

export interface SessionTask {
  instruction: string;
  needsSynthesis: boolean;
  /** Whether the brief invents musical material; 'light' work, whose notes are given or kept, writes without a thinking pass. */
  depth: SessionDepth;
  /** A catalog variant explicitly adopted from a prior reply. */
  sampleCandidateId?: string;
}

interface RouterContext {
  hasCode: boolean;
  hasHumming: boolean;
  lastReceipt?: string;
  editTargets?: ReturnType<typeof describeEditTargets>;
  entryPoint?: string;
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
      name: 'executeSession',
      description: 'Hand a concrete music task to the Session Agent, which decides how to change the code.',
      parameters: {
        type: 'object',
        properties: {
          instruction: { type: 'string', description: 'Resolved implementation brief: the musical outcome, what must stay as it is, and for a stepwise step, the step (sketch, development or finish) and what it develops (a role, or a stretch of form).' },
          needsSynthesis: { type: 'boolean', description: 'True when the execution result needs additional synthesis to answer the user.' },
          sampleCandidateId: { type: 'string', description: 'Exact variant ID from an earlier {label@sample:ID} in this conversation, when the user has chosen it.' },
          depth: {
            type: 'string',
            enum: ['light', 'full'],
            description: 'Whether the work invents musical material. light: the notes are given or kept (a familiar or hummed tune; a change of sound, tempo or mix; an edit that keeps the existing material). full: the work invents a melody, theme, harmony or form, at any length (an original piece, an accompaniment, a stepwise sketch, a style change, an extension of the form).',
          },
        },
        required: ['instruction', 'needsSynthesis', 'depth'],
        additionalProperties: false,
      },
    },
  },
];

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
  if (name === 'inspectSession'
    && Object.keys(properties).every(key => key === 'question' || key === 'includeSoundCandidates')
    && (properties.includeSoundCandidates === undefined || typeof properties.includeSoundCandidates === 'boolean')
    && typeof properties.question === 'string' && properties.question.trim()) {
    return { kind: 'inspect', question: properties.question.trim(),
      ...(properties.includeSoundCandidates && { includeSoundCandidates: true }) };
  }
  if (name === 'executeSession'
    && Object.keys(properties).every(key => ['instruction', 'needsSynthesis', 'depth', 'sampleCandidateId'].includes(key))
    && typeof properties.instruction === 'string' && properties.instruction.trim()
    && typeof properties.needsSynthesis === 'boolean'
    && (properties.depth === undefined || properties.depth === 'light' || properties.depth === 'full')
    && (properties.sampleCandidateId === undefined || typeof properties.sampleCandidateId === 'string' && isValidCandidateSoundId(properties.sampleCandidateId))) {
    return { kind: 'execute', task: {
      instruction: properties.instruction.trim(),
      needsSynthesis: properties.needsSynthesis,
      // A missing depth keeps the thorough path.
      depth: properties.depth === 'light' ? 'light' : 'full',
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
      const response = await llm.chatWithTools(messages, tools, undefined, undefined, requestSignal, false);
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

export function withVoice(instructions: string, voice?: RouterVoice): string {
  if (!voice) return instructions;
  return `${instructions}

Use the selected persona for user-facing tone. Follow the instructions above.
${JSON.stringify({ name: voice.name, prompt: voice.prompt })}`;
}

// Sent back when Router answers a picked option in words. Answering in words is
// right for an option that is a question; for a music change it leaves the user
// confirming a choice they already made, and nothing gets written.
const SELECTED_OPTION_CHECK = 'The user picked this option from the ones offered earlier; they have already chosen it, '
  + 'so asking them to confirm it again repeats the question. If it adds, extends or changes music, call executeSession now. '
  + 'If the option is itself a question or discussion, give your answer again.';

export async function routeConversation(
  llm: LLMCaller,
  history: ChatMsg[],
  userContent: string,
  sessionContext: RouterContext,
  options: { signal?: AbortSignal; onRetry?: () => void } = {},
): Promise<RouterDecision> {
  const messages: ChatMsg[] = [
    { role: 'system', content: ROUTER_PROMPT },
    ...history,
    { role: 'user', content: JSON.stringify({ session: sessionContext, message: userContent }) },
  ];
  // With no score there are no composition facts to inspect, so narrow
  // inspectSession to sound-candidate auditions instead of hiding it.
  const tools = sessionContext.hasCode ? ROUTER_TOOLS : EMPTY_SCORE_ROUTER_TOOLS;
  const decision = await requestRouter(llm, messages, tools, decisionFrom, options.signal, options.onRetry);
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
  return resolved;
}

export async function answerWithSessionResult(
  llm: LLMCaller,
  history: ChatMsg[],
  userContent: string,
  result: unknown,
  signal?: AbortSignal,
  voice?: RouterVoice,
  onTextDelta?: (delta: string) => void,
): Promise<string> {
  signal?.throwIfAborted();
  const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const response = await llm.chatWithTools([
      { role: 'system', content: withVoice(ROUTER_RESULT_PROMPT, voice) },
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
