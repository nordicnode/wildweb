-- Wildweb live genomes (ADR-0038).
-- Creatures may carry a procedural genome (ADR-0033): the base id of every part,
-- palette, pattern, eyes, size and mutation flags, about 250 bytes of JSON.
-- The Worker computes it itself (wild spawns are a pure function of the hour's
-- World Pulse, the den key and the slot) and checks it with the shared
-- validator before it reaches this table; the client never sends a genome.
-- Founder creatures (starters, eggs and catches before this migration) keep
-- genome = null and their hand-made look. Nothing is deleted or rewritten.

alter table public.creatures
  add column genome jsonb;

-- A coarse database-side guard behind the Worker's full validation: an object
-- of genome version 1, small, whose body is the creature's species (species
-- identity is the body's base, ADR-0038).
alter table public.creatures
  add constraint creatures_genome_shape check (
    genome is null
    or (
      jsonb_typeof(genome) = 'object'
      and genome ->> 'v' = '1'
      and jsonb_typeof(genome -> 'body') = 'string'
      and genome ->> 'body' = species_id
      and octet_length(genome::text) <= 1024
    )
  );

-- attempt_catch gains p_genome (default null, so a Worker deployed before this
-- migration's callers still works). The rest of the function is unchanged from
-- 0006: one attempt per spawn, daily cap, roster cap, energy, then the insert.
drop function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int
);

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
  p_roster_cap int,
  p_genome jsonb default null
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
    insert into public.creatures (owner_id, species_id, stats, care, is_starter, genome)
    values (p_user_id, p_species_id, p_stats, 0, false, p_genome)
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
  -- The dex is keyed by species, which is the genome's body base (ADR-0038).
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

revoke execute on function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb
) from public, anon, authenticated;
grant execute on function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb
) to service_role;

-- Breeding hook (ADR-0038, not built yet): a later migration adds
-- breed_creatures(p_user_id, p_parent_a, p_parent_b, p_child_genome, ...) that
-- inserts an egg/creature with a genome the Worker computed with shared
-- `breed()` from the two stored parent genomes (founders via founderGenome).
