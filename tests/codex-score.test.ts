import { it, expect } from 'vitest';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { ScoreTurn } from '../server/codex/score';
import { audioQueue } from '../server/codex/audio';
import { webWorkflow } from '../server/codex/runtime';
import { layersByName } from '../src/agent/score-integrity';
import type { ScoreEvent } from '../src/lib/codex-progress';

const abc = 'M:4/4\nL:1/8\nQ:1/4=96\nK:C\nV:keys sound=triangle gain=0.3\nC2 E2 G3 z |';
const drums = 'M:4/4\nV:kick sound=bd\nX... .... x... .... |';
const plan = { form: [{ name: '呼应', bars: 1, about: '鼓声给电钢琴留出空间' }] };
const initial = () => {
  let code = '';
  const events: ScoreEvent[] = [];
  const project = { code: async () => code, replaceCode: async (next: string) => { code = next; } };
  const turn = new ScoreTurn(project, { code }, e => events.push(e));
  return { project, events, turn };
};

it('keeps form, original voices and grid alongside the candidate and protects the score body', async () => {
  const { project, turn, events } = initial();
  await expect(turn.command({ mode: 'write', abc })).rejects.toThrow(/plan/);
  expect(() => turn.check('stack(note("c4"))')).toThrow(/score/);
  expect(() => turn.check('s("bd sd")')).toThrow(/score/);
  await turn.command({ mode: 'plan', plan });
  await expect(turn.command({ mode: 'write' })).rejects.toThrow();
  expect(await project.code()).toBe('');
  await turn.command({ mode: 'write', abc, drums });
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
  await turn.command({ mode: 'plan', plan });
  await turn.command({ mode: 'write', abc, drums });
  const original = await project.code();
  const code = original.replace('E4@2', 'F4@2').replace('.gain(0.3)', '.gain(0.4).late(1/8)').replace('setcpm(24)', 'setcpm(28)');
  await project.replaceCode(code);
  const next = new ScoreTurn(project, { ...turn.check(original), code }, () => {});
  const show = await next.command({ mode: 'show' }) as { abc: string };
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
    await expect(turn.command({ mode: 'plan', plan: value })).rejects.toThrow();
  }
  expect(events).toHaveLength(0);
  expect(await project.code()).toBe('');
});

it('connects the real nova CLI and queue to the web score writer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nova-score-'));
  const file = join(dir, 'music.strudel');
  const events: ScoreEvent[] = [];
  const turn = new ScoreTurn({
    code: () => readFile(file, 'utf8'), replaceCode: code => writeFile(file, code),
  }, { code: '' }, e => events.push(e));
  const queue = await audioQueue(dir, () => {}, turn);
  // Run the same bundle as the web agent in a tree with no checkout or installed packages.
  const exec = promisify(execFile);
  const nova = async (...args: string[]) => (await exec('nova', args, {
    cwd: dir, env: { PATH: join(dir, 'node_modules/.nova-agent') + ':' + dirname(process.execPath) + ':/bin:/usr/bin',
      NOVA_AUDIO_QUEUE: queue.dir, HOME: dir, TMPDIR: queue.dir },
  })).stdout;
  try {
    await exec(process.execPath, ['--input-type=module', '-e',
      "import { buildAgent } from './music/runtime/build-agent.mjs'; await buildAgent(process.argv[1])", dir]);
    const help = await nova('--help');
    expect(help).not.toMatch(/score compile|\n {2}(init|refresh|play) /);
    for (const args of [['init', 'other'], ['refresh'], ['play'], ['score', 'compile']]) {
      await expect(nova(...args)).rejects.toThrow(/未知/);
    }
    expect((await nova('knowledge')).trim()).toBe(join(await realpath(dir), 'node_modules/.nova-knowledge'));
    const samples = join(dir, 'public/sample-annotations');
    await mkdir(samples, { recursive: true });
    for (const name of ['catalog.json', 'guide.json', 'genres.json'])
      await copyFile(join('public/sample-annotations', name), join(samples, name));
    expect(JSON.parse(await nova('samples', 'search', 'gm_epiano1')).results[0].key).toBe('gm_epiano1');
    expect(JSON.parse(await nova('samples', 'info', 'gm_epiano1')).total).toBeGreaterThan(0);
    for (const mode of ['show', 'plan', 'write', 'finish']) {
      expect(help).toContain('score ' + mode);
      for (const instructions of Object.values(webWorkflow)) expect(instructions).toContain('nova score ' + mode);
    }
    await writeFile(file, '');
    await writeFile(join(dir, 'plan.json'), JSON.stringify(plan));
    await writeFile(join(dir, 'part.abc'), abc);
    await nova('score', 'plan', 'plan.json');
    await nova('score', 'write', 'part.abc');
    expect(JSON.parse(await nova('score', 'show')).abc).toContain('C2 E2');
    expect(turn.check(await readFile(file, 'utf8')).scoreSource?.voices.KEYS).toBeTruthy();
    expect(events.map(e => e.type)).toEqual(['form', 'scoreWritten', 'draft', 'scoreRead']);
  } finally {
    await queue.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 20000);

it('accepts notes only for changed voices and once per group', async () => {
  const { turn, events } = initial();
  await turn.command({ mode: 'plan', plan });
  const group = { layers: ['keys'], title: '键盘', detail: '留白', summary: '短句' };
  await turn.command({ mode: 'write', abc, notes: { arrangements: [
    null, { ...group, detail: ' ' }, { ...group, layers: ['keys', 'bass'] }, group, group,
  ] } });
  expect(events[1]).toEqual({ type: 'scoreWritten', arrangements: [{ ...group, layers: ['KEYS'] }] });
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
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('only lets the page reader use links from the current message and blocks private addresses', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nova-links-'));
  const queue = await audioQueue(dir, () => {});
  try {
    const { request } = await import('../music/cli/relay');
    const read = (url: string) => request(queue.dir, { action: 'page', url });
    queue.setMessage('只读 https://example.com/ 和 http://127.0.0.1/');
    await expect(read('https://other.example/')).rejects.toThrow(/本条消息/);
    await expect(read('http://127.0.0.1/')).rejects.toThrow(/blocked_host/);
    queue.setMessage('下一轮');
    await expect(read('https://example.com/')).rejects.toThrow(/本条消息/);
  } finally {
    await queue.close();
    await rm(dir, { recursive: true, force: true });
  }
});
