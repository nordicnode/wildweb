-- Guards decay faster in Blighted dens (ADR-0110, living-world section 1.5).
--
-- The Blight grid lives in the pulse and a den's cell comes from a hash of its
-- key (shared/src/world/blight.ts), so the Worker decides which dens are
-- Blighted. Once an hour, after world_tick(), it asks for the keys of dens that
-- hold guards and sends back the Blighted ones; each of their guard posts is
-- then moved back in time by half an hour, so the 72 h linear fade runs at 1.5x
-- there (1 h of real time costs 1.5 h of fade). No new table or column:
-- current_den_strength and expire_den_guards keep reading posted_at as before,
-- and decay_dens (which runs right after) expires whatever the shift pushed past
-- 72 h. A guard posted into a Blighted cell therefore lasts 48 h, not 72 h.

create function public.den_guard_keys()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(distinct g.den_domain), '{}'::text[])
    from public.den_guards g;
$$;

create function public.age_den_guards(p_den_keys text[], p_shift_s int)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  if p_shift_s is null or p_shift_s <= 0 or p_den_keys is null or cardinality(p_den_keys) = 0 then
    return 0;
  end if;
  update public.den_guards
     set posted_at = posted_at - make_interval(secs => p_shift_s)
   where den_domain = any (p_den_keys);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function public.den_guard_keys() from public, anon, authenticated;
revoke execute on function public.age_den_guards(text[], int) from public, anon, authenticated;
grant execute on function public.den_guard_keys() to service_role;
grant execute on function public.age_den_guards(text[], int) to service_role;
