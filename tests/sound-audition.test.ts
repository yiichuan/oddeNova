import { afterEach, expect, it, vi } from 'vitest';
import { ScoreTurn } from '../server/codex/score';
import { NativeRouter } from '../server/codex/native-router';
import { audition, parsePicks } from '../server/codex/sound-audition';
import { openAudition } from '../server/codex/sound-retrieval';
import { routeConversation } from '../src/agent/router';
import { defaultRouterSettings } from '../shared/codex-agent';
import { pickerCatalog } from '../music/mcp/samples';
import type { AuditionRequest } from '../shared/codex-audition';

const request: AuditionRequest = { userRequest: '帮我找几个钢琴的音色', task: '钢琴',
  query: {}, previous: [], persona: 'voice' };
const signal = new AbortController().signal;
const pick = (variantId: string) => ({ variantId, label: 'Grand', reason: 'Clear attack' });
const call = (name: string, args: object) => ({
  id: crypto.randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) },
});
const read = (...names: string[]) => call('readSampleDetails', { names });
const result = (...calls: ReturnType<typeof call>[]) => Response.json({
  choices: [{ message: { role: 'assistant', content: null, tool_calls: calls } }],
});
afterEach(() => vi.unstubAllGlobals());

it('opens every preset at C4 without cutting off later groups and allows another register on demand', async () => {
  const lookup = await openAudition(request);
  expect(lookup.allowed.size).toBe(0);
  const names = ['gm_piano', 'steinway', 'kawai', 'piano'];
  const details = lookup.read({ names });
  expect(lookup.allowed.size).toBe(35);
  expect(details.match(/^v\d+\|/gm)).toHaveLength(35);
  expect(details.match(/^v\d+\|\d+\|c4\|/gim)).toHaveLength(35);
  const first = [...lookup.allowed].find(([, v]) => v.sound === 'steinway:0')!;
  expect(first[1].variantId).toBe('e15cec3143d4');
  expect(lookup.read({ names })).toContain('Already opened');
  expect(lookup.read({ names: ['steinway'], pitch: 'C3' })).toMatch(/\|C3\|/i);
  const low = [...lookup.allowed.keys()].at(-1)!;
  expect(low).not.toEqual(first[0]);
  const picked = parsePicks([pick(low), pick(first[0])], lookup.allowed, 3);
  expect(picked.candidates).toEqual([expect.objectContaining({ sound: 'steinway:0', variantId: lookup.allowed.get(low)!.variantId })]);
});

it('removes previous sounds across registers and preserves the displayed order as context', async () => {
  const lookup = await openAudition({ ...request, previous: ['e15cec3143d4', '0442d4c91cb7'],
    query: { different: true, register: 'C3' } });
  expect(lookup.previous).toEqual(['steinway:0', 'gm_piano:12']);
  const details = lookup.read({ names: ['gm_piano', 'steinway', 'kawai', 'piano'] });
  expect(details).not.toMatch(/steinway:0|gm_piano:12"/);
  expect(details).toContain('kawai:0');
  expect(lookup.allowed.size).toBe(33);
  expect(lookup.read({ names: ['steinway'], pitch: 'C5' })).toContain('No eligible');
});

it('rejects malformed rows and unread IDs, and returns only real IDs in model order', async () => {
  const lookup = await openAudition(request);
  lookup.read({ names: ['kawai', 'piano'] });
  const [a, b] = [...lookup.allowed.keys()];
  const parse = (rows: unknown) => parsePicks(rows, lookup.allowed, 5);
  for (const rows of [null, {}, 'invalid', Array(6).fill(pick(a)), [{ ...pick(a), label: 'A'.repeat(49) }],
    [{ ...pick(a), reason: '{bad@sample:fake}' }], [pick('e15cec3143d4')], [pick('v999999')]])
    expect(parse(rows)).toMatchObject({ status: 'unavailable', candidates: [] });
  expect(parse([]).status).toBe('empty');
  expect(parse([pick(b), null, pick(a), pick(b)]).candidates.map(c => c.sound)).toEqual(['piano:0', 'kawai:0']);
  const choices = parse([pick(b), pick(a)]).candidates.map(c => c.variantId);
  const turn = new ScoreTurn({ code: async () => '', replaceCode: vi.fn() },
    { code: '', choices, selectedId: choices[1] }, () => {});
  await expect(turn.choose(2)).resolves.toMatchObject({ id: choices[1], scoreVoiceSound: 'kawai:0' });
  await expect(turn.choose(1)).rejects.toThrow(/selected preview/);
  const other = await openAudition(request);
  expect(parsePicks([pick(a)], other.allowed, 5).status).toBe('unavailable');
});

it.each(['zh', 'en'] as const)('lets the model open arbitrary names and supplement the full stable guide (%s)', async locale => {
  const guide = (await pickerCatalog()).guide;
  const inputs: string[] = [];
  const api = vi.fn(async (_url: string, options: RequestInit) => {
    const { messages, tools, thinking, model } = JSON.parse(String(options.body));
    expect(model).toBe('deepseek-flash');
    expect(thinking).toEqual({ type: 'disabled' });
    expect(tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(['readSampleDetails', 'returnCandidates']);
    expect(messages[1].content).toBe(guide);
    expect(guide.length).toBeGreaterThan(200000);
    expect(messages[2].content).toContain('玻璃');
    expect(messages[0].content).not.toContain('voice-unique');
    inputs.push(JSON.stringify(messages.slice(0, 2)));
    if (inputs.length === 1) return result(read('glockenspiel', 'kawai'), read('steinway'));
    if (inputs.length === 2) {
      expect(messages.at(-1).content).toContain('steinway:0');
      expect(messages.at(-2).content).toContain('glockenspiel:0');
      return result(read('wineglass', 'wineglass_slow'));
    }
    const details = messages.at(-1).content;
    const id = details.match(/^(v\d+)\|.*wineglass_slow:0/m)[1];
    return result(call('returnCandidates', { candidates: [pick(id)] }));
  });
  vi.stubGlobal('fetch', api);
  const driver = vi.fn(async () => '{"reply":"OK"}');
  const router = new NativeRouter(async () => ({ engine: 'codex' }), driver);
  const base = { sessionId: '["user:a","s"]', adminId: 'a', runId: 'r', webTurnId: 't', locale };
  try {
    await router.wake({ ...base, sequence: 1, phase: 'decision', input: '{}' }, signal, vi.fn(), 'dummy');
    const stream = vi.fn();
    const output = await router.wake({ ...base, sequence: 2, phase: 'delivery', input: JSON.stringify({
      audition: { ...request, userRequest: '玻璃一样清脆', persona: 'voice-unique' },
    }) }, signal, stream, 'dummy');
    expect(JSON.parse(output)).toMatchObject({ status: 'ready', candidates: [{ sound: 'wineglass_slow:0' }] });
    expect(stream).not.toHaveBeenCalled();
    expect(driver).toHaveBeenCalledOnce();
    expect(api).toHaveBeenCalledTimes(3);
    expect(new Set(inputs).size).toBe(1);
  } finally { await router.drain(); }
});

it('honors configured model and thinking, stops on cancellation, and never starts a second request', async () => {
  const abort = new AbortController();
  const api = vi.fn(async (_url: string, options: RequestInit) => {
    expect(JSON.parse(String(options.body))).toMatchObject({
      model: 'deepseek-v4-pro', thinking: { type: 'enabled' }, reasoning_effort: 'high',
    });
    expect(options.signal).toBe(abort.signal);
    abort.abort();
    return result(read('steinway'));
  });
  vi.stubGlobal('fetch', api);
  await expect(audition(request, true, abort.signal, { model: 'deepseek-v4-pro', effort: 'high' }, 'dummy')).rejects.toThrow();
  expect(api).toHaveBeenCalledOnce();
});

it('stops repeated invalid requests without authorizing guessed playback', async () => {
  const api = vi.fn(async () => result(call('returnCandidates', { candidates: [pick('v1')] })));
  vi.stubGlobal('fetch', api);
  const preview = await audition(request, true, signal, defaultRouterSettings.delivery, 'dummy');
  expect(preview).toMatchObject({ status: 'unavailable', candidates: [] });
  expect(api).toHaveBeenCalledTimes(2);
});

it.each([true, false])('limits Codex Agent inspect to audition context, without keyword filters (hasCode=%s)', async hasCode => {
  const result = await routeConversation({ bindRouterReader() {}, async chatWithTools(_, tools) {
    const schemas = tools.map(t => t.function);
    const properties = schemas.find(s => s.name === 'inspectSession')?.parameters.properties;
    expect(properties).toHaveProperty('register');
    for (const field of ['character', 'avoid', 'instruments']) expect(properties).not.toHaveProperty(field);
    expect(schemas.find(s => s.name === 'executeSession')?.parameters.properties).not.toHaveProperty('register');
    return { content: null, toolCalls: [{ id: 'i', name: 'inspectSession', arguments: JSON.stringify({
      question: 'piano', includeSoundCandidates: true, register: 'C3', count: 3,
    }) }] };
  } }, [], 'piano', { hasCode, hasHumming: false });
  expect(result).toMatchObject({ kind: 'inspect', audition: { register: 'C3', count: 3 } });
});
