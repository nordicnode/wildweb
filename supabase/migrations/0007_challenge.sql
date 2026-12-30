-- Wildweb M4-1 challenges: battles, KO and den flips (ADR-0031).
-- The battle itself runs in the Worker (shared/src/battle.ts, ADR-0022) with a
-- server-generated seed. Postgres owns everything else, in one transaction per
-- challenge: validation, energy, KO, guards returning home, the flip and the
-- battle record. Two RPCs, the ADR-0016 pattern:
--   challenge_prepare  validates and returns the combatants (no energy spent);
--   challenge_apply    locks, re-validates, checks the den did not change since
--                      prepare (else 'stale', the Worker re-runs once), and
--                      applies the Worker's battle result.
-- Creatures are never deleted or given to another player (rule 1): losers get
-- status 'ko' with ko_until = now + 8h, and a KO whose time has passed reads as
-- healthy everywhere (computed on read, no cron).

-- When a den last changed hands; a den that just flipped cannot be challenged
-- for the cooldown (10 minutes, passed in by the Worker from shared CHALLENGE).
alter table public.dens
  add column flipped_at timestamptz;

-- creatures.ko_until already exists (0001). A KO always carries its end time,
-- so it can never be stuck; existing rows never set 'ko' before this migration.
alter table public.creatures
  add constraint creatures_ko_until_set check (status <> 'ko' or ko_until is not null);

create index creatures_ko_until_idx on public.creatures (ko_until) where status = 'ko';

-- One short row per challenge: who, which den, who won, plus the seed and the
-- combatant snapshot (stats, post freshness) that replay the battle exactly
-- with simulateBattle. About 0.5-1 KB per row; pruned after 28 days by the
-- hourly cron (battle_cleanup). den_domain is a den key (curated domain or
-- wilds key) stored as text, not a foreign key: wild dens can be pruned.
create table public.battles (
  id uuid primary key default gen_random_uuid(),
  attacker_id uuid not null references public.profiles (id) on delete cascade,
  attacker_tribe text not null references public.tribes (id),
  defender_tribe text not null references public.tribes (id),
  den_domain text not null check (char_length(den_domain) between 1 and 256),
  winner text not null check (winner in ('attacker', 'defender')),
  flipped boolean not null default false,
  request_id text not null check (request_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  seed text not null check (char_length(seed) between 1 and 128),
  input jsonb not null check (jsonb_typeof(input) = 'object'),
  knocked_out uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  -- Idempotency: the same attempt (request id) can only ever resolve once.
  unique (attacker_id, request_id),
  check (attacker_tribe <> defender_tribe),
  check (not flipped or winner = 'attacker')
);

create index battles_attacker_created_idx on public.battles (attacker_id, created_at desc);
create index battles_den_created_idx on public.battles (den_domain, created_at desc);
create index battles_created_idx on public.battles (created_at);

alter table public.battles enable row level security;
revoke all on table public.battles from public, anon, authenticated;
grant all on table public.battles to service_role;

-- Shared validation for prepare and apply. Reads only; apply calls it after
-- taking its locks. Returns {outcome: 'ok', den, attacker_tribe, attackers,
-- guards} or a refusal outcome. Defenders are the den's active guards (posted
-- under 72h ago) whose player belongs to the owning tribe.
create function public.challenge_check(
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
             'creature_id', g.creature_id,
             'player_id', g.player_id,
             'species_id', c.species_id,
             'stats', c.stats,
             'posted_at', g.posted_at
           ) order by g.posted_at, g.creature_id
         ), '[]'::jsonb)
    into v_guards
    from public.den_guards g
    join public.creatures c on c.id = g.creature_id
    join public.profiles p on p.id = g.player_id
   where g.den_domain = p_den_domain
     and g.posted_at > p_now - interval '72 hours'
     and p.tribe_id = v_den.owner_tribe;

  return jsonb_build_object(
    'outcome', 'ok',
    'den', to_jsonb(v_den),
    'attacker_tribe', v_profile.tribe_id,
    'attackers', v_attackers,
    'guards', v_guards
  );
end;
$$;

-- An earlier attempt with the same request id, if any.
create function public.challenge_existing(p_user_id uuid, p_request_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('outcome', 'duplicate', 'battle', to_jsonb(b))
    from public.battles b
   where b.attacker_id = p_user_id
     and b.request_id = p_request_id;
$$;

create function public.challenge_prepare(
  p_user_id uuid,
  p_den_domain text,
  p_creature_ids uuid[],
  p_request_id text,
  p_now timestamptz,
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
begin
  v_existing := public.challenge_existing(p_user_id, p_request_id);
  if v_existing is not null then
    return v_existing;
  end if;

  -- Expired posts (>72h) send their creature home first, like guard_den, so an
  -- old post neither blocks an attacker nor defends the den.
  perform public.expire_den_guards(p_now, p_user_id, null);
  perform public.expire_den_guards(p_now, null, p_den_domain);

  return public.challenge_check(
    p_user_id, p_den_domain, p_creature_ids, p_now,
    p_max_attackers, p_cooldown_s, p_min_interval_s
  );
end;
$$;

-- Applies a battle the Worker ran on the combatants challenge_prepare returned.
-- Lock order: attacker profile, then creatures by id, then the den row; guard_den
-- and decay_dens also take creature locks before the den lock.
create function public.challenge_apply(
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

  -- The den must be exactly as the Worker saw it when it ran the battle.
  select coalesce(jsonb_agg(jsonb_build_object(
           'creature_id', g ->> 'creature_id',
           'posted_at', (g ->> 'posted_at')::timestamptz
         ) order by g ->> 'creature_id'), '[]'::jsonb)
    into v_actual
    from jsonb_array_elements(v_check -> 'guards') as g;
  select coalesce(jsonb_agg(jsonb_build_object(
           'creature_id', g ->> 'creature_id',
           'posted_at', (g ->> 'posted_at')::timestamptz
         ) order by g ->> 'creature_id'), '[]'::jsonb)
    into v_expected
    from jsonb_array_elements(coalesce(p_expected_guards, '[]'::jsonb)) as g;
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
    v_flipped := true;
    update public.dens
       set owner_tribe = v_attacker_tribe, flipped_at = p_now, updated_at = p_now
     where domain = p_den_domain;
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

  insert into public.battles (
    attacker_id, attacker_tribe, defender_tribe, den_domain, winner, flipped,
    request_id, seed, input, knocked_out, created_at
  ) values (
    p_user_id, v_attacker_tribe, v_defender_tribe, p_den_domain, p_winner, v_flipped,
    p_request_id, p_seed, p_input, v_ko, p_now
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

-- Hourly: drop battle records older than the retention window (28 days).
create function public.battle_cleanup(p_before timestamptz)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted int;
begin
  delete from public.battles where created_at < p_before;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke execute on function public.challenge_check(uuid, text, uuid[], timestamptz, int, int, int)
  from public, anon, authenticated;
revoke execute on function public.challenge_existing(uuid, text)
  from public, anon, authenticated;
revoke execute on function public.challenge_prepare(uuid, text, uuid[], text, timestamptz, int, int, int)
  from public, anon, authenticated;
revoke execute on function public.challenge_apply(
  uuid, text, uuid[], text, timestamptz, text, jsonb, text, uuid[], text, jsonb, int, timestamptz,
  int, int, int
) from public, anon, authenticated;
revoke execute on function public.battle_cleanup(timestamptz)
  from public, anon, authenticated;

grant execute on function public.challenge_check(uuid, text, uuid[], timestamptz, int, int, int)
  to service_role;
grant execute on function public.challenge_existing(uuid, text) to service_role;
grant execute on function public.challenge_prepare(uuid, text, uuid[], text, timestamptz, int, int, int)
  to service_role;
grant execute on function public.challenge_apply(
  uuid, text, uuid[], text, timestamptz, text, jsonb, text, uuid[], text, jsonb, int, timestamptz,
  int, int, int
) to service_role;
grant execute on function public.battle_cleanup(timestamptz) to service_role;
