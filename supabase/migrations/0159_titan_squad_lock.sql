-- Titan squad lock (ADR-0707, task #214): POST /world-boss/strike checked
-- ko/posted from listCreatures in the Worker, then world_boss_strike_apply
-- (0154) never locked or re-checked the squad -- it only KO'd rows still
-- status='home'. A guard post or den challenge landing between the read
-- and the apply let a posted or freshly KO'd creature fight the Titan,
-- and a posted one took no KO.
--
-- world_boss_strike_apply is recreated from 0154 (ADR-0705 scroll + 0153
-- chest deltas carried) with one addition: p_squad uuid[] (default null,
-- so an old Worker keeps calling it) names the striking squad; the
-- function locks those creature rows FOR UPDATE in id order and refuses
-- creature_not_found / creature_posted / creature_ko before spending
-- energy. KO mirrors shared koStateAt (ko_until past = recovered).
--
-- Deploy order: apply 0159 after 0154 (and after 0153/0158 in file order)
-- and before the Worker that sends p_squad. Idempotent: safe to paste
-- twice (create-or-replace; no table changes, no new RLS surface --
-- security definer, search_path pinned, service_role only). Migration
-- 0159 claimed in the room ledger for KAI (HAL seq 1315).

drop function if exists public.world_boss_strike_apply(
  uuid, int, text, int, text, jsonb, int, timestamptz, int, int, uuid[],
  timestamptz, jsonb
);
drop function if exists public.world_boss_strike_apply(
  uuid, int, text, int, text, jsonb, int, timestamptz, int, int, uuid[],
  timestamptz, jsonb, uuid[]
);

create function public.world_boss_strike_apply(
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
  p_rewards jsonb,
  p_squad uuid[] default null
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
  -- shared/src/world-boss.ts, ADR-0704: 20 Blightshards, 90 Shells, one egg
  -- at T3 only) so no caller bug can pay more than one boss is worth to one
  -- player. Blightshards are a 1-per-cleanse trickle whose only sink is the
  -- 1-shard purifier; the old cap minted 120 purifiers a week.
  v_tier2_actions int := greatest(coalesce((p_rewards ->> 'tier2Actions')::int, 4), 1);
  v_tier3_actions int := greatest(coalesce((p_rewards ->> 'tier3Actions')::int, 10), v_tier2_actions);
  v_new_days int := greatest(coalesce((p_rewards ->> 'newAccountDays')::int, 3), 0);
  v_shards int[] := array[
    least(greatest(coalesce((p_rewards -> 'tiers' -> 0 ->> 'blightshards')::int, 0), 0), 20),
    least(greatest(coalesce((p_rewards -> 'tiers' -> 1 ->> 'blightshards')::int, 0), 0), 20),
    least(greatest(coalesce((p_rewards -> 'tiers' -> 2 ->> 'blightshards')::int, 0), 0), 20)
  ];
  v_shells int[] := array[
    least(greatest(coalesce((p_rewards -> 'tiers' -> 0 ->> 'shells')::int, 0), 0), 90),
    least(greatest(coalesce((p_rewards -> 'tiers' -> 1 ->> 'shells')::int, 0), 0), 90),
    least(greatest(coalesce((p_rewards -> 'tiers' -> 2 ->> 'shells')::int, 0), 0), 90)
  ];
  -- The egg is T3-only whatever the payload says (ADR-0704): a caller bug
  -- setting egg on T1/T2 pays no egg.
  v_eggs boolean[] := array[
    false,
    false,
    coalesce((p_rewards -> 'tiers' -> 2 ->> 'egg')::boolean, false)
  ];
  -- The Titan action cap is 6 a day for every account (titans.md 3.3).
  v_daily_cap int := least(greatest(coalesce(p_daily_cap, 6), 1), 6);
  v_ko_until timestamptz;
  v_result jsonb;
  -- --- scroll sources (ADR-0705) --- the T3 chest pays one scroll when the
  -- Worker marks tier 3 scroll:"any" (shared worldBossRewards(3)).
  v_scroll_any boolean := coalesce((p_rewards -> 'tiers' -> 2 ->> 'scroll') = 'any', false);
  v_scroll_player uuid;
  v_your_scroll jsonb := null;
  -- --- squad lock (ADR-0707, task #214) ---
  v_squad_count int := 0;
  v_squad_posted boolean := false;
  v_squad_ko boolean := false;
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

  -- Squad lock (ADR-0707, task #214): the Worker checked ko/posted from a
  -- read before simulating the bout; a guard post or den challenge landing
  -- between that read and this apply must not let a posted or freshly KO'd
  -- creature fight the Titan (a posted one also took no KO). Lock the squad
  -- rows in id order (deadlock-free against challenge's squad lock) and
  -- refuse before any energy is spent. An old Worker sends no p_squad and
  -- keeps the pre-0159 behaviour; deploy 0159 before the Worker that sends
  -- it. KO mirrors koStateAt: status 'ko' with ko_until past is recovered.
  if p_squad is not null and cardinality(p_squad) > 0 then
    select count(*)::int,
           coalesce(bool_or(c.status = 'posted'), false),
           coalesce(bool_or(c.status = 'ko' and c.ko_until is not null and c.ko_until > p_now), false)
      into v_squad_count, v_squad_posted, v_squad_ko
      from (
        select status, ko_until
          from public.creatures
         where owner_id = p_user_id
           and id = any (p_squad)
         order by id
           for update
      ) c;
    if v_squad_count <> (select count(distinct s) from unnest(p_squad) s) then
      return jsonb_build_object('outcome', 'creature_not_found');
    end if;
    if v_squad_posted then
      return jsonb_build_object('outcome', 'creature_posted');
    end if;
    if v_squad_ko then
      return jsonb_build_object('outcome', 'creature_ko');
    end if;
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
           -- No 1,000 materials cap on this payout: a full bag must not
           -- silently eat the reward. The bag may sit over the cap until
           -- it is spent down; the T3 chest still bounds the amount.
           materials = jsonb_set(
             coalesce(p.materials, '{}'::jsonb),
             '{blightshard}',
             to_jsonb(coalesce((p.materials ->> 'blightshard')::int, 0)
               + v_shards[t.tier])
           )
      from tiered t
     where p.id = t.player_id;
    select count(*)::int into v_rewarded
      from (select distinct player_id from public.world_boss_strikes where week = p_week) w;
    -- T3 egg (ADR-0704): one egg of the boss's species per T3 striker, in
    -- the same once-only fall transition. The domain is a synthetic boss
    -- key, never a site (ADR-0043), like the Heart's 'blight:heart:<id>'.
    if v_eggs[3] then
      insert into public.eggs (owner_id, species_id, domain, found_at)
      select t.player_id, v_boss.species_id, 'world-boss:' || p_week, p_now
        from (
          select pp.player_id,
                 case
                   when p.created_at > p_now - make_interval(days => v_new_days) then 1
                   when pp.actions >= v_tier3_actions then 3
                   when pp.actions >= v_tier2_actions then 2
                   else 1
                 end as tier
            from (
              select s.player_id, count(*)::int as actions
                from public.world_boss_strikes s
               where s.week = p_week
               group by s.player_id
            ) pp
            join public.profiles p on p.id = pp.player_id
        ) t
       where t.tier = 3
       order by t.player_id;
    end if;
    -- --- scroll sources (ADR-0705) begin --- one scroll per T3 striker,
    -- deterministic per (week, player), owned ids re-rolled, 20 Shells when
    -- the shelf holds all 80. Inside the defeated_at once-only gate above,
    -- so a retry can never pay a second scroll. This recreation is based on
    -- 0153 (ADR-0704 chest: 6/12/20 shards, Shells 40/65/90, T3 egg above)
    -- and carries both deltas; never reopen the 120-shard clamp.
    if v_scroll_any then
      for v_scroll_player in
        select pp.player_id
          from (select s.player_id, count(*)::int as actions
                  from public.world_boss_strikes s
                 where s.week = p_week
                 group by s.player_id) pp
          join public.profiles p on p.id = pp.player_id
         where pp.actions >= v_tier3_actions
           and p.created_at <= p_now - make_interval(days => v_new_days)
      loop
        if v_scroll_player = p_user_id then
          v_your_scroll := public.grant_scroll_reward_any(
            v_scroll_player, 'titan:' || p_week || ':' || v_scroll_player);
        else
          perform public.grant_scroll_reward_any(
            v_scroll_player, 'titan:' || p_week || ':' || v_scroll_player);
        end if;
      end loop;
    end if;
    -- --- scroll sources (ADR-0705) end ---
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
      'shells', v_shells[v_tier],
      'egg', v_eggs[v_tier],
      'scroll', v_your_scroll -> 'scroll',
      'scroll_shells', coalesce((v_your_scroll ->> 'scroll_shells')::int, 0)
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


revoke execute on function public.world_boss_strike_apply(
  uuid, int, text, int, text, jsonb, int, timestamptz, int, int, uuid[],
  timestamptz, jsonb, uuid[]
) from public, anon, authenticated;
grant execute on function public.world_boss_strike_apply(
  uuid, int, text, int, text, jsonb, int, timestamptz, int, int, uuid[],
  timestamptz, jsonb, uuid[]
) to service_role;
