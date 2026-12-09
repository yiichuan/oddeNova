// Re-runs one user request through Router and Session as the app does, several
// times, and keeps the whole process: Router's brief and depth, every Session
// round (whether it thought, how long it took, its reasoning, its tool calls)
// and every tool result, including writeScore's readout and warnings.
//
//   EVAL_REAL=1 npx vitest run --config vitest.eval.config.ts scripts/eval/real/melody-rerun.eval.ts
//   (EVAL_TASK sets the request, EVAL_RUNS the number of runs, EVAL_LABEL the output folder)
//
// Session progress goes through Router's narration as in the app, and each
// narrated row is kept beside the facts it was written from.
// Router and Session both run on DeepSeek-V4.1-Flash through OpenRouter, the
// key being OPENROUTER_API_KEY in .env.local. Router runs without thinking;
// Session thinks as the app's delegated runs do: in writing rounds for full
// work, only to repair for light work, at medium effort.
// Output: scripts/eval/real/score-first/out/<label>/ with run-N.json (the
// process), run-N.strudel.js (the committed code) and links.md (strudel.cc).

import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createOpenAICaller } from './openai-caller';
import { runAgentLoop, type ChatMsg, type LLMCaller } from '../../../src/agent/loop';
import { routeConversation } from '../../../src/agent/router';
import { createRouterProgress } from '../../../src/agent/router-progress';
import type { RouterProgress, SessionProgress } from '../../../src/agent/progress';
import { createSampleRetriever } from '../../../src/agent/sample-retriever';
import { validateCommittedCode } from '../../../src/agent/tools';
import { buildSystemPrompt } from '../../../src/prompts/build-system-prompt';
import { SESSION_EXECUTION_PROMPT } from '../../../src/prompts/session-execution';

function readEnv(file: string, keys: string[]) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1] in process.env || !keys.includes(match[1])) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
readEnv(path.resolve('.env.local'), ['OPENROUTER_API_KEY']);

const MODEL = 'deepseek/deepseek-v4.1-flash-1017';
const openrouter = { baseUrl: 'https://openrouter.ai/api/v1', apiKey: process.env.OPENROUTER_API_KEY || '' };
const task = process.env.EVAL_TASK || '一段 15 秒的钢琴曲，主题是“清晨”';
const runs = Math.max(1, Number(process.env.EVAL_RUNS) || 5);
const label = process.env.EVAL_LABEL || `melody-rerun-${new Date().toISOString().slice(0, 10)}`;
const enabled = process.env.EVAL_REAL === '1' && Boolean(openrouter.apiKey);

interface Round {
  index: number;
  thinking: boolean;
  seconds: number;
  outputTokens?: number;
  /** Tool results the round was given, as the model read them. */
  toolResults: { name?: string; content: string }[];
  reasoning?: string | null;
  content?: string | null;
  toolCalls: { name: string; arguments: unknown }[];
}

/** Wraps a caller so every round is kept: what it was given, whether it thought, what it answered. */
function recording(base: LLMCaller, rounds: Round[]): LLMCaller {
  let seen = 0;
  return {
    async chatWithTools(messages, tools, onText, onReasoning, signal, enableThinking = true, ...rest) {
      const fresh = messages.slice(seen).filter((message: ChatMsg) => message.role === 'tool');
      seen = messages.length + 1;
      const started = Date.now();
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await base.chatWithTools(messages, tools, onText, onReasoning, signal, enableThinking, ...rest);
          rounds.push({
            index: rounds.length + 1,
            thinking: enableThinking,
            seconds: Math.round((Date.now() - started) / 100) / 10,
            outputTokens: response.usage?.outputTokens,
            toolResults: fresh.map(message => ({ name: message.name, content: String(message.content ?? '') })),
            reasoning: response.reasoning_content,
            content: response.content,
            toolCalls: response.toolCalls.map(call => {
              try { return { name: call.name, arguments: JSON.parse(call.arguments) }; } catch { return { name: call.name, arguments: call.arguments }; }
            }),
          });
          return response;
        } catch (error) {
          const status = (error as { status?: number }).status;
          if (attempt >= 4 || (status !== undefined && status !== 429 && status < 500)) throw error;
          await new Promise(resolve => setTimeout(resolve, 10_000 * (attempt + 1)));
        }
      }
    },
  };
}

function strudelLink(code: string): string {
  const compact = code.split('\n')
    .map(line => line.trim().replace(/ {2,}/g, ' '))
    .filter(line => line && !line.startsWith('//') && !/^\/\*.*\*\/$/.test(line))
    .join('\n');
  return `https://strudel.cc/#${Buffer.from(`${compact}\n`, 'utf8').toString('base64')}`;
}

async function runOnce(take: number) {
  const started = Date.now();
  const router = createOpenAICaller({ ...openrouter, model: MODEL, maxTokens: 8000, openrouterReasoning: { effort: 'medium' } });
  const decision = await routeConversation(router, [], task, { hasCode: false, hasHumming: false });
  if (decision.kind !== 'execute') return { take, decision, rounds: [], code: '', seconds: (Date.now() - started) / 1000 };
  const depth = decision.task.depth;
  const brief = JSON.stringify({ task: decision.task.instruction, depth, waveformAvailable: false });
  const rounds: Round[] = [];
  // Narration as the app runs it: session progress, minus non-tool rows while repairing, through Router.
  const facts: SessionProgress[] = [];
  const narrated: RouterProgress[] = [];
  const narration = createRouterProgress(router, task, { name: 'oddeNova' }, new AbortController().signal, entry => { narrated.push(entry); });
  let repairing = false;
  const music = recording(createOpenAICaller({ ...openrouter, model: MODEL, maxTokens: 65536, openrouterReasoning: { effort: 'medium' } }), rounds);
  const result = await runAgentLoop({
    instruction: brief,
    initialCode: '',
    locale: 'zh',
    systemPrompt: buildSystemPrompt({ executionOnly: true, locale: 'zh' }) + '\n' + SESSION_EXECUTION_PROMPT,
    delegated: true,
    llm: music,
    sampleSearch: createSampleRetriever(createOpenAICaller({ ...openrouter, model: MODEL, maxTokens: 8000, openrouterReasoning: { effort: 'low' } })),
    enableThinking: true,
    thinkingRounds: depth === 'light' ? 'repair' : 'writing',
    thinkingLevel: 'medium',
    timeoutMs: 20 * 60_000,
    onProgress: event => {
      if (event.kind === 'session_progress') {
        if (repairing && event.entry.kind !== 'tool') return;
        facts.push(event.entry);
        narration.add(event.entry);
      } else if (event.kind === 'tool_result' && (event.name === 'validate' || event.name === 'commit')) {
        repairing = !event.ok;
      }
    },
  });
  await narration.finish();
  const check = result.code.trim() ? await validateCommittedCode(result.code, true) : { ok: false, error: 'no code' };
  return {
    take, decision, brief, depth, rounds, facts, narrated, code: result.code, committed: result.committed,
    valid: check.ok, error: check.ok ? undefined : String((check as { error?: unknown }).error).slice(0, 400),
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

describe.skipIf(!enabled)('melody rerun', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('/sample-annotations/')) {
        return new Response(fs.readFileSync(path.resolve('public', url.slice(1))), { headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input, init);
    }) as typeof fetch;
  });

  it('runs the request and keeps every round', async () => {
    const results = await Promise.all(Array.from({ length: runs }, (_, k) => runOnce(k + 1).catch(error => ({ take: k + 1, error: String(error) }))));
    const out = path.resolve('scripts/eval/real/score-first/out', label);
    fs.mkdirSync(out, { recursive: true });
    for (const result of results) {
      fs.writeFileSync(path.join(out, `run-${result.take}.json`), JSON.stringify(result, null, 2));
      if ('code' in result && result.code) fs.writeFileSync(path.join(out, `run-${result.take}.strudel.js`), result.code);
    }
    fs.writeFileSync(path.join(out, 'links.md'), [
      `# ${task}（${label}）`, '',
      ...results.map(result => 'code' in result && result.code
        ? `- 第 ${result.take} 次（${result.seconds}s）：[strudel.cc](${strudelLink(result.code)})`
        : `- 第 ${result.take} 次：没有代码（${'error' in result ? result.error : 'no execute'}）`),
    ].join('\n'));
    console.log(`Wrote ${out}`);
    expect(results.length).toBe(runs);
  });
});
