// Rewrites only the rendered timbres (GM presets and built-in synths) in the published catalog,
// leaving every other sample as it is. Use it after re-rendering and re-annotating GM presets when
// the local annotation data for the other libraries is not at hand; build.mjs is the full rebuild.
//
//   node --import=tsx/esm scripts/sample-annotations/patch-rendered.mjs FINGERPRINT
//
// GM variants take the new audio hash and the model annotation from the given run. Built-in synths
// take the hand-written entries in synth-annotations.ts. genres.json entries made for the old GM
// audio are moved to the new hash, since a preset's styles do not depend on its audition clip.
//
// With --keep-annotations, a GM variant whose new audio has no valid result in the run keeps the
// annotation it has and only takes the new hash: for re-renders that change playback details
// (such as the font's own envelope) without re-annotating, or where the model failed again.

import { readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { extractSoundDescription, summarizeSample } from './listening-features.ts';
import { buildInventory, shortVariantId } from './catalog.ts';
import { SYNTH_ANNOTATIONS } from './synth-annotations.ts';
import { withoutEnvelopeClaims } from './envelope.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = path.join(root, '.local/sample-annotations');
const keepAnnotations = process.argv.includes('--keep-annotations');
const fingerprint = process.argv.slice(2).find(arg => !arg.startsWith('--'));
if (!fingerprint) throw Error('Specify the GM annotation fingerprint');
const run = path.join(dir, 'annotations', fingerprint);
const json = async file => JSON.parse(await readFile(file, 'utf8'));
async function optional(file) {
  try { return await json(file); } catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}
async function replace(file, text) {
  await writeFile(file + '.tmp', text);
  await rename(file + '.tmp', file);
}

const catalogFile = path.join(root, 'public/sample-annotations/catalog.json');
const genresFile = path.join(root, 'public/sample-annotations/genres.json');
const catalog = await json(catalogFile);
const genres = await json(genresFile);
const variants = new Map(catalog.samples.flatMap(sample => sample.variants.map(variant => [variant.id, { sample, variant }])));
const report = { gm: 0, gmKept: 0, gmUnavailable: [], synths: 0, genresMoved: 0, missingFromCatalog: [] };
const touched = new Set();

for (const file of buildInventory(root).filter(file => file.render)) {
  const variantId = shortVariantId(file.id);
  const found = variants.get(variantId);
  if (!found) { report.missingFromCatalog.push(file.key + ':' + file.index); continue; }
  const { sample, variant } = found;
  delete variant.modelFeatures;
  delete variant.modelSoundDescription;
  touched.add(sample);
  if (file.library === 'synths') {
    const entry = SYNTH_ANNOTATIONS[file.key + ':' + file.index];
    if (!entry) throw Error('No hand-written annotation for ' + file.key + ':' + file.index);
    Object.assign(variant, { features: entry.features, soundDescription: entry.soundDescription,
      descriptionStatus: 'expert_confirmed', annotationStatus: 'expert_confirmed' });
    report.synths++;
    continue;
  }
  const download = await optional(path.join(dir, 'downloads', file.id + '.json'));
  const result = download?.sha256 ? await optional(path.join(run, download.sha256 + '.json')) : null;
  const previous = variant.sha256;
  if (download?.sha256) variant.sha256 = download.sha256;
  if (result?.status !== 'valid' && keepAnnotations && variant.annotationStatus !== 'unavailable') {
    report.gmKept++;
    if (variant.soundDescription && variant.descriptionStatus !== 'expert_confirmed') {
      variant.soundDescription = { ...variant.soundDescription, text: withoutEnvelopeClaims(variant.soundDescription.text) };
    }
  } else if (result?.status !== 'valid') {
    report.gmUnavailable.push(file.key + ':' + file.index);
    Object.assign(variant, { features: null, annotationStatus: 'unavailable' });
    delete variant.soundDescription;
    delete variant.descriptionStatus;
  } else {
    const a = result.annotation;
    const description = extractSoundDescription(a);
    Object.assign(variant, { features: { structure: a.structure, timbre: a.timbre, envelope: a.envelope, space: a.space },
      annotationStatus: 'model_initial' });
    // Sustain and decay come from the measured envelope, not from the description.
    if (description) Object.assign(variant, { soundDescription: { ...description, text: withoutEnvelopeClaims(description.text) }, descriptionStatus: 'model_initial' });
    else { delete variant.soundDescription; delete variant.descriptionStatus; }
    report.gm++;
  }
  const entry = genres[variantId];
  if (entry && previous && entry.sha256 === previous && previous !== variant.sha256) {
    entry.sha256 = variant.sha256;
    report.genresMoved++;
  }
}
for (const sample of touched) sample.summary = summarizeSample(sample.variants);

await replace(catalogFile, JSON.stringify(catalog));
await replace(genresFile, '{\n' + Object.entries(genres).map(([id, value]) => JSON.stringify(id) + ':' + JSON.stringify(value)).join(',\n') + '\n}\n');
console.log(JSON.stringify({ ...report, gmUnavailable: report.gmUnavailable.length ? report.gmUnavailable : 0 }, null, 1));
