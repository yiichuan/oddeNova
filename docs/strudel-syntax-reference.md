# Strudel 全量语法参考（oddeNova 运行时版）

本文件是 oddeNova 中 Strudel 语法的完整参考，供编写和审查 agent 提示词、重写 Codex skill、排查生成代码问题时查阅。它不是提示词本身：提示词只应从这里挑出 agent 真正需要的部分。

## 依据与核对方式

- **来源**：Strudel 官方仓库 <https://codeberg.org/uzu/strudel>，`main` 分支提交 `b3d9eab`（2026-11-27）中 `packages/*` 的 JSDoc 与 `website/src/pages/learn/*.mdx`。
- **本项目实际运行的版本**：`@strudel/core`、`mini`、`tonal`、`transpiler`、`draw` 为 1.2.6，`@strudel/webaudio`、`codemirror` 和 `superdough` 为 1.3.0。evalScope 加载的模块是 core、codemirror、draw、mini、tonal、webaudio（见 `src/services/strudel.ts` 的 `prebake`）。
- **核对方法**：
  - 把仓库里 471 个有文档的函数，逐个与已安装运行时的全局导出、`Pattern.prototype` 方法比对。
  - 文中所有示例都在 vitest 里用真实的 transpiler + mini 解析器求值，并查询前几个 cycle 的事件。
  - 音效参数另外核对了 `superdough` 的打包产物是否真的读取该参数。
- **图例**：⚠️ 是容易写错、或者写错也不报错的坑；🚫 是不可用，或在本项目里不该用的写法。

---

## 1. 本项目对代码形态的约束

这些约束来自项目本身（parser、validate、播放器），不是 Strudel 的要求。它们优先于下文的一切写法。

- **整体形态**：第一行是 `setcps(N)`（也可以写 `setcpm(N)`，parser 会按 N/60 换算），之后是一个 `stack(...)`。每个参数是一个音层，前面放 `/* @layer NAME */` 标记。parser 靠这个结构做单层编辑（`src/agent/parser.ts`）。
- **语句限制**：不写分号、`var`、`const`。唯一的例外是可以在 `stack(...)` 前单独一行写 `let chords = chord("...").dict("ireal")`。
- **不支持的顶层写法**：🚫 `$:` 标签语句、`_$:` 静音、`all(...)`、`each(...)`、`hush()`。它们会绕过 `stack` 结构。
- **音色名称**：`s()` / `sound()` 里的名称必须是：
  - 内置合成器（`sawtooth sine square triangle` 及别名 `saw sin sqr tri`，`supersaw sbd pulse bytebeat`，噪声 `white pink brown crackle`），
  - 已注册的采样库名（由 `searchSamples` 返回），
  - 或者当前代码里用字面量 `samples({...})` 声明过的名称。
  - 🚫 `user`、`one`、`z_*`（ZZFX）、`wt_*`（波表）在 Strudel 里存在，但不在 `BUILTIN_SYNTHS` 白名单里，validate 会拒绝。
- **可视化函数**：🚫 `punchcard`、`pianoroll`、`spiral`、`scope`、`pitchwheel`、`spectrum`、`print`、`color` 由应用自己管理可视化，不要写进音乐代码。
- **外部 I/O**：🚫 `midi()`、`osc()`、`mqtt`、`csound`、Hydra（`H`）、`mousex`、`keyDown`、`whenKey`、`onSchedule`、`onTriggerTime` 与浏览器音乐生成无关。

---

## 2. 核心概念

| 概念 | 说明 |
| --- | --- |
| cycle（周期） | Strudel 的基本时间单位。一个 mini-notation 字符串默认把所有步平分到 1 个 cycle 里，加步数不会变长，只会变密。 |
| cps | 每秒 cycle 数。`setcps(0.5)` 即 1 cycle = 2 秒。按 4/4 拍、1 cycle = 1 小节计算，`cps = BPM / 240`（120 BPM → `setcps(0.5)`）。 |
| 事件（hap） | 有起止时间和值（如 `{ note: "c3", s: "piano" }`）的一次发声。 |
| 模式（pattern） | 可按任意时间段查询事件的函数。字符串、数字、数组在需要模式的地方会自动转换。 |
| 控制模式 | `note()`、`s()`、`gain()` 等生成带键名的对象事件；链式调用（`.s()`、`.lpf()`）把参数合并进同一事件。 |
| 结构来自左边 | 默认的组合规则：`a.method(b)` 保留 `a` 的事件节奏，`b` 只在每个事件开始时提供取值。`note("c e g").gain("0.5 1")` 仍是 3 个音。 |
| 双引号 / 反引号 | 解析为 mini-notation；单引号是普通字符串，不解析。 |
| 函数与方法 | 绝大多数函数同时有两种形式：`fast(2, pat)` 与 `pat.fast(2)`。回调里可写 `fast(2)` 这种柯里化形式，或 `x => x.fast(2)`。 |
| 信号 | `sine`、`saw`、`rand`、`perlin` 等是连续值，没有自己的节奏。⚠️ 它们**只在事件开始时被采样一次**：每 cycle 一个音时，`.lpf(sine.range(...))` 每 cycle 才变一次。要连续扫频，可以先 `.segment(16)` 增加事件，或改用会连续变化的参数（见 §8.10）。 |

---

## 3. Mini-notation（字符串内语法）

| 符号 | 含义 | 示例 |
| --- | --- | --- |
| 空格 | 依次排列，平分当前时长 | `note("c e g b")` |
| `[ ]` | 子序列，占外层一步 | `note("e5 [b4 c5] d5")` |
| `.` | 不写括号的分组（以 ` . ` 分隔各组） | `s("bd . hh hh . sd")` |
| `< >` | 轮换：每 cycle 取一项 | `note("<c e g>")` |
| `*N` | 加速重复 N 次（可为小数或模式） | `s("hh*8")`、`s("bd*<2 3>")`、`s("bd*2.5")` |
| `/N` | 减速，跨 N 个 cycle | `note("[c e g b]/2")` |
| `,` | 并行（和弦或多声部） | `note("[c3,e3,g3]")`、`s("bd*2, hh*8")` |
| `~` 或 `-` | 休止 | `s("bd ~ sd -")` |
| `@N` | 权重：占 N 份时长 | `note("c@3 e")` |
| `_` | 延长上一步（等价于加权重） | `note("c _ e g")` |
| `!N` / `!` | 原样复制，不加速 | `s("<bd sd>!2 hh")` |
| `?` / `?p` | 以 50% 或 p 的概率丢弃 | `s("bd? sd?0.3")` |
| `(k,n,r)` | 欧几里得节奏：n 步里放 k 拍，旋转 r；三个参数都可以是模式 | `s("bd(3,8,2)")`、`s("bd(<3 5>,8,<0 2>)")` |
| `{ }` | 多拍子（polymeter）：各层按步对齐 | `note("{c d e, g a}")` |
| `{ }%N` | 多拍子，每 cycle 走 N 步 | `note("{c d e}%4")` |
| `a .. b` | 整数范围 | `n("0 .. 7")` |
| `:` | 给一个值附加参数：采样名附编号，或多参数控制 | `s("bd:3")`、`.lpf("800:8")` |
| 随机选择 `a \| b` | 每 cycle 随机取 `\|` 分隔的一项 | `note("c e \| g a")`、`note("<[c\|e] g>")` |

已在解析器上验证过的限制：

- ⚠️ `|` 不能直接放在 `< >` 的顶层：`"<c e | g a>"` 和 `"<[c e] | [g a]>"` 会解析失败。放在 `[ ]` 里是可以的，例如 `"<[c|e] g>"`。
- ⚠️ `_` 不能出现在 `[` 之后或 `,` 之后的开头位置：`"[_ c] e"`、`"c, _ e"` 会报错。`"c _ e"` 这种中间位置合法，数值模式里也可以用（`gain("0.5 _ 1")`）。为了统一和可读，建议用 `@N`。
- ⚠️ `;` 不是 mini-notation 语法：`"<c3 e3; g3 b3>"` 会报错，应写 `"<[c3,e3] [g3,b3]>"`。
- `<a b>` 等价于 `[a b]/2`；`<a b c>*8` 表示每 cycle 依次取 8 次。
- 嵌套轮换 `<a <b c>>`：内层只在轮到时才前进，总周期是各层长度的最小公倍数。
- 时间窗口的计算：
  - `<v1 … vk>` 共 k 个 cycle；`/N` 会把**每一步**拉长到 N 个 cycle，总长 k×N。
  - `<0@4 1@24 0@4>` 总长 32 个 cycle，第 4 个 cycle 进入、第 28 个 cycle 退出。
  - `@` 权重和 `/N` 是相乘关系，不要叠用。

---

## 4. 创建模式（工厂函数）

| 函数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `stack(...)` | `polyrhythm` `pr` | 同时播放，各自保持长度 | `stack(s("bd*4"), s("hh*8"))` |
| `seq(...)` | `fastcat` `sequence` | 挤进 1 个 cycle 依次播放 | `seq("c", "e").note()` |
| `cat(...)` | `slowcat` | 每项占 1 个 cycle 依次轮换 | `cat("c", ["e", "g"]).note()` |
| `stepcat([w, pat], ...)` | `timecat` `timeCat` | 按权重拼接进 1 个 cycle | `stepcat([3, "c"], [1, "e"]).note()` |
| `arrange([cycles, pat], ...)` | — | **编曲段落**：按 cycle 数依次排列各段，整体循环 | `arrange([4, s("bd*4")], [8, s("bd*4, hh*8")])` |
| `seqPLoop([start, end, pat], ...)` | — | 按绝对 cycle 区间排列（可重叠），整体循环 | `seqPLoop([0, 4, s("bd*4")], [2, 8, s("hh*8")])` |
| `polymeter(...)` | `pm` | 多拍子（同 `{ , }`） | `polymeter("c d e", "g a").note()` |
| `stackLeft/Right/Center` | — | 按步对齐叠放，短的补休止 | `stackLeft("0 1 2 3", "3 4").n()` |
| `silence` | — | 空模式 | `silence` |
| `gap(n)` | — | n 步的空白（用于按步拼接） | `stepcat([1, "c"], [1, gap(1)]).note()` |
| `run(n)` | — | `0 1 … n-1` | `n(run(8)).scale("C:minor")` |
| `binary(n)` / `binaryN(n, bits)` | — | 数字转 0/1 节奏 | `s("hh").struct(binaryN(55532, 16))` |
| `xfade(a, pos, b)` | — | 在 a、b 之间交叉淡化，0 全 a，1 全 b | `xfade(s("bd*2"), "<0 .5 1>", s("hh*8"))` |

- ⚠️ `cat([3, pat], ...)` 在已安装版本里**不支持**权重写法（会把 3 当成事件值）。需要权重时用 `stepcat` / `timecat`，或者用 `arrange` 按 cycle 数排列。

---

## 5. 音高与和声

### 5.1 写音高的方式

| 写法 | 说明 | 示例 |
| --- | --- | --- |
| `note("c3 e3")` | 音名：字母、可选的 `#`/`b`、可选的八度（默认 3） | `note("c# eb f#4 bb2")` |
| `note("60 62.5")` | MIDI 数字，可以是小数（微分音） | `note("60 64 67")` |
| `n("0 2 4").scale(...)` | 音阶级数（从 0 开始，可为负，`#`/`b` 表示离调） | `n("0 2 4").scale("C:minor")` |
| `freq("220 440")` | 直接给频率 | `freq("220 440")` |
| `s("bd").n(2)` | 对采样而言，`n` 是**采样编号**，不是音高 | `s("bd").n("<0 1 2>")` |

### 5.2 音阶 `scale`

- **格式**：`根音[八度]:音阶类型`，多词类型也用冒号连接，例如 `C:minor`、`D4:dorian`、`C4:minor:pentatonic`、`C:harmonic:minor`、`A:major:pentatonic`、`C:blues`。
- ⚠️ **不能有空格**：`scale("C4 minor pentatonic")`、`scale("C:harmonic minor")` 不会报错，但会被解析成 3 步的模式，得到错误的音。实测结果和 `C:minor` 也不同。
- **可以写成模式**：`n("0 2 4").scale("<C:major A:minor>")`。
- **用在音名上**：`.scale()` 会把音名量化到音阶内，例如 `note("c").scale("C:major")`。
- **音阶类型**：类型来自 tonaljs 的音阶表，常用的有：
  - major、minor、dorian、phrygian、lydian、mixolydian、locrian
  - harmonic:minor、melodic:minor
  - major:pentatonic、minor:pentatonic、blues
  - whole:tone、chromatic、bebop

### 5.3 移调与级数移动

| 函数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `transpose(x)` | `trans` | 按半音移调，也可写音程如 `"3m"`、`"5P"` | `note("c3 e3").transpose("<0 5>")` |
| `scaleTranspose(x)` | `scaleTrans` `strans` | 在已设定的音阶里按级数移动 | `n("0 2 4").scale("C:major").scaleTranspose("<0 2>")` |
| `rootNotes(oct)` | — | 和弦符号 → 根音（作用在**字符串模式**上） | `"<Am C>".rootNotes(2).note()` |

- ⚠️ `chord("<Am C>").rootNotes(2)` 会得到嵌套对象 `{note:{note:"A2"}}`，不能发声。`rootNotes` 要用在和弦字符串上。

### 5.4 和弦与声部排列

| 函数/参数 | 作用 | 示例 |
| --- | --- | --- |
| `chord("<Am7 Dm7 G7 C^7>")` | 设定和弦符号（控制参数） | `chord("<Am7 Dm7 G7 C^7>").voicing()` |
| `.dict(name)` | 选择排列字典（如 `"ireal"`、`"lefthand"`） | `chord("<Am7 Dm7>").dict("ireal").voicing()` |
| `.voicing()` | **把和弦展开成具体音高**；没有它就不会有音高 | `chord("<C Am F G>").voicing()` |
| `.anchor(note)` | 排列对齐的锚点（默认 `c5`） | `chord("<Am7 Dm7>").anchor("c5").voicing()` |
| `.mode(m)` | 对齐方式：`below`（顶音 ≤ 锚点）、`duck`（顶音 < 锚点）、`above`（底音 ≥ 锚点）、`root`（底音为锚点之上最低的根音）；`root:g2` 表示锚点为 g2 的 root 模式 | `n("0 2").set(chord("<Am C>")).mode("root:g2").voicing()` |
| `.offset(n)` | 把排列整体上移或下移到下一个转位 | `chord("<Am C>").offset("<0 1 2>").voicing()` |
| `.octaves(n)` | 排列跨越的八度数 | `chord("<Am C>").octaves(2).voicing()` |
| `n("…").chord(...)` / `.set(chords)` + `.voicing()` | 用 `n` 选排列里的第几个音 | `n("0 1 2 3").chord("<C Am F G>").voicing()` |
| `arp("0 1 2 1")` | 在和弦（同时音）里按索引取音 | `note("[c,e,g]").arp("0 1 2 1")` |
| `arpWith(fn)` | 用函数选择 | `note("[c,e,g]").arpWith(haps => haps[2])` |
| `addVoicings(name, dict, range)` | 注册自定义排列字典 | — |

和弦符号常见写法有 `C`、`Am`、`C7`、`C^7`（大七）、`Cm7`、`Cm7b5`、`Co7`、`C7b9`、`C6`、`Csus`、`C9`、`C13`、`A7b13`。

结构方向（已实测）：

- `n("[0 0 7 0]*2").set(chords).voicing()`：节奏取自左边的 `n`，每个音按当时的和弦取声部。适合写节奏型的贝斯、琶音、旋律。
- `chords.n("[0 0 7 0]*2").voicing()`：结构取自 `chords`，每次换和弦时，所有 `n` 指定的音会在**同一时刻**一起发声，`.n()` 里写的节奏会丢失。只适合每个和弦触发一次的 pad。
- ⚠️ `n("…").set(chords)` 后面**必须**接 `.voicing()` 才会得到 `note`。否则事件里只有 `n`，没有音高信息。

### 5.5 数值运算

| 函数 | 作用 |
| --- | --- |
| `add` `sub` `mul` `div` `mod` `pow` | 四则运算、取余、乘方 |
| `round` `floor` `ceil` | 取整 |
| `range(a,b)` / `rangex(a,b)` / `range2(a,b)` | 把 0..1（或 `range2` 的 −1..1）线性/指数映射到 a..b |
| `ratio` | 把 `"5:4"` 这样的写法变成数字 |
| `band` `bor` `bxor` `blshift` `brshift` | 位运算 |
| `lt` `gt` `lte` `gte` `eq` `ne` `and` `or` | 比较与逻辑运算（得到布尔模式） |

- ⚠️ **在控制模式上加纯数字不会生效，也不会报错**：`note("c3").add(7)`、`n("0 2").add(7)`、`note("c3 e3").add("<0 12>")` 的结果都和原来一样。正确写法是：
  - 加同名控制：`note("c3").add(note(7))`、`.off(1/8, x => x.add(note(7)))`；
  - 或者在包成控制之前做运算：`n("0 2".add("<0 1>")).scale("C:major")`、`"c3 e3".off(1/8, x => x.add(7)).note()`。
- ⚠️ `.add(s("..."))` 不能叠加采样：在已安装版本里，`s("bd*4").add(s("sd"))` 不报错，但会得到空模式。叠加多个鼓层请用 `s("bd*4, ~ sd")` 或 `stack(...)`。
- **对齐方式变体**：运算默认保留左边的结构，也可以显式指定：`.add.out(...)`（结构取右边）、`.add.mix(...)`（两边结构合并）、`.add.squeeze(...)`（把右边整段塞进左边每个事件）。

---

## 6. 声音来源

### 6.1 选择音色

| 函数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `s(name)` | `sound` | 选择采样或合成器，`name:n` 同时选编号 | `s("bd:3 sd:1")` |
| `n(i)` | — | 采样编号（超出范围会循环） | `s("bd").n("<0 1 2>")` |
| `bank(name)` | — | 采样库前缀，`s("bd").bank("RolandTR909")` 等于 `s("RolandTR909_bd")` | `s("bd sd").bank("RolandTR909")` |
| `samples({...})` | — | 注册自定义采样（本项目只允许字面量写法） | — |

- **鼓机库的鼓名**：使用 `.bank()` 时，鼓名是 `bd sd hh oh cp cb lt mt ht perc rim sh cr rd` 这类后缀，军鼓边击是 `rim`（不带 bank 的 Dirt 采样才叫 `rs`）。
- **GM 音色**：GM SoundFont 音色（`gm_*`）的 `:n` 是变体编号，例如 `note("c3").s("gm_epiano1:2")`。

### 6.2 内置合成器

| 名称 | 说明 |
| --- | --- |
| `sine` `sawtooth` `square` `triangle`（别名 `sin` `saw` `sqr` `tri`） | 基本波形 |
| `supersaw` | 多个失谐锯齿波叠加，配合 `unison` `detune` `spread` |
| `pulse` | 脉冲波，配合 `pw` `pwrate` `pwsweep` |
| `sbd` | 合成底鼓 |
| `bytebeat` | 字节节拍，配合 `bbexpr` `bbst` |
| `white` `pink` `brown` | 噪声 |
| `crackle` | 噼啪噪声，配合 `density` |

合成器参数（均已在运行时核对）：

| 参数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `unison(n)` | — | 叠加的声音数（supersaw 等） | `note("c3").s("supersaw").unison(5)` |
| `detune(x)` | `det` | 叠加声音的失谐量 | `.detune(.3)` |
| `spread(x)` | — | 叠加声音的立体声展开 | `.spread(.6)` |
| `noise(x)` | — | 往振荡器里混入粉红噪声 | `note("c3").s("sawtooth").noise(.2)` |
| `vib(hz)` / `vibmod(st)` | `vibrato` `v` / `vmod` | 颤音的速率与深度（半音） | `note("c3").vib(5).vibmod(.2)` |
| `fm(x)` | `fmi` | FM 调制指数（亮度） | `note("c3").s("sine").fm(2)` |
| `fmh(x)` | — | FM 谐波比（整数和谐，小数偏金属感） | `.fmh(1.5)` |
| `fmattack` `fmdecay` `fmsustain` `fmrelease` `fmenv` | `fmatt` `fmdec` `fmsus` `fmrel` `fme` | FM 包络 | `.fmdecay(.2).fmsustain(0)` |
| `fmwave(w)` | — | 调制器波形 | `.fmwave("square")` |
| `pw(x)` `pwrate` `pwsweep` | `pwr` `pws` | 脉宽及其 LFO | `note("c3").s("pulse").pw(.3)` |
| `octave(n)` | `oct` | 合成器的默认八度 | `note("c3").octave(1)` |
| `partials([...])` / `phases([...])` | — | 指定谐波幅度或相位（在 `user` 等波形上） | — |

---

## 7. 包络与时值

| 参数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `attack` `decay` `sustain` `release` | `att` `dec` `sus` `rel` | 音量 ADSR（秒；sustain 是 0–1 电平） | `note("c3").attack(.01).decay(.2).sustain(.5).release(.3)` |
| `adsr("a:d:s:r")` | — | 一次写全 | `note("c3").adsr(".01:.2:.5:.3")` |
| `clip(x)` | `legato` | 时值乘以 x，超出的采样会被截断 | `s("hh*16").clip(rand.range(.4,.9))` |
| `duration(x)` | `dur` | 直接设定时值（cycle） | `note("c3").dur(.5)` |
| `penv(st)` | — | 音高包络量（半音，负值反向） | `note("c2*4").s("sine").penv(12).pdecay(.1)` |
| `pattack` `pdecay` `prelease` `pcurve` `panchor` | `patt` `pdec` `prel` | 音高包络各段；`pcurve` 设为指数时适合底鼓 | — |
| `lpenv` `hpenv` `bpenv` | `lpe` `hpe` `bpe` | 滤波器包络深度 | `s("sawtooth").note("c2").lpf(400).lpenv(4)` |
| `lpattack` `lpdecay` `lpsustain` `lprelease`（hp、bp 同理） | `lpa` `lpd` `lps` `lpr` | 滤波器包络各段 | `.lpattack(.01).lpdecay(.2)` |
| `fanchor(x)` | — | 滤波器包络的中心：0 单向向上，0.5 双向 | — |

- 对采样来说，默认时值由采样本身决定；`clip` / `dur` 会截短采样。
- 合成器的音长由事件时长和 ADSR 共同决定。`sustain(0)` 配合短 `decay` 可以得到拨弦感。

---

## 8. 音效

### 8.1 信号链顺序

每个事件的处理顺序是固定的：

1. 音源（包括 `detune`、`penv` 等）
2. `stretch`
3. `gain`（含 ADSR）
4. `lpf` → `hpf` → `bpf` → `vowel`
5. `coarse` → `crush` → `shape` → `distort`
6. `tremolo` → `compressor` → `pan` → `phaser` → `postgain`
7. 分成三路发送：干声（`dry`）、`delay`、`room`，汇入该事件所在的 orbit

⚠️ 同一种效果在一个事件上只有一个实例，链里写两次只会覆盖：`.lpf(100).distort(2).lpf(800)` 不会得到"先滤、再失真、再滤"。

### 8.2 滤波

| 参数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `lpf(hz)` | `cutoff` `ctf` `lp` | 低通；`"hz:q"` 可同时写共振 | `note("c3").lpf("800:8")` |
| `lpq(q)` | `resonance` | 低通共振（0–50） | `.lpf(2000).lpq(10)` |
| `hpf(hz)` / `hpq(q)` | `hp` `hcutoff` / `hresonance` | 高通及共振 | `.hpf(200).hpq(4)` |
| `bpf(hz)` / `bpq(q)` | `bandf` `bp` / `bandq` | 带通及共振 | `.bpf(1000).bpq(2)` |
| `ftype(t)` | — | 滤波器类型：`12db`、`24db`、`ladder`（更激进） | `note("c3").ftype("ladder").lpf(500)` |
| `drive(x)` | — | 滤波器过载（支持的类型） | `.drive(.5)` |
| `vowel(v)` | — | 共振峰滤波，`a e i o u` | `note("c3").s("square").vowel("<a e>")` |
| `djf(x)` | — | DJ 滤波：小于 0.5 为低通，大于 0.5 为高通 | `note("c3").djf(.3)` |

- 🚫 不存在 `lpfq`，请用 `lpq`。

### 8.3 失真与音色破坏

| 参数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `distort(x)` / `"x:vol"` | `dist` | 波形塑形失真（会很响） | `note("c3").distort("2:.5")` |
| `distortvol(x)` | `distvol` `distortion` | 失真后的音量 | — |
| `distorttype(t)` | `disttype` | 失真类型 | — |
| `shape(x)` | — | 旧版波形塑形（已弃用，容易突然变响） | — |
| `crush(bits)` | — | 降低位深（1–16，越小越脏） | `.crush(8)` |
| `coarse(n)` | — | 降低采样率 | `.coarse(4)` |
| `soft` `hard` `cubic` `diode` `asym` `fold` `sinefold` `chebyshev` | — | 各类失真曲线的快捷写法 `(amount, volume)` | — |

### 8.4 动态与音量

| 参数 | 别名 | 作用 |
| --- | --- | --- |
| `gain(x)` | — | 音量，线性（本项目没有调用 `setGainCurve`，0.5 约为 −6 dB），常用 0–1，可以超过 1 |
| `velocity(x)` | `vel` | 力度 0–1，与 gain 相乘 |
| `postgain(x)` | — | 所有效果之后的音量 |
| `compressor("thr:ratio:knee:att:rel")` | — | 压缩器 |
| `transient(x)` | — | 瞬态塑形：−1 削弱起音，1 加强起音 |

### 8.5 调制类效果

| 参数 | 别名 | 作用 |
| --- | --- | --- |
| `tremolo(hz)` / `tremolosync(n)` | `trem` / `tremsync` | 音量颤动（按 Hz 或按 cycle 同步） |
| `tremolodepth` `tremoloskew` `tremolophase` `tremoloshape` | `tremdepth` … | 颤动的深度、形状、相位、波形 |
| `phaser(rate)` | `ph` | 相位器 |
| `phaserdepth` `phasercenter` `phasersweep` | `phd` `phc` `phs` | 相位器的深度、中心频率、扫频范围 |

### 8.6 声像

| 函数 | 作用 | 示例 |
| --- | --- | --- |
| `pan(x)` | 0 左，0.5 中，1 右 | `s("hh*8").pan(sine.slow(4))` |
| `jux(fn)` | 原样放左声道，处理后的版本放右声道 | `s("bd sd hh").jux(rev)` |
| `juxBy(w, fn)` | 可调宽度的 jux（0 单声道，1 全宽） | `s("bd sd hh").juxBy(.5, rev)` |

### 8.7 延迟

| 参数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `delay(x)` / `"lvl:time:fb"` | — | 延迟发送量，可同时写时间和反馈 | `note("c3").delay(".3:.25:.5")` |
| `delaytime(s)` | `delayt` `dt` | 延迟时间（秒） | `.delaytime(.25)` |
| `delaysync(c)` | `delays` `ds` | 延迟时间（cycle，可跟随速度） | `.delaysync(3/16)` |
| `delayfeedback(x)` | `delayfb` `dfb` | 反馈量（≥1 会无限累积） | `.delayfeedback(.5)` |

### 8.8 混响

| 参数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `room(x)` / `"lvl:size"` | — | 混响发送量（0–1） | `note("c3").room(".5:4")` |
| `roomsize(x)` | `size` `sz` `rsize` | 房间大小（0–10） | `.roomsize(4)` |
| `roomlp` `roomdim` `roomfade` | `rlp` `rdim` `rfade` | 混响的高频衰减与衰减时间 | — |
| `iresponse(sample)` | `ir` | 用采样作为脉冲响应 | — |
| `dry(x)` | — | 干声量 | — |

### 8.9 Orbit 与闪避（sidechain）

- `orbit(n)`（别名 `o`）：一个 orbit 是一组共享的全局效果。⚠️ **每个 orbit 只有一台 delay 和一台 reverb**。默认所有音层都在 orbit 1，如果两层写了不同的 `roomsize` / `delaytime` / `delayfeedback`，它们会互相覆盖，结果不可预期。
  - 需要不同空间感的层，应放在不同 orbit：`note("c3").orbit(2).room(.5).roomsize(4)`。
  - 本项目关闭了多声道 orbit，所有 orbit 最终混到同一个立体声输出。
- `duckorbit(n)`（别名 `duck`）：由当前事件触发，压低目标 orbit 的整体音量，即真正的 sidechain。多个目标写成 `"2:3"`。
  - 典型写法：底鼓 `s("bd*4").duckorbit(2).duckdepth(.8)`，pad 放在 `.orbit(2)`。
  - `duckdepth`：压低的深度。
  - `duckonset`（`duckons`）：压到最低所需的时间。
  - `duckattack`（`duckatt` `datt`）：恢复所需的时间。

### 8.10 连续调制（不受"信号只在事件开始时采样"限制）

| 方式 | 说明 | 示例 |
| --- | --- | --- |
| 增加事件 | 用 `segment` 把连续信号切成多个事件 | `note("c3*8").lpf(sine.range(300,2000).slow(8).segment(16))` |
| 滤波器内置 LFO | `lprate`（Hz）/ `lpsync`（cycle）、`lpdepth`、`lpdepthfrequency`、`lpshape`、`lpdc`、`lpskew`；`hp*`、`bp*` 同理 | `note("c3*8").lpf(800).lpsync(4).lpdepth(.5)` |
| 通用 LFO | `.lfo({ c: 控制名, r: 速率, dep: 深度, ... })`；不写 `c` 时调制紧挨在前面的控制；可多次调用 | `note("c3*8").lfo({c:'lpf', r:2, dep:.5})` |
| 通用包络 | `.env({ a, d, s, r, ... })` | — |
| 总线调制 | `bus(n)` 把一层送进总线，`bmod(...)` 用总线信号调制别的层（进阶） | — |
| 本身就是连续的参数 | ADSR、`penv`、`fmenv`、滤波器包络、`tremolo`、`phaser`、`vib`、`duckorbit` | — |

### 8.11 其他

- `stretch(x)`：不改变速度的音高拉伸（相位声码器），作用在采样上。
- 波表合成（`wt`、`warp` 及其包络、LFO 参数）：需要 `wt_*` 采样，但这些名称不在本项目白名单里，见 §1。

---

## 9. 采样操作

| 函数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `begin(x)` / `end(x)` | — | 只播放采样的 0–1 区间 | `s("bd").begin(.1).end(.5)` |
| `speed(x)` | — | 播放速度（负数为倒放，同时改变音高） | `s("bd").speed("<1 -1>")` |
| `loop(1)` / `loopBegin` / `loopEnd` | `loopb` `loope` | 循环播放采样（不与 cycle 同步） | — |
| `cut(group)` | — | 同组的新采样会截断旧采样（开/闭镲） | `s("[oh hh]*4").cut(1)` |
| `loopAt(n)` | — | 调整速度，让采样正好占 n 个 cycle | `s("bd").loopAt(2)` |
| `fit()` | — | 让采样正好占满事件时长 | `s("breaks165").fit()` |
| `chop(n)` | — | 把每个采样切成 n 段依次播放（粒子感） | `s("breaks165").fit().chop(8)` |
| `striate(n)` | — | 多个采样交错切片 | `s("bd").striate(4)` |
| `slice(n, pat)` | — | 切 n 片，按模式选择播放哪一片 | `s("bd").slice(8, "0 1 <2 3>")` |
| `splice(n, pat)` | — | 同 slice，但会调整速度以贴合步长 | `s("bd").splice(8, "0 1 2")` |
| `hurry(x)` | — | 同时加快模式和采样速度 | `s("bd sd").hurry(2)` |

---

## 10. 时间变换

| 函数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `fast(x)` / `slow(x)` | `density` / `sparsity` | 加速/减速（x 可为模式） | `note("c d e f").fast("<1 [2 1]>")` |
| `early(t)` / `late(t)` | — | 整体提前/推后 t 个 cycle（微时值、错位） | `s("bd sd").late("<0 .02>")` |
| `rev()` / `revv()` | — | 每 cycle 内倒序 / 整个模式倒序 | `note("c d e g").rev()` |
| `palindrome()` | — | 隔一个 cycle 倒序一次 | `note("c d e f").palindrome()` |
| `iter(n)` / `iterBack(n)` | `iterback` | 每 cycle 把起点往后（往前）挪 1/n | `note("c d e f").iter(4)` |
| `ply(n)` | — | 每个事件重复 n 次 | `s("bd ~ sd cp").ply("<1 2 3>")` |
| `segment(n)` | `seg` | 每 cycle 采样 n 次（把信号离散化） | `n(irand(8)).scale("C:minor").segment(8)` |
| `compress(b, e)` | — | 把每个 cycle 压进 b–e 区间，其余留空 | `note("c d").compress(.25, .75)` |
| `zoom(b, e)` | — | 只取 b–e 区间并拉伸到整个 cycle | `s("bd*2 hh*3 sd").zoom(.25, .75)` |
| `focus(b, e)` | — | 类似 zoom，但不留空，可以跨 cycle | `s("bd hh sd hh").focus(1/4, 3/4)` |
| `linger(f)` | — | 重复每个 cycle 的前 f 部分 | `note("c d e f").linger("<1 .5>")` |
| `fastGap(x)` | `fastgap` | 加速但不重复，剩余部分留空 | `s("bd sd").fastGap(2)` |
| `inside(n, fn)` / `outside(n, fn)` | — | 在放慢/加快 n 倍的时间尺度上应用 fn | `note("c3 e3").inside(2, rev)` |
| `ribbon(offset, cycles)` | `rib` | 从 offset 开始循环取 cycles 个 cycle（锁定一段随机） | `note("<c d e f>").ribbon(1, 2)` |
| `repeatCycles(n)` | — | 每个 cycle 重复 n 次 | `note(irand(12).add(48)).segment(4).repeatCycles(2)` |
| `swingBy(x, n)` / `swing(n)` | — | 把每 cycle 分成 n 份，每份的后半推后 x（swing 中 x = 1/3） | `s("hh*8").swingBy(1/3, 4)` |
| `press()` / `pressBy(x)` | — | 每个事件推后半个（或 x 个）自身时长（切分） | `s("hh*4").press()` |
| `brak()` | — | 隔一个 cycle，压缩一次并错位 1/4 | `s("bd hh hh rim").brak()` |
| `euclid(k, n)` / `euclidRot(k, n, r)` | — | 欧几里得节奏（函数形式） | `s("bd").euclidRot(3, 8, 2)` |
| `euclidLegato(k, n)` | — | 欧几里得节奏，每拍延续到下一拍 | `note("c3").euclidLegato(3, 8)` |
| `euclidish(k, n, g)` | `eish` | 从欧几里得节奏渐变到均匀节奏（g 为 0–1） | `s("hh").euclidish(7, 12, sine.slow(8))` |
| `beat("0,7,10", 16)` | — | 在 16 分格里的第 0、7、10 格放置事件 | `s("bd").beat("0,7,10", 16)` |
| `morph(a, b, x)` | — | 在两个 0/1 节奏之间渐变 | — |

---

## 11. 叠加与回声

| 函数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `superimpose(fn, ...)` | — | 原模式加上 fn 处理后的副本 | `note("c d e f").superimpose(x => x.add(note(12)))` |
| `layer(fn, ...)` | — | 只保留各 fn 的结果（不含原模式） | `note("c d e f").layer(x => x.add(note(12)), x => x.sub(note(12)))` |
| `off(t, fn)` | — | 推后 t，并叠加 fn 处理后的副本 | `note("c d e f").off(1/8, x => x.add(note(7)))` |
| `echo(n, t, fb)` | — | n 次回声，间隔 t，音量逐次乘以 fb | `note("c d e f").echo(3, 1/8, .6)` |
| `echoWith(n, t, fn)` | `stutWith` `echowith` | n 次回声，每次累加应用 fn | `note("c d e f").echoWith(3, 1/8, x => x.add(note(12)))` |
| `stut(n, fb, t)` | — | 已弃用，参数顺序与 echo 不同 | — |
| `plyWith(n, fn)` | `plywith` | 重复每个事件 n 次，每次累加应用 fn | `note("c d e f").plyWith(3, x => x.gain(.5))` |
| `plyForEach(n, fn)` | `plyforeach` | 同上，fn 额外接收序号 | — |
| `apply(fn)` | — | 对模式应用一个函数 | — |

---

## 12. 条件与结构

| 函数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `firstOf(n, fn)` | `every` | 每 n 个 cycle 的第 1 个应用 fn（n 可为模式） | `s("bd*4").every("<2 4>", fast(2))` |
| `lastOf(n, fn)` | — | 每 n 个 cycle 的最后 1 个应用 fn（适合段尾过门） | `note("c3 d3 e3 g3").lastOf(4, x => x.rev())` |
| `when(binPat, fn)` | — | 布尔模式为真时应用 fn | `note("c d e f").when("<0 1>", x => x.add(note(12)))` |
| `within(b, e, fn)` | — | 只在每个 cycle 的 b–e 区间应用 fn | `s("hh*8").within(0, .5, x => x.fast(2))` |
| `chunk(n, fn)` | `slowChunk` | 分成 n 段，每 cycle 轮流对其中一段应用 fn | `note("c d e f").chunk(4, x => x.add(note(7)))` |
| `chunkBack` `fastChunk` `chunkInto` `chunkBackInto` | — | chunk 的反向、快速和循环子周期变体 | `note("c d e f").chunkBack(4, hurry(2))` |
| `struct(pat)` | — | 用 `x`/`1`（`~`/`0`）给出新的节奏骨架 | `s("bd*8").struct("x ~ x x")` |
| `mask(pat)` | — | 0 的位置静音，保留原有节奏（适合进出场） | `s("bd*4").mask("<0!4 1!8>")` |
| `invert()` | `inv` | 翻转布尔模式 | `s("bd").struct("1 0 0 1".lastOf(4, invert))` |
| `set(pat)` / `keep(pat)` | — | 合并控制参数：`set` 用右边覆盖，`keep` 保留左边 | `s("bd*4").set(note("c2"))` |
| `pick(list 或 obj)` | — | 用索引或名称挑选模式（**段落切换**） | `"<intro verse>".pick({intro: s("bd"), verse: s("bd*4")})` |
| `pickmod` | — | 同 pick，索引越界时循环 | — |
| `pickF(pat, [fn...])` | — | 按索引挑选要应用的函数 | `s("bd [rim hh]").pickF("<0 1 2>", [rev, jux(rev), fast(2)])` |
| `pickOut` `pickRestart` `pickReset`（及 `mod` 版本） | — | pick 的对齐方式与重启变体 | — |
| `inhabit(obj)` | `pickSqueeze` | 把挑中的模式完整挤进事件 | — |
| `squeeze(pat, list)` | — | 按索引挑选，并挤进事件 | `note(squeeze("<0@2 [1!2] 2>", ["g a", "f g f g", "g a c d"]))` |
| `filter(fn)` / `filterWhen(fn)` | — | 按事件值或开始时间过滤 | — |
| `into(pat, fn)` | — | 按结构分块，对真值块应用 fn | — |

- 回调必须是真正的 Strudel 函数：柯里化形式（`fast(2)`、`rev`、`ply(2)`、`hurry(2)`、`sometimesBy(.5, fast(2))`）或箭头函数（`x => x.speed(2)`）。

---

## 13. 随机

| 函数 | 别名 | 作用 | 示例 |
| --- | --- | --- | --- |
| `sometimesBy(p, fn)` | — | 每个事件以概率 p 应用 fn（p 可为模式） | `s("hh*8").sometimesBy(.3, x => x.speed(2))` |
| `sometimes` `often` `rarely` `almostNever` `almostAlways` `always` `never` | — | 概率分别为 .5、.75、.25、.1、.9、1、0 | `s("hh*8").sometimes(x => x.speed(.5))` |
| `someCyclesBy(p, fn)` / `someCycles(fn)` | — | 按整个 cycle 随机应用（整小节变化） | `s("hh*8").someCyclesBy(.3, x => x.speed(2))` |
| `degradeBy(p)` / `degrade()` | — | 随机丢弃事件 | `s("hh*8").degradeBy(.2)` |
| `undegradeBy(p)` / `undegrade()` | — | 与 degradeBy 互补（两者合起来正好是完整的模式） | — |
| `degradeByWith(sig, p)` | — | 用指定信号决定丢弃哪些事件 | — |
| `choose(...)` | — | 每次采样时随机取一项（需要事件结构） | `note(choose("c", "e", "g")).segment(4)` |
| `wchoose([v, w], ...)` | — | 带权重的随机选择 | `s(wchoose(["bd", 10], ["sd", 1])).segment(8)` |
| `chooseCycles(...)` | `randcat` | 每个 cycle 随机取一个模式 | `s(chooseCycles("bd", "sd")).fast(4)` |
| `wchooseCycles([pat, w], ...)` | `wrandcat` | 带权重，每个 cycle 随机取一个 | — |
| `chooseWith(sig, list)` / `chooseInWith` | — | 用指定信号来选择 | — |
| `shuffle(n)` | — | 切 n 份随机排列（每份都会出现一次） | `note("c d e f").shuffle(4)` |
| `scramble(n)` | — | 切 n 份随机取（可重复） | `note("c d e f").scramble(4)` |
| `seed(n)` | — | 改变随机种子（同一时间点的两个随机模式不再相同） | `s("bd*8").pan(rand).seed(3)` |

- 随机是确定性的：同一个 cycle 每次查询结果一样，所以可以复现。

---

## 14. 连续信号

| 信号 | 取值范围 | 说明 |
| --- | --- | --- |
| `sine` `cosine` | 0..1 | 平滑往复 |
| `saw` / `isaw` | 0..1 | 上升 / 下降锯齿 |
| `tri` / `itri` | 0..1 | 三角 / 反三角 |
| `square` | 0..1 | 方波 |
| `sine2` `cosine2` `saw2` `isaw2` `tri2` `itri2` `square2` | −1..1 | 双极性版本 |
| `rand` / `rand2` | 0..1 / −1..1 | 随机 |
| `perlin` | 0..1 | 平滑游走（比 rand 更自然） |
| `berlin` | 0..1 | 另一种噪声 |
| `irand(n)` | 0..n−1 的整数 | 随机整数 |
| `brand` / `brandBy(p)` | 0 或 1 | 随机二值 |
| `time` | 当前 cycle 数 | 线性增长 |
| `per` `perx` `cyclesPer` | — | 与事件时长相关的值（短事件取值不同） |
| `signal(t => …)` | 自定义 | 用函数定义信号 |

- **修饰**：`.range(a,b)`、`.rangex(a,b)`（指数，适合频率）、`.slow(n)`（周期为 n 个 cycle）、`.fast(n)`、`.segment(n)`。
- 常见用法：`.gain(perlin.range(.6,.9))`、`.pan(sine.slow(4))`、`.lpf(sine.range(400,1600).slow(8))`、`note(sine.range(48,60).segment(8).round())`。
- 🚫 `isquare` `isquare2` `open` `close` 只在仓库 main 分支，已安装的 1.2.6 里没有。

---

## 15. 按步编排（实验性）

这一族函数按"步"（而不是 cycle）思考：每个模式有一个推断出的每 cycle 步数。

| 函数 | 作用 | 示例 |
| --- | --- | --- |
| `pace(n)` | 让模式每 cycle 走 n 步 | `note("c d e").pace(4)` |
| `stepcat` / `timecat` | 按步数拼接（见 §4） | `stepcat([3, "c"], [1, "e"]).note()` |
| `stepalt(...)` | 按步轮换拼接 | `stepalt(["bd cp", "mt"], "bd").sound()` |
| `expand(x)` / `contract(x)` | 放大 / 缩小步长 | — |
| `extend(x)` / `replicate(x)` | 加密并增加步数 | — |
| `take(n)` / `drop(n)` | 取前（后）n 步 / 去掉 n 步 | `"bd cp ht mt".take("2").sound()` |
| `shrink(n)` / `grow(n)` | 逐步缩短 / 逐步展开（适合渐入渐出） | `"bd sd cp hh".grow("1").sound()` |
| `tour(...)` | 把一个模式依次插入列表的不同位置 | — |
| `zip(...)` | 交错各模式的步 | `zip("e f", "e f g").note()` |
| `polymeter(...)` | 多拍子（见 §4） | — |

---

## 16. 编曲结构写法对照

| 目标 | 写法 | 要点 |
| --- | --- | --- |
| 段落顺序 | `arrange([8, intro], [16, verse], [8, chorus])` | 最直接；整体按总 cycle 数循环。适合"完整曲子"，但会把 stack 里的音层合成一个整体 |
| 按段落切换某一层的内容 | `"<a!4 b!4>".pick({a: …, b: …})` | 保持 stack 分层结构，每层自己决定在各段落里演奏什么 |
| 某层的进出时间窗口 | `.mask("<0@4 1@24 0@4>")` | 精确到 cycle；不要再叠加 `/N` |
| 渐强渐弱 | `.gain(saw.range(0, .8).slow(16))`、`xfade(a, pos, b)` | 信号在事件开始时采样，事件稀疏时会呈阶梯状 |
| 段尾过门 | `.lastOf(8, x => x.fast(2))`、`.lastOf(4, x => x.ply(2))` | 每 n 个 cycle 的最后 1 个 |
| 偶尔的整小节变化 | `.someCyclesBy(.25, fn)`、`.every(4, fn)` | — |
| 段内局部变化 | `.within(.5, 1, fn)`、`.chunk(4, fn)` | — |
| 让底鼓压低 pad | 底鼓 `.duckorbit(2)`，pad 放 `.orbit(2)` | 真正的 sidechain；比 `gain("<.3 1@3>*2")` 更自然 |
| 每层不同的空间感 | 每层设不同的 `.orbit(n)` | 避免 reverb 参数互相覆盖 |

---

## 17. 不可用或不生效的写法

| 写法 | 状态 | 替代 |
| --- | --- | --- |
| `by` | 🚫 Strudel 没有 | `sometimesBy`、`every` |
| `whenmod` `fix` `unless` `while` `mute` `solo` | 🚫 已安装版本里没有 | `when`、`mask`、`pick` |
| `juxFlip` `juxFlipBy` `isobite` `stackRepeat` `isquare` `open` `close` `K` `base` `setDefaultJoin` | 🚫 只在仓库 main 分支，1.2.6 里没有 | — |
| `chorus` `accelerate` `amp` `fadeTime` `lock` `leslie` `lrate` `lsize` `squiz` `scrub` `unit("c")`（手写） | ⚠️ 控制参数存在，但 superdough 不处理，只对 SuperDirt/OSC 生效，听不到效果 | `phaser`、`speed`、`gain` 等 |
| `cat([3, pat])` 权重 | ⚠️ 不支持 | `stepcat` / `timecat` / `arrange` |
| `scale("C minor")` 等带空格的音阶名 | ⚠️ 静默出错 | `scale("C:minor")` |
| `note(...).add(7)` | ⚠️ 静默无效 | `.add(note(7))` |
| `n(...).set(chords)` 不接 `.voicing()` | ⚠️ 没有音高 | 补上 `.voicing()` |
| `.lpfq` | 🚫 不存在 | `.lpq` |
| `.add(s("…"))` | ⚠️ 静默得到空模式 | `s("a, b")`、`stack` |
| `$:`、`all`、`each`、`hush` | 🚫 不符合本项目结构 | `stack` + `@layer` |
| 波表 `wt_*`、`user`、`one`、`z_*` | 🚫 不在本项目白名单 | 内置合成器或检索结果 |
