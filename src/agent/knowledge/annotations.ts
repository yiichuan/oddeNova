// Hand-written English layer over the generated Strudel JSDoc
// (strudel-jsdoc.generated.json). Source material: docs/strudel-syntax-reference.md,
// whose claims were verified against the installed runtime (@strudel/* 1.2.6,
// superdough 1.3.0).
//
// This knowledge describes Strudel itself, not this app's rules: what the app
// rejects is reported by validate (plan §4.4). Every name and example here is
// checked by src/agent/knowledge/__tests__/knowledge.test.ts.

/** Names for the always-on prompt index, grouped so the model knows what exists. */
export const FUNCTION_CATEGORIES: Record<string, string[]> = {
  'Structure & combination': [
    'stack', 'seq', 'cat', 'stepcat', 'arrange', 'seqPLoop', 'polymeter', 'silence', 'gap', 'run', 'binaryN', 'xfade',
  ],
  'Selection & masking': ['pick', 'pickmod', 'pickF', 'inhabit', 'squeeze', 'mask', 'struct', 'set', 'keep', 'invert'],
  'Tempo & time': [
    'setcps', 'setcpm', 'cpm', 'fast', 'slow', 'hurry', 'early', 'late', 'rev', 'palindrome', 'iter', 'iterBack', 'ply',
    'segment', 'compress', 'zoom', 'focus', 'linger', 'fastGap', 'inside', 'outside', 'ribbon', 'repeatCycles',
  ],
  'Rhythm & groove': [
    'swingBy', 'swing', 'press', 'pressBy', 'brak', 'euclid', 'euclidRot', 'euclidLegato', 'euclidish', 'beat', 'pace',
  ],
  'Conditional & variation': [
    'firstOf', 'every', 'lastOf', 'when', 'within', 'chunk', 'chunkBack', 'fastChunk', 'filterWhen', 'into',
  ],
  'Layering & echoes': ['superimpose', 'layer', 'off', 'echo', 'echoWith', 'plyWith', 'jux', 'juxBy', 'apply'],
  Randomness: [
    'sometimesBy', 'sometimes', 'often', 'rarely', 'almostNever', 'almostAlways', 'someCyclesBy', 'someCycles',
    'degradeBy', 'degrade', 'undegradeBy', 'choose', 'wchoose', 'chooseCycles', 'wchooseCycles', 'shuffle', 'scramble', 'seed',
  ],
  'Continuous signals': [
    'sine', 'cosine', 'saw', 'isaw', 'tri', 'square', 'sine2', 'saw2', 'rand', 'rand2', 'perlin', 'berlin', 'irand',
    'brand', 'brandBy', 'time', 'signal', 'range', 'rangex', 'range2',
  ],
  'Pitch & harmony': [
    'note', 'n', 'freq', 'scale', 'transpose', 'scaleTranspose', 'rootNotes', 'chord', 'dict', 'voicing', 'anchor', 'mode',
    'offset', 'octaves', 'arp', 'arpWith', 'octave',
  ],
  Arithmetic: ['add', 'sub', 'mul', 'div', 'mod', 'round', 'floor', 'ceil'],
  'Sound sources & samples': [
    's', 'sound', 'bank', 'samples', 'begin', 'end', 'speed', 'loop', 'cut', 'loopAt', 'fit', 'chop', 'striate', 'slice',
    'splice', 'stretch',
  ],
  'Synth parameters': [
    'unison', 'detune', 'spread', 'noise', 'vib', 'vibmod', 'fm', 'fmh', 'fmattack', 'fmdecay', 'fmsustain', 'fmrelease',
    'fmenv', 'fmwave', 'pw', 'pwrate', 'pwsweep',
  ],
  'Envelopes & duration': [
    'attack', 'decay', 'sustain', 'release', 'adsr', 'clip', 'legato', 'duration', 'penv', 'pattack', 'pdecay', 'prelease',
    'pcurve', 'lpenv', 'hpenv', 'bpenv', 'lpattack', 'lpdecay', 'lpsustain', 'lprelease', 'fanchor',
  ],
  Filters: ['lpf', 'lpq', 'hpf', 'hpq', 'bpf', 'bpq', 'ftype', 'drive', 'vowel', 'djf'],
  'Distortion & dynamics': [
    'distort', 'crush', 'coarse', 'shape', 'gain', 'velocity', 'postgain', 'compressor', 'transient',
  ],
  'Modulation effects': [
    'tremolo', 'tremolosync', 'tremolodepth', 'phaser', 'phaserdepth', 'phasercenter', 'phasersweep', 'lfo', 'lprate',
    'lpsync', 'lpdepth',
  ],
  'Space, orbit & sidechain': [
    'pan', 'room', 'roomsize', 'roomlp', 'roomdim', 'roomfade', 'dry', 'delay', 'delaytime', 'delaysync',
    'delayfeedback', 'orbit', 'duckorbit', 'duckdepth', 'duckonset', 'duckattack',
  ],
  'Program (REPL)': ['hush', 'all', 'each'],
};

/**
 * Provided by the REPL / audio engine at evaluation time rather than by the
 * pattern modules, so they are real but absent from a bare evalScope.
 */
export const REPL_NAMES = new Set(['setcps', 'setcpm', 'all', 'each', 'samples', 'hush']);

/** Names models reach for that do not exist in the installed runtime, with what to use instead. */
export const ABSENT: Record<string, string> = {
  by: 'TidalCycles only. Use sometimesBy(p, fn) or every(n, fn).',
  whenmod: 'Not in 1.2.6. Use when("<0 0 1 1>", fn) or lastOf(n, fn).',
  fix: 'Not in 1.2.6. Use when or filterWhen.',
  unless: 'Not in 1.2.6. Use when with an inverted boolean pattern.',
  mute: 'Not in 1.2.6. Use mask("0") or a `_$:` label.',
  solo: 'Not in 1.2.6. Mute the other tracks instead.',
  juxFlip: 'Only on the Strudel main branch. Use jux(fn).',
  isobite: 'Only on the Strudel main branch.',
  stackRepeat: 'Only on the Strudel main branch. Use stack with explicit repeats.',
  isquare: 'Only on the Strudel main branch. Use square.range(1, 0).',
  lpfq: 'Does not exist. Use lpq for low-pass resonance.',
};

/** Accepted controls that superdough (the browser engine) ignores; they only affect SuperDirt/OSC. */
export const NO_EFFECT = new Set([
  'chorus', 'accelerate', 'amp', 'fadeTime', 'lock', 'leslie', 'lrate', 'lsize', 'squiz', 'scrub',
]);

export interface FunctionNote {
  /** One-line meaning, used when the JSDoc has none or is unclear. */
  summary?: string;
  /** Verified example; shown first. */
  example?: string;
  pitfalls?: string[];
  related?: string[];
}

export const FUNCTION_NOTES: Record<string, FunctionNote> = {
  stack: {
    summary: 'Plays its arguments at the same time. An expression: it can be nested, bound to a variable, and chained (`stack(...).room(.2)`).',
    related: ['arrange', 'pick', 'mask'],
  },
  cat: {
    pitfalls: ['`cat([3, pat], ...)` does not weight entries in 1.2.6 (the 3 becomes an event value). Use stepcat/timecat for weights or arrange for whole cycles.'],
    related: ['seq', 'stepcat', 'arrange'],
  },
  arrange: {
    summary: 'Plays sections one after another, each for its number of cycles; the whole arrangement loops.',
    example: 'arrange([2, note("<c3 e3>")], [2, note("g3*2")])',
    pitfalls: [
      'The arrangement loops over its total length; it does not play once and stop.',
      'Time inside a section keeps running across repeats: `arrange([2, note("<a b c d>")], [2, note("e")])` plays a b e e c d e e.',
    ],
    related: ['pick', 'mask', 'seqPLoop'],
  },
  pick: {
    summary: 'Selects patterns by index or name from a list/object, driven by a pattern — ideal for switching a track per section.',
    example: '"<a!2 b!2>".pick({ a: s("bd*2"), b: s("bd*4, hh*8") })',
    related: ['inhabit', 'squeeze', 'arrange'],
  },
  mask: {
    summary: 'Silences events where the mask is 0 or ~, keeping the original rhythm — the usual way to bring a track in or out.',
    example: 's("bd*4").mask("<0@2 1@6>")',
    pitfalls: ['`<0@4 1@24 0@4>` already spans 32 cycles; do not also add `/N`, the two multiply.'],
  },
  scale: {
    summary: 'Maps scale degrees (from n) to notes, or quantises notes into the scale.',
    example: 'n("0 2 4 <6 7>").scale("C4:minor:pentatonic")',
    pitfalls: [
      'Spell it `root[octave]:type`, joining multi-word types with colons: `C4:minor:pentatonic`, `C:harmonic:minor`.',
      'Inside double quotes or backticks a space splits the string into a mini-notation sequence: `scale("C4 minor pentatonic")` silently becomes a 3-step pattern with wrong notes. (Single-quoted strings are plain JS and are not split.)',
    ],
    related: ['n', 'scaleTranspose', 'transpose'],
  },
  n: {
    pitfalls: [
      'With samples, n is the sample index. With scale() it is a scale degree; with chord/set + voicing() it picks a voice. Without one of those, a pitched instrument gets no note.',
    ],
    related: ['scale', 'voicing', 'note'],
  },
  voicing: {
    summary: 'Turns chord symbols into concrete notes. Without it there is no pitch.',
    example: 'n("0 1 2 1").set(chord("<Am7 Dm7>").dict("ireal")).voicing()',
    pitfalls: [
      '`n("…").set(chords)` must be followed by `.voicing()`, otherwise events carry only n and no note.',
      'Structure comes from the left: `n("[0 0 7 0]*2").set(chords).voicing()` keeps the n rhythm; `chords.n("[0 0 7 0]*2").voicing()` sounds all n values at once per chord change (pad-like).',
    ],
    related: ['chord', 'dict', 'anchor', 'mode', 'offset'],
  },
  chord: { related: ['voicing', 'dict', 'rootNotes'] },
  rootNotes: {
    pitfalls: ['Use it on a chord-symbol string pattern (`"<Am C>".rootNotes(2).note()`); `chord(...).rootNotes(2)` yields nested values that do not sound.'],
  },
  add: {
    pitfalls: [
      'Adding a bare number to a control pattern does nothing and does not error: `note("c3").add(7)`. Add the same control (`.add(note(7))`) or do the arithmetic before wrapping (`n("0 2".add("<0 1>"))`).',
      '`.add(s("…"))` does not layer samples; it silently yields an empty pattern. Use `s("bd*4, ~ sd")` or stack.',
    ],
  },
  sometimesBy: { example: 's("hh*8").sometimesBy(.3, x => x.speed(2))', related: ['someCyclesBy', 'degradeBy'] },
  someCyclesBy: { summary: 'Like sometimesBy, but decides per whole cycle.', example: 's("hh*8").someCyclesBy(.3, x => x.speed(2))' },
  within: { example: 's("hh*8").within(0, .5, x => x.fast(2))' },
  lastOf: { summary: 'Applies fn on the last cycle of every n — a natural fill at the end of a phrase.', example: 'note("c3 d3 e3 g3").lastOf(4, x => x.rev())' },
  every: { summary: 'Alias of firstOf: applies fn on the first cycle of every n.' },
  room: {
    pitfalls: ['room is a per-event send level, but roomsize/roomfade/roomlp/roomdim belong to the orbit\'s single reverb: tracks on the same orbit that set them differently override each other. Give such tracks their own orbit.'],
    related: ['orbit', 'roomsize', 'delay'],
  },
  roomsize: { pitfalls: ['Shared by every track on the same orbit.'], related: ['orbit', 'room'] },
  delay: {
    summary: 'Delay send level; `"level:time:feedback"` sets all three.',
    pitfalls: ['delaytime/delayfeedback/delaysync are shared by every track on the same orbit.'],
    related: ['orbit', 'delaytime', 'delayfeedback'],
  },
  delaytime: { pitfalls: ['Shared by every track on the same orbit.'] },
  delayfeedback: { pitfalls: ['Shared by every track on the same orbit; 1 or more feeds back forever.'] },
  orbit: {
    summary: 'Chooses the effect bus. Each orbit has exactly one delay and one reverb; all tracks default to orbit 1.',
    example: 'stack(note("c3").s("sine").orbit(2).room(.5).roomsize(6), s("hh*8").orbit(3).room(.1).roomsize(1))',
    related: ['duckorbit', 'room', 'delay'],
  },
  duckorbit: {
    summary: 'Real sidechain: each event of this pattern ducks the whole target orbit.',
    example: 'stack(s("bd*4").duckorbit(2).duckdepth(.8), note("c3").s("sawtooth").orbit(2))',
    related: ['duckdepth', 'duckonset', 'duckattack', 'orbit'],
  },
  segment: {
    summary: 'Samples a pattern n times per cycle, turning a continuous signal into discrete events.',
    example: 'note("c3*8").lpf(sine.range(300, 2000).slow(8).segment(16))',
  },
  sine: {
    pitfalls: ['Signals are sampled once, at each event onset. With one note per cycle, `.lpf(sine.range(...))` changes once per cycle; add events with segment or use lpsync/lfo for continuous movement.'],
    related: ['segment', 'range', 'lpsync', 'lfo'],
  },
  lpsync: { summary: 'Low-pass filter LFO, period in cycles (lprate is the Hz version); depth with lpdepth.', example: 'note("c3*8").s("sawtooth").lpf(800).lpsync(4).lpdepth(.5)' },
  lfo: { summary: 'General LFO on a control: `.lfo({ c: "lpf", r: 2, dep: .5 })`; without c it modulates the control right before it.' },
  lpf: { pitfalls: ['There is no lpfq; resonance is lpq (or `lpf("800:8")`).'] },
  distort: { pitfalls: ['Can get very loud; balance with distortvol / `"amount:volume"` or postgain.'] },
  shape: { pitfalls: ['Deprecated waveshaper that jumps in level; prefer distort.'] },
  swingBy: {
    summary: 'Splits each cycle into n slices and delays the events in the second half of each slice by x/2 of a slice: n = 4 swings eighths, n = 8 sixteenths.',
    example: 's("hh*8").swingBy(1/3, 4)',
    pitfalls: ['Only events in the second half of a slice move, so a line written only on off-beats just shifts later and does not swing.'],
    related: ['swing', 'late', 'legato'],
  },
  clip: {
    summary: 'Multiplies each event\'s length (legato is the same control): 1 sounds until the next onset, above 1 overlaps, below 1 leaves a gap (staccato).',
    example: 'note("c4@3 e4 g4@2 ~ b4").s("triangle").clip(1).release(.3)',
    pitfalls: ['Below 1 on a line full of rests, every note is cut short and a melody sounds like separate dots.'],
    related: ['release', 'duration'],
  },
  echo: { summary: 'n echoes spaced t apart, each multiplied by feedback.', example: 'note("c d e f").echo(3, 1/8, .6)' },
  superimpose: { example: 'note("c d e f").superimpose(x => x.add(note(12)))' },
  off: { example: 'note("c d e f").off(1/8, x => x.add(note(7)))' },
  jux: { example: 's("bd sd hh").jux(rev)' },
  set: { summary: 'Merges controls from the right-hand pattern into the left one\'s events (structure from the left).' },
  setcpm: { summary: 'Sets the tempo in cycles per minute: `setcpm(124/4)` is 124 BPM in 4/4 with one bar per cycle.' },
  setcps: { summary: 'Sets the tempo in cycles per second: cps = BPM / 240 for one 4/4 bar per cycle.' },
  hush: { pitfalls: ['As a top-level statement, hush() clears every pattern registered with `$:` before it.'] },
  all: { summary: 'REPL only: `all(fn)` applies fn to the sum of all `$:` patterns, e.g. `all(x => x.room(.2))`.' },
  each: { summary: 'REPL only: `each(fn)` applies fn to every `$:` pattern separately.' },
};

/** Function names whose JSDoc examples do not run here (they need visuals, external samples or the REPL). */
export const SKIP_JSDOC_EXAMPLES = new Set<string>([
  // Engine-level setup calls, not pattern code.
  'setGainCurve', 'setMaxPolyphony',
  // Its example needs a bus source set up elsewhere.
  'bmod',
]);

export interface Topic { title: string; text: string }

export const TOPICS: Record<string, Topic> = {
  'program-structure': {
    title: 'Program structure',
    text: `A Strudel program is JavaScript run through Strudel's transpiler: double-quoted and backtick strings become mini-notation patterns; single-quoted strings stay plain strings.

Statements vs expressions:
- \`stack(...)\`, \`arrange(...)\`, \`cat(...)\` and every pattern function are expressions: nest them, bind them with \`let\`/\`const\`, pass them to functions, chain methods on the result.
- \`$: pattern\` is a labeled statement and only works at top level. Each \`$:\` registers one pattern; all registered patterns play together. Write several \`$:\` lines for several voices. \`_$:\` (a label starting or ending with _) mutes that voice. A name like \`drums: pattern\` also registers a voice.
- REPL helpers: \`all(fn)\` applies fn to the sum of all voices, \`each(fn)\` to each voice, \`hush()\` silences everything registered so far.

Tempo: \`setcps(n)\` (cycles per second) or \`setcpm(n)\` (per minute); with one 4/4 bar per cycle, \`setcpm(BPM/4)\`.

Variables and functions are ordinary JS:
\`\`\`js
let chords = chord("<Am7 Dm7 G7 C^7>").dict("ireal")
const pluck = x => x.s("triangle").decay(.15).sustain(0)
stack(
  pluck(n("0 2 4 2").set(chords).voicing()),
  n("0").set(chords).voicing().s("sawtooth").lpf(400)
)
\`\`\`

Arrangement over time: \`arrange([cycles, section], ...)\` plays sections in order and loops over the total; time inside a section keeps running when it repeats. \`pick\` switches content by name or index from a pattern; \`mask\` brings a voice in and out; \`cat\` alternates one pattern per cycle.
\`\`\`js
let intro = stack(s("hh*8"))
let drop = stack(s("bd*4"), s("hh*8"))
arrange([4, intro], [8, drop])
\`\`\``,
  },
  'mini-notation': {
    title: 'Mini-notation',
    text: `Inside double quotes:
- space: sequence, steps share the current span · \`[a b]\`: subsequence in one step · \`.\`: grouping without brackets (\`"bd . hh hh"\`)
- \`<a b c>\`: one item per cycle · \`*N\`: faster/repeat (N may be fractional or a pattern) · \`/N\`: slower, spread over N cycles
- \`,\`: in parallel (chords, layers) · \`~\` or \`-\`: rest · \`@N\`: weight N · \`_\`: extend previous step · \`!N\`: repeat without speeding up
- \`?\` / \`?0.3\`: drop with probability · \`(k,n,r)\`: Euclidean rhythm with rotation, each argument may be a pattern
- \`{a b c, d e}\`: polymeter aligned by step · \`{...}%N\`: N steps per cycle · \`0 .. 7\`: integer range
- \`:\` attaches arguments: \`"bd:3"\` (sample index), \`"800:8"\` (cutoff:resonance) · \`a | b\`: random choice per cycle

Parser limits: \`|\` cannot sit at the top level of \`<...>\` (write \`"<[c|e] g>"\`); \`_\` cannot open a \`[...]\` or a \`,\` branch; \`;\` is not mini-notation (use \`"<[c3,e3] [g3,b3]>"\`).

Time windows: \`<v1 ... vk>\` lasts k cycles; \`/N\` stretches every step to N cycles; \`<0@4 1@24 0@4>\` lasts 32 cycles (in at 4, out at 28). \`@\` weights and \`/N\` multiply — do not stack them. Inside \`<>\`, \`[seq]@N\` stretches the whole group across N cycles; to repeat it every bar for N bars write \`[seq]!N\`.
\`\`\`js
s("bd(3,8,<0 2>), hh*8?0.2, ~ <sd cp>")
\`\`\``,
  },
  'pitch-harmony': {
    title: 'Pitch and harmony',
    text: `Ways to give pitch: \`note("c3 eb3")\` (names, default octave 3) or MIDI numbers (may be fractional); \`n("0 2 4").scale("C:minor")\` (scale degrees, may be negative, \`#\`/\`b\` for chromatic); \`freq(220)\`. With samples, n is the sample index, not pitch.

Scales: \`root[octave]:type\`, multi-word types joined by colons (\`C4:minor:pentatonic\`, \`C:harmonic:minor\`, \`A:major:pentatonic\`, \`C:blues\`). A space inside a double-quoted scale name silently splits it into a sequence. Scales can be patterns: \`.scale("<C:major A:minor>")\`.

Moving pitch: \`transpose("<0 5>")\` in semitones or intervals (\`"3m"\`); \`scaleTranspose(2)\` moves by scale steps; \`"<Am C>".rootNotes(2).note()\` gets chord roots.

Chords: \`chord("<Am7 Dm7 G7 C^7>")\` sets symbols, \`.dict("ireal")\` chooses voicings, \`.voicing()\` produces notes — without voicing() there is no pitch. \`.anchor("c5")\`, \`.mode("below|above|duck|root")\` (or \`"root:g2"\`), \`.offset(n)\` (inversions), \`.octaves(n)\` shape the voicing. \`arp("0 1 2 1")\` picks from simultaneous notes.

Structure direction: \`n("[0 0 7 0]*2").set(chords).voicing()\` keeps the left rhythm (bass, arps, melody); \`chords.n("...").voicing()\` keeps the chord changes and sounds the chosen voices together (pads).

Arithmetic on controls: add the same control (\`.add(note(12))\`) or compute before wrapping (\`n("0 2".add("<0 1>"))\`); a bare number on a control pattern is silently ignored.
\`\`\`js
let chords = chord("<Am7 Dm7 G7 C^7>").dict("ireal")
stack(
  n("[0 <1 2> 2 <4 3>]*2").set(chords).anchor("c5").voicing().s("triangle"),
  n("0 ~ 0 7").set(chords).mode("root:g2").voicing().s("sawtooth").lpf(500),
  n("0 2 4 <6 7>").scale("A4:minor:pentatonic").transpose("<0 5>")
)
\`\`\``,
  },
  'sound-sources': {
    title: 'Sound sources and samples',
    text: `\`s("name")\` / \`sound\` picks a sample bank or synth; \`"name:3"\` picks a variant; \`.bank("RolandTR909")\` prefixes drum names (bd sd hh oh cp cb lt mt ht perc rim sh cr rd).

Built-in synths: sine sawtooth square triangle (sin saw sqr tri), supersaw (with unison, detune, spread), pulse (pw, pwrate, pwsweep), sbd (synth kick), bytebeat, noise white pink brown crackle.

Synth parameters: unison, detune, spread, noise (mix in noise), vib + vibmod (vibrato rate/depth), fm + fmh (index and harmonicity; fractional ratios sound metallic), fmattack/fmdecay/fmsustain/fmrelease/fmenv, fmwave, octave.

Sample manipulation: begin/end (0–1 region), speed (negative reverses), loop, cut (choke groups, e.g. open/closed hats), loopAt(n) and fit (fit a sample to n cycles / the event), chop, striate, slice(n, pat), splice, hurry, stretch (pitch without speed).
\`\`\`js
stack(
  note("<c2 eb2>").s("supersaw").unison(5).detune(.3).spread(.6).lpf(900),
  note("c4 eb4 g4").s("sine").fm(2).fmh(1.5).fmdecay(.2).fmsustain(0),
  s("[oh hh]*4").cut(1)
)
\`\`\``,
  },
  envelopes: {
    title: 'Envelopes and duration',
    text: `Amplitude: attack decay sustain release (seconds; sustain is a 0–1 level) or \`adsr(".01:.2:.5:.3")\`. \`sustain(0)\` with a short decay gives plucks. \`clip(x)\`/\`legato\` scales event length; \`duration\` sets it in cycles.

Pitch envelope: \`penv(semitones)\` with pattack/pdecay/prelease/pcurve — kicks and zaps.
Filter envelopes: lpenv/hpenv/bpenv depth with lpattack/lpdecay/lpsustain/lprelease (and hp*/bp*); fanchor sets the envelope centre.
\`\`\`js
stack(
  note("c2*4").s("sine").penv(12).pdecay(.08).decay(.3).sustain(0),
  note("c3 eb3 g3 bb3").s("sawtooth").lpf(300).lpenv(4).lpdecay(.15).decay(.2).sustain(0)
)
\`\`\``,
  },
  'effects-orbit': {
    title: 'Effects, orbits and sidechain',
    text: `Per-event chain, in fixed order: source → stretch → gain/ADSR → lpf → hpf → bpf → vowel → coarse → crush → shape → distort → tremolo → compressor → pan → phaser → postgain → sends (dry, delay, room) into the event's orbit. Each effect exists once per event: \`.lpf(100).distort(2).lpf(800)\` keeps only the last lpf.

Filters: lpf (cutoff, ctf, lp; \`"hz:q"\`), lpq (resonance), hpf/hpq, bpf/bpq, ftype("12db"|"24db"|"ladder"), drive, vowel("a e i o u"), djf (below .5 low-pass, above .5 high-pass).
Distortion: distort (\`"amount:volume"\`, loud), crush(bits 1–16), coarse, shape (deprecated). Dynamics: gain (exponential), velocity, postgain, compressor("thr:ratio:knee:att:rel"), transient(-1..1).
Panning: pan(0..1), jux(fn), juxBy(width, fn).

Orbits: every orbit has exactly one delay and one reverb, and all tracks default to orbit 1. room and delay are per-event send levels, but roomsize/roomfade/roomlp/roomdim and delaytime/delayfeedback/delaysync configure the shared unit — tracks on one orbit that set them differently override each other. Give tracks that need different spaces different orbits.

Sidechain: \`duckorbit(n)\` (or \`"2:3"\`) makes each event duck the target orbit; tune with duckdepth, duckonset, duckattack.
\`\`\`js
stack(
  s("bd*4").duckorbit(2).duckdepth(.8),
  chord("<Am7 F^7>").voicing().s("sawtooth").lpf(1200).orbit(2).room(.4).roomsize(6),
  s("hh*8").orbit(3).delay(".25:.125:.4")
)
\`\`\``,
  },
  modulation: {
    title: 'Continuous signals and modulation',
    text: `Signals have no rhythm of their own: sine cosine saw isaw tri square (0..1), sine2 saw2 … (-1..1), rand rand2, perlin (smooth random walk), berlin, irand(n), brand/brandBy(p), time, signal(t => ...). Shape them with .range(a,b), .rangex(a,b) (exponential, for frequencies), .slow(n) (period in cycles), .fast(n), .segment(n).

A signal is sampled once at each event onset. With one note per cycle, \`.lpf(sine.range(...))\` steps once per cycle. For continuous movement:
- add events: \`.segment(16)\`, or denser note patterns;
- filter LFOs that run inside the voice: lprate (Hz) / lpsync (cycles) with lpdepth, lpshape, lpskew (and hp*, bp*);
- \`.lfo({ c: "lpf", r: 2, dep: .5 })\`, \`.env({ ... })\`;
- parameters that are continuous by nature: ADSR, penv, fmenv, filter envelopes, tremolo, phaser, vib, duckorbit.
\`\`\`js
stack(
  note("c3*8").s("sawtooth").lpf(sine.range(300, 2000).slow(8).segment(16)),
  note("<c2 eb2>").s("sawtooth").lpf(600).lpsync(4).lpdepth(.6),
  s("hh*16").gain(perlin.range(.4, .8)).pan(sine.slow(4))
)
\`\`\``,
  },
  'phrasing-articulation': {
    title: 'Phrasing and articulation',
    text: `A melody is pitch plus duration. Give notes different lengths with \`@N\` (\`"c4@3 d4 e4@2 ~ g4"\`), end phrases on a long note, and put rests between phrases rather than between every two notes. A phrase may start with a pickup in the previous bar and cross the bar line.

Event length is the step's length times \`clip\` (\`legato\` is the same control). \`legato(1)\` sounds each note until the next onset, so the line connects; above 1 notes overlap slightly; below 1 is staccato, with silence before the next note. A note followed by \`~\` stops at the end of its own step however long the rest is. \`release\` (seconds) adds a tail after the event ends, so a sample or synth decays naturally instead of being cut.

Arpeggios with a sustain-pedal feel: \`legato\` above 1 plus a long \`release\`, so earlier notes ring under later ones.

Swing: \`swingBy(x, n)\` splits each cycle into n slices and delays events in the second half of each slice by x/2 of a slice. \`n = 4\` swings eighths, \`n = 8\` sixteenths. It only makes long-short pairs when a line has notes in both halves; a line written only on off-beats just moves later. \`swing(n)\` is \`swingBy(1/3, n)\`.

Dynamics: shape a phrase with a \`velocity\` (or gain) pattern that rises toward its peak and eases off at the end, rather than a constant.
\`\`\`js
stack(
  note("<[~@3 a3 c4 d4@2 f4] [e4@3 d4 c4@2 ~ a3] [c4@2 e4 g4 a4@3 g4] [e4@2 c#4@2 a3@4]>")
    .s("triangle").legato(1.05).release(.4)
    .velocity("<[.7 .85] [.9 .7] [.75 1] [.8 .55]>").swingBy(1/3, 4),
  n("0 2 4 7 9 7 4 2").scale("A3:minor").s("triangle").legato(1.6).release(1.2).gain(.5),
  note("d2 ~ ~ d2 ~ ~ a1 c2").s("sawtooth").lpf(500).legato(.9)
)
\`\`\``,
  },
  'time-rhythm': {
    title: 'Time and rhythm',
    text: `fast/slow (patternable), early/late (micro timing), rev (per cycle) / revv (whole pattern), palindrome, iter/iterBack, ply, segment, compress, zoom, focus, linger, fastGap, inside/outside(n, fn), ribbon(offset, cycles) (loop a stretch, e.g. of random material), repeatCycles(n).
Groove: swingBy(amount, divisions) / swing(n), press / pressBy (push events late by part of their length), brak, euclid/euclidRot/euclidLegato, euclidish (morph toward even spacing), beat("0,7,10", 16), pace(n) (steps per cycle).
\`\`\`js
stack(
  s("hh*8").swingBy(1/3, 4).gain("[.8 .5]*4"),
  s("bd").beat("0,7,10", 16),
  note("c3 eb3 g3 bb3").iter(4).late("<0 .02>")
)
\`\`\``,
  },
  variation: {
    title: 'Variation: conditions, layering and randomness',
    text: `Conditions: firstOf/every(n, fn), lastOf(n, fn) (fills at phrase ends), when(boolPattern, fn), within(b, e, fn), chunk/chunkBack/fastChunk(n, fn), struct("x ~ x x"), mask, invert, set/keep, filterWhen, into. Callbacks are real functions: curried (\`fast(2)\`, \`rev\`, \`ply(2)\`, \`sometimesBy(.5, fast(2))\`) or arrows (\`x => x.speed(2)\`).

Layering: superimpose(fn) (original plus copy), layer(fn, ...) (only the copies), off(t, fn), echo(n, t, feedback), echoWith(n, t, fn), plyWith(n, fn), jux(fn).

Randomness (deterministic per cycle, so reproducible): sometimesBy(p, fn) and sometimes/often/rarely/almostNever/almostAlways, someCyclesBy(p, fn) (whole cycles), degradeBy(p) / \`?\`, undegradeBy, choose/wchoose (need structure: add segment), chooseCycles/wchooseCycles, shuffle(n), scramble(n), seed(n).
\`\`\`js
stack(
  s("hh*8").sometimesBy(.3, x => x.speed(2)).degradeBy(.1),
  note("c3 d3 e3 g3").lastOf(4, x => x.rev()).off(1/8, x => x.add(note(12)).gain(.5)),
  note(choose("c4", "e4", "g4")).segment(4).ribbon(0, 2)
)
\`\`\``,
  },
  'arrangement-recipes': {
    title: 'Arrangement recipes',
    text: `- Sections in order: \`arrange([8, intro], [16, verse], [8, chorus])\` — loops over the total.
- One track changing per section: \`"<a!4 b!4>".pick({ a: ..., b: ... })\`.
- Entry and exit windows: \`.mask("<0@4 1@24 0@4>")\`; share one timeline string between tracks (\`let form = "<0@8 1@24>"\`) so a section length changes in one place.
- Fades: \`.gain(saw.range(0, .8).slow(16))\` or \`xfade(a, pos, b)\` (stepped when events are sparse).
- Fills at phrase ends: \`.lastOf(8, x => x.fast(2))\`, \`.lastOf(4, x => x.ply(2))\`.
- Occasional whole-bar changes: \`.someCyclesBy(.25, fn)\`, \`.every(4, fn)\`; local changes: \`.within(.5, 1, fn)\`, \`.chunk(4, fn)\`.
- Kick ducking a pad: kick \`.duckorbit(2)\`, pad \`.orbit(2)\` — real sidechain.
- Different spaces per track: different \`.orbit(n)\`.
\`\`\`js
let form = "<0@4 1@12>"
stack(
  s("bd*4").mask(form).duckorbit(2),
  "<a!8 b!8>".pick({ a: n("0 2 4 2"), b: n("0 4 7 4") }).scale("D:minor").s("triangle"),
  chord("<Dm7 Bb^7>").voicing().s("sawtooth").lpf(1000).orbit(2).lastOf(4, x => x.ply(2))
)
\`\`\``,
  },
  pitfalls: {
    title: 'Silent pitfalls',
    text: `These run without errors but sound wrong:
1. \`scale("C4 minor pentatonic")\` in double quotes splits into 3 steps — write \`C4:minor:pentatonic\`.
2. \`n("…").set(chords)\` without \`.voicing()\` has no pitch.
3. \`note("c3").add(7)\` is ignored — use \`.add(note(7))\`.
4. \`.add(s("…"))\` gives an empty pattern — use \`s("a, b")\` or stack.
5. \`chords.n("dense rhythm")\` collapses the rhythm into one chord hit per change — put the rhythm on the left.
6. Signals are sampled at onsets: slow sweeps on sparse notes step — add segment or use lpsync/lfo.
7. Tracks on one orbit with different roomsize/delaytime/delayfeedback override each other — separate orbits.
8. \`cat([3, pat])\` is not weighted — use stepcat/timecat/arrange.
9. \`@\` weights and \`/N\` multiply — \`"<0@4 1@4>/2"\` lasts 16 cycles, not 8.
10. Repeating one effect in a chain keeps only the last (\`.lpf(100).distort(2).lpf(800)\`).
11. chorus, accelerate, amp, leslie, squiz, scrub… exist but superdough ignores them.
12. \`by\`, \`whenmod\`, \`fix\`, \`unless\`, \`lpfq\` do not exist here.
13. \`"<[bd*4]@8 …>"\` plays four kicks across eight bars, not a bar of four repeated eight times — repeat with \`[bd*4]!8\`.`,
  },
};
