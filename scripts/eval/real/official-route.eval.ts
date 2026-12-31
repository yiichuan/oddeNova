// The official route to AI Gateway, live: the app's own OpenAI-protocol caller
// (role, token, reasoning pieces put back together and sent back) through the
// official proxy handler (role → model, request rewritten) to AI Gateway, over
// several rounds of tool calls. Sign-in and the console database are stubbed.
//
//   EVAL_REAL=1 npx vitest run --config vitest.eval.config.ts scripts/eval/real/official-route.eval.ts
//   EVAL_MODELS=anthropic/claude-fable-5.2,moonshotai/kimi-k3.1-pro to pick models

import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EnvHttpProxyAgent } from 'undici';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { ChatMsg } from '../../../src/agent/loop';

function readEnv(file: string, keys: string[]) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1] in process.env || !keys.includes(match[1])) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
readEnv(path.resolve('.env.local'), ['AI_GATEWAY_API_KEY']);
const enabled = process.env.EVAL_REAL === '1' && Boolean(process.env.AI_GATEWAY_API_KEY);
const MODELS = process.env.EVAL_MODELS?.split(',').map(item => item.trim()) ?? [
  'anthropic/claude-fable-5.2', 'google/gemini-4-carbon', 'openai/gpt-6.2-sol', 'moonshotai/kimi-k3.1-pro', 'deepseek/deepseek-v4.1-flash',
];

vi.mock('../../../server/session-utils', () => ({
  requireAuthUser: async () => ({ id: 'live-test-user' }),
  authenticateUser: async () => null,
}));
vi.mock('../../../server/console-store', async importOriginal => ({
  ...await importOriginal<typeof import('../../../server/console-store')>(),
  readConsoleSettings: async () => ({ models: {} }),
  takeAiGatewayRequest: async () => true,
}));
vi.mock('../../../src/services/auth-service', () => ({ getAccessToken: async () => 'live-test-token' }));
vi.mock('../../../src/services/llm-config', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/services/llm-config')>(),
  getActiveModelConfig: () => ({ provider: 'official', protocol: 'openai', baseURL: 'http://proxy.test/api/official/v1', apiKey: 'official-proxy', model: 'deepseek-flash' }),
}));

/** The proxy handler answering the app's requests, as Vercel would. */
async function viaProxy(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const { default: handler } = await import('../../../api/official/v1/chat/completions');
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  const req = { method: 'POST', body: JSON.parse(String(init?.body)), query: Object.fromEntries(url.searchParams), headers } as unknown as VercelRequest;
  let status = 200;
  const sent: Record<string, string> = {};
  const chunks: string[] = [];
  const res = {
    headersSent: false,
    status(code: number) { status = code; return this; },
    setHeader(name: string, value: string) { sent[name.toLowerCase()] = value; return this; },
    json(body: unknown) { sent['content-type'] = 'application/json'; chunks.push(JSON.stringify(body)); return this; },
    write(chunk: unknown) { chunks.push(String(chunk)); return true; },
    end(chunk?: unknown) { if (chunk) chunks.push(String(chunk)); return this; },
  };
  await handler(req, res as unknown as VercelResponse);
  return new Response(chunks.join(''), { status, headers: sent });
}

vi.mock('openai', async importOriginal => {
  const real = await importOriginal<typeof import('openai')>();
  class ProxiedOpenAI extends real.default {
    constructor(options: ConstructorParameters<typeof real.default>[0]) {
      super({ ...options, fetch: viaProxy as typeof fetch });
    }
  }
  return { ...real, default: ProxiedOpenAI };
});

// What reached AI Gateway, to check the rewrite.
const upstream: Record<string, unknown>[] = [];
const realFetch = globalThis.fetch;
const dispatcher = new EnvHttpProxyAgent();
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('https://ai-gateway.vercel.sh/')) upstream.push(JSON.parse(String(init?.body)));
  return realFetch(input, { ...init, dispatcher } as RequestInit);
}) as typeof fetch;

const CHORDS: Record<string, string> = { '1': 'Fmaj7', '2': 'Em7', '3': 'Dm9', '4': 'G13' };
const TOOLS = [{
  type: 'function' as const,
  function: {
    name: 'getChord',
    description: 'The chord of one bar of the progression.',
    parameters: { type: 'object', properties: { bar: { type: 'integer', minimum: 1, maximum: 4 } }, required: ['bar'] },
  },
}];
const PROMPT = 'You are arranging a 4-bar progression. Look up the chord of each bar with getChord, one call per bar and one bar per turn, '
  + 'thinking about the voice leading before each next call. Then answer with the four chords in order and one sentence on a bass line that connects them.';

interface Round { reasoning: number; details: string; signed: boolean; tools: string; echoed: number }

async function session(model: string) {
  process.env.OFFICIAL_SESSION_MODEL = `gateway:${model}`;
  const { getActiveLLMCaller, resetClient } = await import('../../../src/services/llm');
  resetClient();
  const llm = getActiveLLMCaller({ role: 'session' });
  const messages: ChatMsg[] = [{ role: 'system', content: PROMPT }, { role: 'user', content: 'Go.' }];
  const rounds: Round[] = [];
  const start = upstream.length;
  for (let round = 0; round < 8; round++) {
    let shown = 0;
    const response = await llm.chatWithTools(messages, TOOLS, undefined, delta => { shown += delta.length; }, undefined, true, 'medium');
    const details = response.reasoning_details ?? [];
    const sentBack = upstream.at(-1)?.messages as Record<string, unknown>[] | undefined;
    rounds.push({
      reasoning: shown,
      details: [...new Set(details.map(detail => String(detail.type)))].join(', ') || '—',
      signed: details.some(detail => detail.signature || detail.data),
      tools: response.toolCalls.map(call => `${call.name}(${call.arguments})`).join(' ') || '—',
      echoed: sentBack?.filter(message => Array.isArray(message.reasoning_details)).length ?? 0,
    });
    messages.push({
      role: 'assistant',
      content: response.content,
      ...(response.reasoning_content ? { reasoning_content: response.reasoning_content } : {}),
      ...(response.reasoning_details?.length ? { reasoning_details: response.reasoning_details } : {}),
      ...(response.toolCalls.length && {
        tool_calls: response.toolCalls.map(call => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.arguments } })),
      }),
    });
    if (!response.toolCalls.length) return { answer: response.content ?? '', rounds, requests: upstream.slice(start) };
    for (const call of response.toolCalls) {
      const bar = String((JSON.parse(call.arguments || '{}') as { bar?: number }).bar);
      messages.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: JSON.stringify({ bar, chord: CHORDS[bar] ?? 'none' }) });
    }
  }
  return { answer: '(no answer in 8 rounds)', rounds, requests: upstream.slice(start) };
}

describe.skipIf(!enabled)('official route to AI Gateway, live', () => {
  it('runs a multi-round tool session on each model through the proxy', async () => {
    const lines: string[] = [];
    const outcomes: Record<string, boolean> = {};
    for (const model of MODELS) {
      try {
        const { answer, rounds, requests } = await session(model);
        const first = requests[0] ?? {};
        const rewritten = first.model === model && 'reasoning' in first && !('thinking' in first) && !('temperature' in first);
        const allChords = Object.values(CHORDS).every(chord => answer.includes(chord));
        // A model that returns reasoning pieces must get them back on every later round.
        const returned = rounds.some(round => round.details !== '—');
        const echoedEveryRound = rounds.every((round, index) => !returned || index === 0 || round.echoed >= Math.min(index, rounds.slice(0, index).filter(r => r.details !== '—').length));
        outcomes[model] = rewritten && allChords && echoedEveryRound;
        lines.push(`## ${model} ${outcomes[model] ? '✅' : '❌'}`, '',
          `- 发给 AI Gateway 的请求：model=${String(first.model)}，reasoning=${JSON.stringify(first.reasoning)}，改写正确=${rewritten}`,
          `- 最终回答含 4 个和弦：${allChords}`, `- 回答：${answer.replace(/\s+/g, ' ').slice(0, 300)}`, '',
          '| 轮 | 显示的思考字数 | reasoning_details 类型 | 带签名/加密 | 工具调用 | 本轮请求里带回的 reasoning_details 条数 |', '|---|---|---|---|---|---|',
          ...rounds.map((round, index) => `| ${index + 1} | ${round.reasoning} | ${round.details} | ${round.signed ? '是' : '否'} | ${round.tools} | ${round.echoed} |`), '');
      } catch (error) {
        outcomes[model] = false;
        lines.push(`## ${model} ❌`, '', `出错：${String(error).slice(0, 600)}`, '');
      }
    }
    const out = path.resolve('scripts/eval/real/official-route/out');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'report.md'), ['# 官方代理 → AI Gateway 实测', '', ...lines].join('\n'));
    console.log(JSON.stringify(outcomes, null, 2));
    expect(outcomes).toEqual(Object.fromEntries(MODELS.map(model => [model, true])));
  });
});
