-- Import legacy data into one group. For an isolated Preview database, run
-- this migration in a transaction with SET LOCAL app.model_console_legacy_group
-- = 'nonproduction'. A shared database imports legacy data to Production.
insert into public.console_settings (key, value, updated_at, updated_by)
select case current_setting('app.model_console_legacy_group', true)
    when 'nonproduction' then 'nonproduction.' else 'production.' end || key,
  value, updated_at, updated_by
from public.console_settings
where key in (
  'model.router', 'model.session', 'model.samples', 'model.humming', 'model.intent',
  'limit.openrouter_daily_requests', 'limit.openrouter_max_tokens'
)
on conflict (key) do nothing;

create table public.scoped_model_usage (
  environment text not null check (environment in ('production', 'nonproduction')),
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  requests integer not null,
  primary key (environment, user_id, day)
);

alter table public.scoped_model_usage enable row level security;
revoke all on public.scoped_model_usage from public, anon, authenticated;
grant select, insert, update on public.scoped_model_usage to service_role;

insert into public.scoped_model_usage (environment, user_id, day, requests)
select case current_setting('app.model_console_legacy_group', true)
    when 'nonproduction' then 'nonproduction' else 'production' end,
  user_id, day, requests
from public.openrouter_usage
where day = (now() at time zone 'utc')::date
on conflict do nothing;

create function public.take_scoped_model_request(p_environment text, p_user_id uuid, p_limit integer)
returns boolean
language sql
set search_path = public
as $$
  with counted as (
    insert into public.scoped_model_usage as usage (environment, user_id, day, requests)
    select p_environment, p_user_id, (now() at time zone 'utc')::date, 1
    where p_limit > 0
    on conflict (environment, user_id, day) do update
      set requests = usage.requests + 1
      where usage.requests < p_limit
    returning 1
  )
  select exists (select 1 from counted);
$$;

revoke all on function public.take_scoped_model_request(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.take_scoped_model_request(text, uuid, integer) to service_role;
