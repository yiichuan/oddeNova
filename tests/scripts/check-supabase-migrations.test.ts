import { describe, expect, it, vi } from 'vitest';
import {
  DOCS_PATH,
  SCHEMA_MIGRATIONS_QUERY,
  buildPsqlInvocation,
  findMissingMigrations,
  parseAppliedVersions,
  parseMigrationDiff,
  runMigrationGate,
  sanitizeErrorMessage,
  validateMigrationChanges,
} from '../../scripts/check-supabase-migrations.mjs';

describe('check-supabase-migrations pure helpers', () => {
  it('parses git diff --name-status output cleanly', () => {
    const raw = [
      'A\tsupabase/migrations/20261215120000_issue_reports.sql',
      'M\tsupabase/migrations/20260707000000_account_sessions.sql',
      'D\tsupabase/migrations/20260816000000_favorites.sql',
      '',
    ].join('\n');

    expect(parseMigrationDiff(raw)).toEqual([
      { status: 'A', path: 'supabase/migrations/20261215120000_issue_reports.sql' },
      { status: 'M', path: 'supabase/migrations/20260707000000_account_sessions.sql' },
      { status: 'D', path: 'supabase/migrations/20260816000000_favorites.sql' },
    ]);
  });

  it('parses psql -At stdout into a Set of version strings', () => {
    const stdout = '20260707000000\r\n20261215120000\n\n  20261220090000  \n';
    expect([...parseAppliedVersions(stdout)]).toEqual([
      '20260707000000',
      '20261215120000',
      '20261220090000',
    ]);
  });

  it('detects duplicate version numbers in added migrations', () => {
    const result = validateMigrationChanges([
      { status: 'A', path: 'supabase/migrations/20261220000000_first.sql' },
      { status: 'A', path: 'supabase/migrations/20261220000000_second.sql' },
    ]);
    expect(result.isValid).toBe(false);
    expect(result.duplicateVersions).toEqual([
      {
        version: '20261220000000',
        paths: [
          'supabase/migrations/20261220000000_first.sql',
          'supabase/migrations/20261220000000_second.sql',
        ],
      },
    ]);
  });

  it('partitions applied and missing migrations accurately', () => {
    const added = [
      { path: 'supabase/migrations/20261220000000_first.sql', version: '20261220000000' },
      { path: 'supabase/migrations/20261221000000_second.sql', version: '20261221000000' },
    ];
    const { applied, missing } = findMissingMigrations(added, new Set(['20261220000000']));
    expect(applied).toEqual([added[0]]);
    expect(missing).toEqual([added[1]]);
  });

  it('builds safe psql invocation using PG* env vars without secrets in args', () => {
    const dbUrl =
      'postgresql://migration_gate_ro.proj123:s3cr%40t%21Pass@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres';
    const { args, env } = buildPsqlInvocation(dbUrl, {
      PATH: '/usr/bin',
      PGPASSWORD: 'stale-password',
      PGHOST: 'stale-host',
    });

    expect(args).toEqual(['-X', '-v', 'ON_ERROR_STOP=1', '-At', '-c', SCHEMA_MIGRATIONS_QUERY]);
    expect(args.join(' ')).not.toContain('s3cr');
    expect(args.join(' ')).not.toContain('pooler.supabase.com');
    expect(env.PGHOST).toBe('aws-0-ap-southeast-1.pooler.supabase.com');
    expect(env.PGPORT).toBe('5432');
    expect(env.PGUSER).toBe('migration_gate_ro.proj123');
    expect(env.PGPASSWORD).toBe('s3cr@t!Pass');
    expect(env.PGDATABASE).toBe('postgres');
    expect(env.PGSSLMODE).toBe('require');
    expect(env.PGCONNECT_TIMEOUT).toBe('15');
    expect(env.PGOPTIONS).toBe(
      '-c default_transaction_read_only=on -c statement_timeout=10000',
    );
  });

  it('sanitizes full connection strings, encoded/decoded passwords, and libpq password fields', () => {
    const dbUrl =
      'postgresql://migration_gate_ro.proj:My%40Secret!99@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require';
    const rawError = [
      `Command failed: psql ${dbUrl}`,
      'psql: error: connection to server failed: password authentication failed for user "migration_gate_ro.proj" (pw My@Secret!99 / My%40Secret!99)',
      "conninfo: host=example.com password='inline-secret-value' dbname=postgres",
    ].join('\n');

    const safe = sanitizeErrorMessage(rawError, dbUrl);
    expect(safe).not.toContain(dbUrl);
    expect(safe).not.toContain('My@Secret!99');
    expect(safe).not.toContain('My%40Secret!99');
    expect(safe).not.toContain('inline-secret-value');
    expect(safe).not.toContain('pooler.supabase.com');
    expect(safe).toContain('[REDACTED_DB_URL]');
    expect(safe).toContain('[REDACTED]');
    expect(safe).toContain('password=[REDACTED]');
  });
});

describe('runMigrationGate', () => {
  it('passes immediately without querying DB when there are no migration changes', async () => {
    const queryAppliedVersions = vi.fn();
    const result = await runMigrationGate({
      baseRef: 'origin/main',
      dbUrl: '',
      getDiff: () => '',
      queryAppliedVersions,
    });

    expect(result.ok).toBe(true);
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('no_migration_changes');
    expect(queryAppliedVersions).not.toHaveBeenCalled();
  });

  it('passes when one or more valid added migrations all exist in production', async () => {
    const dbUrl =
      'postgresql://migration_gate_ro.proj:secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres';
    const queryAppliedVersions = vi
      .fn()
      .mockResolvedValue(new Set(['20260707000000', '20261220000000', '20261221000000']));

    const result = await runMigrationGate({
      baseRef: 'origin/main',
      dbUrl,
      getDiff: () =>
        [
          'A\tsupabase/migrations/20261220000000_first_feature.sql',
          'A\tsupabase/migrations/20261221000000_second-feature.sql',
        ].join('\n'),
      queryAppliedVersions,
    });

    expect(result.ok).toBe(true);
    expect(result.skipped).toBe(false);
    expect(result.missing).toEqual([]);
    expect(queryAppliedVersions).toHaveBeenCalledTimes(1);
    expect(queryAppliedVersions).toHaveBeenCalledWith(dbUrl);
    expect(result.message).toContain('20261220000000_first_feature.sql');
    expect(result.message).toContain('20261221000000_second-feature.sql');
  });

  it('fails and prints exact missing list and remediation steps when some migrations are missing', async () => {
    const queryAppliedVersions = vi
      .fn()
      .mockResolvedValue(new Set(['20261220000000']));

    const result = await runMigrationGate({
      baseRef: 'origin/main',
      dbUrl: 'postgresql://user:pass@aws-0-us-east-1.pooler.supabase.com:5432/postgres',
      getDiff: () =>
        [
          'A\tsupabase/migrations/20261220000000_already_applied.sql',
          'A\tsupabase/migrations/20261221010203_not_applied_yet.sql',
          'A\tsupabase/migrations/20261222040506_also_missing.sql',
        ].join('\n'),
      queryAppliedVersions,
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('missing_applied_migrations');
    expect(result.missing).toEqual([
      {
        path: 'supabase/migrations/20261221010203_not_applied_yet.sql',
        version: '20261221010203',
      },
      {
        path: 'supabase/migrations/20261222040506_also_missing.sql',
        version: '20261222040506',
      },
    ]);
    expect(result.message).toContain('20261221010203_not_applied_yet.sql');
    expect(result.message).toContain('20261222040506_also_missing.sql');
    expect(result.message).not.toContain('20261220000000_already_applied.sql');
    expect(result.message).toContain('npx supabase db push');
    expect(result.message).toContain(
      'INSERT INTO supabase_migrations.schema_migrations (version)',
    );
    expect(result.message).toContain("('20261221010203')");
    expect(result.message).toContain("('20261222040506')");
    expect(result.message).not.toContain("('20261220000000')");
    expect(result.message).toContain('ON CONFLICT (version) DO NOTHING;');
    expect(result.message).toContain('Re-run failed jobs');
  });

  it('fails without querying DB when an added migration filename is invalid', async () => {
    const queryAppliedVersions = vi.fn();
    const result = await runMigrationGate({
      baseRef: 'origin/main',
      dbUrl: 'postgresql://user:pass@aws-0-us-east-1.pooler.supabase.com:5432/postgres',
      getDiff: () => 'A\tsupabase/migrations/add_users_table.sql\n',
      queryAppliedVersions,
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('invalid_migration_changes');
    expect(queryAppliedVersions).not.toHaveBeenCalled();
    expect(result.message).toContain('supabase/migrations/add_users_table.sql');
  });

  it('fails without querying DB when an existing migration is modified or deleted', async () => {
    const queryAppliedVersions = vi.fn();
    const result = await runMigrationGate({
      baseRef: 'origin/main',
      dbUrl: 'postgresql://user:pass@aws-0-us-east-1.pooler.supabase.com:5432/postgres',
      getDiff: () =>
        [
          'M\tsupabase/migrations/20261215120000_issue_reports.sql',
          'D\tsupabase/migrations/20260707000000_account_sessions.sql',
        ].join('\n'),
      queryAppliedVersions,
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('invalid_migration_changes');
    expect(queryAppliedVersions).not.toHaveBeenCalled();
    expect(result.message).toContain(
      '已合入主线的迁移文件不可修改或删除，请新增一条新的时间戳迁移文件',
    );
    expect(result.message).toContain('20261215120000_issue_reports.sql');
    expect(result.message).toContain('20260707000000_account_sessions.sql');
  });

  it('fails closed when migrations are added but SUPABASE_MIGRATION_CHECK_DB_URL is missing', async () => {
    const queryAppliedVersions = vi.fn();
    const result = await runMigrationGate({
      baseRef: 'origin/main',
      dbUrl: '   ',
      getDiff: () => 'A\tsupabase/migrations/20261225000000_new_table.sql\n',
      queryAppliedVersions,
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('missing_db_url');
    expect(queryAppliedVersions).not.toHaveBeenCalled();
    expect(result.message).toContain('SUPABASE_MIGRATION_CHECK_DB_URL');
    expect(result.message).toContain(DOCS_PATH);
  });

  it('fails with a sanitized error message (no password or connection string) when DB query throws', async () => {
    const dbUrl =
      'postgresql://migration_gate_ro.proj:TopSecret%232026@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=require';
    const queryAppliedVersions = vi.fn().mockRejectedValue(
      new Error(
        `psql failed for ${dbUrl}: FATAL: password authentication failed with TopSecret#2026 (encoded TopSecret%232026)`,
      ),
    );

    const result = await runMigrationGate({
      baseRef: 'origin/main',
      dbUrl,
      getDiff: () => 'A\tsupabase/migrations/20261225000000_new_table.sql\n',
      queryAppliedVersions,
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('db_query_failed');
    expect(result.message).not.toContain(dbUrl);
    expect(result.message).not.toContain('TopSecret#2026');
    expect(result.message).not.toContain('TopSecret%232026');
    expect(result.message).not.toContain('pooler.supabase.com');
    expect(result.message).toContain('[REDACTED_DB_URL]');
    expect(result.message).toContain('[REDACTED]');
    expect(result.message).toContain(DOCS_PATH);
  });

  it('fails closed when git diff throws an error', async () => {
    const result = await runMigrationGate({
      baseRef: 'origin/nonexistent',
      dbUrl: '',
      getDiff: () => {
        throw new Error('fatal: Invalid symmetric difference expression');
      },
      queryAppliedVersions: vi.fn(),
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('git_diff_failed');
    expect(result.message).toContain('origin/nonexistent');
  });
});
