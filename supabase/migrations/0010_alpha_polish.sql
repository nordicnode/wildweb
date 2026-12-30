-- Wildweb alpha polish (ADR-0036): guard_den refuses enemy dens; tending KO'd creatures.
-- Before this, posting on an enemy den was allowed but changed nothing (ADR-0019:
-- ownership never changes via guarding), which confused players and let a guard
-- sit on a den it could never defend. With challenges live (ADR-0031) the rule
-- is: unowned den -> guarding claims it; own-tribe den -> guarding reinforces it;
-- another tribe's den -> 'enemy_den', challenge it instead. Nothing is spent on a
-- refusal. Same signature, so the Worker call and grants are unchanged; they are
-- re-stated below for clarity.

create or replace function public.guard_den(
  p_user_id uuid,
  p_creature_id uuid,
  p_domain text,
  p_biome text,
  p_cost int,
  p_now timestamptz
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
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.tribe_id is null then
    return jsonb_build_object('outcome', 'tribe_required');
  end if;

  -- Free expired posts (creature returns home) before judging availability
  -- or the per-player cap.
  perform public.expire_den_guards(p_now, p_user_id, null);
  perform public.expire_den_guards(p_now, null, p_domain);

  select * into v_creature from public.creatures where id = p_creature_id for update;
  if not found or v_creature.owner_id <> p_user_id then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  -- ADR-0036: a den held by another tribe is taken by challenging it, never by
  -- posting on it. Locked after the creature, the same creature-then-den order
  -- as challenge_apply and decay_dens, so a flip cannot slip in between this
  -- check and the post below. Unowned dens and own-tribe dens stay open.
  select * into v_den from public.dens where domain = p_domain for update;
  if found
     and v_den.owner_tribe is not null
     and v_den.owner_tribe <> v_profile.tribe_id then
    return jsonb_build_object('outcome', 'enemy_den', 'owner_tribe', v_den.owner_tribe);
  end if;

  -- A KO creature whose recovery time has passed is healthy again; one still
  -- recovering cannot be posted.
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

  insert into public.dens (domain, biome, owner_tribe)
  values (p_domain, p_biome, v_profile.tribe_id)
  on conflict (domain) do update
    set owner_tribe = coalesce(public.dens.owner_tribe, excluded.owner_tribe),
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

  select * into v_guard from public.den_guards where creature_id = p_creature_id;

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
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

revoke execute on function public.guard_den(uuid, uuid, text, text, int, timestamptz)
  from public, anon, authenticated;
grant execute on function public.guard_den(uuid, uuid, text, text, int, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Tending a KO'd creature (ADR-0036, amendment to the KO rule of ADR-0031).
-- A KO still lasts 8h and always ends on its own. The owner may tend a KO'd
-- creature once per hour, free; each tend takes 30 minutes off the remaining
-- KO, at most 4 tends per KO (8h becomes at least 6h). Numbers mirror TEND in
-- shared/src/tend.ts and are passed in by the Worker (defaults match).
-- Two small columns on creatures instead of a log table: the count resets on
-- every new KO, so the table never grows with tending.
alter table public.creatures
  add column ko_tends smallint not null default 0 check (ko_tends between 0 and 32),
  add column last_tended_at timestamptz;

-- A new KO (from not-KO, or a later end time than the old one) starts with a
-- fresh tend allowance. Tending only ever moves ko_until earlier, so it never
-- resets itself.
create function public.creatures_reset_ko_tends()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'ko'
     and (old.status is distinct from 'ko'
          or old.ko_until is null
          or new.ko_until > old.ko_until) then
    new.ko_tends := 0;
    new.last_tended_at := null;
  end if;
  return new;
end;
$$;

create trigger creatures_reset_ko_tends
before update of status, ko_until on public.creatures
for each row execute function public.creatures_reset_ko_tends();

create function public.tend_creature(
  p_user_id uuid,
  p_creature_id uuid,
  p_now timestamptz,
  p_cut_s int default 1800,
  p_max_tends int default 4,
  p_interval_s int default 3600
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_creature public.creatures;
  v_until timestamptz;
begin
  perform 1 from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  select * into v_creature from public.creatures where id = p_creature_id for update;
  if not found or v_creature.owner_id <> p_user_id then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;
  if v_creature.status <> 'ko'
     or v_creature.ko_until is null
     or v_creature.ko_until <= p_now then
    return jsonb_build_object('outcome', 'not_ko');
  end if;
  if v_creature.ko_tends >= p_max_tends then
    return jsonb_build_object('outcome', 'tend_cap');
  end if;
  if v_creature.last_tended_at is not null
     and v_creature.last_tended_at > p_now - make_interval(secs => p_interval_s) then
    return jsonb_build_object(
      'outcome', 'tend_cooldown',
      'retry_at', v_creature.last_tended_at + make_interval(secs => p_interval_s)
    );
  end if;

  v_until := greatest(p_now, v_creature.ko_until - make_interval(secs => p_cut_s));
  if v_until <= p_now then
    -- Fully rested: back home now (still never deleted, rule 1).
    update public.creatures
       set status = 'home', ko_until = null,
           ko_tends = v_creature.ko_tends + 1, last_tended_at = p_now
     where id = p_creature_id
     returning * into v_creature;
  else
    update public.creatures
       set ko_until = v_until,
           ko_tends = v_creature.ko_tends + 1, last_tended_at = p_now
     where id = p_creature_id
     returning * into v_creature;
  end if;

  return jsonb_build_object(
    'outcome', 'tended',
    'creature', to_jsonb(v_creature),
    'tends_left', greatest(0, p_max_tends - v_creature.ko_tends)
  );
end;
$$;

revoke execute on function public.tend_creature(uuid, uuid, timestamptz, int, int, int)
  from public, anon, authenticated;
grant execute on function public.tend_creature(uuid, uuid, timestamptz, int, int, int) to service_role;
