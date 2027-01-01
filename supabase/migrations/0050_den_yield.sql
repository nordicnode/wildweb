-- Wildweb dens that pay and tell stories (ADR-0155, cohesion audit #4).
-- Holding a den now pays once a UTC day: world_tick() calls den_yield_tick(),
-- which credits every active guard's owner with the tier's Shells and the
-- biome's material (profiles.materials). A challenge that fails pays the
-- guards' owners XP (Worker, source denHeld) and Shells (grant_shells) and
-- writes a den_held event; a flip writes den_taken events for the defenders.
-- activity_events is the shared record the activity Log (and seasons) read:
-- it never stores a den key or a domain; only a biome, a tribe and numbers.
-- Deploy order: apply 0050 before the Worker that ships ADR-0155.

alter table public.profiles
  add column materials jsonb not null default '{}'::jsonb
  check (jsonb_typeof(materials) = 'object');

alter table public.dens
  add column flip_count int not null default 0 check (flip_count >= 0);

-- One row per UTC day the den yield ran, so world_tick pays each day once.
create table public.den_yield_runs (
  day bigint primary key,
  ran_at timestamptz not null
);

-- What happened, for the activity Log and seasons (ADR-0155). `player_id` null
-- is a world event everyone reads; a row with a player is theirs alone. `data`
-- holds small facts only (biome, tier, shells, material, counts) — never a den
-- key, a domain or a player name (ADR-0043).
create table public.activity_events (
  id bigserial primary key,
  player_id uuid references public.profiles (id) on delete cascade,
  kind text not null check (kind in (
    'den_held', 'den_taken', 'den_yield',
    'heart_broken', 'control_changed', 'event_start'
  )),
  tribe text references public.tribes (id),
  data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 512),
  created_at timestamptz not null
);

create index activity_events_player_idx on public.activity_events (player_id, id desc);
create index activity_events_created_idx on public.activity_events (created_at);

alter table public.den_yield_runs enable row level security;
alter table public.activity_events enable row level security;

revoke all on table public.den_yield_runs, public.activity_events
  from public, anon, authenticated;
grant all on table public.den_yield_runs, public.activity_events to service_role;

-- grant_shells: small server-side Shells payouts (den held). 0..100 per call.
create function public.grant_shells(
  p_user_id uuid,
  p_amount int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shells int;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('outcome', 'noop');
  end if;
  update public.profiles
     set shells = shells + least(p_amount, 100)
   where id = p_user_id
   returning shells into v_shells;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  return jsonb_build_object('outcome', 'granted', 'shells', v_shells);
end;
$$;

-- den_yield_tick: once per UTC day, every den with an owner pays its active
-- guards' owners (distinct players) the strength tier's Shells and the biome's
-- primary material. Mirrors shared/src/materials.ts DEN_YIELD and
-- DEN_BIOME_MATERIAL (pinned by a PGlite parity test).
create function public.den_yield_tick(p_hour timestamptz, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day bigint := floor(extract(epoch from p_hour) / 86400)::bigint;
  v_inserted int;
  v_den record;
  v_tier int;
  v_shells int;
  v_material int;
  v_material_id text;
  v_owner uuid;
  v_paid int := 0;
  v_dens int := 0;
begin
  insert into public.den_yield_runs (day, ran_at)
  values (v_day, p_now)
  on conflict (day) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return jsonb_build_object('paid', 0, 'dens', 0, 'already', true);
  end if;

  for v_den in
    select d.domain, d.biome, d.owner_tribe,
           public.current_den_strength(d.domain, p_now) as strength
      from public.dens d
     where d.owner_tribe is not null
     order by d.domain
  loop
    v_tier := case
      when v_den.strength >= 15 then 3
      when v_den.strength >= 9 then 2
      when v_den.strength >= 4 then 1
      else 0
    end;
    v_shells := case v_tier when 3 then 5 when 2 then 3 when 1 then 2 else 1 end;
    v_material := case v_tier when 3 then 2 else 1 end;
    v_material_id := case v_den.biome
      when 'swamp' then 'peat'
      when 'bazaar' then 'brass'
      when 'caverns' then 'crystal'
      when 'reef' then 'coral'
      when 'jungle' then 'vine'
      when 'highlands' then 'slate'
      else null
    end;
    if v_material_id is null then
      continue;
    end if;
    for v_owner in
      select distinct g.player_id
        from public.den_guards g
       where g.den_domain = v_den.domain
         and g.posted_at > p_now - interval '72 hours'
       order by g.player_id
    loop
      update public.profiles
         set shells = shells + v_shells,
             materials = jsonb_set(
               materials,
               array[v_material_id],
               to_jsonb(least(1000, coalesce((materials ->> v_material_id)::int, 0) + v_material))
             )
       where id = v_owner;
      if found then
        v_paid := v_paid + 1;
        insert into public.activity_events (player_id, kind, tribe, data, created_at)
        values (
          v_owner,
          'den_yield',
          v_den.owner_tribe,
          jsonb_build_object(
            'biome', v_den.biome,
            'tier', v_tier,
            'shells', v_shells,
            'material', v_material_id,
            'materialCount', v_material
          ),
          p_now
        );
      end if;
    end loop;
    v_dens := v_dens + 1;
  end loop;

  return jsonb_build_object('paid', v_paid, 'dens', v_dens, 'already', false);
end;
$$;

-- challenge_apply (0041) with the dens-that-tell-stories delta: a decisive
-- flip increments dens.flip_count (the den card's trophy line) and writes
-- den_taken events for the former guards' owners; a failed challenge writes
-- den_held events for the guards' owners naming the challenger's tribe. Same
-- signature, locks and battle rules as 0041.
create or replace function public.challenge_apply(
  p_user_id uuid,
  p_den_domain text,
  p_creature_ids uuid[],
  p_request_id text,
  p_now timestamptz,
  p_expected_owner text,
  p_expected_guards jsonb,
  p_winner text,
  p_knocked_out uuid[],
  p_seed text,
  p_input jsonb,
  p_cost int,
  p_ko_until timestamptz,
  p_max_attackers int default 3,
  p_cooldown_s int default 600,
  p_min_interval_s int default 5
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing jsonb;
  v_check jsonb;
  v_expected_ids uuid[];
  v_guard_ids uuid[];
  v_actual jsonb;
  v_expected jsonb;
  v_ko uuid[] := coalesce(p_knocked_out, '{}'::uuid[]);
  v_survivors uuid[];
  v_attacker_tribe text;
  v_defender_tribe text;
  v_energy jsonb;
  v_den public.dens;
  v_battle public.battles;
  v_flipped boolean := false;
  v_guards_left boolean := false;
  v_version int;
  v_guard_owners uuid[];
  v_biome text;
begin
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  v_existing := public.challenge_existing(p_user_id, p_request_id);
  if v_existing is not null then
    return v_existing;
  end if;

  perform public.expire_den_guards(p_now, p_user_id, null);
  perform public.expire_den_guards(p_now, null, p_den_domain);

  select coalesce(array_agg((g ->> 'creature_id')::uuid), '{}'::uuid[])
    into v_expected_ids
    from jsonb_array_elements(coalesce(p_expected_guards, '[]'::jsonb)) as g;

  -- The guards' owners before any KO removal, for the held/taken events.
  select coalesce(array_agg(distinct g.player_id), '{}'::uuid[])
    into v_guard_owners
    from public.den_guards g
   where g.den_domain = p_den_domain;

  perform 1
     from public.creatures
    where id = any(coalesce(p_creature_ids, '{}'::uuid[]) || v_expected_ids)
    order by id
      for update;
  perform 1 from public.dens where domain = p_den_domain for update;

  v_check := public.challenge_check(
    p_user_id, p_den_domain, p_creature_ids, p_now,
    p_max_attackers, p_cooldown_s, p_min_interval_s
  );
  if v_check ->> 'outcome' <> 'ok' then
    return v_check;
  end if;

  v_attacker_tribe := v_check ->> 'attacker_tribe';
  v_defender_tribe := v_check -> 'den' ->> 'owner_tribe';
  v_biome := v_check -> 'den' ->> 'biome';

  select coalesce(jsonb_agg(jsonb_build_object(
           'creature_id', g.value ->> 'creature_id',
           'posted_at', (g.value ->> 'posted_at')::timestamptz
         ) order by g.ordinality), '[]'::jsonb)
    into v_actual
    from jsonb_array_elements(v_check -> 'guards') with ordinality as g(value, ordinality);
  select coalesce(jsonb_agg(jsonb_build_object(
           'creature_id', g.value ->> 'creature_id',
           'posted_at', (g.value ->> 'posted_at')::timestamptz
         ) order by g.ordinality), '[]'::jsonb)
    into v_expected
    from jsonb_array_elements(coalesce(p_expected_guards, '[]'::jsonb)) with ordinality as g(value, ordinality);
  if v_defender_tribe is distinct from p_expected_owner or v_actual <> v_expected then
    return jsonb_build_object('outcome', 'stale');
  end if;

  v_guard_ids := v_expected_ids;
  v_survivors := array(
    select x from unnest(p_creature_ids) as x where not (x = any(v_ko))
  );
  if p_winner is null or p_winner not in ('attacker', 'defender')
     or not (v_ko <@ (p_creature_ids || v_guard_ids))
     or (p_winner = 'attacker' and (not (v_guard_ids <@ v_ko) or cardinality(v_survivors) = 0))
     or (p_winner = 'defender' and (cardinality(v_guard_ids) = 0 or v_guard_ids <@ v_ko))
     or p_seed is null or char_length(p_seed) not between 1 and 128 then
    return jsonb_build_object('outcome', 'invalid_result');
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  delete from public.den_guards
   where den_domain = p_den_domain
     and creature_id = any(v_ko);
  update public.creatures
     set status = 'ko', ko_until = p_ko_until
   where id = any(v_ko);

  if p_winner = 'attacker' then
    select exists (
      select 1
        from public.den_guards g
        join public.profiles p on p.id = g.player_id
       where g.den_domain = p_den_domain
         and g.posted_at > p_now - interval '72 hours'
         and p.tribe_id = v_defender_tribe
    ) into v_guards_left;
    if not v_guards_left then
      v_flipped := true;
      update public.dens
         set owner_tribe = v_attacker_tribe, flipped_at = p_now, held_since = p_now,
             flip_count = flip_count + 1, updated_at = p_now
       where domain = p_den_domain;
      insert into public.activity_events (player_id, kind, tribe, data, created_at)
      select owner_id, 'den_taken', v_attacker_tribe,
             jsonb_build_object('biome', v_biome), p_now
        from unnest(v_guard_owners) as owner_id;
    end if;
  elsif p_winner = 'defender' then
    insert into public.activity_events (player_id, kind, tribe, data, created_at)
    select owner_id, 'den_held', v_attacker_tribe,
           jsonb_build_object('biome', v_biome), p_now
      from unnest(v_guard_owners) as owner_id;
  end if;

  if v_flipped then
    insert into public.den_guards (den_domain, creature_id, player_id, posted_at)
    select p_den_domain, x, p_user_id, p_now from unnest(v_survivors) as x;
    update public.creatures
       set status = 'posted', ko_until = null
     where id = any(v_survivors);
  else
    update public.creatures
       set status = 'home', ko_until = null
     where id = any(v_survivors);
  end if;

  update public.dens
     set strength = public.current_den_strength(p_den_domain, p_now), updated_at = p_now
   where domain = p_den_domain
   returning * into v_den;

  v_version := case when coalesce((p_input ->> 'v')::int, 1) = 2 then 2 else 1 end;
  insert into public.battles (
    attacker_id, attacker_tribe, defender_tribe, den_domain, winner, flipped,
    request_id, seed, input, knocked_out, created_at, version, data_version
  ) values (
    p_user_id, v_attacker_tribe, v_defender_tribe, p_den_domain, p_winner, v_flipped,
    p_request_id, p_seed, p_input, v_ko, p_now, v_version, p_input ->> 'dataVersion'
  )
  returning * into v_battle;

  if v_den.cell is not null then
    perform public.map_refresh_cell(v_den.cell, p_now);
  end if;

  return jsonb_build_object(
    'outcome', 'resolved',
    'battle', to_jsonb(v_battle),
    'den', to_jsonb(v_den),
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

-- world_tick (0043) with the daily den yield: same pulse, plus one call to
-- den_yield_tick on the first pulse of each UTC day.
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
  perform public.den_yield_tick(v_hour, p_now);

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

revoke execute on function public.grant_shells(uuid, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.den_yield_tick(timestamptz, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.world_tick(timestamptz) from public, anon, authenticated;

grant execute on function public.grant_shells(uuid, int, timestamptz) to service_role;
grant execute on function public.den_yield_tick(timestamptz, timestamptz) to service_role;
grant execute on function public.world_tick(timestamptz) to service_role;
