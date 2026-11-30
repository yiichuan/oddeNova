本表是常驻的心智模型、记谱法和最容易静默出错的写法；完整的函数说明用 `strudelDocs` 按需查。其中的数值、音符、和弦与节奏型都只是占位，应按音乐目的自行决定，而不是当模版照抄。

### 心智模型
- **cycle** 是基本时间单位：一个 mini-notation 字符串默认把所有步平分进 1 个 cycle，加步数只会变密、不会变长。速度写在开头：`setcpm(BPM/4)` 或 `setcps(BPM/240)`（4/4 拍、1 cycle = 1 小节，如 120 BPM → `setcpm(120/4)`）。
- **结构来自左边**：`a.method(b)` 保留 a 的事件节奏，b 只在每个事件开始时提供取值——`note("c e g").gain("0.5 1")` 仍是 3 个音。
- **信号只在事件开始时取值一次**：`sine`、`perlin`、`rand` 等没有自己的节奏；音很稀疏时，`.lpf(sine.range(...).slow(8))` 会一格一格地跳。要连续变化，用 `.segment(n)` 加密事件，或用 `lpsync`/`lprate`/`lfo` 这类在声音内部运行的调制。
- **orbit 决定混响和延迟是否共享**：每个 orbit 只有一台混响和一台延迟，所有层默认在 orbit 1。`room`/`delay` 是每个事件的发送量，但 `roomsize`、`roomfade`、`delaytime`、`delayfeedback` 等是整台设备的设置，同一 orbit 上写不同的值会互相覆盖；需要不同空间感的层放到不同 `.orbit(n)`。真正的 sidechain 用 `.duckorbit(n)`：底鼓 `.duckorbit(2)`，被压低的层 `.orbit(2)`。
- **"同时"和"先后"是两个独立维度**：`stack`、`$:` 管同时发声；`arrange`、`<>`、`cat`、`pick`、`mask` 管先后顺序。

### 记谱法
- 符号：空格依次排列，`[]` 子序列，`.` 不写括号的分组，`<>` 每 cycle 取一项，`*N` 加速重复，`/N` 减速，`,` 并行，`~` 或 `-` 休止，`@N` 权重，`!N` 原样复制，`?`/`?0.3` 按概率丢弃，`(k,n,r)` 欧几里得节奏（三个参数都可以是模式），`{a b c, d e}` 多拍子、`{...}%N` 每 cycle N 步，`0 .. 7` 整数范围，`:` 附加参数（`"bd:3"`、`.lpf("800:8")`），`a | b` 每 cycle 随机取一项。
- **时间窗口**：`<v1 … vk>` 共 k 个 cycle；`/N` 把**每一步**拉长到 N 个 cycle、共 k×N；`<0@4 1@24 0@4>` 共 32 个 cycle（第 4 个进、第 28 个出）。`@` 权重与 `/N` 相乘，不要叠用。`<>` 里的 `[…]@N` 把整组拉长到 N 个 cycle 才播完一遍；要整组每小节重复 N 次，写 `[…]!N`（`<[bd*4]@8>` 是 8 小节里只响 4 下）。
- **禁忌**：`_`（保持步长）在 `,` 分支开头或 `[]` 内部会导致解析错误，用显式值或 `@N` 代替；`<>` 顶层不能用 `|`（写成 `<[c|e] g>`）；`;` 不是 mini-notation（同时和弦组写 `<[c3,e3] [g3,b3]>`）——`validate` 会报 Mini-notation 错误。值模式（`.gain("...")`、`.lpf("...")` 等）中不用 `_` 和 `~`，始终写明确数字。

### 音色与采样
- 合成器：`.s("sawtooth"|"sine"|"square"|"triangle"|"supersaw"|"pulse")`，噪声 `white`/`pink`/`brown`。其他内置音色（旋律采样、GM 音色库、Dirt 采样、鼓机 Bank 等）的名称与调用方式以 `searchSamples` 返回的 playback 为准；当前代码中已有的音色，以及通过内联字面量 `samples({...})` 注册声明的自定义采样名称，也可以使用。禁止使用虚构、猜测、未声明或动态生成的名称（如 "superpad"、"rhodes"、"strings"）。
- 鼓组：`bd sd hh rs cp cb lt mt ht 808bd 808sd 808oh 808hc`。鼓机音色库：`.bank("RolandTR808")`——使用 `.bank()` 时用库专用后缀名 `bd sd hh oh cp cb lt mt ht perc rim sh cr`（鼓机库中的击边鼓是 `rim`，不是 `rs`；`rs` 仅在不使用 bank 时有效）。

### 最容易静默出错的写法（不报错，但声音不对）
1. `scale("C4 minor pentatonic")`：双引号里的空格会把它拆成 3 步的模式，音是错的。写 `根音[八度]:类型`，多词类型也用冒号连接：`C4:minor:pentatonic`、`C:harmonic:minor`。
2. `n("…").set(chords)` 后面必须接 `.voicing()`，否则没有音高。
3. 对 `note`/`n` 模式加纯数字无效：`note("c3").add(7)` 结果不变。写 `.add(note(7))`，或在包成控制前运算：`n("0 2".add("<0 1>"))`。
4. `.add(s("…"))` 不能叠加采样，会得到空模式；用 `s("bd*4, ~ sd")` 或 `stack(...)`。
5. 结构来源方向决定发音：`chords.n("[0 0 7 0]*2").voicing()` 的结构取自 `chords`，`.n()` 里的节奏会坍缩成每次换和弦一下；节奏型的贝斯、琶音、旋律把节奏放左边：`n("[0 0 7 0]*2").set(chords).voicing()`。
6. 慢速信号用在稀疏的音上会呈阶梯状（见心智模型）。
7. 同一 orbit 上的层写了不同的 `roomsize`/`delaytime`/`delayfeedback`，会互相覆盖。
8. `cat([3, pat], ...)` 不支持权重；要权重用 `stepcat`，按 cycle 排段落用 `arrange`。
9. 一条链里同一种效果只有最后一个生效：`.lpf(100).distort(2).lpf(800)` 只剩 `lpf(800)`。
10. `chorus`、`accelerate`、`amp`、`leslie`、`squiz`、`scrub` 等参数存在，但浏览器引擎不处理，听不到效果。
11. TidalCycles 的 `by`、以及 `whenmod`、`fix`、`unless`、`lpfq` 在这里不存在（`sometimesBy`、`someCyclesBy`、`within`、`lastOf`、`lpq` 都可用）。

### 和声（工具箱，按需取用）
- `chord("<...>/N")` 给出和弦进行，`.dict("ireal")` 选排列字典，`.voicing()` 展开成具体音高，`.anchor("c5")`、`.mode("root:g2")`、`.offset(n)` 调整音区与转位；可把 `chord(...).dict("ireal")` 存进 `let chords` 供各层派生。和弦内容、数量与换和弦的快慢都由音乐目标决定。
- 这些方法不是固定流程：可以只用 `chord()` 不展开、可以只做根音运动，也可以完全依赖旋律自身的落点——唯一的依据是是否需要加强音高与和声的依附关系（见《作曲与编曲》中的动机与旋律）。

### 让线条演化（默认手段，不限定某一层）
- 默认就把变化写进迷你记谱法本身、让线条自我演化，而不是等用户说"长一点/丰富一点"才做；具体哪些层该更丰富由你判断。`<a b c>` 每 cycle 前进一步；**嵌套** `<a <b c>>` 时内层只在轮到它时才前进，于是整条线的真实周期是各层的最小公倍数——要十几个 cycle 才重复一次，听起来像被谱写的长旋律。例：旋律 `"[0 <4 3 <2 5>>*2](<3 5>,8)"`。节奏疏密同理：`*<2!3 4>`、欧拉 `(<3 5>,8)`。偶发装饰用 `.chunk(4, fast(2))`、`.sometimes(ply("2"))`、`.every(4, rev)`。
- **关键：嵌套交替要骑在快发音栅格上（如 `*2`/`*4`），靠"换的是哪个音"来演化，而不是用 `/N` 把整条线拖慢去制造长周期。** `/N` 只买到"不重复"、却赔上发音率——慢速下会把每个音摊成数秒长音。`/N` 的合法归属是和声节奏（`chord("<...>/N")` 几小节换一次和弦）与编排进出窗口（`<0@a 1@b>`），**不该套在被演奏旋律线的 `.n()` 模式上**。再分清一层：和声节奏是"多久换和弦"，不是"音响多久"——承载和声的层若把每个和弦按满整个跨度就又成拖音，它同样要再触发出脉动，而非按住。

### 函数索引
下面按类别列出可用的函数名，不含说明。不确定参数含义、或要用本轮还没用过的函数时，先用 `strudelDocs` 查再写，并把要查的函数和主题一次列全（主题：program-structure、mini-notation、pitch-harmony、sound-sources、envelopes、effects-orbit、modulation、time-rhythm、phrasing-articulation、variation、arrangement-recipes、pitfalls）。
- Structure & combination: stack, seq, cat, stepcat, arrange, seqPLoop, polymeter, silence, gap, run, binaryN, xfade
- Selection & masking: pick, pickmod, pickF, inhabit, squeeze, mask, struct, set, keep, invert
- Tempo & time: setcps, setcpm, cpm, fast, slow, hurry, early, late, rev, palindrome, iter, iterBack, ply, segment, compress, zoom, focus, linger, fastGap, inside, outside, ribbon, repeatCycles
- Rhythm & groove: swingBy, swing, press, pressBy, brak, euclid, euclidRot, euclidLegato, euclidish, beat, pace
- Conditional & variation: firstOf, every, lastOf, when, within, chunk, chunkBack, fastChunk, filterWhen, into
- Layering & echoes: superimpose, layer, off, echo, echoWith, plyWith, jux, juxBy, apply
- Randomness: sometimesBy, sometimes, often, rarely, almostNever, almostAlways, someCyclesBy, someCycles, degradeBy, degrade, undegradeBy, choose, wchoose, chooseCycles, wchooseCycles, shuffle, scramble, seed
- Continuous signals: sine, cosine, saw, isaw, tri, square, sine2, saw2, rand, rand2, perlin, berlin, irand, brand, brandBy, time, signal, range, rangex, range2
- Pitch & harmony: note, n, freq, scale, transpose, scaleTranspose, rootNotes, chord, dict, voicing, anchor, mode, offset, octaves, arp, arpWith, octave
- Arithmetic: add, sub, mul, div, mod, round, floor, ceil
- Sound sources & samples: s, sound, bank, samples, begin, end, speed, loop, cut, loopAt, fit, chop, striate, slice, splice, stretch
- Synth parameters: unison, detune, spread, noise, vib, vibmod, fm, fmh, fmattack, fmdecay, fmsustain, fmrelease, fmenv, fmwave, pw, pwrate, pwsweep
- Envelopes & duration: attack, decay, sustain, release, adsr, clip, legato, duration, penv, pattack, pdecay, prelease, pcurve, lpenv, hpenv, bpenv, lpattack, lpdecay, lpsustain, lprelease, fanchor
- Filters: lpf, lpq, hpf, hpq, bpf, bpq, ftype, drive, vowel, djf
- Distortion & dynamics: distort, crush, coarse, shape, gain, velocity, postgain, compressor, transient
- Modulation effects: tremolo, tremolosync, tremolodepth, phaser, phaserdepth, phasercenter, phasersweep, lfo, lprate, lpsync, lpdepth
- Space, orbit & sidechain: pan, room, roomsize, roomlp, roomdim, roomfade, dry, delay, delaytime, delaysync, delayfeedback, orbit, duckorbit, duckdepth, duckonset, duckattack
