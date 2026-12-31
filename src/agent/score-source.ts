// The score a piece was written from, kept beside its code.
//
// Session writes pitched parts as an ABC score and drums as a drum grid
// (writeScore); the runtime translates them into Strudel tracks. The score is
// what the composer thinks in, so it is kept with every version: a later turn
// changes the notes on the score's own text instead of reading them back out
// of the code, where an octave or a dynamic is easily lost.
//
// The code stays what plays. A layer belongs to the score only while its code
// is the code the score produced (`generated`); a layer edited by hand belongs
// to the code until its edit is folded back (see score-sync.ts). The user never
// sees the score: it is the agent's working copy.

import { layerName, type ScoreTrack } from './abc-score.js';
import { parseScore } from './parser.js';
import { normalizeTrack, wrapperOf } from './score-integrity.js';

export { wrapperOf } from './score-integrity.js';
import type { NoteOverride, ScoreSource, SourceHeader } from './score-source-schema.js';

export type { NoteOverride, ScoreSource, SourceHeader } from './score-source-schema.js';
export { isScoreSource } from './score-source-schema.js';

const HEADER_FIELDS = ['T', 'M', 'L', 'Q', 'K'] as const;

/**
 * An ABC score split into its header and its voices. Returns undefined when a
 * voice switches inside a line (`[V:…]`): such a score is kept whole by nobody
 * and its voices are simply not recorded.
 */
export function splitAbc(abc: string): { header: SourceHeader; voices: Record<string, string>; order: string[] } | undefined {
  const header: SourceHeader = {};
  const lines = new Map<string, string[]>();
  const order: string[] = [];
  let current: string | undefined;
  const start = (name: string) => {
    if (!lines.has(name)) { lines.set(name, []); order.push(name); }
    current = name;
  };
  for (const raw of abc.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim() || /^%%/.test(line)) continue;
    const field = line.match(/^([A-Za-z]):(.*)$/);
    if (field?.[1] === 'V') {
      start(layerName(field[2].trim().split(/\s+/)[0] || '1'));
      lines.get(current!)!.push(line);
      continue;
    }
    if (field && current === undefined) {
      if ((HEADER_FIELDS as readonly string[]).includes(field[1]) && !(field[1] in header)) {
        header[field[1] as keyof SourceHeader] = field[2].trim();
      }
      continue;
    }
    if (/\[V:/.test(line)) return undefined;
    if (current === undefined) {
      start(layerName('1'));
      lines.get(current!)!.push('V:1');
    }
    lines.get(current!)!.push(line);
  }
  const voices: Record<string, string> = {};
  for (const name of order) voices[name] = lines.get(name)!.join('\n');
  return { header, voices, order };
}

/** A drum grid split into its meter and its drum voices. */
export function splitDrums(text: string): { meter?: string; voices: Record<string, string> } {
  let meter: string | undefined;
  const voices: Record<string, string> = {};
  let current: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const field = line.match(/^([A-Za-z]):(.*)$/);
    if (field?.[1] === 'M') { meter ??= field[2].trim(); continue; }
    if (field?.[1] === 'Q') continue;
    if (field?.[1] === 'V') {
      current = layerName(field[2].trim().split(/\s+/)[0] || '1');
      voices[current] = line;
      continue;
    }
    if (current) voices[current] += `\n${line}`;
  }
  return { ...(meter !== undefined && { meter }), voices };
}

/**
 * The source after a writeScore: the voices sent replace those of the same
 * name, the others stay. Every written track's code becomes its layer's
 * `generated`; values laid over a rewritten voice are dropped with it.
 */
export function recordScore(
  source: ScoreSource | undefined,
  written: { abc?: string; drums?: string },
  tracks: ScoreTrack[],
  /** Values laid over the written tracks that still hold, by layer. */
  kept: Record<string, NoteOverride[]> = {},
): ScoreSource | undefined {
  const next: ScoreSource = {
    header: { ...source?.header },
    voices: { ...source?.voices },
    ...(source?.drums && { drums: { ...source.drums, voices: { ...source.drums.voices } } }),
    generated: { ...source?.generated },
    ...(source?.overrides && { overrides: { ...source.overrides } }),
  };
  const recorded = new Set<string>();
  if (written.abc) {
    const split = splitAbc(written.abc);
    if (split) {
      // A title belongs to the whole piece: a resend of some voices keeps the one it has.
      const partial = Object.keys(next.voices).some(name => !split.order.includes(name));
      for (const field of HEADER_FIELDS) {
        if (split.header[field] === undefined || (field === 'T' && partial && next.header.T)) continue;
        next.header[field] = split.header[field];
      }
      for (const name of split.order) {
        next.voices[name] = split.voices[name];
        recorded.add(name);
      }
    }
  }
  if (written.drums) {
    const split = splitDrums(written.drums);
    next.drums = {
      ...(split.meter ?? next.drums?.meter ? { meter: split.meter ?? next.drums?.meter } : {}),
      voices: { ...next.drums?.voices, ...split.voices },
    };
    for (const name of Object.keys(split.voices)) recorded.add(name);
  }
  for (const track of tracks) {
    if (next.overrides) delete next.overrides[track.name];
    if (kept[track.name]?.length && recorded.has(track.name)) (next.overrides ??= {})[track.name] = kept[track.name];
    if (recorded.has(track.name)) next.generated[track.name] = normalizeTrack(track.code);
    else forget(next, track.name);
  }
  return tidy(next);
}

/** Removes a layer from the source: it no longer follows the score. */
export function forget(source: ScoreSource, name: string): void {
  delete source.voices[name];
  if (source.drums) delete source.drums.voices[name];
  delete source.generated[name];
  if (source.overrides) delete source.overrides[name];
}

function tidy(source: ScoreSource): ScoreSource | undefined {
  if (source.drums && !Object.keys(source.drums.voices).length) delete source.drums;
  if (source.overrides) {
    for (const [name, list] of Object.entries(source.overrides)) if (!list.length) delete source.overrides[name];
    if (!Object.keys(source.overrides).length) delete source.overrides;
  }
  return Object.keys(source.generated).length ? source : undefined;
}

/**
 * Which layers of the code follow the source: those whose code is exactly what
 * the source says it should be. The rest belong to the code; the source keeps
 * only the layers that follow it.
 */
export function followingLayers(source: ScoreSource | undefined, code: string): { source?: ScoreSource; scored: string[]; written: string[] } {
  const layers = parseScore(code).layers;
  if (!source) return { scored: [], written: layers.map(layer => layer.name) };
  const next: ScoreSource = structuredClone(source);
  const present = new Map(layers.map(layer => [layer.name, normalizeTrack(layer.source)]));
  for (const name of Object.keys(next.generated)) {
    const text = present.get(name);
    if (text === undefined || wrapperOf(next.generated[name], text) === undefined) forget(next, name);
  }
  // Voices without a layer of their own are dropped too.
  for (const name of Object.keys(next.voices)) if (!(name in next.generated)) delete next.voices[name];
  if (next.drums) for (const name of Object.keys(next.drums.voices)) if (!(name in next.generated)) delete next.drums.voices[name];
  const kept = tidy(next);
  const scored = layers.map(layer => layer.name).filter(name => kept?.generated[name] !== undefined);
  return { ...(kept && { source: kept }), scored, written: layers.map(layer => layer.name).filter(name => !scored.includes(name)) };
}

/** The piece's tempo as a Q: line value in the given meter, read from the code. */
export function codeTempo(code: string, meter?: string): string | undefined {
  const cps = parseScore(code).cps;
  if (!cps) return undefined;
  const written = meter?.match(/^\s*(\d+)\s*\/\s*(\d+)/);
  const [beats, unit] = written ? [Number(written[1]), Number(written[2])] : /^\s*C\|/.test(meter ?? '') ? [2, 2] : [4, 4];
  return `1/${unit}=${Math.round(cps * 60 * beats * 100) / 100}`;
}

/** The ABC score of the source, whole: header, then every voice. The tempo is the code's, which may have been changed by hand. */
export function composeAbc(source: ScoreSource, code?: string): string | undefined {
  const names = Object.keys(source.voices);
  if (!names.length) return undefined;
  const header = { ...source.header };
  const tempo = code ? codeTempo(code, header.M) : undefined;
  if (tempo) header.Q = tempo;
  return [
    ...HEADER_FIELDS.filter(field => header[field] !== undefined).map(field => `${field}:${header[field]}`),
    ...names.map(name => source.voices[name]),
  ].join('\n');
}

/** The drum grid of the source, whole. */
export function composeDrums(source: ScoreSource): string | undefined {
  const voices = source.drums ? Object.values(source.drums.voices) : [];
  if (!voices.length) return undefined;
  return [...(source.drums?.meter ? [`M:${source.drums.meter}`] : []), ...voices].join('\n');
}

/** The source as Session reads it at the start of a run: the score to edit and which layers it does not cover. */
export function describeSource(source: ScoreSource | undefined, code: string, zh: boolean, synced: Record<string, LayerSyncNote> = {}): string | undefined {
  const handEdits = describeSync(synced, zh);
  if (!source) return handEdits;
  const { scored, written } = followingLayers(source, code);
  if (!scored.length) return handEdits;
  const present = new Map(parseScore(code).layers.map(layer => [layer.name, normalizeTrack(layer.source)]));
  const wrapped = scored.flatMap(name => {
    const wrapper = wrapperOf(source.generated[name], present.get(name) ?? '');
    return wrapper ? [`${name}: ${wrapper}`] : [];
  });
  const abc = composeAbc(source, code);
  const drums = composeDrums(source);
  const overridden = Object.entries(source.overrides ?? {}).filter(([, list]) => list.length);
  const parts = zh
    ? [
      `当前谱子原稿：音层 ${scored.join('、')} 由这份谱子翻译而来。改这些音层的音符，就在这份原稿上改，用 writeScore 只交改过的声部（没改的声部不用交，原样保留），不要从上面的代码反推谱子。`,
      abc && `ABC 谱子：\n\`\`\`abc\n${abc}\n\`\`\``,
      drums && `鼓谱：\n\`\`\`\n${drums}\n\`\`\``,
      overridden.length && `音层 ${overridden.map(([name, list]) => `${name}（${list.length} 个音）`).join('、')} 有些音的力度或余音是在代码里单独设定的，谱子写不出来；重交这个声部时，没改的小节会保留这些设定。`,
      wrapped.length && `这些音层在谱子生成的代码之后接了方法链，它们归代码，用 editCode 改；重交该声部的谱子时，程序会把它原样接回：${wrapped.join('；')}`,
      written.length && `音层 ${written.join('、')} 是手写代码，不由谱子管：改它们用 editCode。`,
      handEdits,
    ]
    : [
      `Current score: layers ${scored.join(', ')} are translated from this score. To change their notes, edit this score's text and send only the voices you change through writeScore (voices left out stay as they are); do not read the score back out of the code above.`,
      abc && `ABC score:\n\`\`\`abc\n${abc}\n\`\`\``,
      drums && `Drum grid:\n\`\`\`\n${drums}\n\`\`\``,
      overridden.length && `Layers ${overridden.map(([name, list]) => `${name} (${list.length} notes)`).join(', ')} have velocities or envelopes set on single notes in the code, which the score cannot write; resending the voice keeps them in the bars you leave unchanged.`,
      wrapped.length && `These layers chain calls on after the code the score produced; those calls belong to the code and change through editCode, and resending the voice puts them back on as they are: ${wrapped.join('; ')}`,
      written.length && `Layers ${written.join(', ')} are hand-written code, not covered by the score: change them with editCode.`,
      handEdits,
    ];
  return parts.filter(Boolean).join('\n\n');
}

/** What a run's start made of the hand edits to one layer (see syncScore). */
export type LayerSyncNote =
  | { kind: 'kept' }
  | { kind: 'adopted' }
  | { kind: 'wrapped'; wrapper: string }
  | { kind: 'written-back'; bars: number[]; attributes: string[]; overrides: number; wrapper?: string }
  | { kind: 'left'; reason: string };

/** The hand edits since the last version, as Session reads them; nothing when there were none. */
function describeSync(synced: Record<string, LayerSyncNote>, zh: boolean): string | undefined {
  const lines = Object.entries(synced).flatMap(([name, note]) => {
    if (note.kind === 'written-back') {
      const parts = zh
        ? [note.bars.length && `第 ${note.bars.join('、')} 小节的音`, note.attributes.length && `${note.attributes.join('、')} 的设定`,
          note.overrides && `${note.overrides} 个音的力度或余音（存为单音设定）`].filter(Boolean).join('、')
        : [note.bars.length && `the notes of bar${note.bars.length > 1 ? 's' : ''} ${note.bars.join(', ')}`,
          note.attributes.length && `its ${note.attributes.join(', ')}`,
          note.overrides && `${note.overrides} notes' velocity or envelope (kept as per-note values)`].filter(Boolean).join(', ');
      return [zh ? `${name}：${parts || '改动'}已写回上面的谱子原稿。` : `${name}: ${parts || 'the edit'} written back into the score above.`];
    }
    if (note.kind === 'left') {
      return [zh ? `${name}：改动谱子写不出，这一层从此归代码管。` : `${name}: the edit cannot be written as a score, so this layer belongs to the code from now on.`];
    }
    return [];
  });
  if (!lines.length) return undefined;
  return (zh ? '用户在上一版之后手改了代码，已按改后的代码同步：\n' : 'The user edited the code by hand since the last version; synced to the edited code:\n')
    + lines.map(line => `- ${line}`).join('\n');
}
