# 官方体验的模型控制台

官方体验里，每类模型调用（Router、Session 等）由服务端决定用哪个模型。管理员在 `/console` 页面为每类调用选模型、试跑、保存，保存后约 30 秒生效，不用重新部署。

Preview 和 Production 各连一个 Supabase 项目，设置分别保存：在预览站点的控制台改，只影响预览；在正式站点改，只影响生产。

一般只换 **Session**（写谱、编曲），它决定作曲质量。Router 每句话都要经过，选音色只是简单查找，这两类保持 DeepSeek Flash 就好，又快又便宜。联网搜索固定用 DeepSeek，控制台里没有这一项。

## 一次性准备

逐步的操作说明见 [model-console-setup.zh.md](model-console-setup.zh.md)，下面是摘要。

每个环境（Preview、Production）各做一遍。

### 1. 部署代码

控制台、按角色选模型、OpenRouter 用量上限这些代码合并后，部署到对应环境。

### 2. 在 Supabase 里建表

在该环境对应的 Supabase 项目中执行迁移 `supabase/migrations/20261209120000_official_model_console.sql`。用 Supabase CLI 的 `supabase db push`，或者在 Supabase 控制台的 SQL Editor 里粘贴执行都可以。

迁移会建两张表和一个计数函数：

- `console_settings`：控制台保存的设置。
- `openrouter_usage`：每位用户每天调用 OpenRouter 的次数。
- `take_openrouter_request`：原子地记一次调用并判断有没有超限。

这两张表和这个函数只有服务端（service role）能访问，`anon` 和 `authenticated` 没有任何权限。

### 3. 在 Vercel 设置环境变量

进入 Vercel 项目，打开 **Settings → Environment Variables**，按环境勾选：

| 变量 | 值 | 说明 |
|---|---|---|
| `CONSOLE_ADMIN_USER_IDS` | 管理员的 Supabase 用户 ID，多个用英文逗号分隔 | 不设时控制台对所有人返回 404。Preview 和 Production 的 Supabase 项目不同，用户 ID 也不同，要分别填 |
| `SUPABASE_SERVICE_ROLE_KEY` | 该环境 Supabase 项目的 service role key | 控制台靠它读写设置，代理靠它统计用量。图片清理任务已经在用它，通常已经配好 |
| `OPENROUTER_API_KEY` | 这个环境专用的 OpenRouter key | 建议 Preview 和 Production 各用一把，用量和额度分开算 |

用户 ID 在 Supabase 控制台的 **Authentication → Users** 里，点开用户就能看到。不要把它写进代码、文档或提交里。

改完环境变量后重新部署一次：在 **Deployments** 里找到最近一次部署，点 **⋯ → Redeploy**。环境变量只在部署时读取。

### 4. 在 OpenRouter 设置花费上限

在 OpenRouter 后台给每把部署用的 key 设一个额度上限。控制台里的"每天调用次数"按用户计数；花费上限是最后一道兜底，防止被刷。

## 日常换模型

1. 用管理员账号登录站点，打开 `https://<站点>/console`。
2. 看页面顶部的环境标签，确认是 `preview` 还是 `production`。
3. 在 **Session（作曲）** 一行选一个模型。走 OpenRouter 的模型可以顺便填"上游"，用来固定 OpenRouter 背后的服务商，不填就由 OpenRouter 自动选。
4. 点 **测试**。测试从服务器发出，让模型做一次 4 轮的工具调用，约 10–60 秒。测试会同时检查模型能不能用、思考内容能不能正确传回，以及服务器所在地区能不能调用这个模型。
5. 测试通过后，**保存** 按钮才能点。保存后约 30 秒内生效。
6. 写一首试试，再到 OpenRouter 的 **Activity** 里确认用的是新模型。应用内 agent trace 显示的模型名来自前端配置，不代表实际调用的模型。

想恢复默认：把下拉框选成"不在控制台设置"，点 **清除设置**。之后会退回环境变量；环境变量也没设的话，就用 DeepSeek Flash。

建议先在预览站点试，满意后再到正式站点用同样的方式设置。

## OpenRouter 调用上限

控制台下方可以设置两个上限：

- **每位用户每天的调用次数**：默认 300。一首曲子大约会调用十几到几十次。超过后，该用户当天（按 UTC 计）的请求改发给 DeepSeek，不会报错。
- **单次调用的输出 token 上限**：默认 65536。

留空就用环境变量 `OFFICIAL_OPENROUTER_DAILY_REQUESTS` 和 `OFFICIAL_OPENROUTER_MAX_TOKENS`，都没设就用默认值。

## 安全设计

- 走 OpenRouter 的请求只对已登录用户开放，并按用户每天计数。没登录返回 401；用量计数出错时，这次请求改发给 DeepSeek。
- 控制台只能选 `server/console-models.ts` 里列出的模型。部署时可以用 `CONSOLE_EXTRA_MODELS` 追加，格式是逗号分隔的 `openrouter:<模型 ID>`。
- 非管理员访问控制台和它的接口，一律得到 404。
- 设置表和用量表不对前端开放。

## 其他人自己部署时

- 不建表、不设 `CONSOLE_ADMIN_USER_IDS`：控制台关闭，模型按环境变量 `OFFICIAL_<角色>_MODEL` 选，都没设就用 DeepSeek Flash，和以前一样。
- 没配 `SUPABASE_SERVICE_ROLE_KEY`：无法统计用量，走 OpenRouter 的请求不受每日次数限制。这时 OpenRouter 的花费上限是唯一的保护，一定要设。

## 用环境变量设置（备用）

不用控制台时，也可以在 Vercel 里直接设环境变量。设完要重新部署才生效；控制台里的设置优先于环境变量。

| 变量 | 作用 |
|---|---|
| `OFFICIAL_SESSION_MODEL` | Session：写谱、编曲、提交 |
| `OFFICIAL_ROUTER_MODEL` | Router：路由、回复用户、读资料 |
| `OFFICIAL_SAMPLES_MODEL` | 选音色（采样检索） |
| `OFFICIAL_HUMMING_MODEL` | 哼唱转音符 |
| `OFFICIAL_INTENT_MODEL` | 旧入口的意图分类，线上基本不用 |
| `OFFICIAL_<角色>_PROVIDERS` | 该角色走 OpenRouter 时固定使用的上游，逗号分隔 |

值有两种写法：

- `openrouter:<模型 ID>`：发给 OpenRouter。
- `deepseek:<模型名>`：发给 DeepSeek。

## 常见问题

- **打开 `/console` 显示"没有找到这个页面"**：当前账号不在 `CONSOLE_ADMIN_USER_IDS` 里，或者改完环境变量还没重新部署。
- **页面顶部提示"未配置 SUPABASE_SERVICE_ROLE_KEY，无法保存"**：在 Vercel 里补上这个变量，然后重新部署。
- **保存时报错**：迁移可能没在这个环境的 Supabase 项目里执行。
- **测试报 403 "not available in your region"**：OpenRouter 不允许从服务器所在的地区调用这个模型。换一个模型，或者在 Vercel 的 **Settings → Functions** 里调整函数地区。
- **测试报 `OPENROUTER_API_KEY is not configured`**：这个环境没有配置 OpenRouter 的 key。
- **一轮很久才结束或超时**：强模型思考时间较长。到 Vercel 日志里看函数的执行时长，必要时在 **Settings → Functions** 里调高最长执行时间。

## 选模型前可以先在本地评测

```bash
EVAL_REAL=1 npx vitest run --config vitest.eval.config.ts scripts/eval/real/openrouter-model-ab.eval.ts
```

这是盲听对比，比较各模型写出来的音乐好不好。本机调用部分模型时可能遇到地区限制（403），这种情况下用控制台的"测试"在服务器上检查即可。
