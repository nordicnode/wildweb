-- Wildweb living-world rumours: sifters that let the world talk (ADR-0186,
-- cohesion audit #11, CODE-AGENT-BRIEF §5 Task 12).
--
-- Up to five rumours an hour come from SQL sifters over data the server
-- already has (abundance, herds, Blight, den flips, broken Hearts, dens that
-- paid, tribe control changes and a real-world event starting). A rumour
-- is a world activity row (`activity_events.kind = 'rumour'`, player_id null)
-- so the Log and the panel show it with no new table and no new endpoint.
-- Text comes from in-SQL templates and never names a den key or a domain
-- (ADR-0043); a wild den is only ever "the {biome} wilds".
-- Deploy order: apply 0085 (after 0072, which recreates activity_event_add)
-- before the Worker that ships ADR-0186.

alter table public.activity_events drop constraint if exists activity_events_kind_check;
alter table public.activity_events
  add constraint activity_events_kind_check check (kind in (
    'den_held', 'den_taken', 'den_yield',
    'heart_broken', 'heart_ceremony', 'control_changed', 'event_start', 'rumour'
  ));

-- activity_event_add (0072, which added heart_ceremony) plus the rumour kind.
create or replace function public.activity_event_add(
  p_player_id uuid,
  p_kind text,
  p_tribe text,
  p_data jsonb,
  p_created_at timestamptz
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
  v_data jsonb := coalesce(p_data, '{}'::jsonb);
begin
  if p_kind is null or p_kind not in (
    'den_held', 'den_taken', 'den_yield',
    'heart_broken', 'heart_ceremony', 'control_changed', 'event_start', 'rumour'
  ) then
    raise exception 'unknown activity kind';
  end if;
  if jsonb_typeof(v_data) <> 'object' or octet_length(v_data::text) > 512 then
    raise exception 'activity data must be a small object';
  end if;
  if p_player_id is not null then
    perform 1 from public.profiles where id = p_player_id;
    if not found then
      raise exception 'profile % does not exist', p_player_id
        using errcode = 'foreign_key_violation';
    end if;
  end if;
  insert into public.activity_events (player_id, kind, tribe, data, created_at)
  values (p_player_id, p_kind, p_tribe, v_data, coalesce(p_created_at, now()))
  returning id into v_id;
  return v_id;
end;
$$;

-- Plain, plural species label for rumour text.
create function public.rumour_species_label(p_species text)
returns text
language sql
immutable
as $$
  select case p_species
    when 'bognewt' then 'Bognewts'
    when 'gilded-magpie' then 'Gilded Magpies'
    when 'glowmoth' then 'Glowmoths'
    when 'reef-puffer' then 'Reef Puffers'
    when 'canopy-howler' then 'Canopy Howlers'
    when 'highland-ibex' then 'Highland Ibex'
    else initcap(replace(coalesce(p_species, 'wild creatures'), '-', ' '))
  end;
$$;

-- rumour_sift: at most five new rumours for the hour, one per topic and
-- biome every six hours (a rumour lives six hours). Returns the number added.
create function public.rumour_sift(
  p_now timestamptz,
  p_abundance jsonb,
  p_migrations jsonb,
  p_blight jsonb
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now_ms bigint := (extract(epoch from p_now) * 1000)::bigint;
  v_hour timestamptz := date_trunc('hour', p_now);
  v_until_ms bigint := (extract(epoch from date_trunc('hour', p_now) + interval '7 hours') * 1000)::bigint;
  v_biomes text[] := array['swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands'];
  v_counts jsonb := '{}'::jsonb;
  v_added int := 0;
  v_existing int;
  v_topic text;
  v_biome text;
  v_species text;
  v_text text;
  v_n int;
  v_value int;
  v_item jsonb;
begin
  select count(*)::int into v_existing
    from public.activity_events
   where player_id is null and kind = 'rumour' and created_at > p_now - interval '1 hour';
  if v_existing >= 5 then
    return 0;
  end if;

  if p_blight is not null and (p_blight ->> 'grid') is not null then
    select coalesce(jsonb_object_agg(b, n), '{}'::jsonb)
      into v_counts
      from (
        select (v_biomes)[c.biome + 1] as b, count(*)::int as n
          from public.blight_cells c
         where (get_byte(decode(p_blight ->> 'grid', 'base64'), c.land_index / 8)
                & (1 << (c.land_index % 8))) <> 0
         group by c.biome
      ) t;
  end if;

  -- 1. A live herd crossing (forward: what to go and see).
  for v_item in
    select value from jsonb_array_elements(coalesce(p_migrations, '[]'::jsonb))
     where (value ->> 'until')::bigint > v_now_ms
     order by value ->> 'species'
     limit 2
  loop
    v_topic := 'herd';
    v_biome := v_item ->> 'to';
    v_species := v_item ->> 'species';
    select count(*)::int into v_n
      from public.activity_events
     where player_id is null and kind = 'rumour'
       and data ->> 'topic' = v_topic
       and data ->> 'biome' = v_biome
       and created_at > p_now - interval '6 hours';
    continue when v_n > 0;
    continue when v_added + v_existing >= 5;
    v_text := 'A herd of ' || public.rumour_species_label(v_species)
      || ' is crossing into the ' || initcap(v_biome)
      || '. Go and see them before they move on.';
    perform public.activity_event_add(
      null, 'rumour', null,
      jsonb_build_object(
        'topic', v_topic, 'biome', v_biome, 'species', v_species,
        'until', v_until_ms, 'text', v_text
      ),
      v_hour
    );
    v_added := v_added + 1;
  end loop;

  -- 2. Swarm: a species gathering in numbers (abundance >= 1.6).
  select b.key, s.key, s.value::int
    into v_biome, v_species, v_value
    from jsonb_each(coalesce(p_abundance, '{}'::jsonb)) b,
         jsonb_each_text(b.value) s
   where s.value::int >= 1600
   order by s.value::int desc, b.key, s.key
   limit 1;
  if v_biome is not null then
    v_topic := 'swarm';
    select count(*)::int into v_n
      from public.activity_events
     where player_id is null and kind = 'rumour'
       and data ->> 'topic' = v_topic and data ->> 'biome' = v_biome
       and created_at > p_now - interval '6 hours';
    if v_n = 0 and v_added + v_existing < 5 then
      v_text := public.rumour_species_label(v_species) || ' are gathering in the '
        || initcap(v_biome) || ' in numbers.';
      perform public.activity_event_add(
        null, 'rumour', null,
        jsonb_build_object(
          'topic', v_topic, 'biome', v_biome, 'species', v_species,
          'until', v_until_ms, 'text', v_text
        ),
        v_hour
      );
      v_added := v_added + 1;
    end if;
  end if;

  -- 3. Thin: a species thinning out (abundance <= 0.25, still present).
  v_biome := null;
  v_species := null;
  select b.key, s.key, s.value::int
    into v_biome, v_species, v_value
    from jsonb_each(coalesce(p_abundance, '{}'::jsonb)) b,
         jsonb_each_text(b.value) s
   where s.value::int <= 250 and s.value::int > 0
   order by s.value::int asc, b.key, s.key
   limit 1;
  if v_biome is not null then
    v_topic := 'thin';
    select count(*)::int into v_n
      from public.activity_events
     where player_id is null and kind = 'rumour'
       and data ->> 'topic' = v_topic and data ->> 'biome' = v_biome
       and created_at > p_now - interval '6 hours';
    if v_n = 0 and v_added + v_existing < 5 then
      v_text := 'Few ' || public.rumour_species_label(v_species)
        || ' have been seen in the ' || initcap(v_biome) || ' lately.';
      perform public.activity_event_add(
        null, 'rumour', null,
        jsonb_build_object(
          'topic', v_topic, 'biome', v_biome, 'species', v_species,
          'until', v_until_ms, 'text', v_text
        ),
        v_hour
      );
      v_added := v_added + 1;
    end if;
  end if;

  -- 4. Den flips: three or more dens changed hands in a biome today.
  select e.data ->> 'biome', count(*)::int
    into v_biome, v_n
    from public.activity_events e
   where e.player_id is null
     and e.kind in ('den_held', 'den_taken')
     and e.created_at > p_now - interval '24 hours'
     and e.data ->> 'biome' is not null
   group by e.data ->> 'biome'
  having count(*) >= 3
   order by count(*) desc, e.data ->> 'biome'
   limit 1;
  if v_biome is not null then
    v_topic := 'flips';
    select count(*)::int into v_n
      from public.activity_events
     where player_id is null and kind = 'rumour'
       and data ->> 'topic' = v_topic and data ->> 'biome' = v_biome
       and created_at > p_now - interval '6 hours';
    if v_n = 0 and v_added + v_existing < 5 then
      v_text := 'Dens are changing hands in the ' || initcap(v_biome)
        || '. Bring a strong guard.';
      perform public.activity_event_add(
        null, 'rumour', null,
        jsonb_build_object('topic', v_topic, 'biome', v_biome, 'until', v_until_ms, 'text', v_text),
        v_hour
      );
      v_added := v_added + 1;
    end if;
  end if;

  -- 5. A Blight Heart broke today.
  select e.data ->> 'biome' into v_biome
    from public.activity_events e
   where e.player_id is null
     and e.kind = 'heart_broken'
     and e.created_at > p_now - interval '24 hours'
     and e.data ->> 'biome' is not null
   order by e.created_at desc
   limit 1;
  if v_biome is not null then
    v_topic := 'hearts';
    select count(*)::int into v_n
      from public.activity_events
     where player_id is null and kind = 'rumour'
       and data ->> 'topic' = v_topic and data ->> 'biome' = v_biome
       and created_at > p_now - interval '6 hours';
    if v_n = 0 and v_added + v_existing < 5 then
      v_text := 'A Blight Heart broke in the ' || initcap(v_biome) || '. The land is healing.';
      perform public.activity_event_add(
        null, 'rumour', null,
        jsonb_build_object('topic', v_topic, 'biome', v_biome, 'until', v_until_ms, 'text', v_text),
        v_hour
      );
      v_added := v_added + 1;
    end if;
  end if;

  -- 6. Blight: the biome carrying the most Blight.
  if v_added + v_existing < 5 then
    select b.key into v_biome
      from jsonb_each_text(v_counts) b
     where b.value::int > 0
     order by b.value::int desc, b.key
     limit 1;
    if v_biome is not null then
      v_topic := 'blight';
      select count(*)::int into v_n
        from public.activity_events
       where player_id is null and kind = 'rumour'
         and data ->> 'topic' = v_topic and data ->> 'biome' = v_biome
         and created_at > p_now - interval '6 hours';
      if v_n = 0 then
        v_text := 'The Blight is spreading in the ' || initcap(v_biome) || '.';
        perform public.activity_event_add(
          null, 'rumour', null,
          jsonb_build_object('topic', v_topic, 'biome', v_biome, 'until', v_until_ms, 'text', v_text),
          v_hour
        );
        v_added := v_added + 1;
      end if;
    end if;
  end if;

  -- 7. Dens paying out: three or more den yields in a biome today.
  if v_added + v_existing < 5 then
    select e.data ->> 'biome' into v_biome
      from public.activity_events e
     where e.kind = 'den_yield'
       and e.created_at > p_now - interval '24 hours'
       and e.data ->> 'biome' is not null
     group by e.data ->> 'biome'
    having count(*) >= 3
     order by count(*) desc, e.data ->> 'biome'
     limit 1;
    if v_biome is not null then
      v_topic := 'yield';
      select count(*)::int into v_n
        from public.activity_events
       where player_id is null and kind = 'rumour'
         and data ->> 'topic' = v_topic and data ->> 'biome' = v_biome
         and created_at > p_now - interval '6 hours';
      if v_n = 0 then
        v_text := 'Dens in the ' || initcap(v_biome) || ' are paying their guards well today.';
        perform public.activity_event_add(
          null, 'rumour', null,
          jsonb_build_object('topic', v_topic, 'biome', v_biome, 'until', v_until_ms, 'text', v_text),
          v_hour
        );
        v_added := v_added + 1;
      end if;
    end if;
  end if;

  -- 8. Tribe control changed this week.
  if v_added + v_existing < 5 then
    select e.data ->> 'biome', e.tribe
      into v_biome, v_species
      from public.activity_events e
     where e.player_id is null and e.kind = 'control_changed'
       and e.created_at > p_now - interval '7 days'
       and e.data ->> 'biome' is not null
     order by e.created_at desc
     limit 1;
    if v_biome is not null then
      v_topic := 'control';
      select count(*)::int into v_n
        from public.activity_events
       where player_id is null and kind = 'rumour'
         and data ->> 'topic' = v_topic and data ->> 'biome' = v_biome
         and created_at > p_now - interval '6 hours';
      if v_n = 0 then
        v_text := case v_species
          when 'mossborn' then 'The Mossborn tribe now holds the ' || initcap(v_biome) || '.'
          when 'emberclaw' then 'The Emberclaw tribe now holds the ' || initcap(v_biome) || '.'
          when 'tidewalkers' then 'The Tidewalkers tribe now holds the ' || initcap(v_biome) || '.'
          else 'A tribe now holds the ' || initcap(v_biome) || '.'
        end || ' Their dens are the ones to test.';
        perform public.activity_event_add(
          null, 'rumour', null,
          jsonb_build_object('topic', v_topic, 'biome', v_biome, 'until', v_until_ms, 'text', v_text),
          v_hour
        );
        v_added := v_added + 1;
      end if;
    end if;
  end if;

  -- 9. A real-world event is on.
  if v_added + v_existing < 5 then
    v_topic := 'event';
    select count(*)::int into v_n
      from public.activity_events
     where player_id is null and kind = 'rumour'
       and data ->> 'topic' = v_topic
       and created_at > p_now - interval '6 hours';
    if v_n = 0 then
      select e.data ->> 'title' into v_text
        from public.activity_events e
       where e.player_id is null and e.kind = 'event_start'
         and e.created_at > p_now - interval '24 hours'
       order by e.created_at desc
       limit 1;
      if v_text is not null and char_length(v_text) <= 80 then
        v_text := 'An event is on: ' || v_text || '. Go and join in.';
        perform public.activity_event_add(
          null, 'rumour', null,
          jsonb_build_object('topic', v_topic, 'until', v_until_ms, 'text', v_text),
          v_hour
        );
        v_added := v_added + 1;
      end if;
    end if;
  end if;

  return v_added;
end;
$$;

-- world_tick (0064) with the rumour pass: same pulse, same herds and Chronicle
-- lines, plus up to five rumours an hour in the shared activity feed.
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

  select coalesce(
           (select seed from public.quest_weeks where week = v_week),
           v_day_state ->> 'seed'
         )
    into v_week_seed;

  v_migrations := public.herd_tick(
    v_prev.state -> 'migrations', v_abundance, v_blight, v_week_seed, v_hour
  );

  perform public.clan_tick(p_now);
  perform public.den_yield_tick(v_hour, p_now);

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

  perform public.rumour_sift(p_now, v_abundance, v_migrations, v_blight);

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
    end
  );

  delete from public.world_pulses where hour <= v_hour - interval '48 hours';
  delete from public.world_events where ends_at < v_hour - interval '7 days';

  select * into v_row from public.world_pulses where hour = v_hour;
  return public.world_pulse_json(v_row);
end;
$$;

revoke execute on function public.rumour_sift(timestamptz, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
revoke execute on function public.rumour_species_label(text)
  from public, anon, authenticated;
revoke execute on function public.activity_event_add(uuid, text, text, jsonb, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.world_tick(timestamptz) from public, anon, authenticated;

grant execute on function public.rumour_sift(timestamptz, jsonb, jsonb, jsonb) to service_role;
grant execute on function public.rumour_species_label(text) to service_role;
grant execute on function public.activity_event_add(uuid, text, text, jsonb, timestamptz) to service_role;
grant execute on function public.world_tick(timestamptz) to service_role;
