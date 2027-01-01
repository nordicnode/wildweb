-- Wildweb Blight Heart strikes (ADR-0215, cohesion audit #14): the Heart as a
-- shared raid. A strike is a short battle on the v2 engine; its damage feeds
-- the Heart's shared HP. This migration adds:
--   * blight_heart_strikes: one row per (player, requestId), so a retried
--     request answers the same strike and never damages the Heart twice;
--   * heart_strike_apply(): the one server transaction that checks the Heart,
--     the 3 s interval, the daily cap and energy, subtracts the damage, moves
--     the Heart's phase by HP, and on the break pays every striker their
--     Blightshards once (profiles.materials.blightshard) on top of the egg and
--     energy reward, names the region for the top clan and reports the season
--     story chapter (Hearts broken this 4-week season);
--   * heart_phase(): the HP thresholds shared with shared/src/heart-strike.ts;
--   * a 'heart_ceremony' activity kind for the Log's naming ceremony line.
-- Deploy order: apply 0072 before the Worker that ships ADR-0215.

alter table public.activity_events
  drop constraint activity_events_kind_check;
alter table public.activity_events
  add constraint activity_events_kind_check check (kind in (
    'den_held', 'den_taken', 'den_yield',
    'heart_broken', 'heart_ceremony', 'control_changed', 'event_start'
  ));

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
    'heart_broken', 'heart_ceremony', 'control_changed', 'event_start'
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

-- A Heart's phase by shared HP: Waking above 2/3, Raging above 1/3, else Last
-- stand (1, 2, 3). Mirrors heartPhase() in shared/src/heart-strike.ts.
create function public.heart_phase(p_hp int, p_max_hp int)
returns int
language sql
immutable
set search_path = public
as $$
  select case
    when coalesce(p_max_hp, 0) <= 0 then 3
    when greatest(coalesce(p_hp, 0), 0) * 3 > p_max_hp * 2 then 1
    when greatest(coalesce(p_hp, 0), 0) * 3 > p_max_hp then 2
    else 3
  end;
$$;

-- One row per strike request (player + requestId). The stored result lets a
-- retry answer the same strike after a dropped connection.
create table public.blight_heart_strikes (
  id bigserial primary key,
  player_id uuid not null references public.profiles (id) on delete cascade,
  request_id text not null check (request_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  heart_id bigint not null references public.blight_hearts (id) on delete cascade,
  week int not null,
  damage int not null check (damage >= 0),
  seed text not null,
  input jsonb not null,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null,
  unique (player_id, request_id)
);

create index blight_heart_strikes_heart_idx on public.blight_heart_strikes (heart_id);

alter table public.blight_heart_strikes enable row level security;
revoke all on table public.blight_heart_strikes from public, anon, authenticated;
grant all on table public.blight_heart_strikes to service_role;

create function public.heart_strike_apply(
  p_user_id uuid,
  p_heart_id bigint,
  p_request_id text,
  p_damage int,
  p_seed text,
  p_input jsonb,
  p_cost int,
  p_now timestamptz,
  p_interval_ms int,
  p_daily_cap int,
  p_blightshards int,
  p_reward_species jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_week int := floor(extract(epoch from p_now) / 3600 / 168)::int;
  v_season_start int := (floor(extract(epoch from p_now) / 3600 / 168)::int / 4) * 4;
  v_day int := floor(extract(epoch from p_now) / 86400)::int;
  v_contrib public.blight_contributions;
  v_heart public.blight_hearts;
  v_strike public.blight_heart_strikes;
  v_energy jsonb;
  v_before int := 0;
  v_damage int := 0;
  v_rewarded int := 0;
  v_phase_before int := 0;
  v_phase_after int := 0;
  v_chapter int := 0;
  v_profile public.profiles;
  v_clan_id uuid;
  v_clan_credit jsonb := '[]'::jsonb;
  v_named_region jsonb;
  v_top_clan_id uuid;
  v_top_clan_name text;
  v_result jsonb;
begin
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_request_id is null or p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'heart strike request id must be 8-64 letters, digits, - or _';
  end if;

  -- Idempotent: a retry answers the stored strike and never touches the Heart.
  select * into v_strike
    from public.blight_heart_strikes
   where player_id = p_user_id and request_id = p_request_id;
  if found then
    return jsonb_build_object(
      'outcome', 'duplicate',
      'stored', jsonb_build_object(
        'heart_id', v_strike.heart_id,
        'seed', v_strike.seed,
        'input', v_strike.input,
        'result', v_strike.result
      )
    );
  end if;

  select * into v_heart from public.blight_hearts where id = p_heart_id for update;
  if not found or v_heart.week <> v_week or v_heart.defeated_at is not null then
    return jsonb_build_object('outcome', 'heart_gone');
  end if;
  v_before := v_heart.hp;

  -- Clan credit applies to strikers who joined at least 24 h ago (ADR-0119).
  select m.clan_id into v_clan_id
    from public.clan_members m
   where m.player_id = p_user_id
     and m.joined_at <= p_now - interval '24 hours';

  select * into v_contrib from public.blight_contributions
   where player_id = p_user_id and week = v_week;
  if found then
    if v_contrib.last_at > p_now - make_interval(secs => (p_interval_ms / 1000.0)::double precision) then
      return jsonb_build_object(
        'outcome', 'throttled',
        'retry_at', v_contrib.last_at + make_interval(secs => (p_interval_ms / 1000.0)::double precision)
      );
    end if;
    if v_contrib.day_index = v_day and v_contrib.day_count >= p_daily_cap then
      return jsonb_build_object('outcome', 'daily_cap');
    end if;
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  v_damage := least(greatest(coalesce(p_damage, 0), 0), v_heart.hp);
  v_phase_before := public.heart_phase(v_before, v_heart.max_hp);
  update public.blight_hearts
     set hp = hp - v_damage,
         defeated_at = case when hp - v_damage = 0 then p_now else null end
   where id = p_heart_id
   returning * into v_heart;
  v_phase_after := public.heart_phase(v_heart.hp, v_heart.max_hp);

  insert into public.blight_heart_contributions (heart_id, player_id, damage, strikes, clan_id)
  values (p_heart_id, p_user_id, v_damage, 1, v_clan_id)
  on conflict (heart_id, player_id) do update
     set damage = public.blight_heart_contributions.damage + excluded.damage,
         strikes = public.blight_heart_contributions.strikes + 1,
         clan_id = coalesce(public.blight_heart_contributions.clan_id, excluded.clan_id);

  insert into public.blight_contributions as bc
    (player_id, week, cleanses, cell_points, heart_damage, day_index, day_count, last_at)
  values (p_user_id, v_week, 1, 0, v_damage, v_day, 1, p_now)
  on conflict (player_id, week) do update
     set cleanses = bc.cleanses + 1,
         heart_damage = bc.heart_damage + excluded.heart_damage,
         day_count = case when bc.day_index = v_day then bc.day_count + 1 else 1 end,
         day_index = v_day,
         last_at = p_now;

  -- The Heart broke: every striker gets the biome's egg, a full energy bar,
  -- and their Blightshards (once, on top of the egg the cleanse path pays).
  if v_heart.defeated_at is not null then
    update public.blight_heart_contributions
       set rewarded = true
     where heart_id = p_heart_id and not rewarded;
    get diagnostics v_rewarded = row_count;
    insert into public.eggs (owner_id, species_id, domain, found_at)
    select hc.player_id, p_reward_species ->> v_heart.biome, 'blight:heart:' || p_heart_id, p_now
      from public.blight_heart_contributions hc
     where hc.heart_id = p_heart_id and p_reward_species ? v_heart.biome
     order by hc.player_id;
    update public.profiles p
       set energy = 12, energy_updated_at = p_now
      from (
        select hc.player_id from public.blight_heart_contributions hc
         where hc.heart_id = p_heart_id order by hc.player_id
      ) w
     where p.id = w.player_id;
    if coalesce(p_blightshards, 0) > 0 then
      update public.profiles p
         set materials = jsonb_set(
               p.materials,
               '{blightshard}',
               to_jsonb(least(1000, coalesce((p.materials ->> 'blightshard')::int, 0) + p_blightshards))
             )
        from public.blight_heart_contributions hc
       where hc.heart_id = p_heart_id and p.id = hc.player_id;
    end if;

    v_clan_credit := public.clan_credit_for_heart(p_heart_id);
    select (x ->> 'clan_id')::uuid, x ->> 'clan_name'
      into v_top_clan_id, v_top_clan_name
      from jsonb_array_elements(v_clan_credit) x
     where (x ->> 'rank')::int = 1
     limit 1;
    if v_top_clan_id is not null then
      insert into public.landmark_names
        (cell, biome, name, clan_id, clan_name, heart_id, week, created_at)
      values (
        v_heart.cell,
        v_heart.biome,
        public.clan_region_name(v_heart.id, v_heart.cell, v_top_clan_id),
        v_top_clan_id,
        v_top_clan_name,
        v_heart.id,
        v_week,
        p_now
      )
      on conflict (cell) do nothing;
    end if;
    select jsonb_build_object(
      'name', l.name,
      'clan_id', l.clan_id,
      'clan_name', l.clan_name,
      'cell', l.cell,
      'biome', l.biome,
      'heart_id', l.heart_id,
      'week', l.week,
      'created_at', l.created_at
    )
      into v_named_region
      from public.landmark_names l
     where l.cell = v_heart.cell;
  end if;

  -- The season story chapter: how many Hearts have broken this 4-week season.
  select count(*)::int into v_chapter
    from public.blight_hearts
   where defeated_at is not null
     and week >= v_season_start
     and week <= v_week;

  select * into v_profile from public.profiles where id = p_user_id;

  v_result := jsonb_build_object(
    'outcome', 'struck',
    'heart', jsonb_build_object(
      'id', v_heart.id, 'cell', v_heart.cell, 'biome', v_heart.biome,
      'hp', v_heart.hp, 'max_hp', v_heart.max_hp, 'defeated_at', v_heart.defeated_at
    ),
    'damage', v_damage,
    'hp_before', v_before,
    'phase_before', v_phase_before,
    'phase_after', v_phase_after,
    'broke', v_heart.defeated_at is not null,
    'rewarded', v_rewarded,
    'chapter', v_chapter,
    'clan_credit', v_clan_credit,
    'named_region', v_named_region,
    'energy', v_profile.energy,
    'energy_updated_at', v_profile.energy_updated_at
  );

  insert into public.blight_heart_strikes
    (player_id, request_id, heart_id, week, damage, seed, input, result, created_at)
  values
    (p_user_id, p_request_id, p_heart_id, v_week, v_damage, p_seed, p_input, v_result, p_now);

  return v_result;
end;
$$;

revoke execute on function public.heart_phase(int, int) from public, anon, authenticated;
revoke execute on function public.heart_strike_apply(
  uuid, bigint, text, int, text, jsonb, int, timestamptz, int, int, int, jsonb
) from public, anon, authenticated;
revoke execute on function public.activity_event_add(uuid, text, text, jsonb, timestamptz)
  from public, anon, authenticated;

grant execute on function public.heart_phase(int, int) to service_role;
grant execute on function public.heart_strike_apply(
  uuid, bigint, text, int, text, jsonb, int, timestamptz, int, int, int, jsonb
) to service_role;
grant execute on function public.activity_event_add(uuid, text, text, jsonb, timestamptz)
  to service_role;
