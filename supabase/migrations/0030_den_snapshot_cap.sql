-- Explicit den snapshot cap (ADR-0121).
--
-- Supabase/PostgREST returns at most 1,000 rows per request by default, so the
-- old table-returning den_snapshot silently dropped every den past row 1,000.
-- This migration keeps den_snapshot for older Workers and adds
-- den_snapshot_capped, which returns one jsonb row: the top 1,000 live owned
-- dens by effective strength (ties by domain), plus the total live count and a
-- capped flag. One jsonb row cannot be truncated by PostgREST's max-rows
-- setting. MS1 will switch the ranking key to dens.map_score.
--
-- Privacy: only the same public den fields as den_snapshot (domain, owner_tribe,
-- tier); no player or browsing data. Execute stays service-role only.

create function public.den_snapshot_capped(p_now timestamptz, p_limit int default 1000)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with active as (
    select d.domain,
           d.owner_tribe,
           s.strength,
           case
             when s.strength >= 15 then 3
             when s.strength >= 9 then 2
             when s.strength >= 4 then 1
             else 0
           end as tier
      from public.dens d
      cross join lateral (
        select public.current_den_strength(d.domain, p_now) as strength
      ) s
     where d.owner_tribe is not null
       and exists (
         select 1
           from public.den_guards g
          where g.den_domain = d.domain
            and g.posted_at > p_now - interval '72 hours'
       )
  ), ranked as (
    select domain, owner_tribe, tier,
           row_number() over (order by strength desc, domain asc) as rn
      from active
  ), bounded as (
    select greatest(1, least(1000, coalesce(p_limit, 1000))) as lim
  ), picked as (
    select r.domain, r.owner_tribe, r.tier, r.rn
      from ranked r
      cross join bounded b
     where r.rn <= b.lim
  ), total as (
    select count(*)::int as n from active
  )
  select jsonb_build_object(
    'total', (select n from total),
    'limit', (select lim from bounded),
    'capped', (select n from total) > (select lim from bounded),
    'dens', coalesce((
      select jsonb_agg(
        jsonb_build_object('domain', p.domain, 'owner_tribe', p.owner_tribe, 'tier', p.tier)
        order by p.rn
      )
        from picked p
    ), '[]'::jsonb)
  );
$$;

revoke execute on function public.den_snapshot_capped(timestamptz, int)
  from public, anon, authenticated;
grant execute on function public.den_snapshot_capped(timestamptz, int) to service_role;
