# 模型控制台上线操作手册（Vercel + Supabase）

本文是启用模型控制台（`/console`）要做的一次性设置，按顺序逐步操作即可。控制台是什么、日常怎么换模型，见 [official-model.zh.md](official-model.zh.md)。

## 总览

**Preview 和 Production 各做一遍。** 两个环境用不同的 Supabase 项目，见 [google-auth.md](google-auth.md)，所以表、用户 ID、service role key 都是分开的。建议先把 Preview 整个走完、验证通过，再做 Production。

| 步骤 | 在哪里做 | 大约耗时 |
|---|---|---|
| 1. 建表（执行迁移） | Supabase | 5 分钟 |
| 2. 查管理员的用户 ID | Supabase | 2 分钟 |
| 3. 找到 service role key | Supabase | 2 分钟 |
| 4. 设置环境变量 | Vercel | 5 分钟 |
| 5. 部署代码 | Git / Vercel | 等部署完成 |
| 6. 验证控制台 | 浏览器 | 5 分钟 |
| 7. 设 OpenRouter 花费上限 | OpenRouter | 3 分钟（两个环境共用一次） |

先做数据库和环境变量，再部署代码。这样代码一上线就能读到设置，省掉一次重新部署。

开始前请准备好：

- Supabase 和 Vercel 两边的项目管理权限。
- 一个能在该环境登录 oddeNova 的账号，它将成为管理员。

---

## 第 1 步：在 Supabase 里建表

1. 打开 Supabase 控制台，左上角切到**当前环境对应的项目**（先做 Preview 项目）。
2. 左侧菜单点 **SQL Editor**，再点 **New query**。
3. 打开仓库里的 `supabase/migrations/20261209120000_official_model_console.sql`，复制**全部内容**，粘贴进编辑器。
4. 点右下角 **Run**，结果区应显示 `Success. No rows returned`。
   - 如果报错，先不要往下做，把报错原文记下来。
   - 这个脚本可以重复执行：表用 `create table if not exists` 创建，函数用 `create or replace` 创建，权限语句重复执行也没有影响。
5. **检查是否建好。** 新建一个 query，粘贴下面的语句并 Run：

   ```sql
   select
     to_regclass('public.console_settings') is not null as settings_table,
     to_regclass('public.openrouter_usage') is not null as usage_table,
     to_regprocedure('public.take_openrouter_request(uuid, integer)') is not null as count_function,
     has_table_privilege('anon', 'public.console_settings', 'select') as anon_can_read_settings,
     has_table_privilege('authenticated', 'public.openrouter_usage', 'select') as users_can_read_usage,
     has_function_privilege('authenticated', 'public.take_openrouter_request(uuid, integer)', 'execute') as users_can_count,
     has_table_privilege('service_role', 'public.console_settings', 'select, insert, update, delete') as server_can_save,
     has_table_privilege('service_role', 'public.openrouter_usage', 'select, insert, update') as server_can_count;
   ```

   正确结果是 `true, true, true, false, false, false, true, true`：
   - 第 4～6 列如果有 `true`，说明前端也能读写这些表或调用计数函数，不要继续，先排查；
   - 最后两列如果有 `false`，控制台保存时会报 `42501`。确认执行的是最新版的迁移文件，再执行一次。

如果你平时用 Supabase CLI，也可以在仓库根目录关联对应项目后执行 `supabase db push`，效果相同。不确定 CLI 关联的是哪个项目时，用上面的 SQL Editor 更稳妥。

## 第 2 步：查管理员的 Supabase 用户 ID

1. 先用打算当管理员的账号，在**这个环境的站点**登录一次：
   - Preview 用预览站点或本地开发环境登录；
   - Production 用正式站点登录。

   只有登录过，Supabase 里才会有这个用户。
2. Supabase 控制台左侧点 **Authentication → Users**。
3. 按邮箱找到这个账号，点开，复制 **User UID**。格式类似 `3f2a…-…-…`，共 36 个字符。
4. 先把它记在本地，第 4 步要用。**不要**把它写进代码、文档、提交记录或 issue 里。

Preview 和 Production 是两个 Supabase 项目，同一个邮箱在两边的 UID 不一样，要分别查。

## 第 3 步：找到 service role key

1. Supabase 控制台左侧点 **Project Settings**（齿轮图标），再点 **API Keys**（有的版本叫 **API**）。
2. 找到 **service_role**（标注为 secret 的那一个），点显示，然后复制。
3. 这个 key 能绕过所有行级权限，**只能放在 Vercel 的服务端环境变量里**：
   - 不要以 `VITE_` 开头命名，否则它会被打包进前端，所有访问者都能看到；
   - 不要提交进仓库；
   - 不要发到聊天工具里。

图片清理任务已经在用 `SUPABASE_SERVICE_ROLE_KEY`。如果第 4 步发现 Vercel 里已经有这个变量，并且对应环境已经勾选，这一步可以跳过。

## 第 4 步：在 Vercel 设置环境变量

1. 打开 Vercel 控制台，进入本项目，点顶部的 **Settings**，左侧点 **Environment Variables**。
2. 逐个核对或添加下面的变量。添加方法：点 **Add New**（或 **Add Environment Variable**），填 Key 和 Value，在 **Environments** 里只勾当前在做的环境（先只勾 **Preview**），再点 **Save**。值的前后不要加引号或空格。

   | Key | Value | 这一步要做什么 |
   |---|---|---|
   | `CONSOLE_ADMIN_USER_IDS` | 第 2 步复制的 User UID。多个管理员用英文逗号分隔 | **新增**。建议打开 **Sensitive** 开关 |
   | `SUPABASE_SERVICE_ROLE_KEY` | 第 3 步复制的 key | 已有就核对环境勾选；没有就新增，并打开 **Sensitive** |
   | `OPENROUTER_API_KEY` | 这个环境专用的 OpenRouter key | 建议 Preview 和 Production 各用一把 key（例如 `oddenova-test`、`oddenova-prod`），用量和额度分开算。同名变量各建一条，只勾对应环境，类型选 **Sensitive** |
   | `SUPABASE_URL` | 该环境 Supabase 项目的地址 | 应该已有，登录功能在用它。确认当前环境勾选了，并且指向**同一个** Supabase 项目 |

3. 下面这些**不用设**，留空就用默认值，以后都可以在控制台里改：
   - `OFFICIAL_SESSION_MODEL` 等按角色指定模型的变量；
   - `OFFICIAL_OPENROUTER_DAILY_REQUESTS`（默认 300）；
   - `OFFICIAL_OPENROUTER_MAX_TOKENS`（默认 65536）；
   - `CONSOLE_EXTRA_MODELS`。

   如果以前设过 `OFFICIAL_SESSION_MODEL`，可以保留，它是控制台没有设置时的备用值。
4. **关键检查**：`SUPABASE_URL` 和 `SUPABASE_SERVICE_ROLE_KEY` 必须属于同一个 Supabase 项目，也就是第 1 步建表的那个。如果混用了 Preview 和 Production 的值，控制台会提示保存失败，或者读不到设置。

**本地开发（可选）**：想在 `npm run dev` 下用控制台，把同样的变量写进本地的 `.env.local`（不会提交），使用 **Preview** 的 Supabase 项目和对应的 UID，然后重启开发服务器。

## 第 5 步：部署代码

环境变量只在部署时读取，所以第 4 步之后的部署会自动用上新值。

- **Preview**：把包含控制台的分支推到 GitHub，Vercel 会自动生成一个 Preview 部署。在 Vercel 的 **Deployments** 里等它的状态变成 **Ready**，点进去复制预览地址。
- **Production**：Preview 验证通过、代码合并到 `main` 后，Vercel 会部署 Production，同样等状态变成 **Ready**。

如果代码已经部署过，只是后来改了环境变量：在 **Deployments** 里找到该环境最近一次部署，点右侧 **⋯ → Redeploy**。

## 第 6 步：验证

在这个环境的站点上依次检查：

1. **管理员能打开。** 用第 2 步的账号登录，访问 `https://<站点>/console`。
   - 页面标题是"模型控制台"，顶部的环境标签显示 `preview`（或 `production`）。
   - 顶部**没有**红色的"未配置 SUPABASE_SERVICE_ROLE_KEY，无法保存"，也没有"未配置 OPENROUTER_API_KEY"。
   - 每类调用都显示"当前"用的模型和来源，未设置时来源是"默认"。
2. **其他人打不开。** 在无痕窗口里不登录访问 `/console`，应显示"请先在本站登录"或"没有找到这个页面"。用一个非管理员账号登录后访问，应显示"没有找到这个页面"。
3. **测试和保存。** 在 **Session（作曲）** 一行选一个模型，点 **测试**：
   - 显示"测试通过"后，**保存**按钮才能点。点保存，页面上"当前"一栏会变成新模型，来源变成"控制台"。
   - 测试报 403 "not available in your region"：服务器所在地区不能用这个模型，换一个模型再试。
4. **在 Supabase 里确认保存成功（可选）。** 在 SQL Editor 里执行：

   ```sql
   select key, value, updated_at from public.console_settings order by key;
   ```

   应能看到 `model.session` 这一行。
5. **实际写一首。** 回到站点首页，供应商选**官方体验**，写一首曲子。然后：
   - 在 OpenRouter 后台的 **Activity** 里，应看到所选模型在这段时间有请求；
   - 在 Supabase 里执行 `select day, requests from public.openrouter_usage order by day desc limit 5;`，应看到当天的计数在增加。

   应用内 agent trace 显示的模型名来自前端配置，不代表实际调用的模型，不要以它为准。
6. **恢复（如果只是试一下）。** 把 Session 改回"不在控制台设置"，点 **清除设置**。

Preview 全部通过后，回到第 1 步，对 Production 再做一遍。

## 第 7 步：在 OpenRouter 设花费上限

每把部署用的 key 各设一次。

1. 登录 OpenRouter，进入 **Settings → API Keys**（或 **Keys**）。
2. 找到这个环境用的 key，编辑，设置 **Credit limit**（额度上限）和重置周期。测试 key 可以设得低一些，正式 key 按预期用量设。
3. 保存。
4. 验收时在 OpenRouter 的 **Activity** 里核对，请求应记在这个环境的 key 名下。

控制台的每日次数上限是按用户计算的；这个额度上限是最后一道保护，即使有人用很多账号来刷，总花费也不会超过它。

---

## 出问题时

| 现象 | 可能的原因 | 处理方法 |
|---|---|---|
| `/console` 对管理员也显示"没有找到这个页面" | UID 填错（Preview 和 Production 的 UID 不同），或改完变量没有重新部署 | 核对第 2、4 步，然后 Redeploy |
| `/console` 显示"请先在本站登录" | 当前浏览器没有登录这个站点 | 先在同一个站点登录，再打开 `/console` |
| 顶部提示"未配置 SUPABASE_SERVICE_ROLE_KEY，无法保存" | 这个环境没有这个变量 | 第 3、4 步，然后 Redeploy |
| 保存时报 "The setting could not be saved" | 表没建在这个 Supabase 项目里，或者 URL 和 key 不属于同一个项目 | 在该项目执行第 1 步的检查 SQL；核对第 4 步的关键检查 |
| 测试报 `OPENROUTER_API_KEY is not configured` | 这个环境没勾选 OpenRouter key | 第 4 步，然后 Redeploy |
| 测试报 403 "not available in your region" | OpenRouter 不允许从服务器所在的地区调用这个模型 | 换一个模型，或在 Vercel 的 **Settings → Functions** 里调整函数地区 |
| 设置保存了，但写曲时 OpenRouter 后台看不到请求 | 设置最多 30 秒才生效；或者写曲时没登录，或没用"官方体验"；或者当天次数已用完，请求改由 DeepSeek 处理 | 等半分钟再试；确认已登录、供应商选的是官方体验；在 `openrouter_usage` 里看当天的次数 |
| Vercel 日志里出现 `[console] OpenRouter usage could not be counted` | 计数函数不存在，或者没有执行权限 | 重新执行第 1 步的迁移，再跑一遍检查 SQL |

## 撤销

- **只想停用控制台**：在 Vercel 里删掉 `CONSOLE_ADMIN_USER_IDS`，然后 Redeploy。已保存的设置仍然生效。
- **想让所有调用回到 DeepSeek**：在控制台把每一行都清除设置。如果打不开控制台，也可以在 Supabase 里执行 `delete from public.console_settings where key like 'model.%';`，30 秒内生效。
- **不需要删表**：表留着不影响任何功能。
