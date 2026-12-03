import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { translateAbc } from '../agent/abc-score';
import { STYLE_IDS } from '../agent/styles/catalog';
import type { SearchCatalog } from '../lib/sample-search';
import { passageCode, STYLE_PASSAGES } from './style-passages';

const catalog = JSON.parse(readFileSync('public/sample-annotations/catalog.json', 'utf8')) as SearchCatalog;
const samples = new Map(catalog.samples.map(sample => [sample.key, sample]));

describe('style passages', () => {
  for (const passage of STYLE_PASSAGES) {
    it(`${passage.style}: scores every pitched part cleanly`, () => {
      expect(STYLE_IDS).toContain(passage.style);
      const abc = [passage.header, ...passage.roles.filter(role => role.score)
        .map(role => `V:${role.id} sound=${role.initial} ${role.score!.attributes}\n${role.score!.body}`)].join('\n');
      const translation = translateAbc(abc);
      expect(translation.warnings).toEqual([]);
      expect(translation.bars).toBe(8);
    });

    it(`${passage.style}: auditions only sounds in the catalog`, () => {
      for (const role of passage.roles) {
        expect(Boolean(role.score) !== Boolean(role.pattern), role.id).toBe(true);
        for (const key of role.candidates) expect(samples.has(key), `${role.id}: ${key}`).toBe(true);
        const [key, index] = role.initial.split(':');
        expect(role.candidates, role.id).toContain(key);
        expect(samples.get(key)?.variants.some(variant => variant.index === Number(index)), role.initial).toBe(true);
      }
    });
  }

  it('plays the chosen sounds and leaves muted parts out', () => {
    const passage = STYLE_PASSAGES[0];
    const code = passageCode(passage, { EP: 'gm_epiano1:3', SNARE: 'RolandTR909_sd:1' }, new Set(['LEAD', 'KICK']));
    expect(code).toContain('setcpm(27)');
    expect(code).toContain('.s("gm_epiano1:3")');
    expect(code).toContain('RolandTR909_sd:1 ~ RolandTR909_sd:1');
    expect(code).not.toContain('@layer LEAD');
    expect(code).not.toContain('@layer KICK');
    expect(code).toContain('@layer BASS');
  });
});
