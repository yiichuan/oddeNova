import { candidateSoundFromPlayback, formatScoreVoiceSound } from '../../src/lib/conversation-sounds';
import { readFile, stat } from 'node:fs/promises';
import { createSampleGuide, type SampleGenres } from '../../src/lib/sample-guide';
import type { SearchCatalog } from '../../src/lib/sample-search';
import { STYLE_CATALOG } from '../../src/agent/styles/catalog';

type Genres = Record<string, { sha256: string; styles: { id: string; role: string; reason: string }[] }>;
type Filters = { instrument?: string; character?: string; style?: string; limit: number; offset: number };

const files = new Map<string, { stamp: string; value: Promise<unknown> }>();

export async function data<T>(name: string): Promise<T> {
  const url = new URL('../../public/sample-annotations/' + name + '.json', import.meta.url);
  const { mtimeMs, size, ino } = await stat(url);
  const stamp = [mtimeMs, size, ino].join('/');
  const cached = files.get(name);
  if (cached?.stamp === stamp) return cached.value as Promise<T>;
  const value = readFile(url, 'utf8').then(raw => JSON.parse(raw));
  files.set(name, { stamp, value });
  try { return await value; } catch (error) {
    if (files.get(name)?.value === value) files.delete(name);
    throw error;
  }
}

function buildPickerCatalog(catalog: SearchCatalog, guide: Record<string, string>, english: Record<string, string>,
  genres: SampleGenres, genreEnglish: Record<string, string>) {
  const context = createSampleGuide(catalog, new Map(Object.entries(guide)), new Map(Object.entries(english)));
  const translations = new Map(Object.entries(genreEnglish));
  return {
    guide: context.guide,
    startLookup: (style?: { id: string }) => style
      ? context.startLookup(new Set([style.id]), genres, translations)
      : context.startLookup(),
  };
}

type PickerCatalog = ReturnType<typeof buildPickerCatalog>;
let cachedPicker: { sources: object[]; catalog: PickerCatalog } | undefined;

export async function pickerCatalog() {
  const sources = await Promise.all([data<SearchCatalog>('catalog'), data<Record<string, string>>('guide'),
    data<Record<string, string>>('catalog-english'), data<SampleGenres>('genres'), data<Record<string, string>>('genres-english')]);
  if (!cachedPicker || sources.some((source, i) => cachedPicker?.sources[i] !== source))
    cachedPicker = { sources, catalog: buildPickerCatalog(...sources) };
  return cachedPicker.catalog;
}

export async function samples(mode: string, query: string, f: Filters) {
  const { samples } = await data<SearchCatalog>('catalog');
  if (mode === 'list') {
    const results = samples.map(({ key, category, variants }) => ({
      key,
      category,
      variants: variants.length,
    }));
    return { total: results.length, results: results.slice(f.offset, f.offset + f.limit) };
  }
  if (!['search', 'info'].includes(mode) || (mode === 'info' && !query))
    throw Error('需要 samples list、search 或 info <id>');
  const style = STYLE_CATALOG.find((s) =>
    [s.id, ...s.aliases, ...s.name.split(' / ')].some((x) => x.toLowerCase() === f.style?.toLowerCase()),
  );
  if (f.style && !style) throw Error('可用风格 ' + STYLE_CATALOG.map((s) => s.id).join(', '));
  const genres = style || mode === 'info' ? await data<Genres>('genres') : {};
  const guide = await data<Record<string, string>>('guide');
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = [];
  for (const { key, category, aliases, summary, variants } of samples) {
    const instrument = [key, category, ...aliases].join(' ').toLowerCase();
    if (f.instrument && !instrument.includes(f.instrument.toLowerCase())) continue;
    for (const v of variants) {
      const annotation = genres[v.id];
      const styles = annotation?.sha256 === v.sha256 ? annotation.styles : [];
      if (style && !styles.some((s) => s.id === style.id)) continue;
      if (mode === 'info') {
        if ([v.id, key, ...aliases, key + ':' + v.index].includes(query))
          hits.push({ rank: 0, item: { key, category, aliases, summary, ...v, styles } });
        continue;
      }
      const detail = [
        v.soundDescription?.text,
        ...(v.soundDescription?.associations ?? []),
        JSON.stringify(v.features),
      ]
        .join(' ')
        .toLowerCase();
      if (f.character && !detail.includes(f.character.toLowerCase())) continue;
      const haystack = [instrument, detail, summary, guide[key], v.id].join(' ').toLowerCase();
      if (!terms.every((t) => haystack.includes(t))) continue;
      const rank = terms.reduce(
        (r, t) =>
          r + (key.toLowerCase() === t ? 10 : instrument.includes(t) ? 5 : detail.includes(t) ? 2 : 1),
        0,
      );
      hits.push({
        rank,
        item: {
          key,
          id: v.id,
          category,
          playback: v.playback,
          description: v.soundDescription?.text ?? summary,
          match: style ? styles.find((s) => s.id === style.id) : undefined,
        },
      });
    }
  }
  if (!hits.length && mode === 'info') throw Error('未找到音色 ' + query);
  return {
    total: hits.length,
    results: hits
      .sort((a, b) => b.rank - a.rank)
      .slice(f.offset, f.offset + f.limit)
      .map((h) => h.item),
  };
}

type Variant = SearchCatalog['samples'][number]['variants'][number];

// Only use variants exposed to this caller in the current turn.
export class SampleLookup {
  private seen = new Map<string, Variant>();
  private readonly selected = new Map<string, Variant>();
  private readonly families = new Map<string, Variant>();
  private roles = new Map<string, string[]>();
  readonly resolved = new Set<string>();

  // Only recover display markers for catalog variants inspected in this turn.
  voice(id: string) {
    const variant = this.seen.get(id);
    const sound = variant && candidateSoundFromPlayback(variant.playback);
    return sound ? formatScoreVoiceSound(sound) : undefined;
  }

  // An unfinished native picker may already have inspected relevant families.
  // Give the composer one example per family, without claiming it was recommended.
  preview() {
    const choices = this.roles.size ? [...this.selected.values()] : [...this.families.values()].slice(0, 20);
    return { verified: !!this.roles.size, roles: Object.fromEntries(this.roles), choices: choices.flatMap(v => {
      const sound = candidateSoundFromPlayback(v.playback);
      return sound ? [{ id: v.id, sound: formatScoreVoiceSound(sound), description: v.soundDescription?.text }] : [];
    }) };
  }

  private readonly offsets = new Map<string, number>();

  // Unlike the browser retriever, native preview markers use persistent catalog IDs.
  // Page on complete file rows and only authorize variants actually sent to the picker.
  readPickerDetails(catalog: PickerCatalog, args: Record<string, unknown>, onRead: (names: string[]) => void) {
    const { names, style } = args;
    if (Object.keys(args).some(key => !['names', 'style'].includes(key)) ||
        !Array.isArray(names) || !names.length || names.length > 24 ||
        names.some(n => typeof n !== 'string' || !n.trim() || n.length > 100) ||
        (style !== undefined && (typeof style !== 'string' || !style.trim() || style.length > 100)))
      throw Error('Expected 1–24 exact sound names and an optional style');
    const selected = typeof style === 'string' ? STYLE_CATALOG.find(s => [s.id, ...s.aliases, ...s.name.split(' / ')]
      .some(x => x.toLowerCase() === style.toLowerCase())) : undefined;
    const lookup = catalog.startLookup(selected);
    const lines = [lookup.legend];
    const remaining: string[] = [];
    const missing: string[] = [];
    const opened: string[] = [];
    const descriptions = [];
    let bytes = Buffer.byteLength(lookup.legend);
    const requested = [...new Set<string>(names)];
    for (const name of requested) {
      const group = lookup.filesFor(name);
      if (!group) { missing.push(name); continue; }
      const start = this.offsets.get(name) ?? 0;
      if (start === group.rows.length) { opened.push(name); continue; }
      let i = start;
      for (; i < group.rows.length; i++) {
        const { row: { variant }, text } = group.rows[i];
        const line = (i === start ? group.heading + '\n' : '') + variant.id + text.slice(text.indexOf('|'));
        const length = Buffer.byteLength(line) + 1;
        if (bytes + length > 16000 && descriptions.length) break;
        if (!descriptions.length) onRead(requested);
        lines.push(line);
        bytes += length;
        this.seen.set(variant.id, variant);
        if (!this.families.has(name)) this.families.set(name, variant);
        descriptions.push({ description: variant.soundDescription?.text });
      }
      this.offsets.set(name, i);
      if (i < group.rows.length) remaining.push(name);
    }
    return {
      progress: { results: descriptions },
      value: { details: descriptions.length ? lines.join('\n') : undefined, remaining, missing, opened,
        repeated: opened.length === requested.length },
    };
  }

  resolve(roles: unknown) {
    if (!roles || typeof roles !== 'object' || Array.isArray(roles) ||
      !Object.keys(roles).length || Object.keys(roles).length > 32) throw Error('Expected roles with variant IDs');
    const result = Object.fromEntries(Object.entries(roles).map(([role, ids]) => {
      if (!role.trim() || role.length > 80 || !Array.isArray(ids)) throw Error('Expected a role name and an array of variant IDs');
      const sounds = new Set<string>();
      return [role, ids.map(id => {
        const variant = this.seen.get(id);
        const sound = variant && candidateSoundFromPlayback(variant.playback);
        if (!variant || !sound) throw Error('Use only variant IDs from previously read details');
        const voice = formatScoreVoiceSound(sound);
        if (sounds.has(voice)) throw Error('Repeated sound in role');
        sounds.add(voice);
        return { id, sound: voice, playback: variant.playback, rootNote: variant.rootNote };
      })];
    }));
    for (const [role, rows] of Object.entries(result)) {
      if (this.roles.size < 32 || this.roles.has(role)) this.roles.set(role, rows.map(row => row.sound));
    }
    for (const row of Object.values(result).flat()) {
      this.resolved.add(row.sound);
      const variant = this.seen.get(row.id);
      if (variant) this.selected.set(row.id, variant);
    }
    return result;
  }
}
