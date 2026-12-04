# oddeNova Router 与 Session Agent 架构

Router 是正式对话和本地调试页的唯一对话出口。它处理每条用户消息，负责理解意图、确认目标和组织回复。Session 接收 Router 已经明确的任务，自己决定音乐实现和代码改法：有音高的声部和鼓先写成谱子，由程序逐音翻译成 Strudel 代码。

```mermaid
flowchart TD
    Input["用户消息、图片或哼唱"] --> Router{"Router · 判断意图"}
    Context["对话历史、作品状态与可编辑目标"] --> Router

    Router -->|"闲聊或需要澄清"| Output["Router · 组织面向用户的输出"]
    Router -->|"只读查询"| Inspect["读取当前和上一版作品"]
    Inspect -->|"作品证据"| Output

    Router -->|"创作或修改"| Session["Session Agent · 按任务实施，自己决定改法"]
    Session -->|"调用工具"| Tools["查风格卡与文档、搜索音色、写谱、写入与校验代码"]
    Tools -->|"工具结果"| Session
    Session -.->|"结构化进度"| Output
    Session -->|"候选版本"| Runner["运行器 · 检查回合与版本基线"]
    Runner -->|"通过"| Save["保存修订并尝试播放"]
    Save -->|"实际保存与播放结果"| Output
    Runner -->|"拒绝"| Output

    Output --> Chat["对话界面 · 流式回复、进度与最终回执"]
```

## 一轮如何运行

1. 运行器保存原始消息，取得当前代码、版本、历史和附件引用。重试沿用目标用户消息 ID。Router 读取这些资料和可编辑目标清单。心情生成同样经过 Router，AirJelly 上下文作为实施参考交给 Session。离线演示使用预设 Router 决策。
2. Router 直接回复、请求只读查询，或通过 `executeSession` 交出一项明确的音乐任务。只读证据含当前和上一版本，Router 根据证据作答。
3. Session 读取任务说明、基线代码及附件参考，先查资料（风格卡、函数文档、音色），再一次构思并写谱，校验通过后提交。写法见下文“Session 怎样写曲子”。意图、澄清和给用户的选项由 Router 决定。
4. 音乐代码验证通过后，运行器检查当前回合、用户消息和版本基线，再保存修订。当前会话尝试播放。回执按同一修订 ID 更新真实的播放结果。
5. 简单回执由 Router 层根据结果生成。需要说明取舍或分步选项时，Router 根据结构化状态和可核对的版本证据撰写回复。综合回复失败时显示标准回执。Session 的文字说明留在调试记录。

## 任务交接

Router 有两个工具：`inspectSession` 读取当前和上一版作品作为只读证据，`executeSession` 交出一份任务说明：要达到的听感、用户希望保留的部分，以及分步创作时这一步的位置（方向草稿、某个声部或某段曲式的发展、收尾）和是否是检查点。怎么改代码由 Session 决定，Router 不指定修改范围。

任务说明附带当前音层和段落的 ID。

## Session 怎样写曲子

谱子决定音乐，Strudel 负责演奏。Session 的工具按一轮工作的顺序排列：

| 阶段 | 工具 | 作用 |
|---|---|---|
| 查资料 | `styleGuide` | 读风格卡（17 种风格的律动、和声、旋律、鼓、配器、曲式、反模式）和范例谱子，融合风格一次读齐 |
| | `strudelDocs` | 按函数名和主题查 Strudel 用法，一次查全 |
| | `searchSamples` | 按声部和听感批量检索音色；由独立的选样模型在标注目录里挑候选（`src/agent/sample-retriever.ts`），读完风格卡后的下一轮再查 |
| 写 | `writeScore` | 交 `plan`（动机、段落表与发展手法、逐小节和声）、`abc`（有音高的声部）和 `drums`（鼓谱）。程序逐音翻译成轨道，同名声部替换原音层 |
| | `setCode` | 写整份代码：新作品或重新组织整首 |
| | `editCode` | 只交改动部分（改写或增删音层、段落、共享声明、速度），程序拼进当前草稿，没提到的音层逐字保留；每次返回更新后的 ID，可以连续调用 |
| 校验与提交 | `validate` | 语法和沙箱试运行，附带 warnings；`inspect` 可查看每条轨道第一个发声小节的事件 |
| | `commit` | 结束本轮：一句改动说明、每层的小票说明、3–5 条下一步建议 |
| 辅助 | `reportArrangement` | 只在 Router 委派时提供，向用户报告构思和下一步 |
| | `analyzeHummingWaveform` | 只在有哼唱时提供 |

几条约束保证“代码演奏的就是谱子”：

- **确定性翻译**：ABC 谱子和鼓谱由程序逐音、逐格翻译（`abc-score.ts`、`drum-grid.ts`），翻译时按拍位、乐句和乐器族加入演奏起伏与起音、余音。
- **对谱检查**：`writeScore` 报告拍数不齐、声部不等长、鼓谱与谱子小节数不同、谱子与 plan 不一致、调外音和强拍非和弦长音（`score-plan.ts`、`score-tonality.ts`）。这些检查只核对谱子是否自洽，不评判音乐。
- **代码完整性**：`validate` 拒绝随机手段（`sometimes` 一族、`degradeBy`、`choose`、`rand`、mini-notation 的 `?` 和 `|`）、被手改的谱子轨道和直接手写的鼓（`score-integrity.ts`），并对“不报错但听感不对”的写法给出 warnings（`code-warnings.ts`、`performance-warnings.ts`）。
- **Strudel 直接写的部分**只剩噪声、音效这类不按音高、不按鼓点写的声音，以及整首的混音处理。

Router 委派的任务只在写谱和修问题的轮次开启思考（`thinkingRounds: 'writing'`），查资料的轮次不思考。一轮最多 30 次迭代，提示词按约 14 轮规划。

## 提示词组成

所有 agent 的提示词集中在 `src/prompts/`，目录说明见 `src/prompts/README.md`。

| 调用 | 提示词 |
|---|---|
| Router 判断与派单 | `router.ts` 的 `ROUTER_PROMPT` |
| Router 回复与进度 | `ROUTER_RESULT_PROMPT`、`ROUTER_PROGRESS_PROMPT`，加载完整人格（`persona/oddenova.ts` 或自定义人格） |
| Session | 版本化的系统提示词（`active.ts` → `versions/v32.ts`）+ 委派时追加的 `session-execution.ts` |
| 选样模型 | `sample-search.ts` |

Session 系统提示词由基础版本和模块组装：`versions/v32.ts` 只写通用部分（身份与 Router 契约、语言、工作流程、迭代预算、Commit 规则）和组装顺序；选择采样、作曲与编曲、Strudel 速查表、工程合法性检查在 `modules/` 中，中英文并排。知识类改动直接改模块，改通用部分或模块组成才建新版本，流程见 `docs/ai/edit-system-prompt.md`。风格卡（`src/agent/styles/`）和函数文档（`src/agent/knowledge/`）由工具按需返回，不在常驻提示词里。

## 对话与诊断

- Router 的用户回复、四类进度和执行回执进入对话。
- Session 的流式推理、实施旁白、工具参数及返回错误沿内部通道处理。用户停止后，未提交的候选丢弃，已经保存的回执仍可读。
- `/local-tools/agent-workflow` 左侧运行与产品一致的对话边界。右侧展示实际的委派、模型与工具调用、提交、播放和回执。模型原生推理字段留在 provider 协议内部。
- 历史会话保留已保存的记录。此边界适用于新回合。会话和代码的存储结构继续支持历史修订、撤销和重放。

## 思考期间的四类进度

| 类型 | 事实来源 | 对话呈现 |
|---|---|---|
| 规划 | 附件预处理、曲式规划、音色搜索，或 Session 通过 reportArrangement 声明下一步 | 一句具体的行动与听感目标 |
| 工具 | 实际调用及结果，如哼唱分析、采样查询、写入草稿和验证 | 工具图标和操作标题，展开查看调用细节 |
| 构思 | Session 单独提交的音乐决策摘要，涵盖配器、调性、曲式和结构选择 | “构思”和本次决策的耗时，展开查看独立文本窗 |
| 实操 | 写入工具（writeScore、setCode、editCode）改动草稿后，比较修改前后的声部或可识别段落 | 回复时把操作标题放到顶部，具体操作直接显示。结束后汇入一个“编曲”折叠模块 |

新回合开始时，用户气泡和阶段动画一起向上滚动。内容超出可见区域后，对话跟随输出末尾，阶段动画吸顶。工具和构思在回复时展开。回合完成后，进度统一收在「思考过程」内，校验、写码和提交等代码工具归到其中的「完成」。Router 撰写用户回复时可以流式预览，阶段和预览文本只在当前回合内保留。

Session 报告选择及取舍，Router 将其改写成面向用户的短摘要。实际参数与操作从草稿差异获得，保存在实操项。模型原生推理仍在模型协议内处理。Router 对事件分批、按发生顺序呈现，进度生成和 Session 实施并行。进度请求失败或回合取消时，未发布的更新会丢弃，最终回执继续按执行结果处理。

路由判断、任务交接和 Session 系统提示使用中性指令。Router 撰写用户回复、进度和综合答复时加载完整 Persona。内置角色按应用语言加载，自定义角色使用保存的提示词。纯对话先获得中性草稿，最终回复以用户当下的意图为准。简单问候留给用户开启话题。表达请求失败时使用草稿，工作流查看器会记录这次回退。


## 代码位置

- `src/agent/router.ts` 负责路由协议和对话，`src/agent/session-inspection.ts` 提供只读证据。
- `src/agent/loop.ts` 运行 Session 的迭代，`src/agent/executor.ts` 分派工具调用，`src/agent/tools.ts` 定义全部工具。
- 写谱：`abc-score.ts`、`drum-grid.ts` 翻译谱子和鼓谱，`score-plan.ts`、`score-tonality.ts` 对谱检查，`score-integrity.ts` 守住代码与谱子一致。
- 改代码：`score-model.ts`、`score-layout.ts` 解析并定位声部、段落和速度，`score-edits.ts` 把 `editCode` 的修改拼进当前草稿。
- 知识：`src/agent/styles/`（风格卡与范例谱子）、`src/agent/knowledge/`（Strudel 函数文档）、`src/agent/sample-retriever.ts`（选样）。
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
| 代码里出现随机手段或手改了谱子轨道 | `validate` 拒绝，Session 改回谱子后重交 |
| Session 发送原生推理或任意警告文本 | 左侧对话只显示 Router 状态和回执 |
| 已保存但播放失败或综合答复失败 | 保留同一修订，显示准确的回执 |
