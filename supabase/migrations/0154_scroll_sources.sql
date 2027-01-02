-- Scroll sources (ADR-0705, task #165): the 80 technique scrolls
-- (data/scrolls.json, ADR-0195) finally have a source. profiles.scrolls was
-- always empty because grant_scroll (0068) had no caller and the teach route
-- (POST /creatures/teach) could only refuse scroll_missing.
--
-- 1. Quests: weekly w-win / w-rare / w-dex pay one scroll matching the
--    partner's types. The Worker names the concrete id (seeded by the quest
--    id, owned ids re-rolled, 20 Shells when every candidate is owned) and
--    quest_claim -- recreated from its latest definition (0082) with that
--    one delta -- grants it through grant_scroll in the claim transaction,
--    so a repeat claim grants nothing. New arguments have defaults, so an
--    old Worker keeps calling quest_claim and simply pays no scroll.
-- 2. Titan: the T3 chest pays one scroll ("any"). world_boss_strike_apply
--    is recreated from 0153 (ADR-0704 chest rebalance, PR #340 landed
--    first: 6/12/20 Blightshards with the SQL clamp at 20, Shells 40/65/90,
--    T3 egg) with a delimited scroll block inside the
--    defeated_at once-only payout gate; grant_scroll_reward_any picks
--    deterministically per (week, player), re-rolls owned ids, and pays
--    20 Shells when the shelf holds all 80. An old Worker sends no
--    scroll:"any" tier flag and pays no scroll.
--
-- Deploy order: apply 0154 after 0153 and before the Worker that ships
-- ADR-0705 (the new quest_claim arguments are named in the RPC call).
-- This recreation carries BOTH deltas (0153 chest + 0154 scroll); applying
-- it before 0153 would be overwritten by 0153 and lose the scroll, so
-- 0153 first, always. 0153 is on main, so it is not a known gap.
-- Idempotent: safe to paste twice (quest_claim drops/recreates, the rest
-- are create-or-replace; no table changes, so no new RLS surface -- every
-- function here is security definer, search_path pinned, service_role only).

-- One "any" scroll for a player: deterministic per seed, owned ids
-- re-rolled past, 20 Shells when all 80 are owned. The id list mirrors
-- data/scrolls.json (scroll-<technique>, ADR-0195); keep them in step.
create or replace function public.grant_scroll_reward_any(
  p_user_id uuid,
  p_seed text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids text[] := array[
    'scroll-sludge-spit',
    'scroll-mudslap',
    'scroll-bog-surge',
    'scroll-miasma',
    'scroll-mirefield',
    'scroll-leech-mire',
    'scroll-zap',
    'scroll-static-claw',
    'scroll-thunderclap',
    'scroll-charge-up',
    'scroll-chain-lightning',
    'scroll-storm-call',
    'scroll-coin-toss',
    'scroll-gilded-edge',
    'scroll-golden-ram',
    'scroll-haggle',
    'scroll-gilded-guard',
    'scroll-ransom',
    'scroll-ember-flick',
    'scroll-flame-rush',
    'scroll-blaze-wave',
    'scroll-kindle',
    'scroll-heatwave',
    'scroll-forge-strike',
    'scroll-shard-shot',
    'scroll-prism-beam',
    'scroll-crystal-lance',
    'scroll-facet-wall',
    'scroll-shardfield',
    'scroll-resonance',
    'scroll-ping',
    'scroll-overclock',
    'scroll-data-burst',
    'scroll-firewall',
    'scroll-bug-out',
    'scroll-patch',
    'scroll-splash-jet',
    'scroll-undertow',
    'scroll-tsunami',
    'scroll-drizzle-call',
    'scroll-tidal-mend',
    'scroll-brine-spray',
    'scroll-mind-prod',
    'scroll-lull',
    'scroll-psyche-crush',
    'scroll-insight',
    'scroll-meditate',
    'scroll-chorus',
    'scroll-vine-lash',
    'scroll-thorn-barrage',
    'scroll-canopy-crash',
    'scroll-overgrowth',
    'scroll-snare-roots',
    'scroll-spore-cloud',
    'scroll-swipe',
    'scroll-pounce',
    'scroll-maul',
    'scroll-howl',
    'scroll-menace',
    'scroll-pack-hunt',
    'scroll-gust',
    'scroll-wing-slice',
    'scroll-cyclone',
    'scroll-tailwind',
    'scroll-updraft',
    'scroll-gale-shear',
    'scroll-frost-nip',
    'scroll-ice-fang',
    'scroll-avalanche',
    'scroll-snowfall',
    'scroll-hoarfrost-armor',
    'scroll-glacier-breath',
    'scroll-tackle',
    'scroll-feint-strike',
    'scroll-brace',
    'scroll-cover',
    'scroll-taunt',
    'scroll-purify',
    'scroll-still-air',
    'scroll-second-wind'
  ];
  v_owned text[];
  v_start int;
  v_id text;
  i int;
begin
  select scrolls into v_owned
    from public.profiles
   where id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('scroll', null, 'scroll_shells', 0);
  end if;
  v_start := (hashtext(coalesce(p_seed, '')) & 2147483647) % cardinality(v_ids);
  for i in 0 .. cardinality(v_ids) - 1 loop
    v_id := v_ids[1 + ((v_start + i) % cardinality(v_ids))];
    if not (v_id = any (v_owned)) then
      perform public.grant_scroll(p_user_id, v_id);
      return jsonb_build_object('scroll', v_id, 'scroll_shells', 0);
    end if;
  end loop;
  update public.profiles set shells = shells + 20 where id = p_user_id;
  return jsonb_build_object('scroll', null, 'scroll_shells', 20);
end;
$$;

revoke execute on function public.grant_scroll_reward_any(uuid, text)
  from public, anon, authenticated;
grant execute on function public.grant_scroll_reward_any(uuid, text)
  to service_role;

drop function if exists public.quest_claim(
  uuid, text, int, int, text, int, int, int, text, int, timestamptz, int, int, int, text, int, int, text, int
);
drop function if exists public.quest_claim(
  uuid, text, int, int, text, int, int, int, text, int, timestamptz, int, int, int, text, int, int, text, int, text, int
);

create function public.quest_claim(
  p_user_id uuid,
  p_period_kind text,
  p_period int,
  p_slot int,
  p_template_id text,
  p_shells int,
  p_energy int,
  p_xp int,
  p_egg_species text,
  p_day int,
  p_now timestamptz,
  p_daily_slots int default 3,
  p_streak_days int default 7,
  p_bonus_shells int default 100,
  p_bonus_egg_species text default null,
  p_energy_cap int default 12,
  p_tp int default 0,
  p_material text default null,
  p_material_count int default 0,
  p_scroll_id text default null,
  p_scroll_shells int default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_existing public.quest_claims;
  v_reward jsonb;
  v_streak public.quest_streaks;
  v_bonus jsonb := null;
  v_claimed_today int;
  v_grant jsonb;
  v_scroll_id text;
  v_scroll_shells int;
begin
  v_scroll_id := p_scroll_id;
  v_scroll_shells := p_scroll_shells;
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_period_kind not in ('daily', 'weekly')
     or p_shells < 0 or p_energy < 0 or p_xp < 0 or p_xp > 200
     or p_tp < 0 or p_tp > 3
     or (p_material is not null and p_material_count < 1)
     or p_material_count < 0 or p_material_count > 3
     -- Scroll reward (ADR-0705): a Worker-chosen scroll id, or exactly the
     -- 20-Shells fallback when every candidate was already owned.
     or (p_scroll_id is not null
         and p_scroll_id !~ '^scroll-[a-z][a-z0-9-]{1,31}$')
     or p_scroll_shells not in (0, 20)
     or (p_scroll_id is not null and p_scroll_shells <> 0)
     or p_slot < 0 or p_slot >= p_daily_slots then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  select * into v_existing from public.quest_claims
   where player_id = p_user_id and period_kind = p_period_kind
     and period = p_period and slot = p_slot;
  if found then
    select * into v_streak from public.quest_streaks where player_id = p_user_id;
    return jsonb_build_object(
      'outcome', 'already_claimed',
      'reward', v_existing.reward,
      'template_id', v_existing.template_id,
      'shells', v_profile.shells,
      'energy', v_profile.energy,
      'energy_updated_at', v_profile.energy_updated_at,
      'streak', case when v_streak.player_id is null then null else jsonb_build_object(
        'current', v_streak.current, 'best', v_streak.best, 'last_day', v_streak.last_day) end
    );
  end if;

  -- The shelf may have filled since the Worker picked (a concurrent claim):
  -- an already-owned scroll pays the 20-Shells fallback instead, decided
  -- here under the profile lock.
  if v_scroll_id is not null and v_scroll_id = any (v_profile.scrolls) then
    v_scroll_id := null;
    v_scroll_shells := 20;
  end if;

  v_reward := jsonb_build_object(
    'shells', p_shells, 'energy', p_energy, 'xp', p_xp, 'tp', p_tp,
    'egg_species', p_egg_species,
    'material', case when p_material is null then null
                     else jsonb_build_object('id', p_material, 'count', p_material_count) end,
    'scroll', v_scroll_id,
    'scroll_shells', v_scroll_shells);
  insert into public.quest_claims
    (player_id, period_kind, period, slot, template_id, reward, claimed_at)
  values (p_user_id, p_period_kind, p_period, p_slot, p_template_id, v_reward, p_now);

  update public.profiles
     set shells = shells + p_shells + v_scroll_shells
   where id = p_user_id;
  -- Scroll reward (ADR-0705): grant_scroll (0068) in the claim transaction,
  -- so the scroll lands exactly once with the claim row above.
  if v_scroll_id is not null then
    v_grant := public.grant_scroll(p_user_id, v_scroll_id);
    if v_grant ->> 'outcome' <> 'granted' then
      raise exception 'grant_scroll refused %', v_scroll_id;
    end if;
  end if;
  perform public.quest_grant_energy(p_user_id, p_energy, p_now, p_energy_cap);
  if p_material is not null and p_material_count > 0 then
    perform public.grant_material(p_user_id, p_material, p_material_count, p_now);
  end if;
  if p_egg_species is not null then
    insert into public.eggs (owner_id, species_id, domain, found_at)
    values (p_user_id, p_egg_species,
            'quest:' || case when p_period_kind = 'daily' then 'd' else 'w' end || p_period,
            p_now);
  end if;

  -- A streak day: every daily slot of today claimed (mirrors advanceStreak).
  if p_period_kind = 'daily' and p_period = p_day then
    select count(*) into v_claimed_today from public.quest_claims
     where player_id = p_user_id and period_kind = 'daily' and period = p_day;
    if v_claimed_today >= p_daily_slots then
      insert into public.quest_streaks (player_id) values (p_user_id)
      on conflict (player_id) do nothing;
      select * into v_streak from public.quest_streaks where player_id = p_user_id for update;
      if v_streak.last_day is distinct from p_day then
        update public.quest_streaks
           set current = case when last_day = p_day - 1 then current + 1 else 1 end,
               best = greatest(best, case when last_day = p_day - 1 then current + 1 else 1 end),
               last_day = p_day
         where player_id = p_user_id
         returning * into v_streak;
        if v_streak.current % p_streak_days = 0 then
          update public.quest_streaks set bonuses = bonuses + 1 where player_id = p_user_id;
          update public.profiles set shells = shells + p_bonus_shells where id = p_user_id;
          if p_bonus_egg_species is not null then
            insert into public.eggs (owner_id, species_id, domain, found_at)
            values (p_user_id, p_bonus_egg_species, 'quest:streak:' || p_day, p_now);
          end if;
          v_bonus := jsonb_build_object(
            'days', v_streak.current, 'shells', p_bonus_shells, 'egg_species', p_bonus_egg_species);
        end if;
      end if;
    end if;
  end if;

  select * into v_profile from public.profiles where id = p_user_id;
  select * into v_streak from public.quest_streaks where player_id = p_user_id;
  return jsonb_build_object(
    'outcome', 'claimed',
    'reward', v_reward,
    'template_id', p_template_id,
    'bonus', v_bonus,
    'shells', v_profile.shells,
    'energy', v_profile.energy,
    'energy_updated_at', v_profile.energy_updated_at,
    'streak', case when v_streak.player_id is null then null else jsonb_build_object(
      'current', v_streak.current, 'best', v_streak.best, 'last_day', v_streak.last_day) end
  );
end;
$$;

revoke execute on function public.quest_claim(
  uuid, text, int, int, text, int, int, int, text, int, timestamptz, int, int, int, text, int, int, text, int, text, int
) from public, anon, authenticated;
grant execute on function public.quest_claim(
  uuid, text, int, int, text, int, int, int, text, int, timestamptz, int, int, int, text, int, int, text, int, text, int
) to service_role;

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
  uuid, int, text, int, text, jsonb, int, timestamptz, int, int, uuid[], timestamptz, jsonb
) from public, anon, authenticated;

grant execute on function public.world_boss_strike_apply(
  uuid, int, text, int, text, jsonb, int, timestamptz, int, int, uuid[], timestamptz, jsonb
) to service_role;
