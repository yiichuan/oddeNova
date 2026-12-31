// Writes public/sample-annotations/guide.json: one short English overview per sound name, which the
// sample retriever reads before it opens any sound's files and the main agent gets with each
// candidate. Overviews are written by DeepSeek from the current catalog: each file's listening
// features, description, associations and measured envelope, in the English that
// translate-english.ts produced (run it first). A name is sent again only when what the model would
// see for it has changed.
//
//   DEEPSEEK_API_KEY=... node --import=tsx/esm scripts/sample-annotations/build-guide.ts [--dry-run]

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SearchCatalog, SearchSample } from '../../src/lib/sample-search';
import { measuredEnvelopeTextEn } from '../../src/lib/measured-envelope';
import { categoryEn, descriptionEn, type SampleEnglish } from '../../src/lib/sample-guide';
import { PROVIDER_PRESETS } from '../../src/services/llm-config';

export const OVERVIEW_PROMPT = `Goal: write a short search-guide overview for each sound name from its file annotations, so a retrieval model can judge whether the sound is worth opening.
Principles: base it on the annotations; give the main character and the distinctive differences inside the group, keeping the few unusual sounds.
Knowledge: one name can hold several roots, articulations or quite different variants. Associations are sounds that sound alike, not the source. envelope is measured from the audio (attack, whether it sustains while held, how long it takes to die away) and is more reliable than the description; description and associations describe the timbre.
Guidance: usually two sentences or fewer. Start with the main character, then the distinctive differences ("some ..., others ..."). Write attack speed, sustain and tail length from envelope; where the description disagrees with envelope, follow envelope. For a single file, just summarize it. A mixed group may run a little longer.
Constraints: do not guess from the name, and do not merge features of different files into one imaginary file. Do not cite file numbers, variant ids, playback code or exact milliseconds or seconds, and do not list files one by one. Output a JSON object whose keys are the input names and whose values are English overviews.
Review: are the names complete and exact? Do the main character and the unusual sounds have annotation evidence? Does the envelope wording agree with envelope? Are there contradictions?`;

const BATCH = 24;
const WORKERS = 6;
const root = process.cwd();
const cacheDir = join(root, '.local/sample-annotations/guide-overviews');
const catalogFile = join(root, 'public/sample-annotations/catalog.json');
const guideFile = join(root, 'public/sample-annotations/guide.json');
const { model, baseURL } = PROVIDER_PRESETS.deepseek;
const settings = { model, thinking: { type: 'disabled' }, temperature: 0, max_tokens: 8192, response_format: { type: 'json_object' } };

/** What the model sees for one sound name. */
export function overviewInput(sample: SearchSample, english: SampleEnglish) {
  return {
    name: sample.key,
    category: categoryEn(sample, english),
    variants: sample.variants.map(variant => {
      const description = descriptionEn(variant, english);
      return {
        rootNote: variant.rootNote,
        articulation: variant.articulation,
        features: variant.features && { structure: variant.features.structure, timbre: variant.features.timbre, space: variant.features.space },
        envelope: variant.measuredEnvelope ? measuredEnvelopeTextEn(variant.measuredEnvelope)
          : variant.features && { ...variant.features.envelope },
        description: description?.text,
        associations: description?.associations,
      };
    }),
  };
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify({ OVERVIEW_PROMPT, model, value })).digest('hex').slice(0, 24);

async function request(inputs: ReturnType<typeof overviewInput>[], key: string): Promise<Record<string, string>> {
  const body = {
    ...settings,
    messages: [{ role: 'system', content: OVERVIEW_PROMPT }, {
      role: 'user', content: JSON.stringify(inputs)
        + '\nOutput JSON. Each sound name maps to one short string, such as {"name":"Main character and internal differences."}. Values must not be objects or arrays; do not list files one by one.',
    }],
  };
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${baseURL}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(180_000),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
      const data = await response.json() as { choices: { message: { content: string | null } }[] };
      const output = JSON.parse(data.choices[0].message.content ?? '') as Record<string, unknown>;
      const missing = inputs.filter(input => typeof output[input.name] !== 'string' || !(output[input.name] as string).trim()
        || /[\u3400-\u9fff]/.test(output[input.name] as string));
      if (missing.length) throw Error('Missing overviews for ' + missing.map(input => input.name).join(', '));
      return Object.fromEntries(inputs.map(input => [input.name, (output[input.name] as string).trim()]));
    } catch (error) {
      if (attempt >= 3) throw error;
      console.warn(`Retrying batch (${attempt}): ${error instanceof Error ? error.message : error}`);
    }
  }
}

async function main() {
  const catalog = JSON.parse(await readFile(catalogFile, 'utf8')) as SearchCatalog;
  const english: SampleEnglish = new Map(Object.entries(JSON.parse(await readFile(join(root, 'public/sample-annotations/catalog-english.json'), 'utf8')) as Record<string, string>));
  await mkdir(cacheDir, { recursive: true });
  const overviews = new Map<string, string>();
  const todo: { input: ReturnType<typeof overviewInput>; file: string }[] = [];
  for (const sample of catalog.samples) {
    const input = overviewInput(sample, english);
    const file = join(cacheDir, hash(input) + '.json');
    const cached = await readFile(file, 'utf8').then(text => JSON.parse(text) as { overview: string }, () => null);
    if (cached) overviews.set(sample.key, cached.overview);
    else todo.push({ input, file });
  }
  console.log(`${catalog.samples.length} names, ${todo.length} to write`);
  if (process.argv.includes('--dry-run')) return;
  if (todo.length) {
    const key = process.env.DEEPSEEK_API_KEY;
    if (!key) throw Error('DEEPSEEK_API_KEY is required');
    const batches = Array.from({ length: Math.ceil(todo.length / BATCH) }, (_, i) => todo.slice(i * BATCH, (i + 1) * BATCH));
    let next = 0;
    let done = 0;
    const results = await Promise.allSettled(Array.from({ length: WORKERS }, async () => {
      while (next < batches.length) {
        const batch = batches[next++];
        const output = await request(batch.map(item => item.input), key);
        for (const { input, file } of batch) {
          overviews.set(input.name, output[input.name]);
          await writeFile(file, JSON.stringify({ name: input.name, overview: output[input.name] }));
        }
        console.log(`Batch ${++done}/${batches.length}`);
      }
    }));
    const failed = results.filter(result => result.status === 'rejected');
    if (failed.length) throw Error(failed.map(result => String((result as PromiseRejectedResult).reason)).join('\n'));
  }
  const guide = Object.fromEntries(catalog.samples.map(sample => [sample.key, overviews.get(sample.key)!]));
  await writeFile(guideFile + '.tmp', JSON.stringify(guide, null, 2) + '\n');
  await rename(guideFile + '.tmp', guideFile);
  console.log(`Wrote ${Object.keys(guide).length} overviews`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
