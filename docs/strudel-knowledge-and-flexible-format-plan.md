# Strudel 知识按需加载与两种代码写法：改动方案

状态：已实施（阶段 0–5，见 §5）。提示词 v29 已切换为 active；首轮真实模型评测结果见 §7。
相关文件：[docs/strudel-syntax-reference.md](strudel-syntax-reference.md)（经运行时验证的全量语法参考，中文，后续改写为英文知识库的素材）。

## 目标

1. **掌握完整的 Strudel**：session agent 能用到 Strudel 的全部能力来编曲，但全量语法说明不常驻提示词。全量参考放进提示词约 12–15k token，太占上下文。
2. **两种写法，轨道写法必备**：以轨道为主、以段落为主是两种不同的写法。
   - 任何情况都要有以轨道为主的代码。它是播放、编辑和保存的主版本，用 `stack` 或 `$:` 写：曲子很简单时用 `$:` 即可，其余情况用 `stack`。
   - 以段落为主的代码用 `stack` 和 `arrange` 写，由 agent 根据曲子的复杂程度决定写不写。
   - 两种写法都有时，code panel 右上角显示悬浮 toggle 按钮，切换显示哪一种。

## 已确定的决定

- 知识库**只用英文**维护。查询结果只给模型看，用一种语言能省一半维护成本。
- 知识库**不写项目约束**，Strudel 的全部能力都写进去。应用实际存在的限制改由 validate 的报错告诉 agent（见 §4.4）。
- session agent 只写轨道写法，有 `stack` 和 `$:` 两种形式，选择原则写进提示词（见 §3.2）。它不写 `arrange` 段落拼接。
- `@layer` 的用法照旧：每条轨道用 `/* @layer NAME */` 命名，两种写法里同一件乐器用同一个名字。
- 段落写法（`arrange()` 版本）由应用按需生成：编排复杂度达到标准（§3.3）时，code panel 右上角出现切换按钮，点击后由固定脚本从当前轨道写法生成，切过去后编辑器显示并播放这个版本。它不保存、不进会话上下文（见 §4.5）。

---

## 1. 现状问题

### 1.1 v28 速查表里的事实错误

| # | 问题 | 后果 |
| --- | --- | --- |
| 1 | 速查表和 [tools.ts:89](../src/agent/tools.ts) 的 `TIDAL_ONLY_API_ERROR` 都说 `sometimesBy`、`someCyclesBy`、`within` 不存在。实际上它们在 1.2.6 里都有，只有 `by` 不存在 | agent 只能用固定概率的 `sometimes`、`rarely`，用不了按概率、按区间的控制 |
| 2 | 速查表和"和声落点"一节都教 `n("…").set(chords)`，没有接 `.voicing()` | 只得到和弦里的音序号，没有音高。不报错，但音是错的 |
| 3 | 音阶只列了 "minor pentatonic" 这类名称，没有说明写法 | `scale("C4 minor pentatonic")` 会被空格拆成三个音符，不报错但结果错误。正确写法是 `C4:minor:pentatonic` |
| 4 | 文中说 `.add(s())` 会报错 | 实际是静默得到空模式 |
| 5 | 没有提到 `note("c3").add(7)` 完全不起作用 | 应写成 `.add(note(7))` |

### 1.2 编曲能力的缺口

- **段落结构**：没有 `arrange` 和 `pick`。
- **混响和延迟是共享的**：没有讲 orbit。默认所有层共用一台混响和一台延迟，各层写的不同参数会互相覆盖。
- **sidechain**：没有原生的 `duckorbit`，提示词只能用 gain 模式去模拟。
- **信号调制的局限**：没说明信号只在每个音开始时取值一次，也没有提 `segment`、`lpsync`、`lfo` 这些连续调制手段。
- **音色设计**：缺 `lpenv`、`penv`、`unison`/`detune`、FM 包络、`delaytime`/`delayfeedback`、`roomsize`、`distort`/`crush`。
- **节奏和变化手段**：缺 `swing`、`press`、欧几里得节奏的旋转参数、`iter`、`palindrome`、`degradeBy` 和 `?`、`lastOf`、`superimpose`、`echo`。
- **和声工具**：缺 `transpose`、`scaleTranspose`、`rootNotes`、`arp`，以及 voicing 的 `anchor`/`mode`。

### 1.3 形态被写死在多处代码里

项目里有三套结构识别逻辑，而且彼此不一致：

- [src/agent/parser.ts](../src/agent/parser.ts)：用正则实现，只认第一个 `stack(...)` 加 `/* @layer */`。
- [src/agent/session-scope.ts](../src/agent/session-scope.ts) 的 `describeScore`：基于 acorn 解析 AST，已经能认 `$:` 标签、`arrange` 段落和变量，但不认 `drums:` 这类具名标签。
- [src/services/printing/receipt-tracks.ts](../src/services/printing/receipt-tracks.ts)：为手写的 arrange 曲子单独写了一套识别。

---

## 2. 运行时已验证的事实

以下结论基于项目实际安装的版本（@strudel/core 1.2.6、superdough 1.3.0），全部在真实运行时上验证过。

### 2.1 `$:` / 具名标签 / `stack()`

- 两者都表示**同时发声**。
- **`$:` 是语句**，只能写在顶层。
  - transpiler 会把 `name: pat` 改写成 `pat.p('name')`，REPL 在求值时把所有注册过的模式叠加起来。
  - 名字中含 `$` 时会自动编号，所以可以写多行 `$:`。
  - 名字以 `_` 开头或结尾表示静音。
  - REPL 还提供 `all(fn)`、`each(fn)`、`hush()`、`setcpm`。
- **`stack()` 是表达式**：能嵌套、能赋值给变量、能整体接效果（如 `stack(...).room(.3)`），也能放进 arrange 的段落里。
- 播放器和 validate 的预演运行都已经支持 `.p()`，见 [strudel.ts](../src/services/strudel.ts) 中 validate 运行代码的部分。

### 2.2 `arrange`

- 实现是 `arrange(...sections)`：每段先 `fast(n)`，按时长加权拼接，再整体 `slow(总长)`。
- **整首按总 cycle 数循环播放**，不是只播一遍。
- **段内时间在重复时接着往下走**，不会从头开始。例如 `arrange([2, note("<a b c d>")], [2, note("e")])` 依次播出 `a b e e c d e e`。

### 2.3 注释

Strudel 本身完全忽略注释，`@layer` 只是本项目解析器的约定。

---

## 3. 代码形态

### 3.1 两种写法

"同时"和"先后"是两个独立的维度：`$:`、`stack` 管同时发声，`arrange`、`cat`、`<>`、`pick`、`mask` 管先后顺序。按哪个维度组织代码，就得到两种写法。

| 写法 | 是否必需 | 写法要点 | 适合读什么 |
| --- | --- | --- | --- |
| 以轨道为主 | **必需** | 每件乐器一条轨道，用 `@layer` 命名，轨道自带时间线：`.mask("<0@8 1@24>")`、`"<a!8 b!16>".pick({...})` 等。用 `stack` 或 `$:` 写 | 每件乐器在全曲里怎么进出、怎么变 |
| 以段落为主 | 可选 | 段落写成变量：`let verse = stack(/* @layer drums */ ..., /* @layer bass */ ...)`，最后 `arrange([8, intro], [16, verse], ...)` | 每一段由哪些乐器组成、整首歌的结构 |

### 3.2 轨道写法的两种形式

**`stack` 形式（默认）**：一个顶层 `stack(...)`，每个参数是一条轨道。和现在的写法一样，现有代码不用迁移。

```js
// house | BPM: 124
setcpm(124/4)
let chords = chord("<Am7!8 F^7!8>").dict("ireal")
let form = "<0@8 1@24>"          // 共享的时间线，各轨道引用同一份

stack(
  /* @layer drums */
  // 四拍底鼓，第 9 个 cycle 进
  s("bd*4").mask(form),
  /* @layer bass */
  n("0 ~ 0 7").set(chords).voicing().s("sawtooth").lpf(600)
).room(.2)                       // 整首统一加效果
```

**`$:` 形式（曲子很简单时）**：每条轨道一句 `/* @layer NAME */ $: ...`。

```js
setcpm(120/4)
/* @layer drums */
$: s("bd*4, ~ sd")
/* @layer bass */
$: note("<c2 eb2>").s("sawtooth").lpf(500)
```

**怎么选**（写进提示词，由 agent 判断）：

- 用 `$:`：短循环、即兴草稿、几条轨道各自独立，不需要整首统一处理，也没有长的段落时间线。
- 用 `stack`：其余情况，特别是要对整首加效果或整体 `mask`、`gain`，曲子较长、要用共享时间线，或者打算同时写段落写法。
- 两种形式不能混用：同一份代码里既有 `$:` 又有顶层 `stack` 时归为 `freeform`，validate 报错并要求选一种。

**两种形式共同的规则**：

- 轨道名只来自 `@layer`。不用具名标签（`drums:`）。
- 轨道之外允许 tempo 语句和共享的 `let` / `const`：和声源、可复用的音色函数，以及共享的时间线字符串（`let form = "<0@8 1@24>"`）。
- 一条 `@layer` 对应一个编曲角色。几个音色组成的一组鼓算一条轨道，在轨道内部用 `stack` 或 `,` 合起来。
- 单条轨道内部可以用任何 Strudel 表达式，包括 `arrange`、`pick`、`stack`。
- 各轨道的循环周期应一致，或都能整除全曲总长（见 §3.5）。

### 3.3 什么时候提供段落写法：编排复杂度标准

**标准**：把一个完整循环按"同时在发声的轨道集合"切分，凡是这个集合变化的地方就是一个分界；短于 4 个 cycle 的变化（过门、短暂停顿、每 8 个 cycle 一下的镲）并入相邻的段，不单独算。切出来的**配器段落数 ≥ 3**（例如 intro → 主体 → outro）时，code panel 提供 `arrange()` 版本；少于 3 段时不提供。

- 依据的是实际发声，不看代码怎么写：`mask`、`pick`、`<>`、gain 归零造成的进出都算；一个音按住跨过几个 cycle，这几个 cycle 都算在发声。
- 实现：[arrangement-sections.ts](../src/lib/arrangement-sections.ts) 用 `queryLayerEvents` 查询每条轨道在一个循环里的事件（最多 256 个 cycle），按上面的规则切段。
- 用途：达到标准时，code panel 才提供切换到 `arrange()` 版本的按钮（§4.5）。validate 不检查这一项，session agent 也不写段落写法。
- 为什么是 3 段：两段通常只是"某几件乐器在某处进来"，轨道写法的 `mask` 已经一目了然；三段起才有完整的建立—发展—收束结构，按段落读更清楚。

生成的段落写法里，每个 `stack` 参数照旧用 `@layer` 标注，轨道名与轨道写法一致。

**和 `stack` 形式轨道写法的区分**：顶层 `stack` 的参数只要带 `@layer` 就是轨道；只有不带 `@layer` 的 `arrange(...)` 参数才算段落编排。所以轨道写法里某条轨道内部用 `arrange` 不会被误认成段落写法。

### 3.4 命名与说明

- **身份由名字决定**：`@layer` 名（轨道）、变量名（段落，`let chorus = ...`）。应用靠它们定位轨道和段落。
- **`@layer` 照旧**：`stack` 形式里标在参数前，`$:` 形式里标在 `$:` 前。
- **注释只用来说明**：比如段落的功能、某一层在编曲里的作用。
- commit 里的 `layerNotes` 继续按 `@layer` 名记录，两种写法共用。

### 3.5 轨道写法的已知风险与对策

| # | 风险 | 涉及 | 对策 |
| --- | --- | --- | --- |
| 1 | `$:` 是语句，没法像 `stack(...).room()` 那样对整首加效果，只能逐轨重复，或者用 REPL 的 `all(fn)` | `$:` | 需要整首处理时用 `stack` 形式。`all`、`each` 在 validate 和播放器里是否可用要先实测（§6）；可用前，validate 遇到它们报错，提示改用 `stack` 形式 |
| 2 | `$:` 只能写在顶层，不能嵌套、不能赋值，一组音色拆成几条轨道还是合成一条容易不一致 | `$:` | §3.2 规定一条 `@layer` 对应一个编曲角色 |
| 3 | 下一行以 `(`、`[` 或模板字符串开头时，JS 会把它接到上一条轨道后面，不报错但结果错 | `$:` | validate 静态检查，报出出问题的行 |
| 4 | 全曲时间线分散在各轨道里，改段落长度要改每一条，漏改一条不报错 | 两种 | 提示词推荐共享时间线变量（`let form = ...`，各轨道 `.mask(form)`）；复杂曲子同时写段落写法，结构集中在一处 |
| 5 | 各轨道周期不一致时整首要很久才回到起点（32 和 24 要到 96），进度条和导出时长随之出错 | 两种 | validate 估算每条轨道的周期，最小公倍数大于最长周期时警告 |
| 6 | 事件查询（`queryLayerEvents`）只按 `stack` 参数拆分；`$:` 代码被当成一整段，`.p()` 被换成什么都不做，结果只剩最后一条轨道 | `$:` | 查询时改写 `.p()`：按出现顺序记下每条注册的模式，对应到 `@layer` 名。小票、时长统计和 §4.5 的等价检查都依赖这一项 |
| 7 | `findFailingLayers` 只认 `stack`，`$:` 代码报错时不再标出是哪条轨道；单独运行一条轨道时缺少它依赖的 `let` | 两种 | 改为从乐谱模型取轨道，单独运行时带上 tempo 之外的全部绑定 |
| 8 | `session-scope.ts` 只把 `$:` 当普通标签，`add_layers`、`remove_layers` 依赖 `stack` 参数列表 | `$:` | 编辑范围改为基于乐谱模型，`$:` 形式按语句增删 |
| 9 | `strudel-timing.ts` 匹配声部的正则不认识静音的 `_$:` | `$:` | 时长计算改为基于乐谱模型 |
| 10 | 代码里写 `hush()` 会清掉前面注册过的 `$:` 模式 | `$:` | validate 对轨道写法中的 `hush()` 报错 |

### 3.6 应用的处理

- **播放和编辑的是轨道写法**。代码编辑器里的代码、保存的 `code`、单层编辑的范围都以轨道写法为准。
- **arrange 版本只读、不保存**：切换后编辑器显示并播放它，自动保存暂停，会话里保存的、交给 agent 的始终是轨道写法；开始新一轮、切换会话、预览旧版本或其他地方写入编辑器时自动退出。
  - 轨道写法一改，按钮是否出现会重新判断；arrange 版本按代码内容缓存在内存里，同一份代码来回切换不重复生成。
- **识别**：认得出来的结构启用分层编辑、按轨道显示、按段落改写等功能。认不出来的代码（`freeform`，例如用户手写的代码）照样能校验、能播放，这些功能退化为整段处理。
- **现有代码**：历史会话、引导流程预设、收藏夹和 demo 里的 `stack + @layer` 代码本身就是 `stack` 形式的轨道写法，不需要迁移。

---

## 4. 方案

### 4.1 统一的乐谱模型 `src/agent/score-model.ts`

基于 acorn，取代上面三套识别逻辑。

```ts
interface ScoreModel {
  // tracks：轨道写法；sections：stack + arrange 的段落写法；
  // single：单个表达式；freeform：认不出的结构（含 $: 与顶层 stack 混用）
  shape: 'tracks' | 'sections' | 'single' | 'freeform';
  trackForm?: 'stack' | 'dollar';   // 仅 tracks
  /** stack 形式里接在 stack(...) 后面的整首处理，如 .room(.2) */
  globalChain?: Span;
  tempo: { cps: number; span: Span; kind: 'setcps' | 'setcpm' } | null;
  bindings: { name: string; span: Span; role: 'instrument' | 'section' | 'value' }[];
  tracks: {
    id: string; name: string; span: Span;
    origin: 'dollar' | 'stack-arg' | 'binding' | 'expression';
    muted: boolean;
  }[];
  sections: {
    id: string; name?: string; cycles: number; startCycle: number;
    span: Span; trackIds: string[];
  }[];
  totalCycles?: number;
}
```

- **要识别的形态**：轨道写法的 `stack` 形式（顶层 `stack(/* @layer */ ...)`，可接整首处理）和 `$:` 形式（`/* @layer */ $:`，含静音的 `_$:`）；段落写法（`let` 段落 + `stack` + `arrange`，段落内联写或引用变量）；单个表达式。区分规则见 §3.3。
- **轨道命名的优先级**：`@layer` > 变量名 > 自动编号。具名标签（`drums:`）不是约定写法，出现时归为 `freeform`。
- **兼容旧接口**：迁移期间保留 `parseScore` 作为适配层，从新模型导出旧的 `layers`、`setcpsMatch` 等结构，各模块可以逐个迁移。`stack` 形式的输出和现在完全一样；`$:` 形式的每条轨道也作为一个 layer 输出，`rawStart`/`rawEnd` 覆盖 `@layer` 标记到语句结尾，所以按 layer 工作的模块（流式显示、按层对比）不用改调用方式。依赖 `hasStack` 或按 `stack` 参数重新拼代码的模块（§3.5 第 6–9 条）要单独迁移。

### 4.2 迁移依赖旧解析器的模块

| 模块 | 迁移要点 |
| --- | --- |
| [loop.ts](../src/agent/loop.ts)、[session-inspection.ts](../src/agent/session-inspection.ts) | 给 agent 的乐谱摘要要能描述轨道、段落和时间线 |
| [session-scope.ts](../src/agent/session-scope.ts) | 编辑范围（`layers` / `section` / `parameter` 等）要能覆盖任意形态的轨道和段落 |
| [tools.ts](../src/agent/tools.ts) | `findFailingLayers` 从乐谱模型取轨道，单独运行每条轨道并带上它依赖的绑定（§3.5 第 7 条） |
| [live-code-edits.ts](../src/components/studio/live-code-edits.ts)、[code-diff.ts](../src/lib/code-diff.ts) | 流式显示单层改动、按层对比，都改成以轨道和段落为单位 |
| [App.tsx](../src/App.tsx) | 读取速度、引导流程里新增的层 |
| [strudel.ts](../src/services/strudel.ts)、[strudel-timing.ts](../src/lib/strudel-timing.ts) | `queryLayerEvents` 支持 `$:` 形式（§3.5 第 6 条）；时长计算改为基于乐谱模型（第 9 条）；改速度时替换 tempo 语句；按段落切分时间 |
| [receipt-layers.ts](../src/services/printing/receipt-layers.ts)、[receipt-tracks.ts](../src/services/printing/receipt-tracks.ts)、[share-receipt.ts](../src/services/printing/share-receipt.ts) | `receipt-tracks` 的识别逻辑并入新模型 |

引导流程的预设脚本、收藏夹和 demo 里的示例就是 `stack` 形式的轨道写法，不需要改。

### 4.3 英文知识库与按需查询工具

**知识源：一份数据，生成多个产物**

- **数据来源**：
  - 基础数据从 Strudel 仓库 1.2.6 版本的 JSDoc 自动抽取（官网 reference 页就是由它生成的），覆盖完整，带参数、别名和示例。
  - 再叠加一层人工标注，取材于 `docs/strudel-syntax-reference.md`：陷阱、在 superdough 里无效果的参数、编曲配方。
  - 新增一章"程序结构"，讲清楚：
    - 语句和表达式的区别。
    - `$:`、具名标签和静音。
    - `all`、`each`、`hush`。
    - `stack`、`arrange`、`cat`、`pick`、`inhabit`。
    - 变量和函数的用法。
    - `setcpm` 和 `.cpm()`。
    - arrange 的循环和段内时间规则。
- **生成脚本** `scripts/generate-strudel-knowledge.ts` 输出结构化 JSON，再从它生成：
  - 提示词常驻层里的函数索引。
  - `strudelDocs` 工具的数据。前端在第一次查询时再动态加载，不占首屏的包体积。
  - codex skill 的 `strudel-api.*.md`（等 skill 重写时复用）。
- **测试**：
  - 所有示例都在真实运行时上跑一遍。用 vitest 运行，因为它配置了 @kabelsalat/web 的别名，直接用 node 导入会失败。
  - 索引里的每个名字都必须能在 evalScope 里找到，或者明确标为不存在。
  - 记录对应的 Strudel 版本；依赖升级后测试失败，提醒重新生成知识库。

**提示词常驻层（约 3–4k token）**

- **心智模型**：
  - cycle 的概念。
  - 结构由左边的模式决定。
  - 信号只在音开始时取值一次。
  - orbit 决定混响和延迟是否共享。
  - 同时与先后是两个独立的维度。
- **mini-notation 完整表**。
- **约 10 条最致命的静默陷阱**，即 §1.1 列出的那几类。
- **代码形态的选择原则**：§3.1 的表格、§3.2 的 `stack` / `$:` 选择、§3.3 的段落写法取舍，加上 §3.4 的命名要求。
- **按类别分组的函数名索引**：约 250 个名字，只列名称、不写说明。agent 先要知道有什么，才会想到去查。
- **一条使用原则**：不确定参数含义，或要用本轮还没用过的函数时，先查再写，并且一次批量查完。

**`strudelDocs` 查询工具（只给 session agent）**

```ts
strudelDocs({
  topics?: ('program-structure' | 'pitch-harmony' | 'effects-orbit' | 'modulation' | 'arrangement-recipes' | ...)[],
  functions?: string[]   // 例如 ['arrange', 'duckorbit', 'voicing']
})
```

- **函数条目**包括：签名和别名、一句话语义、1–2 个跑通过的示例、陷阱、相关函数。
- **主题**对应知识库的各章，适合在规划阶段一次性读入。
- **查不存在的名字**时，返回"本运行时不存在"并给出最接近的真实函数名，在 `setCode` 之前就拦下凭空编造的 API。
- **不做向量检索**：函数名是一个封闭集合，按名称精确查就够了。
- **批量查询**：每次查询占一轮迭代（上限 30 轮），所以工具要支持一次查多项。预计一次运行查 1–2 次，共 1–3k token。

### 4.4 validate：静默失败警告，以及应用限制的唯一出口

**新增警告类**（不算报错，每条都附上对应的知识库条目名）：

- **静态检查**：
  - `scale("… …")` 里出现空格。
  - 对 note 或 n 模式用 `.add(数字)`。
  - `n()` 后面既没有接 scale 也没有接 voicing。
  - 用了在 superdough 里无效果的参数（chorus、squiz 等）。
  - 同一个 orbit 上的几条轨道写了不同的 room/delay 参数。
  - 轨道写法的结构问题（§3.5）：`$:` 与顶层 `stack` 混用（报错）；`$:` 形式里行首的 `(`、`[`、模板字符串续行（第 3 条）；`hush()`（第 10 条，报错）；`all`/`each` 实测可用前报错并提示改用 `stack` 形式（第 1 条）。
- **运行时检查**：对每条轨道查询前几个 cycle，报出：
  - 没有任何音的轨道。
  - 有音色但没有音高的轨道。
  - gain 是 NaN 的轨道。
  - 各轨道周期不一致且不能整除全曲总长（§3.5 第 5 条）。
- **可选 `inspect`**：每条轨道返回一行事件预览（如 `lead: c4 e4 g4 ~`）。agent 对某个函数行为没把握时可以直接看运行结果。

**应用限制**：知识库里不写项目约束，所以应用实际拦截的写法必须由 validate 给出清楚的报错和替代写法，否则 agent 会照着知识库自由使用。需要逐条确认放开还是保留拦截，见 §6。

`TIDAL_ONLY_API_ERROR` 的正则只保留 `by`。

### 4.5 arrange 版本（显示与试听功能）

**设计变更（2026-11-29）**：最初的方案让 session agent 在 `setCode` 里同时提交段落写法，并由 validate 检查两份代码的发声是否一致。实测中模型几乎从不写，强制要求后又难以写出完全一致的版本。现在改为由应用按需生成，session agent 只写轨道写法：`setCode` 的 `sections` 参数、两种写法的对照检查、消息上保存的 `sectionCode`、给 agent 的段落写法上下文都已移除。为兼容存量数据，云同步的消息白名单仍接受旧消息里的 `sectionCode` 字段，但不再传递。

**生成：固定脚本**（[arrange-view.ts](../src/services/arrange-view.ts)、[mini-slice.ts](../src/lib/mini-slice.ts)），不需要 agent。写法参照 [featured-after-hours.strudel.js](../src/lib/featured-after-hours.strudel.js)：速度和共享绑定之后分三部分。

1. **音色**：每条轨道一个 `const motif = p => n(p).set(chords)…`，只放各段相同的部分（音色、效果、调制信号、共享和声）。
2. **段落**：用 §3.3 的段落检测把一个循环（T 个 cycle）切成配器段落，每段 `let intro = stack(motif("<…>").gain(0.2), …)`，只写这一段自己的音符和随段变化的参数。
   - 切的是 mini-notation 文本：顶层 `<a b@2 c!3>` 按 cycle 取出这一段对应的子项；子项里的内层交替（`[0 <2 3>]`）写成这一遍实际取到的值；重复的部分缩短到最短周期（12 个 cycle 的四和弦循环仍写成 `<Fm9 Db^7 Ab^7 Eb^7>`）。
   - 音符作为音色的参数传入；`gain`、`lpf` 这类控制参数在段落里覆盖（`.gain(...)`）；在这一段里全开的 `mask` 直接去掉；其他按顺序起作用的方法（如 `.set(chords)` 的和声随段不同）作为音色的额外参数。
   - 各段切出来相同的内容放回音色里。
   - 段落注释写成“名称 · 第 a–b 小节 · 功能 · 配器”（1 cycle = 1 小节，cycle 0 是第 1 小节）。功能来自命名调用；没有命名时按进出的乐器推断（前奏、推进、全编制主段、回落、尾声，并写明哪些轨道进入或退出）。
3. **编排**：`arrange([长度, 段落], ...)`，原来接在 `stack(...)` 后面的整首处理（如 `.room(.2)`）接到 `arrange(...)` 后面。

**一致性**（只要求曲式结构相同，不要求逐遍对齐）：arrange 版本精确重现**一遍**曲式（T 个 cycle），之后像歌曲一样整遍重复。轨道写法里如果交替的长度和 T 对不齐（例如 36 个 cycle 的曲式里有 8 步的动机），原曲后面几遍的变体顺序会和第一遍不同，arrange 版本则每遍都和第一遍一样。校验时把 `sine`、`perlin`、`rand` 等连续信号固定为常量：段落从头计时后这类慢调制的相位会变，不算差异；音符、音色和各段音量必须完全一致。另外允许 `.late()` 把音推过段落切点时产生的裁切（见 `compareTrackSignatures`）。

**兜底**：切不干净的轨道（随机 `?`/`|`、`<a b>*2` 这类变速交替、和 cycle 编号绑定的变换等），或切完后校验不通过的轨道，整条表达式作为音色，在段落里写成 `voice.ribbon(起点, 长度)`；起点对齐时再去掉 `ribbon`。每条轨道单独校验，最后整首再校验一次；失败时不提供 arrange 版本。

用时：7 条轨道、36 个 cycle 的曲子约 0.5 秒。

**命名：一次可选的模型调用**（[arrange-labels.ts](../src/lib/arrange-labels.ts)）：不带工具，只为脚本已经切好的段落返回名字和一句说明（JSON），由脚本填成 `let intro = ...` 和段落注释，代码结构不变。调用失败、超时（8 秒）或在演示模式下，保留 `part1`、`part2` 和事实性注释。命名在代码显示之后到达，到达时无缝替换。

**界面与状态**（[useArrangeView.ts](../src/hooks/useArrangeView.ts)，在 App 中接入）：

- 当前轨道写法达到标准时，CodePanel 右上角出现"轨道 / 段落"切换按钮；正在流式输出、预览旧版本时不显示。
- 切到"段落"：编辑器换成 arrange 版本并设为只读；如果正在播放，用 `update()` 热替换，音乐不中断；Strudel 的发声高亮随之落在 arrange 版本上。
- 切回"轨道"：编辑器恢复轨道写法，同样热替换播放。
- 切换期间，自动保存暂停；会话保存、跨会话切换的保存、播放前的保存、桥接状态、交给 agent 的代码都使用轨道写法（App 里的 `draftCode`）。

---

## 5. 落地顺序

| 阶段 | 内容 | 依赖 | 状态 |
| --- | --- | --- | --- |
| 0 | 修正 v28 的事实错误（§1.1）和 `TIDAL_ONLY_API_ERROR`，同步更新测试并重新生成 skill references | 无 | 已完成 |
| 1 | 统一乐谱模型：识别轨道写法的 `stack` 和 `$:` 两种形式、段落写法；`parseScore` 适配层；覆盖各种形态的示例快照测试。只改识别逻辑，行为不变 | — | 已完成：[score-model.ts](../src/agent/score-model.ts)（含 `trackForm`、`globalChain`、混用识别、REPL 调用）、`parseScore` 适配层、`$:` 流式预览 |
| 2 | 迁移 agent 侧：乐谱摘要、编辑范围（§3.5 第 8 条）、失败定位（第 7 条）、`$:` 的事件查询（第 6 条）、`setCode` 的 `sections` 参数和两份代码的等价检查、§4.4 里轨道写法的结构检查 | 1 | 已完成：第 6、7、8 条；结构检查（混用、`hush`/`all`/`each`、续行）；`sections` 参数（已放进工具 schema）、等价检查（`compareTrackViews`）、`sectionCode` 随 commit 交出、`initialSectionCode` 传入；给 agent 的首条消息和 Router 的会话查看都附上段落写法及其段落结构 |
| 3 | `sectionCode` 的保存和读取（含 `llm.ts` 传入 `initialSectionCode`）；CodePanel 的 toggle 和只读视图；迁移 UI、时间（第 9 条）和小票相关模块 | 1、2 | 已完成：消息上保存与按代码解析；Router 路径和旧的直接执行路径都把当前段落写法传给 agent（直接执行路径只在能取到会话快照时），commit 后写回消息；CodePanel 右上角 toggle 和只读高亮视图（流式预览期间隐藏，报错提示让到 toggle 下方）；时长计算识别 `_$:`；小票的轨道时段支持 `$:`。适配层的去留见下方"实施中改变的决定" |
| 4 | 英文知识库、生成脚本和示例测试、`strudelDocs` 工具、validate 的警告和 `inspect` | 可以和 1–3 并行 | 已完成：[generate-strudel-knowledge.ts](../scripts/generate-strudel-knowledge.ts)（`npm run gen:strudel-knowledge`，从已安装包的 JSDoc 抽出 426 个函数）、[annotations.ts](../src/agent/knowledge/annotations.ts)（英文分类索引、陷阱、不存在与无效果的名字、11 个主题）、[knowledge/index.ts](../src/agent/knowledge/index.ts)（按名字/别名查询、相近名字建议，JSDoc 数据懒加载为单独的 chunk）；知识库测试在真实运行时上跑所有手写示例和主题代码、全部 JSDoc 示例（只跳过 3 个引擎设置类函数）、核对索引名字存在与版本号；`strudelDocs` 工具；validate 通过时附带 `warnings`（[code-warnings.ts](../src/agent/code-warnings.ts) 的静态检查 + `inspectTracks` 的运行时检查 + 轨道周期对不上）和可选的 `inspect` 预览 |
| 5 | 新开一个提示词版本：速查表换成常驻层加函数索引；写入两种写法的要求、轨道写法 `stack` / `$:` 的选择原则、共享时间线的推荐写法和段落写法的取舍原则；eval 加入长曲子、两种写法、orbit/arrange/voicing/sidechain 的用例，对比通过率、每次运行的 token 消耗和查询次数 | 2、3、4 | 已完成：[v29](../src/prompts/versions/v29.ts) 已切为 active（中英文同步，函数索引以字面量写入，版本冻结后不随知识库变化）；session-execution 提示词补上 `$:` 形式的增删层；skill references 已重新生成，skill 前言说明 `strudelDocs` 在 skill 里不存在；eval 新增 TC-013～TC-018，评分规则改为只把 `by`/`whenmod` 算作不存在的 API、速度识别 `setcpm`。未做：对比通过率和 token 消耗需要用 API key 实际跑 eval |

**切换写法的时机**：第 1–3 阶段完成之前，提示词继续只要求 `stack + @layer`（它本身就是 `stack` 形式的轨道写法），不放开 `$:` 形式和段落写法，避免 agent 写出 UI 还不认识的结构。（已满足，v29 在阶段 1–4 完成后放开。）

**实施中改变的决定**：

- **保留 `parseScore`，不删适配层**。它基于容错的扫描，能处理流式输出和手改过程中不完整、无法解析的代码（流式预览、按层对比都依赖这一点），而基于 acorn 的乐谱模型只能处理完整代码。现在的分工是：完整代码的结构判断走乐谱模型，`parseScore` 在轨道写法的 `$:` 形式上转用乐谱模型的结果，在其余情况下保留原来的容错扫描。
- **`receipt-tracks` 保留独立实现**。它识别的是手写编曲里"乐器写成函数"的结构（`koto(...)`、`drums(...)`），乐谱模型把这类代码归为 `freeform`，并入没有收益。
- **`session-scope` 在原实现上扩展**，支持 `$:` 轨道的命名、增删和单层编辑，没有改写成基于乐谱模型。行为已有测试覆盖，重写只换实现不换行为。
- **eval**：原有的 `scripts/eval/agent-runner.ts` 内联了一套旧的提示词和工具（`setTempo`、`addLayer` 等），它的分数不能用来比较提示词版本。为此新增了真实提示词评测 [scripts/eval/real](../scripts/eval/real/)：用指定版本的系统提示词、真实工具（含 validate、`strudelDocs`、两种写法的检查）和真实 agent 循环，通过任意 OpenAI 兼容接口（默认 OpenRouter）调用模型，在 vitest 环境里运行（`EVAL_REAL=1 npm run eval:real`，配置见文件头）。报告逐用例、逐版本列出是否提交、是否通过校验、规则分、代码形式、是否有段落写法、警告数、`strudelDocs` 调用次数、轮次和 token 消耗。`tests/eval-real-harness.test.ts` 用脚本化的模型在普通测试里覆盖这套评测流程。

**测试要求**：每个迁移过的模块至少各加一个 `stack` 形式、一个 `$:` 形式和一个段落写法的用例。

---

## 6. 待确认

- **应用限制逐条确认**，每条决定放开还是由 validate 拦截并给出报错：
  - **音色白名单**：`user`、`one`、`z_*`、`wt_*` 在 Strudel 里存在，但不在 `BUILTIN_SYNTHS` 里；外部 `samples(...)` 也受限。
  - **可视化函数**：`strudel.ts` 支持 `.punchcard()`、`.pianoroll()`，旧文档里写的是禁用。
  - **外部 I/O**：`midi`、`osc`、`mqtt`、`csound`、Hydra、`mousex`、`keyDown` 等。
  - ~~**`all` / `each`**~~ 已确定：继续由 validate 拦截，提示改用 `stack` 形式（§3.5 第 1 条）。实测结果：播放器的 REPL 会注入并正确应用它们（`all` 作用于叠加后的全部 `$:` 模式，`each` 作用于每一条）；但应用自己的分析——按轨道的事件查询、`inspect`、两种写法的等价检查、报错时单独运行轨道——看到的都是变换之前的轨道，放开后这些结果会不准。整首处理用 `stack(...).method()` 能写出同样的效果。
- ~~**用户手改轨道写法后的段落写法**~~ 已不适用：arrange 版本不再由 agent 写入和保存，每次从当前轨道写法生成。
- ~~**改曲时能否换形式**~~ 已确定：`$:` 形式整体改写成 `stack` 形式只在整体重写类的编辑范围里允许，单层编辑保持原形式。

---

## 7. 首轮真实模型评测（2026-11-29）

用 `deepseek/deepseek-chat`（OpenRouter）在 9 个用例上各跑一次 v28 和 v29，完整报告见 [scripts/eval/review/real-2026-11-29.md](../scripts/eval/review/real-2026-11-29.md)。每个用例只跑了一次，样本很小，下面的结论只能当方向参考。

| 版本 | 提交 | 通过校验 | 平均规则分 | 平均输入 token | 平均 strudelDocs 调用 |
| --- | --- | --- | --- | --- | --- |
| v28 | 7/9 | 7/9 | 35.6 | 41k | 0 |
| v29 | 7/9 | 7/9 | 58.9 | 45k | 0.33 |

**发现**

- **一个早已存在、validate 没拦住的问题**：模型经常把各层写成多个并列的顶层表达式，没有 `stack(...)` 也没有 `$:`。Strudel 只播放最后一个表达式，前面的层全都不发声，但这样的代码能通过校验。v28 提交的 7 首里有 6 首是这样（规则分只有 20 的原因也在这里），v29 有 3 首。已修复：validate 现在把这种情况当作结构错误，提示改成一个 `stack(...)` 或给每条轨道加 `$:`；`samples(...)` 这类设置调用不算在内。
- **v29 的提升主要来自 `$:` 形式**：v29 有 4 首写成了 `$:` 形式，这些曲子每条轨道都会发声。但模型在完整曲子（TC-001）上也选了 `$:`，没有按提示词默认用 `stack`。
- **没有一首写了段落写法**，包括明确要求 intro / 主歌 / drop / outro 的 TC-013（v29 这次没有提交）。
- **未提交的 4 次（每个版本 2 次）都是同一个原因**：模型把代码或计划写进正文，没有调用工具。这和模型或供应商的工具调用能力有关，两个版本都出现，不是 v29 引入的。
- **按需查询用得少**：v29 只有 3 次运行调用了 `strudelDocs`；平均输入 token 多约 9%。
- **其他校验报错**：编造的采样名（`epiano`、`acoustic_bass`、`RolandTR808_rs`）被 validate 拦下，模型随后改正。

**已修复**（评测之后）：

- 多个并列的顶层模式只有最后一个发声：validate 报结构错误（见上）。
- 模型把代码或工具调用写进正文、导致整轮没有提交：agent 循环现在会提醒一次，请它直接调用工具；正文里出现代码块、带 `"code"` 字段的 JSON、写成文字的工具调用时触发；在 Router 委派的执行中，还没写代码就输出一大段计划也会触发。普通的文字回答不受影响，每轮最多提醒一次。
- 评分脚本：规则分满分实为 120（文档原写 100），已在 README 和报告里标明；`bassLpf`、`hhGain` 原来只认 `.lpf(300)` 这种裸数字，现在也认 `"300:4"`、`"<250 400>"` 这样的引号值和模式，要求其中每个值都达标。

**下一步建议**：修复后用更多次数重跑（每个用例 3 次以上），并换一个工具调用更稳定的模型做对照；如果模型仍然很少写段落写法、在复杂曲子上也用 `$:`，再在 v29 里加强这两处的引导。

