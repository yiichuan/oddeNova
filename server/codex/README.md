# Codex Agent 音乐会话服务

工作室（Studio）的默认入口使用[内置 Agent](../../docs/design/router-session-architecture.zh.md)。管理员可通过 `/?agent=codex` 使用 Codex Agent。开发环境的回环地址连接本机 Codex Agent，启用云端功能的生产构建连接云端 Codex Agent。

## 对话与创作分工

对话 Agent（Router）固定通过 Codex 调用 DeepSeek，需配置服务端 DEEPSEEK_API_KEY。控制台可分别设置需求决策、行动过程、最终回复的模型及思考程度，默认均为 Flash、关闭思考。同一轮共用一个独立线程，所有会话下一轮读取最新设置。进度生成每批最多等待 5.5 秒，收尾总共最多等待 6 秒。更新时同步更新网页、本机 Codex Agent 服务和云端快照。

每轮从可见历史开始。浏览器请求 `/router` 作决策，只执行当前允许的读取或派单。只有 `executeSession` 会通过 `/turn` 在工作区启动创作 Agent（Session Agent）。原文 `text` 用于链接授权，`sessionBrief` 携带任务简报。浏览器将创作 Agent 的谱面、选音和编排事件合批交给同一 Router，音频读数由应用直接展示。提交和播放后，Router 依据回执生成最终回复。Router 没有写谱工具。它的临时目录在交付后清理，未交付时空闲十分钟清理。回退只需要恢复作品和可见历史。

## 本机 Codex Agent

安装 Codex CLI，确认 `codex --version` 可用。在服务端环境或本地忽略的 `.env.local` 配置 `DEEPSEEK_API_KEY`，配置 `CONSOLE_ADMIN_USER_IDS` 和站点登录后重启开发服务。这个密钥独立于官方文字服务的 `OFFICIAL_API_KEY`，不要给它加 `VITE_` 前缀。

登录管理员账号后进入 `/console` 的「Codex Agent」，可使用本机 OpenAI 配置或 DeepSeek API。可选择 DeepSeek Flash / V4 Pro。保存时只把选择写入本机 `~/.oddenova/studio-agent.json`。点击「进入本机 Codex Agent」打开 `/?agent=codex`。内置 Agent 和云端 Codex Agent 的配置保持不变。

每个工作区在第一次创作时绑定供应商、创作 Agent 和选音助手（Sound Picker）的模型与思考设置，旧版 Codex 记录沿用 OpenAI。切换后需新建会话。旧版无原生线程的 DeepSeek 工程续写时沿用原模型并创建 Codex 线程，回滚到线程创建前的版本时从作品快照恢复。

Codex 选择 DeepSeek 时，使用 Responses API 和会话独立的 `codex-deepseek` 目录保存线程。服务按请求把密钥传给 Codex App Server，工具命令不继承密钥。回滚只打开历史，不需要调用模型。Flash 和 V4 Pro 均可按需读取哼唱转写，仅 Flash 支持图片。两者均只核对谱面与演奏事件，不提供试听。

## 云端 Codex Agent（Vercel 管理员实验）

仅在可信的 Vercel 项目和部署环境启用。每名管理员单独登录自己的 ChatGPT，其他用户不能借用其账户。Codex 的 OpenAI 路线只接受 ChatGPT 登录，不会自动改用项目 API Key。Sandbox 计算和快照存储由 Vercel 项目承担。上线前应核对账户条款、设备码登录权限和组织策略，参考 [Codex 认证](https://learn.chatgpt.com/docs/auth) 与 [App Server 协议](https://learn.chatgpt.com/docs/app-server)。

### 首次配置

1. 确认目标 Vercel 项目可用 [Sandbox](https://vercel.com/docs/sandbox) 和 OIDC，启用支持 300 秒的 Fluid Compute。在受信任的构建机上为 Sandbox SDK 提供该项目的有效凭据。使用 CLI 时先确认项目关联，再运行 `vercel env pull .env.codex.local`，通过 `node --env-file=.env.codex.local scripts/codex-snapshot.mjs` 加载。不要覆盖已有的本地环境文件或提交凭据。已通过进程环境提供凭据时可直接运行 `npm run nova:snapshot`。
2. 快照脚本会上传当前工作区的运行时源码、依赖清单、补丁和音色标注。运行前检查所选目录中的未跟踪文件。脚本安装依赖、Codex CLI、Chromium，构建音乐引擎，检查未登录状态并执行一次校验。只用脚本产生的无登录快照作模板，禁止复制使用中的管理员沙箱作为模板。
3. 在目标部署环境配置服务端 `CONSOLE_ADMIN_USER_IDS`（逗号分隔的 Supabase 用户 ID）、`CODEX_SANDBOX_SNAPSHOT`（脚本输出），构建变量 `VITE_CODEX_CLOUD=1`，并配置服务端 DEEPSEEK_API_KEY，然后重新部署。不要把快照 ID 或管理员列表放进前端变量。关闭时移除服务端快照配置和前端开关，重新部署。
4. 在同一浏览器登录本站，访问 `/console`，进入「Codex Agent」后会自动检查连接。可直接选择 DeepSeek 模型并保存，无需登录 ChatGPT。首次保存会创建沙箱。选择「OpenAI（ChatGPT 登录）」时若尚未连接，点「连接 ChatGPT」，仅在 OpenAI 官方页面输入设备码。回到控制台核对账号及套餐，点「进入云端 Codex Agent」打开 `/?agent=codex`。切换 ChatGPT 账号前先断开原连接。退出本站不会断开 ChatGPT。

### 创作模型

每位管理员的对话 Agent、默认供应商、创作 Agent 和选音助手的配置保存在其沙箱的 `~/.oddenova/studio-agent.json`。会话首次创作时绑定创作 Agent 和选音助手的设置，切换默认值不会迁移旧会话。作品按会话分开。可在「云端工作目录」只读查看会话和共享资源。网关按创作请求将服务端密钥经私有通道传入沙箱，Codex 进程使用该密钥调用 DeepSeek。沙箱管理者有能力访问运行时凭据，不要将密钥写入模板或工作目录。

连接 ChatGPT 后，在「Codex Agent」下分别选择创作 Agent 和选音助手的模型与思考程度，保存后用于新会话。可选项来自账号的 Codex `model/list`。跟随默认时沿用本机 Codex 配置或云端原有的 `$CODEX_HOME/nova-model` 偏好，云端没有偏好时使用账号默认模型。回滚不依赖模型选择。发布时需同步升级沙箱服务和网页。

### 持久化与运行限制

兼容升级时，先在无任务运行的旧沙箱中更新运行时（含中继、共享模块和快照脚本指定版本的 Codex CLI）并停止保存，再将服务端 `CODEX_SANDBOX_NAMESPACE` 设为旧命名空间（首次升级使用原模板 ID），同时将 `CODEX_SANDBOX_SNAPSHOT` 指向新的未登录模板。这样原管理员可继续使用已更新的工程，新管理员从干净模板启动。未配置命名空间时，仍按模板 ID 隔离。云端 Codex Agent 使用 `setpriv` 丢弃继承的 Linux 特权，并在会话开始前准备禁止访问的 `.codex` 目录。

- 网关复用 `/api/console?codex=…`，每次都验证本站令牌和管理员名单。沙箱按部署环境、Supabase 项目、管理员和模板快照区分。模板更新会启动新环境，旧工程、Thread 和登录状态不会自动迁移。更新模板或移除管理员前先断开 ChatGPT，并按需在 Vercel 清理旧沙箱和快照。
- 沙箱不公开端口。Codex 登录文件在沙箱的 `~/.nova-codex`，工程、Git 历史和账本在 `~/.oddenova/workspaces`。快照可能保留凭据和素材，拥有项目沙箱管理权限的人可能读取这些内容。不要向不受信任的部署或用户开放项目权限。
- 初始运行窗口为 20 分钟，按操作所需时间延长。停止时依赖 Vercel 的持久化快照，恢复后重新启动服务。快照过期或丢失时无法保证恢复，请独立保留重要作品。上传超过 4 MB 的创作请求会分片，组装时删除分片，中断的上传可能在沙箱临时目录留下残片。
- 共享函数上限 300 秒，云端单轮中继在 260 秒中断，本地仍为 15 分钟。登录等待由沙箱内进程持续处理。云端验收需检查设备码登录、两名管理员隔离、连续创作、实际试听、停止与回滚、沙箱重启后续写、断开登录及订阅额度。自动化测试使用模拟登录，不消耗订阅。

## 本机 Codex Agent 验证

先完成 [音乐运行环境](../../music/README.md) 的安装，确认 `codex login status` 已登录。本机验证使用 Codex CLI 0.177.1。在同一个工作区执行以下命令。

```sh
npm run nova:build
npm run dev
```

用 Vite 输出的本机地址加上 `/?agent=codex`，例如 `http://localhost:5173/?agent=codex`。首次请求时 Vite 自动启动本机服务，关闭时一并释放。令牌仅在服务端使用。无需另开服务。首页默认使用内置 Agent。演示模式和未启用云端开关的生产构建不会进入 Codex Agent。

建议新建会话测试。先写一段循环，再要求只改速度，手改一个音符后继续创作。检查编辑器、版本和实际播放，再试停止、回滚及编辑重发。纯聊天不会产生音乐版本。生成过程中手改代码会使候选失效。本机 Codex Agent 支持文字、情绪、图片和哼唱输入。请在同一模式内继续和回滚，已有会话会同步当前代码和版本中可用的曲式、乐谱记录，旧聊天不会导入 Codex Thread。

Codex 在本机管理文件和对话，模型请求使用本机 Codex 登录的 OpenAI 账户并消耗相应额度。网页沿用原有会话存储和登录后的同步机制。工程和 Thread 仅留在本机。

## 素材与查询

- 图片使用工作室原有的登录上传流程。浏览器取回本轮图片并传入模型，签名地址不进入提示词。创作 Agent 使用 DeepSeek 时，通过 readHumming 请求浏览器读取本轮或历史录音，复用 Router 的转写和缓存。浏览器经 /humming 回传文字结果，录音不进入 DeepSeek 创作线程。创作 Agent 使用 ChatGPT 时，哼唱来自当前账户的本地录音，浏览器转为单声道 WAV，本机服务附上波形分析估计的音高、时值与停顿。需要支持相应输入的模型。附件会随请求传给 OpenAI，也可能保存在本机 Codex 记录中。
- 输入框的联网开关决定本轮是否启用 Codex 实时搜索和网页工具。关闭时仍可通过 `music page` 读取本条用户消息中的公开链接，沿用原有的地址和重定向限制。命令沙箱保持禁网。
- 用 `music piece` 查询当前作品，按实际 Strudel 演奏事件计算。参数见 MCP 工具定义。更新后运行 `npm run nova:build` 刷新音乐引擎。
- 试听候选沿用聊天中的可点击音色。浏览器按目录校验候选，后续按最近一组的显示顺序提供 ID。`music samples (index=2)` 取回第二项的演奏参数，校验和定稿核对变体是否出现在新建或修改过的声部。

## 乐谱与行动过程

网页会话在每轮开始前和恢复历史快照后检查工程，自动将旧版内置 Skill 迁到工程外备份，改用[共享音乐资料](../../music/README.md#音乐资料与旧工程)。自定义 AGENTS.md 会跳过升级。行动过程保留读取编曲、查阅具体风格、选音色、构思、编排和试听等动作，省略查命令帮助和阅读通用资料的步骤。已有聊天记录保持原样。

创作 Agent 在主线程写谱与交付。多声部创作或按听感选音时可调用一个只读选音助手（`agent_type=picker`）。使用 DeepSeek 时，创作 Agent 默认思考程度为高，选音助手使用 Flash 并关闭思考。控制台可分别选择两者的模型和思考程度（关闭、低、高、最高），保存后用于新会话。旧会话未记录这些选项时使用上述默认值。OpenAI 会话沿用当前供应商。Codex 在选音助手的初始指令中附上按类别分组的完整听感导览。助手用 `readSampleDetails` 按名称查阅变体，用 `returnCandidates` 提交已读候选。创作 Agent 通过待绑定声部的写谱回执或 `getPickedSamples` 取回结果。只读选音与主线程并行，其他音乐操作按顺序执行。每轮开始时，本机服务用网页传入的 `scoreSource` 与编辑器代码同步，能写回的手改并入原稿，无法表示的层继续由代码管理。旧工程中遗留的 ABC 文件仅供参考。

当前作品入口为 `music.strudel`。服务根据网页传来的原稿、曲式和最新入口文件，生成只读 `score/voices.abc`、`score/drums.grid` 和 `score/arrangement.json`。它们随作品快照回滚，不能作为校验声部的依据。Codex 只读工作区和共享知识，写入经主线程的 MCP 调用完成。music edit 精确替换手写代码，music mix 批量修改谱面静态参数并保留手写效果链。

`music score` 随谱接收 plan，草稿更新后由程序比较声部和小节，Router 根据差异生成编排说明。details 可随谱或单独提交，仅在最终代码一致时采用。音轨检查使用 piece 的 tracks 视图，音色选择使用 samples 的 index。宿主按代码和所选音色复用本轮成功校验，修改草稿或重新选择音色会重新检查。

重写已有谱面声部会继承明确写在声部行上的混音值，换音色只继承增益和声像。随谱传 `resetMix` 可以按声部指定要清除的参数。固定起音、释放时间只替换翻译器生成的包络，手写控制仍受保护。

`piece` 的 `notes` 视图支持 `args.ranges` 批量指定小节和声部，合计最多 16 小节。单轮内未改动的纯谱面版本可复用事件和音轨检查结果。

创作时先用 `music score` 提交 `plan` 和一个完整声部。旋律与伴奏用 ABC 逐小节写出，鼓组用鼓谱。写入 `sound=pending` 的声部随谱面进入本轮工作区，创作 Agent 可继续分组写谱。选音完成后创作 Agent 通过 `sounds` 按声部名绑定。待选音声部全部绑定之前，服务不向网页发送可播放草稿，也不允许渲染、试听或交付。

确认候选时，网页把代码、乐谱、曲式和「已保存音乐修改」一起写入同一版本。校验、试听或服务端确认均不能单独证明网页已保存或播放。

## 按听感修改

在支持音频输入的 Codex 模型上，由 Codex 根据音乐判断需要或用户要求选择有代表性的片段，通过 Nova MCP 的 `listen` 获取当前草稿的 MP3 音频块，再由 Codex 的 `audio()` 传递给模型。仅调整指定速度等可直接核对的参数时跳过试听。按听感修改后可在同一时间段对比。无法感知音频时停止重复尝试。用户可以指定时间范围或要求跳过试听。每段默认 8 秒，最长 5 分钟，起点与时长之和不超过 300 秒。长曲可分段选择，片段判断只适用于听过的部分。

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

Codex 使用每轮独立的 Nova MCP 服务。music 工具在本机回环地址上凭临时令牌访问，按顺序执行。score 的 bpm 按拍号修改速度，validate 核对草稿。Codex 保留受限 Shell，仅创作 Agent 的模型为 GPT-6.3-Astra 时开放 listen，直接返回选定片段的 MP3 音频。管理后台的 Nova 工具目录展示构建生成的各配置工具定义。修改后运行 `npm run nova:build` 并重启服务，云端需更新快照。

每次操作通过 stdio 启动本机 Codex App Server。已有作品恢复持久 Thread，模型使用本机 OpenAI 默认设置。命名权限配置限制文件读写，关闭脚本网络、插件、外部 MCP 和审批提升。MCP 按顺序向宿主提交乐谱、查询、校验、渲染及指定链接读取请求。宿主按操作校验参数，不执行工程的 shell 命令。外部采样仍需由浏览器加载。服务面向单用户本机使用，不能直接对公网开放。

`npm run nova:check` 检查类型。运行 `npx vitest run tests/codex-service.test.ts tests/codex-web.test.ts tests/codex-score.test.ts tests/codex-materials.test.ts tests/codex-attachments.test.ts` 可用模拟 Codex、真实 Git 和本机 HTTP 验证主要流程，无模型开销。
