import { conductConversation, type ConversationRequest, type ConversationResult, type MusicRequest } from './conversation';
import { describeImages } from './image-understanding';
import { openAIUsage, anthropicUsage, withoutCacheHints } from './llm-usage';
import { createSampleRetriever } from '../agent/sample-retriever';
import { getAccessToken } from './auth-service';
import { mergeReasoningDetails, type ReasoningDetail } from './reasoning-details';
import { traceModel } from '../lib/agent-trace';
import { SESSION_EXECUTION_PROMPT } from '../prompts/session-execution';
import { readHummingTake } from './humming-reader';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { buildSystemPrompt, resolvePersonaBlock } from '../prompts/build-system-prompt';
import { PLAN_SHAPE } from '../prompts/active';
import {
  runAgentLoop,
  type ChatMsg, type LLMCaller, type RunAgentResult,
  type ServedBy,
  type ThinkingBlock,
  type ThinkingLevel
} from '../agent/loop';
import {
  getOpenAIToolSchemas,
} from '../agent/tools';
import { getActiveModelConfig, getSelectedThinkingLevel } from './llm-config';
import { readWebPage as fetchWebPage, readWebImage as inspectWebImage, searchWeb as fetchWebSearch } from './web-reader';
import { isWebSearchEnabled } from '../lib/web-search-preference';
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
import { findCandidateSound } from '../lib/conversation-sounds';
export type { ConversationRequest, ConversationResult, EarlierHumming, SessionExecutionTask, ExecutionStatus, ExecutionReceipt } from './conversation';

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
export type CallerRole = 'router' | 'session' | 'samples' | 'humming';

/**
 * Per-request options for the official proxy: the role, and the signed-in
 * user's token, which a role routed to AI Gateway requires.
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
      // for; each chunk names the model that answered.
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

/** Runs the Session Agent on a Router task: neutral execution prompt and structured progress. */
async function executeBuiltInSession({
  instruction, currentCode, preparedUserContent, preparedHistory, enableThinking,
  onProgress, moodContext, signal, conversationHistory, trace, demoInstruction, selectedSound, readers,
  scoreSource, locale,
}: MusicRequest): Promise<RunAgentResult> {
  signal?.throwIfAborted();
  const musicPrompt = buildSystemPrompt({
    moodContext,
    executionOnly: true,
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
    model ? traceModel(sampleCaller, trace, 'session', '选音助手模型', model) : sampleCaller,
    {
      signal, locale, onUsage: usage => {
        retrievalUsage.inputTokens += usage.inputTokens;
        retrievalUsage.outputTokens += usage.outputTokens;
        retrievalUsage.cachedInputTokens += usage.cachedInputTokens ?? 0;
        retrievalUsage.cacheCreationInputTokens += usage.cacheCreationInputTokens ?? 0;
        retrievalUsage.calls++;
      },
    },
  );
  const result = await runAgentLoop({
    sampleSearch, selectedSound, readers,
    // Loaded on use: the audio service is heavy and only the query is needed here.
    sounding: async (code, cycles) => (await import('./strudel')).soundingEvents(code, cycles),
    preparedUserContent,
    preparedHistory,
    instruction,
    initialCode: currentCode,
    scoreSource,
    locale,
    systemPrompt: musicPrompt + '\n' + SESSION_EXECUTION_PROMPT[locale],
    planShape: PLAN_SHAPE,
    delegated: true,
    llm: model ? traceModel(llm, trace, 'session', '创作 Agent 模型', model) : llm,
    trace,
    onProgress,
    signal,
    conversationHistory,
    enableThinking,
    // A Router task's reasoning is never shown or passed to Router, so Session
    // thinks only in the rounds that write or repair the score.
    thinkingRounds: 'writing',
    thinkingLevel: getSelectedThinkingLevel(),
  });
  return { ...result, retrievalUsage };
}

export async function runConversationTurn(request: ConversationRequest): Promise<ConversationResult> {
  const persona = getActivePersonaSync();
  return conductConversation(request, {
    demo: isDemoMode(),
    voice: locale => resolvePersonaBlock(persona, locale),
    defaultRouter: () => {
      const caller = getActiveLLMCaller({ disableDeepSeekThinking: true, role: 'router' });
      return request.trace ? traceModel(caller, request.trace, 'router', '对话 Agent 模型', getActiveModelConfig()) : caller;
    },
    executeBuiltInSession,
    webEnabled: request.codexResearch?.scope.web ?? isWebSearchEnabled(),
    web: { search: fetchWebSearch, page: fetchWebPage, image: inspectWebImage },
    describeImages, readHummingTake, findCandidateSound,
    soundingEvents: async (code, bars) => (await import('./strudel')).soundingEvents(code, bars),
  });
}

// Re-exported so callers don't need to reach into ../agent/loop directly.
export type { ProgressEvent, RunAgentResult, ConversationTurn } from '../agent/loop';

void getOpenAIToolSchemas;
