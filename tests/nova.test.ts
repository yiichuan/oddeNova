import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { excerpt, listenRange, maxSeconds } from '../music/cli/listen';
import { analyze } from '../music/cli/analyze';
import { samples } from '../music/cli/samples';
import { compile } from '../music/cli/score';
import { init, projectInstructions } from '../music/workspace/init';
import { encodeWav16 } from '../src/lib/wav';

const abc = 'M:4/4\nL:1/8\nQ:1/4=96\nK:C\nV:keys sound=triangle gain=0.3\nC2 E2 G3 z |';
const grid = 'M:4/4\nV:kick sound=bd\nX... .... x... .... |';
const options = { limit: 5, offset: 0 };
describe('nova local music tools', () => {
  it('compiles both notations independently and together', () => {
    expect(compile(abc).bars).toBe(1);
    expect(compile(undefined, grid).tracks).toHaveLength(1);
    const score = compile(abc, grid);
    expect(score.tracks).toHaveLength(2);
    expect(score.code).toContain('setcpm(24)');
    expect(() => compile(abc, grid + ' % |')).toThrow(/小节数/);
    expect(() => compile('')).toThrow();
    expect(() => compile(undefined, 'bad')).toThrow();
  });
  it('checks PCM levels, silence, spectrum and truncation', () => {
    const pcm = new Float32Array(48000);
    const wav = () => Buffer.from(encodeWav16([pcm, pcm], 48000));
    expect(analyze(wav())).toMatchObject({ silentSeconds: 1, rmsDbFS: null, possibleClipping: false });
    pcm.forEach((_, i) => (pcm[i] = 0.5 * Math.sin((i * 2 * Math.PI * 440) / 48000)));
    expect(analyze(wav()).energyRatio.mid).toBeGreaterThan(0.99);
    pcm[0] = 1.5;
    expect(analyze(wav()).fullScaleSamples).toBe(2);
    expect(() => analyze(wav().subarray(0, 53))).toThrow();
    expect(() => analyze(Buffer.alloc(0))).toThrow();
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
    const pcm = new Float32Array(rate * maxSeconds);
    const full = excerpt(Buffer.from(encodeWav16([pcm, pcm], rate)), 0, maxSeconds);
    expect(full.length).toBeGreaterThan(150000);
    expect(full.length).toBeLessThan(165000);
    expect(() => excerpt(both, 1.5, 1)).toThrow(/不完整/);
    expect(() => excerpt(Buffer.alloc(0), 0, 1)).toThrow();
  });

  it('rejects invalid listening requests before rendering', () => {
    for (const [start, duration] of [
      [-1, 1],
      [NaN, 1],
      [0, NaN],
      [0, 0],
      [0, 9],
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
        expect(agent).toContain('nova knowledge');
        const links = [...agent.matchAll(/[a-z-]+\/[a-z-]+\.md/g)].map(m => m[0]);
        expect(new Set(links.map(link => link.split('/')[0])).size).toBe(6);
        for (const link of links) {
          const path = join(root, link);
          expect((await stat(path)).mode & 0o222).toBe(0);
          expect(await readFile(path, 'utf8')).not.toMatch(/SKILL\.md|references\/|\bSkill\b/);
        }
      }
      expect(await readFile(join(root, 'styles/city-pop.md'), 'utf8')).toContain('### 配器');
      expect(await readFile(join(root, 'strudel/functions.jsonl'), 'utf8')).toContain('"name":"stack"');
      const example = await readFile(join(root, 'notation/example.md'), 'utf8');
      const [melody, beat] = [...example.matchAll(/~~~\w+\n([^~]+)~~~/g)].map(m => m[1]);
      expect(compile(melody, beat).tracks).toHaveLength(2);
      await expect(init(dir)).rejects.toThrow(/EEXIST/);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});
