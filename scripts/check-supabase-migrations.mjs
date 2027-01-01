#!/usr/bin/env node
// Read-only PR gate verifying that newly added Supabase SQL migrations have
// already been applied to production (`supabase_migrations.schema_migrations`).
//
// Usage:
//   BASE_REF=origin/main SUPABASE_MIGRATION_CHECK_DB_URL=... node scripts/check-supabase-migrations.mjs
//   node scripts/check-supabase-migrations.mjs --base origin/main

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = 'supabase/migrations';
export const MIGRATION_FILE_REGEX = /^supabase\/migrations\/(\d+)_[A-Za-z0-9_-]+\.sql$/;
export const SCHEMA_MIGRATIONS_QUERY =
  'SELECT version FROM supabase_migrations.schema_migrations;';
export const DOCS_PATH = 'docs/supabase-migration-gate.md';

const PSQL_CONNECT_TIMEOUT = '15';
const PSQL_READ_ONLY_OPTIONS =
  '-c default_transaction_read_only=on -c statement_timeout=10000';

const SUPPORTED_URL_QUERY_TO_PG_ENV = {
  sslmode: 'PGSSLMODE',
  sslrootcert: 'PGSSLROOTCERT',
  connect_timeout: 'PGCONNECT_TIMEOUT',
  application_name: 'PGAPPNAME',
  channel_binding: 'PGCHANNELBINDING',
};

const PG_ENV_KEYS_TO_CLEAR = [
  'PGHOST',
  'PGHOSTADDR',
  'PGPORT',
  'PGDATABASE',
  'PGUSER',
  'PGPASSWORD',
  'PGPASSFILE',
  'PGSERVICE',
  'PGSERVICEFILE',
  'PGSSLMODE',
  'PGSSLROOTCERT',
  'PGAPPNAME',
  'PGCHANNELBINDING',
  'PGURI',
];

/**
 * Parse `git diff --name-status --no-renames` output into structured entries.
 *
 * @param {string} diffOutput
 * @returns {Array<{ status: string, path: string }>}
 */
export function parseMigrationDiff(diffOutput) {
  if (!diffOutput || typeof diffOutput !== 'string') return [];

  const changes = [];
  for (const rawLine of diffOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const parts = line.split('\t');
    if (parts.length < 2) continue;

    const status = parts[0].trim();
    // With --no-renames git emits `<status>\t<path>`. If a rename/copy line
    // still appears (`R100\told\tnew`), preserve the old path so it is caught as
    // a disallowed modification of an existing migration.
    const filePath = (parts[1] ?? '').trim().replace(/\\/g, '/');
    if (!status || !filePath) continue;

    changes.push({ status, path: filePath });
  }
  return changes;
}

/**
 * Validate migration file changes under `supabase/migrations/`.
 *
 * Rules:
 * - Only newly added files (`A`) are allowed.
 * - Existing migrations must never be modified (`M`), deleted (`D`), or renamed.
 * - Added files must match `^supabase/migrations/(\d+)_[A-Za-z0-9_-]+\.sql$`.
 * - Added files must not share duplicate version numbers.
 *
 * @param {Array<{ status: string, path: string }>} changes
 */
export function validateMigrationChanges(changes) {
  const added = [];
  const modifiedOrDeleted = [];
  const invalidAdded = [];

  for (const change of changes) {
    if (change.status === 'A') {
      const match = MIGRATION_FILE_REGEX.exec(change.path);
      if (match) {
        added.push({ path: change.path, version: match[1] });
      } else {
        invalidAdded.push({ path: change.path });
      }
    } else {
      modifiedOrDeleted.push({ status: change.status, path: change.path });
    }
  }

  const pathsByVersion = new Map();
  for (const entry of added) {
    const list = pathsByVersion.get(entry.version) ?? [];
    list.push(entry.path);
    pathsByVersion.set(entry.version, list);
  }

  const duplicateVersions = [];
  for (const [version, paths] of pathsByVersion.entries()) {
    if (paths.length > 1) {
      duplicateVersions.push({ version, paths });
    }
  }

  const isValid =
    modifiedOrDeleted.length === 0 &&
    invalidAdded.length === 0 &&
    duplicateVersions.length === 0;

  return {
    isValid,
    added,
    modifiedOrDeleted,
    invalidAdded,
    duplicateVersions,
  };
}

/**
 * Parse `psql -At` stdout lines into a Set of applied migration version strings.
 *
 * @param {string} stdout
 * @returns {Set<string>}
 */
export function parseAppliedVersions(stdout) {
  const versions = new Set();
  if (!stdout || typeof stdout !== 'string') return versions;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const version = rawLine.trim();
    if (version) versions.add(version);
  }
  return versions;
}

/**
 * Partition newly added migrations into applied vs missing based on production records.
 *
 * @param {Array<{ path: string, version: string }>} addedMigrations
 * @param {Iterable<string>} appliedVersions
 */
export function findMissingMigrations(addedMigrations, appliedVersions) {
  const appliedSet =
    appliedVersions instanceof Set ? appliedVersions : new Set(appliedVersions);
  const applied = [];
  const missing = [];
  for (const migration of addedMigrations) {
    if (appliedSet.has(migration.version)) {
      applied.push(migration);
    } else {
      missing.push(migration);
    }
  }
  return { applied, missing };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Redact Postgres connection strings and passwords from error messages/logs.
 *
 * @param {unknown} rawMessage
 * @param {string} [dbUrl='']
 * @returns {string}
 */
export function sanitizeErrorMessage(rawMessage, dbUrl = '') {
  let text =
    rawMessage instanceof Error
      ? rawMessage.message
      : typeof rawMessage === 'string'
        ? rawMessage
        : String(rawMessage ?? '');

  const trimmedUrl = typeof dbUrl === 'string' ? dbUrl.trim() : '';
  if (trimmedUrl) {
    text = text.replace(new RegExp(escapeRegExp(trimmedUrl), 'g'), '[REDACTED_DB_URL]');
    try {
      const parsed = new URL(trimmedUrl);
      const secrets = new Set();
      if (parsed.password) {
        secrets.add(parsed.password);
        try {
          const decoded = decodeURIComponent(parsed.password);
          if (decoded) secrets.add(decoded);
        } catch {
          // Ignore malformed percent-encoding.
        }
      }
      // Replace longer strings first so partial overlaps don't leave fragments behind.
      for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
        text = text.replace(new RegExp(escapeRegExp(secret), 'g'), '[REDACTED]');
      }
    } catch {
      // Non-URL libpq conninfo string; handled by keyword regex below.
    }
  }

  // Redact any full postgres:// or postgresql:// URI that might remain.
  text = text.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_DB_URL]');
  // Redact libpq key=value password fields (single-quoted or unquoted).
  text = text.replace(/\bpassword\s*=\s*(?:'[^']*'|"[^"]*"|\S+)/gi, 'password=[REDACTED]');

  return text;
}

/**
 * Build safe `psql` arguments and environment variables.
 *
 * When `dbUrl` is a standard single-host `postgres://` or `postgresql://` URL
 * with supported query parameters, credentials are passed via libpq `PG*`
 * environment variables so the password never appears in process arguments.
 *
 * @param {string} dbUrl
 * @param {Record<string, string | undefined>} [baseEnv=process.env]
 * @returns {{ args: string[], env: Record<string, string | undefined> }}
 */
export function buildPsqlInvocation(dbUrl, baseEnv = process.env) {
  const trimmedUrl = typeof dbUrl === 'string' ? dbUrl.trim() : '';
  const env = { ...baseEnv };
  for (const key of PG_ENV_KEYS_TO_CLEAR) {
    delete env[key];
  }

  env.PGCONNECT_TIMEOUT = PSQL_CONNECT_TIMEOUT;
  env.PGOPTIONS = PSQL_READ_ONLY_OPTIONS;

  const baseArgs = ['-X', '-v', 'ON_ERROR_STOP=1', '-At'];

  try {
    const parsed = new URL(trimmedUrl);
    const isPostgresScheme =
      parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
    const hasSingleHost = Boolean(parsed.hostname) && !parsed.hostname.includes(',');

    if (isPostgresScheme && hasSingleHost) {
      let allParamsSupported = true;
      for (const key of parsed.searchParams.keys()) {
        if (!(key in SUPPORTED_URL_QUERY_TO_PG_ENV)) {
          allParamsSupported = false;
          break;
        }
      }

      if (allParamsSupported) {
        env.PGHOST = parsed.hostname;
        if (parsed.port) env.PGPORT = parsed.port;
        if (parsed.username) env.PGUSER = decodeURIComponent(parsed.username);
        if (parsed.password) env.PGPASSWORD = decodeURIComponent(parsed.password);
        const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
        if (dbName) env.PGDATABASE = dbName;

        for (const [param, envKey] of Object.entries(SUPPORTED_URL_QUERY_TO_PG_ENV)) {
          const val = parsed.searchParams.get(param);
          if (val !== null && val !== '') {
            env[envKey] = val;
          }
        }
        if (!env.PGSSLMODE) {
          env.PGSSLMODE = 'require';
        }

        return {
          args: [...baseArgs, '-c', SCHEMA_MIGRATIONS_QUERY],
          env,
        };
      }
    }
  } catch {
    // Fall back to passing the conninfo string via -d.
  }

  return {
    args: [...baseArgs, '-d', trimmedUrl, '-c', SCHEMA_MIGRATIONS_QUERY],
    env,
  };
}

export function formatInvalidChangesMessage(validation) {
  const lines = [
    '[migration-gate] 迁移文件变更校验失败 / Supabase migration validation failed:',
  ];

  if (validation.modifiedOrDeleted.length > 0) {
    lines.push('');
    lines.push(
      '❌ 已合入主线的迁移文件不可修改或删除，请新增一条新的时间戳迁移文件。',
    );
    lines.push(
      '   Existing migrations on main must not be modified or deleted; add a new timestamped migration file instead:',
    );
    for (const item of validation.modifiedOrDeleted) {
      lines.push(`   - [${item.status}] ${item.path}`);
    }
  }

  if (validation.invalidAdded.length > 0) {
    lines.push('');
    lines.push(
      '❌ 新增迁移文件名不符合规范 / Invalid migration filename(s):',
    );
    lines.push(
      `   要求格式 / Expected format: ${MIGRATIONS_DIR}/<digits>_<name>.sql (${MIGRATION_FILE_REGEX.source})`,
    );
    lines.push(
      '   示例 / Example: supabase/migrations/20261215120000_issue_reports.sql',
    );
    for (const item of validation.invalidAdded) {
      lines.push(`   - ${item.path}`);
    }
  }

  if (validation.duplicateVersions.length > 0) {
    lines.push('');
    lines.push(
      '❌ 新增迁移存在重复版本号 / Duplicate migration version(s) detected:',
    );
    for (const dup of validation.duplicateVersions) {
      lines.push(`   - version ${dup.version}: ${dup.paths.join(', ')}`);
    }
  }

  return lines.join('\n');
}

export function formatMissingSecretMessage() {
  return [
    '[migration-gate] 检测到 supabase/migrations/ 新增迁移，但未配置只读数据库连接串（fail-closed）。',
    'Detected new Supabase migration(s), but SUPABASE_MIGRATION_CHECK_DB_URL is not set (fail-closed).',
    '',
    '请按以下步骤配置 GitHub Secret `SUPABASE_MIGRATION_CHECK_DB_URL`（只读 Postgres Session Pooler 连接串）：',
    `详见配置文档 / See setup guide: ${DOCS_PATH}`,
    '（注：外部 Fork PR 默认无法访问仓库 Secret，此门禁按安全策略拒绝放行。）',
  ].join('\n');
}

export function formatMissingMigrationsMessage(missingMigrations) {
  const valuesLines = missingMigrations
    .map((m) => `  ('${m.version}')`)
    .join(',\n');

  const lines = [
    '[migration-gate] ❌ 线上 Supabase 尚未应用以下新增迁移，已阻止合并 / Missing migration(s) in production Supabase:',
    '',
    ...missingMigrations.map((m) => `  - ${m.path} (version: ${m.version})`),
    '',
    '请先将迁移应用到线上 Supabase，完成后再合并：',
    '',
    '方式 1（推荐 / Recommended）：使用 Supabase CLI 推送并自动登记 schema_migrations：',
    '  npx supabase db push',
    '',
    '方式 2（若已通过 Supabase SQL Editor 手动执行了上述 SQL）：',
    '  在 Supabase SQL Editor 补录缺失的版本号记录：',
    '  INSERT INTO supabase_migrations.schema_migrations (version)',
    '  VALUES',
    valuesLines,
    '  ON CONFLICT (version) DO NOTHING;',
    '',
    '完成后，在 GitHub PR 页面点击 "Re-run failed jobs"，约 5 秒即可通过门禁解锁合并。',
    `更多说明 / Docs: ${DOCS_PATH}`,
  ];

  return lines.join('\n');
}

export function formatQueryErrorMessage(error, dbUrl) {
  const safeDetails = sanitizeErrorMessage(error, dbUrl);
  return [
    '[migration-gate] ❌ 查询线上 supabase_migrations.schema_migrations 失败（fail-closed）。',
    'Failed to query supabase_migrations.schema_migrations (fail-closed).',
    '',
    `错误详情（已脱敏）/ Sanitized error: ${safeDetails}`,
    '',
    '请检查：',
    '  1. GitHub Secret `SUPABASE_MIGRATION_CHECK_DB_URL` 是否使用了 IPv4 兼容的 Session Pooler 连接串；',
    '  2. 只读角色是否拥有 `USAGE ON SCHEMA supabase_migrations` 与 `SELECT ON supabase_migrations.schema_migrations` 权限；',
    `  3. 参考配置文档 / Setup guide: ${DOCS_PATH}`,
  ].join('\n');
}

export function formatSuccessMessage(appliedMigrations) {
  const lines = [
    `[migration-gate] ✅ 线上 Supabase 已存在全部 ${appliedMigrations.length} 条新增迁移 / All ${appliedMigrations.length} new migration(s) verified in production:`,
    ...appliedMigrations.map((m) => `  - ${m.path} (version: ${m.version})`),
  ];
  return lines.join('\n');
}

/**
 * Run git diff to collect changes under `supabase/migrations/`.
 *
 * @param {string} baseRef
 * @param {string} [cwd=process.cwd()]
 * @returns {string}
 */
export function getMigrationDiff(baseRef, cwd = process.cwd()) {
  return execFileSync(
    'git',
    [
      '-c',
      'core.quotepath=false',
      'diff',
      '--name-status',
      '--no-renames',
      `${baseRef}...HEAD`,
      '--',
      MIGRATIONS_DIR,
    ],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

/**
 * Query `supabase_migrations.schema_migrations` using `psql` in read-only mode.
 *
 * @param {string} dbUrl
 * @returns {Set<string>}
 */
export function querySchemaMigrations(dbUrl) {
  const { args, env } = buildPsqlInvocation(dbUrl);
  try {
    const stdout = execFileSync('psql', args, {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return parseAppliedVersions(stdout);
  } catch (error) {
    const parts = [];
    if (error && typeof error === 'object') {
      if ('stderr' in error && error.stderr) parts.push(String(error.stderr).trim());
      if ('message' in error && error.message) parts.push(String(error.message).trim());
    } else {
      parts.push(String(error));
    }
    const rawDetail = parts.filter(Boolean).join('\n');
    throw new Error(sanitizeErrorMessage(rawDetail, dbUrl));
  }
}

/**
 * Execute the full Supabase migration gate check.
 * External I/O is injectable so unit tests can cover every branch deterministically.
 *
 * @param {object} [options]
 * @param {string} [options.baseRef]
 * @param {string} [options.dbUrl]
 * @param {(baseRef: string) => string} [options.getDiff]
 * @param {(dbUrl: string) => Promise<Iterable<string>> | Iterable<string>} [options.queryAppliedVersions]
 */
export async function runMigrationGate(options = {}) {
  const baseRef = options.baseRef || process.env.BASE_REF || 'origin/main';
  const dbUrl =
    options.dbUrl !== undefined
      ? options.dbUrl
      : (process.env.SUPABASE_MIGRATION_CHECK_DB_URL ?? '');
  const getDiff = options.getDiff ?? getMigrationDiff;
  const queryAppliedVersions =
    options.queryAppliedVersions ?? querySchemaMigrations;

  let diffOutput;
  try {
    diffOutput = getDiff(baseRef);
  } catch (error) {
    const detail = sanitizeErrorMessage(error, dbUrl);
    return {
      ok: false,
      reason: 'git_diff_failed',
      message: [
        `[migration-gate] ❌ 执行 git diff (${baseRef}...HEAD -- ${MIGRATIONS_DIR}) 失败 / Failed to compute migration diff:`,
        detail,
      ].join('\n'),
    };
  }

  const changes = parseMigrationDiff(diffOutput);
  if (changes.length === 0) {
    return {
      ok: true,
      skipped: true,
      reason: 'no_migration_changes',
      added: [],
      missing: [],
      message:
        '[migration-gate] ✅ 未检测到 supabase/migrations/ 变更，跳过查库直接通过。 / No changes under supabase/migrations/; skipping DB check.',
    };
  }

  const validation = validateMigrationChanges(changes);
  if (!validation.isValid) {
    return {
      ok: false,
      reason: 'invalid_migration_changes',
      validation,
      message: formatInvalidChangesMessage(validation),
    };
  }

  const trimmedDbUrl = typeof dbUrl === 'string' ? dbUrl.trim() : '';
  if (!trimmedDbUrl) {
    return {
      ok: false,
      reason: 'missing_db_url',
      added: validation.added,
      message: formatMissingSecretMessage(),
    };
  }

  let appliedVersions;
  try {
    appliedVersions = await queryAppliedVersions(trimmedDbUrl);
  } catch (error) {
    return {
      ok: false,
      reason: 'db_query_failed',
      added: validation.added,
      message: formatQueryErrorMessage(error, trimmedDbUrl),
    };
  }

  const { applied, missing } = findMissingMigrations(
    validation.added,
    appliedVersions,
  );
  if (missing.length > 0) {
    return {
      ok: false,
      reason: 'missing_applied_migrations',
      added: validation.added,
      applied,
      missing,
      message: formatMissingMigrationsMessage(missing),
    };
  }

  return {
    ok: true,
    skipped: false,
    reason: 'all_migrations_applied',
    added: validation.added,
    applied,
    missing: [],
    message: formatSuccessMessage(applied),
  };
}

function parseCliBaseRef(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base' && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return undefined;
}

async function main() {
  const baseRef = parseCliBaseRef(process.argv.slice(2));
  const result = await runMigrationGate({ baseRef });
  if (result.ok) {
    console.log(result.message);
  } else {
    console.error(result.message);
    process.exitCode = 1;
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((error) => {
    const safe = sanitizeErrorMessage(
      error,
      process.env.SUPABASE_MIGRATION_CHECK_DB_URL ?? '',
    );
    console.error(`[migration-gate] ❌ 未预期错误 / Unexpected error: ${safe}`);
    process.exitCode = 1;
  });
}
