// Measures every sample's loudness contour from its audio and writes it into the published catalog
// (see envelope.ts). Needs the audio cache: `run.mjs download` for sample libraries, and
// `render-blind.mjs --timbres` for GM presets. Built-in synths keep their hand-written envelopes.
//
//   node --import=tsx/esm scripts/sample-annotations/measure-envelopes.mjs
//
// Results are cached by audio hash in .local/sample-annotations/envelopes/; build.mjs reads them too.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildInventory } from './catalog.ts';
import { applyMeasuredEnvelope, measureEnvelope } from './envelope.ts';
import { summarizeSample } from './listening-features.ts';

const execute = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = path.join(root, '.local/sample-annotations');
const cache = path.join(dir, 'envelopes');
await mkdir(cache, { recursive: true });
const hash = value => createHash('sha256').update(value).digest('hex');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
async function optional(file) {
  try { return await json(file); } catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}
const RATE = 22050;
/** GM presets are measured on the audition's first note, held this long (see render-blind.mjs). */
const GM_HELD_SECONDS = 3;

const audioFor = file => file.render
  ? path.join(dir, 'timbre-render', 'raw', file.path)
  : path.join(dir, 'audio', hash(file.url) + path.extname(file.path).toLowerCase());

async function measure(file, sha256) {
  const cached = await optional(path.join(cache, sha256 + '.json'));
  if (cached) return cached.envelope;
  // Mono mixdown of the first 30 s; long files are loops or tracks, measured as several events.
  const { stdout } = await execute('ffmpeg', ['-nostdin', '-v', 'error', '-i', audioFor(file), '-t', '30',
    '-ac', '1', '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], { encoding: 'buffer', maxBuffer: 200_000_000 });
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, stdout.length / 4);
  const envelope = measureEnvelope(samples, RATE, file.render ? { heldFor: GM_HELD_SECONDS } : {});
  const target = path.join(cache, sha256 + '.json');
  // Files with the same audio can be measured at once by two workers: each writes its own temp file.
  const temp = target + '.' + process.pid + '-' + Math.random().toString(36).slice(2) + '.tmp';
  await writeFile(temp, JSON.stringify({ sha256, envelope }));
  await rename(temp, target);
  return envelope;
}

const files = buildInventory(root).filter(file => file.library !== 'synths');
const measured = new Map();
const report = { files: files.length, measured: 0, silent: 0, noAudio: [], failed: [] };
let next = 0;
async function worker() {
  while (next < files.length) {
    const file = files[next++];
    const download = await optional(path.join(dir, 'downloads', file.id + '.json'));
    if (!download?.sha256) { report.noAudio.push(file.key + ':' + file.index); continue; }
    try {
      const envelope = measured.get(download.sha256) ?? await measure(file, download.sha256);
      measured.set(download.sha256, envelope);
      if (envelope) report.measured++; else report.silent++;
    } catch (error) {
      report.failed.push(file.key + ':' + file.index + ' ' + String(error.message).slice(0, 120));
    }
    if (next % 500 === 0) console.log('Measured', next, '/', files.length);
  }
}
await Promise.all(Array.from({ length: 8 }, worker));

const catalogFile = path.join(root, 'public/sample-annotations/catalog.json');
const catalog = await json(catalogFile);
const changes = { applied: 0, keptExpert: 0, envelopeChanged: 0, hashMismatch: 0 };
for (const sample of catalog.samples) {
  for (const variant of sample.variants) {
    const envelope = variant.sha256 ? measured.get(variant.sha256) : undefined;
    if (envelope === undefined) { if (variant.sha256 && !variant.rendered) changes.hashMismatch++; continue; }
    if (!envelope) continue;
    const before = JSON.stringify(variant.features?.envelope);
    applyMeasuredEnvelope(variant, envelope);
    changes.applied++;
    if (variant.annotationStatus === 'expert_confirmed') changes.keptExpert++;
    else if (JSON.stringify(variant.features?.envelope) !== before) changes.envelopeChanged++;
  }
  sample.summary = summarizeSample(sample.variants);
}
await writeFile(catalogFile + '.tmp', JSON.stringify(catalog));
await rename(catalogFile + '.tmp', catalogFile);
console.log(JSON.stringify({ ...report, noAudio: report.noAudio.length, failed: report.failed, ...changes }, null, 1));
