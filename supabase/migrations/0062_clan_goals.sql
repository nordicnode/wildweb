-- Wildweb warband goals that pay (ADR-0180, cohesion audit #13).
-- Clans v0 gave every clan one weekly goal (0028). This migration makes the
-- warband (up to 12 members) a crew with its own smaller weekly goal, drawn
-- from the same verified actions plus den yields (den_yield_tick now counts a
-- 'yield' toward a matching goal), and pays Shells and the week's biome
-- material: the clan goal tiers gain a material alongside their Shells and egg,
-- and a warband goal pays every member who claims it (once a week).
-- Mirrors shared/src/clans.ts (parity pinned by a PGlite test).
-- Deploy order: apply 0062 before the Worker that ships ADR-0180.

-- ---------------------------------------------------------------------------
-- Pure helpers shared with shared/src/clans.ts.

-- Weekly clan goal rotation: 7 kinds now (cleanse, heart, catch, scout, guard,
-- tend, yield). Same base targets; yield joins at the end.
create or replace function public.clan_week_goal_kind(p_week int)
returns text
language sql
immutable
parallel safe
as $$
  select (array['cleanse', 'heart', 'catch', 'scout', 'guard', 'tend', 'yield'])[
    ((p_week % 7) + 7) % 7 + 1
  ];
$$;

create or replace function public.clan_week_goal_base(p_week int)
returns int
language sql
immutable
parallel safe
as $$
  select (array[30, 20, 25, 30, 20, 15, 12])[((p_week % 7) + 7) % 7 + 1];
$$;

-- The week's material reward: the rotating biome's primary material.
create function public.clan_goal_material(p_week int)
returns text
language sql
immutable
parallel safe
as $$
  select (array['peat', 'brass', 'crystal', 'coral', 'vine', 'slate'])[
    ((p_week % 6) + 6) % 6 + 1
  ];
$$;

create function public.clan_goal_material_count(p_tier int)
returns int
language sql
immutable
parallel safe
as $$
  select case p_tier when 1 then 2 when 2 then 4 when 3 then 6 else 0 end;
$$;

-- Warband weekly goal: seeded by week and warband so squads chase different
-- targets. Kinds and bases mirror CLAN_WARBAND_GOALS in shared/src/clans.ts.
create function public.clan_warband_goal_kind(p_week int, p_warband int)
returns text
language sql
immutable
parallel safe
as $$
  select (array['catch', 'scout', 'guard', 'tend', 'cleanse', 'heart', 'yield'])[
    ((((coalesce(p_week, 0) * 3 + greatest(1, coalesce(p_warband, 1))) % 7) + 7) % 7) + 1
  ];
$$;

create function public.clan_warband_goal_base(p_week int, p_warband int)
returns int
language sql
immutable
parallel safe
as $$
  select (array[12, 12, 10, 8, 12, 8, 6])[
    ((((coalesce(p_week, 0) * 3 + greatest(1, coalesce(p_warband, 1))) % 7) + 7) % 7) + 1
  ];
$$;

-- ---------------------------------------------------------------------------
-- Tables

create table public.clan_warband_weeks (
  clan_id uuid not null references public.clans (id) on delete cascade,
  warband int not null check (warband between 1 and 1000),
  week int not null,
  progress int not null default 0 check (progress >= 0),
  target int not null check (target > 0),
  created_at timestamptz not null,
  primary key (clan_id, warband, week)
);

create table public.clan_warband_claims (
  clan_id uuid not null references public.clans (id) on delete cascade,
  warband int not null check (warband between 1 and 1000),
  player_id uuid not null references public.profiles (id) on delete cascade,
  week int not null,
  claimed_at timestamptz not null,
  primary key (clan_id, warband, player_id, week)
);

create index clan_warband_claims_player_idx
  on public.clan_warband_claims (player_id, week);

alter table public.clan_warband_weeks enable row level security;
alter table public.clan_warband_claims enable row level security;

revoke all on table public.clan_warband_weeks, public.clan_warband_claims
  from public, anon, authenticated;
grant all on table public.clan_warband_weeks, public.clan_warband_claims to service_role;

-- ---------------------------------------------------------------------------
-- Weekly goal contributions also feed the warband's goal, and 'yield' counts.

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
      do update set target = excluded.target;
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
  on conflict (clan_id, player_id, week, tier) do nothing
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
           where rc.clan_id = v_clan.id
             and rc.player_id = p_user_id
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
           where wc.clan_id = v_clan.id
             and wc.warband = v_member.warband
             and wc.player_id = p_user_id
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


-- Warband goal claim: once a week per member, when the warband reached its
-- target. Pays Shells and the week's material.
create function public.clan_warband_claim(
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
    do update set target = excluded.target;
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
  on conflict (clan_id, warband, player_id, week) do nothing;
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

revoke execute on function public.clan_week_goal_kind(int) from public, anon, authenticated;
revoke execute on function public.clan_week_goal_base(int) from public, anon, authenticated;
revoke execute on function public.clan_goal_material(int) from public, anon, authenticated;
revoke execute on function public.clan_goal_material_count(int) from public, anon, authenticated;
revoke execute on function public.clan_warband_goal_kind(int, int) from public, anon, authenticated;
revoke execute on function public.clan_warband_goal_base(int, int) from public, anon, authenticated;
revoke execute on function public.note_clan_activity(uuid, text, int, timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_goal_claim(uuid, int, int, timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_for_player(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_warband_claim(uuid, int, timestamptz) from public, anon, authenticated;
revoke execute on function public.den_yield_tick(timestamptz, timestamptz) from public, anon, authenticated;

grant execute on function public.clan_week_goal_kind(int) to service_role;
grant execute on function public.clan_week_goal_base(int) to service_role;
grant execute on function public.clan_goal_material(int) to service_role;
grant execute on function public.clan_goal_material_count(int) to service_role;
grant execute on function public.clan_warband_goal_kind(int, int) to service_role;
grant execute on function public.clan_warband_goal_base(int, int) to service_role;
grant execute on function public.note_clan_activity(uuid, text, int, timestamptz) to service_role;
grant execute on function public.clan_goal_claim(uuid, int, int, timestamptz) to service_role;
grant execute on function public.clan_for_player(uuid, timestamptz) to service_role;
grant execute on function public.clan_warband_claim(uuid, int, timestamptz) to service_role;
grant execute on function public.den_yield_tick(timestamptz, timestamptz) to service_role;

-- den_yield_tick (0050) with the yield goal delta: each paid guard owner counts
-- one den yield toward a matching clan or warband goal (best effort, same
-- 24 h delay and daily cap as any other contribution).

create or replace function public.den_yield_tick(p_hour timestamptz, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day bigint := floor(extract(epoch from p_hour) / 86400)::bigint;
  v_inserted int;
  v_den record;
  v_tier int;
  v_shells int;
  v_material int;
  v_material_id text;
  v_owner uuid;
  v_paid int := 0;
  v_dens int := 0;
begin
  insert into public.den_yield_runs (day, ran_at)
  values (v_day, p_now)
  on conflict (day) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return jsonb_build_object('paid', 0, 'dens', 0, 'already', true);
  end if;

  for v_den in
    select d.domain, d.biome, d.owner_tribe,
           public.current_den_strength(d.domain, p_now) as strength
      from public.dens d
     where d.owner_tribe is not null
     order by d.domain
  loop
    v_tier := case
      when v_den.strength >= 15 then 3
      when v_den.strength >= 9 then 2
      when v_den.strength >= 4 then 1
      else 0
    end;
    v_shells := case v_tier when 3 then 5 when 2 then 3 when 1 then 2 else 1 end;
    v_material := case v_tier when 3 then 2 else 1 end;
    v_material_id := case v_den.biome
      when 'swamp' then 'peat'
      when 'bazaar' then 'brass'
      when 'caverns' then 'crystal'
      when 'reef' then 'coral'
      when 'jungle' then 'vine'
      when 'highlands' then 'slate'
      else null
    end;
    if v_material_id is null then
      continue;
    end if;
    for v_owner in
      select distinct g.player_id
        from public.den_guards g
       where g.den_domain = v_den.domain
         and g.posted_at > p_now - interval '72 hours'
       order by g.player_id
    loop
      update public.profiles
         set shells = shells + v_shells,
             materials = jsonb_set(
               materials,
               array[v_material_id],
               to_jsonb(least(1000, coalesce((materials ->> v_material_id)::int, 0) + v_material))
             )
       where id = v_owner;
      if found then
        v_paid := v_paid + 1;
        perform public.note_clan_activity(v_owner, 'yield', 1, p_now);
        insert into public.activity_events (player_id, kind, tribe, data, created_at)
        values (
          v_owner,
          'den_yield',
          v_den.owner_tribe,
          jsonb_build_object(
            'biome', v_den.biome,
            'tier', v_tier,
            'shells', v_shells,
            'material', v_material_id,
            'materialCount', v_material
          ),
          p_now
        );
      end if;
    end loop;
    v_dens := v_dens + 1;
  end loop;

  return jsonb_build_object('paid', v_paid, 'dens', v_dens, 'already', false);
end;
$$;
