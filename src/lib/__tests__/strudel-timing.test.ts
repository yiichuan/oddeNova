import { describe, expect, it } from 'vitest';
import {
  formatPlaybackTime,
  getPlaybackTimeline,
  getStrudelLoopCycles,
  getStrudelLoopDurationSeconds,
  projectPlaybackCycle,
} from '../strudel-timing';

describe('Strudel playback timing', () => {
  it('reports zero duration when there is no playable code', () => {
    expect(getStrudelLoopDurationSeconds('')).toBe(0);
    expect(getStrudelLoopDurationSeconds('   ')).toBe(0);
  });

  it('uses one cycle and Strudel default 0.5 cps when no long structure is present', () => {
    expect(getStrudelLoopCycles('s("bd sd")')).toBe(1);
    expect(getStrudelLoopDurationSeconds('s("bd sd")')).toBe(2);
  });

  it('spans /N over every slot of an alternation, not the alternation as a whole', () => {
    // `<1 0>/16` holds each slot for 16 cycles, so the gate runs 32 cycles.
    expect(getStrudelLoopCycles('s("bd").mask("<1 0>/16")')).toBe(32);
    expect(getStrudelLoopCycles('chord("<C^7 Am7 Dm7 G7>/24")')).toBe(96);
    expect(getStrudelLoopCycles('n("<0 1 2 3>*2")')).toBe(2);
  });

  it('supports weighted and bare alternations while ignoring examples in comments', () => {
    const code = `
// s("<a b c d e>/64")
note("<c3 e3 g3>").mask("<0@2 1@4 0@2>")
`;

    expect(getStrudelLoopCycles(code)).toBe(8);
  });

  it('uses matching weighted mask windows as the layered form length', () => {
    const code = `setcps(0.4)
stack(
  note("<a b c>").mask("<0@4 1@8 0@20>"),
  note("<a b c d e>").mask("<0@4 1@8 0@20>"),
  note("<a b c d e f g>")
    .release("<0.5@4 1.8>")
    .mask("<0@4 1@8 0@20>")
)`;

    expect(getStrudelLoopCycles(code)).toBe(32);
    expect(getStrudelLoopDurationSeconds(code)).toBe(80);
  });

  it('uses the longest display span when mask windows disagree', () => {
    const code = `setcps(0.4)
stack(
  note("<a b c>").mask("<0@4 1@8 0@20>"),
  note("<a b c d e>").mask("<0@2 1@4 0@24>")
)`;

    expect(getStrudelLoopCycles(code)).toBe(32);
  });

  it('stretches only what sits left of a slow on the chain', () => {
    // The sample is slowed to 8 cycles; the gain timeline after it still takes 40.
    expect(getStrudelLoopCycles('s("rain").slow(8).gain("<0.4@8 0.1@24 0.4@8>")')).toBe(40);
    expect(getStrudelLoopCycles('s("rain").gain("<0.4@8 0.1@24 0.4@8>").slow(8)')).toBe(320);
    expect(getStrudelLoopCycles('s("rain").slow(8).gain("<0.4 0.1>")')).toBe(8);
    expect(getStrudelLoopCycles(`setcpm(140/4)
stack(
  /* @layer TEXTURE */
  stack(
    s("fire:0").slow(4).gain("<0.3@8 0.1@24 0.3@8>"),
    s("sheffield:0").slow(8).lpf(1500).gain("<0.42@8 0.12@24 0.42@8>")
  ),
  /* @layer DRUMS */
  s("bd*4").mask("<0@8 1@16 0@4 1@8 0@4>")
)`)).toBe(40);
  });

  it('keeps sub-cycle spans instead of widening them to one cycle', () => {
    expect(getStrudelLoopCycles('n("<0 1>*4")')).toBe(0.5);
    expect(getStrudelLoopCycles('n("<0 1>*4").s("gm_piano")')).toBe(0.5);
    expect(getStrudelLoopCycles('setcps(0.5)\nstack(n("<0 1>*4"))')).toBe(0.5);
  });

  it('uses the longest independent layer span for the Minecraft ambient fixture', () => {
    const code = `setcps(0.2917)
stack(
  /* @layer PIANO */
  note("<[e4 g4 b4] [d4 f#4 a4] [c4 e4 g4] [b3 d4 f#4] [a3 c4 e4] [g3 b3 d4] [f#3 a3 c4] [b3 d4 f#4]>")
    .s("gm_acoustic_grand_piano"),

  /* @layer LOW */
  note("<e2 d2 c2 b1 a1 g1 f#1 b1>/2")
    .s("gm_contrabass"),

  /* @layer AIR */
  stack(
    s("wind").gain("<0.10 0.14 0.11 0.16 0.12 0.15 0.13>")
      .pan(perlin.range(0.15, 0.85).slow(16)),
    s("birds").gain("<0 0.16 0 0 0.12 0 0.18 0 0 0.14 0>"),
    s("insects").gain("<0.08 0.11 0.09 0.13 0.10 0.12 0.08 0.14 0.09 0.11 0.13 0.10 0.12>")
  )
)`;

    expect(getStrudelLoopCycles(code)).toBe(16);
    expect(getStrudelLoopDurationSeconds(code)).toBeCloseTo(54.850874, 6);
    expect(formatPlaybackTime(getStrudelLoopDurationSeconds(code))).toBe('00:54');
  });

  it('gives AIR the same span whether its branches share a layer or are split', () => {
    const combined = `stack(
  s("wind").gain("<0 1 0 1 0 1 0>"),
  s("birds").gain("<0 1 0 1 0 1 0 1 0 1 0>"),
  s("insects").gain("<0 1 0 1 0 1 0 1 0 1 0 1 0>")
)`;
    const split = `stack(
  /* @layer WIND */ s("wind").gain("<0 1 0 1 0 1 0>"),
  /* @layer BIRDS */ s("birds").gain("<0 1 0 1 0 1 0 1 0 1 0>"),
  /* @layer INSECTS */ s("insects").gain("<0 1 0 1 0 1 0 1 0 1 0 1 0>")
)`;

    expect(getStrudelLoopCycles(combined)).toBe(13);
    expect(getStrudelLoopCycles(split)).toBe(13);
  });

  it('multiplies @ weights by a trailing /N rather than letting either one win', () => {
    // The weights on their own already decide the span: 6+2+6+2 = 16 cycles.
    expect(getStrudelLoopCycles('s("noise").gain("<0@6 0.22@2 0@6 0.32@2>")')).toBe(16);
    // A `/16` on top stretches every weighted slot 16× again. This is the shape
    // that dragged one 174 BPM piece's loop out to 5:53 off a single sweep layer,
    // opening with 96 cycles of silence — the prompt used to describe `/N` as the
    // total span, which reads as if the weights and the slash were the same knob.
    expect(getStrudelLoopCycles('s("noise").gain("<0@6 0.22@2 0@6 0.32@2>/16")')).toBe(256);
    expect(
      formatPlaybackTime(
        getStrudelLoopDurationSeconds('setcps(0.725)\ns("noise").gain("<0@6 0.22@2 0@6 0.32@2>/16")'),
      ),
    ).toBe('05:53');
  });

  it('counts ! replication and multiplies nested alternations', () => {
    expect(getStrudelLoopCycles('note("<a!4 b!4 c!8>")')).toBe(16);
    expect(getStrudelLoopCycles('note("<[a b]!2 c ! d>")')).toBe(5);
    expect(getStrudelLoopCycles('note("<a <b c>>")')).toBe(4);
  });

  it('reads two steps written without a space between them as two', () => {
    // `[a b][c d]` is two steps and so is `-@16[a b]*2@16`. Run together they
    // keep only the last weight in the run, which read Home's 56-cycle melody
    // as 37 and left its four voices disagreeing about the length of the piece.
    expect(getStrudelLoopCycles('note("<[a b]@2[c d]@3>")')).toBe(5);
    expect(getStrudelLoopCycles('note("<-@16[a b]*2@16 -@24>")')).toBe(56);
    // An operator still waiting for its argument keeps the step it is on.
    expect(getStrudelLoopCycles('s("<bd*[2 3] sd>")')).toBe(2);
    expect(getStrudelLoopCycles('s("<bd(3,8) sd>")')).toBe(2);
  });

  it('keeps an alternation inside a long slot as detail rather than as form', () => {
    // A slot spanning 16 cycles has room to run its own alternation inside it:
    // that is detail within the section, the same way an alternation inside an
    // `arrange` section is. Multiplying the form by it is what reported Home —
    // two minutes of music — as twenty days.
    expect(getStrudelLoopCycles('note("<a@16 [b <c d>]*2@16 e@24>")')).toBe(56);
    // A single-cycle slot has nowhere to put one but the next pass of its
    // parent, so there it still multiplies.
    expect(getStrudelLoopCycles('note("<a@2 [b <c d>]>")')).toBe(6);
  });

  it('gives every cat slot a cycle of its own', () => {
    // `cat` is slowcat: one argument to a cycle, then back to the top. Veridis
    // Quo's flute is sixteen of them written one phrase to a line, which reads
    // as a list and was counted as a single cycle — a 33-second tune reported
    // as an 8-second one.
    expect(getStrudelLoopCycles('cat(note("a"), note("b"), note("c"))')).toBe(3);
    expect(getStrudelLoopCycles('slowcat(s("bd"), s("sd"))')).toBe(2);
    // What is inside a slot belongs to that slot, and still has to line up.
    expect(getStrudelLoopCycles('cat(n("<0 1>"), n("2"), n("3"))')).toBe(6);
    expect(getStrudelLoopCycles('cat(stack(s("bd"), s("hh*4")), s("sd"))')).toBe(2);
    // `fastcat`/`seq` fit their arguments into one cycle and change nothing.
    expect(getStrudelLoopCycles('fastcat(s("bd"), s("sd"), s("hh"))')).toBe(1);
    expect(getStrudelLoopCycles('cat(s("bd"))')).toBe(1);
  });

  it('merges a nested stack before applying its outer time scale once', () => {
    expect(getStrudelLoopCycles('stack(n("<0 1>"), n("<0 1 2>")).slow(2)')).toBe(6);
    expect(getStrudelLoopCycles('stack(n("<0 1>"), n("<0 1 2>")).every(8, rev)')).toBe(8);
  });

  it('scales shared bindings independently before taking the longest span', () => {
    const withSemicolons = `let a = note("<a b>").slow(2);
let b = note("<a b c>").slow(3);
stack(a, b)`;
    const withoutSemicolons = `const a = note("<a b>").slow(2)
const b = note("<a b c>").slow(3)
stack(a, b)`;

    expect(getStrudelLoopCycles(withSemicolons)).toBe(9);
    expect(getStrudelLoopCycles(withoutSemicolons)).toBe(9);
  });

  it('scales a layer by chained slow/fast and fits every/iter into the loop', () => {
    expect(getStrudelLoopCycles('note("<a b c>").slow(4)')).toBe(12);
    expect(getStrudelLoopCycles('note("<a b c d>").fast(2)')).toBe(2);
    expect(getStrudelLoopCycles('s("bd*4").every(6, fast(2))')).toBe(6);
  });

  it('scales each $voice on its own rather than compounding them', () => {
    // The `$name:` idiom declares one pattern per statement, and a `.slow(2)`
    // at the end of one stretches that voice and no other. Read as a single
    // expression the scalings multiply instead: Megalovania's four voices, each
    // ending in `.slow(2)`, made 16 out of every cycle and reported half a
    // minute of music as eight and a half.
    const voices = `setcps(1)
$lead: note("<a b c d>").slow(2)
$chords: note("<e f g a>").slow(2)
$bass: note("<c g>").slow(2)`;

    expect(getStrudelLoopCycles(voices)).toBe(8);
    // One voice alone has nothing to be kept apart from, and still scales the
    // script it is the whole of.
    expect(getStrudelLoopCycles('$: note("<a b c>").slow(2)')).toBe(6);
  });

  it('treats a muted _$: track as its own voice', () => {
    const tracks = `setcps(1)
/* @layer lead */
$: note("<a b c d>").slow(2)
/* @layer pad */
_$: note("<e f g a>").slow(2)`;
    expect(getStrudelLoopCycles(tracks)).toBe(8);
  });

  it('leaves LFO periods out of the loop but keeps a slow that reshapes the pattern', () => {
    // A filter sweep is texture: its period is picked for feel and would
    // otherwise multiply the loop out to something nobody hears repeating.
    expect(getStrudelLoopCycles('note("<a b>").lpf(sine.range(200, 800).slow(6))')).toBe(2);
    expect(getStrudelLoopCycles('s("bd*4").gain(perlin.range(0.2, 0.4).slow(20))')).toBe(1);
    // `slow` on the pattern itself is structure, nested in `sometimes` or not.
    expect(getStrudelLoopCycles('s("hh*16").sometimes(slow(2))')).toBe(2);
  });

  it('lines up every stack layer of an arranged 52-cycle piece', () => {
    const code = `// FINGERSTYLE GUITAR | BPM: 72
setcps(0.3)

stack(
  /* @layer MELODY */
  note("<[d4 ~ f#4 a4] [d4 e4 f#4 ~] [a4 f#4 e4 d4] [f#4 ~ a4 d5]>")
    .s("gm_acoustic_guitar_steel")
    .gain("<0.45!4 0.5!12 0.55!8 0.65!4 0.55!8 0.5!8 0.45!8>"),

  /* @layer BASS */
  note("<d2!4 b1!4 g1!4 a1!4 e1!4 f#1!4 g1!4 a1!4 d2!4 b1!4 g1!4 a1!4 d2!4>")
    .s("gm_acoustic_bass"),

  /* @layer PAD */
  note("<[d2,f#2,a2]!4 [b1,d2,f#2]!4 [g1,b1,d2]!4 [a1,c#2,e2]!4 [e1,g1,b1]!4 [f#1,a1,c#2]!4 [g1,b1,d2]!4 [a1,c#2,e2]!4 [d2,f#2,a2]!4 [b1,d2,f#2]!4 [g1,b1,d2]!4 [a1,c#2,e2]!4 [d2,f#2,a2]!4>")
    .s("gm_pad_warm")
    .mask("<0!16 1!32 0!4>")
)`;

    expect(getStrudelLoopCycles(code)).toBe(52);
    expect(formatPlaybackTime(getStrudelLoopDurationSeconds(code))).toBe('02:53');
  });

  it('takes the loop from every() and the arrangement, not from the fm modulator', () => {
    const code = `// DRUM AND BASS | BPM: 174
setcps(0.725)

stack(
  /* @layer DRUMS */
  s("[bd:2 ~ ~ ~ ~ bd:2 ~ ~], [~ ~ sn:1 ~ ~ ~ sn:1 ~], hh*8")
    .every(8, fast(2)),

  /* @layer BASS */
  note("c2 ~ c2 ~ eb2 ~ g2 ~")
    .s("sawtooth")
    .fm(sine.range(3, 7).slow(6)),

  /* @layer PAD */
  note("<[c4,eb4,g4] [bb3,d4,f4] [ab3,c4,eb4] [g3,bb3,d4]>/2")
    .s("triangle"),

  /* @layer MELODY */
  note("c5 ~ eb5 ~ g5 ~ bb5 ~")
    .s("sine")
    .slow(2)
)`;

    expect(getStrudelLoopCycles(code)).toBe(8);
    expect(formatPlaybackTime(getStrudelLoopDurationSeconds(code))).toBe('00:11');
  });

  it('is not stretched by the LFOs sprinkled across an ambient arrangement', () => {
    // Three modulators at 4, 6 and 20 cycles. Folding those into the loop takes
    // this from its longest real envelope (the sweep's 16 weighted cycles held
    // 16 cycles each = 256) to 3840, i.e. from 5:53 to 88:16.
    const code = `setcps(0.725)

stack(
  /* @layer drums */
  s("breaks165").lpf(perlin.range(2000, 14000).slow(4)).sometimes(rev).every(16, ply(2)),

  /* @layer hats */
  s("hh*16").every(4, fast(2)).sometimes(slow(2)),

  /* @layer pad */
  note("<[f3,ab3,c4,eb4] [c3,eb3,g3,bb3] [bb2,d3,f3,ab3] [eb3,g3,bb3,d4]>/16")
    .gain(perlin.range(0.2, 0.4).slow(6))
    .lpf(sine.range(350, 3500).slow(20)),

  /* @layer sweep */
  s("noise").gain("<0@6 0.22@2 0@6 0.32@2>/16").lpf("<200 8000 200 10000>/16")
)`;

    expect(getStrudelLoopCycles(code)).toBe(256);
    expect(formatPlaybackTime(getStrudelLoopDurationSeconds(code))).toBe('05:53');
  });

  it('takes an arrangement as the whole form, not as one of its sections', () => {
    // What the 360 cover is built on: sections played in order, and a
    // sub-arrangement inside one voice. Read as alternations it came out 32
    // cycles — its opening section — which both halved the read-out and
    // squeezed a seek into the first two minutes of a two-and-a-half.
    const code = `let lead = arrange(
  [3, "<[e3 c4] [e3 f3]>*4"],
  [1, "<[g3 b3] [g3 a3]>*4"],
).note();

arrange(
  [32, lead],
  [8, lead],
  [8, lead],
  [4, lead],
  [4, lead],
  [8, lead],
  [8, lead],
  [4, lead],
).cpm(30)`;

    expect(getStrudelLoopCycles(code)).toBe(76);
    expect(formatPlaybackTime(getStrudelLoopDurationSeconds(code))).toBe('02:32');
  });

  it('leaves code without an arrangement to the layer scan', () => {
    expect(getStrudelLoopCycles('s("bd*4")')).toBe(1);
    // `arrange` named in a comment is not an arrangement.
    expect(getStrudelLoopCycles('// arrange([8, x])\ns("bd*4")')).toBe(1);
  });

  it('formats playback time as zero-padded minutes and seconds', () => {
    expect(formatPlaybackTime(0)).toBe('00:00');
    expect(formatPlaybackTime(96.9)).toBe('01:36');
  });
});

describe('getPlaybackTimeline', () => {
  const playingCode = 'setcps(0.5)\ns("bd sd").mask("<1 0>/16")';
  const editedCode = 'setcps(0.5)\ns("bd sd hh").mask("<1 0>/8")';

  it('uses the inherited scheduler rate only without an explicit setter', () => {
    expect(getPlaybackTimeline('s("~").slow(5)', '', false, false, 0.4).durationSeconds).toBe(12.5);
    expect(getPlaybackTimeline(playingCode, '', false, false, 0.4).durationSeconds).toBe(64);
    expect(formatPlaybackTime(58.999999999999986)).toBe('00:59');
    expect(formatPlaybackTime(58.9999)).toBe('00:58');
  });

  it('reads activeCode while a piece sounds or is paused mid-piece', () => {
    for (const isPlaying of [true, false]) {
      const timeline = getPlaybackTimeline(editedCode, playingCode, isPlaying, isPlaying ? false : true);
      expect(timeline.code).toBe(playingCode);
      expect(timeline.loopCycles).toBe(32);
      expect(timeline.durationSeconds).toBe(64);
      expect(timeline.estimatedCps).toBe(0.5);
    }
  });

  it('reads the editor buffer while nothing is sounding', () => {
    const timeline = getPlaybackTimeline(editedCode, playingCode, false, false);
    expect(timeline.code).toBe(editedCode);
    expect(timeline.loopCycles).toBe(16);
    expect(timeline.estimatedCps).toBe(0.5);
  });

  it('reports no usable range for empty code instead of an unbounded timeline', () => {
    for (const code of ['', '   ']) {
      const timeline = getPlaybackTimeline(code, '', false, false);
      expect(timeline.loopCycles).toBe(0);
      expect(timeline.durationSeconds).toBe(0);
      expect(timeline.estimatedCps).toBeNull();
    }
  });
});

describe('projectPlaybackCycle', () => {
  it('keeps the sixth second on the 80-second player boundary', () => {
    const { displayNow } = projectPlaybackCycle(0.075 * 32, 32, false);
    expect(formatPlaybackTime(displayNow / 32 * 80)).toBe('00:06');
  });

  const L = 16;

  it('maps absolute positions onto the finite range per the contract table', () => {
    for (const [absolute, expected] of [[15.9, 15.9], [16, 0], [16.1, 0.1], [35, 3]] as const) {
      expect(projectPlaybackCycle(absolute, L, true).displayNow).toBeCloseTo(expected, 10);
    }
  });

  it('reports each pass\u2019s absolute start as the loop offset', () => {
    expect(projectPlaybackCycle(35, L, true).loopOffset).toBe(32);
    expect(projectPlaybackCycle(15.9, L, true).loopOffset).toBe(0);
  });

  it('keeps a non-playing transport exactly on the loop end as the endpoint', () => {
    expect(projectPlaybackCycle(16, L, false)).toEqual({ displayNow: 16, loopOffset: 0 });
    // Paused at 2L is the start of the next pass, not the endpoint.
    expect(projectPlaybackCycle(32, L, false).displayNow).toBe(0);
  });

  it('clamps invalid or negative positions to the origin', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -3]) {
      expect(projectPlaybackCycle(value, L, true)).toEqual({ displayNow: 0, loopOffset: 0 });
    }
    expect(projectPlaybackCycle(5, 0, true)).toEqual({ displayNow: 0, loopOffset: 0 });
  });
});
