-- Legacy sessions remain NULL. A reset keeps its write version but no meter.
alter table public.sessions add column if not exists grid_settings jsonb;

create or replace function public.check_session_grid_settings()
returns trigger language plpgsql set search_path = '' as $$
declare
  grid jsonb := new.grid_settings;
  meter jsonb := grid->'value';
begin
  if tg_op = 'UPDATE' and grid is not distinct from old.grid_settings then
    return new;
  end if;
  if grid is null then
    if tg_op = 'UPDATE' then new.grid_settings := old.grid_settings; end if;
    return new;
  end if;
  if (jsonb_typeof(grid) = 'object' and grid - 'value' - 'version' = '{}'::jsonb
      and jsonb_typeof(grid->'version') = 'number'
      and (grid->>'version') ~ '^[1-9][0-9]{0,15}$'
      and (grid->>'version')::numeric <= 9007199254740991
      and (meter = 'null'::jsonb or (
        jsonb_typeof(meter) = 'object' and meter - 'source' - 'n' - 'd' = '{}'::jsonb
        and jsonb_typeof(meter->'source') = 'string' and (meter->>'source') ~ '^[0-9a-f]{64}$'
        and jsonb_typeof(meter->'n') = 'number' and (meter->>'n') ~ '^([1-9]|[12][0-9]|3[0-2])$'
        and meter->'d' in ('2'::jsonb, '4'::jsonb, '8'::jsonb, '16'::jsonb)
      ))) is not true then
    raise exception 'Invalid grid settings' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and (grid->>'version')::bigint <= (old.grid_settings->>'version')::bigint then
    raise exception 'Stale grid version' using errcode = 'PT409';
  end if;
  return new;
end;
$$;

drop trigger if exists check_session_grid_settings on public.sessions;
create trigger check_session_grid_settings before insert or update of grid_settings on public.sessions
for each row execute function public.check_session_grid_settings();
