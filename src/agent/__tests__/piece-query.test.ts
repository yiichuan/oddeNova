import { describe, expect, it, vi } from 'vitest';
import { isPieceIntent, pieceIntent } from '../piece-form';
import { pieceContour, pieceFacts, pieceNotes, pieceOverview, pieceTime } from '../piece-query';
import { routeConversation } from '../router';
import type { LLMCaller } from '../loop';
import type { ScorePlan } from '../score-plan';
import type { SoundingLayers } from '../groove';

const plan: ScorePlan = {
  shape: 'form',
  sections: [
    { name: 'Intro', bars: 2, about: 'bells: sparse' },
    { name: 'Climax', bars: 2, about: 'full chords at the top' },
  ],
  melody: { voice: 'RH', anchors: [] },
  motifPlacement: { voice: 'RH', bars: [1, 3], length: 1, about: 'A up to E' },
};

describe('the plan kept beside the code', () => {
  it('reads the sections with their bars, the lead and the motif from a score plan', () => {
    expect(pieceIntent(plan)).toEqual({
      form: [
        { name: 'Intro', from: 1, to: 2, about: 'bells: sparse' },
        { name: 'Climax', from: 3, to: 4, about: 'full chords at the top' },
      ],
      lead: 'RH',
      motif: { voice: 'RH', bars: [1, 3], about: 'A up to E' },
    });
    expect(pieceIntent({ ...plan, melody: undefined, motifPlacement: undefined })).toEqual({
      form: [{ name: 'Intro', from: 1, to: 2, about: 'bells: sparse' }, { name: 'Climax', from: 3, to: 4, about: 'full chords at the top' }],
    });
  });

  it('accepts only well-formed stored plans', () => {
    expect(isPieceIntent(pieceIntent(plan))).toBe(true);
    expect(isPieceIntent({ form: [{ name: 'A', from: '1', to: 4 }] })).toBe(false);
    expect(isPieceIntent({ form: [], motif: { voice: 'RH', bars: 'x' } })).toBe(false);
    expect(isPieceIntent(null)).toBe(false);
  });
});

// Four bars at 15 bars a minute (4 s a bar): bass throughout, a lead that peaks in bar 3.
const layers: SoundingLayers = {
  BASS: [0, 1, 2, 3].map(bar => ({ begin: bar, end: bar + 1, midi: 38, sound: 'piano', level: 0.5 })),
  RH: [
    { begin: 2, end: 2.5, midi: 86, sound: 'piano', level: 1 },
    { begin: 2.5, end: 3, midi: 88, sound: 'piano', level: 0.9 },
    { begin: 3, end: 4, midi: 81, sound: 'piano', level: 0.6 },
  ],
};
const code = '// Holy | BPM: 60\nsetcpm(15)\nstack(note("d2"))';
const facts = pieceFacts(code, layers, 4, pieceIntent(plan));

describe('reading the piece', () => {
  it('gives tempo, length, layers with the bars they sound in, and the planned sections with their times', () => {
    const view = pieceOverview(facts, false);
    expect(view).toContain('Tempo 60 BPM, 4.00 s per bar, 4 bars, 0:16.0 long.');
    expect(view).toContain('- BASS: sound piano, range D2–D2, sounds in bars 1-4, 4 notes');
    expect(view).toContain('- RH: sound piano, range A5–E6, sounds in bars 3-4, 3 notes');
    expect(view).toContain('- Climax 3-4 (0:08.0–0:16.0): full chords at the top');
    expect(view).toContain('Lead voice: RH');
    expect(pieceOverview(pieceFacts(code, layers, 6, pieceIntent(plan)), false)).toContain('The plan has 4 bars and the code 6');
    expect(pieceOverview(pieceFacts(code, layers, 4), false)).not.toContain('planned');
  });

  it('shows where the music builds and peaks, bar by bar or a few bars per row', () => {
    const rows = pieceContour(facts, {}, false).split('\n');
    expect(rows[1]).toBe('1 | 0:00.0–0:04.0 | BASS | 1 | D2–D2 | 0.50/0.50');
    expect(rows[3]).toBe('3 | 0:08.0–0:12.0 | BASS RH | 3 | D2–E6 | 1.00/0.80');
    const only = pieceContour(facts, { from: 3, to: 4, layers: ['rh'] }, false).split('\n');
    expect(only.slice(1)).toEqual(['3 | 0:08.0–0:12.0 | RH | 2 | D6–E6 | 1.00/0.95', '4 | 0:12.0–0:16.0 | RH | 1 | A5–A5 | 0.60/0.60']);
    const long = pieceFacts(code, layers, 200);
    expect(pieceContour(long, {}, false).split('\n')).toHaveLength(1 + 50);
  });

  it('reads the notes of a few bars and converts bars and times', () => {
    expect(pieceNotes(facts, { from: 3, to: 3, layers: ['RH'] }, false)).toContain('  3| D6 / - / E6 / -');
    expect(pieceTime(facts, { bars: [3], times: ['0:09', 30] }, false)).toBe(
      'Bar 3: 0:08.0–0:12.0\n0:09.0: bar 3, beat 2\n0:30.0: past the end (4 bars)');
  });
});

describe('Router reading the piece', () => {
  it('reads before it answers, and hands the readings on with its answer', async () => {
    const chatWithTools = vi.fn<LLMCaller['chatWithTools']>()
      .mockResolvedValueOnce({ content: null, toolCalls: [{ id: 'r1', name: 'pieceOverview', arguments: '{}' }] })
      .mockResolvedValueOnce({ content: null, toolCalls: [{ id: 'r2', name: 'pieceContour', arguments: '{"from":3}' }] })
      .mockResolvedValueOnce({ content: 'The climax is bars 3-4, 0:08-0:16.', toolCalls: [] });
    const readPiece = vi.fn(async (tool: string) => `read ${tool}`);
    const decision = await routeConversation({ chatWithTools }, [], 'Where is the climax?', { hasCode: true, hasHumming: false }, { readPiece });
    expect(decision).toEqual({
      kind: 'reply',
      text: 'The climax is bars 3-4, 0:08-0:16.',
      readings: [
        { tool: 'pieceOverview', args: {}, result: 'read pieceOverview' },
        { tool: 'pieceContour', args: { from: 3 }, result: 'read pieceContour' },
      ],
    });
    const last = chatWithTools.mock.calls[2][0];
    expect(last.slice(-2)).toEqual([
      { role: 'assistant', content: null, tool_calls: [{ id: 'r2', type: 'function', function: { name: 'pieceContour', arguments: '{"from":3}' } }] },
      { role: 'tool', tool_call_id: 'r2', name: 'pieceContour', content: 'read pieceContour' },
    ]);
  });

  it('offers no reads without a score, and stops offering them after enough reads', async () => {
    const reads = Array.from({ length: 6 }, (_, index) => ({ content: null, toolCalls: [{ id: `r${index}`, name: 'pieceTime', arguments: '{"bars":[1]}' }] }));
    const chatWithTools = vi.fn<LLMCaller['chatWithTools']>();
    for (const read of reads) chatWithTools.mockResolvedValueOnce(read);
    chatWithTools.mockResolvedValueOnce({ content: 'Bar 1 starts at 0:00.', toolCalls: [] });
    await routeConversation({ chatWithTools }, [], 'When is bar 1?', { hasCode: true, hasHumming: false }, { readPiece: async () => 'x' });
    const offered = chatWithTools.mock.calls.map(call => call[1].map(tool => tool.function.name));
    expect(offered[0]).toContain('pieceTime');
    expect(offered[6]).not.toContain('pieceTime');

    const empty = vi.fn<LLMCaller['chatWithTools']>().mockResolvedValueOnce({ content: 'Hi', toolCalls: [] });
    await routeConversation({ chatWithTools: empty }, [], 'Hi', { hasCode: false, hasHumming: false }, { readPiece: async () => 'x' });
    expect(empty.mock.calls[0][1].map(tool => tool.function.name)).not.toContain('pieceOverview');
  });
});
