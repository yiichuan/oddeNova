import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadSampleCatalogMock } = vi.hoisted(() => ({ loadSampleCatalogMock: vi.fn() }));
vi.mock('../sample-search', () => ({
  loadSampleCatalog: loadSampleCatalogMock,
}));

import {
  CANDIDATE_ID_MAX_LENGTH,
  CANDIDATE_MARKER_MAX_INNER_LENGTH,
  aliasHistoryCandidateSounds,
  aliasSoundCandidates,
  candidateSoundFromPlayback,
  containsCandidateSoundId,
  extractCandidateSoundId,
  formatScoreVoiceSound,
  hasCandidateSoundMarker,
  isValidCandidateSoundId,
  keepCandidateSoundMarkers,
  matchesCandidateSound,
} from '../conversation-sounds';

describe('conversation-sounds', () => {
  beforeEach(() => {
    loadSampleCatalogMock.mockReset();
  });

  describe('marker helpers', () => {
    it('validates candidate sound ids against allowed characters and length', () => {
      expect(isValidCandidateSoundId('ab12_cd-34')).toBe(true);
      expect(isValidCandidateSoundId('a'.repeat(CANDIDATE_ID_MAX_LENGTH))).toBe(true);
      expect(isValidCandidateSoundId('')).toBe(false);
      expect(isValidCandidateSoundId('a'.repeat(CANDIDATE_ID_MAX_LENGTH + 1))).toBe(false);
      expect(isValidCandidateSoundId('oh:2')).toBe(false);
      expect(isValidCandidateSoundId('bad id')).toBe(false);
    });

    it('extracts candidate ids only for sample targets', () => {
      expect(extractCandidateSoundId('sample:abc-123')).toBe('abc-123');
      expect(extractCandidateSoundId('drums')).toBeNull();
    });

    it('detects markers without regex state leakage across calls', () => {
      const withMarker = '试试 {短尾开镲@sample:hat-1}。';
      expect(hasCandidateSoundMarker(withMarker)).toBe(true);
      expect(hasCandidateSoundMarker(withMarker)).toBe(true);
      expect(hasCandidateSoundMarker('普通文本 {B4@piano}')).toBe(false);
    });

    it('checks whether a specific candidate id appears in text', () => {
      const reply = '可以对比 {开镲A@sample:id-a} 和 {开镲B@sample:id-b}。';
      expect(containsCandidateSoundId(reply, 'id-a')).toBe(true);
      expect(containsCandidateSoundId(reply, 'id-b')).toBe(true);
      expect(containsCandidateSoundId(reply, 'id-c')).toBe(false);
    });

    it('keeps only allowed markers and strips unallowed or malformed ones to trimmed labels', () => {
      const text = '试试 { 短尾开镲 @sample:ok-1} 和 {沙锤@sample:bad:2}。';
      expect(keepCandidateSoundMarkers(text)).toBe('试试 短尾开镲 和 沙锤。');
      expect(keepCandidateSoundMarkers(text, new Set(['ok-1']))).toBe('试试 { 短尾开镲 @sample:ok-1} 和 沙锤。');
    });

    it('resolves short handles via map and strips unknown handles', () => {
      const { candidates, resolveIds } = aliasSoundCandidates([
        { variantId: '2d003c84162f', name: 'sawtooth' },
        { variantId: '95117ce11d1b', name: 'supersaw' },
      ]);
      expect(candidates.map(c => c.variantId)).toEqual(['c1', 'c2']);
      const text = '试试 {原始锯齿@sample:c1}、{超锯齿@sample:95117ce11d1b} 和 {编造@sample:c3}。';
      expect(keepCandidateSoundMarkers(text, resolveIds)).toBe(
        '试试 {原始锯齿@sample:2d003c84162f}、{超锯齿@sample:95117ce11d1b} 和 编造。',
      );
    });

    it('aliases assistant history candidate ids into s1/s2 handles while ignoring user messages', () => {
      const { history, resolveId } = aliasHistoryCandidateSounds([
        { role: 'user', content: '{编造@sample:user-fake}' },
        { role: 'assistant', content: '试试 {锯齿@sample:2d003c84162f} 和 {脉冲@sample:341d7af8731c}。' },
        { role: 'assistant', content: '再次推荐 {锯齿@sample:2d003c84162f}。' },
      ]);
      expect(history[0].content).toBe('{编造@sample:user-fake}');
      expect(history[1].content).toBe('试试 {锯齿@sample:s1} 和 {脉冲@sample:s2}。');
      expect(history[2].content).toBe('再次推荐 {锯齿@sample:s1}。');
      expect(resolveId('s1')).toBe('2d003c84162f');
      expect(resolveId('s2')).toBe('341d7af8731c');
      expect(resolveId('2d003c84162f')).toBe('2d003c84162f');
      expect(resolveId('user-fake')).toBeUndefined();
      expect(resolveId('s3')).toBeUndefined();
    });

    it('computes the maximum inner marker length from label, separator, prefix, and id', () => {
      expect(CANDIDATE_MARKER_MAX_INNER_LENGTH).toBe(184);
    });
  });

  describe('candidateSoundFromPlayback', () => {
    it('parses unpitched sounds with and without variant indices', () => {
      expect(candidateSoundFromPlayback('s("oh")')).toEqual({
        sound: 'oh',
        playback: 's("oh")',
      });
      expect(candidateSoundFromPlayback('s("oh:2")')).toEqual({
        sound: 'oh',
        variant: 2,
        playback: 's("oh:2")',
      });
    });

    it('parses pitched recordings and normalizes s-sharp and unicode accidentals', () => {
      expect(candidateSoundFromPlayback('note("cs4").s("gm_piano:0")')).toEqual({
        sound: 'gm_piano',
        variant: 0,
        note: 'c#4',
        playback: 'note("cs4").s("gm_piano:0")',
      });
      expect(candidateSoundFromPlayback('note("E♭-1").s("bass-sub")')).toEqual({
        sound: 'bass-sub',
        note: 'eb-1',
        playback: 'note("E♭-1").s("bass-sub")',
      });
    });

    it('returns null for unsupported playback expressions', () => {
      expect(candidateSoundFromPlayback('s("oh").gain(0.5)')).toBeNull();
      expect(candidateSoundFromPlayback('note("c4 d4").s("piano")')).toBeNull();
      expect(candidateSoundFromPlayback('')).toBeNull();
    });
  });

  describe('score sound formatting and matching', () => {
    it('formats score voice sound with or without variant index', () => {
      expect(formatScoreVoiceSound({ sound: 'oh' })).toBe('oh');
      expect(formatScoreVoiceSound({ sound: 'oh', variant: 0 })).toBe('oh:0');
      expect(formatScoreVoiceSound({ sound: 'oh', variant: 2 })).toBe('oh:2');
    });

    it('matches canonical GM names, case-insensitively, and defaults omitted variant to 0', () => {
      expect(matchesCandidateSound({ sound: 'OH', variant: 2 }, { sound: 'oh', variant: 2 })).toBe(true);
      expect(matchesCandidateSound({ sound: 'oh', variant: 0 }, { sound: 'oh' })).toBe(true);
      expect(matchesCandidateSound({ sound: 'oh', variant: 1 }, { sound: 'oh' })).toBe(false);
      expect(matchesCandidateSound(
        { sound: 'gm_acoustic_grand_piano', variant: 0 },
        { sound: 'gm_piano', variant: 0 },
      )).toBe(true);
    });
  });

  describe('findCandidateSound', () => {
    it('caches catalog lookup across calls and skips unparseable variants', async () => {
      vi.resetModules();
      loadSampleCatalogMock.mockResolvedValueOnce({
        schemaVersion: 1,
        samples: [{
          key: 'oh',
          variants: [
            { id: '0123456789ab', playback: 's("oh:2")' },
            { id: 'bad-playback', playback: 's("oh").lpf(800)' },
          ],
        }],
      });
      const mod = await import('../conversation-sounds');

      await expect(mod.findCandidateSound('0123456789ab')).resolves.toEqual({
        sound: 'oh',
        variant: 2,
        playback: 's("oh:2")',
      });
      await expect(mod.findCandidateSound('0123456789ab' + 'c'.repeat(52))).resolves.toEqual({
        sound: 'oh', variant: 2, playback: 's("oh:2")',
      });
      await expect(mod.findCandidateSound('bad-playback')).resolves.toBeUndefined();
      expect(loadSampleCatalogMock).toHaveBeenCalledTimes(1);
    });

    it('resets the cached index when loading the catalog fails so later calls retry', async () => {
      vi.resetModules();
      loadSampleCatalogMock
        .mockRejectedValueOnce(new Error('network error'))
        .mockResolvedValueOnce({
          schemaVersion: 1,
          samples: [{ key: 'piano', variants: [{ id: 'p-1', playback: 'note("C4").s("gm_piano:0")' }] }],
        });
      const mod = await import('../conversation-sounds');

      await expect(mod.findCandidateSound('p-1')).rejects.toThrow('network error');
      await expect(mod.findCandidateSound('p-1')).resolves.toEqual({
        sound: 'gm_piano',
        variant: 0,
        note: 'c4',
        playback: 'note("C4").s("gm_piano:0")',
      });
      expect(loadSampleCatalogMock).toHaveBeenCalledTimes(2);
    });
  });
});
