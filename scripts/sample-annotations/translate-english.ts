// Translates the Chinese text that the sample retriever and the main agent read into English:
// categories, sound descriptions and associations from catalog.json, and the role and reason of
// each genre recommendation in genres.json. The library page keeps showing the Chinese.
//
// Writes public/sample-annotations/catalog-english.json and genres-english.json, each a map from
// textKey(Chinese text) to its English, so the files hold no Chinese. Translations are cached by source text, so a rerun only sends text
// that is new or changed.
//
//   DEEPSEEK_API_KEY=... node --import=tsx/esm scripts/sample-annotations/translate-english.ts [--dry-run]

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SearchCatalog } from '../../src/lib/sample-search';
import { PROVIDER_PRESETS } from '../../src/services/llm-config';
import { textKey } from '../../src/lib/sample-guide';

const PROMPT = `Goal: translate Chinese annotations of music samples into English for an AI that picks sounds for music production.
Principles: keep the meaning exact and the wording concise and natural, as a sound designer would write it. Do not add, drop or soften claims.
Knowledge: the strings are sample categories, sound descriptions, listening associations, and the role and reason a sound was recommended for a music style. Some categories already pair Chinese with English, such as "底鼓 kick bass drum".
Guidance: use standard music-production terms (attack, sustain, decay, tail, timbre, pad, pluck, hi-hat). When a string already contains its English equivalent, give the English alone in natural casing. Keep proper names, model names, style names, note names and numbers as they are. Write Chinese instrument names in pinyin with a short English gloss, such as "yunluo (gong chime)"; never output Chinese characters.
Constraints: the input is a JSON object of numbered Chinese strings. Output one JSON object with exactly the same keys, each value a plain English string.`;

const BATCH = 25;
const WORKERS = 8;
const root = process.cwd();
const dir = join(root, 'public/sample-annotations');
const cacheFile = join(root, '.local/sample-annotations/english-cache.json');
const { model, baseURL } = PROVIDER_PRESETS.deepseek;
const settings = { model, thinking: { type: 'disabled' }, temperature: 0, max_tokens: 8192, response_format: { type: 'json_object' } };
const hasChinese = (text: string) => /[㐀-鿿]/.test(text);

async function json<T>(file: string, fallback?: T): Promise<T> {
  try { return JSON.parse(await readFile(file, 'utf8')) as T; } catch (error) {
    if (fallback !== undefined && (error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw error;
  }
}
async function replace(file: string, value: unknown) {
  await writeFile(file + '.tmp', JSON.stringify(value) + '\n');
  await rename(file + '.tmp', file);
}

/** The catalog text the models read, and the genre recommendation text, each deduplicated. */
export function collectText(catalog: SearchCatalog, genres: Record<string, { styles?: { role?: string; reason?: string }[] }>) {
  const catalogText = new Set<string>();
  for (const sample of catalog.samples) {
    if (sample.category) catalogText.add(sample.category);
    for (const variant of sample.variants) {
      if (!variant.soundDescription) continue;
      catalogText.add(variant.soundDescription.text);
      for (const association of variant.soundDescription.associations) catalogText.add(association);
    }
  }
  const genreText = new Set<string>();
  for (const entry of Object.values(genres)) {
    for (const style of entry.styles ?? []) {
      if (style.role) genreText.add(style.role);
      if (style.reason) genreText.add(style.reason);
    }
  }
  const chinese = (set: Set<string>) => [...set].filter(text => text.trim() && hasChinese(text));
  return { catalogText: chinese(catalogText), genreText: chinese(genreText) };
}

/** Translates texts; a batch that keeps failing is split in half, and a single text that keeps
 *  failing is left out (null), so one bad reply does not stop the run. */
async function translateSplitting(texts: string[], key: string): Promise<(string | null)[]> {
  try { return await translate(texts, key); } catch (error) {
    if (texts.length === 1) {
      console.warn(`Untranslated: ${texts[0].slice(0, 40)} (${error instanceof Error ? error.message : error})`);
      return [null];
    }
    const half = Math.ceil(texts.length / 2);
    return [...await translateSplitting(texts.slice(0, half), key), ...await translateSplitting(texts.slice(half), key)];
  }
}

async function translate(texts: string[], key: string): Promise<string[]> {
  const input = Object.fromEntries(texts.map((text, i) => [String(i + 1), text]));
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${baseURL}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(180_000),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...settings, messages: [
          { role: 'system', content: PROMPT }, { role: 'user', content: JSON.stringify(input) },
        ] }),
      });
      if (!response.ok) throw Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
      const data = await response.json() as { choices: { message: { content: string | null } }[] };
      const output = JSON.parse(data.choices[0].message.content ?? '') as Record<string, unknown>;
      const values = texts.map((_, i) => output[String(i + 1)]);
      const bad = values.findIndex(value => typeof value !== 'string' || !value.trim() || hasChinese(value));
      if (bad >= 0) throw Error(`No English for: ${texts[bad].slice(0, 40)}`);
      return values.map(value => (value as string).trim());
    } catch (error) {
      if (attempt >= 3) throw error;
      console.warn(`Retrying batch (${attempt}): ${error instanceof Error ? error.message : error}`);
    }
  }
}

async function main() {
  const catalog = await json<SearchCatalog>(join(dir, 'catalog.json'));
  const genres = await json<Record<string, { styles?: { role?: string; reason?: string }[] }>>(join(dir, 'genres.json'));
  const { catalogText, genreText } = collectText(catalog, genres);
  const cache = await json<Record<string, string>>(cacheFile, {});
  const todo = [...new Set([...catalogText, ...genreText])].filter(text => !cache[text]);
  console.log(`${catalogText.length} catalog and ${genreText.length} genre strings, ${todo.length} to translate`);
  if (process.argv.includes('--dry-run')) return;
  if (todo.length) {
    const key = process.env.DEEPSEEK_API_KEY;
    if (!key) throw Error('DEEPSEEK_API_KEY is required');
    const batches = Array.from({ length: Math.ceil(todo.length / BATCH) }, (_, i) => todo.slice(i * BATCH, (i + 1) * BATCH));
    let next = 0;
    let done = 0;
    let saving = Promise.resolve();
    const results = await Promise.allSettled(Array.from({ length: WORKERS }, async () => {
      while (next < batches.length) {
        const batch = batches[next++];
        const english = await translateSplitting(batch, key);
        batch.forEach((text, i) => { if (english[i]) cache[text] = english[i]!; });
        saving = saving.then(() => replace(cacheFile, cache));
        await saving;
        if (++done % 20 === 0 || done === batches.length) console.log(`Batch ${done}/${batches.length}`);
      }
    }));
    const failed = results.filter(result => result.status === 'rejected');
    if (failed.length) throw Error(failed.map(result => String((result as PromiseRejectedResult).reason)).join('\n'));
  }
  await mkdir(dir, { recursive: true });
  const pick = (texts: string[]) => Object.fromEntries(texts.filter(text => cache[text]).map(text => [textKey(text), cache[text]]));
  const catalogEnglish = pick(catalogText);
  const genreEnglish = pick(genreText);
  await replace(join(dir, 'catalog-english.json'), catalogEnglish);
  await replace(join(dir, 'genres-english.json'), genreEnglish);
  const missing = catalogText.length + genreText.length - Object.keys(catalogEnglish).length - Object.keys(genreEnglish).length;
  console.log(`Wrote ${Object.keys(catalogEnglish).length} catalog and ${Object.keys(genreEnglish).length} genre translations`
    + (missing ? `; ${missing} left in Chinese, rerun to retry them` : ''));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
