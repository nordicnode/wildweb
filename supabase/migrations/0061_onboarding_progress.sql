-- Onboarding v2 O4 (ADR-0128, docs/design/onboarding-v2.md §6.3 and §10):
-- tutorial progress on the account, day-one quests limited to unlocked
-- systems, and a count-only First Trail funnel. Migration 0061 is reserved
-- for onboarding.
--
--   profiles.trail_done             finished trails, bit n-1 for trail n (0..511)
--   profiles.trail_steps            First Trail steps done, bit i for
--                                   catch, dex, scout, guard, map (0..31)
--   profiles.trail_skipped_at       "Skip tutorial" (set once)
--   profiles.trail_show_everything  the "Show everything" setting
--   profiles.trail_updated_at       last save
--   quest_unlocks                   the quest systems a new player had when a
--                                   day's (or week's) set was first drawn, so
--                                   the set never changes under them mid-period
--
-- trail_save     OR-s bits in (never clears one), sets the skip time once.
-- quest_state    unchanged signature; also returns hatched_at, the trail record
--                and any pinned quest systems for the day and week.
-- quest_pin_systems  first writer wins, per player per day / week.
-- quest_cleanup  also drops old pins.
-- onboarding_funnel(p_from, p_to)  how many players who signed up in the window
--                reached each First Trail step. Counts only: no ids, no times,
--                no per-player rows. Service role only.
--
-- Nothing here is about browsing: no site, den key, domain or URL (ADR-0043).
-- Not applied to any live database by the PR that adds it.

alter table public.profiles
  add column trail_done smallint not null default 0 check (trail_done between 0 and 511),
  add column trail_steps smallint not null default 0 check (trail_steps between 0 and 31),
  add column trail_skipped_at timestamptz null,
  add column trail_show_everything boolean not null default false,
  add column trail_updated_at timestamptz null;

-- Finished trails and steps only ever add, and the skip time is set once,
-- whoever writes the row.
create function public.profiles_guard_trail()
returns trigger
language plpgsql
as $$
begin
  if (old.trail_done & ~new.trail_done) <> 0 or (old.trail_steps & ~new.trail_steps) <> 0 then
    raise exception 'a finished trail or step cannot be cleared'
      using errcode = 'check_violation';
  end if;
  if old.trail_skipped_at is not null and new.trail_skipped_at is distinct from old.trail_skipped_at then
    raise exception 'trail_skipped_at cannot be changed once set'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger profiles_guard_trail
before update of trail_done, trail_steps, trail_skipped_at on public.profiles
for each row execute function public.profiles_guard_trail();

-- ---------------------------------------------------------------------------
-- trail_save: merges one update from the panel (mirrors mergeTrailRecord in
-- shared/src/onboarding.ts). p_show_everything null leaves the setting alone.
create function public.trail_save(
  p_user_id uuid,
  p_done int,
  p_steps int,
  p_skipped boolean,
  p_show_everything boolean,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
begin
  if p_done is null or p_done < 0 or p_done > 511
     or p_steps is null or p_steps < 0 or p_steps > 31 then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  update public.profiles
     set trail_done = trail_done | p_done,
         trail_steps = trail_steps | p_steps,
         trail_skipped_at = case
           when trail_skipped_at is null and coalesce(p_skipped, false) then p_now
           else trail_skipped_at end,
         trail_show_everything = coalesce(p_show_everything, trail_show_everything),
         trail_updated_at = p_now
   where id = p_user_id
   returning * into v_profile;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  return jsonb_build_object(
    'outcome', 'saved',
    'trail', jsonb_build_object(
      'done', v_profile.trail_done,
      'steps', v_profile.trail_steps,
      'skipped_at', v_profile.trail_skipped_at,
      'show_everything', v_profile.trail_show_everything
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Pinned quest systems for players still inside the starter window.
create table public.quest_unlocks (
  player_id uuid not null references public.profiles (id) on delete cascade,
  period_kind text not null check (period_kind in ('daily', 'weekly')),
  period int not null,
  systems smallint not null check (systems between 0 and 127),
  created_at timestamptz not null,
  primary key (player_id, period_kind, period)
);

alter table public.quest_unlocks enable row level security;
revoke all on table public.quest_unlocks from public, anon, authenticated;
grant all on table public.quest_unlocks to service_role;

-- First writer wins: two requests racing at the start of a day agree on one
-- value. A null p_daily / p_weekly pins nothing for that period.
create function public.quest_pin_systems(
  p_user_id uuid,
  p_day int,
  p_week int,
  p_daily int,
  p_weekly int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if (p_daily is not null and (p_daily < 0 or p_daily > 127))
     or (p_weekly is not null and (p_weekly < 0 or p_weekly > 127)) then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  perform 1 from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_daily is not null then
    insert into public.quest_unlocks (player_id, period_kind, period, systems, created_at)
    values (p_user_id, 'daily', p_day, p_daily, p_now)
    on conflict (player_id, period_kind, period) do nothing;
  end if;
  if p_weekly is not null then
    insert into public.quest_unlocks (player_id, period_kind, period, systems, created_at)
    values (p_user_id, 'weekly', p_week, p_weekly, p_now)
    on conflict (player_id, period_kind, period) do nothing;
  end if;
  return jsonb_build_object(
    'outcome', 'pinned',
    'daily_systems', (select systems from public.quest_unlocks
                       where player_id = p_user_id and period_kind = 'daily' and period = p_day),
    'weekly_systems', (select systems from public.quest_unlocks
                        where player_id = p_user_id and period_kind = 'weekly' and period = p_week)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- quest_state: same as 0017, plus hatched_at, the trail record and the pinned
-- quest systems. Same signature, so its grants carry over.
create or replace function public.quest_state(
  p_user_id uuid,
  p_day int,
  p_week int,
  p_week_start_day int,
  p_week_seed text,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_seed text;
  v_day_counters jsonb;
  v_week_counters jsonb;
  v_day_start timestamptz := to_timestamp(p_day::double precision * 86400);
  v_week_start timestamptz := to_timestamp(p_week_start_day::double precision * 86400);
  v_streak public.quest_streaks;
begin
  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  if p_week_seed is not null and p_week_seed ~ '^[0-9a-f]{32}$' then
    insert into public.quest_weeks (week, seed, created_at)
    values (p_week, p_week_seed, p_now)
    on conflict (week) do nothing;
  end if;
  select seed into v_seed from public.quest_weeks where week = p_week;

  select coalesce(counters, '{}'::jsonb) into v_day_counters
    from public.quest_activity where player_id = p_user_id and day = p_day;
  v_day_counters := coalesce(v_day_counters, '{}'::jsonb)
    || public.quest_readings(p_user_id, v_day_start, p_now);

  select coalesce(jsonb_object_agg(key, total), '{}'::jsonb) into v_week_counters
    from (
      select e.key, sum((e.value)::int) as total
        from public.quest_activity a, jsonb_each_text(a.counters) e
       where a.player_id = p_user_id and a.day between p_week_start_day and p_day
       group by e.key
    ) s;
  v_week_counters := v_week_counters || public.quest_readings(p_user_id, v_week_start, p_now);

  select * into v_streak from public.quest_streaks where player_id = p_user_id;

  return jsonb_build_object(
    'outcome', 'ok',
    'week_seed', v_seed,
    'shells', v_profile.shells,
    'reroll_slot', (select slot from public.quest_rerolls
                     where player_id = p_user_id and day = p_day),
    'day_counters', v_day_counters,
    'week_counters', v_week_counters,
    'claims', coalesce((
      select jsonb_agg(jsonb_build_object(
               'period_kind', c.period_kind, 'period', c.period, 'slot', c.slot,
               'template_id', c.template_id, 'reward', c.reward, 'claimed_at', c.claimed_at)
             order by c.period_kind, c.slot)
        from public.quest_claims c
       where c.player_id = p_user_id
         and ((c.period_kind = 'daily' and c.period = p_day)
           or (c.period_kind = 'weekly' and c.period = p_week))
    ), '[]'::jsonb),
    'streak', case when v_streak.player_id is null then null else jsonb_build_object(
      'current', v_streak.current, 'best', v_streak.best, 'last_day', v_streak.last_day) end,
    'hatched_at', v_profile.hatched_at,
    'trail', jsonb_build_object(
      'done', v_profile.trail_done,
      'steps', v_profile.trail_steps,
      'skipped_at', v_profile.trail_skipped_at,
      'show_everything', v_profile.trail_show_everything
    ),
    'daily_systems', (select systems from public.quest_unlocks
                       where player_id = p_user_id and period_kind = 'daily' and period = p_day),
    'weekly_systems', (select systems from public.quest_unlocks
                        where player_id = p_user_id and period_kind = 'weekly' and period = p_week)
  );
end;
$$;

-- quest_cleanup: same as 0017, plus pins older than the counter retention.
create or replace function public.quest_cleanup(p_before_day int)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total int := 0;
  v_n int;
begin
  delete from public.quest_activity where day < p_before_day;
  get diagnostics v_n = row_count;
  v_total := v_total + v_n;
  delete from public.quest_rerolls where day < p_before_day;
  get diagnostics v_n = row_count;
  v_total := v_total + v_n;
  delete from public.quest_claims
   where claimed_at < to_timestamp((p_before_day - 46)::double precision * 86400);
  get diagnostics v_n = row_count;
  v_total := v_total + v_n;
  delete from public.quest_unlocks
   where (period_kind = 'daily' and period < p_before_day)
      or (period_kind = 'weekly' and period < floor((p_before_day + 3) / 7.0)::int - 1);
  get diagnostics v_n = row_count;
  v_total := v_total + v_n;
  delete from public.quest_weeks where week < floor((p_before_day + 3) / 7.0)::int - 8;
  get diagnostics v_n = row_count;
  return v_total + v_n;
end;
$$;

-- ---------------------------------------------------------------------------
-- onboarding_funnel: for players who signed up in [p_from, p_to), how many
-- reached each First Trail step (FUNNEL_STEPS in shared/src/onboarding.ts),
-- plus how many skipped the tutorial. Steps are counted independently.
-- Signed up, tribe and hatch come from the profile; a first wild catch from
-- player_dex (the starter is not a catch); dex, scout, guard and map from
-- trail_steps; finished from trail_done bit 1. Returns counts only.
create function public.onboarding_funnel(p_from timestamptz, p_to timestamptz)
returns table (step_no int, step text, players bigint)
language sql
stable
security definer
set search_path = public
as $$
  with cohort as (
    select p.id, p.tribe_id, p.hatched_at, p.trail_done, p.trail_steps, p.trail_skipped_at
      from public.profiles p
     where p.created_at >= p_from and p.created_at < p_to
  )
  select s.step_no, s.step, s.players
    from (
      select 1 as step_no, 'signed_up' as step, count(*) as players from cohort
      union all
      select 2, 'picked_tribe', count(*) from cohort where tribe_id is not null
      union all
      select 3, 'hatched', count(*) from cohort where hatched_at is not null
      union all
      select 4, 'first_catch', count(*) from cohort c
       where exists (select 1 from public.player_dex d
                      where d.player_id = c.id and d.times_caught > 0)
      union all
      select 5, 'opened_dex', count(*) from cohort where (trail_steps & 2) <> 0
      union all
      select 6, 'scouted', count(*) from cohort where (trail_steps & 4) <> 0
      union all
      select 7, 'guarded', count(*) from cohort where (trail_steps & 8) <> 0
      union all
      select 8, 'saw_map', count(*) from cohort where (trail_steps & 16) <> 0
      union all
      select 9, 'finished_first_trail', count(*) from cohort where (trail_done & 1) <> 0
      union all
      select 10, 'skipped_tutorial', count(*) from cohort where trail_skipped_at is not null
    ) s
   order by s.step_no;
$$;

revoke execute on function public.profiles_guard_trail() from public, anon, authenticated;
revoke execute on function public.trail_save(uuid, int, int, boolean, boolean, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.quest_pin_systems(uuid, int, int, int, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.onboarding_funnel(timestamptz, timestamptz)
  from public, anon, authenticated;

grant execute on function public.trail_save(uuid, int, int, boolean, boolean, timestamptz)
  to service_role;
grant execute on function public.quest_pin_systems(uuid, int, int, int, int, timestamptz)
  to service_role;
grant execute on function public.onboarding_funnel(timestamptz, timestamptz) to service_role;
