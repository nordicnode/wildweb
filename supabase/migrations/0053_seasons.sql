-- Seasons v1 (ADR-0161).
--
-- A season is four weeks from 2027-01-04 00:00 UTC. Each season opens with a
-- land-rush reset of dens (every den returns to unowned and guards come home;
-- creatures are never deleted or harmed) and closes with an archive of the
-- standings and rewards: a title plate per player, a victory title plus a
-- prestige star for the winning tribe, and a champion title plus a star for
-- the top 10 Renown players. Renown comes from every action, capped per UTC
-- day (60).

create table public.seasons (
  number int primary key,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  archived_at timestamptz,
  winner_tribe text references public.tribes (id),
  scores jsonb,
  created_at timestamptz not null default now()
);

create table public.season_renown_days (
  player_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  renown int not null default 0 check (renown >= 0),
  primary key (player_id, day)
);

create table public.player_titles (
  id bigserial primary key,
  player_id uuid not null references public.profiles (id) on delete cascade,
  season_number int not null,
  kind text not null check (kind in ('veteran', 'victor', 'champion')),
  title text not null,
  awarded_at timestamptz not null default now(),
  unique (player_id, season_number, kind)
);

alter table public.seasons enable row level security;
alter table public.season_renown_days enable row level security;
alter table public.player_titles enable row level security;
revoke all on public.seasons from anon, authenticated;
revoke all on public.season_renown_days from anon, authenticated;
revoke all on public.player_titles from anon, authenticated;
grant select, insert, update, delete on public.seasons to service_role;
grant select, insert, update, delete on public.season_renown_days to service_role;
grant select, insert, update, delete on public.player_titles to service_role;
grant usage, select on sequence public.player_titles_id_seq to service_role;

alter table public.profiles
  add column renown int not null default 0 check (renown >= 0);
alter table public.profiles
  add column prestige int not null default 0 check (prestige >= 0);

-- Season 1 starts at the anchor; the number is 1-based and never below 1.
create or replace function public.season_number_at(p_now timestamptz)
returns int
language sql
immutable
as $$
  select greatest(
    1,
    floor(extract(epoch from (p_now - timestamptz '2027-01-04 00:00:00+00')) / 2419200)::int + 1
  );
$$;

-- Adds Renown for one action, honouring the daily cap (60 per UTC day).
-- Returns how much was actually added.
create or replace function public.season_add_renown(
  p_user_id uuid,
  p_amount int,
  p_now timestamptz
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date;
  v_used int;
  v_grant int;
begin
  if p_amount is null or p_amount <= 0 then
    return 0;
  end if;
  -- Lock the profile row so two concurrent actions cannot both see the same
  -- day's total and overshoot the cap.
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return 0;
  end if;
  v_day := (p_now at time zone 'UTC')::date;
  select coalesce(sum(renown), 0)::int into v_used
    from public.season_renown_days
   where player_id = p_user_id
     and day = v_day;
  v_grant := least(p_amount, greatest(0, 60 - v_used));
  if v_grant <= 0 then
    return 0;
  end if;
  update public.profiles set renown = renown + v_grant where id = p_user_id;
  if not found then
    return 0;
  end if;
  insert into public.season_renown_days (player_id, day, renown)
  values (p_user_id, v_day, v_grant)
  on conflict (player_id, day)
    do update set renown = public.season_renown_days.renown + excluded.renown;
  return v_grant;
end;
$$;

-- The daily season tick: archives every finished season (standings, winner
-- tribe, titles, prestige) and opens a new one with the land-rush reset.
create or replace function public.season_apply_tick(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_number int;
  v_start timestamptz;
  v_end timestamptz;
  v_old record;
  v_winner text;
  v_scores jsonb;
  v_started boolean := false;
  v_archived int[] := '{}';
  v_top record;
  v_rank int;
begin
  -- One tick at a time: a concurrent or retried run must never double-award.
  perform pg_advisory_xact_lock(hashtext('season_apply_tick'));

  -- 1. Archive any finished, unarchived season from the standings before the reset.
  for v_old in
    select * from public.seasons
     where ends_at <= p_now and archived_at is null
     order by number
  loop
    with totals as (
      select s.tribe, sum(s.strength) as strength
        from public.tribe_biome_strength(p_now) s
       group by s.tribe
    ), all_tribes as (
      select total.strength as total from (
        select sum(strength) as strength from totals
      ) total
    )
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'tribe', t.tribe,
          'score', round(t.strength)::int,
          'shareBp', case when a.total > 0 then round(t.strength / a.total * 10000)::int else 0 end
        )
        order by t.strength desc, t.tribe asc
      ),
      '[]'::jsonb
    )
      into v_scores
      from totals t cross join all_tribes a;

    select tribe into v_winner
      from (
        select s.tribe, sum(s.strength) as strength
          from public.tribe_biome_strength(p_now) s
         group by s.tribe
      ) t
     order by t.strength desc, t.tribe asc
     limit 1;

    -- Every player who took part gets the veteran title.
    insert into public.player_titles (player_id, season_number, kind, title, awarded_at)
    select p.id, v_old.number, 'veteran', 'Season ' || v_old.number || ' Explorer', p_now
      from public.profiles p
     where p.renown >= 1
    on conflict (player_id, season_number, kind) do nothing;

    -- The winning tribe's members get a victory title and a prestige star.
    -- The star is added only when the title row is actually inserted, so a
    -- retried or concurrent tick never double-stars.
    if v_winner is not null then
      for v_top in
        select p.id
          from public.profiles p
         where p.renown >= 1
           and p.tribe_id = v_winner
      loop
        insert into public.player_titles (player_id, season_number, kind, title, awarded_at)
        values (v_top.id, v_old.number, 'victor', 'Season ' || v_old.number || ' Victor', p_now)
        on conflict (player_id, season_number, kind) do nothing;
        if found then
          update public.profiles set prestige = prestige + 1 where id = v_top.id;
        end if;
      end loop;
    end if;

    -- Top 10 Renown players get the champion title and a prestige star.
    v_rank := 0;
    for v_top in
      select p.id, p.renown
        from public.profiles p
       where p.renown > 0
       order by p.renown desc, p.id asc
       limit 10
    loop
      v_rank := v_rank + 1;
      insert into public.player_titles (player_id, season_number, kind, title, awarded_at)
      values (v_top.id, v_old.number, 'champion', 'Season ' || v_old.number || ' Champion', p_now)
      on conflict (player_id, season_number, kind) do nothing;
      if found then
        update public.profiles
           set prestige = prestige + 1
         where id = v_top.id;
      end if;
    end loop;

    update public.seasons
       set archived_at = p_now,
           winner_tribe = v_winner,
           scores = jsonb_build_object('tribes', v_scores)
     where number = v_old.number;
    v_archived := array_append(v_archived, v_old.number);
  end loop;

  -- 2. Open the current season if it has no row yet (the land rush).
  v_number := public.season_number_at(p_now);
  v_start := timestamptz '2027-01-04 00:00:00+00' + make_interval(secs => (v_number - 1) * 2419200);
  v_end := v_start + interval '28 days';
  -- Never open a season before its anchor: running the cron early must not
  -- wipe dens and Renown days ahead of the start.
  if p_now >= v_start and not exists (select 1 from public.seasons where number = v_number) then
    insert into public.seasons (number, starts_at, ends_at) values (v_number, v_start, v_end);
    -- Land rush: guards return home (creatures are never deleted), dens unown.
    update public.creatures set status = 'home' where status = 'posted';
    delete from public.den_guards;
    update public.dens
       set owner_tribe = null,
           strength = 0,
           updated_at = p_now,
           held_since = null
     where owner_tribe is not null;
    update public.profiles set renown = 0 where renown <> 0;
    v_started := true;
  end if;

  return jsonb_build_object(
    'season', v_number,
    'started', v_started,
    'archived', to_jsonb(v_archived)
  );
end;
$$;

-- Public season state (GET /season): clock, territory scores, top 10 and the archive.
create or replace function public.season_state(p_now timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_number int;
  v_start timestamptz;
  v_end timestamptz;
  v_phase text;
  v_tribes jsonb;
  v_top jsonb;
  v_archive jsonb;
begin
  v_number := public.season_number_at(p_now);
  v_start := timestamptz '2027-01-04 00:00:00+00' + make_interval(secs => (v_number - 1) * 2419200);
  v_end := v_start + interval '28 days';
  v_phase := case
    when p_now < v_start then 'upcoming'
    when p_now - v_start < interval '24 hours' then 'land-rush'
    when v_end - p_now <= interval '72 hours' then 'final-72h'
    else 'open'
  end;

  with totals as (
    select s.tribe, sum(s.strength) as strength
      from public.tribe_biome_strength(p_now) s
     group by s.tribe
  ), all_tribes as (
    select coalesce(sum(strength), 0) as total from totals
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'tribe', t.tribe,
        'score', round(t.strength)::int,
        'shareBp', case when a.total > 0 then round(t.strength / a.total * 10000)::int else 0 end
      )
      order by t.strength desc, t.tribe asc
    ),
    '[]'::jsonb
  )
    into v_tribes
    from totals t cross join all_tribes a;

  select coalesce(
    jsonb_agg(
      jsonb_build_object('name', p.display_name, 'renown', p.renown, 'tribe', p.tribe_id)
      order by p.renown desc, p.id asc
    ),
    '[]'::jsonb
  )
    into v_top
    from (
      select id, display_name, renown, tribe_id
        from public.profiles
       where renown > 0
       order by renown desc, id asc
       limit 10
    ) p;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'number', s.number,
        'winnerTribe', s.winner_tribe,
        'scores', coalesce(s.scores, '{}'::jsonb),
        'endedAt', s.ends_at
      )
      order by s.number desc
    ),
    '[]'::jsonb
  )
    into v_archive
    from (
      select number, winner_tribe, scores, ends_at
        from public.seasons
       where archived_at is not null
       order by number desc
       limit 5
    ) s;

  return jsonb_build_object(
    'number', v_number,
    'startsAt', v_start,
    'endsAt', v_end,
    'phase', v_phase,
    'renownDailyCap', 60,
    'tribes', v_tribes,
    'top', v_top,
    'archive', v_archive
  );
end;
$$;

-- The titles a player has earned, newest season first (GET /me).
create or replace function public.player_titles_list(p_user_id uuid)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(title order by season_number desc, kind asc), '{}'::text[])
    from public.player_titles
   where player_id = p_user_id;
$$;

revoke execute on function public.season_number_at(timestamptz) from public, anon, authenticated;
revoke execute on function public.player_titles_list(uuid) from public, anon, authenticated;
revoke execute on function public.season_add_renown(uuid, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.season_apply_tick(timestamptz) from public, anon, authenticated;
revoke execute on function public.season_state(timestamptz) from public, anon, authenticated;
grant execute on function public.season_add_renown(uuid, int, timestamptz) to service_role;
grant execute on function public.season_apply_tick(timestamptz) to service_role;
grant execute on function public.season_state(timestamptz) to service_role;
grant execute on function public.player_titles_list(uuid) to service_role;
