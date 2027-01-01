-- The handler verifies the client's base. Compare that same row again
-- under lock; the preflight read alone is not a concurrency guard.
create or replace function public.save_session_grid(
  expected jsonb, desired jsonb, grid_only boolean
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  prior public.sessions;
  target public.sessions := jsonb_populate_record(null::public.sessions, desired);
  base public.sessions := jsonb_populate_record(null::public.sessions, expected);
  stamp timestamptz;
begin
  select * into prior from public.sessions
    where id = target.id and user_id = auth.uid() for update;
  if not found or prior.id is distinct from base.id
    or prior.updated_at is distinct from base.updated_at
    or prior.grid_settings is distinct from base.grid_settings
    or prior.code is distinct from base.code or prior.messages is distinct from base.messages
    or prior.title is distinct from base.title or prior.input_mode is distinct from base.input_mode
    or prior.revisions is distinct from base.revisions or prior.external_source is distinct from base.external_source
    or prior.suggestions is distinct from base.suggestions or prior.favorited_at is distinct from base.favorited_at
  then return false; end if;

  stamp := greatest(clock_timestamp(), prior.updated_at + interval '1 millisecond');
  if grid_only then
    update public.sessions set grid_settings = target.grid_settings, updated_at = stamp
      where id = prior.id and user_id = auth.uid();
  else
    update public.sessions set grid_settings = target.grid_settings, updated_at = stamp,
      code = target.code, messages = target.messages, title = target.title,
      input_mode = target.input_mode, revisions = target.revisions, suggestions = target.suggestions,
      external_source = target.external_source
      where id = prior.id and user_id = auth.uid();
  end if;
  return found;
end;
$$;
revoke all on function public.save_session_grid(jsonb,jsonb,boolean) from public;
grant execute on function public.save_session_grid(jsonb,jsonb,boolean) to authenticated;
