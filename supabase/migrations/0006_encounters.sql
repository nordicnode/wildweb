-- Wildweb M3-3 wild encounters, catching and the dex (ADR-0030).
-- The Worker recomputes the spawn from (player id, den key, UTC hour slot) with
-- shared/src/encounter.ts and rolls the catch from its secret seed; this RPC
-- enforces the rules that need the database atomically, under the profile row
-- lock: one attempt per spawn per player, a daily attempt cap, the roster cap and
-- the energy cost. Creatures are only ever added here, never deleted (rule 1).
-- The server only ever learns a den key when the player presses Catch.

create table public.encounter_attempts (
  player_id uuid not null references public.profiles (id) on delete cascade,
  den_key text not null check (
    den_key ~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{64}$'
    or den_key ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
  ),
  slot_start timestamptz not null,
  species_id text not null check (char_length(trim(species_id)) > 0),
  rarity text not null check (rarity in ('common', 'uncommon', 'rare')),
  caught boolean not null,
  creature_id uuid references public.creatures (id) on delete set null,
  attempted_at timestamptz not null default now(),
  primary key (player_id, den_key, slot_start)
);

create index encounter_attempts_player_time_idx
  on public.encounter_attempts (player_id, attempted_at);
create index encounter_attempts_attempted_at_idx
  on public.encounter_attempts (attempted_at);

-- One row per player per species: a few rows per player, forever.
create table public.player_dex (
  player_id uuid not null references public.profiles (id) on delete cascade,
  species_id text not null check (char_length(trim(species_id)) > 0),
  times_seen int not null default 0 check (times_seen >= 0),
  first_seen_at timestamptz not null,
  times_caught int not null default 0 check (times_caught >= 0),
  first_caught_at timestamptz,
  primary key (player_id, species_id)
);

alter table public.encounter_attempts enable row level security;
alter table public.player_dex enable row level security;

revoke all on table public.encounter_attempts, public.player_dex
  from public, anon, authenticated;
grant all on table public.encounter_attempts, public.player_dex
  to service_role;

create function public.attempt_catch(
  p_user_id uuid,
  p_den_key text,
  p_slot_start timestamptz,
  p_species_id text,
  p_rarity text,
  p_caught boolean,
  p_stats jsonb,
  p_cost int,
  p_now timestamptz,
  p_daily_cap int,
  p_roster_cap int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_energy jsonb;
  v_creature public.creatures;
  v_day_start timestamptz;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  if exists (
    select 1
      from public.encounter_attempts
     where player_id = p_user_id
       and den_key = p_den_key
       and slot_start = p_slot_start
  ) then
    return jsonb_build_object('outcome', 'already_attempted');
  end if;

  v_day_start := date_trunc('day', p_now at time zone 'UTC') at time zone 'UTC';
  if (
    select count(*)
      from public.encounter_attempts
     where player_id = p_user_id
       and attempted_at >= v_day_start
  ) >= p_daily_cap then
    return jsonb_build_object('outcome', 'daily_cap');
  end if;

  if (select count(*) from public.creatures where owner_id = p_user_id) >= p_roster_cap then
    return jsonb_build_object('outcome', 'roster_full');
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  if p_caught then
    insert into public.creatures (owner_id, species_id, stats, care, is_starter)
    values (p_user_id, p_species_id, p_stats, 0, false)
    returning * into v_creature;
  end if;

  insert into public.encounter_attempts (
    player_id, den_key, slot_start, species_id, rarity, caught, creature_id, attempted_at
  )
  values (
    p_user_id, p_den_key, p_slot_start, p_species_id, p_rarity, p_caught,
    case when p_caught then v_creature.id else null end, p_now
  );

  -- Seen is recorded when the player acts on an encounter, never on browsing.
  insert into public.player_dex (
    player_id, species_id, times_seen, first_seen_at, times_caught, first_caught_at
  )
  values (
    p_user_id, p_species_id, 1, p_now,
    case when p_caught then 1 else 0 end,
    case when p_caught then p_now else null end
  )
  on conflict (player_id, species_id) do update
    set times_seen = public.player_dex.times_seen + 1,
        times_caught = public.player_dex.times_caught + excluded.times_caught,
        first_caught_at = coalesce(public.player_dex.first_caught_at, excluded.first_caught_at);

  return jsonb_build_object(
    'outcome', case when p_caught then 'caught' else 'escaped' end,
    'creature', case when p_caught then to_jsonb(v_creature) else null end,
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

-- The player's dex: recorded sightings/catches merged with every species the
-- player owns (the starter and hatched eggs count as caught).
create function public.player_dex_list(p_user_id uuid)
returns table (
  species_id text,
  times_seen int,
  times_caught int,
  first_seen_at timestamptz,
  first_caught_at timestamptz,
  owned int
)
language sql
stable
security definer
set search_path = public
as $$
  with owned as (
    select c.species_id, count(*)::int as owned, min(c.created_at) as first_owned_at
      from public.creatures c
     where c.owner_id = p_user_id
     group by c.species_id
  )
  select coalesce(d.species_id, o.species_id) as species_id,
         coalesce(d.times_seen, 0) as times_seen,
         coalesce(d.times_caught, 0) as times_caught,
         coalesce(d.first_seen_at, o.first_owned_at) as first_seen_at,
         coalesce(d.first_caught_at, o.first_owned_at) as first_caught_at,
         coalesce(o.owned, 0) as owned
    from (select * from public.player_dex where player_id = p_user_id) d
    full join owned o on o.species_id = d.species_id
   order by 1;
$$;

-- Attempts only matter for the one-attempt rule and today's cap, so the hourly
-- cron deletes old rows; the dex keeps the lasting record.
create function public.encounter_attempts_cleanup(p_before timestamptz)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted int;
begin
  delete from public.encounter_attempts where attempted_at < p_before;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke execute on function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int
) from public, anon, authenticated;
revoke execute on function public.player_dex_list(uuid) from public, anon, authenticated;
revoke execute on function public.encounter_attempts_cleanup(timestamptz)
  from public, anon, authenticated;

grant execute on function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int
) to service_role;
grant execute on function public.player_dex_list(uuid) to service_role;
grant execute on function public.encounter_attempts_cleanup(timestamptz) to service_role;
