-- The official experience's model console (server/console-store.ts).
--
-- console_settings: which model each role uses and the limits on OpenRouter
-- calls, written from the /console page by an administrator.
-- openrouter_usage: OpenRouter calls per user per day, counted by the proxy.
--
-- Both are server-only: no role but service_role can read or write them, so
-- neither the settings nor anyone's usage can be read through the public API.

create table if not exists public.console_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

create table if not exists public.openrouter_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  requests integer not null default 0,
  primary key (user_id, day)
);

alter table public.console_settings enable row level security;
alter table public.openrouter_usage enable row level security;

revoke all on public.console_settings from anon, authenticated;
revoke all on public.openrouter_usage from anon, authenticated;

-- Granted outright: newer projects give service_role nothing on new tables
-- by default, and the console's save then fails with 42501.
grant select, insert, update, delete on public.console_settings to service_role;
grant select, insert, update on public.openrouter_usage to service_role;

-- Count one OpenRouter call for a user today, unless the day's limit is reached.
-- Returns whether the call may go ahead. One statement, so concurrent calls
-- cannot both take the last place.
create or replace function public.take_openrouter_request(p_user_id uuid, p_limit integer)
returns boolean
language sql
set search_path = public
as $$
  with counted as (
    insert into public.openrouter_usage as usage (user_id, day, requests)
    values (p_user_id, (now() at time zone 'utc')::date, 1)
    on conflict (user_id, day) do update
      set requests = usage.requests + 1
      where usage.requests < p_limit
    returning 1
  )
  select exists (select 1 from counted) and p_limit > 0;
$$;

revoke all on function public.take_openrouter_request(uuid, integer) from public, anon, authenticated;
grant execute on function public.take_openrouter_request(uuid, integer) to service_role;
