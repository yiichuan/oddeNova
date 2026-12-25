import type { SampleVariant, SearchCatalog, SearchSample } from './sample-search';
import { serializeFullCatalog } from './sample-catalog-context';
import { measuredEnvelopeTextEn } from './measured-envelope';
import type { GenreAnnotation } from '../sample-library/genre-annotation';

export type SampleGenres = Record<string, Omit<GenreAnnotation, 'heard'>>;
/** English for the Chinese catalog and genre text the models read, keyed by `textKey` of the Chinese. */
export type SampleEnglish = ReadonlyMap<string, string>;

/** A short key for a piece of source text (two 32-bit FNV-1a hashes), so the English files hold
 *  no Chinese. Collisions are negligible for the tens of thousands of strings translated. */
export function textKey(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x5bd1e995) ^ (b >>> 15);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

const cell = (value: unknown) => String(value ?? '-')
  .replaceAll('|', '\\u007c').replaceAll('\r', '\\r').replaceAll('\n', '\\n');

let pending: Promise<ReadonlyMap<string, string>> | undefined;
let pendingGenres: Promise<SampleGenres | null> | undefined;
const pendingEnglish = new Map<string, Promise<SampleEnglish>>();

function loadEnglish(file: string): Promise<SampleEnglish> {
  let promise = pendingEnglish.get(file);
  if (!promise) {
    // Without a translation file the models get the Chinese text, so searching still works.
    promise = fetch('/sample-annotations/' + file, { cache: 'no-cache' }).then(async response => {
      if (!response.ok) throw Error(`${file} unavailable (HTTP ${response.status})`);
      const data: unknown = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error(`Invalid ${file}`);
      return new Map(Object.entries(data).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    }).catch(() => {
      pendingEnglish.delete(file);
      return new Map<string, string>();
    });
    pendingEnglish.set(file, promise);
  }
  return promise;
}

/** English for categories, sound descriptions and associations. */
export const loadSampleEnglish = () => loadEnglish('catalog-english.json');
/** English for the role and reason of each genre recommendation. */
export const loadGenreEnglish = () => loadEnglish('genres-english.json');

const english = (map: SampleEnglish, text: string) => map.get(textKey(text)) ?? text;
/** A sample's category as the models read it. */
export const categoryEn = (sample: SearchSample, map: SampleEnglish) =>
  sample.category ? english(map, sample.category) : 'Uncategorized';
/** A file's description and associations as the models read them. */
export function descriptionEn(variant: SampleVariant, map: SampleEnglish) {
  const description = variant.soundDescription;
  return description && {
    text: english(map, description.text),
    associations: description.associations.map(association => english(map, association)),
  };
}

export function loadSampleGenres() {
  pendingGenres ??= fetch('/sample-annotations/genres.json', { cache: 'no-cache' }).then(async response => {
    if (!response.ok) throw Error('Sample genre annotations unavailable');
    return await response.json() as SampleGenres;
  }).catch(() => {
    pendingGenres = undefined;
    return null;
  });
  return pendingGenres;
}

export function loadSampleOverviews() {
  pending ??= fetch('/sample-annotations/guide.json', { cache: 'no-cache' }).then(async response => {
    if (!response.ok) throw Error(`Sample guide unavailable (HTTP ${response.status})`);
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid sample guide');
    const entries = Object.entries(data);
    if (!entries.length || entries.some(([, value]) => typeof value !== 'string' || !value.trim())) {
      throw Error('Invalid sample guide');
    }
    return new Map<string, string>(entries);
  }).catch(error => {
    pending = undefined;
    throw error;
  });
  return pending;
}

/** A sound name's overview for the models; a name without one gets its catalog summary. */
export const overviewOf = (sample: SearchSample, overviews: ReadonlyMap<string, string>) =>
  overviews.get(sample.key) ?? (sample.summary || 'not yet annotated');

/** The guide's line for one sound name: what the retriever sees before opening its files. */
export function guideLine(sample: SearchSample, overviews: ReadonlyMap<string, string>): string {
  return [sample.key, overviewOf(sample, overviews)].map(cell).join('|');
}

const DETAIL_COLUMNS = 'variantId|index|rootNote|articulation|event_form|pitchedness|brightness|body|texture_tags(comma-separated)|distortion|attack|shape|tail|reverb|description|associations|measured_envelope|playback';

/** The legend sent with the first opened sound. */
export function detailLegend(withGenres: boolean): string {
  return [
    'Each @ line gives a legal sample name and its catalog category. Each following line is one file.',
    'Columns: ' + DETAIL_COLUMNS + (withGenres ? '|genre_picks' : ''),
    '- means no value or no annotation. rootNote is the sample\'s root or the pitch a rendered preset was auditioned at, not the variant index; one index can have several roots.',
    'measured_envelope is measured from the audio: attack time, and whether the sound sustains while held or how long it takes to die away. Use it for note lengths, retriggering and tails. attack/shape/tail also come from the measurement and win over the description when they disagree. description and associations describe the timbre; associations are sounds that sound alike, not the actual source.'
      + (withGenres ? ' genre_picks lists the requested styles this file was recommended for, with its role and reason.' : ''),
  ].join('\n');
}

/** A sound name's @ line in the file details. */
export const detailHeading = (sample: SearchSample, map: SampleEnglish) => `@ ${cell(sample.key)} | ${cell(categoryEn(sample, map))}`;

/** One file's row once its sound is opened: the catalog row, then description, associations,
 *  measured envelope and playback code (a genre column follows when the request names styles). */
export function variantDetailText(variantText: string, variant: SampleVariant, map: SampleEnglish): string {
  const description = descriptionEn(variant, map);
  return [
    variantText.split('\n').at(-1),
    cell(description?.text), cell(description?.associations.join('; ') || undefined),
    cell(variant.measuredEnvelope && measuredEnvelopeTextEn(variant.measuredEnvelope)),
    cell(variant.playback),
  ].join('|');
}

export function createSampleGuide(catalog: SearchCatalog, overviews: ReadonlyMap<string, string>,
  map: SampleEnglish = new Map()) {
  const categories = new Map<string, SearchSample[]>();
  for (const sample of catalog.samples) {
    const category = categoryEn(sample, map);
    const group = categories.get(category) ?? [];
    group.push(sample);
    categories.set(category, group);
  }
  const guide = ['Columns: sound name|overview'];
  for (const [category, samples] of categories) {
    guide.push(`@ ${cell(category)} (${samples.length} sounds)`);
    for (const sample of samples) {
      guide.push(guideLine(sample, overviews));
    }
  }

  const { rows, variantTexts } = serializeFullCatalog(catalog);
  const details = new Map<string, Array<{ id: string; row: (typeof rows)[string]; text: string }>>();
  for (const [id, row] of Object.entries(rows)) {
    const { sample, variant } = row;
    const group = details.get(sample.key) ?? [];
    group.push({ id, row, text: variantDetailText(variantTexts.get(variant)!, variant, map) });
    details.set(sample.key, group);
  }

  return {
    guide: guide.join('\n'),
    startLookup(styles = new Set<string>(), genres: SampleGenres | null = null, genreMap: SampleEnglish = new Map()) {
      const loaded = new Set<string>();
      const allowed: typeof rows = Object.create(null);
      const recommendations = new Map<string, GenreAnnotation['styles']>();
      const styleMatches = new Map<string, Map<string, number[]>>();
      if (genres) {
        for (const [id, { sample, variant }] of Object.entries(rows)) {
          const annotation = genres[variant.id];
          if (!annotation || !variant.sha256 || annotation.sha256 !== variant.sha256) continue;
          const matches = annotation.styles.filter(style => styles.has(style.id))
            .map(style => ({ ...style, role: english(genreMap, style.role), reason: english(genreMap, style.reason) }));
          if (!matches.length) continue;
          recommendations.set(id, matches);
          for (const style of matches) {
            const names = styleMatches.get(style.id) ?? new Map<string, number[]>();
            const indices = names.get(sample.key) ?? [];
            indices.push(variant.index);
            names.set(sample.key, indices);
            styleMatches.set(style.id, names);
          }
        }
      }
      const genreMatches = Object.fromEntries([...styleMatches].map(([style, names]) =>
        [style, Object.fromEntries(names)]));
      // Both the browser retriever and native Picker use the same file evidence.
      function filesFor(name: string) {
        const group = details.get(name);
        if (!group?.length) return;
        return {
          heading: detailHeading(group[0].row.sample, map),
          rows: group.map(({ id, row, text }) => {
            const genres = recommendations.get(id);
            return { id, row, text: recommendations.size ? text + '|' + cell(genres && JSON.stringify(genres)) : text };
          }),
        };
      }
      return {
        filesFor,
        legend: detailLegend(recommendations.size > 0),
        allowed,
        genreMatches,
        read(args: unknown) {
          const names = (args as { names?: unknown } | null)?.names;
          if (!Array.isArray(names) || !names.length || names.some(name => typeof name !== 'string')) {
            return 'names must be a nonempty array of exact sound names.';
          }
          const lines: string[] = [];
          for (const name of new Set<string>(names)) {
            const group = filesFor(name);
            if (!group) lines.push(`Unknown sound name or no files: ${cell(name)}`);
            else if (loaded.has(name)) lines.push(`Already opened: ${cell(name)}. Its full details are in an earlier tool message; use them directly.`);
            else {
              if (!loaded.size) lines.push(detailLegend(recommendations.size > 0));
              lines.push(group.heading);
              for (const { id, row, text } of group.rows) {
                allowed[id] = row;
                lines.push(text);
              }
              loaded.add(name);
            }
          }
          lines.push(`All opened sounds: ${JSON.stringify([...loaded])}`);
          lines.push('Opened details stay in the conversation. Return once the candidates and evidence are enough; open related unread sounds only for a specific gap.');
          return lines.join('\n');
        },
      };
    },
  };
}
