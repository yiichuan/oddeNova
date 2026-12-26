import { AI_GATEWAY_BASE_URL } from './ai-gateway.js';
// A short check that a model works the way the agent uses it, run by the
// console before a model is saved: several rounds of tool calls with the
// model's reasoning sent back each round, through the same request rewrite the
// proxy uses. It runs on the server, so it also shows whether the model can be
// reached from the deployment's region.

import { toAiGatewayBody, type OfficialRoute } from './official-model-route.js';

const DEEPSEEK_URL = 'https://api.deepseek.com/v1/chat/completions';
const AI_GATEWAY_URL = AI_GATEWAY_BASE_URL + '/chat/completions';
const PROBE_TIMEOUT_MS = 150_000;
const MAX_ROUNDS = 7;

const CHORDS: Record<string, string> = { 1: 'Fmaj7', 2: 'Em7', 3: 'Dm9', 4: 'G13' };
const TOOLS = [{
  type: 'function',
  function: {
    name: 'getChord',
    description: 'The chord of one bar of the progression.',
    parameters: { type: 'object', properties: { bar: { type: 'integer', minimum: 1, maximum: 4 } }, required: ['bar'] },
  },
}];
const PROMPT = 'You are arranging a 4-bar progression. Look up the chord of each bar with getChord, one call per bar and one bar per turn, '
  + 'thinking briefly about the voice leading before each next call. Then answer with the four chords in order and one sentence on a bass line that connects them.';

export interface ProbeRound {
  toolCalls: string[];
  /** Whether the model returned reasoning this round. */
  reasoned: boolean;
  /** Reasoning pieces returned to be sent back (AI Gateway). */
  details: number;
}

export interface ProbeResult {
  ok: boolean;
  durationMs: number;
  rounds: ProbeRound[];
  answer?: string;
  error?: string;
}

type Message = Record<string, unknown>;

export async function probeModel(
  route: OfficialRoute,
  keys: { gateway?: string; deepseek?: string },
  send: typeof fetch = fetch,
): Promise<ProbeResult> {
  const started = Date.now();
  const rounds: ProbeRound[] = [];
  const key = route.upstream === 'gateway' ? keys.gateway : keys.deepseek;
  if (!key) return { ok: false, durationMs: 0, rounds, error: `${route.upstream === 'gateway' ? 'AI_GATEWAY_API_KEY' : 'OFFICIAL_API_KEY'} is not configured` };
  const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  const messages: Message[] = [{ role: 'system', content: PROMPT }, { role: 'user', content: 'Go.' }];
  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      // Written as the app writes a Session request, then rewritten as the proxy would.
      const asSent = {
        model: route.model ?? 'deepseek-flash', messages, tools: TOOLS, tool_choice: 'auto', stream: false,
        max_tokens: 8000, thinking: { type: 'enabled' }, reasoning_effort: 'low',
      };
      const body = route.upstream === 'gateway' ? toAiGatewayBody(asSent, route, 8000) : asSent;
      const response = await send(route.upstream === 'gateway' ? AI_GATEWAY_URL : DEEPSEEK_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      const text = await response.text();
      if (!response.ok) {
        let message = text.slice(0, 300);
        try { message = String((JSON.parse(text) as { error?: { message?: unknown } }).error?.message ?? message).slice(0, 300); } catch { /* keep text */ }
        return { ok: false, durationMs: Date.now() - started, rounds, error: `${response.status}: ${message}` };
      }
      const reply = (JSON.parse(text) as { choices?: { message?: Message }[] }).choices?.[0]?.message ?? {};
      const calls = Array.isArray(reply.tool_calls) ? reply.tool_calls as { id: string; function: { name: string; arguments: string } }[] : [];
      const details = Array.isArray(reply.reasoning_details) ? reply.reasoning_details : [];
      rounds.push({
        toolCalls: calls.map(call => `${call.function.name}(${call.function.arguments})`),
        reasoned: Boolean(reply.reasoning || reply.reasoning_content || details.length),
        details: details.length,
      });
      messages.push({
        role: 'assistant',
        content: reply.content ?? null,
        ...(reply.reasoning_content ? { reasoning_content: reply.reasoning_content } : { reasoning_content: '' }),
        ...(details.length && { reasoning_details: details }),
        ...(calls.length && { tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: call.function })) }),
      });
      if (!calls.length) {
        const answer = String(reply.content ?? '');
        const missing = Object.values(CHORDS).filter(chord => !answer.includes(chord));
        return {
          ok: rounds.length >= 3 && !missing.length,
          durationMs: Date.now() - started,
          rounds,
          answer: answer.slice(0, 600),
          ...(missing.length ? { error: `The answer leaves out ${missing.join(', ')}` }
            : rounds.length < 3 ? { error: 'The model answered without looking the chords up' } : {}),
        };
      }
      for (const call of calls) {
        let bar = '';
        try { bar = String((JSON.parse(call.function.arguments || '{}') as { bar?: unknown }).bar); } catch { /* unknown bar */ }
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ bar, chord: CHORDS[bar] ?? 'none' }) });
      }
    }
    return { ok: false, durationMs: Date.now() - started, rounds, error: `No answer after ${MAX_ROUNDS} rounds` };
  } catch (error) {
    return { ok: false, durationMs: Date.now() - started, rounds, error: error instanceof Error ? error.name === 'TimeoutError' ? 'Timed out' : error.message.slice(0, 300) : 'Request failed' };
  }
}
