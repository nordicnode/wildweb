-- Wildweb season victor points (ADR-0587, task #163).
--
-- The Season Victor used to be one den-strength snapshot (tribe_season_scores)
-- at the moment the daily archive cron ran: four weeks counted for nothing
-- and only the last hours mattered, and the final-72h underdog multiplier
-- touched Renown only, never the tribe score. Now each hour banks points:
-- season_tribe_points holds one row per season and tribe, and world_tick
-- adds each tribe's hourly strength share x100 (a 60% hour banks 60 points;
-- share is of tribe_season_scores, so capped village favour still counts),
-- times 1.5 for a tribe under 25% share during the final 72 hours only
-- (the same underdog rule titans.md uses for the Citadel). Archive
-- (season_apply_tick) and season_state rank by the banked points; the live
-- snapshot is only the archive fallback for a season with no banked points
-- at all (one that ran before this migration applied).
--
-- No new cron: accrual rides the existing hourly world_tick, whose pulse
-- row is the once-per-hour gate, so an hour never banks twice and missed
-- hours are never backfilled. Nothing here stores a site domain (ADR-0043):
-- rows name a season number, a tribe and a number.
--
-- world_tick stack: this recreates world_tick from 0135 (0074 chained
-- weather seeds + 0128 village_tick + 0135 festivals) with exactly one
-- delta, the season_points_tick call; whichever migration recreates
-- world_tick last must carry every earlier delta or the earlier step is
-- silently reverted (supabase/test/world-tick-stack.test.ts guards this).
-- season_apply_tick/season_state are recreated from 0138, carrying
-- 0089's rollover resets.
--
-- Deploy order: apply after 0138 (tribe_season_scores), 0128 and 0135
-- (world_tick), before the Worker that ships the season-points copy.
-- Apply before the season anchor (2027-01-04) so season 1 banks from its
-- first hour; a season already running banks only from apply time.

create table if not exists public.season_tribe_points (
  season int not null,
  tribe text not null references public.tribes (id),
  points numeric not null default 0 check (points >= 0),
  primary key (season, tribe)
);

alter table public.season_tribe_points enable row level security;
revoke all on public.season_tribe_points from public, anon, authenticated;
grant select, insert, update, delete on public.season_tribe_points to service_role;

-- Bank one hour of season points at p_now. A no-op before the season opens
-- (no seasons row yet, so the boundary hour before season_apply_tick runs
-- banks nothing into the new season) and at/after the season end. The
-- caller (world_tick) is the once-per-hour gate; calling this directly
-- banks again, so it stays service-role only like every other tick.
create or replace function public.season_points_tick(p_now timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_number int;
  v_start timestamptz;
  v_end timestamptz;
  v_final boolean;
begin
  if p_now < timestamptz '2027-01-04 00:00:00+00' then
    return;
  end if;
  v_number := public.season_number_at(p_now);
  v_start := timestamptz '2027-01-04 00:00:00+00' + make_interval(secs => (v_number - 1) * 2419200);
  v_end := v_start + interval '28 days';
  if p_now < v_start or p_now >= v_end then
    return;
  end if;
  if not exists (
    select 1 from public.seasons
     where number = v_number and archived_at is null
  ) then
    return;
  end if;
  v_final := v_end - p_now <= interval '72 hours';

  insert into public.season_tribe_points (season, tribe, points)
  with scores as (
    select tribe, sum(score) as score
      from public.tribe_season_scores(p_now)
     group by tribe
  ), totals as (
    select coalesce(sum(score), 0) as total from scores
  )
  select v_number,
         s.tribe,
         (s.score / t.total) * 100
           * case when v_final and s.score / t.total < 0.25 then 1.5 else 1 end
    from scores s cross join totals t
   where t.total > 0
  on conflict (season, tribe)
    do update set points = public.season_tribe_points.points + excluded.points;
end;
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
  v_banked numeric;
begin
  -- One tick at a time: a concurrent or retried run must never double-award.
  perform pg_advisory_xact_lock(hashtext('season_apply_tick'));

  -- 1. Archive any finished, unarchived season from the standings before the reset.
  for v_old in
    select * from public.seasons
     where ends_at <= p_now and archived_at is null
     order by number
  loop
    -- Rank by the points banked hour by hour (0156). The live snapshot is
    -- only the fallback for a season with no banked points at all (it ran
    -- before this migration applied), so an old season still archives a
    -- winner instead of a tie at zero.
    select coalesce(sum(points), 0) into v_banked
      from public.season_tribe_points where season = v_old.number;
    if v_banked > 0 then
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'tribe', t.tribe,
            'score', round(t.points)::int,
            'shareBp', round(t.points / v_banked * 10000)::int
          )
          order by t.points desc, t.tribe asc
        ),
        '[]'::jsonb
      )
        into v_scores
        from (
          select tr.id as tribe, coalesce(p.points, 0) as points
            from public.tribes tr
            left join public.season_tribe_points p
              on p.season = v_old.number and p.tribe = tr.id
        ) t;
      select tribe into v_winner
        from public.season_tribe_points
       where season = v_old.number
       order by points desc, tribe asc
       limit 1;
    else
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
    end if;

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

  -- Standings are the banked season points (0156), every tribe listed even
  -- before its first hour is banked; score is points, shareBp their share.
  with totals as (
    select tr.id as tribe, coalesce(p.points, 0) as points
      from public.tribes tr
      left join public.season_tribe_points p
        on p.season = v_number and p.tribe = tr.id
  ), all_tribes as (
    select coalesce(sum(points), 0) as total from totals
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'tribe', t.tribe,
        'score', round(t.points)::int,
        'shareBp', case when a.total > 0 then round(t.points / a.total * 10000)::int else 0 end
      )
      order by t.points desc, t.tribe asc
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
  v_week bigint := floor((v_day + 3) / 7.0)::bigint;
  v_row public.world_pulses;
  v_prev public.world_pulses;
  v_seed text;
  v_weather jsonb;
  v_day_state jsonb;
  v_attempts int;
  v_catches int;
  v_blight jsonb;
  v_abundance jsonb;
  v_events jsonb;
  v_migrations jsonb;
  v_villages jsonb;
  v_festivals jsonb;
  v_week_seed text;
  v_item jsonb;
  v_label text;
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
    -- Weather block seed chained from the block before it (ADR-0220), so the
    -- next two blocks' weather is already fixed by the current pulse and the
    -- client can forecast them. The first block on a fresh database stays random.
    v_weather := jsonb_build_object(
      'block', v_block,
      'seed', case
        when v_prev.state -> 'weather' ->> 'seed' is null then v_seed
        else md5('wildweb:wxblock:v1:' || (v_prev.state -> 'weather' ->> 'seed'))
      end,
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

  v_events := public.world_events_active_json(v_hour);

  if to_regprocedure('public.herd_tick(jsonb, jsonb, jsonb, text, timestamp with time zone)') is not null then
    select coalesce(
             (select seed from public.quest_weeks where week = v_week),
             v_day_state ->> 'seed'
           )
      into v_week_seed;

    v_migrations := public.herd_tick(
      v_prev.state -> 'migrations', v_abundance, v_blight, v_week_seed, v_hour
    );
  else
    v_migrations := '[]'::jsonb;
  end if;

  perform public.clan_tick(p_now);
  perform public.den_yield_tick(v_hour, p_now);

  -- Season points (0156): bank this hour's strength share per tribe. The
  -- pulse row is the once-per-hour gate above, so an hour never banks twice
  -- and missed hours are never backfilled (same rule as the pulse itself).
  perform public.season_points_tick(v_hour);

  -- Village prosperity: the hour's play, the decay and the Blight, then the
  -- stage changes to publish.
  v_villages := public.village_tick(v_hour, v_blight);

  -- Village events: the day's festival regions, in WORLD_BIOMES order.
  select coalesce(
           jsonb_agg(
             r.biome
             order by case r.biome
               when 'swamp' then 0
               when 'bazaar' then 1
               when 'caverns' then 2
               when 'reef' then 3
               when 'jungle' then 4
               when 'highlands' then 5
               else 6
             end
           ),
           '[]'::jsonb
         )
    into v_festivals
    from (
           select r.biome
             from public.bustle_region_days r
            where r.day = v_day
              and r.festival
            order by case r.biome
              when 'swamp' then 0
              when 'bazaar' then 1
              when 'caverns' then 2
              when 'reef' then 3
              when 'jungle' then 4
              when 'highlands' then 5
              else 6
            end
            limit 3
         ) r;

  -- Chronicle the herds that just arrived (not the ones carried over).
  for v_item in select value from jsonb_array_elements(v_migrations) loop
    if exists (
      select 1 from jsonb_array_elements(coalesce(v_prev.state -> 'migrations', '[]'::jsonb)) e
       where e ->> 'species' = v_item ->> 'species'
         and e ->> 'from' = v_item ->> 'from'
         and e ->> 'to' = v_item ->> 'to'
    ) then
      continue;
    end if;
    v_label := case v_item ->> 'species'
      when 'bognewt' then 'Bognewts'
      when 'gilded-magpie' then 'Gilded Magpies'
      when 'glowmoth' then 'Glowmoths'
      when 'reef-puffer' then 'Reef Puffers'
      when 'canopy-howler' then 'Canopy Howlers'
      when 'highland-ibex' then 'Highland Ibex'
      else initcap(replace(v_item ->> 'species', '-', ' '))
    end;
    perform public.chronicle_add(
      'herd',
      'A herd of ' || v_label || ' is crossing into the ' || initcap(v_item ->> 'to') || '.',
      v_item ->> 'to',
      null,
      v_hour
    );
  end loop;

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
    end || case
      when v_events = '[]'::jsonb then '{}'::jsonb
      else jsonb_build_object('events', v_events)
    end || case
      when v_migrations = '[]'::jsonb then '{}'::jsonb
      else jsonb_build_object('migrations', v_migrations)
    end || case
      when v_villages = '[]'::jsonb then '{}'::jsonb
      else jsonb_build_object('villages', v_villages)
    end || case
      when v_festivals = '[]'::jsonb then '{}'::jsonb
      else jsonb_build_object('festivals', v_festivals)
    end
  );

  delete from public.world_pulses where hour <= v_hour - interval '48 hours';
  delete from public.world_events where ends_at < v_hour - interval '7 days';

  select * into v_row from public.world_pulses where hour = v_hour;
  return public.world_pulse_json(v_row);
end;
$$;

revoke execute on function public.season_points_tick(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.season_apply_tick(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.season_state(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.world_tick(timestamptz)
  from public, anon, authenticated;

grant execute on function public.season_points_tick(timestamptz) to service_role;
grant execute on function public.season_apply_tick(timestamptz) to service_role;
grant execute on function public.season_state(timestamptz) to service_role;
grant execute on function public.world_tick(timestamptz) to service_role;
