-- Wildweb world boss v1, the Titan Hunt core (ADR-0573, docs/design/titans.md
-- act 2; ported from the unmerged feat/world-boss ADR-0283, renumbered from
-- 0124: Hark's numbering ruling claims 0140 VEX, 0141 ORI, 0142 JOLT,
-- 0143 for this boss v1).
-- One boss rises in a biome for the last day of every Blight week. Its
-- identity is a pure function of the week (shared/src/world-boss.ts);
-- Postgres stores the boss the Worker opened and the strike ledger, and owns
-- the one transaction that applies a strike to the shared HP pool. This
-- migration adds:
--   * world_bosses: one row per Blight week (identity, shared HP, window);
--   * world_boss_strikes: the ledger, one row per (player, requestId), so a
--     retried request answers the same strike and never chips twice;
--   * world_boss_ensure(): opens the week's boss, first caller wins;
--   * world_boss_strike_apply(): checks the window and HP, the 3 s interval,
--     the 6-a-day Titan action cap and energy, subtracts the damage, writes
--     KO-only recovery (status 'ko' until ko_until; a creature is never
--     deleted or taken), and on the fall pays each striker once on their
--     own action tier (T1 1+, T2 4+, T3 10+ actions; accounts under 3 days
--     earn T1 only) in existing economies only (Blightshards, Shells, a full
--     energy bar), hard-capped per player at the T3 chest.
-- No site domain or URL is stored anywhere here (ADR-0043).
-- Deploy order: apply 0143 before the Worker that ships ADR-0573.
-- Idempotent: safe to paste twice.

create table if not exists public.world_bosses (
  week int primary key check (week >= 0),
  biome text not null,
  species_id text not null,
  name text not null,
  max_hp int not null check (max_hp > 0),
  hp int not null check (hp >= 0 and hp <= max_hp),
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  defeated_at timestamptz,
  created_at timestamptz not null,
  check (closes_at > opens_at)
);

alter table public.world_bosses enable row level security;
revoke all on table public.world_bosses from public, anon, authenticated;
grant all on table public.world_bosses to service_role;

create table if not exists public.world_boss_strikes (
  id bigserial primary key,
  player_id uuid not null references public.profiles (id) on delete cascade,
  request_id text not null check (request_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  week int not null references public.world_bosses (week) on delete cascade,
  damage int not null check (damage >= 0),
  seed text not null,
  input jsonb not null,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null,
  unique (player_id, request_id)
);

create index if not exists world_boss_strikes_week_idx
  on public.world_boss_strikes (week, player_id);

alter table public.world_boss_strikes enable row level security;
revoke all on table public.world_boss_strikes from public, anon, authenticated;
grant all on table public.world_boss_strikes to service_role;

-- Opens the week's boss from the Worker's shared model. Idempotent: the first
-- caller writes the row and every later call answers the stored boss, so the
-- week's HP is one pool shared by every player.
create or replace function public.world_boss_ensure(
  p_week int,
  p_biome text,
  p_species_id text,
  p_name text,
  p_max_hp int,
  p_opens_at timestamptz,
  p_closes_at timestamptz,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_boss public.world_bosses;
begin
  if p_week is null or p_week < 0 then
    raise exception 'world boss week must be zero or more';
  end if;
  if p_max_hp is null or p_max_hp <= 0 then
    raise exception 'world boss max hp must be positive';
  end if;
  insert into public.world_bosses
    (week, biome, species_id, name, max_hp, hp, opens_at, closes_at, created_at)
  values
    (p_week, p_biome, p_species_id, p_name, p_max_hp, p_max_hp, p_opens_at, p_closes_at,
     coalesce(p_now, now()))
  on conflict (week) do nothing;
  select * into v_boss from public.world_bosses where week = p_week;
  return jsonb_build_object(
    'week', v_boss.week,
    'biome', v_boss.biome,
    'species_id', v_boss.species_id,
    'name', v_boss.name,
    'hp', v_boss.hp,
    'max_hp', v_boss.max_hp,
    'opens_at', v_boss.opens_at,
    'closes_at', v_boss.closes_at,
    'defeated_at', v_boss.defeated_at
  );
end;
$$;

create or replace function public.world_boss_strike_apply(
  p_user_id uuid,
  p_week int,
  p_request_id text,
  p_damage int,
  p_seed text,
  p_input jsonb,
  p_cost int,
  p_now timestamptz,
  p_interval_ms int,
  p_daily_cap int,
  p_knocked_out uuid[],
  p_ko_until timestamptz,
  p_rewards jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_boss public.world_bosses;
  v_strike public.world_boss_strikes;
  v_strike_id bigint;
  v_energy jsonb;
  v_before int := 0;
  v_damage int := 0;
  v_rewarded int := 0;
  v_count int := 0;
  v_last timestamptz;
  v_profile public.profiles;
  v_your_damage int := 0;
  v_your_actions int := 0;
  v_tier int := 0;
  v_reward jsonb := null;
  -- Tier rules and chests come from the Worker's shared model; every amount
  -- is clamped here to the hard per-player cap (the T3 chest in
  -- shared/src/world-boss.ts: 120 Blightshards, 90 Shells) so no caller bug
  -- can pay more than one boss is worth to one player.
  v_tier2_actions int := greatest(coalesce((p_rewards ->> 'tier2Actions')::int, 4), 1);
  v_tier3_actions int := greatest(coalesce((p_rewards ->> 'tier3Actions')::int, 10), v_tier2_actions);
  v_new_days int := greatest(coalesce((p_rewards ->> 'newAccountDays')::int, 3), 0);
  v_shards int[] := array[
    least(greatest(coalesce((p_rewards -> 'tiers' -> 0 ->> 'blightshards')::int, 0), 0), 120),
    least(greatest(coalesce((p_rewards -> 'tiers' -> 1 ->> 'blightshards')::int, 0), 0), 120),
    least(greatest(coalesce((p_rewards -> 'tiers' -> 2 ->> 'blightshards')::int, 0), 0), 120)
  ];
  v_shells int[] := array[
    least(greatest(coalesce((p_rewards -> 'tiers' -> 0 ->> 'shells')::int, 0), 0), 90),
    least(greatest(coalesce((p_rewards -> 'tiers' -> 1 ->> 'shells')::int, 0), 0), 90),
    least(greatest(coalesce((p_rewards -> 'tiers' -> 2 ->> 'shells')::int, 0), 0), 90)
  ];
  -- The Titan action cap is 6 a day for every account (titans.md 3.3).
  v_daily_cap int := least(greatest(coalesce(p_daily_cap, 6), 1), 6);
  v_ko_until timestamptz;
  v_result jsonb;
begin
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_request_id is null or p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'world boss strike request id must be 8-64 letters, digits, - or _';
  end if;

  -- Idempotent: a retry answers the stored strike and never touches the boss,
  -- the energy bar, the KO timers or the rewards again.
  select * into v_strike
    from public.world_boss_strikes
   where player_id = p_user_id and request_id = p_request_id;
  if found then
    return jsonb_build_object(
      'outcome', 'duplicate',
      'stored', jsonb_build_object(
        'week', v_strike.week,
        'seed', v_strike.seed,
        'input', v_strike.input,
        'result', v_strike.result
      )
    );
  end if;

  select * into v_boss from public.world_bosses where week = p_week for update;
  if not found then
    return jsonb_build_object('outcome', 'boss_missing');
  end if;
  if p_now < v_boss.opens_at then
    return jsonb_build_object('outcome', 'boss_closed');
  end if;
  if p_now >= v_boss.closes_at or v_boss.defeated_at is not null then
    return jsonb_build_object('outcome', 'boss_gone');
  end if;
  v_before := v_boss.hp;

  select max(created_at) into v_last
    from public.world_boss_strikes
   where player_id = p_user_id and week = p_week;
  if v_last is not null
     and v_last > p_now - make_interval(secs => (p_interval_ms / 1000.0)::double precision) then
    return jsonb_build_object(
      'outcome', 'throttled',
      'retry_at', v_last + make_interval(secs => (p_interval_ms / 1000.0)::double precision)
    );
  end if;
  select count(*)::int into v_count
    from public.world_boss_strikes
   where player_id = p_user_id
     and week = p_week
     and created_at >= date_trunc('day', p_now, 'UTC')
     and created_at < date_trunc('day', p_now, 'UTC') + interval '1 day';
  if v_count >= v_daily_cap then
    return jsonb_build_object('outcome', 'daily_cap');
  end if;

  v_energy := public.apply_energy_cost(p_user_id, greatest(coalesce(p_cost, 0), 0), p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  v_damage := least(greatest(coalesce(p_damage, 0), 0), v_boss.hp);
  update public.world_bosses
     set hp = hp - v_damage,
         defeated_at = case when hp - v_damage = 0 then p_now else null end
   where week = p_week
   returning * into v_boss;

  insert into public.world_boss_strikes
    (player_id, request_id, week, damage, seed, input, created_at)
  values
    (p_user_id, p_request_id, p_week, v_damage, p_seed, p_input, p_now)
  returning id into v_strike_id;

  -- KO-only: the striker's own knocked-out creatures rest at home until
  -- ko_until (8 h from the shared model; clamped to a day here). Nothing is
  -- deleted, taken or made permanent, and a posted guard is never unposted.
  v_ko_until := case
    when p_ko_until is null or p_ko_until <= p_now then p_now + interval '8 hours'
    when p_ko_until > p_now + interval '24 hours' then p_now + interval '24 hours'
    else p_ko_until
  end;
  if p_knocked_out is not null and cardinality(p_knocked_out) > 0 then
    update public.creatures
       set status = 'ko', ko_until = v_ko_until
     where owner_id = p_user_id
       and id = any (p_knocked_out)
       and status = 'home';
  end if;

  -- The boss fell: each striker is paid once, on their own actions. The
  -- defeated_at transition under the boss row lock is the once-only gate;
  -- later strikes answer boss_gone and retries answer the stored strike.
  if v_boss.defeated_at is not null then
    with per_player as (
      select s.player_id, count(*)::int as actions
        from public.world_boss_strikes s
       where s.week = p_week
       group by s.player_id
    ),
    tiered as (
      select pp.player_id,
             case
               when p.created_at > p_now - make_interval(days => v_new_days) then 1
               when pp.actions >= v_tier3_actions then 3
               when pp.actions >= v_tier2_actions then 2
               else 1
             end as tier
        from per_player pp
        join public.profiles p on p.id = pp.player_id
    )
    update public.profiles p
       set shells = p.shells + v_shells[t.tier],
           energy = 12,
           energy_updated_at = p_now,
           materials = jsonb_set(
             coalesce(p.materials, '{}'::jsonb),
             '{blightshard}',
             to_jsonb(least(1000, coalesce((p.materials ->> 'blightshard')::int, 0)
               + v_shards[t.tier]))
           )
      from tiered t
     where p.id = t.player_id;
    select count(*)::int into v_rewarded
      from (select distinct player_id from public.world_boss_strikes where week = p_week) w;
  end if;

  select coalesce(sum(damage), 0)::int, count(*)::int
    into v_your_damage, v_your_actions
    from public.world_boss_strikes
   where player_id = p_user_id and week = p_week;
  select * into v_profile from public.profiles where id = p_user_id;
  v_tier := case
    when v_your_actions = 0 then 0
    when v_profile.created_at > p_now - make_interval(days => v_new_days) then 1
    when v_your_actions >= v_tier3_actions then 3
    when v_your_actions >= v_tier2_actions then 2
    else 1
  end;
  if v_boss.defeated_at is not null and v_tier > 0 then
    v_reward := jsonb_build_object(
      'blightshards', v_shards[v_tier],
      'shells', v_shells[v_tier]
    );
  end if;

  v_result := jsonb_build_object(
    'outcome', 'struck',
    'week', v_boss.week,
    'biome', v_boss.biome,
    'species_id', v_boss.species_id,
    'name', v_boss.name,
    'hp', v_boss.hp,
    'max_hp', v_boss.max_hp,
    'damage', v_damage,
    'hp_before', v_before,
    'defeated', v_boss.defeated_at is not null,
    'defeated_at', v_boss.defeated_at,
    'rewarded', v_rewarded,
    'your_damage', v_your_damage,
    'your_actions', v_your_actions,
    'tier', v_tier,
    'reward', v_reward,
    'energy', v_profile.energy,
    'energy_updated_at', v_profile.energy_updated_at
  );

  update public.world_boss_strikes set result = v_result where id = v_strike_id;

  return v_result;
end;
$$;

revoke execute on function public.world_boss_ensure(
  int, text, text, text, int, timestamptz, timestamptz, timestamptz
) from public, anon, authenticated;
revoke execute on function public.world_boss_strike_apply(
  uuid, int, text, int, text, jsonb, int, timestamptz, int, int, uuid[], timestamptz, jsonb
) from public, anon, authenticated;

grant execute on function public.world_boss_ensure(
  int, text, text, text, int, timestamptz, timestamptz, timestamptz
) to service_role;
grant execute on function public.world_boss_strike_apply(
  uuid, int, text, int, text, jsonb, int, timestamptz, int, int, uuid[], timestamptz, jsonb
) to service_role;
