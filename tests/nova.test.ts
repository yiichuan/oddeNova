import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { excerpt, listenRange, defaultSeconds } from '../music/mcp/listen';
import { agentTools } from '../music/mcp/agent';
import { frameAt } from '../music/mcp/listen-range';
import { readPcm16 } from '../music/mcp/pcm';
import { samples } from '../music/mcp/samples';
import { ScoreTurn } from '../server/codex/score';
import { musicOperation } from '../server/codex/music-tools';
import { init, projectInstructions } from '../music/workspace/init';
import { encodeWav16 } from '../src/lib/wav';

const abc = 'M:4/4\nL:1/8\nQ:1/4=96\nK:C\nV:keys sound=triangle gain=0.3\nC2 E2 G3 z |';
const grid = 'M:4/4\nV:kick sound=bd\nX... .... x... .... |';
const options = { limit: 5, offset: 0 };
async function writeScore(abc?: string, drums?: string) {
  let code = '';
  const project = { code: async () => code, replaceCode: async (next: string) => { code = next; } };
  const turn = new ScoreTurn(project, { code }, () => {});
  const result = await musicOperation(project, turn, { mode: 'score', plan: { form: [{ name: 'A', bars: 1 }] }, abc, drums });
  return { code, result, ...turn.view(code) };
}

describe('Codex Agent MCP music tools', () => {
  it('writes both notations independently and together', async () => {
    expect((await writeScore(abc)).scored).toEqual(['KEYS']);
    await expect(writeScore(undefined, grid)).rejects.toThrow(/Q:/);
    expect((await writeScore(undefined, 'Q:1/4=96\n' + grid)).scored).toEqual(['KICK']);
    const score = await writeScore(abc, grid);
    expect(score.scored).toHaveLength(2);
    expect(score.code).toContain('setcpm(24)');
    expect((await writeScore(abc, grid + ' % |')).result).toMatchObject({
      warnings: expect.arrayContaining([expect.stringContaining('鼓谱有 2 小节')]),
    });
    await expect(writeScore('')).rejects.toThrow();
    await expect(writeScore(undefined, 'bad')).rejects.toThrow();
  });
  it('reads stereo PCM and rejects truncated files', () => {
    const pcm = new Float32Array(48000);
    const wav = () => Buffer.from(encodeWav16([pcm, pcm], 48000));
    expect(readPcm16(wav())).toMatchObject({ channels: 2, rate: 48000 });
    expect(() => readPcm16(wav().subarray(0, 53))).toThrow();
    expect(() => readPcm16(Buffer.alloc(0))).toThrow();
  });
  it('encodes only the chosen interval, preserving the stereo channels and bounding tool payloads', () => {
    const rate = 48000;
    const left = new Float32Array(rate * 2);
    const right = Float32Array.from(left, (_, i) =>
      i < rate ? 0 : 0.4 * Math.sin((440 * 2 * Math.PI * i) / rate),
    );
    const both = Buffer.from(encodeWav16([left, right], rate));
    const tail = Buffer.from(encodeWav16([left.slice(rate), right.slice(rate)], rate));
    const clip = excerpt(both, 1, 1);
    expect(clip.equals(excerpt(tail, 0, 1))).toBe(true);
    expect(clip.equals(excerpt(both, 0, 1))).toBe(false);
    const pcm = new Float32Array(rate * defaultSeconds);
    const full = excerpt(Buffer.from(encodeWav16([pcm, pcm], rate)), 0, defaultSeconds);
    expect(full.length).toBeGreaterThan(150000);
    expect(full.length).toBeLessThan(165000);
    expect(() => excerpt(both, 1.5, 1)).toThrow(/不完整/);
    expect(() => excerpt(Buffer.alloc(0), 0, 1)).toThrow();
  });

  it('preserves the fractional tail endpoint without accepting incomplete PCM', () => {
    const end = listenRange(65, 7.98);
    expect(frameAt(end, 48000)).toBe(3_503_040);
    for (const rate of [44100, 48000]) {
      const short = new Float32Array(frameAt(end, rate) - 1);
      expect(() => excerpt(Buffer.from(encodeWav16([short], rate)), 65, 7.98)).toThrow(/不完整/);
    }
  });

  it('advertises the same five-minute window and eight-second default in both languages', () => {
    for (const zh of [true, false]) {
      expect(agentTools(zh, { listening: true }).find(tool => tool.name === 'listen')).toMatchObject({
        inputSchema: { properties: { seconds: { minimum: 0.1, maximum: 300, default: 8 } } },
      });
    }
  });

  it('bounds listening by the end of the first five minutes', () => {
    expect(listenRange(0, 10)).toBe(10);
    expect(listenRange(0, 300)).toBe(300);
    expect(listenRange(60, 240)).toBe(300);
    for (const [start, duration] of [
      [-1, 1],
      [NaN, 1],
      [0, NaN],
      [0, 0],
      [0, 0.09],
      [0, 300.01],
      [299, 2],
    ])
      expect(() => listenRange(start, duration)).toThrow();
    expect(listenRange(292, 8)).toBe(300);
  });

  it('finds annotated variants deterministically without a model', async () => {
    const hit = await samples('search', 'gm_epiano1', options);
    expect(hit.results[0]).toMatchObject({ key: 'gm_epiano1' });
    const id = (hit.results[0] as { id: string }).id;
    expect((await samples('info', id, options)).total).toBe(1);
    expect((await samples('search', '', { ...options, style: 'jazz' })).total).toBeGreaterThan(0);
    expect((await samples('search', 'x'.repeat(4096), options)).total).toBe(0);
    await expect(samples('search', '', { ...options, style: 'unknown' })).rejects.toThrow();
  });
  it('shares read-only knowledge and initializes independent projects without skills', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'nova-'));
    const dir = join(parent, 'song');
    try {
      const result = await init(dir);
      expect(result.functions).toBeGreaterThan(300);
      const other = join(parent, 'second');
      const root = result.knowledge;
      expect((await init(other)).knowledge).toBe(root);
      for (const song of [dir, other]) {
        expect(await readdir(song)).not.toContain('.agents');
        expect(await readFile(join(song, 'AGENTS.md'), 'utf8')).toBe(await projectInstructions());
      }
      for (const lang of ['zh', 'en'] as const) {
        const agent = await projectInstructions(lang);
        expect(agent).not.toMatch(/\{\{|skills?|技能|\.agents/i);
        expect(agent).not.toMatch(/\{\{|\bnova\s+(?:validate|knowledge)|standalone|独立工程/i);
        const links = [...agent.matchAll(/[a-z-]+\/[a-z-]+\.md/g)].map(m => m[0]);
        expect(new Set(links.map(link => link.split('/')[0])).size).toBe(6);
        for (const link of links) {
          const path = join(root, link);
          expect((await stat(path)).mode & 0o222).toBe(0);
          expect(await readFile(path, 'utf8')).not.toMatch(/SKILL\.md|references\/|\bSkill\b|\bnova\s+(?:samples|render|score|inspect|validate)\b/i);
        }
      }
      expect(await readFile(join(root, 'styles/city-pop.md'), 'utf8')).toContain('### 配器');
      expect(await readFile(join(root, 'strudel/functions.jsonl'), 'utf8')).toContain('"name":"stack"');
      const example = await readFile(join(root, 'notation/example.md'), 'utf8');
      const [melody, beat] = [...example.matchAll(/~~~\w+\n([^~]+)~~~/g)].map(m => m[1]);
      expect((await writeScore(melody, beat)).scored).toHaveLength(2);
      await expect(init(dir)).rejects.toThrow(/EEXIST/);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});
