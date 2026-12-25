import { layerName } from '../../src/agent/abc-score';
import { mixControls } from '../../music/mcp/agent';
import { parseScore } from '../../src/agent/parser';
import { normalizeTrack, wrapperOf } from '../../src/agent/score-integrity';
import { isScoreSource, type ScoreSource } from '../../src/agent/score-source';

// Re-performing a single voice can change phrasing when it loses the lead's
// timing reference. Edit only numeric calls in the proven, score-owned prefix.
export function prepareMix(code: string, original: ScoreSource | undefined, layers: unknown) {
  const source = structuredClone(original);
  if (!source || !layers || typeof layers !== 'object' || Array.isArray(layers) || !Object.keys(layers).length)
    throw Error('Expected layers keyed by scored voice');
  const tracks = parseScore(code).layers;
  const mixed: string[] = [];
  const edits = [];
  const seen = new Set<string>();
  for (const [requested, controls] of Object.entries(layers)) {
    // Only fold case. Sanitizing an arbitrary key as a V: id can target a different layer.
    const name = requested.toUpperCase();
    if (seen.has(name)) throw Error('Ambiguous mix layer: ' + requested);
    seen.add(name);
    const voices = Object.hasOwn(source.voices, name) ? source.voices : source.drums?.voices;
    const matches = tracks.filter(track => track.name.toUpperCase() === name);
    if (!voices || !Object.hasOwn(voices, name) || !source.generated[name] || matches.length !== 1 || matches[0].name !== name)
      throw Error('Unknown or hand-written layer: ' + requested);
    if (!controls || typeof controls !== 'object' || Array.isArray(controls) || !Object.keys(controls).length)
      throw Error('Expected static controls for ' + name);
    const { rawStart, rawEnd, source: body } = matches[0];
    let raw = code.slice(rawStart, rawEnd);
    let generated = source.generated[name];
    const wrapper = wrapperOf(generated, normalizeTrack(body));
    if (wrapper === undefined) throw Error('Score changed outside notation: ' + name);
    for (const [key, value] of Object.entries(controls)) {
      const range = mixControls[key as keyof typeof mixControls];
      if (!Object.hasOwn(mixControls, key) || typeof value !== 'number' || !Number.isFinite(value)
        || value < range.minimum || value > range.maximum || Math.round(value * 1000) / 1000 !== value)
        throw Error('Invalid mix control or precision (up to 3 decimals): ' + key);
      if (new RegExp('\\.\\s*' + key + '\\s*\\(').test(wrapper))
        throw Error('Hand-written control on ' + name + ': ' + key);
      const call = '.' + key + '(' + value + ')';
      const method = new RegExp('\\.' + key + '\\(');
      const staticCall = new RegExp('\\.' + key + '\\(-?[0-9.]+\\)');
      // Only a translator-generated per-note envelope can be collapsed to a
      // fixed value. Match its exact position in the owned prefix below.
      const envelopes = /\.(attack|release)\(`[^`]*`\.slow\(\d+\)\)/g;
      const existing = generated.match(staticCall) ?? [...generated.matchAll(envelopes)].find(m => m[1] === key);
      if (!existing && method.test(generated)) throw Error('Dynamic control on ' + name + ': ' + key);
      // Locate the exact generated call in the original formatting. Comments,
      // strings and hand-written wrappers cannot satisfy the prefix comparison.
      const end = existing ? existing.index! + existing[0].length : generated.length;
      const prefix = generated.slice(0, end);
      const anchor = existing?.[1]
        ? [...raw.matchAll(envelopes)].find(m => m[1] === key && normalizeTrack(raw.slice(0, m.index! + m[0].length)) === prefix)?.[0]
        : existing?.[0] ?? prefix.match(/\.\w+\(-?[0-9.]+\)$/)?.[0];
      if (!anchor) throw Error('No static mix anchor on ' + name);
      let at = raw.indexOf(anchor);
      while (at !== -1 && normalizeTrack(raw.slice(0, at + anchor.length)) !== prefix)
        at = raw.indexOf(anchor, at + anchor.length);
      if (at === -1) throw Error('Unrecognized score formatting on ' + name);
      raw = raw.slice(0, at) + (existing ? call : anchor + ' ' + call) + raw.slice(at + anchor.length);
      generated = existing ? generated.slice(0, existing.index) + call + generated.slice(end) : generated + ' ' + call;
      let count = 0;
      voices[name] = voices[name].replace(/^V:.*$/gm, line => {
        if (++count > 1) throw Error('Ambiguous V: lines for ' + name);
        let found = false;
        const updated = line.replace(/(\s)(\w+)\s*=\s*(?:"[^"]*"|\S+)/g, (match, space, field) => {
          if (field !== key) return match;
          found = true;
          return space + key + '=' + value;
        });
        return found ? updated : updated + ' ' + key + '=' + value;
      });
      if (!count) throw Error('Missing V: line for ' + name);
    }
    if (wrapperOf(generated, normalizeTrack(raw)) !== wrapper) throw Error('Unsafe mix on ' + name);
    if (source.generated[name] !== generated) mixed.push(name);
    source.generated[name] = generated;
    edits.push({ rawStart, rawEnd, raw });
  }
  if (!isScoreSource(source)) throw Error('Invalid score after mixing');
  for (const { rawStart, rawEnd, raw } of edits.sort((a, b) => b.rawStart - a.rawStart))
    code = code.slice(0, rawStart) + raw + code.slice(rawEnd);
  return { source, code, mixed };
}

// Only explicit header values survive a rewrite. The translator owns inferred
// envelopes and will perform the new notes with the new instrument.
export function inheritMix(abc: unknown, drums: unknown, source: ScoreSource | undefined, reset: unknown) {
  const clear = new Map<string, Set<string>>();
  if (reset !== undefined) {
    if (!reset || typeof reset !== 'object' || Array.isArray(reset)) throw Error('Expected resetMix keyed by voice');
    for (const [name, keys] of Object.entries(reset)) {
      if (!Array.isArray(keys) || !keys.length || keys.some(k => typeof k !== 'string' || !Object.hasOwn(mixControls, k)))
        throw Error('Invalid resetMix controls for ' + name);
      clear.set(name, new Set(keys));
    }
  }
  const attributes = (line: string) => new Map(Array.from(line.matchAll(/\s(\w+)\s*=\s*(?:"([^"]*)"|(\S+))/g),
    ([, key, quoted, plain]) => [key, quoted ?? plain]));
  function merge(input: unknown, voices?: Record<string, string>) {
    if (!voices || typeof input !== 'string') return input;
    return input.replace(/^([ \t]*V:[ \t]*([^\s]+))([^\r\n]*)/gm, (line, prefix, id, tail) => {
      const name = layerName(id);
      const previous = voices[name]?.match(/^V:.*$/m)?.[0];
      if (!previous || previous.match(/^V:\s*(\S+)/)?.[1]?.toUpperCase() !== id.toUpperCase()) return line;
      const old = attributes(previous), next = attributes(line);
      const same = old.get('sound') === next.get('sound');
      const omit = clear.get(name);
      clear.delete(name);
      const keep: string[] = [];
      for (const [key, value] of old) {
        if (!Object.hasOwn(mixControls, key) || next.has(key) || omit?.has(key)) continue;
        if ((same || key === 'gain' || key === 'pan') && value && Number.isFinite(Number(value)))
          keep.push(key + '=' + Number(value));
      }
      return keep.length ? prefix + ' ' + keep.join(' ') + tail : line;
    });
  }
  const notation = { abc: merge(abc, source?.voices), drums: merge(drums, source?.drums?.voices) };
  if (clear.size) throw Error('resetMix requires resending the matching scored voice');
  return notation;
}

// A secondary part retranslated alone loses the lead's phrase starts. Keep
// the exact performance if only fixed controls changed on the same notation.
export function mixOnlyRewrite(code: string, before: ScoreSource, after: ScoreSource, names: string[]) {
  if (JSON.stringify(before.header) !== JSON.stringify(after.header) ||
    before.drums?.meter !== after.drums?.meter) return;
  const layers: Record<string, Record<string, number>> = {};
  function separate(block: string) {
    const mix = new Map<string, number>();
    const score = block.replace(/^V:.*$/m, line => line.replace(/\s(\w+)\s*=\s*(?:"([^"]*)"|(\S+))/g,
      (match, key, quoted, plain) => {
        if (!Object.hasOwn(mixControls, key)) return match;
        mix.set(key, Number(quoted ?? plain));
        return '';
      }));
    return { score, mix };
  }
  for (const name of names) {
    const pitched = Object.hasOwn(after.voices, name);
    const prev = pitched ? before.voices[name] : before.drums?.voices[name];
    const next = pitched ? after.voices[name] : after.drums?.voices[name];
    if (!prev || !next || !before.generated[name]) return;
    const a = separate(prev), b = separate(next);
    if (a.score !== b.score || [...a.mix.keys()].some(k => !b.mix.has(k))) return;
    const changes = [...b.mix].filter(([key, value]) => a.mix.get(key) !== value);
    if (changes.length) layers[name] = Object.fromEntries(changes);
  }
  return Object.keys(layers).length ? prepareMix(code, before, layers) : { code, source: before };
}
