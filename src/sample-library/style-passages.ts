// Representative passages for auditioning a style's instrumentation.
//
// Each passage is a short piece that sounds like the style and gives every
// instrument named in the style card's 配器 section a part of its own. On the
// sample library's style page a person swaps the sound behind each part, hears
// the result in context, and marks the variants that fit as that style's sound
// for that instrument (written to genres.json). Pitched parts are ABC voices,
// translated note for note like writeScore; unpitched parts are Strudel patterns
// in which `{s}` stands for the chosen sound.

import { translateAbc } from '../agent/abc-score';

export interface PassageRole {
  /** Voice id in the score, and the layer name in the played code. */
  id: string;
  /** The instrument as the style card names it; it becomes the annotation's role. */
  instrument: string;
  /** Sample names to audition for this instrument, best guesses first. */
  candidates: string[];
  /** The sound the passage starts with, as `name:index`. */
  initial: string;
  /** A pitched part: the voice's ABC attributes (everything after `sound=`) and its notes. */
  score?: { attributes: string; body: string };
  /** An unpitched part: a Strudel pattern for one stack member, with `{s}` for the sound. */
  pattern?: string;
}

export interface StylePassage {
  style: string;
  title: string;
  /** What the passage shows, for the person auditioning. */
  notes: string;
  bpm: number;
  /** ABC headers (T/M/L/Q/K) shared by the pitched parts; the meter is 4/4. */
  header: string;
  roles: PassageRole[];
}

const muted = (low: string, high: string) => `.${low} z .${high} .${low} z .${high} .${low} .${high}`;
const comp = (chord: string) => `z2 ${chord}2 z1 ${chord}3`;

const CITY_POP: StylePassage = {
  style: 'city-pop',
  title: '霓虹丸サ · 8 小节',
  notes: 'C 大调丸サ进行 Fmaj7–E7–Am7–Gm7 C7 走两遍，第 8 小节停在 F/G。萨克斯唱 hook，电钢打切分七和弦，闷音吉他十六分，贝斯往前赶，铺底和铜管只在乐句末出现；鼓是 16-beat，第 8 小节军鼓过门。',
  bpm: 108,
  header: 'T:霓虹丸サ\nM:4/4\nL:1/16\nQ:1/4=108\nK:C',
  roles: [
    {
      id: 'LEAD', instrument: '萨克斯（主奏）',
      candidates: ['gm_alto_sax', 'gm_tenor_sax', 'gm_soprano_sax', 'sax', 'sax_vib', 'saxello'],
      initial: 'gm_alto_sax:0',
      score: {
        attributes: 'gain=0.7 room=0.25 name="萨克斯 hook"',
        body: [
          '!mf! z4 e2 g2 a3 g1 e4 | z2 d2 e2 ^g2 b6 z2 | z1 c\'3 b2 a2 g4 e4 | z2 f2 g2 a2 g3 f1 e4 |',
          'z4 e2 g2 a3 c\'1 e\'4 | z2 d\'2 c\'2 b2 ^g6 z2 | z1 a3 g2 e2 ^f3 a1 c\'4 | z2 a2 g2 e2 d8 |',
        ].join('\n'),
      },
    },
    {
      id: 'EP', instrument: '电钢',
      candidates: ['gm_epiano2', 'gm_epiano1', 'fmpiano', 'piano1', 'gm_piano'],
      initial: 'gm_epiano2:0',
      score: {
        attributes: 'gain=0.55 room=0.2 name="电钢切分七和弦"',
        body: [
          `!mp! ${comp('[EAce]')} ${comp('[EAce]')} | ${comp('[D^GBe]')} ${comp('[D^GBe]')} | ${comp('[GAce]')} ${comp('[GAce]')} | ${comp('[FG_Bd]')} ${comp('[EG_Bc]')} |`,
          `${comp('[EAce]')} ${comp('[EAce]')} | ${comp('[D^GBe]')} ${comp('[D^GBe]')} | ${comp('[GAce]')} ${comp('[^FAce]')} | ${comp('[FAce]')} [FAce]8 |`,
        ].join('\n'),
      },
    },
    {
      id: 'GTR', instrument: '闷音节奏吉他',
      candidates: ['gm_electric_guitar_muted', 'gm_electric_guitar_clean', 'gm_electric_guitar_jazz'],
      initial: 'gm_electric_guitar_muted:0',
      score: {
        attributes: 'gain=0.4 name="闷音十六分"',
        body: [
          `!mp! ${muted('A,', 'C')} ${muted('A,', 'C')} | ${muted('^G,', 'B,')} ${muted('^G,', 'B,')} | ${muted('C', 'E')} ${muted('C', 'E')} | ${muted('_B,', 'D')} ${muted('_B,', 'E')} |`,
          `${muted('A,', 'C')} ${muted('A,', 'C')} | ${muted('^G,', 'B,')} ${muted('^G,', 'B,')} | ${muted('C', 'E')} ${muted('^F,', 'C')} | ${muted('A,', 'D')} ${muted('A,', 'D')} |`,
        ].join('\n'),
      },
    },
    {
      id: 'PAD', instrument: '合成器铺底 / 弦乐 pad',
      candidates: ['gm_pad_warm', 'gm_pad_poly', 'gm_pad_halo', 'gm_synth_strings_1', 'gm_synth_strings_2', 'gm_string_ensemble_1'],
      initial: 'gm_pad_warm:0',
      score: {
        attributes: 'gain=0.3 room=0.4 name="铺底长音"',
        body: [
          '!p! [F,A,CE]16 | [E,^G,B,D]16 | [A,CEG]16 | [G,_B,DF]8 [G,_B,CE]8 |',
          '[F,A,CE]16 | [E,^G,B,D]16 | [A,CEG]8 [^F,A,CD]8 | [G,A,CF]16 |',
        ].join('\n'),
      },
    },
    {
      id: 'BRASS', instrument: '铜管短句',
      candidates: ['gm_brass_section', 'gm_synth_brass_1', 'gm_synth_brass_2', 'gm_trumpet', 'trump'],
      initial: 'gm_brass_section:0',
      score: {
        attributes: 'gain=0.55 room=0.25 name="乐句末铜管齐奏"',
        body: [
          '!f! z16 | z16 | z16 | z10 .[eg_b]2 z1 !>![eg_b]3 |',
          'z16 | z16 | z16 | z6 .[Acf]2 z2 .[Acf]2 !>![Acf]4 |',
        ].join('\n'),
      },
    },
    {
      id: 'BASS', instrument: '电贝斯',
      candidates: ['gm_electric_bass_finger', 'gm_slap_bass_1', 'gm_slap_bass_2', 'gm_electric_bass_pick', 'gm_fretless_bass', 'gm_synth_bass_1'],
      initial: 'gm_electric_bass_finger:0',
      score: {
        attributes: 'gain=0.75 name="往前赶的旋律贝斯"',
        body: [
          '!mf! F,,,3 F,,,1 z2 F,,2 C,,2 F,,2 z1 E,,,3 | E,,,3 E,,,1 z2 E,,2 B,,,2 D,,2 z1 A,,,3 | A,,,3 A,,,1 z2 A,,2 E,,2 G,,2 z1 G,,,3 | G,,,3 G,,,1 D,,2 G,,2 C,,,3 C,,,1 G,,,2 E,,,2 |',
          'F,,,3 F,,,1 z2 F,,2 A,,,2 C,,2 z1 E,,,3 | E,,,3 E,,,1 z2 ^G,,,2 B,,,2 D,,2 z1 A,,,3 | A,,,3 A,,,1 E,,2 A,,2 D,,,3 D,,,1 ^F,,,2 A,,,2 | G,,,4 z2 G,,,2 G,,2 z2 F,,2 D,,2 |',
        ].join('\n'),
      },
    },
    {
      id: 'KICK', instrument: '底鼓',
      candidates: ['LinnDrum_bd', 'LinnLM2_bd', 'OberheimDMX_bd', 'YamahaRM50_bd', 'RolandTR909_bd', 'EmuSP12_bd', 'AkaiMPC60_bd'],
      initial: 'LinnDrum_bd:0',
      pattern: 's("{s}").struct("x ~ ~ ~ ~ ~ x ~ x ~ ~ ~ ~ ~ ~ ~").gain(0.95)',
    },
    {
      id: 'SNARE', instrument: '军鼓',
      candidates: ['LinnDrum_sd', 'LinnLM2_sd', 'OberheimDMX_sd', 'YamahaRM50_sd', 'SimmonsSDS5_sd', 'RolandTR909_sd', 'EmuSP12_sd'],
      initial: 'LinnDrum_sd:0',
      pattern: 's("<[~ {s} ~ {s}]!7 [~ {s} ~ [{s} {s} {s} {s}]]>").gain(0.8).room(0.3)',
    },
    {
      id: 'HAT', instrument: '闭镲',
      candidates: ['LinnDrum_hh', 'LinnLM2_hh', 'OberheimDMX_hh', 'YamahaRM50_hh', 'linnhats', 'RolandTR909_hh'],
      initial: 'LinnDrum_hh:0',
      pattern: 's("{s}").struct("[x x x x]!3 [x x ~ x]").velocity("[0.9 0.55]*8").gain(0.45)',
    },
    {
      id: 'OPENHAT', instrument: '开镲',
      candidates: ['LinnDrum_oh', 'LinnLM2_oh', 'OberheimDMX_oh', 'YamahaRM50_oh', 'RolandTR909_oh'],
      initial: 'LinnDrum_oh:0',
      pattern: 's("{s}").struct("~ ~ ~ [~ ~ x ~]").gain(0.4)',
    },
    {
      id: 'PERC', instrument: '沙锤 / 铃鼓',
      candidates: ['tambourine', 'tambourine2', 'LinnDrum_tb', 'shaker_small', 'LinnDrum_sh'],
      initial: 'tambourine:0',
      pattern: 's("{s}").struct("~ x ~ x").gain(0.35)',
    },
  ],
};

export const STYLE_PASSAGES: readonly StylePassage[] = [CITY_POP];

const indent = (code: string) => code.split('\n').map(line => (line ? `  ${line}` : line)).join('\n');

/** The passage as playable Strudel code, with each role's chosen sound and the muted roles left out. */
export function passageCode(passage: StylePassage, sounds: Readonly<Record<string, string>>, muted: ReadonlySet<string>): string {
  const playing = passage.roles.filter(role => !muted.has(role.id));
  const scored = playing.filter(role => role.score);
  const tracks = scored.length ? translateAbc([
    passage.header,
    ...scored.map(role => `V:${role.id} sound=${sounds[role.id] ?? role.initial} ${role.score!.attributes}\n${role.score!.body}`),
  ].join('\n')).tracks.map(track => track.code) : [];
  const patterns = playing.filter(role => role.pattern).map(role =>
    `/* @layer ${role.id} */\n${role.pattern!.replaceAll('{s}', sounds[role.id] ?? role.initial)}`);
  const layers = [...tracks, ...patterns];
  return [
    `// ${passage.title} | BPM: ${passage.bpm}`,
    `setcpm(${passage.bpm / 4})`,
    '',
    layers.length ? `stack(\n${layers.map(indent).join(',\n\n')}\n)` : 'silence',
  ].join('\n');
}

/** Reloads the style page once picks are saved; an object so tests can stand in for the reload. */
export const stylePage = { reload: () => window.location.reload() };
