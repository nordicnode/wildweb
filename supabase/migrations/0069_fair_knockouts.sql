-- Wildweb fair knockouts (cohesion audit #7, ADR-0142).
--
-- "One creature stays home": a first loss never knocks out the whole roster,
-- so a new player always keeps a creature to play with. challenge_apply is
-- recreated from its latest definition (0050, ADR-0155 dens that pay) with
-- one delta: after the Worker's battle result is validated, a losing challenge
-- that would leave the challenger with no healthy creature left spares one
-- creature — the last in squad order (the reserve) — which goes home instead
-- of resting for 8 h, and is removed from the stored knocked_out list. A repeat
-- loss (the player's previous challenge was also a loss) is unchanged: the
-- whole squad rests. KO time (8 h), Tend and every v1 replay are unchanged;
-- the rule only touches who is marked KO, never the battle input or seed.
-- The Worker returns the spared creature id as stayed_home (or null).
-- Number: the block's own 0045 is free, but challenge_apply's latest definition
-- on main is in 0050 (dens that pay) and 0054-0055 belong to the dex crew
-- (WILA-3), so the delta is applied at 0069 (the next free number above the
-- in-flight blocks 0053-0068) to run after 0050.
-- Deploy order: apply 0069 before the Worker that ships ADR-0142.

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
  v_prev_winner text;
  v_healthy_home boolean;
  v_stayed_home uuid;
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

  -- Fair knockouts (ADR-0142): "one creature stays home". A first loss never
  -- knocks out the whole roster: when the losing challenger would have no
  -- healthy creature left, the last creature in squad order (the reserve) is
  -- excused from the KO and goes home instead. A repeat loss — the previous
  -- challenge was also a loss — knocks the team out as before.
  v_stayed_home := null;
  if p_winner = 'defender' then
    select b.winner into v_prev_winner
      from public.battles b
     where b.attacker_id = p_user_id
     order by b.created_at desc, b.id desc
     limit 1;
    if v_prev_winner is distinct from 'defender' then
      select exists (
        select 1
          from public.creatures c
         where c.owner_id = p_user_id
           and not (c.id = any(v_ko))
           and not (c.status = 'ko' and c.ko_until > p_now)
      ) into v_healthy_home;
      if not v_healthy_home then
        select t.id into v_stayed_home
          from unnest(p_creature_ids) with ordinality as t(id, ord)
         where t.id = any(v_ko)
         order by t.ord desc
         limit 1;
        if v_stayed_home is not null then
          v_ko := array_remove(v_ko, v_stayed_home);
          v_survivors := array(
            select x from unnest(p_creature_ids) as x where not (x = any(v_ko))
          );
        end if;
      end if;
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
    'energy_updated_at', v_energy -> 'energy_updated_at',
    'stayed_home', v_stayed_home
  );
end;
$$;

revoke execute on function public.challenge_apply(
  uuid, text, uuid[], text, timestamptz, text, jsonb, text, uuid[], text, jsonb, int, timestamptz, int, int, int
) from public, anon, authenticated;
grant execute on function public.challenge_apply(
  uuid, text, uuid[], text, timestamptz, text, jsonb, text, uuid[], text, jsonb, int, timestamptz, int, int, int
) to service_role;
