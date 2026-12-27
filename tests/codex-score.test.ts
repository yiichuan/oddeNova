import { it, expect, vi } from 'vitest';
import * as headless from '../music/runtime/headless';
import { encodeWav16 } from '../src/lib/wav';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentTools } from '../music/mcp/agent';
import { runMusicJob } from '../server/codex/audio';
import { ScoreTurn } from '../server/codex/score';
import { musicEndpoint, musicOperation } from '../server/codex/music-tools';
import { layersByName } from '../src/agent/score-integrity';
import type { ScoreEvent } from '../src/lib/codex-progress';

const abc = 'M:4/4\nL:1/8\nQ:1/4=96\nK:C\nV:keys sound=triangle gain=0.3\nC2 E2 G3 z |';
const drums = 'M:4/4\nV:kick sound=bd\nX... .... x... .... |';
const plan = { form: [{ name: '呼应', bars: 1, about: '鼓声给电钢琴留出空间' }] };
const initial = (text = '') => {
  let code = '';
  const events: ScoreEvent[] = [];
  const project = { code: async () => code, replaceCode: async (next: string) => { code = next; } };
  const turn = new ScoreTurn(project, { code, text }, e => events.push(e));
  return { project, events, turn };
};

it('keeps form, original voices and grid alongside the candidate and protects the score body', async () => {
  const { project, turn, events } = initial();
  await expect(turn.command({ mode: 'write', abc })).rejects.toThrow(/plan/);
  expect(() => turn.check('stack(note("c4"))')).toThrow(/music score/);
  expect(() => turn.check('s("bd sd")')).toThrow(/music score/);
  await expect(turn.command({ mode: 'write', plan })).rejects.toThrow();
  expect(events).toEqual([]);
  expect(await project.code()).toBe('');
  await turn.command({ mode: 'write', plan: { ...plan, harmony: '| C |' }, abc, drums });
  expect(events[0]).toMatchObject({ type: 'form', bpm: 96, chords: ['C'] });
  const code = await project.code();
  expect(events.map(e => e.type)).toEqual(['form', 'scoreWritten', 'draft']);
  expect(() => turn.check(code.replace('E4@2', 'F4@2'))).toThrow(/KEYS/);
  await turn.command({ mode: 'finish', details: {
    layerNotes: [{ layer: 'KEYS', note: '钢琴' }, { layer: 'other', note: '错层' }],
    suggestions: ['加低音', null, '做变奏'],
  } });
  expect(turn.check(code)).toMatchObject({
    intent: { form: [{ name: '呼应', from: 1, to: 1 }] },
    scoreSource: { voices: { KEYS: expect.stringContaining('C2 E2') }, drums: { voices: { KICK: expect.any(String) } } },
    layerNotes: { KEYS: '钢琴' }, suggestions: ['加低音', '做变奏'],
  });
  expect(turn.check(code.replace('setcpm(24)', 'setcpm(26)')).suggestions).toBeUndefined();
});

it('writes hand edits back before the next turn and retains wrappers, tempo, and untouched drums', async () => {
  const { project, turn } = initial();
  await turn.command({ mode: 'write', plan, abc, drums });
  const original = await project.code();
  const code = original.replace('E4@2', 'F4@2').replace('.gain(0.3)', '.gain(0.4).late(1/8)').replace('setcpm(24)', 'setcpm(28)');
  await project.replaceCode(code);
  const next = new ScoreTurn(project, { ...turn.check(original), code }, () => {});
  const show = next.view(code);
  expect(show.abc).toContain('F2');
  expect(show.abc).toContain('gain=0.4');
  expect(show.abc).toContain('Q:1/4=112');
  await next.command({ mode: 'write', abc: 'V:keys sound=triangle gain=0.4\nC2 F2 A3 z |' });
  const changed = await project.code();
  expect(changed).toContain('.late(1/8)');
  expect(changed).toContain('setcpm(28)');
  expect(layersByName(changed).KICK).toBe(layersByName(original).KICK);
  expect(next.check(changed).scoreSource?.voices.KEYS).toContain('F2 A3');
});

it('rejects empty, ambiguous, oversized and malformed form input without changing the piece', async () => {
  const { turn, project, events } = initial();
  for (const value of [null, {}, { form: [] }, { form: [{ name: 'A', bars: 'four' }] },
    { form: [{ name: 'A'.repeat(101), bars: 1 }] }, { form: [{ name: 'A', bars: -1 }] }]) {
    await expect(turn.command({ mode: 'write', abc, plan: value })).rejects.toThrow();
  }
  expect(events).toHaveLength(0);
  expect(await project.code()).toBe('');
});

it('reports independent plan errors together before writing music or publishing progress', async () => {
  const { project, turn, events } = initial();
  const invalid = { ...plan, lead: { instrument: 'gm_flute' }, motif: { detail: 'opening figure' } };
  const report = vi.fn();
  await expect(musicOperation(project, turn, { mode: 'score', plan: invalid, abc }, { report }))
    .rejects.toThrow(/plan\.lead needs voice[\s\S]*plan\.motif needs voice .*and bars/);
  expect(events).toEqual([]);
  expect(await project.code()).toBe('');
  expect(report.mock.calls.flat()).toEqual([
    { type: 'musicStep', action: 'score', started: true },
    { type: 'musicStep', action: 'failed' },
  ]);
  const fixed = { ...plan, lead: { voice: 'KEYS' }, motif: { voice: 'KEYS', bars: [1] } };
  await musicOperation(project, turn, { mode: 'score', plan: fixed, abc });
  expect(turn.check(await project.code()).intent).toMatchObject({ lead: 'KEYS', motif: fixed.motif });
});

it('routes score operations through authenticated MCP without granting audio access', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nova-score-'));
  const file = join(dir, 'music.strudel');
  const events: ScoreEvent[] = [];
  const turn = new ScoreTurn({
    code: () => readFile(file, 'utf8'), replaceCode: code => writeFile(file, code),
  }, { code: '' }, e => events.push(e));
  try {
    await writeFile(file, '');
    const activity = vi.fn();
    const endpoint = await musicEndpoint(turn.project, turn, true, new AbortController().signal, { listening: false, pages: false }, activity);
    try {
      const { url, headers } = endpoint.config.mcpServers.nova;
      expect((await fetch(url, { method: 'POST' })).status).toBe(404);
      endpoint.setOwner('main');
      const rpc = async (method: string, args = {}) => (await (await fetch(url, {
        method: 'POST', headers, body: JSON.stringify({ id: 1, method, params: { name: 'music', _meta: { threadId: 'main' }, arguments: args } }),
      })).json()).result;
      const { tools } = await rpc('tools/list');
      expect(tools.map((tool: { name: string }) => tool.name)).toEqual(['music', 'getPickedSamples']);
      expect(tools[0].inputSchema.properties.plan.properties).toMatchObject({
        form: { minItems: 1 }, lead: { required: ['voice'] },
        motif: { required: ['voice', 'bars'], properties: { bars: { minItems: 1, items: { minimum: 1 } } } },
      });
      expect(tools[0].inputSchema.properties).not.toHaveProperty('core');
      const modes = tools[0].inputSchema.properties.mode.enum;
      expect(modes).not.toContain('page');
      expect(modes).not.toContain('feedback');
      expect(modes).toEqual(['samples', 'score', 'mix', 'edit', 'piece', 'validate']);
      expect(tools[0].description).not.toContain('render');
      for (const key of ['start', 'seconds', 'purpose', 'issue', 'userRequest', 'feedback'])
        expect(tools[0].inputSchema.properties).not.toHaveProperty(key);
      expect((await rpc('tools/call', { mode: 'render' })).content[0].text).toContain('invalid mode');
      for (const mode of ['show', 'edit', 'knowledge', 'inspect', 'plan', 'write', 'finish', 'tempo']) {
        expect((await rpc('tools/call', { mode })).isError).toBe(true);
      }
      const call = async (args: object) => {
        const result = await rpc('tools/call', args);
        expect(result.isError).toBeFalsy();
        return JSON.parse(result.content[0].text);
      };
      expect((await rpc('tools/call', { mode: 'samples', query: 'gm_epiano1' })).isError).toBe(true);
      expect((await rpc('tools/call', { mode: 'score', plan })).isError).toBe(true);
      expect(activity.mock.calls.slice(-2).map(([step]) => step)).toMatchObject([
        { kind: 'music score', stage: 'started' },
        { kind: 'music score', stage: 'completed', error: 'Send plan with abc or drums' },
      ]);
      expect((await rpc('tools/call', { mode: 'score', plan, abc, details: 'oops' })).isError).toBe(true);
      expect(await turn.project.code()).toBe('');
      await call({ mode: 'score', plan, abc, details: { suggestions: ['加入钢琴'] } });
      expect(turn.view(await turn.project.code()).abc).toContain('C2 E2');
      expect(turn.check(await turn.project.code()).suggestions).toEqual(['加入钢琴']);
    } finally { await endpoint.close(); }
    expect(turn.check(await readFile(file, 'utf8')).scoreSource?.voices.KEYS).toBeTruthy();
    expect(events.map(e => e.type)).toEqual(['form', 'scoreWritten', 'draft']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 20000);

it('reports the score by voice and compares only changed bars and controls', async () => {
  const { turn, events } = initial();
  const melody = abc.replace('C2 E2 G3 z |', 'C2 E2 G4 | D8 |');
  await turn.command({ mode: 'write', plan: { form: [{ name: 'A', bars: 2 }] }, abc: melody });
  await turn.command({ mode: 'write', abc: melody.replace('D8', 'D4 C4') });
  await turn.command({ mode: 'mix', layers: { KEYS: { gain: 0.2 } } });
  const drafts = events.filter(e => e.type === 'draft');
  expect(drafts[0].operations).toMatchObject([{ layer: 'KEYS', bars: ['1| C4 E4 G4:2', '2| D4:4'] }]);
  expect(drafts[1].operations).toMatchObject([{ layer: 'KEYS', changedBars: ['2| D4:4 → D4:2 C4:2'] }]);
  expect(drafts[2].operations).toMatchObject([{ layer: 'KEYS', changedBars: 'none: the notes are as before',
    soundBefore: expect.stringContaining('0.3'), soundAfter: expect.stringContaining('0.2') }]);
});

it('requires a new matching tool audio for each review and a changed draft for replay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'review-'));
  try {
    const { turn, events } = initial();
    const path = turn.auditions.path = join(dir, 'session');
    const receipt = (audio_url: string) => JSON.stringify({ type: 'response_item', payload: {
      type: 'custom_tool_call_output', output: [{ type: 'input_audio', audio_url }],
    } }) + '\n';
    await writeFile(path, receipt('clip'));
    const clip = await turn.auditions.begin('first', 1, 3, '   ');
    clip.rendered('clip');
    const feedback = { observation: '亮'.repeat(400), decision: '保留' };
    const review = () => turn.command({ mode: 'feedback', feedback });
    await writeFile(path, receipt('other'), { flag: 'a' });
    expect(await review()).toEqual({ recorded: false });
    await writeFile(path, receipt('clip'), { flag: 'a' });
    expect(await turn.auditions.feedback({ ...feedback, auditionId: 2 })).toBeUndefined();
    expect(await turn.auditions.feedback({ ...feedback, observation: '' })).toBeUndefined();
    expect(await review()).toEqual({ recorded: true });
    expect(await review()).toEqual({ recorded: false });
    expect(events).toEqual([{ type: 'feedback', ...feedback, observation: '亮'.repeat(360), auditionId: 1 }]);
    expect((await turn.auditions.begin('first', 1, 3, '')).meta.replayOf).toBeUndefined();
    expect((await turn.auditions.begin('next', 0, 3, '')).meta.replayOf).toBeUndefined();
    expect((await turn.auditions.begin('next', 1, 3, '')).meta.replayOf).toBe(1);

    const full = await turn.auditions.begin('next', 0, 300, '');
    const url = 'data:audio/mpeg;base64,' + 'A'.repeat(8_000_640);
    full.rendered(url);
    await writeFile(path, receipt(url), { flag: 'a' });
    expect(await review()).toEqual({ recorded: true });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('only lets the page reader use links from the current message and blocks private addresses', async () => {
  const { project, turn } = initial();
  const links = new Set(['https://example.com/', 'http://127.0.0.1/']);
  const read = (url: string) => musicOperation(project, turn, { mode: 'page', url }, { links });
  await expect(read('https://other.example/')).rejects.toThrow(/本条消息/);
  await expect(read('http://127.0.0.1/')).rejects.toThrow(/blocked_host/);
  links.clear();
  await expect(read('https://example.com/')).rejects.toThrow(/本条消息/);
});

it('accepts matching BPM and Unicode anchors on the first write without changing the music', async () => {
  const write = async (note: string, bpm?: number) => {
    const { project, turn, events } = initial();
    const result = await musicOperation(project, turn, {
      mode: 'score', bpm, plan: { ...plan, lead: { voice: 'KEYS', anchors: [{ bar: 1, note }] } },
      abc: abc.replace('1/4=96', '1/4=66').replace('C2', '_B2'),
    });
    expect(result).toMatchObject({ bpm: 66, bars: 1 });
    expect(events.filter(e => e.type === 'draft')).toHaveLength(1);
    return project.code();
  };
  expect(await write('B♭4', 66)).toBe(await write('Bb4'));
});

it('compares duplicate tempos in the beat of the meter before publishing any changes', async () => {
  const { project, turn, events } = initial();
  const score = 'M:6/8\nL:1/8\nQ:1/8=198\nK:C\nV:keys sound=triangle\nC3 E3 |';
  const write = (bpm: unknown, abc = score) => musicOperation(project, turn, { mode: 'score', plan, abc, bpm });
  for (const bpm of [198, 65, NaN, '66', 0]) await expect(write(bpm)).rejects.toThrow(/Q:/);
  await expect(write(66, score.replace('Q:1/8=198', ''))).rejects.toThrow(/Q:/);
  expect(events).toEqual([]);
  expect(await project.code()).toBe('');
  await write(66);
  const code = await project.code();
  expect(code).toContain('setcpm(33)');
  await expect(write(66, score.replace('1/8=198', '3/8=67'))).rejects.toThrow(/Q:/);
  expect(await project.code()).toBe(code);
});

it.each([['4/4', 'setcpm(24)', 'setcpm(27)'], ['6/8', 'setcps(0.8)', 'setcps(0.9)']])(
  'changes only the tempo and header in %s and rejects ambiguous edits', async (meter, before, after) => {
    const code = '// BPM: 96 | ' + meter + '\n' + before + '\nstack(s("bd sd").gain(0.61))';
    const { project } = initial();
    await project.replaceCode(code);
    const turn = new ScoreTurn(project, { code }, () => {});
    const tempo = (bpm: unknown) => musicOperation(project, turn, { mode: 'score', bpm });
    for (const value of [0, -1, '108', NaN]) await expect(tempo(value)).rejects.toThrow();
    expect(await project.code()).toBe(code);
    await tempo(108);
    expect(await project.code()).toBe(code.replace('96', '108').replace(before, after));
    const ambiguous = 'setcps(1)\n' + code;
    await project.replaceCode(ambiguous);
    await expect(tempo(120)).rejects.toThrow();
    expect(await project.code()).toBe(ambiguous);
  });

it.each([true, false])('exposes and delivers MCP audio only for enabled turns (listening=%s)', async listening => {
  const { project, turn } = initial();
  await turn.command({ mode: 'write', plan, abc });
  const endpoint = await musicEndpoint(project, turn, false, new AbortController().signal, { listening, report: () => {} });
  const { url, headers } = endpoint.config.mcpServers.nova;
  endpoint.setOwner('main');
  const render = vi.spyOn(headless, 'execute').mockResolvedValue({
    result: { seconds: 1 }, wav: Buffer.from(encodeWav16([new Float32Array(48000)], 48000)),
  });
  try {
    const call = async (seconds: number) => (await fetch(url, { method: 'POST', headers, body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'listen', _meta: { threadId: 'main' }, arguments: { start: 0, seconds } },
    }) })).json();
    if (!listening) {
      expect(endpoint.names).not.toContain('listen');
      expect((await call(1)).error.code).toBe(-32601);
      expect(render).not.toHaveBeenCalled();
      return;
    }
    expect(endpoint.names).toContain('listen');
    expect((await call(301)).result.isError).toBe(true);
    expect(render).not.toHaveBeenCalled();
    const { result } = await call(1);
    expect(result.content).toEqual([{ type: 'audio', mimeType: 'audio/mpeg', data: expect.any(String) }]);
    expect(Buffer.from(result.content[0].data, 'base64').length).toBeGreaterThan(1000);
    expect(render).toHaveBeenCalledTimes(1);
  } finally {
    render.mockRestore();
    await endpoint.close();
  }
});

it('reuses successful checks only for identical code in the same turn', async () => {
  const { turn, project } = initial();
  const signal = new AbortController().signal;
  const run = vi.spyOn(headless, 'execute').mockRejectedValueOnce(Error('invalid'))
    .mockResolvedValue({ result: { valid: true } });
  try {
    await musicOperation(project, turn, { mode: 'score', plan, abc });
    const code = await project.code();
    const report = vi.fn();
    await expect(musicOperation(project, turn, { mode: 'validate' }, { report })).rejects.toThrow('invalid');
    expect(report).toHaveBeenLastCalledWith({ type: 'musicStep', action: 'failed', failedAction: 'validate', repair: true });
    await expect(runMusicJob({ action: 'listen', start: 0, duration: 1 }, signal, report, turn)).rejects.toThrow(/Validation failed/);
    expect(run).toHaveBeenCalledTimes(1);
    await musicOperation(project, turn, { mode: 'validate' });
    await turn.validate(code, signal);
    expect(run).toHaveBeenCalledTimes(2);
    await turn.validate(code.replace('setcpm(24)', 'setcpm(25)'), signal);
    expect(run).toHaveBeenCalledTimes(3);
    await expect(turn.validate(code, AbortSignal.abort())).rejects.toThrow();
  } finally { run.mockRestore(); }
});

it('keeps real form through missing mode, partial writes and failed repairs, then reports structural changes', async () => {
  const { project, turn, events } = initial();
  const write = (args: object) => musicOperation(project, turn, { mode: 'score', ...args });
  const original = { form: [{ name: '静水初光', bars: 8 }, { name: '云层打开', bars: 8 }, { name: '归航', bars: 8 }] };
  const voice = (name: string) => abc.replace('keys', name).replace('C2 E2 G3 z |', 'C2 E2 G3 z | '.repeat(24));
  const first = { plan: original, abc: voice('KEYS') };
  await expect(musicOperation(project, turn, first)).rejects.toThrow(/mode="score"/);
  await expect(write({ ...first, abc: '' })).rejects.toThrow();
  await expect(write({ abc: first.abc })).rejects.toThrow(/plan/);
  expect(events).toEqual([]);
  await write(first);
  for (const name of ['AIR', 'HARP', 'GLASS', 'BASS'])
    await write({ abc: voice(name), plan: { ...original, summary: name } });
  await write({ abc: voice('PAD') });
  const revised = { form: [{ name: '回归', bars: 24 }] };
  await expect(write({ abc: '', plan: revised })).rejects.toThrow();
  expect(turn.check(await project.code()).intent?.form).toHaveLength(3);
  expect(events.filter(e => e.type === 'form')).toHaveLength(1);
  await write({ abc: voice('BASS').replace('gain=0.3', 'gain=0.2'), plan: revised });
  expect(events.filter(e => e.type === 'form')).toMatchObject([
    { form: [{ name: '静水初光' }, { name: '云层打开' }, { name: '归航' }] },
    { form: [{ name: '回归', from: 1, to: 24 }] },
  ]);
});

it.each([true, false])('offers listening without measurement controls (zh=%s)', zh => {
  const tools = agentTools(zh, { listening: true });
  const music = tools.find(tool => tool.name === 'music')!;
  expect(JSON.stringify(music)).not.toMatch(/"render"|"issue"|"userRequest"|"seconds"|"start"|"purpose"/);
  expect(JSON.stringify(music)).toContain('"feedback"');
  expect(tools.some(tool => tool.name === 'listen')).toBe(true);
});

it('rejects the retired measurement mode before rendering even when listening is enabled', async () => {
  const { project, turn } = initial();
  const run = vi.spyOn(headless, 'execute');
  try {
    await expect(musicOperation(project, turn, { mode: 'render' }, { listening: true })).rejects.toThrow(/invalid mode/);
    expect(run).not.toHaveBeenCalled();
  } finally { run.mockRestore(); }
});

it('matches mix keys by case only and rejects duplicate targets atomically', async () => {
  const { project, turn, events } = initial();
  await turn.command({ mode: 'write', plan, abc: abc.replace('V:keys', 'V:flute'), drums });
  const mix = (layers: object) => musicOperation(project, turn, { mode: 'mix', layers });
  const code = await project.code();
  for (const layers of [
    { FLUTE: { gain: 0.3 }, flute: { pan: 0.2 } },
    { flute: { gain: 0.4 }, FlUtE: { gain: 0.5 } },
    { 'flute!': { gain: 0.5 } },
  ]) {
    await expect(mix(layers)).rejects.toThrow();
    expect(await project.code()).toBe(code);
  }
  expect(events.filter(e => e.type === 'draft')).toHaveLength(1);
  expect(await mix({ flute: { gain: 0.82 }, KiCk: { pan: 0.2 } })).toMatchObject({ mixed: ['FLUTE', 'KICK'] });
  const next = await project.code();
  expect(turn.view(next).abc).toContain('V:flute sound=triangle gain=0.82');
  expect(turn.view(next).drums).toContain('V:kick sound=bd pan=0.2');
  expect(turn.check(next).scoreSource?.generated).toEqual(layersByName(next));
});

it('mixes pitched and drum controls atomically and carries the notation into the next turn', async () => {
  const { project, turn, events } = initial();
  const call = (layers: object) => musicOperation(project, turn, { mode: 'mix', layers });
  const first = await turn.command({ mode: 'write', plan, abc, drums });
  expect(first).toMatchObject({ formBars: 1, summary: [{ name: 'KEYS', firstOnsetBar: 1, lastOnsetBar: 1 }, { name: 'KICK', firstOnsetBar: 1, lastOnsetBar: 1 }] });
  const code = (await project.code()).replace('.gain(0.3)', '.gain(0.3).late(1/8)');
  await project.replaceCode(code);
  for (const invalid of [{ MISSING: { gain: 0.1 } }, { KICK: { pan: 1.1 } }, { KICK: { gain: '0.1' } },
    { KICK: { sound: 'sd' } }, { KICK: { gain: NaN } }, { KICK: {} }]) {
    await expect(call({ KEYS: { gain: 0.1 }, ...invalid })).rejects.toThrow();
    expect(await project.code()).toBe(code);
  }
  await call({ KEYS: { gain: 0.4, lpf: 1300 }, KICK: { gain: 0.6, pan: 0.3 } });
  const mixed = await project.code();
  expect(layersByName(mixed).KEYS).toContain('.gain(0.4) .lpf(1300).late(1/8)');
  expect(layersByName(mixed).KICK).toContain('.gain(0.6) .pan(0.3)');
  const next = new ScoreTurn(project, { ...turn.check(mixed), code: mixed }, () => {});
  expect(next.view(mixed).abc).toContain('gain=0.4 lpf=1300');
  expect(next.view(mixed).drums).toContain('gain=0.6 pan=0.3');
  expect(events.filter(e => e.type === 'scoreWritten')).toHaveLength(1);
  await next.command({ mode: 'mix', layers: { KICK: { gain: 0.7 } } });
  expect(layersByName(await project.code()).KEYS).toBe(layersByName(mixed).KEYS);
});

it('blocks tampered drafts before audio work, keeps hand-written edits scoped and preserves partial scores', async () => {
  const { project, turn } = initial();
  const call = (args: Record<string, unknown>) => musicOperation(project, turn, args);
  await call({ mode: 'score', plan, abc, drums });
  const code = await project.code();
  await expect(call({ mode: 'edit', oldText: 'E4@2', newText: 'F4@2' })).rejects.toThrow(/KEYS/);
  expect(await project.code()).toBe(code);
  await call({ mode: 'edit', oldText: '.gain(0.3)', newText: '.gain(0.3).gain(sine)' });
  await expect(call({ mode: 'mix', layers: { KEYS: { gain: 0.5 } } })).rejects.toThrow(/Hand-written/);
  await project.replaceCode(code.replace('E4@2', 'F4@2'));
  const render = vi.spyOn(headless, 'execute');
  try {
    await expect(runMusicJob({ action: 'listen', start: 0, duration: 1 }, new AbortController().signal, vi.fn(), turn)).rejects.toThrow(/KEYS/);
    expect(render).not.toHaveBeenCalled();
  } finally { render.mockRestore(); }
  await project.replaceCode(code);
  expect(await call({ mode: 'score', abc: 'V:keys sound=triangle gain=0.3\nC2 F2 G3 z |' }))
    .toMatchObject({ summary: [{ name: 'KEYS', changedBars: [1] }] });
  expect(layersByName(await project.code()).KICK).toBe(layersByName(code).KICK);
});

it.each([true, false])('treats three candidates per part as a preference in the picker (zh=%s)', zh => {
  const tool = agentTools(zh, {}).find(t => t.name === 'returnCandidates')!;
  const roles = JSON.parse(JSON.stringify(tool.inputSchema)).properties.roles;
  expect(roles.description).toContain(zh ? '默认期望 3 个' : 'aim for 3');
  expect(roles.additionalProperties).not.toHaveProperty('maxItems');
});

it('isolates native child lookup from every owner action, including read-only audio, and verifies variants', async () => {
  const { project, turn } = initial();
  const report = vi.fn();
  const endpoint = await musicEndpoint(project, turn, true, new AbortController().signal, { listening: true, report });
  const { url, headers } = endpoint.config.mcpServers.nova;
  const call = async (threadId: string | undefined, name: string, args: object) => {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({
      id: 1, method: 'tools/call', params: { name, _meta: { threadId }, arguments: args },
    }) });
    const { result } = await response.json();
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  try {
    endpoint.setOwner('main');
    for (const id of [undefined, 'child']) {
      for (const mode of ['score', 'edit', 'mix', 'piece', 'page', 'validate', 'samples'])
        await expect(call(id, 'music', { mode, abc, plan })).rejects.toThrow(/main thread/);
      await expect(call(id, 'listen', {})).rejects.toThrow(/main thread/);
    }
    const list = async (threadId: string) => {
      const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({
        id: 1, method: 'tools/list', params: { _meta: { threadId } },
      }) });
      return (await response.json()).result.tools.map((t: { name: string }) => t.name);
    };
    expect(await list('child')).toEqual(['readSampleDetails', 'returnCandidates']);
    expect(await list('main')).toEqual(['music', 'getPickedSamples', 'listen']);
    expect(endpoint.names).not.toContain('samples');
    await expect(call('main', 'music', { mode: 'samples', query: 'flute' })).rejects.toThrow(/index/);
    await expect(call('child', 'getPickedSamples', {})).rejects.toThrow(/main thread/);
    await expect(call('main', 'readSampleDetails', { names: ['gm_flute'] })).rejects.toThrow(/Sound Picker/);
    expect(await call('main', 'getPickedSamples', {})).toMatchObject({ verified: false });
    expect(report).not.toHaveBeenCalled();
    const args = { names: ['gm_epiano1', 'gm_pad_halo'] };
    const [page, repeated] = await Promise.all([call('child', 'readSampleDetails', args), call('child', 'readSampleDetails', args)]);
    await expect(call('second-child', 'readSampleDetails', args)).rejects.toThrow(/original Sound Picker/);
    expect(report.mock.calls.flat()).toEqual([
      { type: 'musicStep', action: 'samples', started: true, sampleQueries: args.names },
      { type: 'musicStep', action: 'samples', sampleQueries: args.names, sampleDescriptions: expect.arrayContaining([expect.any(String)]) },
    ]);
    const text = page.details ?? repeated.details;
    expect(page.repeated || repeated.repeated).toBe(true);
    expect(text).toContain('measured_envelope');
    expect(text).toContain('@ gm_pad_halo');
    const ids = Array.from((text as string).matchAll(/^([a-f0-9]{12})\|/gm), m => m[1]).slice(0, 6);
    expect(ids).toHaveLength(6);
    const resolve = { roles: { keys: ids } };
    await expect(call('main', 'returnCandidates', resolve)).rejects.toThrow(/Sound Picker/);
    for (const roles of [{}, { keys: 'invalid' }, { keys: ['unknown'] }, { keys: [...ids, ids[0]] }])
      await expect(call('child', 'returnCandidates', { roles })).rejects.toThrow();
    expect(await call('main', 'getPickedSamples', {})).toMatchObject({ verified: false });
    const { keys } = await call('child', 'returnCandidates', resolve);
    expect(keys).toMatchObject(ids.map(id => ({ id, sound: expect.stringMatching(/^gm_epiano1/) })));
    const sounds = keys.map((row: { sound: string }) => row.sound);
    expect(await call('main', 'getPickedSamples', {})).toMatchObject({ verified: true, roles: { keys: sounds },
      choices: ids.map((id, i) => ({ id, sound: sounds[i] })) });
    expect(report).toHaveBeenCalledTimes(2);
    await expect(call('child', 'returnCandidates', resolve)).rejects.toThrow(/already submitted/);
    expect(await project.code()).toBe('');
    const receipt = await call('main', 'music', { mode: 'score', plan, abc: abc.replace('triangle', 'pending') });
    expect(receipt).toMatchObject({ pendingSounds: ['KEYS'], picked: { keys: sounds } });
    const selected = receipt.picked.keys[0];
    expect(await call('main', 'music', { mode: 'score', sounds: { KEYS: selected } })).toMatchObject({ pendingSounds: [] });
    expect(turn.view(await project.code()).abc).toContain('sound=' + selected);
  } finally { await endpoint.close(); }
});

it('keeps preview IDs for all verified candidates beyond the example preview size', async () => {
  const { pickerCatalog, SampleLookup } = await import('../music/mcp/samples');
  const catalog = await pickerCatalog();
  const lookup = new SampleLookup();
  const ids = ['gm_piano', 'gm_epiano1', 'gm_flute'].flatMap(name => {
    const { details } = lookup.readPickerDetails(catalog, { names: [name] }, () => {}).value;
    return Array.from(details!.matchAll(/^([a-f0-9]{12})\|/gm), m => m[1]);
  });
  expect(ids.length).toBeGreaterThan(20);
  lookup.resolve({ lead: ids });
  expect(lookup.preview().choices.map(v => v.id)).toEqual(ids);
});

it('continues large picker details without authorizing unread rows or reopening completed sounds', async () => {
  const { pickerCatalog, SampleLookup } = await import('../music/mcp/samples');
  const catalog = await pickerCatalog();
  const lookup = new SampleLookup();
  const read = (names: string[]) => lookup.readPickerDetails(catalog, { names }, () => {}).value;
  for (const names of [[], [''], ['a'.repeat(101)], Array(25).fill('gm_flute')])
    expect(() => read(names)).toThrow();
  const files = catalog.startLookup().filesFor('timpani2')!.rows;
  const ids: string[] = [];
  const first = read(['gm_flute', 'gm_flute', 'missing-key']);
  expect(first.missing).toEqual(['missing-key']);
  let page = read(['gm_flute', 'timpani2']);
  expect(page.opened).toEqual(['gm_flute']);
  expect(page.remaining).toEqual(['timpani2']);
  expect(lookup.voice(files.at(-1)!.row.variant.id)).toBeUndefined();
  for (let i = 0; i < 20; i++) {
    expect(Buffer.byteLength(page.details!)).toBeLessThanOrEqual(16000);
    ids.push(...Array.from(page.details!.matchAll(/^([a-f0-9]{12})\|/gm), m => m[1]));
    if (!page.remaining.length) break;
    page = read(page.remaining);
  }
  expect(ids).toEqual(files.map(f => f.row.variant.id));
  expect(read(['timpani2']).repeated).toBe(true);
  lookup.resolve({ missing: [] });
  expect(lookup.preview()).toEqual({ verified: true, choices: [], roles: { missing: [] } });
});

it('rejects invalid roles, unseen variants and oversized picker requests', async () => {
  const { pickerCatalog, SampleLookup } = await import('../music/mcp/samples');
  const lookup = new SampleLookup();
  for (const roles of [undefined, {}, { bass: ['unknown'] }, Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i, []]))])
    expect(() => lookup.resolve(roles)).toThrow();
  const catalog = await pickerCatalog();
  for (const names of [[], Array(25).fill('bd')])
    expect(() => lookup.readPickerDetails(catalog, { names }, vi.fn())).toThrow();
});

it('resolves only inspected preview markers for the same sound before writing notation', async () => {
  const { project, turn } = initial();
  const voice = (id: string) => id === '610deb4030d3' ? 'KorgMinipops_bd:0' : undefined;
  const write = (name: string) => musicOperation(project, turn,
    { mode: 'score', plan, abc, drums: drums.replace('sound=bd', 'sound=' + name) }, { voice });
  await expect(write('sd@sample:610deb4030d3')).rejects.toThrow(/Preview/);
  await expect(musicOperation(project, turn, { mode: 'score', plan,
    abc: abc.replace('triangle', 'sd@sample:610deb4030d3'),
  }, { voice })).rejects.toThrow(/Preview/);
  await expect(write('KorgMinipops_bd@sample:ffffffffffff')).rejects.toThrow(/Preview/);
  expect(await project.code()).toBe('');
  await write('KorgMinipops_bd@sample:610deb4030d3');
  expect(turn.view(await project.code()).drums).toContain('sound=KorgMinipops_bd:0');
});

it('keeps a secondary voice’s original performance byte for byte during a gain change', async () => {
  const { project, turn } = initial();
  const line = 'V:BASS sound=gm_fretless_bass:0 gain=0.42\nC,2 C,2 G,,2 B,,2 |';
  await turn.command({ mode: 'write', plan, abc: abc + '\n' + line });
  const before = await project.code();
  await musicOperation(project, turn, { mode: 'mix', layers: { BASS: { gain: 0.32 } } });
  const after = await project.code();
  expect(after).toBe(before.replace('.gain(0.42)', '.gain(0.32)'));
  expect(turn.check(after).scoreSource?.voices.BASS).toContain('gain=0.32');
});

it('writes real pitched and drum parts while the picker is busy, then binds without resending notes', async () => {
  const { project, turn, events } = initial();
  const write = (args: Record<string, unknown>) => musicOperation(project, turn, { mode: 'score', ...args });
  const first = await write({ plan, abc: abc.replace('triangle', 'pending') });
  expect(first).toMatchObject({ voices: ['KEYS'], pendingSounds: ['KEYS'], formBars: 1 });
  expect(turn.view(await project.code()).abc).toContain('C2 E2 G3 z |');
  expect(await write({ drums: drums.replace('sound=bd', 'sound=pending') })).toMatchObject({ pendingSounds: ['KEYS', 'KICK'] });
  expect(events.map(e => e.type)).toEqual(['form', 'scoreWritten', 'scoreWritten']);
  const before = await project.code();
  expect(() => turn.check(before)).toThrow(/KEYS, KICK/);
  for (const mode of ['validate', 'piece', 'mix'])
    await expect(musicOperation(project, turn, { mode })).rejects.toThrow(/pending/);
  for (const sounds of [null, {}, [], { KEYS: 'triangle', BAD: 'sine' }, { KEYS: 'pending' },
    { KEYS: 'triangle gain=4' }, { KEYS: 1 }, { KEYS: 'bad\nV:injected' }]) {
    await expect(write({ sounds })).rejects.toThrow();
    expect(await project.code()).toBe(before);
  }
  await expect(write({ sounds: { KEYS: 'sine' }, drums })).rejects.toThrow(/separately/);
  expect(await write({ sounds: { KEYS: 'gm_epiano1:2' } })).toMatchObject({ pendingSounds: ['KICK'] });
  await expect(write({ sounds: { KEYS: 'triangle' } })).rejects.toThrow(/not pending/);
  expect(await write({ sounds: { KICK: '909:0' } })).toMatchObject({ pendingSounds: [] });
  const code = await project.code();
  expect(code).not.toContain('pending');
  const source = turn.check(code).scoreSource!;
  expect(source.voices.KEYS).toContain('sound=gm_epiano1:2 gain=0.3\nC2 E2 G3 z |');
  expect(source.drums?.voices.KICK).toContain('sound=909:0\nX... .... x... .... |');
  expect(events.map(e => e.type)).toEqual(['form', 'scoreWritten', 'scoreWritten', 'draft']);
  const draft = events.find(e => e.type === 'draft')!;
  expect(draft.operations).toHaveLength(2);
  expect(draft.operations).toEqual(expect.arrayContaining([
    expect.objectContaining({ layer: 'KEYS', bars: [expect.stringContaining('C4')] }),
    expect.objectContaining({ layer: 'KICK', bars: [expect.stringContaining('1|')] }),
  ]));
});

it('allows a drums-first score and binds it together with later pitched parts in one step', async () => {
  const { project, turn } = initial();
  await turn.command({ mode: 'write', plan, drums: 'Q:1/4=96\n' + drums.replace('sound=bd', 'sound=pending') });
  await turn.command({ mode: 'write', abc: abc.replace('triangle', '"pending"') });
  await turn.command({ mode: 'write', sounds: { KEYS: 'triangle', KICK: 'bd' } });
  const code = await project.code();
  expect(code).toContain('setcpm(24)');
  expect(turn.check(code).scoreSource?.generated).toEqual(layersByName(code));
});

it('groups repeated beat separators by voice, keeps isolated warnings and retains the standing plan', async () => {
  const { turn } = initial();
  const header = 'M:4/4\nL:1/16\nQ:1/4=132\nK:Fm\n';
  const wrong = (name: string) => 'V:' + name + ' sound=triangle\nZ | Z | ' + 'C z z C | z z F z | z C F z | C z z z | '.repeat(30);
  const result = await turn.command({ mode: 'write', plan: { form: [{ name: 'A', bars: 32 }] },
    abc: header + wrong('BASS') + '\n' + wrong('HOOK') });
  expect(result).toMatchObject({ warningCount: 238, warnings: [expect.stringContaining('BASS 原稿第 3–121'),
    expect.stringContaining('HOOK 原稿第 3–121')] });
  const fixed = 'V:BASS sound=triangle\nZ | Z | C4 D4 E4 F3 | ' + 'C4 D4 E4 F4 | '.repeat(29);
  expect(await turn.command({ mode: 'write', abc: fixed })).toMatchObject({
    warningCount: 1, warnings: [expect.stringContaining('15 of 16')], formBars: 32,
  });
});

it('rejects retired shorthand without partially writing other voices', async () => {
  const { project, turn, events } = initial();
  const core = { kind: 'abc', header: 'V:KEYS sound=pending', sections: ['C2 E2 G3 z'] };
  for (const args of [{ core }, { core, drums }]) {
    await expect(musicOperation(project, turn, { mode: 'score', plan, ...args })).rejects.toThrow(/abc or drums/);
  }
  expect(events).toEqual([]);
  expect(await project.code()).toBe('');
});

it('writes two complete ABC sections with a final barline before binding the flute', async () => {
  const { project, turn, events } = initial();
  const form = [{ name: 'A', bars: 4 }, { name: 'B', bars: 4 }];
  const melody = 'M:4/4\nL:1/8\nQ:1/4=66\nK:Dm\nV:Flute sound=pending\n'
    + 'z A (d4 f e) | d c B A G2 z2 | z A (e4 f g) | f e d4 z2 |\n'
    + 'z A (d4 f g) | a4 (g f) (e d) | z e (f4 e d) | (A B) d4 z2 |]';
  const write = (args: object) => musicOperation(project, turn, { mode: 'score', ...args });
  expect(await write({ plan: { form }, abc: melody })).toMatchObject({
    bars: 8, formBars: 8, warningCount: 0, pendingSounds: ['FLUTE'],
  });
  expect(events.some(e => e.type === 'draft')).toBe(false);
  await write({ sounds: { FLUTE: 'recorder_tenor_vib:0' } });
  expect(turn.check(await project.code()).scoreSource?.voices.FLUTE).toContain('(A B) d4 z2 |]');
  expect(events.filter(e => e.type === 'draft')).toHaveLength(1);
});

it('binds complete drum and bass parts across sections in one draft', async () => {
  const { project, turn, events } = initial();
  const form = [{ name: 'A', bars: 4 }, { name: 'B', bars: 8 }];
  const write = (args: object) => musicOperation(project, turn, { mode: 'score', ...args });
  expect(await write({ plan: { form }, drums: 'M:4/4\nQ:1/4=132\nV:KICK sound=pending\nZ4 | '
    + 'X... .... x... .... | x... .... .... ..x. | '.repeat(4) })).toMatchObject({ formBars: 12, pendingSounds: ['KICK'],
    summary: [{ name: 'KICK', bars: 12, firstOnsetBar: 5, lastOnsetBar: 12 }] });
  expect(await write({ abc: 'M:4/4\nL:1/16\nQ:1/4=132\nK:C\nV:BASS sound=pending\n'
    + 'C4 D4 E4 F4 | '.repeat(4) + 'C8 E8 | G8 E8 | '.repeat(4) })).toMatchObject({ bars: 12, warningCount: 0 });
  await write({ sounds: { BASS: 'triangle', KICK: '909:0' } });
  const code = await project.code();
  expect(turn.check(code).scoreSource?.voices.BASS.match(/C8 E8/g)).toHaveLength(4);
  expect(events.filter(e => e.type === 'form')).toHaveLength(1);
  expect(events.filter(e => e.type === 'scoreWritten')).toHaveLength(2);
  expect(events.filter(e => e.type === 'draft')).toHaveLength(1);
});

it('retains explicit mix on rewrites, clears requested keys, and keeps only level and pan on sound changes', async () => {
  const { turn, project } = initial();
  const write = (args: object) => musicOperation(project, turn, { mode: 'score', ...args });
  await write({ plan, abc, drums });
  await turn.command({ mode: 'mix', layers: {
    KEYS: { gain: 0.17, pan: 0.32, release: 0.1, room: 0.2, lpf: 4500 }, KICK: { gain: 0.45, delay: 0.2 },
  } });
  const bare = abc.replace(' gain=0.3', '');
  await write({ abc: bare, drums, resetMix: { KEYS: ['room'] } });
  const view = turn.view(await project.code());
  expect(view.abc).toContain('gain=0.17');
  expect(view.abc).toContain('release=0.1');
  expect(view.abc).not.toContain('room=');
  expect(view.drums).toContain('gain=0.45');
  expect(view.drums).toContain('delay=0.2');
  await write({ abc: 'V:KEYS sound=sine gain=0.21\nC2 E2 G3 z |' });
  const next = turn.view(await project.code());
  expect(next.abc).toContain('pan=0.32');
  expect(next.abc).toContain('gain=0.21');
  expect(next.abc).not.toMatch(/release=|lpf=|0\.17/);
  await expect(write({ abc, resetMix: { UNKNOWN: ['room'] } })).rejects.toThrow(/resetMix/);
});

it('replaces only a generated per-note release and preserves every other byte of the performance', async () => {
  const { turn, project } = initial();
  await turn.command({ mode: 'write', plan, abc: abc.replace('triangle', 'gm_epiano2:0').replace('C2 E2 G3 z', 'C z E2 G3 z'), drums });
  const before = await project.code();
  const dynamic = /\.release\(`[^`]+`\.slow\(1\)\)/;
  expect(before).toMatch(dynamic);
  await turn.command({ mode: 'mix', layers: { KEYS: { release: 0.1 } } });
  const after = await project.code();
  expect(after).toBe(before.replace(dynamic, '.release(0.1)'));
  expect(turn.check(after).scoreSource?.voices.KEYS).toContain('release=0.1');
});

it('batches noncontiguous reads and reuses event data until a score change', async () => {
  const { turn, project } = initial();
  await turn.command({ mode: 'write', plan: { form: [{ name: 'A', bars: 4 }] },
    abc: abc.replace('C2 E2 G3 z |', 'C2 E2 G3 z | '.repeat(4)) });
  const exec = vi.spyOn(headless, 'execute').mockResolvedValue({ result: { bars: 4, layers: {
    KEYS: [{ begin: 0, end: 0.25, midi: 60 }, { begin: 3, end: 4, midi: 64 }],
  } } });
  const report = vi.fn();
  const piece = (args: object, view?: string) => musicOperation(project, turn, { mode: 'piece', args, view }, { report });
  try {
    const notes = await piece({ view: 'notes', ranges: [{ from: 1 }, { from: 4, layers: ['KEYS'] }] });
    expect(notes).toMatchObject({ view: 'notes', reused: false, reading: expect.stringMatching(/C4[\s\S]*E4/) });
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'piece', view: 'notes', observation: expect.stringMatching(/C4[\s\S]*E4/),
    }));
    expect(await piece({}, 'overview')).toMatchObject({ reused: true });
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'overview', observation: expect.any(String) }));
    await expect(piece({ view: 'tracks' }, 'notes')).rejects.toThrow(/Conflicting/);
    for (const ranges of [[], [{ from: 0 }], [{ from: 3, to: 2 }], Array(5).fill({ from: 1, to: 4 })])
      await expect(piece({ ranges }, 'notes')).rejects.toThrow();
    expect(exec).toHaveBeenCalledTimes(1);
    await turn.command({ mode: 'mix', layers: { KEYS: { pan: 0.7 } } });
    expect(await piece({}, 'contour')).toMatchObject({ reused: false });
    expect(await piece({ view: 'tracks' })).toMatchObject({ view: 'tracks', reused: false });
    expect(await piece({}, 'tracks')).toMatchObject({ view: 'tracks', reused: true });
    expect(exec.mock.calls.map(row => row[1])).toEqual(['piece', 'piece', 'inspect']);
    const unstable = (await project.code()).replace('.gain(0.3)', '.gain(0.3).sometimes(fast(2))');
    await project.replaceCode(unstable);
    expect(await piece({}, 'overview')).toMatchObject({ reused: false });
    expect(await piece({}, 'overview')).toMatchObject({ reused: false });
  } finally { exec.mockRestore(); }
});

it('retains the performance on a secondary voice resend with only a release change', async () => {
  const { turn, project } = initial();
  const chord = 'V:CHORD sound=gm_epiano2:0 name="切分和弦"\nC z E2 G3 z |';
  await turn.command({ mode: 'write', plan, abc: abc + '\n' + chord, drums });
  await turn.command({ mode: 'mix', layers: { CHORD: { gain: 0.17, pan: 0.32, hpf: 220, lpf: 4500, room: 0.2, delay: 0.08 } } });
  const before = await project.code();
  const update = chord.replace(':0 name', ':0 release=0.1 name');
  await turn.command({ mode: 'write', abc: update });
  const after = await project.code();
  expect(after).toBe(before.replace(/\.release\(`[^`]+`\.slow\(1\)\)/, '.release(0.1)'));
  expect(after).toContain('.release(0.1)');
  expect(after).toContain('.gain(0.17)');
  await turn.command({ mode: 'write', abc: update });
  expect(await project.code()).toBe(after);
  await project.replaceCode(after.replace('.delay(0.08)', '.delay(0.08).release(0.6)'));
  await expect(turn.command({ mode: 'mix', layers: { CHORD: { release: 0.2 } } })).rejects.toThrow(/Hand-written/);
});

it('exposes transcription only to the composing thread and validates take numbers before a read', async () => {
  const { project, turn } = initial();
  const readHumming = vi.fn(async () => '{"takes":[{"take":2}]}');
  const endpoint = await musicEndpoint(project, turn, true, new AbortController().signal, { listening: false, readHumming });
  const { url, headers } = endpoint.config.mcpServers.nova;
  const call = async (threadId: string, args: object) => {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({
      id: 1, method: 'tools/call', params: { name: 'readHumming', _meta: { threadId }, arguments: args },
    }) });
    return (await response.json()).result;
  };
  try {
    endpoint.setOwner('main');
    expect(endpoint.names).toContain('readHumming');
    expect(endpoint.names).not.toContain('listen');
    expect((await call('child', {})).isError).toBe(true);
    for (const args of [{ takes: [] }, { takes: [0] }, { takes: ['2'] }, { take: 2 }])
      expect((await call('main', args)).isError).toBe(true);
    expect(readHumming).not.toHaveBeenCalled();
    expect((await call('main', { takes: [2] })).content[0].text).toEqual('{"takes":[{"take":2}]}');
    expect(readHumming).toHaveBeenCalledWith([2]);
    await call('main', {});
    expect(readHumming).toHaveBeenLastCalledWith(undefined);
  } finally { await endpoint.close(); }
});

it('restricts audition to piece reads and verified picks from a single picker', async () => {
  const { project } = initial();
  const turn = new ScoreTurn(project, { code: '', sessionMode: 'audition' }, () => {});
  const endpoint = await musicEndpoint(project, turn, true, new AbortController().signal, { listening: true });
  const { url, headers } = endpoint.config.mcpServers.nova;
  const call = async (threadId: string, name: string, args: object) => {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({
      id: 1, method: 'tools/call', params: { name, _meta: { threadId }, arguments: args },
    }) });
    const { result } = await response.json();
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  try {
    endpoint.setOwner('main');
    expect(endpoint.names).toEqual(['music', 'readSampleDetails', 'returnCandidates', 'getPickedSamples']);
    for (const mode of ['score', 'edit', 'mix', 'validate', 'page', 'samples'])
      await expect(call('main', 'music', { mode, index: 1, plan, abc })).rejects.toThrow(/Read-only/);
    const { details } = await call('child', 'readSampleDetails', { names: ['gm_epiano1'] });
    expect(turn.picks).toBeUndefined();
    const ids = Array.from((details as string).matchAll(/^([a-f0-9]{12})\|/gm), m => m[1]).slice(0, 5);
    expect(ids).toHaveLength(5);
    await call('child', 'returnCandidates', { roles: { keys: ids } });
    expect(turn.picks).toEqual(await call('main', 'getPickedSamples', {}));
    expect(turn.picks?.choices.map(c => c.id)).toEqual(ids);
    const follow = new ScoreTurn(project, { code: '', choices: ids, selectedId: ids[1] }, () => {});
    await expect(follow.choose(1)).rejects.toThrow(/selected preview/);
    await expect(follow.choose(2)).resolves.toMatchObject({ id: ids[1], scoreVoiceSound: turn.picks!.choices[1].sound });
    expect(follow.validationAction).toBe('verifySound');
    expect(await project.code()).toBe('');
  } finally { await endpoint.close(); }
});
