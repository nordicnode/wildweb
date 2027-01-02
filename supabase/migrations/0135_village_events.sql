-- Wildweb living villages C10: village events on the World Pulse (ADR-0543,
-- ADR-0721, docs/design/living-villages/reasons.md section 4.4).
--
-- world_tick stack: 0074 (chained weather forecast seeds, ADR-0220) ->
-- 0128 (C7 village prosperity) -> 0135 (this file, C10 festivals).
-- This recreates `world_tick()` from 0128_world_tick_villages.sql -- main's
-- latest definition, herd guard, wxblock seed chain and the village_tick()
-- prosperity step included -- with exactly one delta: publish
-- `state.festivals`, the regions whose bustle is a festival today (at most
-- three, WORLD_BIOMES order, from bustle_region_days 0029), omitted when
-- none. A village's event for a UTC day is otherwise derived, never stored
-- per player (shared/src/village-events.ts). No new table, no column, no
-- per-action write and no new cron.
--
-- Whichever migration recreates world_tick last must carry every earlier
-- delta (0074 seed chain + 0128 village_tick + 0135 festivals) or the
-- earlier step is silently reverted; supabase/test/world-tick-stack.test.ts
-- guards this.
--
-- Deploy order: apply after 0128, before the Worker that ships the shared
-- pulse parse (ADR-0543).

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
  v_week bigint := floor((v_day + 3) / 7.0)::bigint;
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
  v_migrations jsonb;
  v_villages jsonb;
  v_festivals jsonb;
  v_week_seed text;
  v_item jsonb;
  v_label text;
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
    -- Weather block seed chained from the block before it (ADR-0220), so the
    -- next two blocks' weather is already fixed by the current pulse and the
    -- client can forecast them. The first block on a fresh database stays random.
    v_weather := jsonb_build_object(
      'block', v_block,
      'seed', case
        when v_prev.state -> 'weather' ->> 'seed' is null then v_seed
        else md5('wildweb:wxblock:v1:' || (v_prev.state -> 'weather' ->> 'seed'))
      end,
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

  if to_regprocedure('public.herd_tick(jsonb, jsonb, jsonb, text, timestamp with time zone)') is not null then
    select coalesce(
             (select seed from public.quest_weeks where week = v_week),
             v_day_state ->> 'seed'
           )
      into v_week_seed;

    v_migrations := public.herd_tick(
      v_prev.state -> 'migrations', v_abundance, v_blight, v_week_seed, v_hour
    );
  else
    v_migrations := '[]'::jsonb;
  end if;

  perform public.clan_tick(p_now);
  perform public.den_yield_tick(v_hour, p_now);

  -- Village prosperity: the hour's play, the decay and the Blight, then the
  -- stage changes to publish.
  v_villages := public.village_tick(v_hour, v_blight);

  -- Village events: the day's festival regions, in WORLD_BIOMES order.
  select coalesce(
           jsonb_agg(
             r.biome
             order by case r.biome
               when 'swamp' then 0
               when 'bazaar' then 1
               when 'caverns' then 2
               when 'reef' then 3
               when 'jungle' then 4
               when 'highlands' then 5
               else 6
             end
           ),
           '[]'::jsonb
         )
    into v_festivals
    from (
           select r.biome
             from public.bustle_region_days r
            where r.day = v_day
              and r.festival
            order by case r.biome
              when 'swamp' then 0
              when 'bazaar' then 1
              when 'caverns' then 2
              when 'reef' then 3
              when 'jungle' then 4
              when 'highlands' then 5
              else 6
            end
            limit 3
         ) r;

  -- Chronicle the herds that just arrived (not the ones carried over).
  for v_item in select value from jsonb_array_elements(v_migrations) loop
    if exists (
      select 1 from jsonb_array_elements(coalesce(v_prev.state -> 'migrations', '[]'::jsonb)) e
       where e ->> 'species' = v_item ->> 'species'
         and e ->> 'from' = v_item ->> 'from'
         and e ->> 'to' = v_item ->> 'to'
    ) then
      continue;
    end if;
    v_label := case v_item ->> 'species'
      when 'bognewt' then 'Bognewts'
      when 'gilded-magpie' then 'Gilded Magpies'
      when 'glowmoth' then 'Glowmoths'
      when 'reef-puffer' then 'Reef Puffers'
      when 'canopy-howler' then 'Canopy Howlers'
      when 'highland-ibex' then 'Highland Ibex'
      else initcap(replace(v_item ->> 'species', '-', ' '))
    end;
    perform public.chronicle_add(
      'herd',
      'A herd of ' || v_label || ' is crossing into the ' || initcap(v_item ->> 'to') || '.',
      v_item ->> 'to',
      null,
      v_hour
    );
  end loop;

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
    end || case
      when v_migrations = '[]'::jsonb then '{}'::jsonb
      else jsonb_build_object('migrations', v_migrations)
    end || case
      when v_villages = '[]'::jsonb then '{}'::jsonb
      else jsonb_build_object('villages', v_villages)
    end || case
      when v_festivals = '[]'::jsonb then '{}'::jsonb
      else jsonb_build_object('festivals', v_festivals)
    end
  );

  delete from public.world_pulses where hour <= v_hour - interval '48 hours';
  delete from public.world_events where ends_at < v_hour - interval '7 days';

  select * into v_row from public.world_pulses where hour = v_hour;
  return public.world_pulse_json(v_row);
end;
$$;
revoke execute on function public.world_tick(timestamptz) from public, anon, authenticated;
grant execute on function public.world_tick(timestamptz) to service_role;
