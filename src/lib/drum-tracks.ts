// Which tracks of a piece belong to its drum kit, so the export window can
// fold them into one entry. Read from the sounds a track plays; its name
// decides only when the sounds cannot.

import { analyzeScore, spanText, trackExpressions } from '../agent/score-model';
import { SAMPLE_CATALOG } from './sample-catalog';

// Percussion that plays an orchestral or melodic part rather than a kit's.
const NOT_KIT = new Set(['timpani']);

const DRUM_SOUNDS = new Set(SAMPLE_CATALOG
  .filter(({ id }) => id === 'kit' || id === 'machines' || id === 'percussion')
  .flatMap(({ groups }) => groups)
  .filter(({ id }) => !NOT_KIT.has(id.replace(/^perc-/, '')))
  .flatMap(({ samples }) => samples.map(({ name }) => name.toLowerCase())));

const DRUM_NAME = new RegExp(
  '(?<![a-z])(?:drums?|kit|kick|bd|snare|sd|hi-?hats?|hats?|hh|oh|claps?|cp|rim(?:shot)?|toms?|cymbals?|crash|ride'
  + '|perc(?:ussion)?|shaker|conga|bongo|cowbell|tambourine)(?![a-z])|鼓|镲|拍手|打击|沙锤|牛铃|康加',
  'i',
);

/** Sample names in every `s("…")` / `.sound("…")` of the source. */
function soundNames(source: string): string[] {
  return [...source.matchAll(/(?<![\w$])(?:s|sound)\s*\(\s*(["'`])([\s\S]*?)\1/g)]
    .flatMap(([, , pattern]) => pattern.match(/\w*[a-z]\w*/gi) ?? []);
}

function isDrumPart(name: string, source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const sounds = soundNames(code);
  // Only drum machines have banks, and a bank's part names need not be samples.
  const drumSounds = /\.\s*bank\s*\(/.test(code) || sounds.every(sound => DRUM_SOUNDS.has(sound.toLowerCase()));
  if (sounds.length > 0 && !drumSounds) return false;
  // A drum sample played at pitches is usually a bass line (808).
  const pitched = /(?<![\w$])(?:note|scale|freq)\s*\(/.test(code);
  return sounds.length > 0 && !pitched ? true : DRUM_NAME.test(name);
}

/** Names of the tracks that only play drums or percussion. */
export function drumTracks(code: string): Set<string> {
  const model = analyzeScore(code);
  const bindings = new Map(model.bindings.map(({ name, span }) => [name, spanText(code, span)]));
  const drums = new Map<string, boolean>();
  for (const { name, expression } of trackExpressions(model)) {
    const text = spanText(code, expression);
    const drum = isDrumPart(name, bindings.get(text) ?? text);
    // A track may be written anew in each section; every version must agree.
    drums.set(name, (drums.get(name) ?? true) && drum);
  }
  return new Set([...drums].filter(([, drum]) => drum).map(([name]) => name));
}
