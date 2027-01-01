-- Guaranteed first wild creature (onboarding v2 O3, ADR-0127,
-- docs/design/onboarding-v2.md §6.2 step 5).
--
-- A new player's first wild creature is guaranteed: once they have hatched,
-- the Worker fills an empty hour on a verified site with an easy creature of
-- that site's biome and the catch always succeeds. It happens once per
-- account, and the database, not the device, decides whether it is still owed:
--
--   profiles.first_catch_at   when the account made its first wild catch
--                             (guaranteed or not); set once, never changed.
--
-- attempt_catch gains a trailing p_first_wild boolean default false (the
-- 0012/0014/0021 pattern). With p_first_wild it re-checks under the profile
-- row lock that the player has hatched and has never caught a wild creature,
-- answers 'first_wild_claimed' otherwise (nothing spent, nothing recorded),
-- and records the attempt as a catch whatever p_caught says. Every other
-- check (one try per spawn, daily cap, roster cap, energy) is unchanged and
-- still applies. Any successful catch stamps first_catch_at, so the guarantee
-- ends with the first creature however it was caught.
--
-- Existing accounts that already caught something are backfilled from
-- player_dex, so only accounts with no wild catch yet are owed one. No site,
-- den key, domain or URL is stored here (ADR-0043): one timestamp per account.

alter table public.profiles
  add column first_catch_at timestamptz null;

update public.profiles p
   set first_catch_at = d.first_caught_at
  from (
    select player_id, min(coalesce(first_caught_at, first_seen_at)) as first_caught_at
      from public.player_dex
     where times_caught > 0
     group by player_id
  ) d
 where d.player_id = p.id
   and p.first_catch_at is null;

-- Set once: the guarantee can never be handed out again by clearing it.
create function public.profiles_guard_first_catch()
returns trigger
language plpgsql
as $$
begin
  if old.first_catch_at is not null and new.first_catch_at is distinct from old.first_catch_at then
    raise exception 'first_catch_at cannot be changed once set'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger profiles_guard_first_catch
before update of first_catch_at on public.profiles
for each row execute function public.profiles_guard_first_catch();

-- attempt_catch: same as 0021 with a trailing p_first_wild default false.
drop function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb, boolean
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
  p_genome jsonb default null,
  p_training jsonb default null,
  p_blighted boolean default false,
  p_first_wild boolean default false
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
  v_xp int;
  v_caught boolean;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  -- The guarantee is the database's call: hatched, and no wild catch ever.
  -- The profile lock serialises two first catches sent at once.
  if coalesce(p_first_wild, false) and (
    v_profile.hatched_at is null
    or v_profile.first_catch_at is not null
    or exists (
      select 1 from public.player_dex where player_id = p_user_id and times_caught > 0
    )
  ) then
    return jsonb_build_object('outcome', 'first_wild_claimed');
  end if;
  v_caught := p_caught or coalesce(p_first_wild, false);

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

  if v_caught then
    v_xp := least(greatest(coalesce((p_training ->> 'xp')::int, 0), 0), 59206);
    insert into public.creatures (
      owner_id, species_id, stats, care, is_starter, genome, genes, temperament, xp, blighted_at
    )
    values (
      p_user_id, p_species_id, p_stats, 0, false, p_genome,
      p_training ->> 'genes', p_training ->> 'temperament', v_xp,
      case when p_blighted then p_now else null end
    )
    returning * into v_creature;

    update public.profiles
       set first_catch_at = p_now
     where id = p_user_id
       and first_catch_at is null;
  end if;

  insert into public.encounter_attempts (
    player_id, den_key, slot_start, species_id, rarity, caught, creature_id, attempted_at
  )
  values (
    p_user_id, p_den_key, p_slot_start, p_species_id, p_rarity, v_caught,
    case when v_caught then v_creature.id else null end, p_now
  );

  insert into public.player_dex (
    player_id, species_id, times_seen, first_seen_at, times_caught, first_caught_at
  )
  values (
    p_user_id, p_species_id, 1, p_now,
    case when v_caught then 1 else 0 end,
    case when v_caught then p_now else null end
  )
  on conflict (player_id, species_id) do update
    set times_seen = public.player_dex.times_seen + 1,
        times_caught = public.player_dex.times_caught + excluded.times_caught,
        first_caught_at = coalesce(public.player_dex.first_caught_at, excluded.first_caught_at);

  return jsonb_build_object(
    'outcome', case when v_caught then 'caught' else 'escaped' end,
    'creature', case when v_caught then to_jsonb(v_creature) else null end,
    'first_wild', coalesce(p_first_wild, false),
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;
revoke execute on function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb, boolean, boolean
) from public, anon, authenticated;
grant execute on function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb, boolean, boolean
) to service_role;
