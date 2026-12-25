import { followingLayers, type ScoreSource } from '../../src/agent/score-source';

// A pending voice is notation only. Keep these names in the turn, never infer
// them from a model-supplied list of layers or an older song.
const attribute = /(\s)(\w+)\s*=\s*(?:"([^"]*)"|(\S+))/g;
function replacePending(block: string, sound: string) {
  return block.replace(/^V:.*$/gm, line => line.replace(attribute, (match, space, field, quoted, plain) =>
    field === 'sound' && (quoted ?? plain) === 'pending' ? space + 'sound=' + sound : match));
}

export function pendingVoices(source: ScoreSource) {
  return [source.voices, source.drums?.voices ?? {}].flatMap(voices =>
    Object.entries(voices).filter(([, block]) => replacePending(block, '_') !== block).map(([name]) => name));
}

export function bindSounds(source: ScoreSource | undefined, code: string, sounds: Record<string, unknown>) {
  const current = followingLayers(source, code).source;
  const abc: string[] = [], drums: string[] = [];
  if (!current || !Object.keys(sounds).length) throw Error('Expected pending voice names and sound values');
  for (const [name, sound] of Object.entries(sounds)) {
    if (typeof sound !== 'string' || sound.length > 160 || !/^[\w.-]+(:\d+)?$/.test(sound) || sound.split(':')[0] === 'pending')
      throw Error('Expected an exact playable sound for ' + name);
    const pitched = Object.hasOwn(current.voices, name);
    const block = pitched ? current.voices[name] : current.drums?.voices[name];
    if (typeof block !== 'string') throw Error('Unknown or manually changed voice: ' + name);
    const bound = replacePending(block, sound);
    if (bound === block) throw Error('Voice is not pending: ' + name);
    (pitched ? abc : drums).push(bound);
  }
  return { abc: abc.join('\n') || undefined, drums: drums.join('\n') || undefined };
}

// Keep isolated diagnostics verbatim. Group repeated meter errors by voice
// and actual/expected L: units, retaining the source bar numbers and an example.
export function compactMeterWarnings(warnings: string[], zh: boolean) {
  const groups = new Map<string, { first: string; bars: number[]; actual: string; expected: string; voice: string }>();
  const other: string[] = [];
  for (const warning of warnings) {
    const match = /^Voice (.+?), bar (\d+): [\d.]+ of a bar long \(([\d.]+) of ([\d.]+) L: units:/.exec(warning);
    if (!match) { other.push(warning); continue; }
    const [, voice, bar, actual, expected] = match;
    const key = JSON.stringify([voice, actual, expected]);
    const group = groups.get(key) ?? { first: warning, bars: [], actual, expected, voice };
    group.bars.push(Number(bar));
    groups.set(key, group);
  }
  for (const { bars, first, voice, actual, expected } of groups.values()) {
    if (bars.length === 1) { other.push(first); continue; }
    const ranges: string[] = [];
    for (let i = 0; i < bars.length; i++) {
      const from = bars[i];
      while (bars[i + 1] === bars[i] + 1) i++;
      ranges.push(from === bars[i] ? String(from) : from + '–' + bars[i]);
    }
    const where = ranges.join(', ');
    other.push(zh
      ? `${voice} 原稿第 ${where} 小节共 ${bars.length} 处，每小节实际 ${actual}，应为 ${expected} 个 L 单位。核对时值，用 | 分隔完整小节，拍间用空格。首例 ${first}`
      : `${voice} written bars ${where} (${bars.length} occurrences), each ${actual} of ${expected} L units. Check durations. Use | between whole bars and spaces between beats. First example: ${first}`);
  }
  return other;
}
