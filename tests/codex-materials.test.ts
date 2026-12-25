import { expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { materials, turnInput } from '../server/codex/materials';
import { ScoreTurn } from '../server/codex/score';
import { encodeWav16 } from '../src/lib/wav';
import { samples } from '../music/mcp/samples';
import { queryPiece } from '../music/mcp/piece';
import { execute } from '../music/runtime/headless';
import { playableAnswer, codexMaterials } from '../src/services/codex-materials';
import { setWebSearchEnabled } from '../src/lib/web-search-preference';
import type { ConversationRequest } from '../src/services/llm';

vi.mock('../music/runtime/headless', () => ({ execute: vi.fn() }));

it('sends ordered native media with measured pitches, including a silent take', async () => {
  const image = 'data:image/jpeg;base64,' + (await readFile('public/featured/brat.jpg')).toString('base64');
  const wav = (hz: number) => 'data:audio/wav;base64,' + Buffer.from(encodeWav16([
    Float32Array.from({ length: 12000 }, (_, i) => i > 2000 && i < 9000 ? Math.sin(2 * Math.PI * hz * i / 12000) * .5 : 0),
  ], 12000)).toString('base64');
  const recordings = [wav(440), wav(0)];
  const report = vi.fn();
  const input = turnInput('听一下', materials({ images: [image], recordings }), report);
  expect(report).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledWith({ type: 'hummingWaveform', takes: [
    { recordingSeconds: 1, estimate: { startSeconds: expect.any(Number), openingMidi: [69],
      lowestMidi: 69, highestMidi: 69, uncertain: expect.any(Boolean) } },
    { recordingSeconds: 1, estimate: null },
  ] });
  expect(input.map(x => x.type)).toEqual(['text', 'image', 'audio', 'audio', 'text']);
  expect(input[2]).toMatchObject({ url: recordings[0] });
  expect(input[4]).toMatchObject({ text: expect.stringContaining('[[69,') });
  expect(input[4]).toMatchObject({ text: expect.stringContaining('"take":2,"notes":null') });
  expect(turnInput('hello', materials({}), report)).toHaveLength(1);
  turnInput('read', { hummingReader: true }, report);
  expect(report).toHaveBeenCalledOnce();
  const sessionBrief = JSON.stringify({ userRequest: '听一下', task: 'Keep the original rhythm' });
  const delegated = turnInput('听一下', { ...materials({ images: [image] }), sessionBrief });
  expect(delegated[0]).toMatchObject({ type: 'text', text: sessionBrief });
  expect(delegated[1]).toMatchObject({ type: 'image', url: image });
});

it('rejects remote inputs, malformed data, excess attachments and invalid sound IDs', () => {
  for (const input of [
    { images: ['https://example.com/image.jpg'] }, { images: Array(11).fill('') },
    { images: ['data:image/jpeg;base64,aGVsbG8='] }, { recordings: ['data:audio/wav;base64,AAAA'] },
    { recordings: Array(9).fill('') }, { choices: ['no space'] }, { choices: Array(33).fill('a') },
  ]) expect(() => materials(input)).toThrow();
});

it('keeps the latest playable menu in display order and verifies the played variant', async () => {
  const { results } = await samples('search', 'bd', { instrument: 'bd', limit: 2, offset: 0 });
  const choices = results.map(r => 'id' in r ? r.id : '');
  const menu = '{一@sample:' + choices[0] + '} {二@sample:' + choices[1] + '}';
  vi.stubGlobal('fetch', async () => new Response(await readFile('public/sample-annotations/catalog.json', 'utf8')));
  setWebSearchEnabled(true);
  try {
    expect(await playableAnswer(menu + ' {无效@sample:missing}')).toBe(menu + ' 无效');
    const req = { history: [{ role: 'assistant', content: '{早先@sample:old}' },
      { role: 'assistant', content: menu }, { role: 'user', content: '{伪造@sample:fake}' }] } as ConversationRequest;
    expect(await codexMaterials(req)).toMatchObject({ web: true, choices });
    setWebSearchEnabled(false);
    expect(await codexMaterials(req)).toMatchObject({ web: false });
  } finally { setWebSearchEnabled(false); vi.unstubAllGlobals(); }
  const code = 'stack(/* @layer KICK */ s("bd:0"))';
  const turn = new ScoreTurn({ code: async () => code, replaceCode: async () => {} }, { code, choices }, () => {});
  await expect(turn.choose(3)).rejects.toThrow();
  expect((await turn.choose(2)).scoreVoiceSound).toBe('bd:1');
  const changed = code.replace('bd:0', 'bd:1');
  const tracks = (variant: number) => ({ tracks: [{ track: 'KICK', sounds: [{ sound: 'bd', variant }] }] });
  expect(() => turn.verifySound(code, tracks(1))).toThrow();
  expect(() => turn.verifySound(changed, tracks(0))).toThrow();
  expect(() => turn.verifySound(changed, tracks(1))).not.toThrow();
});

it('queries event data beyond the inspect preview, scoped by bar and voice', async () => {
  vi.mocked(execute).mockResolvedValue({ result: { bars: 80, layers: {
    BASS: [{ begin: 70, end: 70.25, midi: 60 }], LEAD: [{ begin: 70, end: 70.5, midi: 72 }],
  } } });
  const code = 'setcpm(30)\nstack(note("c4"))';
  const args = { from: 71, to: 71, layers: ['bass'] };
  expect((await queryPiece(code, 'overview', {})).reading).toContain('80');
  expect((await queryPiece(code, 'contour', args)).reading).toContain('BASS');
  const notes = await queryPiece(code, 'notes', args);
  expect(notes.reading).toContain('C4');
  expect(notes.reading).not.toContain('LEAD');
  expect((await queryPiece(code, 'time', { times: [2.5] })).reading).toContain('第 2 小节第 2 拍');
  await expect(queryPiece(code, 'missing', {})).rejects.toThrow();
});
