-- Onboarding funnel, second slice (ADR-0320, backlog B-05): three more
-- count-only steps on the funnel that migration 0061 (ADR-0128) started.
-- Same function name and signature, so its grants carry over.
--
--   onboarding_funnel(p_from, p_to)   players who signed up in [p_from, p_to)
--                                     and reached each step. Counts only: no
--                                     ids, no times, no per-player rows.
--
-- Steps 1-10 are unchanged (0061). New:
--   11 first_den     has posted a guard on a den (a den they hold)
--   12 first_trade   has a row in trades (bought from the Trader)
--   13 day_2_return  has quest activity on a UTC day after the sign-up day
--
-- Nothing here is about browsing: every step is an existence check on a row
-- the server already keeps. No site, den key, domain or URL is read into the
-- result (ADR-0043). Service role only.

create or replace function public.onboarding_funnel(p_from timestamptz, p_to timestamptz)
returns table (step_no int, step text, players bigint)
language sql
stable
security definer
set search_path = public
as $$
  with cohort as (
    select p.id, p.tribe_id, p.hatched_at, p.trail_done, p.trail_steps, p.trail_skipped_at,
           (floor(extract(epoch from p.created_at) / 86400))::int as signup_day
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
      union all
      select 11, 'first_den', count(*) from cohort c
       where exists (select 1 from public.den_guards g where g.player_id = c.id)
      union all
      select 12, 'first_trade', count(*) from cohort c
       where exists (select 1 from public.trades t where t.user_id = c.id)
      union all
      select 13, 'day_2_return', count(*) from cohort c
       where exists (select 1 from public.quest_activity q
                      where q.player_id = c.id and q.day > c.signup_day)
    ) s
   order by s.step_no;
$$;

revoke execute on function public.onboarding_funnel(timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.onboarding_funnel(timestamptz, timestamptz) to service_role;
