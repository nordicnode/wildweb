-- Wildweb Blight story: the Heart history ledger and the season story chapters
-- (ADR-0280). Builds on 0072 (heart strikes) and 0028 (clan credit / naming).
--   * blight_hearts gains `defeated_by` and `defeated_by_tribe`, set by the
--     strike that lands the breaking blow, so the ledger can say who broke it;
--   * heart_ledger(p_player_id, p_now) answers the whole story: this and the
--     last seven weeks' Hearts with damage by tribe and by clan, the player's
--     own part, who broke each one, the region it was named, and the season
--     story chapters (every Heart broken this 4-week season in break order).
-- Deploy order: apply 0072 then 0092 before the Worker that ships ADR-0280.

alter table public.blight_hearts
  add column if not exists defeated_by uuid references public.profiles (id) on delete set null,
  add column if not exists defeated_by_tribe text references public.tribes (id);

-- heart_strike_apply (0072) with the breaking striker recorded on the Heart.
create or replace function public.heart_strike_apply(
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
         defeated_at = case when hp - v_damage = 0 then p_now else null end,
         defeated_by = case when hp - v_damage = 0 then p_user_id else null end,
         defeated_by_tribe = case
           when hp - v_damage = 0 then (select tribe_id from public.profiles where id = p_user_id)
           else null
         end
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

-- The Heart history ledger: this and the last seven weeks' Hearts, their
-- damage by tribe and clan, the player's own part, the breaking blow, the
-- named region, and the season story chapters (broken Hearts this season in
-- break order).
create function public.heart_ledger(p_player_id uuid, p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with wk as (
    select floor(extract(epoch from p_now) / 3600 / 168)::int as week
  ),
  season as (
    select (week / 4) * 4 as start_week, week from wk
  ),
  hearts as (
    select h.*
      from public.blight_hearts h, wk
     where h.week >= wk.week - 7 and h.week <= wk.week
  ),
  tribes as (
    select c.heart_id,
           p.tribe_id as tribe,
           sum(c.damage)::int as damage,
           count(distinct c.player_id)::int as strikers
      from public.blight_heart_contributions c
      join public.profiles p on p.id = c.player_id
     group by c.heart_id, p.tribe_id
  ),
  clans as (
    select c.heart_id,
           cl.name as clan_name,
           sum(c.damage)::int as damage
      from public.blight_heart_contributions c
      join public.clans cl on cl.id = c.clan_id
     group by c.heart_id, cl.name
  ),
  mine as (
    select c.heart_id, c.damage, c.strikes
      from public.blight_heart_contributions c
     where c.player_id = p_player_id
  ),
  broken as (
    select h.id,
           h.week,
           h.biome,
           h.cell,
           h.defeated_at,
           h.defeated_by,
           h.defeated_by_tribe,
           row_number() over (
             partition by (h.week / 4)
             order by h.defeated_at asc, h.id asc
           )::int as chapter
      from public.blight_hearts h
     where h.defeated_at is not null
       and h.week >= (select start_week from season)
       and h.week <= (select week from wk)
  )
  select jsonb_build_object(
    'week', (select week from wk),
    'seasonStartWeek', (select start_week from season),
    'chapters', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'chapter', b.chapter,
        'heartId', b.id,
        'week', b.week,
        'biome', b.biome,
        'region', l.name,
        'clanName', l.clan_name,
        'brokenByTribe', b.defeated_by_tribe,
        'defeatedAt', b.defeated_at
      ) order by b.chapter), '[]'::jsonb)
      from broken b
      left join public.landmark_names l on l.cell = b.cell
    ),
    'hearts', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', h.id,
        'week', h.week,
        'cell', h.cell,
        'biome', h.biome,
        'maxHp', h.max_hp,
        'hp', h.hp,
        'placedAt', h.placed_at,
        'defeatedAt', h.defeated_at,
        'cleared', h.cleared,
        'damage', greatest(h.max_hp - h.hp, 0),
        'tribes', coalesce((
          select jsonb_agg(jsonb_build_object(
            'tribe', t.tribe, 'damage', t.damage, 'strikers', t.strikers
          ) order by t.damage desc, t.tribe asc nulls last)
          from tribes t where t.heart_id = h.id
        ), '[]'::jsonb),
        'clans', coalesce((
          select jsonb_agg(jsonb_build_object(
            'clanName', cl.clan_name, 'damage', cl.damage
          ) order by cl.damage desc, cl.clan_name asc)
          from clans cl where cl.heart_id = h.id
        ), '[]'::jsonb),
        'myDamage', coalesce((select m.damage from mine m where m.heart_id = h.id), 0),
        'myStrikes', coalesce((select m.strikes from mine m where m.heart_id = h.id), 0),
        'brokenByTribe', h.defeated_by_tribe,
        'brokenByMe', h.defeated_by is not null and h.defeated_by = p_player_id,
        'region', (select l.name from public.landmark_names l where l.cell = h.cell),
        'chapter', (select b.chapter from broken b where b.id = h.id)
      ) order by h.week desc, h.id desc), '[]'::jsonb)
      from hearts h
    )
  );
$$;

revoke execute on function public.heart_strike_apply(
  uuid, bigint, text, int, text, jsonb, int, timestamptz, int, int, int, jsonb
) from public, anon, authenticated;
revoke execute on function public.heart_ledger(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.heart_strike_apply(
  uuid, bigint, text, int, text, jsonb, int, timestamptz, int, int, int, jsonb
) to service_role;
grant execute on function public.heart_ledger(uuid, timestamptz) to service_role;
