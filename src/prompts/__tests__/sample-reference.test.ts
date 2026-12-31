import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_SYNTHS, DIRT_SAMPLES, DRUM_MACHINE_SAMPLES, GM_INSTRUMENTS, MELODIC_SAMPLES, MRIDANGAM_SAMPLES, VCSL_SAMPLES,
  findUnknownSamples,
} from '../../lib/sample-allowlist';
import type { SearchCatalog } from '../../lib/sample-search';

const catalog = JSON.parse(readFileSync(
  new URL('../../../public/sample-annotations/catalog.json', import.meta.url),
  'utf8',
)) as SearchCatalog;

describe('search catalog playback', () => {
  // The Session prompt no longer lists sample names, so search must reach every legal one.
  it('covers every allowlisted built-in name', () => {
    const searchable = new Set(catalog.samples.flatMap(sample => [sample.key, ...sample.aliases]));
    const missing = [
      ...BUILTIN_SYNTHS, ...DIRT_SAMPLES, ...DRUM_MACHINE_SAMPLES, ...GM_INSTRUMENTS,
      ...MELODIC_SAMPLES, ...MRIDANGAM_SAMPLES, ...VCSL_SAMPLES,
    ].filter(name => !searchable.has(name));
    expect(missing).toEqual([]);
  });

  it('accepts the playback mappings returned by the search catalog', () => {
    const rejected = catalog.samples.flatMap(sample =>
      sample.variants.flatMap(variant => findUnknownSamples(variant.playback)),
    );
    expect([...new Set(rejected)]).toEqual([]);
  });
});
