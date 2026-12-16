# nova · 本地音乐工程

在 oddeNova 仓库安装依赖后，用 Node 22.13+、Git 和本机 Google Chrome 运行。其他 Chromium 可用环境变量 `NOVA_CHROME` 指定可执行文件。无需配置模型密钥或启动产品网页。

```sh
npm ci
npm run nova:setup
cd ~
nova init my-song
cd my-song
codex
```

setup 将音频运行环境构建到 node_modules/.nova，并在当前 Node 可执行文件旁创建指向本 checkout 的 nova 链接，不覆盖同名命令。切换 Node 版本后重新 setup。也可只运行 npm run nova:build 并将本仓库 music 目录加入 PATH。重装依赖、修改浏览器运行环境或播放器逻辑后重新构建。删除 checkout 前可以用 readlink 确认链接归属再移除该链接。

init 只接受尚不存在的目录。每首作品有自己的 Git 仓库、AGENTS.md 和初始为空的 music.strudel。请在可信的本地工程里启动 Codex，确认项目指令已加载，使用工作区写入沙箱。CLI 本身不启动 Codex，也不替外部终端设置权限。独立工程没有自动提交、历史回滚和网页会话同步。

## 音乐资料与旧工程

同一 checkout 的作品共享只读目录 `node_modules/.nova-knowledge`。用 `nova knowledge` 查看路径，脚本可用 `nova knowledge --json`。资料涵盖编曲、风格、ABC 与鼓谱、采样、音色设计和 Strudel。每首作品的 AGENTS.md 只保留创作原则、工作流程和资料索引。

旧版独立工程可在作品目录运行 `nova refresh`，然后重新启动 Codex。命令只升级能识别的内置模板，遇到自定义 AGENTS.md 会跳过。原版 Skill 的入口文件内容匹配时，整个对应目录会移入作品旁的 `nova-legacy-*` 备份，备份位置见命令输出。修改过入口文件的 Skill 和其他自定义 Skill 留在原处。

## 试听和检查

请 Codex 写好 music.strudel 后，在同一工程的另一个终端运行以下命令。

```sh
nova validate
nova inspect --json
nova play
```

播放页使用实时 Strudel 引擎，点击播放后可以暂停或跳转。改完文件按「重新载入」。Ctrl+C 退出本地服务。只打印地址时加 --no-open。播放地址仅监听本机，含临时访问标识，请勿分享。只运行可信的 Strudel 程序。验证、检查、渲染需要启动无头 Chrome，沙箱限制本地监听或浏览器进程时可能需要单独授权。首次使用外部采样或 GM 音色需要网络，离线测试可用 triangle、sine。

```sh
nova samples search epiano --character 柔和
nova samples search --style jazz --instrument piano
nova samples info gm_epiano1
nova score compile melody.abc --drums beat.txt --output draft.strudel
nova render --seconds 12 --output preview.wav
nova analyze preview.wav
```

用 nova --help 查看完整选项。查询与检查默认输出可读 JSON，--json 使用单行 JSON，错误写入 stderr 并返回非零状态。谱子转译不指定输出文件时打印代码。写入已存在的文件需要 --force。默认导出按作品结构估算的一轮，显式指定秒数时可以截短或跨轮重复。inspect 最多检查 64 cycles，音符读数有上限。分析支持单声道和立体声 PCM16 WAV，报告 RMS、峰值、满幅样本、静音和各频段能量，不能据此判断听感或还原编码前已经削掉的波形。

## 开发验证

- npm run nova:check 检查 CLI 与浏览器代码类型。
- npx vitest run tests/nova.test.ts 验证转译、检索、参考资料和音频分析。
- npm run nova:smoke 从共享目录的 notation/example.md 读取示例，在临时工程中验证、检查、渲染、复查 WAV，并检查错误路径。要求本机 Chrome，不调用模型。

资料源文件在 music/knowledge。构建、初始化或服务首次使用时，会结合编曲和音色模块、函数注释、主题和风格目录生成共享资料。修改资料后可运行 `npm run nova:build` 重新生成。风格索引中的 ID 可用于选样，有单独资料的条目列出文件名。
