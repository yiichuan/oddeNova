# Supabase 迁移只读核对 PR 门禁（`migration-gate`）

本门禁用于防止包含 `supabase/migrations/*.sql` 变动的 PR 在尚未在线上 Supabase 执行迁移前被误合入 `main`。

## 工作原理

1. **普通 PR 秒过（零数据库依赖）**
   - Workflow 在所有指向 `main` 的 PR 上运行（不加 `paths:` 过滤，避免设为 Required status check 后卡在 `Expected — Waiting for status to be reported`）。
   - 如果本次 PR 未改动 `supabase/migrations/` 下的任何文件，脚本直接 `exit 0` 通过，不读取数据库 Secret，也不安装额外依赖，通常约 5 秒完成。
2. **禁止修改或删除已有迁移**
   - 任何对已合入主线的 `supabase/migrations/*` 文件的修改（`M`）或删除（`D`）都会直接失败，防止线上已执行迁移与代码仓库发生静默漂移；如需调整表结构，请新增一条新的时间戳迁移文件。
3. **新增迁移文件名校验**
   - 新增文件必须符合 `^supabase/migrations/(\d+)_[A-Za-z0-9_-]+\.sql$`（例如 `supabase/migrations/20261215120000_issue_reports.sql`），前置数字即迁移版本号 `version`。
4. **只读核对线上 `schema_migrations`（Fail-Closed）**
   - 检测到合法新增迁移时，脚本读取 GitHub Secret `SUPABASE_MIGRATION_CHECK_DB_URL`，以只读事务（`default_transaction_read_only=on`、`statement_timeout=10000`、`connect_timeout=15`）查询 `supabase_migrations.schema_migrations`。
   - 若本次新增的所有版本号均已在线上存在，检查变绿；若有缺失或未配置 Secret（含外部 Fork PR），检查直接失败（Fail-Closed），且报错输出自动脱敏、不打印连接串或密码。

---

## 一次性配置步骤

### 第 1 步：在 Supabase 创建最小权限只读角色

打开线上 Supabase 项目的 **SQL Editor**，执行以下 SQL（将 `<STRONG_PASSWORD>` 替换为高强度随机密码）：

```sql
CREATE ROLE migration_gate_ro LOGIN PASSWORD '<STRONG_PASSWORD>';

-- 角色级只读与超时保护（双保险）
ALTER ROLE migration_gate_ro SET default_transaction_read_only = on;
ALTER ROLE migration_gate_ro SET statement_timeout = '10s';

-- 最小权限：无权访问 public 等业务 schema，仅可查询 supabase_migrations.schema_migrations
REVOKE ALL ON SCHEMA public FROM migration_gate_ro;
GRANT CONNECT ON DATABASE postgres TO migration_gate_ro;
GRANT USAGE ON SCHEMA supabase_migrations TO migration_gate_ro;
GRANT SELECT ON TABLE supabase_migrations.schema_migrations TO migration_gate_ro;
```

该角色具备以下安全边界：
- 仅能读取 `supabase_migrations.schema_migrations` 这一张迁移版本号元数据表；
- 无法读取任何业务表（`public.*`、`auth.*` 等）；
- 没有任何写权限（`INSERT`/`UPDATE`/`DELETE`/`DDL` 均被拒绝）。

### 第 2 步：获取 Session Pooler（IPv4 兼容）连接串并保存为 GitHub Secret

> **重要**：GitHub Actions `ubuntu-latest` Runner 默认没有 IPv6 网络，而 Supabase 的 Direct Connection（`db.<project-ref>.supabase.co:5432`）默认仅支持 IPv6。请务必使用 **Session Pooler**（端口 `5432`，支持 IPv4）。

1. 在 Supabase Dashboard 点击顶部 **Connect** → 选择 **Session pooler**，记下 Pooler 主机名（形如 `aws-0-<region>.pooler.supabase.com`）与 `<project-ref>`。
2. 将连接串中的用户名替换为 `migration_gate_ro.<project-ref>`（注意 Supabase Pooler 用户名必须带 `.<project-ref>` 后缀），密码替换为第 1 步设置的密码（若包含特殊字符请做 URL 百分号编码）：
   ```text
   postgresql://migration_gate_ro.<project-ref>:<URL_ENCODED_PASSWORD>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require
   ```
3. 打开 GitHub 仓库 → **Settings → Secrets and variables → Actions → New repository secret**：
   - **Name**：`SUPABASE_MIGRATION_CHECK_DB_URL`
   - **Secret**：粘贴上面的 Session Pooler 只读连接串
   - 点击 **Add secret** 保存。

### 第 3 步：在 GitHub Ruleset（`Protect main`）中开启 Required status check

1. 打开 GitHub 仓库 → **Settings → Rules → Rulesets → `Protect main`**。
2. 开启 **Require status checks to pass**。
3. 点击 **Add checks**，搜索并勾选 `migration-gate`（若首次配置时搜索不到，先在任意 PR 上触发一次 `Supabase Migration Gate` workflow 即可出现）。
4. 保存 Ruleset。

---

## 日常使用说明

当你的 PR 新增了 `supabase/migrations/<version>_<name>.sql` 文件时，合并前需先在线上执行迁移：

### 方式一（推荐）：使用 Supabase CLI

```bash
npx supabase db push
```

`supabase db push` 会自动执行尚未运行的迁移 SQL，并将版本号写入 `supabase_migrations.schema_migrations`。完成后推送 PR（或重跑检查），`migration-gate` 即可变绿。

### 方式二：已在 Supabase SQL Editor 手动执行 SQL

如果你是直接把迁移 SQL 粘贴到线上 Supabase **SQL Editor** 执行的，表结构虽已变更但 `schema_migrations` 尚未登记该版本号，此时门禁会失败并打印一条只包含缺失版本号的补录 SQL，例如：

```sql
INSERT INTO supabase_migrations.schema_migrations (version)
VALUES
  ('20261215120000')
ON CONFLICT (version) DO NOTHING;
```

在 Supabase SQL Editor 执行该补录语句后，回到 GitHub PR 页面点击 **Re-run failed jobs**，约 5 秒即可通过门禁并解锁合并。

### 本地自检

```bash
BASE_REF=origin/main \
SUPABASE_MIGRATION_CHECK_DB_URL='postgresql://migration_gate_ro.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require' \
node scripts/check-supabase-migrations.mjs
```
