-- ADR-0713 (task #103): guard_den also returns `guards`, every active guard
-- at the den after the post (same shape scout_den returns). The side panel
-- used to re-scout after guarding just to refresh the den card, silently
-- charging scout energy (1) on top of guard (2) and rolling scout rewards.
-- Body is the 0041 definition unchanged apart from the guards aggregate.
-- Deploy order: apply before the Worker; the Worker also tolerates the old
-- shape (falls back to the single new guard) if it ships first.

create or replace function public.guard_den(
  p_user_id uuid,
  p_creature_id uuid,
  p_domain text,
  p_biome text,
  p_cost int,
  p_now timestamptz,
  p_cell int default null,
  p_map_bits int default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_creature public.creatures;
  v_guard public.den_guards;
  v_den public.dens;
  v_energy jsonb;
  v_refresh boolean := false;
  v_strength numeric;
  v_guards jsonb;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.tribe_id is null then
    return jsonb_build_object('outcome', 'tribe_required');
  end if;

  perform public.expire_den_guards(p_now, p_user_id, null);
  perform public.expire_den_guards(p_now, null, p_domain);

  select * into v_creature from public.creatures where id = p_creature_id for update;
  if not found or v_creature.owner_id <> p_user_id then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  select * into v_den from public.dens where domain = p_domain for update;
  if found
     and v_den.owner_tribe is not null
     and v_den.owner_tribe <> v_profile.tribe_id then
    return jsonb_build_object('outcome', 'enemy_den', 'owner_tribe', v_den.owner_tribe);
  end if;

  if v_creature.status = 'ko'
     and (v_creature.ko_until is null or v_creature.ko_until > p_now) then
    return jsonb_build_object('outcome', 'creature_ko');
  end if;

  if v_creature.status = 'posted' then
    select * into v_guard
      from public.den_guards
     where creature_id = p_creature_id;
    if not found or v_guard.den_domain <> p_domain or v_guard.player_id <> p_user_id then
      return jsonb_build_object('outcome', 'creature_posted');
    end if;
    v_refresh := true;
  elsif (
    select count(*) from public.den_guards where player_id = p_user_id
  ) >= 3 then
    return jsonb_build_object('outcome', 'post_cap');
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  insert into public.dens (domain, biome, owner_tribe, cell, held_since)
  values (p_domain, p_biome, v_profile.tribe_id, p_cell, p_now)
  on conflict (domain) do update
    set owner_tribe = coalesce(public.dens.owner_tribe, excluded.owner_tribe),
        cell = coalesce(public.dens.cell, excluded.cell),
        held_since = case
          when public.dens.owner_tribe is null and excluded.owner_tribe is not null then p_now
          else coalesce(public.dens.held_since, p_now)
        end,
        updated_at = p_now
  returning * into v_den;

  if v_refresh then
    update public.den_guards
       set posted_at = p_now
     where creature_id = p_creature_id
     returning * into v_guard;
  else
    insert into public.den_guards (den_domain, creature_id, player_id, posted_at)
    values (p_domain, p_creature_id, p_user_id, p_now)
    returning * into v_guard;

    update public.creatures
       set status = 'posted', ko_until = null
     where id = p_creature_id;
  end if;

  v_strength := public.current_den_strength(p_domain, p_now);
  update public.dens
     set strength = v_strength, updated_at = p_now
   where domain = p_domain
   returning * into v_den;

  if v_den.cell is not null then
    perform public.map_refresh_cell(v_den.cell, p_now);
  end if;

  select * into v_guard from public.den_guards where creature_id = p_creature_id;

  -- ADR-0713: every active guard, same shape scout_den returns, so the
  -- panel can refresh the den view without paying scout energy again.
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'creature_id', g.creature_id,
      'player_id', g.player_id,
      'den_domain', g.den_domain,
      'species_id', c.species_id,
      'guard_stat', coalesce((c.stats ->> 'guard')::numeric, 0),
      'posted_at', g.posted_at
    ) order by g.posted_at, g.creature_id
  ), '[]'::jsonb)
    into v_guards
    from public.den_guards g
    join public.creatures c on c.id = g.creature_id
   where g.den_domain = p_domain
     and g.posted_at > p_now - interval '72 hours';

  return jsonb_build_object(
    'outcome', case when v_refresh then 'refreshed' else 'guarded' end,
    'den', to_jsonb(v_den),
    'guard', jsonb_build_object(
      'creature_id', v_guard.creature_id,
      'player_id', v_guard.player_id,
      'den_domain', v_guard.den_domain,
      'species_id', v_creature.species_id,
      'guard_stat', coalesce((v_creature.stats ->> 'guard')::numeric, 0),
      'posted_at', v_guard.posted_at
    ),
    'guards', v_guards,
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

revoke execute on function public.guard_den(uuid, uuid, text, text, int, timestamptz, int, int) from public, anon, authenticated;
grant execute on function public.guard_den(uuid, uuid, text, text, int, timestamptz, int, int) to service_role;
