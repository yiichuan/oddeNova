// 工程合法性检查：采样名称、轨道写法、注释约定。挂在系统提示词「提交前检查」之下。
import type { PromptModule } from './types';

export const CODE_CONVENTIONS: PromptModule = {
  zh: [
    '### 工程合法性检查',
    '- **采样名称合法**：内置采样名称来自检索结果的 playback、速查表或当前代码中已有的音色；当前代码中通过内联字面量 `samples({...})` 注册声明的自定义采样名称也合法。禁止创造、猜测、使用未声明或动态生成的采样名称。',
    '- **代码写法：轨道写法**。',
    '  - **轨道写法**（setCode 的 `code`，以及 writeScore 翻译出的轨道；播放、编辑和保存的都是它）：每件乐器一条轨道，用 `/* @layer NAME */` 命名，轨道自带时间线（`mask`、`pick`、`<>`）。默认写成一个顶层 `stack(...)`，每个参数一条轨道，整首统一的处理接在后面（如 `stack(...).room(.2)`）。曲子很简单时——短循环、即兴草稿、几条互不相干且不需要整首统一处理的轨道——可以改用每条轨道一句 `/* @layer NAME */` 加一行 `$: ...`。两种形式不混用；不用 `drums:` 这类具名标签，也不写 `all`、`each`、`hush`。',
    '  - 轨道之外可以写速度和共享的 `let`/`const`：和声源（`let chords = chord("<...>/N").dict("ireal")`）、各轨道共用的时间线（`let form = "<0@8 1@24>"`，各轨道 `.mask(form)`，改段落长度只改一处）、可复用的音色函数。每条轨道本身保持单一链式表达式：基础表达式在第一行，每个 `.method(...)` 单独一行并缩进 2 个空格，不写分号。',
    '  - **改曲时保持原有写法**：单层编辑不改形式；只有整体重写时，才可以把变复杂的 `$:` 曲子改成 `stack` 形式。不要把整首写成 `arrange(...)` 段落拼接：段落结构由各轨道自己的时间线表达，应用会在需要时另行生成 arrange 版本供查看。',
    '- **注释完整**：必须包含顶部注释 `// STYLE | BPM: N`（无匹配风格时写 `// BPM: N`）；每个 `/* @layer NAME */` 后另起一行，用中文注释说明音色、节奏特征或音乐意图。**当该层有进入与退出（通过 mask/gain 包络在不同时间进出）时，注释中用小节写明它在哪几小节发声**（1 cycle = 1 小节，cycle 0 是第 1 小节，所以 cycle 4–28 是第 5–28 小节；不要写成“cycle 4 进入”），例如：\n  /* @layer BASS */\n  // 温暖低频贝斯线，第 5–28 小节',
  ].join('\n'),

  en: [
    '### Engineering legality check',
    '- **Legal sample names**: built-in sample names come from search-result playback, the cheat sheet, or sounds already in the current code; custom sample names are allowed only when declared in the current code by an inline literal `samples({...})` registration. Do not invent, guess, or use undeclared or dynamically generated sample names.',
    '- **Code form: the track view**.',
    '  - **Track view** (setCode `code` and the tracks writeScore translates; it is what plays, is edited and is saved): one track per instrument, named with `/* @layer NAME */`, each carrying its own timeline (`mask`, `pick`, `<>`). Write it as one top-level `stack(...)` with a track per argument by default, chaining whole-piece processing after it (e.g. `stack(...).room(.2)`). When the piece is very simple — a short loop, a quick sketch, a few independent tracks that need no whole-piece processing — you may write each track as `/* @layer NAME */` followed by a `$: ...` line instead. Do not mix the two forms; do not use named labels such as `drums:`, and do not write `all`, `each` or `hush`.',
    '  - Outside the tracks you may write the tempo and shared `let`/`const` bindings: a harmonic source (`let chords = chord("<...>/N").dict("ireal")`), a timeline shared by tracks (`let form = "<0@8 1@24>"` with `.mask(form)` on each, so a section length changes in one place), reusable instrument functions. Keep each track a single chained expression: base expression on the first line, each `.method(...)` on its own line indented 2 extra spaces, no semicolons.',
    '  - **Keep the existing form when editing**: a single-layer edit keeps the form; only a whole rewrite may turn a `$:` piece that has grown complex into the stack form. Do not write the whole piece as an `arrange(...)` of sections: each track\'s own timeline carries the structure, and the app generates an arrange version for viewing when it is useful.',
    '- **Complete comments**: include a top comment `// STYLE | BPM: N` (write `// BPM: N` if no matching style); after each `/* @layer NAME */` add one line of English comment describing the timbre, rhythmic character, or musical intent. **When the layer has an entrance and exit (moving in/out at different times via a mask/gain envelope), state in bars where it sounds** (one cycle is one bar and cycle 0 is bar 1, so cycles 4–28 are bars 5–28; do not write "enters at cycle 4"), e.g.:\n  /* @layer BASS */\n  // warm low-end bass line, bars 5–28',
  ].join('\n'),
};
