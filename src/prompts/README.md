# src/prompts — agent 提示词

这里维护两种执行方式共用的对话 Agent（Router）提示词，以及内置 Agent 的创作 Agent（Session Agent，简称 Session）提示词。

Codex Agent 的创作和选音助手（Sound Picker）提示词见 [workflow.ts](../../server/codex/workflow.ts)，交接说明见 [codex-reply.ts](../../shared/codex-reply.ts)。

修改内置 Agent 的 Session 系统提示词前先读
[`docs/ai/edit-system-prompt.md`](../../docs/ai/edit-system-prompt.md)。

## 目录

```
src/prompts/
├── active.ts                 Session 系统提示词的版本指针
├── system-prompt.ts          转发 shim，消费方从这里 import，禁止编辑
├── build-system-prompt.ts    选语言、注入人格块和心情上下文
├── versions/                 Session 系统提示词的基础版本
│   ├── v1.ts … v31.ts        历史版本：每个文件是一份完整提示词，只读
│   └── v32.ts …              基础版本：通用部分 + 模块组装顺序
├── modules/                  Session 系统提示词的模块（中英文并排，直接修改）
│   ├── sample-selection.ts   依据声音特征选择采样
│   ├── composition.ts        作曲与编曲（要关注的方面与判据、ABC 记谱、鼓谱、自检）
│   ├── sound-design.ts       音色设计（按发声家族设计音的轮廓、效果链参数、引擎默认与补全规则）
│   ├── strudel-cheatsheet.ts Strudel 速查表（常驻层与函数索引）
│   ├── code-conventions.ts   工程合法性检查（采样名、轨道写法、注释）
│   └── types.ts              PromptModule = { zh, en }
├── persona/oddenova.ts       内置人格 oddeNova（Session 与 Router 共用的人格块）
├── session-execution.ts      Session 接 Router 任务简报时追加的执行职责
├── router.ts                 Router：对话与派单、结果回复、进度播报
├── sample-search.ts          searchSamples 背后的选样模型
└── skill-references.ts       从当前提示词抽取 skills/oddenova-strudel 的参考文件
```

## Session 系统提示词怎样拼起来

`active.ts` 选中的基础版本按下面的顺序组装，`{lang}` 是 `zh` 或 `en`：

1. 人格块（若有；`persona/oddenova.ts` 或用户自定义人格）
2. 基础：身份与职责边界、输入、语言、工作方式（查资料、写入、校验、提交、报告、轮次）
3. `SAMPLE_SELECTION` 依据声音特征选择采样
4. `COMPOSITION` 作曲与编曲（`writeScore` 的 plan 用 form 结构，见 `PLAN_SHAPE`）
5. `SOUND_DESIGN` 音色设计
6. `STRUDEL_CHEATSHEET` Strudel 速查表
7. 提交前检查：`CODE_CONVENTIONS` + 基础里的 Commit 规则

Router 派来的任务再追加 `session-execution.ts`（来源材料、分步创作；见 `src/services/llm.ts`）。

## 写在哪里：提示词与工具说明的分工

一条信息只写一处，写在它生效的地方：

- 只关于一个工具的用法（做什么、返回什么、有什么副作用、参数的单位/默认值/条件）写在工具 schema 里：Session 工具在 `src/agent/tools.ts` 的 `TOOL_SCHEMAS_ZH/EN`，Router 工具在 `src/agent/router.ts`。
- 跨工具、跨阶段的规则（一次运行怎样进行、分步创作、提交规则）写在系统提示词的具名小节里，说明何时适用、先做什么、有什么限制、怎样结束。
- 音乐与 Strudel 知识写在 `modules/`。
- 专用模板（标题、进度播报、选样、看图、读谱、哼唱转写、每日建议等）按“收到什么 → 谁用结果 → 输出格式”写，格式以解析它的代码为准。

## 该改哪里

| 想改的内容 | 文件 |
|---|---|
| 某一块音乐或 Strudel 知识（选样、作曲编曲、音色设计、速查表、代码约定） | `modules/` 中对应模块，不建新版本 |
| 通用部分（身份、语言、工作流程、迭代预算、Commit 规则），或增删、调换模块 | 新建 `versions/v{N+1}.ts`，改 `active.ts` |
| 人格的语气 | `persona/oddenova.ts` |
| Router 的对话、派单、进度播报 | `router.ts` |
| 某个工具的用法 | 该工具的 schema（`src/agent/tools.ts`、`src/agent/router.ts`） |

除 v31 及以前的历史版本外，这里每份提示词都是中英文并排的 `{ zh, en }`（`PromptModule`），调用方按界面语言只取其中一种发给模型：Session 系统提示词和 `session-execution.ts` 由 `src/services/llm.ts` 按 `isZh()` 选择；Router 的三份提示词和 `sample-search.ts` 的选样提示词由调用方传入 `locale`（未传时 Router 默认英文、选样默认中文；离线评测脚本固定用中文）。修改任何一种语言都要同步修改另一种。

模块的中英文必须同步修改。模块没有版本号，历史看 Git；它们对引用它的所有基础版本（v32 起）同时生效，v31 及以前的版本不受影响。

## 不在这里的 agent 文本

这些是工具按需返回给模型的参考资料或工具说明，跟着各自的代码放：

- 风格卡与范例谱子：`src/agent/styles/`（`styleGuide` 工具）
- Strudel 函数说明：`src/agent/knowledge/`（`strudelDocs` 工具）
- 工具定义与说明：`src/agent/tools.ts`
