import { readFile } from 'node:fs/promises';
import type { SearchCatalog } from '../../src/lib/sample-search';
import { STYLE_CATALOG } from '../../src/agent/styles/catalog';

type Genres = Record<string, { sha256: string; styles: { id: string; role: string; reason: string }[] }>;
type Filters = { instrument?: string; character?: string; style?: string; limit: number; offset: number };

async function data<T>(name: string): Promise<T> {
  return JSON.parse(
    await readFile(new URL('../../public/sample-annotations/' + name + '.json', import.meta.url), 'utf8'),
  );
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
