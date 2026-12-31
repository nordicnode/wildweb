-- Wildweb battle v2 doubles and den lineup (B4/D6, ADR-0118).
--
-- Dens cap at three defenders per challenge (design 10.1, 14.2): the active
-- owner-tribe guards in warden order (post freshness x level, strongest first)
-- fight; the first two are active and the third is the reserve. A win KOs
-- those three, and the den flips only when no active owner-tribe guard is
-- left, so a big den takes several attacks. battles gains data_version for v2
-- replay snapshots (version already exists from 0024; challenge_apply derives
-- both from the stored input: v=2 and dataVersion).
--
-- The Worker applies level fairness (soft sync + newcomer floor) and builds
-- the v2 battle input; SQL owns the lineup order, stale-den check, KO sanity
-- and flip rule. creature_level_for_xp and warden_freshness_bp mirror
-- shared/src/creature-stats.ts and shared/src/battle/v2/den.ts and a PGlite
-- parity test pins the two together.

alter table public.battles
  add column data_version text;

alter table public.battles
  add constraint battles_data_version_shape
  check (data_version is null or char_length(data_version) between 1 and 64);

-- Level derived from lifetime XP: same curve as shared levelForXp (xpToNext
-- is round(6 * L^1.5), doubled from L40; XP caps at 59206 = level 50).
create function public.creature_level_for_xp(p_xp int)
returns int
language plpgsql
immutable
as $$
declare
  v_xp int := least(59206, greatest(0, coalesce(p_xp, 0)));
  v_level int := 1;
  v_need int;
begin
  while v_level < 50 loop
    v_need := round(6 * power(v_level, 1.5))::int;
    if v_level >= 40 then
      v_need := v_need * 2;
    end if;
    exit when v_xp < v_need;
    v_xp := v_xp - v_need;
    v_level := v_level + 1;
  end loop;
  return v_level;
end;
$$;

-- Post freshness in basis points: 10,000 at posting, falling linearly to 0
-- over 72 h, using the same integer floor as shared wardenFreshnessBp.
create function public.warden_freshness_bp(p_posted_at timestamptz, p_now timestamptz)
returns int
language sql
immutable
as $$
  select greatest(
    0,
    least(
      10000,
      10000 - floor(extract(epoch from (p_now - p_posted_at)) * 10000 / 259200)::int
    )
  );
$$;

-- Warden order score: post freshness x level (strongest first).
create function public.warden_score(p_level int, p_posted_at timestamptz, p_now timestamptz)
returns int
language sql
immutable
as $$
  select greatest(0, coalesce(p_level, 1)) * public.warden_freshness_bp(p_posted_at, p_now);
$$;

-- Shared validation for prepare and apply. Reads only; apply calls it after
-- taking its locks. Returns {outcome: 'ok', den, attacker_tribe, profile_created_at,
-- attackers, guards} or a refusal outcome. Guards are the den's active
-- owner-tribe guards in warden order, capped at the top three defenders.
create or replace function public.challenge_check(
  p_user_id uuid,
  p_den_domain text,
  p_creature_ids uuid[],
  p_now timestamptz,
  p_max_attackers int,
  p_cooldown_s int,
  p_min_interval_s int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_den public.dens;
  v_creature public.creatures;
  v_id uuid;
  v_last timestamptz;
  v_posts int;
  v_attackers jsonb;
  v_guards jsonb;
begin
  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.tribe_id is null then
    return jsonb_build_object('outcome', 'tribe_required');
  end if;

  if p_creature_ids is null
     or cardinality(p_creature_ids) < 1
     or cardinality(p_creature_ids) > p_max_attackers
     or (select count(distinct x) from unnest(p_creature_ids) as x) <> cardinality(p_creature_ids) then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  select * into v_den from public.dens where domain = p_den_domain;
  if not found or v_den.owner_tribe is null then
    return jsonb_build_object('outcome', 'den_unowned');
  end if;
  if v_den.owner_tribe = v_profile.tribe_id then
    return jsonb_build_object('outcome', 'own_den');
  end if;
  if v_den.flipped_at is not null
     and v_den.flipped_at > p_now - make_interval(secs => p_cooldown_s) then
    return jsonb_build_object(
      'outcome', 'den_cooldown',
      'retry_at', v_den.flipped_at + make_interval(secs => p_cooldown_s)
    );
  end if;

  select max(created_at) into v_last from public.battles where attacker_id = p_user_id;
  if v_last is not null and v_last > p_now - make_interval(secs => p_min_interval_s) then
    return jsonb_build_object(
      'outcome', 'throttled',
      'retry_at', v_last + make_interval(secs => p_min_interval_s)
    );
  end if;

  foreach v_id in array p_creature_ids loop
    select * into v_creature from public.creatures where id = v_id;
    if not found or v_creature.owner_id <> p_user_id then
      return jsonb_build_object('outcome', 'creature_not_found', 'creature_id', v_id);
    end if;
    if v_creature.status = 'ko' and v_creature.ko_until > p_now then
      return jsonb_build_object(
        'outcome', 'creature_ko',
        'creature_id', v_id,
        'ko_until', v_creature.ko_until
      );
    end if;
    if v_creature.status = 'posted' then
      return jsonb_build_object('outcome', 'creature_posted', 'creature_id', v_id);
    end if;
  end loop;

  -- Winning posts the surviving attackers at this den, so they must fit under
  -- the 3-post cap up front (no den is ever won with nobody to guard it).
  select count(*) into v_posts from public.den_guards where player_id = p_user_id;
  if v_posts + cardinality(p_creature_ids) > 3 then
    return jsonb_build_object('outcome', 'post_cap');
  end if;

  select jsonb_agg(
           jsonb_build_object('creature_id', c.id, 'species_id', c.species_id, 'stats', c.stats)
           order by array_position(p_creature_ids, c.id)
         )
    into v_attackers
    from public.creatures c
   where c.id = any(p_creature_ids);

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'creature_id', s.creature_id,
             'player_id', s.player_id,
             'species_id', s.species_id,
             'stats', s.stats,
             'posted_at', s.posted_at,
             'owner_created_at', s.owner_created_at
           ) order by s.score desc, s.level desc, s.posted_at desc, s.creature_id
         ), '[]'::jsonb)
    into v_guards
    from (
      select g.creature_id,
             g.player_id,
             c.species_id,
             c.stats,
             g.posted_at,
             p.created_at as owner_created_at,
             public.creature_level_for_xp(c.xp) as level,
             public.warden_score(public.creature_level_for_xp(c.xp), g.posted_at, p_now) as score
        from public.den_guards g
        join public.creatures c on c.id = g.creature_id
        join public.profiles p on p.id = g.player_id
       where g.den_domain = p_den_domain
         and g.posted_at > p_now - interval '72 hours'
         and p.tribe_id = v_den.owner_tribe
       order by score desc, level desc, g.posted_at desc, g.creature_id
       limit 3
    ) s;

  return jsonb_build_object(
    'outcome', 'ok',
    'den', to_jsonb(v_den),
    'attacker_tribe', v_profile.tribe_id,
    'profile_created_at', v_profile.created_at,
    'attackers', v_attackers,
    'guards', v_guards
  );
end;
$$;

-- Applies a battle the Worker ran on the combatants challenge_prepare returned.
-- Lock order: attacker profile, then creatures by id, then the den row; guard_den
-- and decay_dens also take creature locks before the den lock.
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

  -- The den must be exactly as the Worker saw it when it ran the battle,
  -- including the warden order (the first two guards are the active pair).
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

  -- Defence in depth: the result must be one the battle could have produced.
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

  -- Knocked-out guards leave the den and go home to recover; nothing is deleted.
  delete from public.den_guards
   where den_domain = p_den_domain
     and creature_id = any(v_ko);
  update public.creatures
     set status = 'ko', ko_until = p_ko_until
   where id = any(v_ko);

  if p_winner = 'attacker' then
    -- The den flips only when no active owner-tribe guard is left: a big den
    -- takes several attacks (design 10.1).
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
         set owner_tribe = v_attacker_tribe, flipped_at = p_now, updated_at = p_now
       where domain = p_den_domain;
    end if;
  end if;

  if v_flipped then
    insert into public.den_guards (den_domain, creature_id, player_id, posted_at)
    select p_den_domain, x, p_user_id, p_now from unnest(v_survivors) as x;
    update public.creatures
       set status = 'posted', ko_until = null
     where id = any(v_survivors);
  else
    -- Surviving attackers simply go home (a stale past KO is cleared too).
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

  return jsonb_build_object(
    'outcome', 'resolved',
    'battle', to_jsonb(v_battle),
    'den', to_jsonb(v_den),
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

revoke execute on function public.creature_level_for_xp(int) from public, anon, authenticated;
revoke execute on function public.warden_freshness_bp(timestamptz, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.warden_score(int, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.creature_level_for_xp(int) to service_role;
grant execute on function public.warden_freshness_bp(timestamptz, timestamptz) to service_role;
grant execute on function public.warden_score(int, timestamptz, timestamptz) to service_role;
