# Codex 音乐会话服务

## Vercel 管理员实验

仅在可信的 Vercel 项目和部署环境启用。每名管理员单独登录自己的 ChatGPT，其他用户不能借用其账户。模型请求只接受 ChatGPT 登录，不会自动改用项目 API Key。Sandbox 计算和快照存储由 Vercel 项目承担。上线前应核对账户条款、设备码登录权限和组织策略，参考 [Codex 认证](https://learn.chatgpt.com/docs/auth) 与 [App Server 协议](https://learn.chatgpt.com/docs/app-server)。

### 首次配置

1. 确认目标 Vercel 项目可用 [Sandbox](https://vercel.com/docs/sandbox) 和 OIDC，启用支持 300 秒的 Fluid Compute。在受信任的构建机上为 Sandbox SDK 提供该项目的有效凭据。使用 CLI 时先确认项目关联，再运行 `vercel env pull .env.codex.local`，通过 `node --env-file=.env.codex.local scripts/codex-snapshot.mjs` 加载。不要覆盖已有的本地环境文件或提交凭据。已通过进程环境提供凭据时可直接运行 `npm run nova:snapshot`。
2. 快照脚本会上传当前工作区的运行时源码、依赖清单、补丁和音色标注。运行前检查所选目录中的未跟踪文件。脚本安装依赖、Codex CLI、Chromium，构建音乐引擎，检查未登录状态并执行一次校验。只用脚本产生的无登录快照作模板，禁止复制使用中的管理员沙箱作为模板。
3. 在目标部署环境配置服务端 `CONSOLE_ADMIN_USER_IDS`（逗号分隔的 Supabase 用户 ID）、`CODEX_SANDBOX_SNAPSHOT`（脚本输出），构建变量 `VITE_CODEX_CLOUD=1`，然后重新部署。不要把快照 ID 或管理员列表放进前端变量。关闭时移除服务端快照配置和前端开关，重新部署。
4. 在同一浏览器登录本站，访问 `/console`，点「检查连接」→「连接 ChatGPT」，仅在 OpenAI 官方页面输入设备码。回到控制台核对账号及套餐，点「进入创作」打开 `/?agent=codex`。切换 ChatGPT 账号前先断开原连接。退出本站不会断开 ChatGPT。

### 持久化与运行限制

兼容升级时，先在无任务运行的旧沙箱中更新运行时并停止保存，再将服务端 `CODEX_SANDBOX_NAMESPACE` 设为旧命名空间（首次升级使用原模板 ID），同时将 `CODEX_SANDBOX_SNAPSHOT` 指向新的未登录模板。这样原管理员可继续使用已更新的工程，新管理员从干净模板启动。未配置命名空间时，仍按模板 ID 隔离。云端 Codex 使用 `setpriv` 丢弃继承的 Linux 特权，并在会话开始前准备禁止访问的 `.codex` 目录。

- 网关复用 `/api/console?codex=…`，每次都验证本站令牌和管理员名单。沙箱按部署环境、Supabase 项目、管理员和模板快照区分。模板更新会启动新环境，旧工程、Thread 和登录状态不会自动迁移。更新模板或移除管理员前先断开 ChatGPT，并按需在 Vercel 清理旧沙箱和快照。
- 沙箱不公开端口。Codex 登录文件在沙箱的 `~/.nova-codex`，工程、Git 历史和账本在 `~/.oddenova/workspaces`。快照可能保留凭据和素材，拥有项目沙箱管理权限的人可能读取这些内容。不要向不受信任的部署或用户开放项目权限。
- 初始运行窗口为 20 分钟，按操作所需时间延长。停止时依赖 Vercel 的持久化快照，恢复后重新启动服务。快照过期或丢失时无法保证恢复，请独立保留重要作品。上传超过 4 MB 的创作请求会分片，组装时删除分片，中断的上传可能在沙箱临时目录留下残片。
- 共享函数上限 300 秒，云端单轮中继在 260 秒中断，本地仍为 15 分钟。登录等待由沙箱内进程持续处理。云端验收需检查设备码登录、两名管理员隔离、连续创作、实际试听、停止与回滚、沙箱重启后续写、断开登录及订阅额度。自动化测试使用模拟登录，不消耗订阅。

## 第四阶段 · 本地网页实验

先完成 [nova 本地环境](../../music/README.md) 的安装，确认 `codex login status` 已登录。本机验证使用 Codex CLI 0.177.1。在同一个工作区执行以下命令。

```sh
npm run nova:build
npm run dev
```

用 Vite 输出的本机地址加上 `/?agent=codex`，例如 `http://localhost:5173/?agent=codex`。首次请求时 Vite 自动启动本机服务，关闭时一并释放。令牌仅在服务端使用。无需另开服务。普通入口、演示和未启用云端开关的生产构建继续使用原流程。

建议新建会话测试。先写一段循环，再要求只改速度，手改一个音符后继续创作。检查编辑器、版本和实际播放，再试停止、回滚及编辑重发。纯聊天不会产生音乐版本。生成过程中手改代码会使候选失效。实验模式支持文字、情绪、图片和哼唱输入。请在同一模式内继续和回滚，已有会话会同步当前代码和版本中可用的曲式、乐谱记录，旧聊天不会导入 Codex Thread。

Codex 在本机管理文件和对话，模型请求使用本机 Codex 登录的 OpenAI 账户并消耗相应额度。网页沿用原有会话存储和登录后的同步机制。工程和 Thread 仅留在本机。

## 素材与查询

- 图片使用工作室原有的登录上传流程。浏览器取回本轮图片并传入模型，签名地址不进入提示词。哼唱来自当前账户的本地录音，浏览器转为单声道 WAV，本机服务附上波形分析估计的音高、时值与停顿。需要支持相应输入的模型。附件会随请求传给 OpenAI，也可能保存在本机 Codex 记录中。
- 输入框的联网开关决定本轮是否启用 Codex 实时搜索和网页工具。关闭时仍可通过 `nova page` 读取本条用户消息中的公开链接，沿用原有的地址和重定向限制。命令沙箱保持禁网。
- 用 `nova piece overview|contour|notes|time` 查询当前作品，按实际 Strudel 演奏事件计算。具体参数见 `nova --help`。更新后运行 `npm run nova:build` 刷新音乐引擎。
- 试听候选沿用聊天中的可点击音色。浏览器按目录校验候选，后续按最近一组的显示顺序提供 ID。`nova samples choose 2` 取回第二项的演奏参数，校验和定稿核对变体是否出现在新建或修改过的声部。

## 乐谱与行动过程

网页会话在每轮开始前和恢复历史快照后检查工程，自动将旧版内置 Skill 迁到工程外备份，改用[共享音乐资料](../../music/README.md#音乐资料与旧工程)。自定义 AGENTS.md 会跳过升级。行动过程保留读取编曲、查阅具体风格、选音色、构思、编排和试听等动作，省略查命令帮助和阅读通用资料的步骤。已有聊天记录保持原样。

网页模式沿用单个 Codex Thread。每轮开始时，本机服务用网页传入的 `scoreSource` 与编辑器代码同步，能写回的手改并入原稿，无法表示的层继续由代码管理。旧工程中遗留的 ABC 文件仅供参考。独立命令 `nova score compile` 仍只输出转译结果。

网页会话里的 `nova score show` 返回当前乐谱、声部归属和手改情况。`nova score plan` 提供曲式和「构思」，`nova score write` 复用原 Agent 的写谱逻辑，返回读数与警告。写入成功后，网页按实际变化的声部显示 --notes 提供的编排说明，缺失时回退到草稿差异。完成时 `nova score finish` 收集各层说明和后续建议，仅在最终代码一致时采用。具体参数见 `nova --help`。

确认候选时，网页把代码、乐谱、曲式和「已保存音乐修改」一起写入同一版本。校验、试听或服务端确认均不能单独证明网页已保存或播放。

## 按听感修改

在支持音频输入的 Codex 模型上，由 Codex 根据音乐判断需要或用户要求选择有代表性的片段，通过 `nova listen` 获取当前草稿的实际声音。仅调整指定速度等可直接核对的参数时跳过试听。按听感修改后可在同一时间段对比。无法感知音频时停止重复尝试。用户可以指定时间范围或要求跳过试听。每段最多 8 秒，截止时间不超过 300 秒。长曲可分段选择，片段判断只适用于听过的部分。

渲染从曲首开始，保留片段开始前的延音和效果尾音，截取后转成 160 kbps MP3，通过 Codex 工具音频输入发送给当前 OpenAI 模型，占用 Codex 额度。音频可能保存在本机 Codex 对话记录中。网页记录片段范围、目的和反馈，不存储音频，播放器和导出仍使用原始工程。行动过程中的「生成试听片段」表示渲染完成，无法单独证明模型收到声音。本机服务只在当前线程新增的工具结果中匹配到该片段的 input_audio 摘要时采纳结构化听感。记录不可用时保留渲染和修改事实。只有草稿变化且紧接着试听同一范围才标为复听。

本地测试在 Codex CLI 0.177.1 上进行。合成器双声部测试中，6 秒立体声 WAV 被省略，换用 MP3 后同一段在修改前后均产生 input_audio，音符和速度保留。另一次 8 秒无谱面盲测正确识别三段音高顺序和两处停顿。以上验证音频通路，未评估作品质量偏好。

## 独立服务

直接调用 MusicService 或运行 `npm run nova:service`。启动会检查 OpenAI 登录状态，不会自动发起模型请求。若要让 Vite 复用独立服务，在启动两者的终端设置相同的 NOVA_PORT 和 NOVA_TOKEN。避免并行启动多个实例。

服务监听 127.0.0.1，默认使用系统分配的端口并生成一次性随机令牌。可通过 NOVA_PORT 和 NOVA_TOKEN 指定端口和至少 32 字符的随机令牌。仅供可信本机程序通过 Authorization Bearer 访问。不要将令牌打包到网页里。带 Origin 的请求会被拒绝。停止服务用 Ctrl+C。

## 一次创作

所有接口使用 POST 和 application/json。由本机调用方生成 sessionId（应包含账户作用域）和唯一 messageId。不要把路径用作标识。工作目录位于 ~/.oddenova/workspaces/ 下，以 sessionId 的 SHA-256 为目录名，song 是专用 Git 工程，ledger.json 记录每一轮的前后快照。不要从其他客户端同时编辑这个目录或 Thread。

1. /turn 传 sessionId、messageId、text、code、revisionId。code 是发送时编辑器中的完整文本，新作品传空字符串，尚无版本时 revisionId 传 null。网页另传 webTurnId、locale 和可用的 intent、scoreSource。本轮素材字段包括 images（JPEG 数据地址）、recordings（12 kHz 单声道 PCM16 WAV 数据地址）、web（搜索开关）、choices（最近一次试听候选的 ID 列表）。发起请求前保存用户手改。服务按会话互斥。
2. 保持连接并逐行解析 NDJSON。started 含 threadId 和 turnId，text 提供增量文本，activity 提供执行事件，validating 表示正在校验变更。进度不代表版本已保存。
3. candidate 包含 token、answer、code 和 changed，音乐变更可附带 intent、scoreSource、layerNotes 和 suggestions。此时检查当前会话、消息和编辑器基线。若仍一致，用独立请求 /accept 传 sessionId、messageId、token 和此时编辑器的 code、revisionId。不要把候选代码当成当前代码。纯聊天也要确认。放弃时用 /cancel 传 sessionId、messageId。
4. /accept 只确认已接收决定。原流的 completed 才代表服务已保存，带版本、快照和轮次标识。只有 changed 为真才追加音乐版本。客户端最终写入仍要检查基线，播放成功与否由客户端另行记录。如果最终检查冲突，保留用户修改并回退该轮。断流后用 /status 传 sessionId 核实 latest 和 code。
5. /rewind 传 sessionId、要移除的首条 messageId 和预期末条 latestMessageId。网页还传 latestTurnId，防止重发复用消息 ID 后误撤销新轮次。返回该消息发送前的 code、revisionId 和剩余末条 latestMessageId。先取消进行中的生成并等待原流结束。回退包含纯聊天。网页负责截断对应消息，不自动播放。

错误通过 error 事件或非 2xx JSON 返回。创作最多 15 分钟，确认窗口 60 秒。连接中断、用户取消、校验失败或超时会恢复本轮开始前的工程和对话。恢复未完成时保留日志，下次访问先重试。若发现线程被外部修改，停止继续创作以免误删历史。临时 WAV 和缓存不参与 Git 回滚。

## 运行边界

网页会话通过 `npm run nova:build` 构建的 `node_modules/.nova-agent/nova` 执行命令。调整 CLI 或其依赖后重新构建并重启服务，云端需更新运行时快照。网页会话使用 `score write`，独立工程的 `init`、`refresh`、`play` 和 `score compile` 只在 `music/nova` 中提供。沙箱对项目的读取限于命令包、共享知识库和三份音色标注数据，云端另需 Codex 自带的运行辅助程序。宿主仍使用项目源码处理请求。

每次操作通过 stdio 启动本机 Codex App Server。已有作品恢复持久 Thread，模型使用本机 OpenAI 默认设置。命名权限配置限制文件读写，关闭脚本网络、插件、外部 MCP 和审批提升。CLI 使用临时队列向宿主提交乐谱、查询、校验、渲染及指定链接读取请求。宿主按操作校验参数，不执行工程的 shell 命令。外部采样仍需由浏览器加载。服务面向单用户本机使用，不能直接对公网开放。

`npm run nova:check` 检查类型。运行 `npx vitest run tests/codex-service.test.ts tests/codex-web.test.ts tests/codex-score.test.ts tests/codex-materials.test.ts tests/codex-attachments.test.ts` 可用模拟 Codex、真实 Git 和本机 HTTP 验证主要流程，无模型开销。
