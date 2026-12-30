-- Wildweb M2-2 dens, den guards and scout eggs (ADR-0018).
-- All access goes through the Worker using the Supabase service role, via
-- PostgREST RPC functions, consistent with 0001/0002 (ADR-0016).

-- Non-starter creatures (scout eggs, later gifts) need an explicit flag: the
-- starter trigger below only claims hatched_at and blocks a second starter
-- when is_starter is true. hatch_starter sets the flag on its insert.
alter table public.creatures
  add column is_starter boolean not null default false;

create table public.dens (
  domain text primary key,
  biome text not null check (biome in ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands')),
  owner_tribe text references public.tribes (id),
  strength numeric not null default 0 check (strength >= 0),
  updated_at timestamptz not null default now()
);

create table public.den_guards (
  den_domain text not null references public.dens (domain) on delete cascade,
  creature_id uuid not null unique references public.creatures (id) on delete cascade,
  player_id uuid not null references public.profiles (id) on delete cascade,
  posted_at timestamptz not null default now(),
  primary key (den_domain, creature_id)
);

create table public.eggs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  species_id text not null check (char_length(trim(species_id)) > 0),
  domain text not null,
  found_at timestamptz not null default now()
);

create index dens_owner_tribe_idx on public.dens (owner_tribe) where owner_tribe is not null;
create index den_guards_player_id_idx on public.den_guards (player_id);
create index den_guards_posted_at_idx on public.den_guards (posted_at);
create index eggs_owner_found_idx on public.eggs (owner_id, found_at);

alter table public.dens enable row level security;
alter table public.den_guards enable row level security;
alter table public.eggs enable row level security;

revoke all on table public.dens, public.den_guards, public.eggs
  from public, anon, authenticated;
grant all on table public.dens, public.den_guards, public.eggs
  to service_role;

create or replace function public.creatures_claim_starter()
returns trigger
language plpgsql
as $$
declare
  v_hatched_at timestamptz;
begin
  -- Non-starter creatures (e.g. hatched scout eggs) do not claim the starter
  -- slot and are not blocked by an existing starter.
  if not new.is_starter then
    return new;
  end if;

  select hatched_at
    into v_hatched_at
    from public.profiles
   where id = new.owner_id
     for update;

  if not found then
    raise exception 'profile % does not exist', new.owner_id
      using errcode = 'foreign_key_violation';
  end if;

  if v_hatched_at is not null then
    raise exception 'player % has already hatched a starter creature', new.owner_id
      using errcode = 'unique_violation';
  end if;

  update public.profiles
     set hatched_at = now()
   where id = new.owner_id;

  return new;
end;
$$;

create or replace function public.hatch_starter(
  p_user_id uuid,
  p_species_id text,
  p_stats jsonb,
  p_care int default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_creature public.creatures;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.hatched_at is not null then
    return jsonb_build_object('outcome', 'already_hatched');
  end if;

  insert into public.creatures (owner_id, species_id, stats, care, is_starter)
  values (p_user_id, p_species_id, p_stats, greatest(coalesce(p_care, 0), 0), true)
  returning * into v_creature;

  return jsonb_build_object('outcome', 'hatched', 'creature', to_jsonb(v_creature));
end;
$$;

-- Mirrors shared/src/energy.ts: regen 1 per 20 minutes up to the cap of 12,
-- preserving partial-interval progress, banking regen (not the spend) when
-- the cost is unaffordable. Caller must have locked the profile row or this
-- locks it here, either way the lock is held to the end of the RPC.
create function public.apply_energy_cost(p_user_id uuid, p_cost int, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_elapsed_s numeric;
  v_remainder_s numeric;
  v_gained int;
  v_effective int;
  v_new_updated_at timestamptz;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  v_elapsed_s := greatest(extract(epoch from (p_now - v_profile.energy_updated_at)), 0);
  v_gained := floor(v_elapsed_s / 1200)::int;
  if v_profile.energy + v_gained >= 12 then
    v_effective := 12;
    v_new_updated_at := p_now;
  else
    v_effective := v_profile.energy + v_gained;
    v_remainder_s := v_elapsed_s - v_gained * 1200;
    v_new_updated_at := p_now - make_interval(secs => v_remainder_s::double precision);
  end if;

  if v_effective < p_cost then
    update public.profiles
       set energy = v_effective, energy_updated_at = v_new_updated_at
     where id = p_user_id;
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_effective,
      'energy_updated_at', v_new_updated_at,
      'tribe_id', v_profile.tribe_id
    );
  end if;

  update public.profiles
     set energy = v_effective - p_cost, energy_updated_at = v_new_updated_at
   where id = p_user_id
   returning * into v_profile;

  return jsonb_build_object(
    'outcome', 'ok',
    'energy', v_profile.energy,
    'energy_updated_at', v_profile.energy_updated_at,
    'tribe_id', v_profile.tribe_id
  );
end;
$$;

-- Expired posts (>72h old) return their creature home, the creature itself
-- is never deleted or harmed. Null filters mean "all".
create function public.expire_den_guards(
  p_now timestamptz,
  p_player_id uuid default null,
  p_den_domain text default null
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_creature_ids uuid[];
begin
  with expired as (
      delete from public.den_guards
       where posted_at <= p_now - interval '72 hours'
         and (p_player_id is null or player_id = p_player_id)
         and (p_den_domain is null or den_domain = p_den_domain)
      returning creature_id
    )
  select coalesce(array_agg(expired.creature_id), '{}'::uuid[])
    into v_creature_ids
    from expired;

  update public.creatures c
     set status = 'home'
    from unnest(v_creature_ids) as expired(creature_id)
   where c.id = expired.creature_id
     and c.status = 'posted';

  return cardinality(v_creature_ids);
end;
$$;

create function public.current_den_strength(p_domain text, p_now timestamptz)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(
    greatest(coalesce((c.stats ->> 'guard')::numeric, 0), 0)
    * greatest(0, least(1, 1 - extract(epoch from (p_now - g.posted_at)) / 259200))
  ), 0)
    from public.den_guards g
    join public.creatures c on c.id = g.creature_id
   where g.den_domain = p_domain;
$$;

create function public.den_snapshot(p_now timestamptz)
returns table (domain text, owner_tribe text)
language sql
stable
security definer
set search_path = public
as $$
  select d.domain, d.owner_tribe
    from public.dens d
   where d.owner_tribe is not null
     and exists (
       select 1
         from public.den_guards g
        where g.den_domain = d.domain
          and g.posted_at > p_now - interval '72 hours'
     )
   order by d.domain;
$$;

create function public.scout_den(
  p_user_id uuid,
  p_domain text,
  p_biome text,
  p_cost int,
  p_now timestamptz,
  p_egg_species_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_energy jsonb;
  v_den public.dens;
  v_guards jsonb;
  v_egg jsonb := null;
  v_strength numeric;
begin
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  insert into public.dens (domain, biome)
  values (p_domain, p_biome)
  on conflict (domain) do nothing;

  select * into v_den from public.dens where domain = p_domain for update;

  -- Egg roll is decided by the Worker (server seed); the daily cap (1 per
  -- player per UTC day) is enforced here under the profile lock.
  if p_egg_species_id is not null then
    if (
      select count(*)
        from public.eggs
       where owner_id = p_user_id
         and found_at >= date_trunc('day', p_now)
    ) < 1 then
      insert into public.eggs (owner_id, species_id, domain, found_at)
      values (p_user_id, p_egg_species_id, p_domain, p_now);
      v_egg := jsonb_build_object('species_id', p_egg_species_id);
    end if;
  end if;

  v_strength := public.current_den_strength(p_domain, p_now);
  update public.dens
     set strength = v_strength, updated_at = p_now
   where domain = p_domain
   returning * into v_den;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'creature_id', g.creature_id,
      'player_id', g.player_id,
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
    'outcome', 'scouted',
    'den', to_jsonb(v_den),
    'guards', v_guards,
    'egg', v_egg,
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

create function public.guard_den(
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

create function public.decay_dens(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_den_row public.dens;
  v_strength numeric;
  v_expired int;
  v_updated int := 0;
  v_cleared int := 0;
begin
  v_expired := public.expire_den_guards(p_now, null, null);

  for v_den_row in select * from public.dens for update loop
    v_strength := public.current_den_strength(v_den_row.domain, p_now);
    if v_strength <= 0 then
      if v_den_row.owner_tribe is not null then
        v_cleared := v_cleared + 1;
      end if;
      update public.dens
         set strength = 0, owner_tribe = null, updated_at = p_now
       where domain = v_den_row.domain;
    else
      update public.dens
         set strength = v_strength, updated_at = p_now
       where domain = v_den_row.domain;
    end if;
    v_updated := v_updated + 1;
  end loop;

  return jsonb_build_object(
    'expired_guards', v_expired,
    'dens_updated', v_updated,
    'dens_cleared', v_cleared
  );
end;
$$;

revoke execute on function public.apply_energy_cost(uuid, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.expire_den_guards(timestamptz, uuid, text)
  from public, anon, authenticated;
revoke execute on function public.current_den_strength(text, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.den_snapshot(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.scout_den(uuid, text, text, int, timestamptz, text)
  from public, anon, authenticated;
revoke execute on function public.guard_den(uuid, uuid, text, text, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.decay_dens(timestamptz)
  from public, anon, authenticated;

grant execute on function public.apply_energy_cost(uuid, int, timestamptz) to service_role;
grant execute on function public.expire_den_guards(timestamptz, uuid, text) to service_role;
grant execute on function public.current_den_strength(text, timestamptz) to service_role;
grant execute on function public.den_snapshot(timestamptz) to service_role;
grant execute on function public.scout_den(uuid, text, text, int, timestamptz, text) to service_role;
grant execute on function public.guard_den(uuid, uuid, text, text, int, timestamptz) to service_role;
grant execute on function public.decay_dens(timestamptz) to service_role;
