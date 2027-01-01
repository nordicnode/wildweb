-- Wildweb living-world stories: herd migrations and the Chronicle (ADR-0185,
-- cohesion audit #11, living-world L5b and L6).
--
-- herd_tick() runs inside world_tick() and ports shared/src/world/herds.ts
-- (integer only, parity-tested): a thinned species crosses to its vertical
-- neighbour when that neighbour has less Blight, and three migratory species
-- move one biome per week along a route seeded by the quest week seed. Active
-- herds live in the pulse as `state.migrations: [{ species, from, to, until }]`.
--
-- public.chronicle is the append-only lasting record of great moments: a
-- Blight Heart broken, a region named, a den flipped, a herd arriving. Rows
-- hold plain words only - never a den key or a domain (ADR-0043) - and are
-- never edited or deleted.
-- Deploy order: apply 0064 before the Worker that ships ADR-0185.

create table public.chronicle (
  id bigserial primary key,
  kind text not null check (kind in (
    'heart_broken', 'region_named', 'den_flip', 'herd', 'first', 'record'
  )),
  text text not null check (char_length(text) between 1 and 240),
  biome text check (biome in ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands')),
  tribe text references public.tribes (id),
  created_at timestamptz not null
);

create index chronicle_created_idx on public.chronicle (created_at desc);

alter table public.chronicle enable row level security;

revoke all on table public.chronicle from public, anon, authenticated;
grant all on table public.chronicle to service_role;

-- Records one lasting moment and answers its id.
create function public.chronicle_add(
  p_kind text,
  p_text text,
  p_biome text,
  p_tribe text,
  p_created_at timestamptz
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
  v_text text := btrim(coalesce(p_text, ''));
begin
  if p_kind is null or p_kind not in (
    'heart_broken', 'region_named', 'den_flip', 'herd', 'first', 'record'
  ) then
    raise exception 'unknown chronicle kind';
  end if;
  if char_length(v_text) < 1 or char_length(v_text) > 240 then
    raise exception 'chronicle text must be 1-240 characters';
  end if;
  if v_text ~* '(https?://|www\.|[a-z0-9-]+\.[a-z]{2,})' then
    raise exception 'chronicle text must not name a link or a domain';
  end if;
  insert into public.chronicle (kind, text, biome, tribe, created_at)
  values (p_kind, v_text, p_biome, p_tribe, coalesce(p_created_at, now()))
  returning id into v_id;
  return v_id;
end;
$$;

-- One page of the Chronicle, newest first. `p_before` = 0 starts at the newest row.
create function public.chronicle_page(
  p_before bigint default 0,
  p_limit int default 20
)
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
        'text', e.text,
        'biome', e.biome,
        'tribe', e.tribe,
        'createdAt', (extract(epoch from e.created_at) * 1000)::bigint
      )
      order by e.id desc
    ),
    '[]'::jsonb
  )
  from (
    select id, kind, text, biome, tribe, created_at
      from public.chronicle
     where coalesce(p_before, 0) <= 0 or id < p_before
     order by id desc
     limit least(greatest(coalesce(p_limit, 20), 1), 50)
  ) e;
$$;

-- herd_tick: the hour's herd step. Mirrors shared/src/world/herds.ts
-- (stepHerds, weeklyRoute, HERDS, HERD_NEIGHBOURS, MIGRATORY_SPECIES).
create function public.herd_tick(
  p_prev jsonb,
  p_abundance jsonb,
  p_blight jsonb,
  p_week_seed text,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now_ms bigint := (extract(epoch from p_now) * 1000)::bigint;
  v_day bigint := floor(extract(epoch from p_now) / 86400)::bigint;
  v_week bigint := floor((v_day + 3) / 7.0)::bigint;
  v_week_end_ms bigint := (v_week * 7 - 3 + 7) * 86400000;
  v_out jsonb := '[]'::jsonb;
  v_biomes text[] := array['swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands'];
  v_migratory text[] := array['glowmoth', 'canopy-howler', 'highland-ibex'];
  -- The biomes whose spawn table holds each migratory species (BIOME_ORDER
  -- order): a herd may only leave a biome that actually has the species.
  v_homes jsonb := '{"glowmoth":["swamp","caverns","jungle","highlands"],"canopy-howler":["swamp","bazaar","jungle","highlands"],"highland-ibex":["bazaar","caverns","reef","highlands"]}'::jsonb;
  v_neighbour jsonb := '{"swamp":"reef","reef":"swamp","bazaar":"jungle","jungle":"bazaar","caverns":"highlands","highlands":"caverns"}'::jsonb;
  v_counts jsonb := '{}'::jsonb;
  v_seed text := coalesce(nullif(p_week_seed, ''), repeat('0', 32));
  v_i int;
  v_species text;
  v_has boolean;
  v_from_idx int;
  v_home text;
  v_step int;
  v_to_idx int;
  v_item jsonb;
  v_row record;
  v_nb text;
begin
  if p_blight is not null and (p_blight ->> 'grid') is not null then
    select coalesce(jsonb_object_agg(b, n), '{}'::jsonb)
      into v_counts
      from (
        select (array['swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands'])[c.biome + 1] as b,
               count(*)::int as n
          from public.blight_cells c
         where (get_byte(decode(p_blight ->> 'grid', 'base64'), c.land_index / 8)
                & (1 << (c.land_index % 8))) <> 0
         group by c.biome
      ) t;
  end if;

  for v_item in select value from jsonb_array_elements(coalesce(p_prev, '[]'::jsonb)) loop
    if (v_item ->> 'until')::bigint > v_now_ms then
      v_out := v_out || jsonb_build_array(v_item);
    end if;
  end loop;

  for v_i in 0 .. array_length(v_migratory, 1) - 1 loop
    v_species := v_migratory[v_i + 1];
    select exists (
      select 1 from jsonb_array_elements(v_out) e where e ->> 'species' = v_species
    ) into v_has;
    if not v_has then
      v_from_idx := (('x' || substr(v_seed, 1 + ((v_i * 4) % 16) * 2, 2))::bit(8)::int)
                    % jsonb_array_length(v_homes -> v_species);
      v_home := (v_homes -> v_species ->> v_from_idx);
      v_step := 1 + (('x' || substr(v_seed, 1 + ((v_i * 4 + 2) % 16) * 2, 2))::bit(8)::int) % 5;
      v_to_idx := (array_position(v_biomes, v_home) - 1 + v_step) % 6;
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'species', v_species,
        'from', v_home,
        'to', v_biomes[v_to_idx + 1],
        'until', v_week_end_ms
      ));
    end if;
  end loop;

  for v_row in
    select b.key as home, s.key as species, s.value::int as a
      from jsonb_each(coalesce(p_abundance, '{}'::jsonb)) b,
           jsonb_each_text(b.value) s
     order by array_position(v_biomes, b.key), s.key collate "C"
  loop
    continue when v_row.a >= 400;
    select exists (
      select 1 from jsonb_array_elements(v_out) e where e ->> 'species' = v_row.species
    ) into v_has;
    continue when v_has;
    v_nb := v_neighbour ->> v_row.home;
    continue when coalesce((v_counts ->> v_row.home)::int, 0)
              <= coalesce((v_counts ->> v_nb)::int, 0);
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'species', v_row.species,
      'from', v_row.home,
      'to', v_nb,
      'until', v_now_ms + 48 * 3600000
    ));
  end loop;

  select coalesce(jsonb_agg(e order by (e ->> 'species') collate "C"), '[]'::jsonb)
    into v_out
    from (
      select value as e from jsonb_array_elements(v_out)
       order by (value ->> 'species') collate "C" limit 16
    ) x;
  return v_out;
end;
$$;

-- world_tick (0050) with herds: same pulse, plus `state.migrations` and a
-- Chronicle line for each newly arrived herd.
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
    end
  );

  delete from public.world_pulses where hour <= v_hour - interval '48 hours';
  delete from public.world_events where ends_at < v_hour - interval '7 days';

  select * into v_row from public.world_pulses where hour = v_hour;
  return public.world_pulse_json(v_row);
end;
$$;

revoke execute on function public.chronicle_add(text, text, text, text, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.chronicle_page(bigint, int)
  from public, anon, authenticated;
revoke execute on function public.herd_tick(jsonb, jsonb, jsonb, text, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.world_tick(timestamptz) from public, anon, authenticated;

grant execute on function public.chronicle_add(text, text, text, text, timestamptz) to service_role;
grant execute on function public.chronicle_page(bigint, int) to service_role;
grant execute on function public.herd_tick(jsonb, jsonb, jsonb, text, timestamptz) to service_role;
grant execute on function public.world_tick(timestamptz) to service_role;
