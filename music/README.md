# Codex Agent 音乐创作运行环境

Codex Agent 通过每轮独立的 MCP 服务调用音乐工具。会话工作区、权限、模型和回滚见[服务说明](../server/codex/README.md)。

## 本地构建

安装项目依赖后运行 `npm run nova:build`。该脚本生成 Strudel 引擎、共享音乐资料和管理后台使用的工具定义，不安装全局命令。运行时校验和渲染需要 Chrome。首次使用外部采样或 GM 音色可能需要网络，离线验证可用 triangle 和 sine。

## 音乐资料与旧工程

`music/knowledge`、作曲与音色模块、函数注释及风格卡生成共享的只读目录 `node_modules/.nova-knowledge`。每首作品的 AGENTS.md 提供创作原则和资料索引。服务同步作品或恢复历史快照时只更新可识别的内置模板，保留自定义文件。

## 开发验证

- `npm run nova:check` 检查音乐引擎和服务类型。
- `npx vitest run tests/nova.test.ts tests/codex-score.test.ts` 检查写谱、音色检索、资料、音频分析和 MCP 接口。
- `npm run nova:smoke` 构建引擎并在临时会话中通过本地 MCP 验证写谱、校验、音轨查询、渲染、试听和错误返回。需要本地回环端口和无头 Chrome，不调用模型。
