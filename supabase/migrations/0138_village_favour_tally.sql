-- Wildweb living villages C12: tribe favour in the season territory score
-- (ADR-0548; docs/design/living-villages.md decision 11, reasons.md §4.6).
--
-- Each village whose current-week favour has a favoured tribe (strict leader,
-- at least 10 points) adds 0.25 to that tribe's season territory score, and
-- the whole favour contribution is capped at 20% of the tribe's own territory
-- score (its live den strength). Favour can amplify a tribe's standing, never
-- carry it from nothing: a tribe holding no dens gains nothing from it.
--
-- season_state (GET /season) and the season archive/winner in
-- season_apply_tick now read tribe_season_scores, which is the old
-- tribe_biome_strength total plus that capped bonus. With no favoured village
-- (every fresh week, before 10 points are earned) the numbers are identical to
-- before this migration. Weekly biome control (biome_control_tally) still
-- ranks by den strength only: favour is a season score, not a controller.
--
-- Deploy order: apply 0137 then 0138 before the Worker that ships the favour
-- route. No data is moved. This file recreates season_apply_tick, so it
-- carries migration 0089's rollover resets (ADR-0361) and must apply after
-- 0089, which the numeric deploy order already guarantees.

-- Villages with a favoured tribe this week, counted per tribe.
create or replace function public.tribe_favoured_villages(p_now timestamptz)
returns table (tribe text, villages int)
language sql
stable
security definer
set search_path = public
as $$
  with wk as (
    select public.village_favour_week(p_now) as week
  ), current as (
    select d.favour
      from public.dens d, wk
     where d.favour_week = wk.week
       and coalesce(array_length(d.favour, 1), 0) = 3
  ), ranked as (
    select greatest(favour[1], favour[2], favour[3]) as hi, favour
      from current
  ), leaders as (
    select case
             when hi < 10 then null
             when ((favour[1] = hi)::int + (favour[2] = hi)::int + (favour[3] = hi)::int) <> 1
               then null
             when favour[1] = hi then 'mossborn'
             when favour[2] = hi then 'emberclaw'
             else 'tidewalkers'
           end as tribe
      from ranked
  )
  select l.tribe, count(*)::int
    from leaders l
   where l.tribe is not null
   group by l.tribe;
$$;

-- What favour adds to one tribe's territory score: 0.25 a favoured village,
-- never more than 20% of the tribe's own territory score.
create or replace function public.tribe_favour_bonus(p_tribe text, p_base numeric, p_now timestamptz)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select least(
    coalesce((
      select f.villages
        from public.tribe_favoured_villages(p_now) f
       where f.tribe = p_tribe
    ), 0)::numeric * 0.25,
    greatest(coalesce(p_base, 0), 0) * 0.20
  );
$$;

-- Season territory scores per tribe: the live den strength plus the capped
-- favour bonus. Used by season_state and season_apply_tick.
create or replace function public.tribe_season_scores(p_now timestamptz)
returns table (tribe text, base numeric, favour numeric, score numeric)
language sql
stable
security definer
set search_path = public
as $$
  with totals as (
    select s.tribe, sum(s.strength) as base
      from public.tribe_biome_strength(p_now) s
     group by s.tribe
  )
  select t.tribe,
         t.base,
         public.tribe_favour_bonus(t.tribe, t.base, p_now) as favour,
         t.base + public.tribe_favour_bonus(t.tribe, t.base, p_now) as score
    from totals t;
$$;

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
      select s.tribe, sum(s.score) as strength
        from public.tribe_season_scores(p_now) s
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
        select s.tribe, sum(s.score) as strength
          from public.tribe_season_scores(p_now) s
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
    -- The rollover resets the weekly track too (ADR-0361, migration 0089,
    -- which this body supersedes: 0138 applies after 0089 in the deploy order,
    -- so it must carry 0089's resets or applying it would undo them).
    delete from public.season_renown_days
     where day < (v_start at time zone 'UTC')::date;
    delete from public.biome_control
     where week_start >= (v_start at time zone 'UTC')::date;
    v_started := true;
  end if;

  return jsonb_build_object(
    'season', v_number,
    'started', v_started,
    'archived', to_jsonb(v_archived)
  );
end;
$$;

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
    select s.tribe, sum(s.score) as strength
      from public.tribe_season_scores(p_now) s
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

revoke execute on function public.tribe_favoured_villages(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.tribe_favour_bonus(text, numeric, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.tribe_season_scores(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.season_apply_tick(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.season_state(timestamptz)
  from public, anon, authenticated;

grant execute on function public.tribe_favoured_villages(timestamptz) to service_role;
grant execute on function public.tribe_favour_bonus(text, numeric, timestamptz) to service_role;
grant execute on function public.tribe_season_scores(timestamptz) to service_role;
grant execute on function public.season_apply_tick(timestamptz) to service_role;
grant execute on function public.season_state(timestamptz) to service_role;
