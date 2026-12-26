# oddeNova

oddeNova 是一个用自然语言驱动 Strudel 音频引擎的 AI 音乐创作工具。本文件登记项目专属的领域词汇——只收本项目语境下有特定含义的词,通用编程概念不收。

## Language

**Agent turn**:
一次从接收用户指令到给出回复的完整执行周期。若生成了候选代码，[App] 按 [Playback commit] 流程处理。文本指令与"根据心情生成"共用同一个 Agent turn,只在如何构造输入(是否带 [Conversation history]、是否带 mood context)上分叉。
_Avoid_: request、run、call、generation

**Session**:
一条独立的对话线,持有自己的消息列表、当前保存的代码、标题与时间戳;持久化在 IndexedDB,不可用时降级到内存。当前激活的那条叫 current session,其余在后台完成的 Agent turn 只落库、不动编辑器、不发声。
_Avoid_: conversation、chat、thread

**Session revision**:
[Session] 接受 [Agent turn] 的候选代码后形成的不可变修订，记录这一轮开始时的代码与最终代码，由对应的 assistant 消息引用。该轮改动以修订为准，无需从相邻消息推算。播放失败或未尝试播放都不会撤销已接受的修订。
_Avoid_: diff(仅指展示结果)、snapshot、version

**Score**:
一段 Strudel 代码解析后的结构化表示:BPM、是否有 stack、各 [Layer] 的位置与内容。由 parser 这个深模块从原始代码字符串解析得到。
_Avoid_: pattern、track、composition

**Layer**:
Score 里的一个声部——stack 中的一个顶层条目。agent 通过增删替换 Layer 来改音乐。
_Avoid_: voice、part、channel、stem

**Playback commit**:
[Session] 先核对回合归属和版本基线，接受候选代码形成 [Session revision]，再等待本地写入刷新（`flushLocalWrites`）。只有该回合仍有效且未取消、会话仍是当前会话、未预览旧版本且编辑器代码与回合开始时一致，才尝试播放。随后按修订 ID 更新执行回执，记录播放成功（`played`）、失败（`failed`）或未尝试（`not_attempted`）。

回滚时，会话还原到目标消息之前的状态。[App] 停止当前播放，清除预览并将还原的代码放回编辑器，等待用户手动播放。
_Avoid_: save、sync、persist(单指落库那一步)

**Conversation history**:
传给 agent 作为上下文的历史回合快照,在 [Agent turn] 写入新用户消息之前截取。文本指令携带它;"根据心情生成"刻意不带(独立的一次性创作)。
_Avoid_: context、memory、transcript

**Thinking level**:
用户可调的、驱动本轮 LLM 推理深度的强度选项:轻/中/高三档,常驻在发送按钮旁,全局持久化(与 provider/model 同层的偏好设置),不随 [Session] 走。只在意图分类判定为 compose 的 [Agent turn] 下生效,决定思考预算/effort 有多深;chat 意图下这轮完全不思考、也不展示思考链,与现状一致——Thinking level 不接管 compose/chat 这层开关,只接管"开了之后思考多深"。思考始终开启、不提供"关闭"档;"高"始终对应该型号真正能表达的最深一档(max / xhigh / 最大思考预算)。各 provider/型号实际能表达的档位有限时,UI 只展示该型号真正区分得开的档位(`getSupportedThinkingLevels()`),例如 glm-5.2 只展示"中/高"两档,deepseek-v4-flash 展示"轻/中/高"三档、deepseek-v4-pro 只展示"中/高",完全没有分级能力的型号(kimi、glm-5.1 系列、claude-haiku-4-5 / claude-sonnet-4-5)则不渲染该控件、不给选择。全局存储的偏好值不因型号切换而被覆盖——只在展示时按 `clampThinkingLevel()` 就近折算到当前型号支持的档位,切回支持完整档位的型号后偏好值原样生效。指针交互约定:打开入口、点击/拖动档位、关闭浮层都不改变输入框焦点、不主动控制软键盘——控件子树标记 `data-chat-input-focus-ignore` 排除在输入卡片"点空白聚焦"之外,输入框聚焦期间控件在按下阶段取消默认焦点转移并自行驱动滑杆手势;键盘可访问性(Tab、方向键、Escape)保持原生行为。光标约定:浮层可见期间暂时隐藏关联输入框的插入光标(caret-color: transparent,由 `.chat-input-surface:has([data-thinking-level-popover])` 按实际 DOM 派生,视频模式的内联透明规则不受影响),浮层移除(关闭、禁用、型号无档位、回放卸载)后自然恢复既有光标规则;指针操作始终不改变输入框焦点、文本或选区。
_Avoid_: reasoning effort(某个 provider 的原始 API 参数名)、extended thinking / thinking budget(仅 Anthropic 一家的叫法)
