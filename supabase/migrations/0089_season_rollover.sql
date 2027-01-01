-- Season rollover (ADR-0361), migration 0089.
--
-- Seasons v1 (0053) archived a finished season and opened the next with the
-- land-rush den reset, but two weekly tracks came through the boundary
-- untouched: the Sunday tally wrote the new season's first week of biome
-- control from the old season's standings, and the per-day Renown rows of
-- every finished season stayed in season_renown_days for ever. A rollover now
-- clears both for the new season's opening week. Titles and prestige are
-- trophies and are never cleared.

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
    -- The rollover resets the weekly track too (ADR-0361): the daily Renown
    -- rows of the finished season go, and the opening week of the new season
    -- starts with no controller (a tally written on the last Sunday of the old
    -- season must not hand the new one its biomes).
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

revoke execute on function public.season_apply_tick(timestamptz) from public, anon, authenticated;
grant execute on function public.season_apply_tick(timestamptz) to service_role;
