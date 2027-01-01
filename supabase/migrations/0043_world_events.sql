-- Wildweb real-world events (E1, ADR-0122).
-- Curated calendar events and numbers-only public feeds are written by the
-- Worker's hourly cron (before world_tick) into public.world_events. world_tick()
-- copies the active rows into pulse.state.events, so weather, spawns and catch
-- checks are pure functions of the stored pulse. Copy is only a curated
-- copy_key (data/events/copy.json); feed text is never stored or shown.

create table public.world_events (
  id text primary key check (id ~ '^[a-z0-9-]{2,64}$'),
  kind text not null default 'real' check (kind = 'real'),
  category text not null check (category in ('sky', 'starfall', 'aurora', 'festival', 'eclipse')),
  source text not null check (source in ('sky', 'imo', 'noaa-swpc', 'festival')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  biome text check (biome is null or biome in ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands')),
  intensity int not null default 1 check (intensity between 1 and 5),
  effect jsonb not null default '{}'::jsonb check (
    jsonb_typeof(effect) = 'object' and octet_length(effect::text) <= 4096
  ),
  copy_key text not null check (copy_key ~ '^[a-z0-9-]{2,60}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

alter table public.world_events enable row level security;

revoke all on table public.world_events from public, anon, authenticated;
grant all on table public.world_events to service_role;

-- Replaces one source's events atomically (the hourly sync writes each source
-- in one call; a source that is switched off is replaced with an empty list).
create function public.world_events_replace_source(
  p_source text,
  p_events jsonb,
  p_now timestamptz
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event jsonb;
  v_count int := 0;
  v_id text;
begin
  if p_source is null or p_source not in ('sky', 'imo', 'noaa-swpc', 'festival') then
    raise exception 'unknown event source';
  end if;
  if p_events is null or jsonb_typeof(p_events) <> 'array' then
    raise exception 'events must be an array';
  end if;
  delete from public.world_events where source = p_source;
  for v_event in select value from jsonb_array_elements(p_events) loop
    v_id := v_event ->> 'id';
    insert into public.world_events (
      id, kind, category, source, starts_at, ends_at, biome, intensity, effect, copy_key, updated_at
    ) values (
      v_id,
      'real',
      v_event ->> 'category',
      p_source,
      to_timestamp((v_event ->> 'startsAt')::bigint / 1000.0),
      to_timestamp((v_event ->> 'endsAt')::bigint / 1000.0),
      v_event ->> 'biome',
      (v_event ->> 'intensity')::int,
      coalesce(v_event -> 'effect', '{}'::jsonb),
      v_event ->> 'copyKey',
      p_now
    )
    on conflict (id) do update set
      kind = excluded.kind,
      category = excluded.category,
      source = excluded.source,
      starts_at = excluded.starts_at,
      ends_at = excluded.ends_at,
      biome = excluded.biome,
      intensity = excluded.intensity,
      effect = excluded.effect,
      copy_key = excluded.copy_key,
      updated_at = excluded.updated_at;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- The JSON array of active real-world events that world_tick copies into the pulse.
create function public.world_events_active_json(p_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'kind', e.kind,
        'category', e.category,
        'source', e.source,
        'startsAt', (extract(epoch from e.starts_at) * 1000)::bigint,
        'endsAt', (extract(epoch from e.ends_at) * 1000)::bigint,
        'biome', e.biome,
        'intensity', e.intensity,
        'effect', e.effect,
        'copyKey', e.copy_key
      )
      order by e.starts_at, e.id
    ),
    '[]'::jsonb
  )
  from public.world_events e
  where e.kind = 'real' and e.starts_at <= p_at and e.ends_at > p_at;
$$;

-- world_tick (0028) with active real-world events: same pulse, plus `state.events`.
create or replace function public.world_tick(p_now timestamptz)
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
  v_blight jsonb;
  v_abundance jsonb;
  v_events jsonb;
begin
  select * into v_row from public.world_pulses where hour = v_hour;
  if found then
    return public.world_pulse_json(v_row);
  end if;

  perform pg_advisory_xact_lock(hashtext('wildweb.world_tick'));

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

  v_blight := public.blight_tick(v_hour_index, v_seed, v_prev.state -> 'blight', p_now);

  v_abundance := public.abundance_tick(
    v_prev.state -> 'abundance', v_hour - interval '1 hour', v_hour
  );

  v_events := public.world_events_active_json(v_hour);

  perform public.clan_tick(p_now);

  insert into public.world_pulses (hour, seed, state)
  values (
    v_hour,
    v_seed,
    jsonb_build_object(
      'v', 1,
      'weather', v_weather,
      'day', v_day_state,
      'activity', jsonb_build_object('attempts', v_attempts, 'catches', v_catches),
      'blight', v_blight
    ) || case
      when v_abundance = '{}'::jsonb then '{}'::jsonb
      else jsonb_build_object('abundance', v_abundance)
    end || case
      when v_events = '[]'::jsonb then '{}'::jsonb
      else jsonb_build_object('events', v_events)
    end
  );

  delete from public.world_pulses where hour <= v_hour - interval '48 hours';
  delete from public.world_events where ends_at < v_hour - interval '7 days';

  select * into v_row from public.world_pulses where hour = v_hour;
  return public.world_pulse_json(v_row);
end;
$$;

revoke execute on function public.world_events_replace_source(text, jsonb, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.world_events_active_json(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.world_tick(timestamptz) from public, anon, authenticated;

grant execute on function public.world_events_replace_source(text, jsonb, timestamptz) to service_role;
grant execute on function public.world_events_active_json(timestamptz) to service_role;
grant execute on function public.world_tick(timestamptz) to service_role;
