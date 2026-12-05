# oddeNova

oddeNova 是一个用自然语言驱动 Strudel 音频引擎的 AI 音乐创作工具。本文件登记项目专属的领域词汇——只收本项目语境下有特定含义的词,通用编程概念不收。

## Language

**Agent turn**:
一次完整的 agent 执行周期:一条指令进入 → LLM 生成 → 播放并落库。是 [App] 把一条用户意图变成一段可听音乐 + 一条会话记录的最小工作单元。文本指令与"根据心情生成"共用同一个 Agent turn,只在如何构造输入(是否带 [Conversation history]、是否带 mood context)上分叉。
_Avoid_: request、run、call、generation

**Session**:
一条独立的对话线,持有自己的消息列表、最后一次成功的代码、标题与时间戳;持久化在 IndexedDB,不可用时降级到内存。当前激活的那条叫 current session,其余在后台完成的 Agent turn 只落库、不动编辑器、不发声。
_Avoid_: conversation、chat、thread

**Session revision**:
一次已 commit 的 [Agent turn] 所形成的不可变代码边界:记录该 turn 开始时的代码与最终代码,并由对应 assistant 消息引用。它描述的是"这一轮 agent 改了什么",不从相邻消息推算;播放失败仍会形成 revision 并记录失败状态,因为 [Playback commit] 仍以最新代码为 [Session] 真相。
_Avoid_: diff(仅指展示结果)、snapshot、version

**Score**:
一段 Strudel 代码解析后的结构化表示:BPM、是否有 stack、各 [Layer] 的位置与内容。由 parser 这个深模块从原始代码字符串解析得到。
_Avoid_: pattern、track、composition

**Layer**:
Score 里的一个声部——stack 中的一个顶层条目。agent 通过增删替换 Layer 来改音乐。
_Avoid_: voice、part、channel、stem

**Playback commit**:
让一段代码成为某条 [Session] 的"真相":先 play 它,再无条件写入存档(`setCurrentCode`)——不论 play 成没成功,落库的始终是最新代码,使 strudel 的"在播代码"与 session 的"存档代码"不发散。[Agent turn] 与 rewind 都经由 `commitPlayback` 提交。
_Avoid_: save、sync、persist(单指落库那一步)

**Conversation history**:
传给 agent 作为上下文的历史回合快照,在 [Agent turn] 写入新用户消息之前截取。文本指令携带它;"根据心情生成"刻意不带(独立的一次性创作)。
_Avoid_: context、memory、transcript

**Thinking level**:
用户可调的、驱动本轮 LLM 推理深度的强度选项:轻/中/高三档,常驻在发送按钮旁,全局持久化(与 provider/model 同层的偏好设置),不随 [Session] 走。只在意图分类判定为 compose 的 [Agent turn] 下生效,决定思考预算/effort 有多深;chat 意图下这轮完全不思考、也不展示思考链,与现状一致——Thinking level 不接管 compose/chat 这层开关,只接管"开了之后思考多深"。思考始终开启、不提供"关闭"档;OpenRouter 的 Claude Opus 5.5、Claude Sonnet 5.5、DeepSeek V4.1 Flash 1017 和 GPT-6.2 Sol 将轻/中/高直接映射为 low/medium/high。其他型号沿用各自的档位映射，"高"可对应 max / xhigh / 最大思考预算。各 provider/型号实际能表达的档位有限时,UI 只展示该型号真正区分得开的档位(`getSupportedThinkingLevels()`),例如 glm-5.2 只展示"中/高"两档,deepseek-v4-flash 展示"轻/中/高"三档、deepseek-v4-pro 只展示"中/高",完全没有分级能力的型号(kimi、glm-5.1 系列、claude-haiku-4-5 / claude-sonnet-4-5)则不渲染该控件、不给选择。全局存储的偏好值不因型号切换而被覆盖——只在展示时按 `clampThinkingLevel()` 就近折算到当前型号支持的档位,切回支持完整档位的型号后偏好值原样生效。指针交互约定:打开入口、点击/拖动档位、关闭浮层都不改变输入框焦点、不主动控制软键盘——控件子树标记 `data-chat-input-focus-ignore` 排除在输入卡片"点空白聚焦"之外,输入框聚焦期间控件在按下阶段取消默认焦点转移并自行驱动滑杆手势;键盘可访问性(Tab、方向键、Escape)保持原生行为。光标约定:浮层可见期间暂时隐藏关联输入框的插入光标(caret-color: transparent,由 `.chat-input-surface:has([data-thinking-level-popover])` 按实际 DOM 派生,视频模式的内联透明规则不受影响),浮层移除(关闭、禁用、型号无档位、回放卸载)后自然恢复既有光标规则;指针操作始终不改变输入框焦点、文本或选区。
_Avoid_: reasoning effort(某个 provider 的原始 API 参数名)、extended thinking / thinking budget(仅 Anthropic 一家的叫法)
