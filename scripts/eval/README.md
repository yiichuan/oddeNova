# Agent 评测与提示词对比

## 离线检查

在仓库根目录运行以下命令。第一条生成中英文提示词对比页面，第二条使用脚本模拟模型响应并测试规则评分，第三条收集单轮版本对比用例并跳过真实请求。

```bash
npm run prompt:diff -- --from v37 --to v38
npx vitest run tests/eval-real-harness.test.ts src/agent/__tests__/eval-evaluator.test.ts
EVAL_REAL=0 npm run eval:real -- scripts/eval/real/real-eval.eval.ts
```

## 真实模型评测（会产生 API 费用）

[real/](real/) 下有多组独立实验。获得授权后，设置 `EVAL_REAL=1` 并指定目标文件，避免同时运行其他实验。[单轮版本对比](real/real-eval.eval.ts) 的配置见 [.env.example](.env.example)。即使 `EVAL_API_KEY` 为空，开启后也可能使用 `AI_GATEWAY_API_KEY` 计费，包括根目录 `.env.local` 中的网关密钥。

```bash
EVAL_REAL=1 EVAL_VERSIONS=v37,v38 EVAL_CASES=TC-001 EVAL_LABEL=compare-v37-v38 npm run eval:real -- scripts/eval/real/real-eval.eval.ts
```

`real-eval.eval.ts` 只从[单轮用例](test-cases/single-turn.ts)中按 `EVAL_CASES` 筛选，写入 `history/<label>.json` 和 `review/<label>.md`。使用新标签以免覆盖已有结果。历史快照与审阅报告保留原格式。其他实验的输入和输出见各自文件头。

## 规则分（0–120）

| 规则 | 分值 | 说明 |
|------|------|------|
| `syntax` | 20 | JavaScript 语法合法，失败则后续全部级联为 0 |
| `hasMusic` | 0 | 门槛：能解析出至少一条轨道，否则后续全部记 0 |
| `bpmAccuracy` | 10 | 速度（`setcps` 或 `setcpm`）与提示词里的 BPM 相差不超过 5；提示词没写 BPM 时只检查有没有速度 |
| `layerCount` | 10 | ≥2 层 |
| `bassLpf` | 10 | bass 层有 `.lpf(...)`，其中每个截止频率都 ≤ 500（数字、`"300:4"`、`"<250 400>"` 都认） |
| `padRoom` | 10 | pad/atmo/chord 层有 `.room()` 或 `.delay()` |
| `hhGain` | 10 | hh/hihat 层 `.gain(...)` 的每个值都 ≤ 0.5；没有该层算通过 |
| `breathingSpace` | 10 | ≥4 层时，至少一层有 `.mask(` / `.struct(` / `.sometimes(` 等 |
| `noTidalOnly` | 10 | 不使用 Strudel 里不存在的 API（`by`、`whenmod`；`sometimesBy` 等是存在的） |
| `noSetcpsInLayers` | 10 | 层内不调用 `setcps` |
| `signalModulation` | 10 | 用了信号调制（`sine.range`、`perlin.range` 等） |
| `rhythmicVariety` | 10 | 用了欧几里得节奏、`struct`、`swing` 或 `late` |

满分 120（`RULE_SCORE_MAX`）。规则只检查写法，主要按层名判断，不衡量音乐质量。

## 用例库

### [单轮用例](test-cases/single-turn.ts)（共 18 个）

| 分类 | 数量 | 用例 |
|------|------|------|
| 自然表达版 | 1 | TC-001 |
| 极简触发版 | 1 | TC-002 |
| 定制变体版 | 1 | TC-003 |
| 风格/情绪类 | 2 | TC-004 ~ TC-005 |
| 参考场景类 | 2 | TC-006 ~ TC-007 |
| 技术细节类 | 6 | TC-008 ~ TC-009、TC-015 ~ TC-018 |
| 极简挑战类 | 1 | TC-010 |
| 单乐器意图类 | 2 | TC-011 ~ TC-012 |
| 代码写法类 | 2 | TC-013 ~ TC-014 |

### [多轮用例](test-cases/multi-turn.ts)（共 12 个）

| 类型 | 数量 | 用例 | 对话轮数 |
|------|------|------|----------|
| `progressive`（渐进式编辑） | 6 | MT-A-001 ~ MT-A-006 | MT-A-005 为 4 轮，其余为 3 轮 |
| `style-transfer`（风格迁移） | 3 | MT-B-001 ~ MT-B-003 | 2 轮 |
| `fuzzy-feedback`（模糊反馈） | 3 | MT-C-001 ~ MT-C-003 | 2 轮 |
