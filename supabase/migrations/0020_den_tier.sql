-- Wildweb den strength tier in the snapshot (ADR-0104).
--
-- den_snapshot gains a tier 0-3 computed from the effective strength at p_now
-- through current_den_strength (the same 72 h linear fade the den maths uses in
-- shared/src/den.ts). The thresholds live in shared/src/den.ts as
-- DEN_TIER_THRESHOLDS and are pinned to these numbers by a PGlite parity test.
-- The response stays one digit per den; execute stays service-role only.

drop function public.den_snapshot(timestamptz);

create function public.den_snapshot(p_now timestamptz)
returns table (domain text, owner_tribe text, tier int)
language sql
stable
security definer
set search_path = public
as $$
  select d.domain,
         d.owner_tribe,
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
   order by d.domain;
$$;

revoke execute on function public.den_snapshot(timestamptz)
  from public, anon, authenticated;
grant execute on function public.den_snapshot(timestamptz) to service_role;
