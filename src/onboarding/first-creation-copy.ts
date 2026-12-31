/**
 * The words of the `first-creation-v1` practice, as [zh, en] pairs, laid out
 * the way a real turn reports itself: what the reader sends, Router's opening
 * plan, the ideation, the steps of the arrangement, the closing tool steps,
 * and the reply the new version lands under. The scripts themselves are in
 * `onboarding/first-creation-v1/`.
 */

export type Pair = readonly [string, string];

/** A tool the turn finishes with; `action` picks the row's icon as a real one would. */
export interface CompletionCopy {
  action: 'writeScore' | 'setCode' | 'editCode' | 'validate' | 'commit';
  title: Pair;
  detail: Pair;
}

export interface OperationCopy {
  title: Pair;
  detail: Pair;
  summary: Pair;
}

export interface TurnCopy {
  instruction: Pair;
  plan: Pair;
  strategy: { detail: Pair; summary: Pair; seconds: number };
  operations: readonly OperationCopy[];
  completion: readonly CompletionCopy[];
  reply: Pair;
}

const validate: CompletionCopy = {
  action: 'validate',
  title: ['校验草稿', 'Check the draft'],
  detail: ['Strudel 语法通过，试运行没有报错。', 'The Strudel syntax passed and a silent dry run raised no errors.'],
};

const commit: CompletionCopy = {
  action: 'commit',
  title: ['提交编曲', 'Commit the arrangement'],
  detail: ['草稿已提交为新版本。', 'The draft was committed as a new version.'],
};

export const TURN_COPY: readonly TurnCopy[] = [
  {
    instruction: ['一段简单的节奏', 'A simple beat'],
    plan: [
      '先写一段简单的鼓组：底鼓、军鼓、踩镲三层，速度放在 108 BPM，听起来松弛一点。',
      "I'll start with a simple kit: kick, snare and hats, at a relaxed 108 BPM.",
    ],
    strategy: {
      detail: [
        '速度 108 BPM，4/4，四小节一个循环。底鼓落在每小节第一拍，第二拍后半和第三拍各补一下，带一点向前的推动；军鼓守在第二、四拍；踩镲走八分音符，反拍轻、略晚于网格，让整体更松。第 4 小节末尾留一下军鼓鬼音，把循环接回开头。',
        '108 BPM in 4/4, a four-bar loop. The kick lands on beat one of every bar and answers on the back half of two and on three, for a little forward push; the snare holds two and four; the hats run in eighths, light on the offbeats and a touch behind the grid, to loosen it up. A ghost snare at the end of bar 4 leads the loop back to the top.',
      ],
      summary: [
        '108 BPM 的四小节鼓组：底鼓带一点切分，军鼓守二四拍，踩镲放松。',
        'A four-bar kit at 108 BPM: a slightly syncopated kick, snare on two and four, relaxed hats.',
      ],
      seconds: 4,
    },
    operations: [
      {
        title: ['写下底鼓', 'Write the kick'],
        detail: [
          '每小节第一拍落地，第二拍后半和第三拍各补一下。',
          'Beat one of every bar, with answers on the back half of two and on three.',
        ],
        summary: ['底鼓带一点切分的推动', 'A kick with a little syncopated push'],
      },
      {
        title: ['写下军鼓', 'Write the snare'],
        detail: [
          '落在第二、四拍，第 4 小节最后一个十六分加一下鬼音。',
          'On beats two and four, with a ghost note on the last sixteenth of bar 4.',
        ],
        summary: ['军鼓守住第二、四拍', 'The snare holds two and four'],
      },
      {
        title: ['写下踩镲', 'Write the hats'],
        detail: [
          '八分音符，正拍实、反拍轻，整体晚 10 毫秒，听起来更松。',
          'Eighth notes, firm on the beat and light off it, 10 ms late overall so it sits back.',
        ],
        summary: ['踩镲轻一点、稍微靠后', 'Hats a little lighter and laid back'],
      },
    ],
    completion: [
      {
        action: 'writeScore',
        title: ['写入鼓谱', 'Write the drum grid'],
        detail: ['三层鼓谱已翻译成轨道，四小节约 9 秒。', 'The three-part drum grid became tracks: four bars, about 9 seconds.'],
      },
      validate,
      commit,
    ],
    reply: [
      '写好了一段 108 BPM 的松弛鼓组：{底鼓@KICK}带一点切分，{军鼓@SNARE}守在第二、四拍，{踩镲@HAT}的反拍放轻、稍微靠后。四小节一个循环，第 4 小节末尾一下鬼音把它接回开头。',
      'Here is a relaxed kit at 108 BPM: the {kick@KICK} has a little syncopation, the {snare@SNARE} holds two and four, and the {hats@HAT} sit light and slightly behind on the offbeats. It loops every four bars, and a ghost note at the end of bar 4 leads it back to the top.',
    ],
  },
  {
    instruction: ['钢琴写一段旋律，加上去', 'Write a piano melody and add it on top'],
    plan: [
      '鼓组保持不动，在上面加一句 A 小调的钢琴旋律。',
      "The drums stay as they are; I'll add an A-minor piano melody on top.",
    ],
    strategy: {
      detail: [
        '用 A 小调，顺着 Am–F–C–G 的走向写一句四小节的旋律。第 1 小节从 E 向上走到 A、C，再回落，作为主题；第 3 小节把同一个形状移高一级重复；最后一小节停在五度 E 上，留一点没说完的感觉，循环回去时正好接上。音域放在 E4–E5，避开鼓的频段。',
        'A four-bar phrase in A minor, following Am–F–C–G. Bar 1 climbs from E to A and C and falls back: that is the theme. Bar 3 repeats the same shape a step higher, and the last bar rests on the fifth, E, a little unfinished so the loop picks it up again. The range stays within E4–E5, clear of the drums.',
      ],
      summary: [
        '一句四小节的 A 小调旋律，主题在第 3 小节移高重复，停在五度上。',
        'A four-bar A-minor phrase: the theme returns a step higher in bar 3 and rests on the fifth.',
      ],
      seconds: 5,
    },
    operations: [
      {
        title: ['写下钢琴主题', 'Write the piano theme'],
        detail: [
          '第 1 小节 E–A–C–B–A，先上行再回落；第 2 小节在 F 和弦上落到 A。',
          'Bar 1 goes E–A–C–B–A, up and back down; bar 2 settles on A over the F chord.',
        ],
        summary: ['钢琴主题先上行再回落', 'The piano theme rises and falls back'],
      },
      {
        title: ['让主题再出现一次', 'Bring the theme back'],
        detail: [
          '第 3 小节把同一个形状移高到 G–C–E–D–C，第 4 小节停在 E 上。',
          'Bar 3 moves the same shape up to G–C–E–D–C, and bar 4 rests on E.',
        ],
        summary: ['主题移高重复，停在五度 E', 'The theme returns higher and rests on E'],
      },
    ],
    completion: [
      {
        action: 'writeScore',
        title: ['写入钢琴谱', 'Write the piano part'],
        detail: ['钢琴声部已翻译成轨道，三层鼓组没有改动。', 'The piano part became a track; the three drum layers are unchanged.'],
      },
      validate,
      commit,
    ],
    reply: [
      '加了一句 A 小调的{钢琴@PIANO}旋律：第 1 小节先上行再回落，第 3 小节把同一个形状移高重复，最后停在五度 {E4@PIANO} 上，循环回去时自然接上。原来的鼓组一行没动。',
      'I added an A-minor {piano@PIANO} phrase: bar 1 rises and falls back, bar 3 repeats the shape a step higher, and it rests on the fifth, {E4@PIANO}, so the loop flows straight back in. The drums are untouched.',
    ],
  },
  {
    instruction: ['添加一些背景渲染', 'Add some background atmosphere'],
    plan: [
      '在鼓和钢琴下面铺两层背景：一层和声垫，一层很轻的底噪。',
      "I'll lay two background layers under the drums and piano: a pad and a very quiet hiss.",
    ],
    strategy: {
      detail: [
        '背景要撑开空间，又不能抢旋律。和声垫用暖色的合成器，每小节一个和弦，Am7–Fmaj7–C–G6，和旋律的走向对上，音区放在中低音，滤掉高频；再加一层很轻的粉红噪声当黑胶底噪，只留中高频，音量压到几乎听不出来。钢琴补一点延迟，让句尾往后散开。',
        'The background should open up the space without crowding the melody. The pad is a warm synth, one chord a bar, Am7–Fmaj7–C–G6, matching where the melody goes, kept in the low mids with the highs filtered off. Under it, a very quiet pink noise stands in for vinyl surface noise, mids and highs only, barely audible. The piano gets a little delay so its phrase endings trail off.',
      ],
      summary: [
        'Am7–Fmaj7–C–G6 的暖色和声垫，加一层很轻的底噪；钢琴多一点延迟。',
        'A warm Am7–Fmaj7–C–G6 pad and a faint hiss; a little delay on the piano.',
      ],
      seconds: 5,
    },
    operations: [
      {
        title: ['铺和声垫', 'Lay down the pad'],
        detail: [
          '暖色合成器，每小节一个和弦，滤波收在 1800 Hz，放在偏右的位置。',
          'A warm synth, one chord a bar, filtered at 1800 Hz and placed a little to the right.',
        ],
        summary: ['暖色和声垫，每小节一个和弦', 'A warm pad, one chord a bar'],
      },
      {
        title: ['加一层底噪', 'Add a layer of hiss'],
        detail: [
          '粉红噪声只留 1400–7000 Hz，音量 0.04，铺在最后面。',
          'Pink noise kept to 1400–7000 Hz at a gain of 0.04, at the very back.',
        ],
        summary: ['很轻的黑胶底噪铺在最后面', 'A faint vinyl hiss at the very back'],
      },
      {
        title: ['给钢琴加延迟', 'Add delay to the piano'],
        detail: ['延迟 0.18，让句尾往后散开。', 'A delay of 0.18, so the phrase endings trail off.'],
        summary: ['钢琴句尾往后散开', 'The piano phrases trail off'],
      },
    ],
    completion: [
      {
        action: 'writeScore',
        title: ['写入和声垫与钢琴', 'Write the pad and piano'],
        detail: ['和声垫加入，钢琴补上延迟，鼓组没有改动。', 'The pad joined and the piano got its delay; the drums are unchanged.'],
      },
      {
        action: 'setCode',
        title: ['写入底噪', 'Write the hiss'],
        detail: ['底噪作为一条独立轨道加入。', 'The hiss joined as a track of its own.'],
      },
      validate,
      commit,
    ],
    reply: [
      '在下面铺了两层背景：一层暖色的{和声垫@PAD}，每小节一个和弦（Am7–Fmaj7–C–G6），和旋律的走向对上；一层很轻的{黑胶底噪@TEXTURE}铺在最后面。{钢琴@PIANO}也加了一点延迟，句尾会往后散开。',
      'I laid two layers underneath: a warm {pad@PAD}, one chord a bar (Am7–Fmaj7–C–G6), following the melody, and a very quiet {vinyl hiss@TEXTURE} at the very back. The {piano@PIANO} also got a little delay, so its phrase endings trail off.',
    ],
  },
  {
    instruction: ['扩展成一段 30 秒的曲子', 'Extend it into a 30-second piece'],
    plan: [
      '把现在的循环铺成约 30 秒的完整结构：引子、主题、中段、再现、尾声。',
      "I'll turn the loop into a full ~30-second piece: intro, theme, breakdown, return and outro.",
    ],
    strategy: {
      detail: [
        '108 BPM 下 14 小节约 31 秒。分成五段：第 1–4 小节引子，只有和声垫、钢琴和底噪，钢琴先用长音暗示主题，踩镲从第 3 小节进来；第 5–8 小节主题，鼓组完整进入，钢琴奏出完整旋律；第 9–10 小节中段，底鼓和军鼓撤出，和声走到 F–G 制造悬念，第 10 小节末尾一串军鼓把音乐推回来；第 11–12 小节再现，主题抬高；第 13–14 小节尾声，鼓全部撤出，钢琴落回 A，底噪慢慢淡出。',
        'At 108 BPM, 14 bars is about 31 seconds, in five sections. Bars 1–4 are the intro: pad, piano and hiss only, the piano hinting at the theme in long notes, the hats coming in at bar 3. Bars 5–8 are the theme: the full kit enters and the piano plays the whole melody. Bars 9–10 are the breakdown: kick and snare drop out and the harmony moves to F–G for suspense, until a snare run at the end of bar 10 pushes back in. Bars 11–12 bring the theme back higher. Bars 13–14 are the outro: the drums leave, the piano lands on A and the hiss fades.',
      ],
      summary: [
        '14 小节约 31 秒：引子、主题、中段留白、再现、安静的尾声。',
        '14 bars, about 31 seconds: intro, theme, a breather, the return and a quiet outro.',
      ],
      seconds: 6,
    },
    operations: [
      {
        title: ['安排引子', 'Shape the intro'],
        detail: [
          '第 1–4 小节只有和声垫、钢琴和底噪，踩镲第 3 小节先进来。',
          'Bars 1–4 have only the pad, piano and hiss; the hats come in first, at bar 3.',
        ],
        summary: ['和声垫与钢琴先出来', 'Pad and piano come first'],
      },
      {
        title: ['让鼓组完整进入', 'Bring in the full kit'],
        detail: [
          '第 5–8 小节底鼓和军鼓进来，钢琴奏出完整主题。',
          'In bars 5–8 the kick and snare come in and the piano plays the whole theme.',
        ],
        summary: ['鼓组在主题处完整进入', 'The full kit enters with the theme'],
      },
      {
        title: ['中段留白', 'Leave room in the middle'],
        detail: [
          '第 9–10 小节撤掉底鼓和军鼓，踩镲只留四分，和声走到 F–G；第 10 小节最后一拍加一串军鼓过门。',
          'Bars 9–10 drop the kick and snare, cut the hats to quarters and move the harmony to F–G; a snare fill on the last beat of bar 10.',
        ],
        summary: ['中段抽空，一串过门推回来', 'A breather, then a fill pushes back in'],
      },
      {
        title: ['再现与收尾', 'Return and close'],
        detail: [
          '第 11 小节把主题抬高，第 13–14 小节鼓全部撤出，钢琴落回 A，底噪淡出。',
          'Bar 11 lifts the theme; in bars 13–14 the drums leave, the piano lands on A and the hiss fades.',
        ],
        summary: ['主题抬高再现，安静地收尾', 'The theme returns higher and it ends quietly'],
      },
    ],
    completion: [
      {
        action: 'writeScore',
        title: ['写入完整谱子', 'Write the full score'],
        detail: ['五个声部按 14 小节重写，约 31 秒。', 'Five parts rewritten over 14 bars, about 31 seconds.'],
      },
      {
        action: 'editCode',
        title: ['调整底噪', 'Adjust the hiss'],
        detail: ['底噪在最后两小节逐渐变弱。', 'The hiss fades over the last two bars.'],
      },
      validate,
      commit,
    ],
    reply: [
      '铺成了一段约 31 秒的小曲：先是{和声垫@PAD}和{钢琴@PIANO}的引子，第 5 小节鼓组完整进来；中段撤掉{底鼓@KICK}和{军鼓@SNARE}留一口气，一串{军鼓过门@FILL}把音乐推回来，主题抬高再现；最后鼓全部撤出，钢琴落回 {A4@PIANO}，{底噪@TEXTURE}慢慢淡出。',
      "It's now a ~31-second piece: an intro of {pad@PAD} and {piano@PIANO}, the full kit arriving at bar 5, a breather in the middle without {kick@KICK} and {snare@SNARE}, a {snare fill@FILL} that pushes back in as the theme returns higher, and an ending where the drums leave, the piano lands on {A4@PIANO} and the {hiss@TEXTURE} fades away.",
    ],
  },
];
