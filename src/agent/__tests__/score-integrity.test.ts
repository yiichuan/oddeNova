import { describe, expect, it } from 'vitest';
import { integrityIssues, normalizeTrack, randomUses, scoreTracksIn, sharedCode } from '../score-integrity';

describe('randomUses', () => {
  it('finds random functions and random mini-notation, not lookalikes', () => {
    expect(randomUses('s("hh*8").sometimesBy(0.3, x => x.ply(2)).gain(rand.range(.5, 1))')).toEqual(['sometimesBy', 'rand']);
    expect(randomUses('s("bd? sd [hh|oh]")')).toEqual(['?', '|']);
    expect(randomUses('note("c e").lpf(sine.range(400, 900)) // sometimes louder')).toEqual([]);
    expect(randomUses("samples({ a: 'https://x.org/a.wav?raw=1' })")).toEqual([]);
  });
});

const SCORE_TRACK = 'note(`\n  C5 D5\n`).slow(1)\n  .velocity(`\n  0.5 0.6\n`.slow(1))\n  .s("gm_piano")';
const piece = (melody: string, extra = '') => `setcpm(20)\nstack(\n  /* @layer MEL */\n  // 旋律\n  ${melody}${extra}\n)`;

describe('integrityIssues', () => {
  it('refuses an edited score track and leaves an unchanged one alone', () => {
    const scoreTracks = scoreTracksIn(piece(SCORE_TRACK));
    expect(scoreTracks).toEqual({ MEL: normalizeTrack(SCORE_TRACK) });
    expect(integrityIssues(piece(SCORE_TRACK), { scoreTracks })).toEqual([]);
    expect(integrityIssues(piece(SCORE_TRACK.replace('D5', 'E5')), { scoreTracks })).toEqual([{ kind: 'edited-score-track', track: 'MEL' }]);
    expect(integrityIssues(piece(SCORE_TRACK.replace('"gm_piano"', '"gm_harp"')), { scoreTracks })).toEqual([{ kind: 'edited-score-track', track: 'MEL' }]);
  });

  it('lets calls chained on after a score track change, randomness aside', () => {
    const scoreTracks = scoreTracksIn(piece(SCORE_TRACK));
    expect(integrityIssues(piece(`${SCORE_TRACK}\n  .late(1/8)\n  .room(0.3)`), { scoreTracks })).toEqual([]);
    expect(integrityIssues(piece(`${SCORE_TRACK}.sometimes(x => x.speed(2))`), { scoreTracks }))
      .toEqual([{ kind: 'random', track: 'MEL', uses: ['sometimes'] }]);
  });

  it('lets a layer in the score\'s format that the score does not cover change as code', () => {
    const baselineLayers = { MEL: normalizeTrack(SCORE_TRACK) };
    expect(integrityIssues(piece(SCORE_TRACK.replace('D5', 'E5')), { scoreTracks: {}, baselineLayers })).toEqual([]);
  });

  it('refuses a hand-written track in the score format, randomness, and hand-written drums in a scored piece', () => {
    const code = `setcpm(20)\nstack(\n  /* @layer MEL */\n  ${SCORE_TRACK},\n  /* @layer HAT */\n  s("hh*8").degradeBy(0.2)\n)`;
    expect(integrityIssues(code, { scoreTracks: {} })).toEqual([
      { kind: 'edited-score-track', track: 'MEL' },
      { kind: 'random', track: 'HAT', uses: ['degradeBy'] },
    ]);
    expect(integrityIssues(code, { scoreTracks: { MEL: normalizeTrack(SCORE_TRACK) } })).toEqual([
      { kind: 'random', track: 'HAT', uses: ['degradeBy'] },
      { kind: 'unscored-drums', track: 'HAT' },
    ]);
  });

  it('refuses only the randomness a run adds to shared code, even after the tempo or other shared code changes', () => {
    const old = 'setcpm(20)\nlet riff = choose("c", "e")\nstack(\n  /* @layer LEAD */\n  note("c e").s("sine")\n)';
    const context = { scoreTracks: {}, baselineLayers: {}, baselineShared: sharedCode(old) };
    expect(integrityIssues(old.replace('setcpm(20)', 'setcpm(24)'), context)).toEqual([]);
    const added = old.replace(/\n\)$/, '\n).sometimes(x => x.speed(2))');
    expect(integrityIssues(added, context)).toEqual([{ kind: 'random', uses: ['sometimes'] }]);
    const twice = old.replace('let riff', 'let other = choose("d", "f")\nlet riff');
    expect(integrityIssues(twice, context)).toEqual([{ kind: 'random', uses: ['choose'] }]);
    // Without a baseline, as for code checked on its own, all randomness counts.
    expect(integrityIssues(old)).toEqual([{ kind: 'random', uses: ['choose'] }]);
  });

  it('leaves layers the run started with alone', () => {
    const code = 'stack(\n  /* @layer HAT */\n  s("hh*8").sometimes(x => x.ply(2))\n)';
    expect(integrityIssues(code, { scoreTracks: {}, baselineLayers: { HAT: normalizeTrack('s("hh*8").sometimes(x => x.ply(2))') } })).toEqual([]);
  });
});
