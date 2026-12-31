-- Wildweb clans v0 (ADR-0119).
--
-- Clans live inside one tribe. They scale to thousands of members: warbands of
-- up to 12, ranks with caps, paginated rosters, aggregate counters updated by
-- increments, hourly cached active-member totals in world_tick(), per-active-
-- member rates in size brackets, and a log-scaled weekly goal with a per-member
-- daily cap. Names come from curated word lists only (data/clan-names.json);
-- region labels use the curated region lists. No browsing data is stored or
-- shown: clan views never name sites, and wild-den presence is never stored.
--
-- Tables: clans, clan_members, clan_weeks, clan_reward_claims, landmark_names.
-- Also adds profiles.clan_left_at (24 h leave cooldown) and
-- blight_heart_contributions.clan_id (clan credit for Blight Hearts).

-- ---------------------------------------------------------------------------
-- Curated word lists (mirror data/clan-names.json; parity tested in
-- supabase/test/clans.test.ts).

create function public.clan_name_ok(p_name text)
returns boolean
language sql
immutable
parallel safe
as $$
  select coalesce(
    p_name ~ '^[A-Z][a-z]{2,15} [A-Z][a-z]{2,15}$'
    and split_part(p_name, ' ', 1) = any (array[
      'Amber', 'Ash', 'Bramble', 'Cinder', 'Cloud', 'Copper', 'Dawn', 'Dusk',
      'Ember', 'Fern', 'Flint', 'Frost', 'Gale', 'Glade', 'Hollow', 'Iron',
      'Ivy', 'Jade', 'Lunar', 'Marsh', 'Mist', 'Moss', 'Oak', 'Onyx',
      'Pebble', 'Pine', 'Quartz', 'Reed', 'River', 'Sable', 'Sage', 'Salt',
      'Shade', 'Shell', 'Silver', 'Slate', 'Snow', 'Solar', 'Stone', 'Storm',
      'Thorn', 'Tide', 'Timber', 'Velvet', 'Willow', 'Wind', 'Wren', 'Zephyr'
    ])
    and split_part(p_name, ' ', 2) = any (array[
      'Wardens', 'Prowlers', 'Keepers', 'Seekers', 'Runners', 'Watchers',
      'Guardians', 'Hunters', 'Wanderers', 'Builders', 'Striders', 'Callers',
      'Pack', 'Crew', 'Band', 'Company', 'Folk', 'Kin', 'Order', 'Circle',
      'Roost', 'Troop', 'Guild', 'League', 'Host', 'Court', 'Choir', 'Cohort'
    ]),
    false
  );
$$;

create function public.clan_region_name(p_heart_id bigint, p_cell int, p_clan_id uuid)
returns text
language plpgsql
immutable
parallel safe
as $$
declare
  v_word bigint := ('x' || lpad(substr(replace(p_clan_id::text, '-', ''), 1, 8), 16, '0'))::bit(64)::bigint;
  v_prefixes text[] := array[
    'Amber', 'Ashen', 'Bloom', 'Bramble', 'Broken', 'Cinder', 'Clear', 'Cloud',
    'Copper', 'Crystal', 'Dawn', 'Deep', 'Dusk', 'Elder', 'Ember', 'Fern',
    'Flint', 'Frost', 'Gale', 'Gilded', 'Glade', 'Golden', 'Green', 'Grey',
    'Hollow', 'Iron', 'Ivy', 'Jade', 'Lark', 'Lunar', 'Marsh', 'Mist',
    'Moss', 'Oak', 'Onyx', 'Pale', 'Pine', 'Quiet', 'Reed', 'River',
    'Sable', 'Salt', 'Shade', 'Shell', 'Silver', 'Slate', 'Snow', 'Solar',
    'Star', 'Stone', 'Storm', 'Thorn', 'Tide', 'Timber', 'Velvet', 'Wild',
    'Willow', 'Wind', 'Wren', 'Zephyr'
  ];
  v_suffixes text[] := array[
    'Reach', 'Hollow', 'Vale', 'Glade', 'Rise', 'Rest', 'Watch', 'Ford',
    'Crossing', 'Haven', 'Crest', 'Fall', 'March', 'Field', 'Grove', 'Shore',
    'Point', 'Ridge', 'Basin', 'Cove', 'Dale', 'Fen', 'Heath', 'Knoll',
    'Meadow', 'Moor', 'Pass', 'Peak', 'Pool', 'Range', 'Shoal', 'Spire',
    'Strand', 'Terrace', 'Thicket', 'Trail', 'Weald', 'Well', 'Wood', 'Bend',
    'Gate', 'Landing', 'Mire', 'Nook', 'Run', 'Stead', 'Wall', 'Way',
    'Bay', 'Brook', 'Cairn', 'Camp', 'Den', 'Drift', 'Glen', 'Hill',
    'Keep', 'Loch', 'Mound', 'Orchard', 'Spring', 'Tower', 'Harbor'
  ];
  v_p int;
  v_s int;
begin
  v_p := ((greatest(p_heart_id, 0) + greatest(p_cell, 0) + v_word) % array_length(v_prefixes, 1))::int;
  v_s := ((greatest(p_heart_id, 0) * 7 + greatest(p_cell, 0) * 3 + (v_word % 997)) % array_length(v_suffixes, 1))::int;
  return v_prefixes[v_p + 1] || ' ' || v_suffixes[v_s + 1];
end;
$$;

-- ---------------------------------------------------------------------------
-- Pure helpers shared with shared/src/clans.ts.

-- Quest week index (Monday 00:00 UTC), same as shared/src/quests.ts questWeek.
create function public.clan_week_of(p_now timestamptz)
returns int
language sql
immutable
parallel safe
as $$
  select floor((floor(extract(epoch from p_now) / 86400) + 3) / 7.0)::int;
$$;

create function public.clan_week_goal_kind(p_week int)
returns text
language sql
immutable
parallel safe
as $$
  select (array['cleanse', 'heart', 'catch', 'scout', 'guard', 'tend'])[
    ((p_week % 6) + 6) % 6 + 1
  ];
$$;

create function public.clan_week_goal_base(p_week int)
returns int
language sql
immutable
parallel safe
as $$
  select (array[30, 20, 25, 30, 20, 15])[((p_week % 6) + 6) % 6 + 1];
$$;

-- Log-scaled weekly goal: base x (floor(log2(active)) + 1).
create function public.clan_goal_target(p_base int, p_active int)
returns int
language sql
immutable
parallel safe
as $$
  select greatest(1, p_base) * (case
    when greatest(1, coalesce(p_active, 1)) <= 1 then 1
    when greatest(1, coalesce(p_active, 1)) <= 3 then 2
    when greatest(1, coalesce(p_active, 1)) <= 7 then 3
    when greatest(1, coalesce(p_active, 1)) <= 15 then 4
    when greatest(1, coalesce(p_active, 1)) <= 31 then 5
    when greatest(1, coalesce(p_active, 1)) <= 63 then 6
    when greatest(1, coalesce(p_active, 1)) <= 127 then 7
    when greatest(1, coalesce(p_active, 1)) <= 255 then 8
    when greatest(1, coalesce(p_active, 1)) <= 511 then 9
    when greatest(1, coalesce(p_active, 1)) <= 1023 then 10
    when greatest(1, coalesce(p_active, 1)) <= 2047 then 11
    when greatest(1, coalesce(p_active, 1)) <= 4095 then 12
    else 13
  end);
$$;

create function public.clan_goal_share(p_tier int)
returns int
language sql
immutable
parallel safe
as $$
  select case p_tier when 1 then 25 when 2 then 60 when 3 then 100 else 0 end;
$$;

create function public.clan_goal_shells(p_tier int)
returns int
language sql
immutable
parallel safe
as $$
  select case p_tier when 1 then 30 when 2 then 60 when 3 then 100 else 0 end;
$$;

create function public.clan_goal_egg(p_week int)
returns text
language sql
immutable
parallel safe
as $$
  select (array[
    'bognewt', 'gilded-magpie', 'glowmoth', 'reef-puffer', 'canopy-howler', 'highland-ibex'
  ])[((p_week % 6) + 6) % 6 + 1];
$$;

create function public.clan_size_bracket(p_members int)
returns text
language sql
immutable
parallel safe
as $$
  select case
    when greatest(1, least(5000, coalesce(p_members, 1))) <= 30 then 'small'
    when greatest(1, least(5000, coalesce(p_members, 1))) <= 100 then 'medium'
    when greatest(1, least(5000, coalesce(p_members, 1))) <= 500 then 'large'
    else 'huge'
  end;
$$;

-- ---------------------------------------------------------------------------
-- Tables

alter table public.profiles
  add column clan_left_at timestamptz;

create table public.clans (
  id uuid primary key default gen_random_uuid(),
  tribe_id text not null references public.tribes (id),
  name text not null check (public.clan_name_ok(name)),
  banner_seed text not null check (banner_seed ~ '^[0-9a-f]{32}$'),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null,
  member_count int not null default 1 check (member_count between 1 and 5000),
  active_members int not null default 1 check (active_members between 0 and 5000),
  cached_at timestamptz not null,
  unique (tribe_id, name)
);

create index clans_tribe_idx on public.clans (tribe_id, member_count);
create index clans_cached_idx on public.clans (cached_at);

create table public.clan_members (
  player_id uuid primary key references public.profiles (id) on delete cascade,
  clan_id uuid not null references public.clans (id) on delete cascade,
  rank text not null default 'member' check (rank in ('leader', 'officer', 'captain', 'member')),
  warband int not null default 1 check (warband between 1 and 1000),
  joined_at timestamptz not null,
  last_active_at timestamptz not null,
  week int not null,
  week_points int not null default 0 check (week_points >= 0),
  total_points bigint not null default 0 check (total_points >= 0),
  day_index int not null,
  day_points int not null default 0 check (day_points between 0 and 20)
);

create index clan_members_clan_idx on public.clan_members (clan_id, rank, warband);
create index clan_members_week_idx on public.clan_members (clan_id, week_points desc, total_points desc, joined_at, player_id);
create index clan_members_active_idx on public.clan_members (clan_id, last_active_at);
create unique index clan_members_one_leader_idx on public.clan_members (clan_id) where rank = 'leader';

create table public.clan_weeks (
  clan_id uuid not null references public.clans (id) on delete cascade,
  week int not null,
  progress int not null default 0 check (progress >= 0),
  target int not null check (target > 0),
  created_at timestamptz not null,
  primary key (clan_id, week)
);

create index clan_weeks_week_idx on public.clan_weeks (week);

create table public.clan_reward_claims (
  clan_id uuid not null references public.clans (id) on delete cascade,
  player_id uuid not null references public.profiles (id) on delete cascade,
  week int not null,
  tier smallint not null check (tier between 1 and 3),
  claimed_at timestamptz not null,
  primary key (clan_id, player_id, week, tier)
);

create index clan_reward_claims_player_idx on public.clan_reward_claims (player_id, week);

-- Permanent map labels named by the top clan when a Blight Heart breaks. One
-- name per cell, never edited or deleted. heart_id is intentionally not a FK:
-- old Blight Heart rows are pruned after eight weeks while the label stays.
create table public.landmark_names (
  id bigint generated always as identity primary key,
  cell smallint not null references public.blight_cells (cell),
  biome text not null check (biome in ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands')),
  name text not null check (char_length(name) between 3 and 40),
  clan_id uuid references public.clans (id) on delete set null,
  clan_name text not null check (char_length(clan_name) between 3 and 40),
  heart_id bigint,
  week int not null,
  created_at timestamptz not null,
  unique (cell)
);

create index landmark_names_clan_idx on public.landmark_names (clan_id);
create index landmark_names_created_idx on public.landmark_names (created_at desc, id desc);

alter table public.blight_heart_contributions
  add column clan_id uuid references public.clans (id) on delete set null;

create index blight_heart_contributions_clan_idx
  on public.blight_heart_contributions (heart_id, clan_id)
  where clan_id is not null;

alter table public.clans enable row level security;
alter table public.clan_members enable row level security;
alter table public.clan_weeks enable row level security;
alter table public.clan_reward_claims enable row level security;
alter table public.landmark_names enable row level security;

revoke all on table public.clans, public.clan_members, public.clan_weeks,
  public.clan_reward_claims, public.landmark_names
  from public, anon, authenticated;
grant all on table public.clans, public.clan_members, public.clan_weeks,
  public.clan_reward_claims, public.landmark_names
  to service_role;

-- ---------------------------------------------------------------------------
-- Internal helpers

-- Best successor to lead a clan: active first, then officer, captain, member;
-- most recently active, then longest joined, then player id.
create function public.clan_successor(p_clan_id uuid, p_exclude uuid, p_now timestamptz)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select m.player_id
    from public.clan_members m
   where m.clan_id = p_clan_id
     and (p_exclude is null or m.player_id <> p_exclude)
   order by (m.last_active_at >= p_now - interval '7 days') desc,
            case m.rank when 'officer' then 0 when 'captain' then 1 else 2 end,
            m.last_active_at desc,
            m.joined_at asc,
            m.player_id asc
   limit 1;
$$;

-- Rank within the clan's size bracket (same tribe, current week), ordered by
-- progress per active member, then total progress, then creation order.
create function public.clan_rank_json(p_clan_id uuid, p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with wk as (select public.clan_week_of(p_now) as week),
  target as (
    select c.* from public.clans c where c.id = p_clan_id
  ),
  base as (
    select c.id,
           c.created_at,
           public.clan_size_bracket(c.member_count) as bracket,
           coalesce(w.progress, 0) as progress,
           floor(coalesce(w.progress, 0) * 10000.0 / greatest(1, c.active_members))::int as rate_bp
      from public.clans c
      join target t on t.tribe_id = c.tribe_id
      left join public.clan_weeks w on w.clan_id = c.id and w.week = (select week from wk)
  ),
  ranked as (
    select b.*,
           row_number() over (
             partition by b.bracket
             order by b.rate_bp desc, b.progress desc, b.created_at asc, b.id asc
           )::int as rank
      from base b
  )
  select jsonb_build_object(
    'bracket', r.bracket,
    'rank', r.rank,
    'rate_bp', r.rate_bp,
    'progress', r.progress
  )
    from ranked r
   where r.id = p_clan_id;
$$;

create function public.clan_touch(p_user_id uuid, p_now timestamptz)
returns void
language sql
security definer
set search_path = public
as $$
  update public.clan_members
     set last_active_at = p_now
   where player_id = p_user_id
     and last_active_at < p_now - interval '1 hour';
$$;

-- Everything GET /me needs for the player's clan (or null + leave cooldown).
create function public.clan_for_player(p_user_id uuid, p_now timestamptz)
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

-- ---------------------------------------------------------------------------
-- Mutations

create function public.create_clan(p_user_id uuid, p_name text, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_week int := public.clan_week_of(p_now);
  v_id uuid;
  v_seed text;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.tribe_id is null then
    return jsonb_build_object('outcome', 'tribe_required');
  end if;
  if v_profile.created_at > p_now - interval '3 days' then
    return jsonb_build_object('outcome', 'account_too_new');
  end if;
  if exists (select 1 from public.clan_members where player_id = p_user_id) then
    return jsonb_build_object('outcome', 'already_in_clan');
  end if;
  if p_name is null or not public.clan_name_ok(p_name) then
    return jsonb_build_object('outcome', 'invalid_name');
  end if;
  perform pg_advisory_xact_lock(hashtext('wildweb.clan:' || v_profile.tribe_id));
  if exists (
    select 1 from public.clans where tribe_id = v_profile.tribe_id and name = p_name
  ) then
    return jsonb_build_object('outcome', 'name_taken');
  end if;

  v_seed := encode(extensions.gen_random_bytes(16), 'hex');
  insert into public.clans
    (tribe_id, name, banner_seed, created_by, created_at, member_count, active_members, cached_at)
  values
    (v_profile.tribe_id, p_name, v_seed, p_user_id, p_now, 1, 1, p_now)
  returning id into v_id;

  insert into public.clan_members
    (player_id, clan_id, rank, warband, joined_at, last_active_at, week, week_points,
     total_points, day_index, day_points)
  values
    (p_user_id, v_id, 'leader', 1, p_now, p_now, v_week, 0, 0,
     floor(extract(epoch from p_now) / 86400)::int, 0);

  insert into public.clan_weeks (clan_id, week, progress, target, created_at)
  values
    (v_id, v_week, 0, public.clan_goal_target(public.clan_week_goal_base(v_week), 1), p_now);

  return jsonb_build_object('outcome', 'created') || public.clan_for_player(p_user_id, p_now);
end;
$$;

create function public.join_clan(p_user_id uuid, p_clan_id uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_clan public.clans;
  v_week int := public.clan_week_of(p_now);
  v_warband int;
  v_existing int;
  v_rank text;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.tribe_id is null then
    return jsonb_build_object('outcome', 'tribe_required');
  end if;
  if v_profile.created_at > p_now - interval '3 days' then
    return jsonb_build_object('outcome', 'account_too_new');
  end if;
  if exists (select 1 from public.clan_members where player_id = p_user_id) then
    return jsonb_build_object('outcome', 'already_in_clan');
  end if;
  if v_profile.clan_left_at is not null
     and v_profile.clan_left_at + interval '24 hours' > p_now then
    return jsonb_build_object(
      'outcome', 'leave_cooldown',
      'retry_at', v_profile.clan_left_at + interval '24 hours'
    );
  end if;

  select * into v_clan from public.clans where id = p_clan_id for update;
  if not found then
    return jsonb_build_object('outcome', 'clan_not_found');
  end if;
  if v_clan.tribe_id <> v_profile.tribe_id then
    return jsonb_build_object('outcome', 'wrong_tribe');
  end if;
  if v_clan.member_count >= 5000 then
    return jsonb_build_object('outcome', 'clan_full');
  end if;

  select g.n into v_warband
    from generate_series(
      1,
      coalesce((select max(warband) from public.clan_members where clan_id = p_clan_id), 0) + 1
    ) as g(n)
    left join (
      select warband, count(*) as c
        from public.clan_members
       where clan_id = p_clan_id
       group by warband
    ) c on c.warband = g.n
   where coalesce(c.c, 0) < 12
   order by g.n
   limit 1;
  if v_warband is null then
    v_warband := coalesce(
      (select max(warband) from public.clan_members where clan_id = p_clan_id), 0
    ) + 1;
  end if;

  select count(*) into v_existing
    from public.clan_members
   where clan_id = p_clan_id and warband = v_warband;
  v_rank := case when v_existing = 0 then 'captain' else 'member' end;

  insert into public.clan_members
    (player_id, clan_id, rank, warband, joined_at, last_active_at, week, week_points,
     total_points, day_index, day_points)
  values
    (p_user_id, p_clan_id, v_rank, v_warband, p_now, p_now, v_week, 0, 0,
     floor(extract(epoch from p_now) / 86400)::int, 0);

  update public.clans
     set member_count = member_count + 1,
         active_members = least(5000, active_members + 1),
         cached_at = p_now
   where id = p_clan_id;

  insert into public.clan_weeks (clan_id, week, progress, target, created_at)
  values (
    p_clan_id, v_week, 0,
    public.clan_goal_target(
      public.clan_week_goal_base(v_week),
      greatest(1, v_clan.active_members + 1)
    ),
    p_now
  )
  on conflict (clan_id, week) do nothing;

  return jsonb_build_object('outcome', 'joined') || public.clan_for_player(p_user_id, p_now);
end;
$$;

create function public.leave_clan(p_user_id uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.clan_members;
  v_clan public.clans;
  v_successor uuid;
  v_remaining int;
begin
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  select * into v_member from public.clan_members where player_id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'not_in_clan');
  end if;
  select * into v_clan from public.clans where id = v_member.clan_id for update;

  update public.profiles set clan_left_at = p_now where id = p_user_id;
  delete from public.clan_members where player_id = p_user_id;

  if v_member.rank = 'leader' then
    v_successor := public.clan_successor(v_clan.id, p_user_id, p_now);
    if v_successor is not null then
      update public.clan_members set rank = 'leader' where player_id = v_successor;
    end if;
  end if;

  select count(*) into v_remaining from public.clan_members where clan_id = v_clan.id;
  if v_remaining = 0 then
    delete from public.clans where id = v_clan.id;
    return jsonb_build_object(
      'outcome', 'left',
      'disbanded', true,
      'clan_id', v_clan.id,
      'cooldown_until', p_now + interval '24 hours'
    );
  end if;

  update public.clans
     set member_count = greatest(1, member_count - 1),
         active_members = greatest(0, active_members - 1)
   where id = v_clan.id;

  return jsonb_build_object(
    'outcome', 'left',
    'disbanded', false,
    'clan_id', v_clan.id,
    'successor_id', v_successor,
    'cooldown_until', p_now + interval '24 hours'
  );
end;
$$;

-- Leader sets ranks; leader or officer moves members between warbands (max 12).
create function public.clan_manage_member(
  p_user_id uuid,
  p_target_id uuid,
  p_rank text,
  p_warband int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor public.clan_members;
  v_target public.clan_members;
  v_clan public.clans;
  v_warband int;
  v_rank text;
  v_cap int;
  v_count int;
begin
  select * into v_actor from public.clan_members where player_id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'not_in_clan');
  end if;
  select * into v_target from public.clan_members where player_id = p_target_id;
  if not found or v_target.clan_id <> v_actor.clan_id then
    return jsonb_build_object('outcome', 'member_not_found');
  end if;
  if p_rank is null and p_warband is null then
    return jsonb_build_object('outcome', 'bad_request');
  end if;
  if p_rank is not null then
    if v_actor.rank <> 'leader' then
      return jsonb_build_object('outcome', 'forbidden');
    end if;
    if p_rank not in ('officer', 'captain', 'member') then
      return jsonb_build_object('outcome', 'invalid_rank');
    end if;
    if v_target.rank = 'leader' then
      return jsonb_build_object('outcome', 'leader_locked');
    end if;
  end if;
  if p_warband is not null then
    if v_actor.rank not in ('leader', 'officer') then
      return jsonb_build_object('outcome', 'forbidden');
    end if;
    if v_target.rank = 'leader' and v_actor.rank <> 'leader' then
      return jsonb_build_object('outcome', 'forbidden');
    end if;
    if p_warband < 1 or p_warband > 1000 then
      return jsonb_build_object('outcome', 'bad_request');
    end if;
    if p_warband <> v_target.warband then
      select count(*) into v_count
        from public.clan_members
       where clan_id = v_actor.clan_id and warband = p_warband;
      if v_count >= 12 then
        return jsonb_build_object('outcome', 'warband_full');
      end if;
    end if;
  end if;

  select * into v_clan from public.clans where id = v_actor.clan_id;
  v_warband := coalesce(p_warband, v_target.warband);
  v_rank := coalesce(p_rank, v_target.rank);

  if p_rank = 'officer' then
    v_cap := greatest(1, floor(v_clan.member_count / 50.0))::int;
    select count(*) into v_count
      from public.clan_members
     where clan_id = v_actor.clan_id
       and rank = 'officer'
       and player_id <> p_target_id;
    if v_count >= v_cap then
      return jsonb_build_object('outcome', 'officer_cap');
    end if;
  end if;
  if p_rank = 'captain' then
    select count(*) into v_count
      from public.clan_members
     where clan_id = v_actor.clan_id
       and warband = v_warband
       and rank = 'captain'
       and player_id <> p_target_id;
    if v_count > 0 then
      return jsonb_build_object('outcome', 'captain_taken');
    end if;
  end if;
  if p_warband is not null and p_warband <> v_target.warband
     and v_target.rank = 'captain' then
    select count(*) into v_count
      from public.clan_members
     where clan_id = v_actor.clan_id
       and warband = v_warband
       and rank = 'captain'
       and player_id <> p_target_id;
    if v_count > 0 then
      v_rank := 'member';
    end if;
  end if;

  update public.clan_members
     set rank = v_rank, warband = v_warband
   where player_id = p_target_id;

  return jsonb_build_object(
    'outcome', 'updated',
    'player_id', p_target_id,
    'rank', v_rank,
    'warband', v_warband
  );
end;
$$;

-- Counts one verified action toward the current weekly clan goal. Contributions
-- only count after 24 h in the clan and up to 20 per member per UTC day.
create function public.note_clan_activity(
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
begin
  if p_kind is null or p_kind not in ('cleanse', 'heart', 'catch', 'scout', 'guard', 'tend') then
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
  if p_kind <> v_kind then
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

  return jsonb_build_object(
    'outcome', 'counted',
    'amount', v_amount,
    'progress', v_progress,
    'target', v_target,
    'day_points', v_day_points
  );
end;
$$;

create function public.clan_goal_claim(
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
      'egg_species', v_egg,
      'total_shells', v_profile.shells
    );
  end if;

  update public.profiles
     set shells = shells + v_shells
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
    'egg_species', v_egg,
    'total_shells', v_total,
    'progress', v_goal.progress,
    'threshold', v_threshold
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Views

create function public.clan_summary(p_user_id uuid, p_clan_id uuid, p_now timestamptz)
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
         where rc.clan_id = v_clan.id
           and rc.player_id = p_user_id
           and rc.week = v_week
      ), '[]'::jsonb)
    ),
    'contributors', v_contributors,
    'named_regions', v_regions,
    'me', v_me
  );
end;
$$;

create function public.clan_roster(
  p_user_id uuid,
  p_clan_id uuid,
  p_page int,
  p_query text,
  p_now timestamptz
)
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
  v_page int := greatest(1, least(200, coalesce(p_page, 1)));
  v_query text := lower(btrim(coalesce(p_query, '')));
  v_total int;
  v_members jsonb;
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
  if not found then
    return jsonb_build_object('outcome', 'not_member');
  end if;
  perform public.clan_touch(p_user_id, p_now);

  select count(*) into v_total
    from public.clan_members m
    join public.profiles p on p.id = m.player_id
   where m.clan_id = v_clan.id
     and (v_query = '' or strpos(lower(p.display_name), v_query) > 0);

  select coalesce(jsonb_agg(jsonb_build_object(
    'player_id', x.player_id,
    'display_name', x.display_name,
    'rank', x.rank,
    'warband', x.warband,
    'joined_at', x.joined_at,
    'week_points', x.week_points,
    'active', x.active
  ) order by x.rank_order, x.week_points desc, x.joined_at asc, x.player_id asc), '[]'::jsonb)
    into v_members
    from (
      select m.player_id, p.display_name, m.rank, m.warband, m.joined_at,
             case when m.week = v_week then m.week_points else 0 end as week_points,
             (m.last_active_at >= p_now - interval '7 days') as active,
             case m.rank when 'leader' then 0 when 'officer' then 1 when 'captain' then 2 else 3 end as rank_order
        from public.clan_members m
        join public.profiles p on p.id = m.player_id
       where m.clan_id = v_clan.id
         and (v_query = '' or strpos(lower(p.display_name), v_query) > 0)
       order by rank_order, week_points desc, m.joined_at asc, m.player_id asc
       limit 25 offset (v_page - 1) * 25
    ) x;

  return jsonb_build_object(
    'outcome', 'ok',
    'page', v_page,
    'page_size', 25,
    'total', v_total,
    'members', v_members
  );
end;
$$;

create function public.clan_list(
  p_user_id uuid,
  p_query text,
  p_page int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_week int := public.clan_week_of(p_now);
  v_page int := greatest(1, least(200, coalesce(p_page, 1)));
  v_query text := lower(btrim(coalesce(p_query, '')));
  v_total int;
  v_clans jsonb;
begin
  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.tribe_id is null then
    return jsonb_build_object('outcome', 'tribe_required');
  end if;

  with base as (
    select c.id, c.tribe_id, c.name, c.banner_seed, c.created_at,
           c.member_count, c.active_members,
           public.clan_size_bracket(c.member_count) as bracket,
           coalesce(w.progress, 0) as progress,
           coalesce(
             w.target,
             public.clan_goal_target(
               public.clan_week_goal_base(v_week),
               greatest(1, c.active_members)
             )
           ) as target,
           floor(
             coalesce(w.progress, 0) * 10000.0 / greatest(1, c.active_members)
           )::int as rate_bp
      from public.clans c
      left join public.clan_weeks w on w.clan_id = c.id and w.week = v_week
     where c.tribe_id = v_profile.tribe_id
  ),
  ranked as (
    select b.*,
           row_number() over (
             partition by b.bracket
             order by b.rate_bp desc, b.progress desc, b.created_at asc, b.id asc
           )::int as rank
      from base b
  ),
  filtered as (
    select r.* from ranked r
     where v_query = '' or strpos(lower(r.name), v_query) > 0
  )
  select
    (select count(*)::int from filtered),
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', f.id,
        'tribe_id', f.tribe_id,
        'name', f.name,
        'banner_seed', f.banner_seed,
        'created_at', f.created_at,
        'member_count', f.member_count,
        'active_members', f.active_members,
        'bracket', f.bracket,
        'rank', f.rank,
        'rate_bp', f.rate_bp,
        'goal', jsonb_build_object(
          'week', v_week,
          'kind', public.clan_week_goal_kind(v_week),
          'progress', f.progress,
          'target', f.target
        )
      ) order by
        case f.bracket when 'small' then 1 when 'medium' then 2 when 'large' then 3 else 4 end,
        f.rank,
        f.id
      )
      from (
        select * from filtered
         order by
           case bracket when 'small' then 1 when 'medium' then 2 when 'large' then 3 else 4 end,
           rank,
           id
         limit 20 offset (v_page - 1) * 20
      ) f
    ), '[]'::jsonb)
  into v_total, v_clans;

  return jsonb_build_object(
    'outcome', 'ok',
    'page', v_page,
    'page_size', 20,
    'total', v_total,
    'clans', v_clans
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Hourly tick (called inside world_tick): cache member totals, reset weekly
-- member scores, scale the current weekly goal target and pass leadership.

create function public.clan_tick(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_week int := public.clan_week_of(p_now);
  v_row record;
  v_successor uuid;
  v_successors int := 0;
  v_clans int := 0;
begin
  delete from public.clans c
   where not exists (select 1 from public.clan_members m where m.clan_id = c.id);

  update public.clans c
     set member_count = a.total,
         active_members = a.active,
         cached_at = p_now
    from (
      select c2.id,
             count(m.player_id)::int as total,
             count(m.player_id) filter (
               where m.last_active_at >= p_now - interval '7 days'
             )::int as active
        from public.clans c2
        left join public.clan_members m on m.clan_id = c2.id
       group by c2.id
    ) a
   where c.id = a.id and a.total > 0;

  update public.clan_members
     set week_points = 0, week = v_week
   where week <> v_week;

  insert into public.clan_weeks (clan_id, week, progress, target, created_at)
  select c.id,
         v_week,
         0,
         public.clan_goal_target(
           public.clan_week_goal_base(v_week),
           greatest(1, c.active_members)
         ),
         p_now
    from public.clans c
  on conflict (clan_id, week) do update set target = excluded.target;

  for v_row in
    select m.clan_id, m.player_id
      from public.clan_members m
     where m.rank = 'leader'
       and m.last_active_at < p_now - interval '14 days'
  loop
    v_successor := public.clan_successor(v_row.clan_id, v_row.player_id, p_now);
    if v_successor is not null then
      update public.clan_members
         set rank = 'member'
       where clan_id = v_row.clan_id and player_id = v_row.player_id;
      update public.clan_members
         set rank = 'leader'
       where clan_id = v_row.clan_id and player_id = v_successor;
      v_successors := v_successors + 1;
    end if;
  end loop;

  select count(*) into v_clans from public.clans;
  return jsonb_build_object('outcome', 'ok', 'week', v_week, 'clans', v_clans, 'successors', v_successors);
end;
$$;

-- world_tick (0022) with the clan step: same pulse, plus hourly clan totals.
create or replace function public.world_tick(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hour_index bigint := floor(extract(epoch from p_now) / 3600)::bigint;
  v_hour timestamptz := to_timestamp(v_hour_index * 3600);
  v_block bigint := floor(v_hour_index / 3.0)::bigint;
  v_day bigint := floor(v_hour_index / 24.0)::bigint;
  v_row public.world_pulses;
  v_prev public.world_pulses;
  v_seed text;
  v_weather jsonb;
  v_day_state jsonb;
  v_attempts int;
  v_catches int;
  v_blight jsonb;
  v_abundance jsonb;
begin
  select * into v_row from public.world_pulses where hour = v_hour;
  if found then
    return public.world_pulse_json(v_row);
  end if;

  perform pg_advisory_xact_lock(hashtext('wildweb.world_tick'));

  select * into v_row from public.world_pulses where hour = v_hour;
  if found then
    return public.world_pulse_json(v_row);
  end if;

  if exists (select 1 from public.world_pulses where hour > v_hour) then
    return null;
  end if;

  select * into v_prev
    from public.world_pulses
   where hour < v_hour
   order by hour desc
   limit 1;

  v_seed := encode(extensions.gen_random_bytes(16), 'hex');

  if v_prev.hour is not null and (v_prev.state -> 'weather' ->> 'block')::bigint = v_block then
    v_weather := v_prev.state -> 'weather';
  else
    v_weather := jsonb_build_object(
      'block', v_block,
      'seed', v_seed,
      'prev', coalesce(v_prev.state -> 'weather' ->> 'seed', v_seed)
    );
  end if;

  if v_prev.hour is not null and (v_prev.state -> 'day' ->> 'index')::bigint = v_day then
    v_day_state := v_prev.state -> 'day';
  else
    v_day_state := jsonb_build_object('index', v_day, 'seed', v_seed);
  end if;

  select count(*)::int, (count(*) filter (where caught))::int
    into v_attempts, v_catches
    from public.encounter_attempts
   where attempted_at >= v_hour - interval '1 hour'
     and attempted_at < v_hour;

  v_blight := public.blight_tick(v_hour_index, v_seed, v_prev.state -> 'blight', p_now);

  v_abundance := public.abundance_tick(
    v_prev.state -> 'abundance', v_hour - interval '1 hour', v_hour
  );

  perform public.clan_tick(p_now);

  insert into public.world_pulses (hour, seed, state)
  values (
    v_hour,
    v_seed,
    jsonb_build_object(
      'v', 1,
      'weather', v_weather,
      'day', v_day_state,
      'activity', jsonb_build_object('attempts', v_attempts, 'catches', v_catches),
      'blight', v_blight
    ) || case
      when v_abundance = '{}'::jsonb then '{}'::jsonb
      else jsonb_build_object('abundance', v_abundance)
    end
  );

  delete from public.world_pulses where hour <= v_hour - interval '48 hours';

  select * into v_row from public.world_pulses where hour = v_hour;
  return public.world_pulse_json(v_row);
end;
$$;

-- ---------------------------------------------------------------------------
-- Blight Heart clan credit

create function public.clan_credit_for_heart(p_heart_id bigint)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with credit as (
    select hc.clan_id,
           sum(hc.damage)::int as damage,
           count(distinct hc.player_id)::int as contributors,
           c.name as clan_name,
           c.member_count,
           c.active_members,
           public.clan_size_bracket(c.member_count) as bracket,
           floor(
             sum(hc.damage) * 10000.0 / greatest(1, c.active_members)
           )::int as rate_bp
      from public.blight_heart_contributions hc
      join public.clans c on c.id = hc.clan_id
     where hc.heart_id = p_heart_id
       and hc.clan_id is not null
     group by hc.clan_id, c.name, c.member_count, c.active_members
  ),
  ranked as (
    select credit.*,
           row_number() over (
             partition by bracket
             order by rate_bp desc, damage desc, clan_name asc, clan_id asc
           )::int as bracket_rank,
           row_number() over (
             order by rate_bp desc, damage desc, clan_name asc, clan_id asc
           )::int as rank
      from credit
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'clan_id', r.clan_id,
    'clan_name', r.clan_name,
    'damage', r.damage,
    'contributors', r.contributors,
    'active_members', r.active_members,
    'member_count', r.member_count,
    'bracket', r.bracket,
    'bracket_rank', r.bracket_rank,
    'rank', r.rank,
    'rate_bp', r.rate_bp
  ) order by r.rank), '[]'::jsonb)
  from ranked r;
$$;

create or replace function public.blight_cleanse(
  p_user_id uuid,
  p_cell int,
  p_heart_id bigint,
  p_cost int,
  p_now timestamptz,
  p_interval_ms int,
  p_daily_cap int,
  p_clear_points int,
  p_heart_damage int,
  p_reward_species jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_week int := floor(extract(epoch from p_now) / 3600 / 168)::int;
  v_day int := floor(extract(epoch from p_now) / 86400)::int;
  v_contrib public.blight_contributions;
  v_heart public.blight_hearts;
  v_energy jsonb;
  v_points int;
  v_damage int := 0;
  v_rewarded int := 0;
  v_profile public.profiles;
  v_clan_id uuid;
  v_clan_credit jsonb := '[]'::jsonb;
  v_named_region jsonb;
  v_top_clan_id uuid;
  v_top_clan_name text;
begin
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  select * into v_contrib from public.blight_contributions where player_id = p_user_id and week = v_week;
  if found then
    if v_contrib.last_at > p_now - make_interval(secs => (p_interval_ms / 1000.0)::double precision) then
      return jsonb_build_object(
        'outcome', 'throttled',
        'retry_at', v_contrib.last_at + make_interval(secs => (p_interval_ms / 1000.0)::double precision)
      );
    end if;
    if v_contrib.day_index = v_day and v_contrib.day_count >= p_daily_cap then
      return jsonb_build_object('outcome', 'daily_cap');
    end if;
  end if;

  if p_heart_id is null then
    if not exists (select 1 from public.blight_cells where cell = p_cell) then
      return jsonb_build_object('outcome', 'not_blighted');
    end if;
    if exists (
      select 1 from public.blight_hearts
       where cell = p_cell and week = v_week and defeated_at is null
    ) then
      return jsonb_build_object('outcome', 'heart_cell');
    end if;
    select points into v_points from public.blight_cell_points where cell = p_cell for update;
    if coalesce(v_points, 0) >= p_clear_points then
      return jsonb_build_object('outcome', 'cell_cleansing', 'cell', p_cell, 'points', v_points);
    end if;
  else
    select * into v_heart from public.blight_hearts where id = p_heart_id for update;
    if not found or v_heart.week <> v_week or v_heart.defeated_at is not null then
      return jsonb_build_object('outcome', 'heart_gone');
    end if;
    -- Clan credit applies to strikes by members who joined at least 24 h ago.
    select m.clan_id into v_clan_id
      from public.clan_members m
     where m.player_id = p_user_id
       and m.joined_at <= p_now - interval '24 hours';
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  if p_heart_id is null then
    insert into public.blight_cell_points (cell, points, updated_at)
    values (p_cell, 1, p_now)
    on conflict (cell) do update
       set points = public.blight_cell_points.points + 1, updated_at = p_now
    returning points into v_points;
  else
    v_damage := least(p_heart_damage, v_heart.hp);
    update public.blight_hearts
       set hp = hp - v_damage,
           defeated_at = case when hp - v_damage = 0 then p_now else null end
     where id = p_heart_id
     returning * into v_heart;
    insert into public.blight_heart_contributions (heart_id, player_id, damage, strikes, clan_id)
    values (p_heart_id, p_user_id, v_damage, 1, v_clan_id)
    on conflict (heart_id, player_id) do update
       set damage = public.blight_heart_contributions.damage + v_damage,
           strikes = public.blight_heart_contributions.strikes + 1,
           clan_id = coalesce(public.blight_heart_contributions.clan_id, excluded.clan_id);
  end if;

  insert into public.blight_contributions as bc
    (player_id, week, cleanses, cell_points, heart_damage, day_index, day_count, last_at)
  values (
    p_user_id, v_week, 1,
    case when p_heart_id is null then 1 else 0 end,
    v_damage, v_day, 1, p_now
  )
  on conflict (player_id, week) do update
     set cleanses = bc.cleanses + 1,
         cell_points = bc.cell_points + excluded.cell_points,
         heart_damage = bc.heart_damage + excluded.heart_damage,
         day_count = case when bc.day_index = v_day then bc.day_count + 1 else 1 end,
         day_index = v_day,
         last_at = p_now;

  -- The heart broke: everyone who struck it gets an egg of the biome's native
  -- species and a full energy bar. Rows are touched in id order. Contributing
  -- clans are ranked per active member in size brackets; the top clan names the
  -- cleansed region from curated words (a permanent landmark_names row).
  if p_heart_id is not null and v_heart.defeated_at is not null then
    update public.blight_heart_contributions
       set rewarded = true
     where heart_id = p_heart_id and not rewarded;
    get diagnostics v_rewarded = row_count;
    insert into public.eggs (owner_id, species_id, domain, found_at)
    select hc.player_id, p_reward_species ->> v_heart.biome, 'blight:heart:' || p_heart_id, p_now
      from public.blight_heart_contributions hc
     where hc.heart_id = p_heart_id and p_reward_species ? v_heart.biome
     order by hc.player_id;
    update public.profiles p
       set energy = 12, energy_updated_at = p_now
      from (
        select hc.player_id from public.blight_heart_contributions hc
         where hc.heart_id = p_heart_id order by hc.player_id
      ) w
     where p.id = w.player_id;

    v_clan_credit := public.clan_credit_for_heart(p_heart_id);
    select (x ->> 'clan_id')::uuid, x ->> 'clan_name'
      into v_top_clan_id, v_top_clan_name
      from jsonb_array_elements(v_clan_credit) x
     where (x ->> 'rank')::int = 1
     limit 1;
    if v_top_clan_id is not null then
      insert into public.landmark_names
        (cell, biome, name, clan_id, clan_name, heart_id, week, created_at)
      values (
        v_heart.cell,
        v_heart.biome,
        public.clan_region_name(v_heart.id, v_heart.cell, v_top_clan_id),
        v_top_clan_id,
        v_top_clan_name,
        v_heart.id,
        v_week,
        p_now
      )
      on conflict (cell) do nothing;
    end if;
    select jsonb_build_object(
      'name', l.name,
      'clan_id', l.clan_id,
      'clan_name', l.clan_name,
      'cell', l.cell,
      'biome', l.biome,
      'heart_id', l.heart_id,
      'week', l.week,
      'created_at', l.created_at
    )
      into v_named_region
      from public.landmark_names l
     where l.cell = v_heart.cell;
  end if;

  select * into v_profile from public.profiles where id = p_user_id;

  return jsonb_build_object(
    'outcome', case when p_heart_id is null then 'cleansed' else 'struck' end,
    'cell', case when p_heart_id is null then p_cell else v_heart.cell end,
    'points', v_points,
    'heart', case when p_heart_id is null then null else jsonb_build_object(
      'id', v_heart.id, 'cell', v_heart.cell, 'biome', v_heart.biome,
      'hp', v_heart.hp, 'max_hp', v_heart.max_hp, 'defeated_at', v_heart.defeated_at
    ) end,
    'damage', v_damage,
    'rewarded', v_rewarded,
    'clan_credit', v_clan_credit,
    'named_region', v_named_region,
    'energy', v_profile.energy,
    'energy_updated_at', v_profile.energy_updated_at
  );
end;
$$;

create or replace function public.blight_status(p_user_id uuid, p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with wk as (select floor(extract(epoch from p_now) / 3600 / 168)::int as week)
  select jsonb_build_object(
    'week', (select week from wk),
    'hearts', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', h.id, 'cell', h.cell, 'biome', h.biome, 'hp', h.hp, 'max_hp', h.max_hp,
        'defeated_at', h.defeated_at,
        'contributors', (select count(*) from public.blight_heart_contributions x where x.heart_id = h.id),
        'my_damage', coalesce(hc.damage, 0),
        'rewarded', coalesce(hc.rewarded, false),
        'clans', public.clan_credit_for_heart(h.id),
        'landmark', (
          select jsonb_build_object(
            'name', l.name,
            'clan_id', l.clan_id,
            'clan_name', l.clan_name,
            'cell', l.cell,
            'biome', l.biome,
            'heart_id', l.heart_id,
            'week', l.week
          )
            from public.landmark_names l
           where l.cell = h.cell
        )
      ) order by h.id), '[]'::jsonb)
        from public.blight_hearts h
        left join public.blight_heart_contributions hc
          on hc.heart_id = h.id and hc.player_id = p_user_id
       where h.week = (select week from wk)
    ),
    'me', (
      select jsonb_build_object(
        'cleanses', coalesce(c.cleanses, 0),
        'cell_points', coalesce(c.cell_points, 0),
        'heart_damage', coalesce(c.heart_damage, 0),
        'today', case when c.day_index = floor(extract(epoch from p_now) / 86400)::int
                      then c.day_count else 0 end
      )
        from (select 1) one
        left join public.blight_contributions c
          on c.player_id = p_user_id and c.week = (select week from wk)
    )
  );
$$;

-- ---------------------------------------------------------------------------
-- Grants: all new functions are service-role only.

revoke execute on function public.clan_name_ok(text) from public, anon, authenticated;
revoke execute on function public.clan_region_name(bigint, int, uuid) from public, anon, authenticated;
revoke execute on function public.clan_week_of(timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_week_goal_kind(int) from public, anon, authenticated;
revoke execute on function public.clan_week_goal_base(int) from public, anon, authenticated;
revoke execute on function public.clan_goal_target(int, int) from public, anon, authenticated;
revoke execute on function public.clan_goal_share(int) from public, anon, authenticated;
revoke execute on function public.clan_goal_shells(int) from public, anon, authenticated;
revoke execute on function public.clan_goal_egg(int) from public, anon, authenticated;
revoke execute on function public.clan_size_bracket(int) from public, anon, authenticated;
revoke execute on function public.clan_successor(uuid, uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_rank_json(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_touch(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_for_player(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.create_clan(uuid, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.join_clan(uuid, uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.leave_clan(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_manage_member(uuid, uuid, text, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.note_clan_activity(uuid, text, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.clan_goal_claim(uuid, int, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.clan_summary(uuid, uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_roster(uuid, uuid, int, text, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.clan_list(uuid, text, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.clan_tick(timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_credit_for_heart(bigint) from public, anon, authenticated;
revoke execute on function public.blight_cleanse(uuid, int, bigint, int, timestamptz, int, int, int, int, jsonb)
  from public, anon, authenticated;
revoke execute on function public.blight_status(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.world_tick(timestamptz) from public, anon, authenticated;

grant execute on function public.clan_name_ok(text) to service_role;
grant execute on function public.clan_region_name(bigint, int, uuid) to service_role;
grant execute on function public.clan_week_of(timestamptz) to service_role;
grant execute on function public.clan_week_goal_kind(int) to service_role;
grant execute on function public.clan_week_goal_base(int) to service_role;
grant execute on function public.clan_goal_target(int, int) to service_role;
grant execute on function public.clan_goal_share(int) to service_role;
grant execute on function public.clan_goal_shells(int) to service_role;
grant execute on function public.clan_goal_egg(int) to service_role;
grant execute on function public.clan_size_bracket(int) to service_role;
grant execute on function public.clan_successor(uuid, uuid, timestamptz) to service_role;
grant execute on function public.clan_rank_json(uuid, timestamptz) to service_role;
grant execute on function public.clan_touch(uuid, timestamptz) to service_role;
grant execute on function public.clan_for_player(uuid, timestamptz) to service_role;
grant execute on function public.create_clan(uuid, text, timestamptz) to service_role;
grant execute on function public.join_clan(uuid, uuid, timestamptz) to service_role;
grant execute on function public.leave_clan(uuid, timestamptz) to service_role;
grant execute on function public.clan_manage_member(uuid, uuid, text, int, timestamptz) to service_role;
grant execute on function public.note_clan_activity(uuid, text, int, timestamptz) to service_role;
grant execute on function public.clan_goal_claim(uuid, int, int, timestamptz) to service_role;
grant execute on function public.clan_summary(uuid, uuid, timestamptz) to service_role;
grant execute on function public.clan_roster(uuid, uuid, int, text, timestamptz) to service_role;
grant execute on function public.clan_list(uuid, text, int, timestamptz) to service_role;
grant execute on function public.clan_tick(timestamptz) to service_role;
grant execute on function public.clan_credit_for_heart(bigint) to service_role;
grant execute on function public.blight_cleanse(uuid, int, bigint, int, timestamptz, int, int, int, int, jsonb)
  to service_role;
grant execute on function public.blight_status(uuid, timestamptz) to service_role;
grant execute on function public.world_tick(timestamptz) to service_role;
