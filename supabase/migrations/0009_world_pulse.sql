-- Wildweb L1: the World Pulse (ADR-0034).
-- One row per UTC hour, written by `world_tick()` from the existing hourly cron
-- (and lazily by GET /world if the cron is late). Each pulse carries a fresh
-- random 128-bit seed drawn here at tick time, so nobody can compute a future
-- hour's weather or spawns, plus a compact JSON state:
--   weather: {block, seed, prev}  seed of the 3-hour weather block's first pulse
--                                 and of the block before it (shared/src/world/weather.ts)
--   day:     {index, seed}        seed of the UTC day's first pulse
--   activity:{attempts, catches}  catch attempts in the hour before the tick
-- Everything else is derived from the pulse by pure functions in shared/.
-- Only the last 48 pulses are kept: claims are verified against the stored window.

create extension if not exists pgcrypto with schema extensions;

create table public.world_pulses (
  hour timestamptz primary key check (extract(epoch from hour)::bigint % 3600 = 0),
  seed text not null check (seed ~ '^[0-9a-f]{32}$'),
  state jsonb not null check (
    jsonb_typeof(state) = 'object' and octet_length(state::text) <= 8192
  ),
  created_at timestamptz not null default now()
);

alter table public.world_pulses enable row level security;

revoke all on table public.world_pulses from public, anon, authenticated;
grant all on table public.world_pulses to service_role;

-- The JSON shape the Worker and the extension read (shared/src/world/pulse.ts):
-- hour is the UTC hour index (hours since the epoch), the same index as an
-- encounter slot.
create function public.world_pulse_json(p_row public.world_pulses)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case
    when p_row.hour is null then null
    else jsonb_build_object(
      'hour', (extract(epoch from p_row.hour)::bigint / 3600),
      'seed', p_row.seed,
      'state', p_row.state
    )
  end;
$$;

-- Idempotent per hour: the first call in an hour writes that hour's pulse, every
-- later call (cron retries, GET /world, catches) returns the same row. It never
-- backfills an hour older than the newest pulse. Pulses older than 48 hours are
-- deleted when a new one is written.
create function public.world_tick(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hour_index bigint := floor(extract(epoch from p_now) / 3600)::bigint;
  v_hour timestamptz := to_timestamp(v_hour_index * 3600);
  v_block bigint := floor(v_hour_index / 3.0)::bigint;
  v_day bigint := floor(v_hour_index / 24.0)::bigint;
  v_row public.world_pulses;
  v_prev public.world_pulses;
  v_seed text;
  v_weather jsonb;
  v_day_state jsonb;
  v_attempts int;
  v_catches int;
begin
  select * into v_row from public.world_pulses where hour = v_hour;
  if found then
    return public.world_pulse_json(v_row);
  end if;

  if exists (select 1 from public.world_pulses where hour > v_hour) then
    return null;
  end if;

  select * into v_prev
    from public.world_pulses
   where hour < v_hour
   order by hour desc
   limit 1;

  v_seed := encode(extensions.gen_random_bytes(16), 'hex');

  if v_prev.hour is not null and (v_prev.state -> 'weather' ->> 'block')::bigint = v_block then
    v_weather := v_prev.state -> 'weather';
  else
    v_weather := jsonb_build_object(
      'block', v_block,
      'seed', v_seed,
      'prev', coalesce(v_prev.state -> 'weather' ->> 'seed', v_seed)
    );
  end if;

  if v_prev.hour is not null and (v_prev.state -> 'day' ->> 'index')::bigint = v_day then
    v_day_state := v_prev.state -> 'day';
  else
    v_day_state := jsonb_build_object('index', v_day, 'seed', v_seed);
  end if;

  select count(*)::int, (count(*) filter (where caught))::int
    into v_attempts, v_catches
    from public.encounter_attempts
   where attempted_at >= v_hour - interval '1 hour'
     and attempted_at < v_hour;

  insert into public.world_pulses (hour, seed, state)
  values (
    v_hour,
    v_seed,
    jsonb_build_object(
      'v', 1,
      'weather', v_weather,
      'day', v_day_state,
      'activity', jsonb_build_object('attempts', v_attempts, 'catches', v_catches)
    )
  )
  on conflict (hour) do nothing;

  delete from public.world_pulses where hour <= v_hour - interval '48 hours';

  select * into v_row from public.world_pulses where hour = v_hour;
  return public.world_pulse_json(v_row);
end;
$$;

-- The stored pulse for the hour containing p_hour, or null (never creates one).
create function public.world_pulse_at(p_hour timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select public.world_pulse_json(p)
    from public.world_pulses p
   where p.hour = to_timestamp(floor(extract(epoch from p_hour) / 3600) * 3600);
$$;

revoke execute on function public.world_pulse_json(public.world_pulses)
  from public, anon, authenticated;
revoke execute on function public.world_tick(timestamptz) from public, anon, authenticated;
revoke execute on function public.world_pulse_at(timestamptz) from public, anon, authenticated;

grant execute on function public.world_pulse_json(public.world_pulses) to service_role;
grant execute on function public.world_tick(timestamptz) to service_role;
grant execute on function public.world_pulse_at(timestamptz) to service_role;
