-- Wildweb clan claim hardening (ADR-0184): one claim per player per
-- week, not per clan, and a warband goal target that stays fixed once reached.
-- Clan hopping used to let one player claim a clan tier (and a warband reward)
-- again in every clan they joined the same week, and a warband's target moved
-- whenever active members changed. Both are fixed here on top of 0062:
--   * clan_reward_claims is unique per (player_id, week, tier);
--   * clan_warband_claims is unique per (player_id, week);
--   * note_clan_activity and clan_warband_claim only ever lower the warband
--     target (`least(old, new)`), so it never rises and never moves once it
--     can no longer go lower;
--   * clan_for_player and clan_summary read a player's claims by player and
--     week, so the client sees a claim made in an earlier clan of the same week;
--   * the claim ledger outlives the clan (clan_id becomes nullable, FK on delete
--     set null) so a disbanded clan cannot erase a player's claim history.
-- Deploy order: apply 0085 after 0062 before the Worker that ships this fix.

-- One claim per player per week (not per clan). The old per-clan primary keys
-- go first so clan_id can become nullable; existing duplicates are collapsed to
-- the earliest claim before the new keys are added.

alter table public.clan_reward_claims
  drop constraint if exists clan_reward_claims_pkey;
alter table public.clan_warband_claims
  drop constraint if exists clan_warband_claims_pkey;

delete from public.clan_reward_claims a
 using public.clan_reward_claims b
 where a.player_id = b.player_id
   and a.week = b.week
   and a.tier = b.tier
   and (a.claimed_at, coalesce(a.clan_id::text, '')) > (b.claimed_at, coalesce(b.clan_id::text, ''));

delete from public.clan_warband_claims a
 using public.clan_warband_claims b
 where a.player_id = b.player_id
   and a.week = b.week
   and (a.claimed_at, coalesce(a.clan_id::text, '')) > (b.claimed_at, coalesce(b.clan_id::text, ''));

-- The claim ledger outlives the clan: a disbanded clan must not erase it.
alter table public.clan_reward_claims
  alter column clan_id drop not null;
alter table public.clan_reward_claims
  drop constraint if exists clan_reward_claims_clan_id_fkey;
alter table public.clan_reward_claims
  add constraint clan_reward_claims_clan_id_fkey
  foreign key (clan_id) references public.clans (id) on delete set null;

alter table public.clan_warband_claims
  alter column clan_id drop not null;
alter table public.clan_warband_claims
  drop constraint if exists clan_warband_claims_clan_id_fkey;
alter table public.clan_warband_claims
  add constraint clan_warband_claims_clan_id_fkey
  foreign key (clan_id) references public.clans (id) on delete set null;

alter table public.clan_reward_claims
  drop constraint if exists clan_reward_claims_player_week_tier_key;
alter table public.clan_reward_claims
  add constraint clan_reward_claims_player_week_tier_key unique (player_id, week, tier);

alter table public.clan_warband_claims
  drop constraint if exists clan_warband_claims_player_week_key;
alter table public.clan_warband_claims
  add constraint clan_warband_claims_player_week_key unique (player_id, week);

create or replace function public.note_clan_activity(
  p_user_id uuid,
  p_kind text,
  p_amount int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.clan_members;
  v_week int := public.clan_week_of(p_now);
  v_day int := floor(extract(epoch from p_now) / 86400)::int;
  v_kind text := public.clan_week_goal_kind(v_week);
  v_amount int := greatest(1, least(100, coalesce(p_amount, 1)));
  v_day_points int;
  v_week_points int;
  v_progress int;
  v_target int;
  v_clan public.clans;
  v_warband_kind text;
  v_warband_active int;
  v_warband_target int;
  v_warband_progress int;
  v_clan_match boolean;
  v_warband_match boolean;
begin
  if p_kind is null or p_kind not in ('cleanse', 'heart', 'catch', 'scout', 'guard', 'tend', 'yield') then
    return jsonb_build_object('outcome', 'invalid_kind');
  end if;
  select * into v_member from public.clan_members where player_id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'no_clan');
  end if;
  if v_member.last_active_at < p_now - interval '1 hour' then
    update public.clan_members set last_active_at = p_now where player_id = p_user_id;
  end if;
  if v_member.joined_at > p_now - interval '24 hours' then
    return jsonb_build_object('outcome', 'too_new');
  end if;
  v_warband_kind := public.clan_warband_goal_kind(v_week, v_member.warband);
  v_clan_match := p_kind = v_kind;
  v_warband_match := p_kind = v_warband_kind;
  if not v_clan_match and not v_warband_match then
    return jsonb_build_object('outcome', 'not_goal', 'goal_kind', v_kind);
  end if;

  v_day_points := case when v_member.day_index = v_day then v_member.day_points else 0 end;
  v_week_points := case when v_member.week = v_week then v_member.week_points else 0 end;
  if v_day_points >= 20 then
    return jsonb_build_object('outcome', 'daily_cap', 'day_points', v_day_points);
  end if;
  v_amount := least(v_amount, 20 - v_day_points);
  v_day_points := v_day_points + v_amount;
  v_week_points := v_week_points + v_amount;

  update public.clan_members
     set week = v_week,
         week_points = v_week_points,
         total_points = total_points + v_amount,
         day_index = v_day,
         day_points = v_day_points,
         last_active_at = p_now
   where player_id = p_user_id;

  if v_clan_match then
    select * into v_clan from public.clans where id = v_member.clan_id;
    insert into public.clan_weeks (clan_id, week, progress, target, created_at)
    values (
      v_member.clan_id, v_week, 0,
      public.clan_goal_target(public.clan_week_goal_base(v_week), greatest(1, v_clan.active_members)),
      p_now
    )
    on conflict (clan_id, week) do nothing;

    update public.clan_weeks
       set progress = progress + v_amount
     where clan_id = v_member.clan_id and week = v_week
     returning progress, target into v_progress, v_target;
  end if;

  if v_warband_match then
    select count(*)::int into v_warband_active
      from public.clan_members m
     where m.clan_id = v_member.clan_id
       and m.warband = v_member.warband
       and m.last_active_at >= p_now - interval '7 days';
    v_warband_target := public.clan_goal_target(
      public.clan_warband_goal_base(v_week, v_member.warband),
      greatest(1, v_warband_active)
    );
    insert into public.clan_warband_weeks (clan_id, warband, week, progress, target, created_at)
    values (v_member.clan_id, v_member.warband, v_week, 0, v_warband_target, p_now)
    on conflict (clan_id, warband, week)
      do update set target = least(clan_warband_weeks.target, excluded.target);
    update public.clan_warband_weeks
       set progress = progress + v_amount
     where clan_id = v_member.clan_id
       and warband = v_member.warband
       and week = v_week
     returning progress, target into v_warband_progress, v_warband_target;
  end if;

  return jsonb_build_object(
    'outcome', 'counted',
    'amount', v_amount,
    'progress', coalesce(v_progress, 0),
    'target', coalesce(v_target, 0),
    'warband_progress', coalesce(v_warband_progress, 0),
    'warband_target', coalesce(v_warband_target, 0),
    'day_points', v_day_points
  );
end;
$$;

create or replace function public.clan_for_player(p_user_id uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_week int := public.clan_week_of(p_now);
  v_member public.clan_members;
  v_clan public.clans;
  v_goal public.clan_weeks;
  v_warband public.clan_warband_weeks;
  v_warband_active int;
  v_clan_json jsonb;
  v_cooldown timestamptz;
begin
  select * into v_member from public.clan_members where player_id = p_user_id;
  if found then
    perform public.clan_touch(p_user_id, p_now);
    select * into v_clan from public.clans where id = v_member.clan_id;
    select * into v_goal
      from public.clan_weeks
     where clan_id = v_clan.id and week = v_week;
    select * into v_warband
      from public.clan_warband_weeks
     where clan_id = v_clan.id and warband = v_member.warband and week = v_week;
    select count(*)::int into v_warband_active
      from public.clan_members m
     where m.clan_id = v_clan.id
       and m.warband = v_member.warband
       and m.last_active_at >= p_now - interval '7 days';
    v_clan_json := jsonb_build_object(
      'id', v_clan.id,
      'tribe_id', v_clan.tribe_id,
      'name', v_clan.name,
      'banner_seed', v_clan.banner_seed,
      'created_at', v_clan.created_at,
      'member_count', v_clan.member_count,
      'active_members', v_clan.active_members,
      'rank', v_member.rank,
      'warband', v_member.warband,
      'joined_at', v_member.joined_at,
      'week_points', case when v_member.week = v_week then v_member.week_points else 0 end,
      'total_points', v_member.total_points,
      'goal', jsonb_build_object(
        'week', v_week,
        'kind', public.clan_week_goal_kind(v_week),
        'progress', coalesce(v_goal.progress, 0),
        'target', coalesce(
          v_goal.target,
          public.clan_goal_target(public.clan_week_goal_base(v_week), greatest(1, v_clan.active_members))
        ),
        'tiers_claimed', coalesce((
          select jsonb_agg(rc.tier order by rc.tier)
            from public.clan_reward_claims rc
           where rc.player_id = p_user_id
             and rc.week = v_week
        ), '[]'::jsonb)
      ),
      'warband_goal', jsonb_build_object(
        'week', v_week,
        'warband', v_member.warband,
        'kind', public.clan_warband_goal_kind(v_week, v_member.warband),
        'progress', coalesce(v_warband.progress, 0),
        'target', coalesce(
          v_warband.target,
          public.clan_goal_target(
            public.clan_warband_goal_base(v_week, v_member.warband),
            greatest(1, v_warband_active)
          )
        ),
        'claimed', exists (
          select 1
            from public.clan_warband_claims wc
           where wc.player_id = p_user_id
             and wc.week = v_week
        )
      )
    );
  end if;

  select clan_left_at into v_cooldown from public.profiles where id = p_user_id;
  return jsonb_build_object(
    'clan', v_clan_json,
    'cooldown_until', case
      when v_cooldown is not null and v_cooldown + interval '24 hours' > p_now
        then v_cooldown + interval '24 hours'
      else null
    end
  );
end;
$$;

create or replace function public.clan_goal_claim(
  p_user_id uuid,
  p_tier int,
  p_week int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_member public.clan_members;
  v_clan public.clans;
  v_goal public.clan_weeks;
  v_week int := public.clan_week_of(p_now);
  v_threshold int;
  v_shells int;
  v_egg text;
  v_total int;
  v_inserted smallint;
  v_material text;
  v_material_count int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  select * into v_member from public.clan_members where player_id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'not_in_clan');
  end if;
  if p_tier is null or p_tier not between 1 and 3 then
    return jsonb_build_object('outcome', 'invalid_tier');
  end if;
  if p_week <> v_week then
    return jsonb_build_object('outcome', 'wrong_week', 'week', v_week);
  end if;
  if v_member.joined_at > p_now - interval '24 hours' then
    return jsonb_build_object('outcome', 'too_new');
  end if;

  select * into v_clan from public.clans where id = v_member.clan_id;
  insert into public.clan_weeks (clan_id, week, progress, target, created_at)
  values (
    v_clan.id, v_week, 0,
    public.clan_goal_target(public.clan_week_goal_base(v_week), greatest(1, v_clan.active_members)),
    p_now
  )
  on conflict (clan_id, week) do nothing;
  select * into v_goal
    from public.clan_weeks
   where clan_id = v_clan.id and week = v_week
   for update;
  v_threshold := ceil(v_goal.target * public.clan_goal_share(p_tier) / 100.0)::int;
  if v_goal.progress < v_threshold then
    return jsonb_build_object(
      'outcome', 'incomplete',
      'tier', p_tier,
      'progress', v_goal.progress,
      'threshold', v_threshold
    );
  end if;

  v_shells := public.clan_goal_shells(p_tier);
  v_material := public.clan_goal_material(v_week);
  v_material_count := public.clan_goal_material_count(p_tier);
  v_egg := case when p_tier = 3 then public.clan_goal_egg(v_week) else null end;
  insert into public.clan_reward_claims (clan_id, player_id, week, tier, claimed_at)
  values (v_clan.id, p_user_id, v_week, p_tier::smallint, p_now)
  on conflict (player_id, week, tier) do nothing
  returning tier into v_inserted;

  if v_inserted is null then
    return jsonb_build_object(
      'outcome', 'already_claimed',
      'tier', p_tier,
      'shells', v_shells,
      'material', v_material,
      'material_count', v_material_count,
      'egg_species', v_egg,
      'total_shells', v_profile.shells
    );
  end if;

  update public.profiles
     set shells = shells + v_shells,
         materials = jsonb_set(
           materials,
           array[v_material],
           to_jsonb(least(1000, coalesce((materials ->> v_material)::int, 0) + v_material_count))
         )
   where id = p_user_id
   returning shells into v_total;
  if v_egg is not null then
    insert into public.eggs (owner_id, species_id, domain, found_at)
    values (p_user_id, v_egg, 'clan:goal:' || v_week || ':' || v_clan.id, p_now);
  end if;

  return jsonb_build_object(
    'outcome', 'claimed',
    'tier', p_tier,
    'shells', v_shells,
    'material', v_material,
    'material_count', v_material_count,
    'egg_species', v_egg,
    'total_shells', v_total,
    'progress', v_goal.progress,
    'threshold', v_threshold
  );
end;
$$;

create or replace function public.clan_warband_claim(
  p_user_id uuid,
  p_week int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_member public.clan_members;
  v_week int := public.clan_week_of(p_now);
  v_active int;
  v_target int;
  v_row public.clan_warband_weeks;
  v_shells int := 25;
  v_material text;
  v_material_count int := 3;
  v_total int;
  v_inserted int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  select * into v_member from public.clan_members where player_id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'not_in_clan');
  end if;
  if p_week is null or p_week <> v_week then
    return jsonb_build_object('outcome', 'wrong_week', 'week', v_week);
  end if;
  if v_member.joined_at > p_now - interval '24 hours' then
    return jsonb_build_object('outcome', 'too_new');
  end if;

  v_material := public.clan_goal_material(v_week);
  select count(*)::int into v_active
    from public.clan_members m
   where m.clan_id = v_member.clan_id
     and m.warband = v_member.warband
     and m.last_active_at >= p_now - interval '7 days';
  v_target := public.clan_goal_target(
    public.clan_warband_goal_base(v_week, v_member.warband),
    greatest(1, v_active)
  );
  insert into public.clan_warband_weeks (clan_id, warband, week, progress, target, created_at)
  values (v_member.clan_id, v_member.warband, v_week, 0, v_target, p_now)
  on conflict (clan_id, warband, week)
    do update set target = least(clan_warband_weeks.target, excluded.target);
  select * into v_row
    from public.clan_warband_weeks
   where clan_id = v_member.clan_id
     and warband = v_member.warband
     and week = v_week
   for update;
  if v_row.progress < v_row.target then
    return jsonb_build_object(
      'outcome', 'incomplete',
      'warband', v_member.warband,
      'progress', v_row.progress,
      'target', v_row.target
    );
  end if;

  insert into public.clan_warband_claims (clan_id, warband, player_id, week, claimed_at)
  values (v_member.clan_id, v_member.warband, p_user_id, v_week, p_now)
  on conflict (player_id, week) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return jsonb_build_object(
      'outcome', 'already_claimed',
      'warband', v_member.warband,
      'shells', v_shells,
      'material', v_material,
      'material_count', v_material_count,
      'total_shells', v_profile.shells
    );
  end if;

  update public.profiles
     set shells = shells + v_shells,
         materials = jsonb_set(
           materials,
           array[v_material],
           to_jsonb(least(1000, coalesce((materials ->> v_material)::int, 0) + v_material_count))
         )
   where id = p_user_id
   returning shells into v_total;

  return jsonb_build_object(
    'outcome', 'claimed',
    'warband', v_member.warband,
    'shells', v_shells,
    'material', v_material,
    'material_count', v_material_count,
    'total_shells', v_total,
    'progress', v_row.progress,
    'target', v_row.target
  );
end;
$$;

create or replace function public.clan_summary(p_user_id uuid, p_clan_id uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_clan public.clans;
  v_member public.clan_members;
  v_week int := public.clan_week_of(p_now);
  v_goal public.clan_weeks;
  v_rank jsonb;
  v_contributors jsonb;
  v_regions jsonb;
  v_me jsonb;
begin
  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  select * into v_clan from public.clans where id = p_clan_id;
  if not found or v_profile.tribe_id is null or v_clan.tribe_id <> v_profile.tribe_id then
    return jsonb_build_object('outcome', 'clan_not_found');
  end if;
  select * into v_member
    from public.clan_members
   where player_id = p_user_id and clan_id = v_clan.id;
  if found then
    perform public.clan_touch(p_user_id, p_now);
  end if;
  select * into v_goal from public.clan_weeks where clan_id = v_clan.id and week = v_week;
  v_rank := public.clan_rank_json(v_clan.id, p_now);

  select coalesce(jsonb_agg(jsonb_build_object(
    'player_id', x.player_id,
    'display_name', x.display_name,
    'rank', x.rank,
    'warband', x.warband,
    'week_points', x.week_points,
    'is_me', x.player_id = p_user_id
  ) order by x.week_points desc, x.total_points desc, x.joined_at asc, x.player_id asc), '[]'::jsonb)
    into v_contributors
    from (
      select m.player_id, p.display_name, m.rank, m.warband,
             case when m.week = v_week then m.week_points else 0 end as week_points,
             m.total_points, m.joined_at
        from public.clan_members m
        join public.profiles p on p.id = m.player_id
       where m.clan_id = v_clan.id
       order by week_points desc, m.total_points desc, m.joined_at asc, m.player_id asc
       limit 5
    ) x;

  select coalesce(jsonb_agg(jsonb_build_object(
    'name', l.name,
    'cell', l.cell,
    'biome', l.biome,
    'heart_id', l.heart_id,
    'week', l.week,
    'created_at', l.created_at
  ) order by l.created_at desc, l.id desc), '[]'::jsonb)
    into v_regions
    from (
      select * from public.landmark_names
       where clan_id = v_clan.id
       order by created_at desc, id desc
       limit 10
    ) l;

  if v_member.player_id is not null then
    v_me := jsonb_build_object(
      'rank', v_member.rank,
      'warband', v_member.warband,
      'joined_at', v_member.joined_at,
      'week_points', case when v_member.week = v_week then v_member.week_points else 0 end
    );
  end if;

  return jsonb_build_object(
    'outcome', 'ok',
    'clan', jsonb_build_object(
      'id', v_clan.id,
      'tribe_id', v_clan.tribe_id,
      'name', v_clan.name,
      'banner_seed', v_clan.banner_seed,
      'created_at', v_clan.created_at,
      'member_count', v_clan.member_count,
      'active_members', v_clan.active_members
    ),
    'rank', coalesce(v_rank, jsonb_build_object(
      'bracket', public.clan_size_bracket(v_clan.member_count),
      'rank', 1,
      'rate_bp', 0,
      'progress', 0
    )),
    'goal', jsonb_build_object(
      'week', v_week,
      'kind', public.clan_week_goal_kind(v_week),
      'progress', coalesce(v_goal.progress, 0),
      'target', coalesce(
        v_goal.target,
        public.clan_goal_target(public.clan_week_goal_base(v_week), greatest(1, v_clan.active_members))
      ),
      'tiers_claimed', coalesce((
        select jsonb_agg(rc.tier order by rc.tier)
          from public.clan_reward_claims rc
         where rc.player_id = p_user_id
           and rc.week = v_week
      ), '[]'::jsonb)
    ),
    'contributors', v_contributors,
    'named_regions', v_regions,
    'me', v_me
  );
end;
$$;
