import type { ImageAttachment } from '../lib/image-attachments';
import { PIECE_READ_TOOLS, pieceFacts, readPiece, type PieceFacts, type PieceReadTool } from '../agent/piece-query';
import { getStrudelLoopCycles } from '../lib/strudel-timing';
import { describeImages, prepareUserText } from './image-understanding';
import { openAIUsage, anthropicUsage, withoutCacheHints } from './llm-usage';
import { createSampleRetriever } from '../agent/sample-retriever';
import { getAccessToken } from './auth-service';
import { mergeReasoningDetails, type ReasoningDetail } from './reasoning-details';
import { answerWithSessionResult, routeConversation, type PieceReading, type RouterDecision, type RouterHummingTake, type RouterImage, type SessionVersion, type TurnRef } from '../agent/router';
import { traceModel, type AgentTraceSink } from '../lib/agent-trace';
import { describeEditTargets } from '../agent/score-layout';
import { createRouterProgress, waitForProgress } from '../agent/router-progress';
import { ROUTER_STREAM_BATCH_MS, ROUTER_STREAM_LINE_REVEAL_MS, type RouterStage } from '../agent/progress';
import { SESSION_EXECUTION_PROMPT } from '../prompts/session-execution';
import { inspectSession, inspectSoundCandidates } from '../agent/session-inspection';
import { buildHummingTakeReport, HUMMING_BRIEF_GUIDANCE, summarizeHumming, summarizeHummingTake } from '../lib/humming-context';
import { hummingTakes } from '../lib/humming-transfer';
import { readHummingTake } from './humming-reader';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { isTranscribedHumming, type HummingAttachment, type TranscribedHumming } from '../types/humming';
import { buildSystemPrompt, resolvePersonaBlock } from '../prompts/build-system-prompt';
import { PLAN_SHAPE } from '../prompts/active';
import {
  runAgentLoop,
  type ChatMsg,
  type ConversationTurn,
  type LLMCaller,
  type ProgressEvent,
  type RunAgentResult,
  type ServedBy,
  type ThinkingBlock,
  type ThinkingLevel,
} from '../agent/loop';
import {
  getOpenAIToolSchemas,
} from '../agent/tools';
import { getActiveModelConfig, getSelectedThinkingLevel } from './llm-config';
import { readScoreImage, readScorePage, readScorePages } from './score-reader';
import type { ScorePage } from '../../shared/score-reader';
import { earlierWebResearch } from '../lib/web-research';
import type { ScoreSource } from '../agent/score-source';
import { earlierImageReadings, type ImageReading } from '../lib/image-readings';
import { createDeepSeekWebSearcher, supportsWebSearch, type WebSearchResult } from './web-search';
import {
  isAnthropicAdaptiveModel,
  resolveAnthropicThinkingParam,
  resolveOpenAIClassificationParams,
  resolveOpenAIThinkingParams,
} from './thinking-params';
import {
  isDemoMode,
  resolveDemoScenario,
  getActiveDemoSet,
  getDemoMoodInstruction,
  getDemoMoodScenario,
  getDemoPrefill,
  getDemoPrefillScenario,
} from '../demo/demo-config';
import { createDemoLLMCaller, createDemoMoodLLMCaller } from '../demo/demo-llm';
import { getActivePersonaSync } from '../lib/persona-storage';
import { isZh } from '../lib/i18n';
import { describeJianpuReading, readJianpuText } from '../lib/jianpu-text';
import { INTENT_CLASSIFIER_PROMPT } from '../prompts/intent-classifier';
import { appendNextSteps, parseNextSteps, visibleReplyText } from './suggestions';
import {
  type CandidateSound,
  aliasHistoryCandidateSounds,
  aliasSoundCandidates,
  findCandidateSound,
  formatScoreVoiceSound,
  keepCandidateSoundMarkers,
} from '../lib/conversation-sounds';

// ===========================================================================
// Dual-provider client management.
//
// - provider='anthropic' → uses @anthropic-ai/sdk (native Anthropic Messages protocol)
//   tool-calling behaviour is more reliable; original implementation retained.
// - provider='openai' / 'openai-compat' → uses openai SDK (OpenAI Chat Completions protocol)
//   supports OpenAI, DeepSeek, Tongyi Qianwen and other compatible endpoints.
//
// Model/credential configuration is centralised in ./llm-config.ts.
// ===========================================================================

let anthropicClient: Anthropic | null = null;
let openaiClient: OpenAI | null = null;
const AGENT_MAX_TOKENS = 131072;

// Synchronous Messages API output caps (platform.claude.com/docs/en/models/overview):
// fable-5-1 / opus-5* / opus-4-8 support 128k; sonnet-4-6 and haiku-4-5 cap at 64k.
const ANTHROPIC_OUTPUT_LIMITS: Array<{ prefix: string; max: number }> = [
  { prefix: 'claude-haiku-4-5', max: 64000 },
  { prefix: 'claude-sonnet-4-6', max: 64000 },
];

function anthropicMaxOutputTokens(model: string): number {
  for (const { prefix, max } of ANTHROPIC_OUTPUT_LIMITS) {
    if (model.startsWith(prefix)) return max;
  }
  return AGENT_MAX_TOKENS;
}

function getAnthropicClient(): Anthropic {
  if (!anthropicClient) {
    const cfg = getActiveModelConfig();
    anthropicClient = new Anthropic({
      apiKey: cfg.apiKey,
      baseURL: cfg.baseURL,
      dangerouslyAllowBrowser: true,
      // Some OpenAI-compat proxies only read `Authorization: Bearer`. Adding
      // it as a default header is a no-op for a real Anthropic endpoint
      // (which ignores the Authorization header in favour of `x-api-key`),
      // but it lets the same proxy URL work for both protocols.
      defaultHeaders: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'anthropic-beta': 'interleaved-thinking-2025-05-14',
      },
    });
  }
  return anthropicClient;
}

function getOpenAIClient(): OpenAI {
  if (!openaiClient) {
    const cfg = getActiveModelConfig();
    openaiClient = new OpenAI({
      apiKey: cfg.apiKey,
      baseURL: cfg.baseURL || undefined,
      dangerouslyAllowBrowser: true,
    });
  }
  return openaiClient;
}

/** Clear the client singletons; they will be rebuilt with the latest config on the next call. */
export function resetClient(): void {
  anthropicClient = null;
  openaiClient = null;
}

function getModel(): string {
  return getActiveModelConfig().model;
}

function isOpenAIProvider(): boolean {
  return getActiveModelConfig().protocol === 'openai';
}

// ---------------------------------------------------------------------------
// chatOnce — single-turn, no tool calls. Shared by improviseLLM and suggestions.ts;
// automatically routes to the appropriate SDK based on the current provider.
// ---------------------------------------------------------------------------

export async function chatOnce(
  system: string,
  userContent: string,
  opts: { temperature?: number; maxTokens?: number; thinking?: 'disabled' } = {}
): Promise<string> {
  const { temperature = 0.8, maxTokens = 200 } = opts;

  if (isOpenAIProvider()) {
    const cfg = getActiveModelConfig();
    const oai = getOpenAIClient();
    const resp = await oai.chat.completions.create({
      model: getModel(),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userContent },
      ],
      // Kimi fixes temperature server-side when thinking is on, and OpenAI's
      // GPT-5 reasoning models reject caller-set temperature entirely.
      ...(cfg.provider === 'kimi' || cfg.provider === 'openai' ? {} : { temperature }),
      // GPT-5 reasoning models dropped max_tokens in favour of
      // max_completion_tokens; DeepSeek/Kimi/GLM still take max_tokens.
      ...(cfg.provider === 'openai'
        ? { max_completion_tokens: maxTokens }
        : { max_tokens: maxTokens }),
      // DeepSeek V4 defaults to thinking enabled. For title generation, make
      // the disabled state explicit; `reasoning_effort` is intentionally omitted.
      ...(opts.thinking === 'disabled' && (cfg.provider === 'deepseek' || cfg.provider === 'official')
        ? { thinking: { type: 'disabled' } }
        : {}),
    } as OpenAI.ChatCompletionCreateParamsNonStreaming);
    return resp.choices[0]?.message?.content ?? '';
  } else {
    const anthropic = getAnthropicClient();
    const model = getModel();
    const resp = await anthropic.messages.create({
      model,
      system,
      messages: [{ role: 'user', content: userContent }],
      // Adaptive-thinking models reject a caller-set temperature.
      ...(!isAnthropicAdaptiveModel(model) ? { temperature } : {}),
      max_tokens: Math.min(maxTokens, anthropicMaxOutputTokens(model)),
    });
    return resp.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }
}

// ---------------------------------------------------------------------------
// Helpers for Anthropic path: collapse content blocks, convert chat history.
// ---------------------------------------------------------------------------

interface ConvertedHistory {
  system: string;
  messages: Anthropic.MessageParam[];
}

// ChatMsg[] → Anthropic (system, messages). The agent loop keeps its history
// in OpenAI shape (separate `tool` role, `tool_calls` array on assistant).
// Anthropic expects:
//   - `system` as a top-level string (NOT a message)
//   - only `user` / `assistant` roles
//   - tool calls appear as `tool_use` content blocks on the assistant turn
//   - tool results appear as `tool_result` blocks on a user turn, and
//     multiple consecutive tool replies MUST collapse into ONE user message.
function convertChatHistory(msgs: ChatMsg[]): ConvertedHistory {
  let system = '';
  const out: Anthropic.MessageParam[] = [];

  for (const msg of msgs) {
    const content = typeof msg.content === 'string' ? msg.content : '';

    if (msg.role === 'system') {
      system = system ? `${system}\n\n${content}` : content;
      continue;
    }

    if (msg.role === 'user') {
      out.push({ role: 'user', content: Array.isArray(msg.content) ? msg.content.map(block => block.type === 'text' ? block : { type: 'image' as const, source: { type: 'url' as const, url: block.image_url.url } }) : msg.cachePrefix ? [{type:'text',text:content,cache_control:{type:'ephemeral'}}] : content });
      continue;
    }

    if (msg.role === 'assistant') {
      const blocks: Anthropic.ContentBlockParam[] = [];
      // Anthropic requires thinking blocks to appear before text/tool_use blocks.
      if (msg.thinking_blocks && msg.thinking_blocks.length > 0) {
        for (const tb of msg.thinking_blocks) {
          blocks.push({
            type: 'thinking',
            thinking: tb.thinking,
            signature: tb.signature,
          } as Anthropic.ContentBlockParam);
        }
      }
      if (content.trim()) {
        blocks.push({ type: 'text', text: content });
      }
      if (msg.tool_calls && msg.tool_calls.length > 0) {
        for (const tc of msg.tool_calls) {
          let input: Record<string, unknown> = {};
          try {
            const parsed = JSON.parse(tc.function.arguments || '{}');
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              input = parsed as Record<string, unknown>;
            }
          } catch {
            /* keep input = {} */
          }
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.function.name,
            input,
          });
        }
      }
      if (blocks.length === 0) {
        continue;
      }
      out.push({ role: 'assistant', content: blocks });
      continue;
    }

    if (msg.role === 'tool') {
      const block: Anthropic.ToolResultBlockParam = {
        type: 'tool_result',
        tool_use_id: msg.tool_call_id || '',
        content,
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        (prev.content as Anthropic.ContentBlockParam[]).push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
      continue;
    }
  }

  return { system, messages: out };
}

// OpenAI tool schemas → Anthropic tool schemas.
function convertTools(
  oaiTools: ReturnType<typeof getOpenAIToolSchemas>
): Anthropic.Tool[] {
  return oaiTools.map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters as Anthropic.Tool.InputSchema,
  }));
}

/**
 * The part a call plays, sent to the official proxy (?role=session), which picks
 * the model for it (server/official-model-route.ts). Other providers ignore it.
 */
export type CallerRole = 'router' | 'session' | 'samples' | 'intent' | 'humming';

/**
 * Per-request options for the official proxy: the role, and the signed-in
 * user's token, which a role routed to OpenRouter requires.
 */
async function officialRequestOptions(role: CallerRole | undefined): Promise<{ query?: Record<string, string>; headers?: Record<string, string> }> {
  if (getActiveModelConfig().provider !== 'official') return {};
  const token = await getAccessToken().catch(() => null);
  return {
    ...(role && { query: { role } }),
    ...(token && { headers: { Authorization: `Bearer ${token}` } }),
  };
}

export function getActiveLLMCaller(options?: { disableDeepSeekThinking?: boolean; role?: CallerRole }): LLMCaller {
  return isOpenAIProvider() ? createOpenAILLMCaller(options) : anthropicLLMCaller;
}

// ===========================================================================
// LLMCaller implementation — Anthropic path (original logic)
// ===========================================================================

const anthropicLLMCaller: LLMCaller = {
  async chatWithTools(messages: ChatMsg[], tools, onTextDelta, onReasoningDelta, signal, enableThinking = true, thinkingLevel: ThinkingLevel = 'medium', onToolArguments) {
    const anthropic = getAnthropicClient();
    const model = getModel();
    const { system, messages: amsgs } = convertChatHistory(messages);

    const stream = anthropic.messages.stream({
      model,
      system,
      messages: amsgs,
      ...(tools.length > 0 ? { tools: convertTools(tools) } : {}),
      // Adaptive-thinking models reject a caller-set temperature.
      ...(!isAnthropicAdaptiveModel(model) ? { temperature: 1 } : {}),
      max_tokens: anthropicMaxOutputTokens(model),
      // Omit `thinking` entirely when disabled so no reasoning tokens are generated.
      ...(enableThinking ? resolveAnthropicThinkingParam(model, thinkingLevel) : {}),
    // Type assertion needed: SDK types don't yet include `thinking` in the
    // stream params, but it works at runtime when the beta header is set.
    } as Parameters<typeof anthropic.messages.stream>[0], { signal });

    if (onTextDelta) {
      stream.on('text', (delta) => {
        onTextDelta(delta);
      });
    }

    stream.on('thinking', (delta) => onReasoningDelta?.(delta));
    if (onToolArguments) {
      const toolInputs = new Map<number, { name: string; args: string }>();
      stream.on('streamEvent', event => {
        if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
          toolInputs.set(event.index, { name: event.content_block.name, args: '' });
        } else if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta') {
          const input = toolInputs.get(event.index);
          if (!input) return;
          input.args += event.delta.partial_json;
          onToolArguments(input.name, input.args);
        }
      });
    }

    const response = await stream.finalMessage();

    let text = '';
    const toolCalls: { id: string; name: string; arguments: string }[] = [];
    const thinkingBlocks: ThinkingBlock[] = [];
    for (const block of response.content) {
      if (block.type === 'text') {
        text += block.text;
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        });
      } else if (block.type === 'thinking') {
        thinkingBlocks.push({
          type: 'thinking',
          thinking: block.thinking,
          signature: block.signature,
        });
      }
    }

    return {
      content: text.trim() ? text : null,
      ...(thinkingBlocks.length > 0 ? { thinking_blocks: thinkingBlocks } : {}),
      toolCalls,
      usage: {
        ...anthropicUsage(response.usage),
      },
      ...(response.model && { servedBy: { model: response.model } }),
    };
  },
};

// ===========================================================================
// LLMCaller implementation — OpenAI / OpenAI-compat path
// ===========================================================================

function createOpenAILLMCaller({ disableDeepSeekThinking = false, role }: { disableDeepSeekThinking?: boolean; role?: CallerRole } = {}): LLMCaller {
  return {
    async chatWithTools(messages: ChatMsg[], tools, onTextDelta, onReasoningDelta, signal, enableThinking = true, thinkingLevel: ThinkingLevel = 'medium', onToolArguments) {
      const oai = getOpenAIClient();
      const cfg = getActiveModelConfig();
      // OpenAI's GPT-5 reasoning models and Kimi's thinking models fix
      // temperature server-side; sending one gets the request rejected.
      const fixedTemperature = cfg.provider === 'openai' || cfg.provider === 'kimi';
      // DeepSeek defaults to thinking when the request omits this field.
      // DeepSeek thinks unless told otherwise, so a call without thinking says so explicitly.
      const thinkingParams = (disableDeepSeekThinking || !enableThinking) && (cfg.provider === 'deepseek' || cfg.provider === 'official')
        ? { thinking: { type: 'disabled' } }
        : enableThinking
          ? resolveOpenAIThinkingParams(cfg.provider, cfg.model, thinkingLevel)
          : resolveOpenAIClassificationParams(cfg.provider, cfg.model);

      const stream = await oai.chat.completions.create({
        model: getModel(),
        // ChatMsg is already in OpenAI format, can be passed directly
        messages: (thinkingParams as { thinking?: { type?: string } }).thinking?.type === 'enabled'
          && (cfg.provider === 'deepseek' || cfg.provider === 'official')
          // DeepSeek's thinking mode wants reasoning_content on every assistant
          // message of the turn, including rounds that ran without thinking.
          ? withoutCacheHints(messages).map(message => message.role === 'assistant' && message.reasoning_content == null
            ? { ...message, reasoning_content: '' } : message) as OpenAI.ChatCompletionMessageParam[]
          : withoutCacheHints(messages) as OpenAI.ChatCompletionMessageParam[],
        ...(tools.length > 0
          ? {
              tools: tools as OpenAI.ChatCompletionTool[],
              tool_choice: 'auto' as const,
            }
          : {}),
        ...(!fixedTemperature ? { temperature: 0.7 } : {}),
        // GPT-5 reasoning models dropped max_tokens in favour of
        // max_completion_tokens; DeepSeek/Kimi/GLM still take max_tokens.
        ...(cfg.provider === 'openai'
          ? { max_completion_tokens: AGENT_MAX_TOKENS }
          : { max_tokens: AGENT_MAX_TOKENS }),
        stream: true,
        stream_options: { include_usage: true },
        ...thinkingParams,
      // Type assertion needed: `thinking`/`reasoning_effort` are provider-specific
      // fields accepted at runtime by DeepSeek/Kimi/GLM's OpenAI-compatible
      // endpoints but aren't in the OpenAI SDK's own param types.
      } as OpenAI.ChatCompletionCreateParamsStreaming, { signal, ...await officialRequestOptions(role) });

      let text = '';
      let reasoningContent = '';
      const reasoningDetails: ReasoningDetail[] = [];
      const toolCallBuffers = new Map<number, { id: string; name: string; args: string }>();
      let streamUsage: ReturnType<typeof openAIUsage> | undefined;
      // The official proxy may send a role to a model other than the one asked
      // for; each chunk names the model that answered (OpenRouter adds its provider).
      let servedBy: ServedBy | undefined;

      for await (const chunk of stream) {
        if (!servedBy && chunk.model) {
          const provider = (chunk as { provider?: unknown }).provider;
          servedBy = { model: chunk.model, ...(typeof provider === 'string' && provider && { provider }) };
        }
        if (chunk.usage) {
          streamUsage = openAIUsage(chunk.usage);
        }
        // DeepSeek extends the OpenAI delta with `reasoning_content`.
        // Cast to access this non-standard field without breaking the TS types.
        const delta = chunk.choices[0]?.delta as (typeof chunk.choices[0]['delta']) & {
          reasoning_content?: string;
          /** OpenRouter: the reasoning text to show. */
          reasoning?: string;
          /** OpenRouter: the reasoning pieces to send back. */
          reasoning_details?: unknown;
        };
        if (!delta) continue;

        mergeReasoningDetails(reasoningDetails, delta.reasoning_details);
        if (delta.reasoning && !delta.reasoning_content) {
          reasoningContent += delta.reasoning;
          if (enableThinking) onReasoningDelta?.(delta.reasoning);
        }

        if (delta.reasoning_content) {
          reasoningContent += delta.reasoning_content;
          // Fire streaming callback so callers can show reasoning in real time.
          // DeepSeek reasoner always emits reasoning_content (can't be disabled
          // via the API), so when thinking is off we simply don't forward it.
          if (enableThinking) onReasoningDelta?.(delta.reasoning_content);
        }

        if (delta.content) {
          text += delta.content;
          onTextDelta?.(delta.content);
        }

        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            if (!toolCallBuffers.has(tc.index)) {
              toolCallBuffers.set(tc.index, { id: '', name: '', args: '' });
            }
            const buf = toolCallBuffers.get(tc.index)!;
            if (tc.id) buf.id = tc.id;
            if (tc.function?.name) buf.name = tc.function.name;
            if (tc.function?.arguments) buf.args += tc.function.arguments;
          if (buf.args && (tc.function?.arguments || tc.function?.name)) onToolArguments?.(buf.name, buf.args);
          }
        }
      }

      const toolCalls = Array.from(toolCallBuffers.values()).map((buf) => ({
        id: buf.id,
        name: buf.name,
        arguments: buf.args,
      }));

      return {
        content: text.trim() || null,
        reasoning_content: reasoningContent || null,
        ...(reasoningDetails.length && { reasoning_details: reasoningDetails }),
        toolCalls,
        usage: streamUsage,
        ...(servedBy && { servedBy }),
      };
    },
  };
}

async function prepareConversationHistory(
  turns: ConversationTurn[] | undefined,
  signal?: AbortSignal,
): Promise<ChatMsg[]> {
  return Promise.all((turns ?? []).map(async turn => {
    const content = [turn.content, summarizeHumming(turn.humming)].filter(Boolean).join('\n\n');
    if (turn.role !== 'user' || !turn.images?.length) {
      return { role: turn.role, content };
    }
    try {
      return { role: turn.role, content: await prepareUserText(content, turn.images, signal) };
    } catch {
      signal?.throwIfAborted();
      const notice = isZh() ? '此前附带的图片暂时无法读取。' : 'The earlier image attachments are temporarily unavailable.';
      return { role: turn.role, content: [content, notice].filter(Boolean).join('\n\n') };
    }
  }));
}

/** Most images Router can be offered for one turn, the latest kept. */
const MAX_ROUTER_IMAGES = 10;

interface NumberedImage extends RouterImage { attachment: ImageAttachment }

/**
 * The images of this conversation Router may have read, numbered oldest first.
 * The current message's images are always offered; earlier ones fill what is left.
 */
function numberConversationImages(turns: ConversationTurn[] | undefined, current: ImageAttachment[] | undefined) {
  const own = (current ?? []).slice(-MAX_ROUTER_IMAGES).map(attachment => ({ attachment, from: 'this message' as const }));
  const earlier = (turns ?? []).flatMap(turn => turn.role === 'user'
    ? (turn.images ?? []).map(attachment => ({ attachment, from: 'an earlier message' as const })) : []);
  const kept = [...earlier.slice(Math.max(0, earlier.length - (MAX_ROUTER_IMAGES - own.length))), ...own];
  return kept.map((image, index): NumberedImage => ({ number: index + 1, from: image.from, name: image.attachment.name, attachment: image.attachment }));
}

/**
 * History for Router: each image message names its image numbers instead of
 * being looked at again, and each humming message summarizes its takes by
 * their numbers for readHumming.
 */
function routerConversationHistory(turns: ConversationTurn[] | undefined, numbered: NumberedImage[], takes: NumberedTake[]): ChatMsg[] {
  return (turns ?? []).map(turn => {
    if (turn.role !== 'user') return { role: turn.role, content: turn.content };
    const numbers = (turn.images ?? []).flatMap(image => numbered.filter(item => item.attachment.id === image.id).map(item => `#${item.number}`));
    const images = turn.images?.length
      && (numbers.length ? `[attached images ${numbers.join(', ')}]` : '[attached images, no longer offered]');
    const humming = summarizeHumming(turn.humming, hummingTakes(turn.humming).map(take => takes.find(item => item.id === take.id)?.number));
    return { role: turn.role, content: [turn.content, images, humming].filter(Boolean).join('\n\n') };
  });
}

/** A hummed recording on an earlier user message, by that message's ID. */
export interface EarlierHumming {
  messageId: string;
  humming: HummingAttachment;
}

const MAX_ROUTER_HUMMING_TAKES = 16;

interface NumberedTake extends Omit<RouterHummingTake, 'read'> {
  /** The take's own ID. */
  id: string;
  messageId: string;
  /** Position among its message's takes. */
  index: number;
}

/**
 * The hummed takes of this conversation Router may read, numbered oldest first.
 * The current message's takes are always offered; earlier ones fill what is left.
 */
function numberHummingTakes(earlier: EarlierHumming[] | undefined, messageId: string, current: HummingAttachment | undefined) {
  const takesOf = (id: string, humming: HummingAttachment | undefined, from: NumberedTake['from']) =>
    hummingTakes(humming).map((take, index) => ({ id: take.id, messageId: id, index, from, durationSeconds: take.recordingDurationSeconds }));
  const own = takesOf(messageId, current, 'this message');
  const before = (earlier ?? []).flatMap(item => takesOf(item.messageId, item.humming, 'an earlier message'));
  const kept = [...before.slice(Math.max(0, before.length - (MAX_ROUTER_HUMMING_TAKES - own.length))), ...own];
  return kept.map((take, position): NumberedTake => ({ ...take, number: position + 1 }));
}

/** A message's takes with one take replaced by its reading. */
function withTake(humming: HummingAttachment, index: number, read: TranscribedHumming): HummingAttachment {
  const [first, ...rest] = hummingTakes(humming).map((take, position) => position === index ? read : take);
  return rest.length ? { ...first, additionalTakes: rest } : first;
}

/** Opening pitches Router sees of a take it has just read. */
const ROUTER_OPENING_NOTES = 64;

/** The most of an image reading Router sees; the full reading goes to Session with the brief. */
const ROUTER_IMAGE_READING_CHARS = 4000;

type Intent = 'compose' | 'chat';

// Lightweight, thinking-disabled classification call. Decides whether this turn
// should stream a reasoning chain (compose) or stay silent (chat). Runs before
// the main agent loop; fails open to `compose` so a misfire never hides a real
// composition's reasoning.
export async function classifyIntent(
  llm: LLMCaller,
  opts: {
    instruction: string;
    images?: ImageAttachment[];
    currentCode: string;
    conversationHistory?: ConversationTurn[];
    signal?: AbortSignal;
    preparedHistory?: ChatMsg[];
    preparedUserContent?: ChatMsg["content"];
  },
): Promise<Intent> {
  const { instruction, currentCode, conversationHistory, signal } = opts;
  const hasCode = currentCode.trim().length > 0;
  const codeNote = hasCode
    ? '(a track is currently playing / 当前已有一首曲子在播放)'
    : '(no track yet / 当前还没有曲子)';
  const latest = opts.preparedUserContent;
  const preparedLatest = Array.isArray(latest)
    ? latest.map((block, index) => index === 0 && block.type === 'text' ? { ...block, text: `${codeNote}\nuser latest message / 用户最新消息: ${block.text}` } : block)
    : typeof latest === 'string' ? `${codeNote}\nuser latest message / 用户最新消息: ${latest}` : undefined;
  const messages: ChatMsg[] = [
    { role: 'system', content: INTENT_CLASSIFIER_PROMPT },
    ...(opts.preparedHistory ?? await prepareConversationHistory(conversationHistory, signal)),
    { role: 'user', content: preparedLatest ?? await prepareUserText(`${codeNote}\nuser latest message / 用户最新消息: ${instruction}`, opts.images, signal) },
  ];
  try {
    const resp = await llm.chatWithTools(messages, [], undefined, undefined, signal, false);
    const out = (resp.content ?? '').toLowerCase();
    if (out.includes('chat') && !out.includes('compose')) return 'chat';
    return 'compose';
  } catch {
    return 'compose';
  }
}

export async function runAgent(
  instruction: string,
  currentCode: string,
  onProgress?: (e: ProgressEvent) => void,
  moodContext?: string,
  signal?: AbortSignal,
  conversationHistory?: ConversationTurn[],
  images?: ImageAttachment[],
  humming?: HummingAttachment,
  trace?: AgentTraceSink,
): Promise<RunAgentResult> {
  const preparedUserContent = await prepareUserText(instruction, images, signal);
  const preparedHistory: ChatMsg[] = await prepareConversationHistory(conversationHistory, signal);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  trace?.({ from: 'client', to: 'session', label: '准备直接执行的输入', data: { preparedUserContent, preparedHistory, humming, moodContext } });
  // Classify intent up front (thinking-disabled) so we only stream a reasoning
  // chain for composition turns. Demo/mood-generation flows are always
  // compositions — skip the extra call for them.
  const isMoodGeneration = instruction === getDemoMoodInstruction();
  const skipClassification = isDemoMode() || isMoodGeneration;
  let intent: Intent = 'compose';
  if (!skipClassification) {
    const classifier = getActiveLLMCaller({ disableDeepSeekThinking: true, role: 'intent' });
    intent = await classifyIntent(
      trace ? traceModel(classifier, trace, 'session', '旧入口意图分类', getActiveModelConfig()) : classifier,
      { instruction, currentCode, conversationHistory, signal, images, preparedUserContent, preparedHistory },
    );
  }

  const result = await executeMusic({
    instruction, currentCode, onProgress, moodContext, signal, conversationHistory, humming,
    preparedUserContent, preparedHistory, enableThinking: intent === 'compose', trace,
  });
  // Without Router the commit explanation is the reply: any departure from the request follows it,
  // and its next-steps lines become suggestion chips.
  const reply = result.deviation ? { ...result, explanation: `${result.explanation}\n\n${result.deviation}` } : result;
  return reply.suggestions?.length && parseNextSteps(reply.explanation).length === 0
    ? { ...reply, explanation: appendNextSteps(reply.explanation, reply.suggestions) }
    : reply;
}

interface MusicRequest {
  selectedSound?: CandidateSound;
  /** Reads score images Router found on the web. */
  readScoreImage?: (input: { url: string; page?: string; focus?: string }) => Promise<string>;
  /** Running a Router task: neutral execution prompt and structured progress. */
  delegated?: boolean;
  demoInstruction?: string;
  trace?: AgentTraceSink;
  instruction: string;
  currentCode: string;
  /** The score the current code's score layers were written from. */
  scoreSource?: ScoreSource;
  preparedUserContent: string;
  preparedHistory: ChatMsg[];
  enableThinking: boolean;
  onProgress?: (event: ProgressEvent) => void;
  moodContext?: string;
  signal?: AbortSignal;
  conversationHistory?: ConversationTurn[];
  humming?: HummingAttachment;
}

async function executeMusic({
  instruction, currentCode, preparedUserContent, preparedHistory, enableThinking,
  onProgress, moodContext, signal, conversationHistory, humming, trace, delegated, demoInstruction, selectedSound, readScoreImage,
  scoreSource,
}: MusicRequest): Promise<RunAgentResult> {
  signal?.throwIfAborted();
  const locale = isZh() ? 'zh' : 'en';
  const musicPrompt = buildSystemPrompt({
    moodContext,
    persona: delegated ? undefined : getActivePersonaSync(),
    executionOnly: Boolean(delegated),
    locale,
  });

  const moodInstruction = getDemoMoodInstruction();
  const prefillInstruction = getDemoPrefill();
  const scenarioInstruction = demoInstruction ?? instruction;
  const isMoodDemo = isDemoMode() && scenarioInstruction === moodInstruction;
  const isPrefillDemo = isDemoMode() && scenarioInstruction === prefillInstruction;

  // Select the LLMCaller implementation corresponding to the current provider
  const activeLLMCaller = getActiveLLMCaller({ role: 'session' });

  const llm = isDemoMode()
    ? isMoodDemo
      ? createDemoMoodLLMCaller(getDemoMoodScenario())
      : isPrefillDemo
        ? createDemoMoodLLMCaller(getDemoPrefillScenario())
        : createDemoLLMCaller(resolveDemoScenario(scenarioInstruction) ?? getActiveDemoSet()[0])
    : activeLLMCaller;

  const retrievalUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheCreationInputTokens: 0, calls: 0 };
  const model = trace ? getActiveModelConfig() : undefined;
  const sampleCaller = isDemoMode() ? undefined : getActiveLLMCaller({ disableDeepSeekThinking: true, role: 'samples' });
  const sampleSearch = sampleCaller && createSampleRetriever(
    model ? traceModel(sampleCaller, trace, 'session', '采样检索模型', model) : sampleCaller,
    {
      signal, onUsage: usage => {
        retrievalUsage.inputTokens += usage.inputTokens;
        retrievalUsage.outputTokens += usage.outputTokens;
        retrievalUsage.cachedInputTokens += usage.cachedInputTokens ?? 0;
        retrievalUsage.cacheCreationInputTokens += usage.cacheCreationInputTokens ?? 0;
        retrievalUsage.calls++;
      },
    },
  );
  const result = await runAgentLoop({
    sampleSearch, selectedSound, readScoreImage,
    // Loaded on use: the audio service is heavy and only the query is needed here.
    sounding: async (code, cycles) => (await import('./strudel')).soundingEvents(code, cycles),
    preparedUserContent,
    preparedHistory,
    instruction,
    initialCode: currentCode,
    scoreSource,
    locale,
    systemPrompt: delegated ? musicPrompt + '\n' + SESSION_EXECUTION_PROMPT : musicPrompt,
    planShape: PLAN_SHAPE,
    delegated,
    llm: model ? traceModel(llm, trace, 'session', '音乐模型', model) : llm,
    trace,
    onProgress,
    signal,
    conversationHistory,
    humming,
    enableThinking,
    // A Router task's reasoning is never shown or passed to Router, so Session
    // thinks only in the rounds that write or repair the score, at any depth.
    ...(delegated && { thinkingRounds: 'writing' as const }),
    thinkingLevel: getSelectedThinkingLevel(),
  });
  return { ...result, retrievalUsage };
}

export interface ConversationRequest {
  trace?: AgentTraceSink;
  ref: TurnRef;
  entryPoint?: string;
  moodContext?: string;
  text: string;
  current: SessionVersion;
  previous?: SessionVersion;
  lastReceipt?: string;
  history?: ConversationTurn[];
  images?: ImageAttachment[];
  humming?: HummingAttachment;
  /** Hummed recordings on earlier user messages, oldest first, which Router may read. */
  earlierHumming?: EarlierHumming[];
  /** Whose device holds the recordings; without it, hummed takes cannot be read. */
  ownerKey?: string;
  signal: AbortSignal;
  onProgress?: (event: ProgressEvent) => void;
  /** Receives what this turn found after each search or image reading, to keep with the user message. */
  onFindings?: (findings: { webResearch?: WebSearchResult[]; imageReadings?: ImageReading[] }) => void;
  /** Receives a message's hummed takes after Router has read some of them, to keep on that message. */
  onHummingRead?: (messageId: string, humming: HummingAttachment) => void;
}

export type ExecutionStatus = 'saved' | 'no_change' | 'failed';
export interface ExecutionReceipt {
  ref: TurnRef;
  status: ExecutionStatus;
  revisionId?: string;
  playback: 'played' | 'failed' | 'not_attempted';
}

export type ConversationResult =
  | { kind: 'reply'; route: 'reply' | 'inspect'; text: string }
  | {
      kind: 'execute';
      /** The turn wrote the first version of an empty score. */
      created: boolean;
      status: Exclude<ExecutionStatus, 'saved'> | 'candidate';
      result: Omit<RunAgentResult, 'explanation'>;
      synthesize?: (receipt: ExecutionReceipt) => Promise<string>;
    };

/** Longest program reading of a page's jianpu that Router sees. */
const READING_LIMIT = 6000;

/** The page's typed jianpu read bar by bar, when it has any that adds up. */
function notationReading(notation: string | undefined, limit?: number): { notationReading: string } | undefined {
  const reading = notation ? readJianpuText(notation) : undefined;
  if (!reading) return undefined;
  const text = describeJianpuReading(reading, isZh());
  return { notationReading: limit && text.length > limit ? `${text.slice(0, limit)}…` : text };
}

/** A score page as Router sees it: what it offers toward the score, with what each score image was found to be. */
function routerScorePage(page: ScorePage) {
  return { url: page.url, title: page.title, ...(page.notation && { notation: page.notation.slice(0, 1500) }),
    ...notationReading(page.notation, READING_LIMIT),
    scoreImages: page.images.map(image => image.about ?? image.alt ?? 'score image'),
    ...(page.imageNote && { imageNote: page.imageNote }) };
}

/** The score images a look at the page confirmed, as the progress row shows them. */
function scoreImageFacts(page: ScorePage) {
  return page.images.map(image => ({ url: image.url, ...((image.about ?? image.alt) && { title: image.about ?? image.alt }) }));
}

function scorePageObservation(page: ScorePage): string {
  return [page.notation && `notation text: ${page.notation.slice(0, 600)}`,
    `score images: ${page.images.length}`, ...page.images.map(image => image.about).filter(Boolean),
    page.imageNote].filter(Boolean).join('\n');
}

/** An earlier image reading as Router sees it: the images by their number, the observation shortened. */
function routerImageReading({ focus, images, observation }: ImageReading, numbered: NumberedImage[]) {
  const numbers = images.flatMap(id => numbered.filter(image => image.attachment.id === id).map(image => image.number));
  return { focus, ...(numbers.length && { images: numbers }),
    observation: observation.length > 4000 ? `${observation.slice(0, 4000)}…` : observation };
}

/** Longest notation text of one earlier score page that Router sees. */
const EARLIER_NOTATION_LIMIT = 4000;

/** Earlier research as Router sees it: the answer, and each score page's notation text and image count. */
function summarizeResearch({ query, answer, sources, scorePages }: WebSearchResult) {
  return { query, answer, sources, ...(scorePages?.length && { scorePages: scorePages.map(page => ({
    url: page.url, title: page.title,
    ...(page.notation && { notation: page.notation.length > EARLIER_NOTATION_LIMIT
      ? `${page.notation.slice(0, EARLIER_NOTATION_LIMIT)}…` : page.notation }),
    ...notationReading(page.notation, READING_LIMIT),
    scoreImages: page.images.length,
  })) }) };
}

export async function runConversationTurn(request: ConversationRequest): Promise<ConversationResult> {
  const { text, history, images, humming, current, previous, lastReceipt, signal, onProgress, trace } = request;
  const startedAt = Date.now();
  trace?.({ from: 'client', label: '准备用户输入', data: {
    imageIds: images?.map(image => image.id), humming: Boolean(humming), historyTurns: history?.length ?? 0,
  } });
  const persona = resolvePersonaBlock(getActivePersonaSync(), isZh() ? 'zh' : 'en');
  const voice = { name: persona.name, prompt: persona.block };
  const activeCaller = getActiveLLMCaller({ disableDeepSeekThinking: true, role: 'router' });
  const caller = trace ? traceModel(activeCaller, trace, 'router', '路由模型', getActiveModelConfig()) : activeCaller;
  const router: LLMCaller = {
    async chatWithTools(...args) {
      const requestStartedAt = Date.now();
      let usage: Awaited<ReturnType<LLMCaller['chatWithTools']>>['usage'];
      try {
        const response = await caller.chatWithTools(...args);
        usage = response.usage;
        return response;
      } finally {
        onProgress?.({ kind: 'router_request', durationMs: Date.now() - requestStartedAt, usage });
      }
    },
  };
  const progress = onProgress && !isDemoMode() ? createRouterProgress(router, text, voice, signal, entry => {
    trace?.({ from: 'router', to: 'client', label: '发布进度', data: entry });
    onProgress({ kind: 'router_progress', entry });
  }) : undefined;
  let activeStage: RouterStage | undefined;
  const stage = (value: RouterStage) => {
    if (activeStage === value) return;
    activeStage = value;
    onProgress?.({ kind: 'router_stage', stage: value });
  };
  const answerUser = async (
    history: ChatMsg[],
    message: string,
    result: unknown,
    options?: { auditionSoundIds?: ReadonlySet<string> | ReadonlyMap<string, string> },
  ) => {
    stage('reply');
    try {
      const auditionMode = options?.auditionSoundIds !== undefined;
      const onDelta = onProgress && !auditionMode ? (delta: string) => onProgress({ kind: 'router_reply_delta', delta }) : undefined;
      const answer = await answerWithSessionResult(router, history, message, result, signal, voice, onDelta);
      const body = auditionMode ? visibleReplyText(answer) : answer;
      const stripped = keepCandidateSoundMarkers(body, options?.auditionSoundIds).trim();
      const reply = stripped || (auditionMode
        ? (isZh() ? '这次没有生成可试听的音色建议。' : 'I didn’t get any sound suggestions to audition this time.')
        : answer);
      if (onProgress) {
        onProgress({ kind: 'router_reply_complete', text: reply });
        await waitForProgress(ROUTER_STREAM_BATCH_MS + ROUTER_STREAM_LINE_REVEAL_MS, signal);
      }
      signal.throwIfAborted();
      return reply;
    } catch (error) {
      onProgress?.({ kind: 'router_reply_reset' });
      throw error;
    }
  };
  try {
    return await run();
  } finally {
    progress?.close();
  }

  async function run(): Promise<ConversationResult> {
    // Router looks at images itself, with readImage, and reads hummed takes
    // with readHumming, for what the request needs from them.
    const conversationImages = numberConversationImages(history, images);
    const conversationTakes = request.ownerKey ? numberHummingTakes(request.earlierHumming, request.ref.messageId, humming) : [];
    const instruction = text;
    const preparedUserContent = [
      instruction,
      images?.length && `[attached images ${conversationImages.filter(image => image.from === 'this message').map(image => `#${image.number}`).join(', ')}]`,
      humming && (conversationTakes.length
        ? `[attached humming takes ${conversationTakes.filter(take => take.from === 'this message').map(take => `#${take.number}`).join(', ')}]`
        : '[attached humming, which cannot be read on this device]'),
    ].filter(Boolean).join('\n\n');
    const preparedHistory = routerConversationHistory(history, conversationImages, conversationTakes);
    const { history: routerHistory, resolveId: resolveHistoryCandidateId } = aliasHistoryCandidateSounds(preparedHistory);
    signal.throwIfAborted();
    const preparationMs = Date.now() - startedAt;
    trace?.({ from: 'client', to: 'router', label: '传入本轮消息与上下文', durationMs: preparationMs,
      data: { ref: request.ref, text, preparedUserContent, preparedHistory, currentRevision: current.revisionId,
        previousRevision: previous?.revisionId, hasCode: Boolean(current.code.trim()), lastReceipt, humming } });
    const hasCode = Boolean(current.code.trim());
    const editTargets = describeEditTargets(current.code);
    // Router reads the current piece itself, from what the code actually plays.
    let facts: Promise<PieceFacts> | undefined;
    const readCurrentPiece = async (tool: string, args: Record<string, unknown>) => {
      if (!(PIECE_READ_TOOLS as readonly string[]).includes(tool)) throw new Error(`Unknown read ${tool}`);
      facts ??= (async () => {
        const { soundingEvents } = await import('./strudel');
        const bars = Math.max(1, Math.ceil(getStrudelLoopCycles(current.code)));
        return pieceFacts(current.code, await soundingEvents(current.code, bars), bars, current.intent);
      })();
      const result = readPiece(await facts, tool as PieceReadTool, args, isZh());
      trace?.({ from: 'router', label: `读取作品 · ${tool}`, data: { args, result } });
      progress?.add({ kind: 'tool', facts: { action: 'read the piece', view: tool, args, observation: result.slice(0, 1200) } });
      return result;
    };
    // The provider's own web search, offered to Router as a read.
    // Searches made for earlier messages, so a later turn can still write from what they found.
    const earlierResearch = earlierWebResearch(history);
    const searcher = supportsWebSearch(getActiveModelConfig()) ? createDeepSeekWebSearcher(getOpenAIClient()) : undefined;
    const webSearches: WebSearchResult[] = [];
    const searchWeb = searcher && (async (query: string) => {
      stage('web');
      const started = performance.now();
      try {
        const searched = await searcher(query, signal);
        progress?.add({ kind: 'tool', facts: { action: 'search the web', query,
          observation: searched.answer.slice(0, 1200), sources: searched.sources } });
        // A summary is not the score: the score pages among the sources are read for their notation and images.
        const scorePages = await readScorePages(searched.sources, signal, read => trace?.({
          from: 'router',
          label: read.error ? '读取谱子网页失败' : read.page?.notation || read.page?.images.length ? '读取谱子网页' : '谱子网页里没有找到谱子',
          ...(read.error && { failed: true }),
          data: { url: read.source.url, title: read.source.title, ...(read.error ? { error: read.error } : { page: read.page }) },
          durationMs: read.durationMs,
        }));
        const found = scorePages.length ? { ...searched, scorePages } : searched;
        webSearches.push(found);
        request.onFindings?.({ webResearch: [...webSearches] });
        trace?.({ from: 'router', label: '联网搜索', data: found, durationMs: performance.now() - started });
        for (const page of scorePages) {
          progress?.add({ kind: 'tool', facts: { action: 'read a score page', page: page.title,
            observation: scorePageObservation(page), sources: [{ title: page.title, url: page.url }], images: scoreImageFacts(page) } });
        }
        return JSON.stringify({ answer: found.answer, sources: found.sources,
          ...(scorePages.length && { scorePages: scorePages.map(routerScorePage) }) });
      } catch (error) {
        signal.throwIfAborted();
        trace?.({ from: 'router', label: '联网搜索失败', failed: true, data: { query, error: String(error) } });
        throw error;
      } finally {
        stage('routing');
      }
    });
    // A page Router opens itself, such as one the user linked. A score found on it
    // is kept as research, so it reaches the Session Agent like a searched one.
    const readWebPage = isDemoMode() ? undefined : async (url: string) => {
      stage('webpage');
      const started = performance.now();
      try {
        const { text: pageText, ...page } = await readScorePage(url, signal);
        trace?.({ from: 'router', label: '读取网页', data: { url, page, text: pageText },
          durationMs: performance.now() - started });
        if (page.notation || page.images.length) {
          webSearches.push({ query: page.url, answer: `The page "${page.title}", opened directly.`,
            sources: [{ title: page.title, url: page.url }], scorePages: [page] });
          request.onFindings?.({ webResearch: [...webSearches] });
        }
        progress?.add({ kind: 'tool', facts: { action: 'read a web page', page: page.title,
          observation: page.notation || page.images.length ? scorePageObservation(page) : (pageText ?? '').slice(0, 600),
          sources: [{ title: page.title, url: page.url }], images: scoreImageFacts(page) } });
        return JSON.stringify({ ...routerScorePage(page), text: (pageText ?? '').slice(0, 6000) });
      } catch (error) {
        signal.throwIfAborted();
        trace?.({ from: 'router', label: '读取网页失败', failed: true, data: { url, error: String(error) },
          durationMs: performance.now() - started });
        throw error;
      } finally {
        stage('routing');
      }
    };
    // What a vision model saw in the images, read by Router for a focus.
    const earlierReadings = earlierImageReadings(history);
    const imageReadings: ImageReading[] = [];
    const lookAtImages = async (focus: string, chosen: NumberedImage[], by: 'router' | 'client') => {
      stage('image');
      const started = performance.now();
      try {
        const { observation, missing } = await describeImages(chosen.map(image => image.attachment), focus, signal);
        if (!observation) throw new Error(isZh() ? '图片已过期或无法找到。' : 'The images have expired or could not be found.');
        const reading = { focus, images: chosen.map(image => image.attachment.id), observation };
        imageReadings.push(reading);
        request.onFindings?.({ imageReadings: [...imageReadings] });
        trace?.({ from: by, label: by === 'router' ? '识别图片' : '自动识别图片', data: { ...reading, missing },
          durationMs: performance.now() - started });
        progress?.add({ kind: 'tool', facts: { action: 'inspect images', focus, imageCount: chosen.length,
          observation: observation.slice(0, 1200) } });
        return missing
          ? `${observation}\n\n(${missing} of the images have expired or could not be found.)`
          : observation;
      } catch (error) {
        signal.throwIfAborted();
        trace?.({ from: by, label: '识别图片失败', failed: true, data: { focus, error: String(error) } });
        throw error;
      } finally {
        stage('routing');
      }
    };
    const readImage = conversationImages.length ? async (focus: string, numbers?: number[]) => {
      const chosen = numbers
        ? conversationImages.filter(image => numbers.includes(image.number))
        : conversationImages.filter(image => image.from === 'this message');
      const unknown = numbers?.filter(n => !conversationImages.some(image => image.number === n)) ?? [];
      if (unknown.length) throw new Error(`No image ${unknown.map(n => `#${n}`).join(', ')}; the images are ${conversationImages.map(image => `#${image.number}`).join(', ')}`);
      if (!chosen.length) throw new Error('This message has no images; pass numbers from session.images');
      const reading = await lookAtImages(focus, chosen, 'router');
      return reading.length > ROUTER_IMAGE_READING_CHARS
        ? `${reading.slice(0, ROUTER_IMAGE_READING_CHARS)}…\n\n(The reading continues; the full reading goes to the Session Agent with the brief.)`
        : reading;
    } : undefined;
    // Each message's takes as they stand, with what this turn has read of them.
    const hummingByMessage = new Map<string, HummingAttachment>([
      ...(request.earlierHumming ?? []).map(item => [item.messageId, item.humming] as const),
      ...(humming ? [[request.ref.messageId, humming] as const] : []),
    ]);
    const takeOf = (take: NumberedTake) => hummingTakes(hummingByMessage.get(take.messageId))[take.index];
    // Takes read this turn, by number: the readings the brief carries.
    const hummingReadings = new Map<number, TranscribedHumming>();
    const readTakes = async (chosen: NumberedTake[], by: 'router' | 'client') => {
      stage('humming');
      const started = performance.now();
      try {
        const read = await Promise.all(chosen.map(take => readHummingTake(takeOf(take), request.ownerKey!, signal)));
        signal.throwIfAborted();
        chosen.forEach((take, position) => {
          hummingReadings.set(take.number, read[position]);
          const updated = withTake(hummingByMessage.get(take.messageId)!, take.index, read[position]);
          hummingByMessage.set(take.messageId, updated);
          request.onHummingRead?.(take.messageId, updated);
        });
        const reports = chosen.map((take, position) => ({ take: take.number, ...buildHummingTakeReport(read[position]) }));
        trace?.({ from: by, label: by === 'router' ? '识别哼唱' : '自动识别哼唱', data: reports, durationMs: performance.now() - started });
        progress?.add({ kind: 'tool', facts: { action: 'transcribe humming', takeCount: chosen.length,
          observation: read.map(take => summarizeHummingTake(take, 16)).join('\n\n').slice(0, 1200) } });
        // Router decides from a summary; the full transcriptions go to Session with the brief.
        return [
          ...chosen.map((take, position) => `take #${take.number}: ${summarizeHummingTake(read[position], ROUTER_OPENING_NOTES)}`),
          '(The full transcriptions, with note timing, rests and pitch contours, go to the Session Agent with the brief.)',
        ].join('\n');
      } catch (error) {
        signal.throwIfAborted();
        trace?.({ from: by, label: '识别哼唱失败', failed: true, data: { takes: chosen.map(take => take.number), error: String(error) } });
        throw error;
      } finally {
        stage('routing');
      }
    };
    const readHumming = conversationTakes.length ? async (numbers?: number[]) => {
      const chosen = numbers
        ? conversationTakes.filter(take => numbers.includes(take.number))
        : conversationTakes.filter(take => take.from === 'this message');
      const unknown = numbers?.filter(n => !conversationTakes.some(take => take.number === n)) ?? [];
      if (unknown.length) throw new Error(`No take ${unknown.map(n => `#${n}`).join(', ')}; the takes are ${conversationTakes.map(take => `#${take.number}`).join(', ')}`);
      if (!chosen.length) throw new Error('This message has no hummed takes; pass numbers from session.hummingTakes');
      return readTakes(chosen, 'router');
    } : undefined;
    if (!isDemoMode()) stage('routing');
    const decision: RouterDecision & { readings?: PieceReading[] } = isDemoMode()
      ? { kind: 'execute', task: { instruction: text, needsSynthesis: false, depth: 'full' } }
      : await routeConversation(router, routerHistory, preparedUserContent, {
        hasCode, hasHumming: Boolean(humming), lastReceipt, editTargets, entryPoint: request.entryPoint,
        ...(earlierResearch.length && { earlierWebResearch: earlierResearch.map(summarizeResearch) }),
        ...(conversationImages.length && { images: conversationImages.map(({ number, from, name }) => ({ number, from, name })) }),
        ...(earlierReadings.length && { earlierImageReadings: earlierReadings.map(reading => routerImageReading(reading, conversationImages)) }),
        ...(conversationTakes.length && { hummingTakes: conversationTakes.map(take => ({
          number: take.number, from: take.from, durationSeconds: take.durationSeconds, read: isTranscribedHumming(takeOf(take)) })) }),
      }, { signal, onRetry: () => onProgress?.({ kind: 'request_retry' }), readPiece: readCurrentPiece,
        ...(searchWeb && { searchWeb }), ...(readWebPage && { readWebPage }), ...(readImage && { readImage }),
        ...(readHumming && { readHumming }) });
    // Work on this message's images rests on what they show: if Router never looked, look for the request.
    const ownImages = conversationImages.filter(image => image.from === 'this message');
    if (decision.kind !== 'reply' && ownImages.length
      && !imageReadings.some(reading => ownImages.some(image => reading.images.includes(image.attachment.id)))) {
      await lookAtImages(instruction, ownImages, 'client');
    }
    // Work on this message's humming rests on its melody: if Router never read it, read it.
    const ownTakes = conversationTakes.filter(take => take.from === 'this message');
    if (decision.kind !== 'reply' && ownTakes.some(take => !hummingReadings.has(take.number))) {
      await readTakes(ownTakes.filter(take => !hummingReadings.has(take.number)), 'client');
    }
    // What Router read of the piece: the evidence behind its answer.
    const pieceReadingList = decision.readings?.filter(reading => !['webSearch', 'readWebPage', 'readImage', 'readHumming'].includes(reading.tool)) ?? [];
    const pieceReadings = pieceReadingList.length ? pieceReadingList : undefined;
    // What Router found on the web, with the pages it came from.
    const webResearch = webSearches.length ? webSearches : undefined;
    // What the images showed, for this message and the earlier ones the work may rest on.
    const briefImageReadings = [...earlierReadings, ...imageReadings].map(({ focus, observation }) => ({ focus, observation }));
    // The melody of every take read this turn, in take order.
    const readTakesInOrder = [...hummingReadings].sort(([a], [b]) => a - b);
    const briefHummingReadings = readTakesInOrder.map(([number, take]) => ({ take: number, ...buildHummingTakeReport(take) }));
    const imageFacts = {
      ...(imageReadings.length && { imageReadings: imageReadings.map(({ focus, observation }) => ({ focus, observation })) }),
      ...(earlierReadings.length && { earlierImageReadings: earlierReadings.map(reading => routerImageReading(reading, conversationImages)) }),
      ...(readTakesInOrder.length && { hummingReadings: readTakesInOrder.map(([number, take]) => ({
        take: number, summary: summarizeHummingTake(take, ROUTER_OPENING_NOTES) })) }),
    };
    // The brief carries every search the work may rest on: earlier turns' and this one's.
    const briefResearch = [...earlierResearch.filter(item => !webSearches.some(found => found.query === item.query)), ...webSearches];
    onProgress?.({ kind: 'route_decision', route: decision.kind, preparationMs });

    trace?.({ from: 'router', to: decision.kind === 'inspect' || decision.kind === 'execute' ? 'session' : undefined,
      label: decision.kind === 'reply' ? '形成对话草稿' : decision.kind === 'inspect' ? '委派 · 只读查询' : '委派 · 创作或改曲',
      data: { ref: request.ref, decision, demo: isDemoMode() } });
    if (decision.kind === 'reply') {
      await progress?.finish();
      let reply = keepCandidateSoundMarkers(decision.text);
      try {
        // No Session ran: state it so the persona pass cannot echo a draft
        // that claims an edit, playback or save.
        reply = await answerUser(routerHistory, preparedUserContent, {
          conversationDraft: reply, scoreChanged: false, ...(pieceReadings && { pieceReadings }),
          ...(webResearch && { webResearch }),
          ...(earlierResearch.length && { earlierWebResearch: earlierResearch.map(summarizeResearch) }),
          ...imageFacts,
        });
      } catch {
        signal.throwIfAborted();
        trace?.({ from: 'router', label: '角色回复生成失败，使用对话草稿', failed: true });
      }
      trace?.({ from: 'router', to: 'client', label: '发布对话回复', data: { reply } });
      return { kind: 'reply', route: 'reply', text: reply };
    }
    if (decision.kind === 'inspect') {
      stage(decision.includeSoundCandidates ? 'search' : 'analysis');
      const inspectionStarted = performance.now();
      const soundCandidates = decision.includeSoundCandidates
        ? await inspectSoundCandidates(decision.question, createSampleRetriever(router, { signal }), isZh())
        : undefined;
      signal.throwIfAborted();
      const aliasedCandidates = soundCandidates ? aliasSoundCandidates(soundCandidates) : undefined;
      const facts = { ...inspectSession(decision.question, current, previous),
        ...(soundCandidates && { soundCandidates, scoreChanged: false }),
        ...(pieceReadings && { pieceReadings }),
        ...(webResearch && { webResearch }),
        ...(earlierResearch.length && { earlierWebResearch: earlierResearch.map(summarizeResearch) }),
        ...imageFacts };
      const modelFacts = aliasedCandidates
        ? { ...facts, soundCandidates: aliasedCandidates.candidates }
        : facts;
      progress?.add({ kind: 'tool', facts: {
        action: 'inspect score versions',
        question: decision.question,
        currentEmpty: facts.current.empty,
        currentScore: facts.current.score,
        previousScore: facts.previous?.score,
      } });
      trace?.({ from: 'session', to: 'router', label: '返回作品证据', data: facts, durationMs: performance.now() - inspectionStarted });
      await progress?.finish();
      const answer = await answerUser(
        routerHistory,
        preparedUserContent,
        modelFacts,
        aliasedCandidates ? { auditionSoundIds: aliasedCandidates.resolveIds } : undefined,
      );
      trace?.({ from: 'router', to: 'client', label: '根据作品证据回复', data: { answer } });
      return { kind: 'reply', route: 'inspect', text: answer };
    }

    const { task } = decision;
    const candidateId = task.sampleCandidateId;
    const resolvedCandidateId = candidateId ? resolveHistoryCandidateId(candidateId) : undefined;
    const candidate = resolvedCandidateId ? await findCandidateSound(resolvedCandidateId).catch(() => undefined) : undefined;
    signal.throwIfAborted();
    if (candidateId && !candidate) {
      return { kind: 'reply', route: 'reply', text: isZh()
        ? '这个候选音色暂时无法确认。你想用刚才提到的哪一个音色？'
        : 'I couldn’t verify that sound. Which of the earlier sounds did you want to use?' };
    }
    let plannedSampleSearch = false;
    let repairingCode = false;
    let arrangingDetails = false;
    stage('structure');

    const brief = JSON.stringify({
      task: task.instruction,
      depth: task.depth,
      ...(candidate && { selectedSound: {
        variantId: resolvedCandidateId,
        playback: candidate.playback,
        scoreVoiceSound: formatScoreVoiceSound(candidate),
        instruction: 'The user explicitly chose this exact catalog variant. Set sound= in the requested ABC/drum voice to the complete scoreVoiceSound including its index. The preview note only demonstrates the sound; keep the part’s notes unless the user asks to change them. Reuse this catalog result and do not substitute another sound.',
      } }),
      // Current IDs for editCode; the score itself comes with the task.
      ...(hasCode && {
        layers: editTargets.layers.map(({ id, label }) => ({ id, label })),
        ...(editTargets.sections.length && {
          sections: editTargets.sections.map(({ id, label, duration }) => ({ id, label, duration })),
        }),
      }),
      // What the user's images show, as Router had them read.
      ...(briefImageReadings.length && { imageReadings: briefImageReadings }),
      // Facts Router looked up on the web for this request, as reference.
      ...(briefResearch.length && {
        webResearch: briefResearch.map(({ query, answer, scorePages }) => ({ query, answer,
          ...(scorePages && { scorePages: scorePages.map(page => ({ ...page, ...notationReading(page.notation) })) }) })),
      }),
      // The melody of the hummed takes read for this request.
      ...(briefHummingReadings.length && { hummingReadings: { takes: briefHummingReadings, guidance: HUMMING_BRIEF_GUIDANCE } }),
    });
    trace?.({ from: 'router', to: 'session', label: '传入实施任务与作品基线', data: { ref: request.ref, task, current } });
    progress?.setTask(task.instruction);
    const scoreImagesFound = briefResearch.some(found => found.scorePages?.some(page => page.images.length));
    const { explanation, ...result } = await executeMusic({
      selectedSound: candidate,
      ...(scoreImagesFound && { readScoreImage: async (input: { url: string; page?: string; focus?: string }) => {
        const started = performance.now();
        try {
          const transcription = await readScoreImage(input, signal);
          trace?.({ from: 'session', label: '读谱图片', data: { ...input, transcription }, durationMs: performance.now() - started });
          return transcription;
        } catch (error) {
          signal.throwIfAborted();
          trace?.({ from: 'session', label: '读谱图片失败', failed: true, data: { ...input, error: String(error) } });
          throw error;
        }
      } }),
      instruction: brief,
      currentCode: current.code,
      ...(current.scoreSource && { scoreSource: current.scoreSource }),
      preparedUserContent: brief,
      preparedHistory: [],
      demoInstruction: text,
      moodContext: request.moodContext,
      signal,
      enableThinking: true,
      delegated: true,
      onProgress: event => {
        if (event.kind === 'session_progress') {
          // Keep repair status in the indicator and still retain tool titles
          // for the completed turn. Repairs are internal, not musical edits.
          if (repairingCode && event.entry.kind !== 'tool') return;
          if (event.entry.kind === 'strategy') arrangingDetails = true;
          progress?.add(event.entry);
          return;
        }
        if (event.kind === 'iteration' && event.index > 1 && !repairingCode) {
          stage(arrangingDetails ? 'composition' : 'structure');
        }
        if (event.kind === 'tool_call') {
          switch (event.name) {
            case 'searchSamples':
              if (!plannedSampleSearch) {
                plannedSampleSearch = true;
                progress?.add({ kind: 'plan', facts: {
                  nextStep: 'look for sounds that fit the requested expression and musical roles',
                  queries: event.args.queries,
                } });
              }
              stage('search');
              break;
            case 'getScore': stage('analysis'); break;
            case 'setCode':
            case 'editCode':
            case 'writeScore':
              arrangingDetails = true;
              stage(repairingCode ? 'repair' : 'composition');
              break;
            case 'validate':
            case 'commit': stage('validation'); break;
          }
        } else if (event.kind === 'tool_result') {
          if (event.name === 'validate' || event.name === 'commit') {
            repairingCode = !event.ok;
            if (repairingCode) stage('repair');
          } else if (event.name === 'analyzeHummingWaveform' || event.name === 'searchSamples') {
            stage('analysis');
          }
        }
        onProgress?.(event);
      },
      trace,
    });
    await progress?.finish();
    const changed = Boolean(result.code && result.code !== current.code);
    const status = result.committed && changed ? 'candidate'
      : changed || ['timeout', 'iteration_limit', 'validation_failed'].includes(result.terminationReason ?? '') ? 'failed'
      : 'no_change';
    if (status !== 'candidate') onProgress?.({ kind: 'code_draft' });
    trace?.({ from: 'session', to: 'router', label: '返回实施结果与证据',
      data: { status, result, implementationNote: explanation } });
    return {
      kind: 'execute',
      created: !hasCode,
      status,
      result,
      // A new piece always gets a reply about the music; a bare "saved" receipt tells the user nothing.
      // So does a result that departs from the brief: the user hears what differs and why.
      synthesize: task.needsSynthesis || Boolean(result.deviation) || !isDemoMode() && (Boolean(humming) || !hasCode)
        ? receipt => answerUser(routerHistory, preparedUserContent, {
          ...receipt,
          task: task.instruction,
          terminationReason: result.terminationReason,
          // Session's next steps, most recommended first; Router turns them into the reply's options.
          ...(receipt.status === 'saved' && result.suggestions?.length && { suggestions: result.suggestions }),
          // Session's account of where the result departs from the brief or its initial plan.
          ...(result.deviation && { deviation: result.deviation }),
          ...(imageReadings.length && { imageReadings: imageFacts.imageReadings }),
          ...(receipt.status === 'saved' && { evidence: inspectSession(task.instruction, { code: result.code }, current) }),
        })
        : undefined,
    };
  }
}

// Re-exported so callers don't need to reach into ../agent/loop directly.
export type { ProgressEvent, RunAgentResult, ConversationTurn } from '../agent/loop';

void getOpenAIToolSchemas;
