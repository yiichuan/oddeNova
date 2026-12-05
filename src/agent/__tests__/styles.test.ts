import { describe, expect, it } from 'vitest';
import { STYLE_CATALOG, STYLE_IDS, GUIDE_STYLE_IDS } from '../styles/catalog';
import { STYLE_CARDS, STYLE_EXEMPLARS, lookupStyles } from '../styles';
import { STYLE_CARD_SECTIONS } from '../styles/types';
import { translateAbc } from '../abc-score';

describe('style library', () => {
  it('has a card and an exemplar list for every guide style, and nothing else', () => {
    expect(new Set(STYLE_IDS).size).toBe(STYLE_IDS.length);
    for (const id of GUIDE_STYLE_IDS) expect(STYLE_IDS).toContain(id);
    expect(Object.keys(STYLE_CARDS).sort()).toEqual([...GUIDE_STYLE_IDS].sort());
    expect(Object.keys(STYLE_EXEMPLARS).sort()).toEqual([...GUIDE_STYLE_IDS].sort());
  });

  it('writes every card under the same sections, in order', () => {
    for (const id of GUIDE_STYLE_IDS) {
      const headings = STYLE_CARDS[id].split('\n').filter(line => line.startsWith('### ')).map(line => line.slice(4));
      expect(headings, id).toEqual([...STYLE_CARD_SECTIONS]);
    }
  });

  // A card is a practitioner's reading of the style, not instructions for this app's code or sample library.
  it('keeps cards free of code and sample names', () => {
    for (const id of GUIDE_STYLE_IDS) {
      expect(STYLE_CARDS[id], id).not.toMatch(/`|Strudel|检索|orbit|\bgm_|\.\w+\(/);
    }
  });

  // Exemplars arrive later; whatever is filled in must be a score writeScore can play.
  it('keeps every exemplar complete and translatable', () => {
    for (const [id, exemplars] of Object.entries(STYLE_EXEMPLARS)) {
      for (const exemplar of exemplars) {
        const label = `${id}: ${exemplar.title}`;
        expect(exemplar.title.trim(), label).not.toBe('');
        expect(exemplar.notes.trim(), label).not.toBe('');
        expect(() => translateAbc(exemplar.abc), label).not.toThrow();
        expect(translateAbc(exemplar.abc).warnings, label).toEqual([]);
      }
    }
  });
});

describe('lookupStyles', () => {
  it('returns cards in the order asked, without duplicates, and leaves out empty exemplar lists', () => {
    const result = lookupStyles(['city-pop', 'City-Pop']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.styles.map(style => style.id)).toEqual(['city-pop']);
    expect(result.styles[0].name).toBe(STYLE_CATALOG.find(style => style.id === 'city-pop')!.name);
    for (const style of result.styles) {
      if (!STYLE_EXEMPLARS[style.id].some(exemplar => exemplar.abc.trim())) expect(style.exemplars).toBeUndefined();
    }
  });

  it('names the styles it does not know', () => {
    expect(lookupStyles(['city-pop', 'jazz', 'polka'])).toEqual({ ok: false, unknown: ['jazz', 'polka'] });
  });
});
