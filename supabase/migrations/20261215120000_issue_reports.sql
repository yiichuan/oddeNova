-- Problem reports sent from a failed agent reply (server/issue-report.ts).
--
-- Server-only: no role but service_role can read or write it, so nobody's
-- report, conversation or code can be read through the public API. A report
-- from a signed-out visitor carries a hash of their IP instead of a user id;
-- either one is what the hourly limit counts.

create table if not exists public.issue_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid references auth.users(id) on delete set null,
  reporter_key text not null,
  session_id text,
  turn_id text,
  failure jsonb not null,
  note text,
  context jsonb,
  client jsonb not null,
  emailed boolean not null default false
);

create index if not exists issue_reports_reporter_recent
  on public.issue_reports (reporter_key, created_at desc);

alter table public.issue_reports enable row level security;

revoke all on public.issue_reports from anon, authenticated;

-- Granted outright: newer projects give service_role nothing on new tables.
grant select, insert, update on public.issue_reports to service_role;
