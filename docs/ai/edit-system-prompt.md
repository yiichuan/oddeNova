---
description: 修改 oddeNova 系统提示词的完整操作规程
---

# 修改系统提示词

## 背景

写什么、写在哪里，见 [`agent-instruction-design.md`](agent-instruction-design.md)。本文只讲 Session 系统提示词的版本流程。

Session 系统提示词由**基础版本**和**模块**组装而成（目录说明见 `src/prompts/README.md`）：

| 文件 | 职责 |
|---|---|
| `src/prompts/versions/v{N}.ts` | 基础版本：通用部分（身份与职责边界、输入、语言、工作方式、提交前检查与 Commit 规则）和各模块的组装顺序。v31 及以前是完整提示词，只读 |
| `src/prompts/modules/*.ts` | 模块：选样、作曲与编曲、音色设计、Strudel 速查表、代码约定，每个模块中英文并排 |
| `src/prompts/active.ts` | 版本指针，修改此文件切换版本 |
| `src/prompts/system-prompt.ts` | 转发 shim，消费方 import 路径，**禁止直接编辑** |

## 先判断改哪里

- **只改某个工具的用法**：改工具 schema（`src/agent/tools.ts` 的 `TOOL_SCHEMAS_ZH/EN`），不动系统提示词。
- **只改某一块知识**（选样原则、作曲与编曲、音色设计、速查表、代码约定）：直接修改 `modules/` 中对应模块，不建新版本，跳到 Step 4。
- **改通用部分，或增删、调换模块**：按下面的版本流程处理基础版本。
- 新知识放进已有模块不合适时，新建一个模块文件，再在新的基础版本里把它组装进去。

## 版本原则（基础版本）

- **一个需求只对应一个新版本。** 开始一个新的 prompt 需求时创建 `v{N+1}`；同一个需求内的多次试验、评测和微调都继续修改这个工作版本，不再继续创建 `v{N+2}`、`v{N+3}`。
- **完成后冻结。** 当该需求通过验证并提交/合并后，这个版本成为历史版本，后续新需求必须从当前 active 版本再创建新的 `v{N+1}`。
- **历史可回滚。** 回滚仍然通过修改 `active.ts` 指向旧版本完成，不直接改旧版本文件。
- **模块不带版本号。** 模块修改对引用它的所有基础版本同时生效，历史通过 Git 追溯；要让新旧两种写法并存做 A/B，新建一个模块文件，由新的基础版本引用。

## 禁止事项

- **不得**修改 `src/prompts/system-prompt.ts`
- **不得**修改已完成/已发布的 `versions/v*.ts`（历史版本只读）
- **不得**为同一个需求的每次微调连续创建多个 prompt 版本
- **不得**只改模块的一种语言：中英文同步修改

## 操作步骤

### 1. 确认当前工作版本

```bash
cat src/prompts/active.ts
```

如果当前 active 版本已经是本需求创建的工作版本，继续编辑该版本文件，跳到 Step 3。

### 2. 为新需求创建版本文件

如果这是一个新需求，将 Step 1 读取到的当前版本号 +1（例如当前为 v32 则新建 v33）：

```bash
# 将 v{N} 替换为 Step 1 读取到的实际版本号，v{N+1} 替换为新版本号
cp src/prompts/versions/v{N}.ts src/prompts/versions/v{N+1}.ts
```

### 3. 更新新版本文件元数据

编辑 `src/prompts/versions/v{N+1}.ts` 顶部注释，只写本版本自身的改动（不保留复制来的旧说明）：

```ts
/**
 * @version v{N+1}
 * @date YYYY-MM-DD
 * @description 简要描述本需求
 */
```

同一个需求后续微调时，可以更新 `@description` 让它概括最终需求，但不要仅因为微调再创建新版本。

### 4. 修改提示词内容

- 模块：编辑 `src/prompts/modules/` 中对应文件的 `zh` 和 `en`。
- 基础版本：编辑工作版本里的 `BASE`（通用文本）或 `buildAgentSystemPrompt`（组装顺序）。它导出 `AGENT_SYSTEM_PROMPT_OPENAI`（中文）和 `AGENT_SYSTEM_PROMPT_EN`（英文）两个函数，以及 `PLAN_SHAPE`（`writeScore` 的 plan 结构）。

`skill-references.ts` 按 `## 作曲与编曲`、`## 音色设计`、`## Strudel 速查表`、`## 提交前检查` 这些标题抽取 skill 参考文件，改动标题时同步修改它。

### 5. 切换 active.ts 指向新版本

只在新建了基础版本时需要。编辑 `src/prompts/active.ts` 的 import 行，将路径从旧版本改为新版本：

```ts
import * as version from './versions/v{N+1}';
```

### 6. 验证

提示词的音乐创作指导会同步提供给 Codex skill `skills/oddenova-strudel/`。每次修改模块、当前提示词版本或切换 `active.ts` 后，**必须**先重新生成该 skill 的参考提示词；不要手动编辑生成的 reference 文件：

```bash
npm run gen:skill-refs
```

该命令会从当前 active prompt 更新以下中英文参考文件：

- `skills/oddenova-strudel/references/composition-guide.{zh,en}.md`
- `skills/oddenova-strudel/references/strudel-api.{zh,en}.md`
- `skills/oddenova-strudel/references/samples.{zh,en}.md`

随后运行验证。`skill-references` 测试会逐字节检查已提交的 reference 文件与当前 active prompt 是否同步：

```bash
npx tsc --noEmit -p tsconfig.app.json   # 必须零错误
npm test -- --run                        # 必须所有测试通过
```

### 7. 提交

```bash
git add src/prompts/modules/ src/prompts/versions/v{N+1}.ts src/prompts/active.ts \
  skills/oddenova-strudel/references/
git commit -m "prompts: strengthen music style guidance"  # 根据实际改动替换引号内的描述
```

提交/合并后，`v{N+1}` 即成为历史版本。后续另一个需求再从当前 active 版本创建下一个版本。

## 回滚

如果新版本效果变差，将 `active.ts` 改回旧版本路径即可（旧文件仍在）：

```ts
// 改回
import * as version from './versions/v{N}';
```

然后重新验证并提交：

```bash
npx tsc --noEmit -p tsconfig.app.json && npm test -- --run
git add src/prompts/active.ts
git commit -m "prompts: revert to v{N}"  # v{N} 为回滚后的目标版本号
```

## 本地提示词工具与版本差异

运行 `npm run dev` 后访问 `/local-tools`，可进入提示词编辑、提示词版本比较或采样库。提示词比较也可直接访问 `/local-tools/prompt-compare`。这些入口只在 Vite 本地开发服务中启用，并校验本机请求。

提示词编辑可直接访问 `/local-tools/prompt-editor`。它按文件显示中英文原文，Session 基础版本只列出当前启用的版本。`src/prompts/` 下的 Router、执行职责和选样提示词已是中英文并排，直接编辑两种语言；其余英文单语段落显示预先写好的只读译文。英文有变动时，中文栏会提示译文对应旧版。保存模块时同步生成 skill 参考文件。保存已提交的当前 Session 基础版本时创建并启用下一版本，再次保存该工作版本会直接更新它。

运行 `npm run prompt:diff -- --from v25 --to v26`，生成 `.local/prompt-diffs/v25-v26.html`。直接打开 HTML 可切换中文、英文，查看差异上下文、完整文本并排和源码并排，也可下载 diff。用其他版本号替换参数即可复用。

默认比较实际展开的系统提示词，固定内置 oddeNova 人设，不添加心情或会话上下文；采样清单按当前检出的代码展开。它比较版本函数之间的差异，不复原历史提交中的依赖；模块没有版本号，两个基础版本引用同一模块时，模块的历史改动要用 Git 查看。工具定义独立于提示词，需要另外检查 `src/agent/tools.ts`。输出保存在本地，不提交 Git。
