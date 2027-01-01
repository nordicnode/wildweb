-- Release to the wild (cohesion audit #8, ADR-0167).
--
-- Creatures are never deleted on their own (rule 1). This is the one explicit
-- player choice that lets a duplicate creature go back to the wild: the
-- Worker calls `release_creature`, which checks ownership, that the player
-- keeps at least one of the species, that the creature is not the starter and
-- not posted on a den, and the daily cap; it deletes that one creature row,
-- records the release, pays Shells and raises the species' abundance in the
-- player's biome in the current World Pulse (the same table spawns read,
-- ADR-0109). The release row is the hook for the activity Log.

create table public.creature_releases (
  id bigint generated always as identity primary key,
  player_id uuid not null references public.profiles (id) on delete cascade,
  creature_id uuid not null,
  species_id text not null check (char_length(trim(species_id)) > 0),
  biome text not null check (
    biome in ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands')
  ),
  shells int not null check (shells >= 0),
  released_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index creature_releases_player_time_idx
  on public.creature_releases (player_id, released_at);

alter table public.creature_releases enable row level security;

revoke all on table public.creature_releases from public, anon, authenticated;
grant all on table public.creature_releases to service_role;

create function public.release_creature(
  p_user_id uuid,
  p_creature_id uuid,
  p_biome text,
  p_now timestamptz,
  p_daily_cap int,
  p_shells int,
  p_gain int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_creature public.creatures;
  v_day_start timestamptz;
  v_retry_at timestamptz;
  v_today int;
  v_same int;
  v_hour timestamptz;
  v_pulse public.world_pulses;
  v_abundance jsonb;
  v_row jsonb;
  v_prev int;
  v_next int;
  v_shells int;
  v_paid int;
  v_gain int;
  v_counts boolean;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  if p_biome is null or p_biome not in
    ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands') then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  select * into v_creature
    from public.creatures
   where id = p_creature_id and owner_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  if v_creature.is_starter then
    return jsonb_build_object('outcome', 'starter_protected');
  end if;

  if exists (select 1 from public.den_guards where creature_id = p_creature_id) then
    return jsonb_build_object('outcome', 'creature_posted');
  end if;

  -- Never the last of a species: the player keeps at least one of everything.
  select count(*)::int into v_same
    from public.creatures
   where owner_id = p_user_id and species_id = v_creature.species_id;
  if v_same < 2 then
    return jsonb_build_object('outcome', 'last_of_species');
  end if;

  v_day_start := date_trunc('day', p_now at time zone 'UTC') at time zone 'UTC';
  v_retry_at := v_day_start + interval '1 day';
  select count(*)::int into v_today
    from public.creature_releases
   where player_id = p_user_id and released_at >= v_day_start;
  if v_today >= greatest(0, p_daily_cap) then
    return jsonb_build_object('outcome', 'release_cap', 'retry_at', v_retry_at);
  end if;

  -- Shells only for a creature that has been with the player for a day: a
  -- release is an outlet for a duplicate, never a catch-and-release farm
  -- (ADR-0167 review). A younger creature still goes back to the wild, unpaid.
  if v_creature.created_at > p_now - interval '24 hours' then
    v_paid := 0;
  else
    v_paid := greatest(0, p_shells);
  end if;

  -- One counted abundance raise per player per biome per pulse hour: the
  -- shared world must not be pushable by one account (ADR-0167 review).
  v_hour := to_timestamp(floor(extract(epoch from p_now) / 3600)::bigint * 3600);
  v_counts := not exists (
    select 1
      from public.creature_releases
     where player_id = p_user_id
       and biome = p_biome
       and released_at >= v_hour
       and released_at < v_hour + interval '1 hour'
  );
  v_gain := case when v_counts then greatest(0, p_gain) else 0 end;

  delete from public.creatures where id = p_creature_id;

  insert into public.creature_releases (
    player_id, creature_id, species_id, biome, shells, released_at
  )
  values (
    p_user_id, p_creature_id, v_creature.species_id, p_biome,
    v_paid, p_now
  );

  v_shells := v_profile.shells + v_paid;
  update public.profiles set shells = v_shells where id = p_user_id;

  -- Raise the species' abundance in the current hour's pulse (the input of the
  -- next abundance_tick). Without a pulse for the hour the release still counts.
  select * into v_pulse from public.world_pulses where hour = v_hour for update;
  if not found then
    return jsonb_build_object(
      'outcome', 'released',
      'species_id', v_creature.species_id,
      'biome', p_biome,
      'shells_awarded', v_paid,
      'shells', v_shells,
      'abundance_before', null,
      'abundance_after', null
    );
  end if;
  v_abundance := coalesce(v_pulse.state -> 'abundance', '{}'::jsonb);
  v_row := coalesce(v_abundance -> p_biome, '{}'::jsonb);
  v_prev := coalesce((v_row ->> v_creature.species_id)::int, 1000);
  v_next := least(2000, greatest(100, v_prev + v_gain));
  v_row := v_row || jsonb_build_object(v_creature.species_id, v_next);
  v_abundance := v_abundance || jsonb_build_object(p_biome, v_row);
  update public.world_pulses
     set state = v_pulse.state || jsonb_build_object('abundance', v_abundance)
   where hour = v_hour;

  return jsonb_build_object(
    'outcome', 'released',
    'species_id', v_creature.species_id,
    'biome', p_biome,
    'shells_awarded', v_paid,
    'shells', v_shells,
    'abundance_before', v_prev,
    'abundance_after', v_next
  );
end;
$$;

revoke execute on function public.release_creature(
  uuid, uuid, text, timestamptz, int, int, int
) from public, anon, authenticated;
grant execute on function public.release_creature(
  uuid, uuid, text, timestamptz, int, int, int
) to service_role;
