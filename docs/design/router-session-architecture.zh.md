# oddeNova Router 与 Session Agent 架构

Router 是正式对话和本地调试页的唯一对话出口。它处理每条用户消息，负责理解意图、读取素材、确认目标和组织回复。Session 接收 Router 已经明确的任务，自己决定音乐实现和代码改法：有音高的声部和鼓先写成谱子，由程序逐音翻译成 Strudel 代码。谱子随版本保存在代码旁边，用户手改代码后由程序同步回谱子（见 `score-code-sync.zh.md`）。

```mermaid
flowchart TD
    Input["用户消息、图片或哼唱"] --> Router{"Router · 判断意图"}
    Context["对话历史、作品状态与可编辑目标"] --> Router

    Router <-->|"读取素材（每轮最多 6 次）"| Reads["读作品、网页、图片、哼唱"]
    Router -->|"闲聊或需要澄清"| Output["Router · 组织面向用户的输出"]
    Router -->|"只读查询或试听"| Inspect["读取当前和上一版作品、候选音色"]
    Inspect -->|"作品证据"| Output

    Router -->|"创作或修改"| Session["Session Agent · 按任务实施，自己决定改法"]
    Session -->|"调用工具"| Tools["查风格卡与文档、搜索音色、读谱、写谱、写入与校验代码"]
    Tools -->|"工具结果"| Session
    Session -.->|"结构化进度"| Output
    Session -->|"候选版本"| Runner["运行器 · 检查回合与版本基线"]
    Runner -->|"通过"| Save["保存修订与谱子记录并尝试播放"]
    Save -->|"实际保存与播放结果"| Output
    Runner -->|"拒绝"| Output

    Output --> Chat["对话界面 · 流式回复、进度与最终回执"]
```

## 一轮如何运行

1. 运行器保存原始消息，取得当前代码、版本、谱子记录、历史和附件引用。重试沿用目标用户消息 ID。Router 读取这些资料和可编辑目标清单。附件不预先处理：哼唱只附录音，图片只附编号，由 Router 按需读取。心情生成同样经过 Router，AirJelly 上下文作为实施参考交给 Session。离线演示使用预设 Router 决策。
2. Router 先用读取工具了解作品和素材（见下文“Router 的读取工具”），再直接回复、请求只读查询，或通过 `executeSession` 交出一项明确的音乐任务。只读证据含当前和上一版本，Router 根据证据作答。
3. 一轮开始时，程序先把用户手改的代码与谱子记录对齐，同步结果交给 Session。Session 读取任务说明、基线代码及附件参考，按需查资料（风格卡、函数文档、音色、谱面图片），再构思并写谱，校验通过后提交。写法见下文“Session 怎样写曲子”。意图、澄清和给用户的选项由 Router 决定。
4. 音乐代码验证通过后，运行器检查当前回合、用户消息和版本基线，再保存修订和这一版的谱子记录。当前会话尝试播放。回执按同一修订 ID 更新真实的播放结果。
5. 简单回执由 Router 层根据结果生成。需要说明取舍或分步选项时，Router 根据结构化状态和可核对的版本证据撰写回复。综合回复失败时显示标准回执。Session 的文字说明留在调试记录。

## 任务交接

Router 用两个工具结束判断：

- `inspectSession` 读取当前和上一版作品作为只读证据。用户想试听、比较音色时带 `includeSoundCandidates`，返回可在对话里直接播放的候选音色；空白作品只提供这一用途。
- `executeSession` 交出一份任务说明：
  - `instruction`：要达到的听感、用户希望保留的部分，以及分步创作时这一步的位置（方向草稿、某个声部或某段曲式的发展、收尾）。
  - `needsSynthesis`：结果是否需要 Router 再综合成回复。
  - `sampleCandidateId`：用户在试听后选定的候选音色。

怎么改代码由 Session 决定，Router 不指定修改范围。任务说明附带当前音层和段落的 ID。Router 读到的素材（图片识读、哼唱转写、网页资料）完整放进任务说明；Router 自己判断时只看摘要。

## Router 的读取工具

Router 在作答或派单前最多读取 6 次，读取结果留在对应的用户消息上，后续回合可以再用：

| 工具 | 作用 | 何时提供 |
|---|---|---|
| `pieceOverview`、`pieceContour`、`pieceNotes`、`pieceTime` | 读当前作品：速度、小节与时长、各层音色与音域、作曲时的段落计划；逐小节的发展；某几小节的音符；小节与时间互换（`piece-query.ts`、`piece-form.ts`） | 有作品时 |
| `webSearch` | 带来源的网络搜索：歌曲、艺人、风格、乐器等外部事实 | provider 支持搜索时 |
| `readWebPage` | 打开网页，读正文、文字谱，并挑出谱面图片（`server/score-reader.ts`） | 可以读网页时 |
| `readImage` | 让视觉模型按指定关注点读用户附的图片 | 对话里有图片时 |
| `readHumming` | 转写用户的哼唱：音符、节奏、休止、估计的速度和拍号、旋律风格 | 对话里有哼唱时 |

## Session 怎样写曲子

谱子决定音乐，Strudel 负责演奏。Session 的工具按一轮工作的顺序排列：

| 阶段 | 工具 | 作用 |
|---|---|---|
| 查资料 | `styleGuide` | 读风格卡（律动、和声、旋律、鼓、配器、曲式、反模式）和范例谱子；目前只有 city-pop 一张卡，只在简报点名或明显指向该风格时读 |
| | `strudelDocs` | 按函数名和主题查 Strudel 用法，一次查全 |
| | `searchSamples` | 按声部和听感批量检索音色；由独立的选样模型在标注目录里挑候选（`src/agent/sample-retriever.ts`），读完风格卡后的下一轮再查 |
| | `readScoreImage` | 逐小节识读 Router 网页调研里找到的谱面图片；只在简报带有网页调研时提供 |
| 写 | `writeScore` | 交 `plan`（form 结构：段落与小节数，可选和声、主旋律声部和要核对的音）、`abc`（有音高的声部）和 `drums`（鼓谱）。程序逐音翻译成轨道，同名声部替换原音层；返回逐小节的音高读数（`score-readout.ts`）和改动前后实际发声的差异（`sounding-diff.ts`），供 Session 核对 |
| | `setCode` | 写整份代码：新作品或重新组织整首 |
| | `editCode` | 只交改动部分（改写或增删音层、段落、共享声明、速度），程序拼进当前草稿，没提到的音层逐字保留；每次返回更新后的 ID，可以连续调用 |
| 校验与提交 | `validate` | 语法和沙箱试运行，附带 warnings；`inspect` 可查看每条轨道第一个发声小节的事件 |
| | `commit` | 结束本轮：一句改动说明、每层的小票说明、3–5 条下一步建议；结果与简报不一致时用 `deviation` 说明原因和差异 |
| 辅助 | `reportArrangement` | 只在 Router 委派时提供，向用户报告构思和下一步 |

几条约束保证“代码演奏的就是谱子”：

- **确定性翻译**：ABC 谱子和鼓谱由程序逐音、逐格翻译（`abc-score.ts`、`drum-grid.ts`），翻译时按拍位、乐句和乐器族加入演奏起伏与起音、余音。
- **对谱检查**：`writeScore` 报告拍数不齐、声部不等长、鼓谱与谱子小节数不同、谱子与 plan 不一致、调外音和强拍非和弦长音（`score-plan.ts`、`score-tonality.ts`）。这些检查只核对谱子是否自洽，不评判音乐。
- **代码完整性**：`validate` 拒绝随机手段（`sometimes` 一族、`degradeBy`、`choose`、`rand`、mini-notation 的 `?` 和 `|`）、被手改的谱子轨道和直接手写的鼓（`score-integrity.ts`），并对“不报错但听感不对”的写法给出 warnings（`code-warnings.ts`、`performance-warnings.ts`）。
- **Strudel 直接写的部分**只剩噪声、音效这类不按音高、不按鼓点写的声音，以及整首的混音处理。
- **按实际发声写新声部**：给已有音层配新声部时，程序读出各层实际演奏的节奏和音高（`groove.ts`），不靠模型从源码猜。

Router 委派的任务只在写谱和修问题的轮次开启思考（`thinkingRounds: 'writing'`），查资料的轮次不思考。一轮最多 30 次迭代，提示词按约 14 轮规划。

## 谱子与代码同步

谱子是音符的源头，代码是实际播放的东西，两者按版本成对保存（`score-source.ts`）。音符主体归谱子管，主体之后附加的方法链（外壳）和手改的逐音数值（覆盖）归代码管。用户手改代码后，下一轮开始时程序逐层判断归属：能按小节写回的改动写回谱子，写不回的层整段重写成谱子声部，或留给代码。Session 拿到同步结果，按归属决定改谱子还是改代码。谱子是内部机制，回复里不提。完整设计和实施状态见 `score-code-sync.zh.md`。

## 提示词组成

所有 agent 的提示词集中在 `src/prompts/`，目录说明见 `src/prompts/README.md`。

| 调用 | 提示词 |
|---|---|
| Router 判断与派单 | `router.ts` 的 `ROUTER_PROMPT` |
| Router 回复与进度 | `ROUTER_RESULT_PROMPT`、`ROUTER_PROGRESS_PROMPT`，加载完整人格（`persona/oddenova.ts` 或自定义人格） |
| Session | 版本化的系统提示词（`active.ts` → `versions/v35.ts`）+ 委派时追加的 `session-execution.ts` |
| 选样模型 | `sample-search.ts` |

Session 系统提示词由基础版本和模块组装：`versions/v35.ts` 只写通用部分（身份与 Router 契约、语言、工作流程、迭代预算、Commit 规则）和组装顺序；选择采样、作曲与编曲、音色设计、Strudel 速查表、工程合法性检查在 `modules/` 中，中英文并排。版本还声明 `writeScore` 的 plan 结构（`PLAN_SHAPE`，v35 为 form）。知识类改动直接改模块，改通用部分或模块组成才建新版本，流程见 `docs/ai/edit-system-prompt.md`。风格卡（`src/agent/styles/`）和函数文档（`src/agent/knowledge/`）由工具按需返回，不在常驻提示词里。

## 模型路由

每次模型调用带上自己的角色：`router`、`session`、`samples`（选样）、`humming`（哼唱）。用户自带 key 的 provider 直接调用；官方体验经 `api/official/v1/chat/completions.ts` 代理，按角色选模型（`server/official-model-route.ts`）：管理员控制台 `/console` 的设置优先，其次是 `OFFICIAL_<ROLE>_MODEL` 环境变量，都没有时发往 DeepSeek。网页调研、谱面识读、哼唱转写另有官方工具端点（`api/official/v1/tools/`）。调试记录标出每次调用实际作答的模型。

## 对话与诊断

- Router 的用户回复、四类进度和执行回执进入对话。
- Session 的流式推理、实施旁白、工具参数及返回错误沿内部通道处理。用户停止后，未提交的候选丢弃，已经保存的回执仍可读。
- `/local-tools/agent-workflow` 左侧运行与产品一致的对话边界。右侧展示实际的委派、模型与工具调用、提交、播放和回执。模型原生推理字段留在 provider 协议内部。
- 历史会话保留已保存的记录。此边界适用于新回合。会话和代码的存储结构继续支持历史修订、撤销和重放。

## 思考期间的四类进度

| 类型 | 事实来源 | 对话呈现 |
|---|---|---|
| 规划 | Router 读取素材、曲式规划、音色搜索，或 Session 通过 reportArrangement 声明下一步 | 一句具体的行动与听感目标 |
| 工具 | 实际调用及结果，如读网页、读谱、哼唱分析、采样查询、写入草稿和验证 | 工具图标和操作标题，展开查看调用细节 |
| 构思 | Session 单独提交的音乐决策摘要，涵盖配器、调性、曲式和结构选择 | “构思”和本次决策的耗时，展开查看独立文本窗 |
| 实操 | 写入工具（writeScore、setCode、editCode）改动草稿后，比较修改前后的声部或可识别段落 | 回复时把操作标题放到顶部，具体操作直接显示。结束后汇入一个“编曲”折叠模块 |

新回合开始时，用户气泡和阶段动画一起向上滚动。内容超出可见区域后，对话跟随输出末尾，阶段动画吸顶。工具和构思在回复时展开。回合完成后，进度统一收在「思考过程」内，校验、写码和提交等代码工具归到其中的「完成」。Router 撰写用户回复时可以流式预览，阶段和预览文本只在当前回合内保留。

Session 报告选择及取舍，Router 将其改写成面向用户的短摘要。实际参数与操作从草稿差异获得，保存在实操项。模型原生推理仍在模型协议内处理。Router 对事件分批、按发生顺序呈现，进度生成和 Session 实施并行。进度请求失败或回合取消时，未发布的更新会丢弃，最终回执继续按执行结果处理。

路由判断、任务交接和 Session 系统提示使用中性指令。Router 撰写用户回复、进度和综合答复时加载完整 Persona。内置角色按应用语言加载，自定义角色使用保存的提示词。纯对话先获得中性草稿，最终回复以用户当下的意图为准。简单问候留给用户开启话题。表达请求失败时使用草稿，工作流查看器会记录这次回退。


## 代码位置

- `src/agent/router.ts` 负责路由协议、读取工具和对话，`src/agent/session-inspection.ts` 提供只读证据，`piece-query.ts`、`piece-form.ts` 提供作品读数。
- 素材：`src/lib/web-research.ts`（网页调研记录）、`server/score-reader.ts`（网页与谱面识读）、`src/lib/humming-context.ts`（哼唱）、`src/lib/jianpu-text.ts`（文字简谱解析）。
- `src/agent/loop.ts` 运行 Session 的迭代，`src/agent/executor.ts` 分派工具调用，`src/agent/tools.ts` 定义全部工具。
- 写谱：`abc-score.ts`、`drum-grid.ts` 翻译谱子和鼓谱，`score-plan.ts`、`score-tonality.ts` 对谱检查，`score-readout.ts` 读回音高，`score-integrity.ts` 守住代码与谱子一致。
- 同步：`score-source.ts` 保存谱子记录并判断归属，`track-model.ts` 拆分音符主体与外壳，`abc-writeback.ts` 按小节写回，`sounding-diff.ts` 对比实际发声。
- 改代码：`score-model.ts`、`score-layout.ts` 解析并定位声部、段落和速度，`score-edits.ts` 把 `editCode` 的修改拼进当前草稿。
- 知识：`src/agent/styles/`（风格卡与范例谱子）、`src/agent/knowledge/`（Strudel 函数文档）、`src/agent/sample-retriever.ts`、`search-samples.ts`（选样）。
- 模型路由：`src/services/llm-config.ts`（provider）、`server/official-model-route.ts` 与 `server/model-console.ts`（官方体验按角色选模型）。
- `src/services/llm.ts` 组装 Session 的系统提示词，构造实施任务和回执所需证据。
- `src/hooks/useAgentRunner.ts` 管理对话发布、取消、提交和播放，`src/agent/router-presentation.ts` 生成标准回执。
- `src/agent/router-progress.ts` 根据内部事实组织用户进度，`RouterProgressView.tsx` 渲染四类进度。
- 提示词：`src/prompts/`（见上文“提示词组成”）。

## 验收

| 场景 | 预期结果 |
|---|---|
| “鼓轻一点会怎样？” | Router 直接回复，不执行修改 |
| “只降低底鼓音量” | Router 直接交出任务；Session 只重交鼓谱中的底鼓声部，其他声部逐字不变 |
| “把旋律改得更有起伏” | Session 重写旋律声部再交 `writeScore`，不手改翻译出的轨道 |
| “扩写到 1 分钟，用作角色出场” | Router 不追问，直接交出任务；Session 按新的段落表重写谱子，或逐层修改 |
| “刚才副歌多了什么？” | 查阅作品证据后答复，不产生修订 |
| “换个钢琴音色，我先听听” | Router 请求候选音色供试听；用户选定后带 `sampleCandidateId` 交出任务 |
| 给出网页简谱或谱面图片，要求照着写 | Router 读网页和图片，把识读结果完整放进任务；Session 按谱写出 |
| 用户手改代码（加 `.late()`、改某几个音）后再提要求 | 程序先同步：能写回的写回谱子，外壳和覆盖保留；Session 按归属继续改 |
| 代码里出现随机手段或手改了谱子轨道 | `validate` 拒绝，Session 改回谱子后重交 |
| Session 发送原生推理或任意警告文本 | 左侧对话只显示 Router 状态和回执 |
| 已保存但播放失败或综合答复失败 | 保留同一修订，显示准确的回执 |
