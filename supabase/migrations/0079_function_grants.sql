-- Wildweb security review of the economy wave (ADR-0236): every function in
-- the public schema is service-role only, like every table (ADR-0004,
-- ADR-0012).
--
-- New functions get EXECUTE for public, anon and authenticated by SQL default
-- until something revokes it. Nine helpers created in 0001 and 0014 were never
-- revoked, and 0060 added one more (profiles_guard_first_catch), so the client
-- roles kept EXECUTE on them. None of them is security definer today, so this
-- is hardening rather than a leak. Rather than list names that go stale the
-- moment main adds a helper, the block below revokes every function in the
-- public schema and grants it back to service_role only.
--
-- Extensions live in their own `extensions` schema (0009), and the sweep skips
-- any function an extension owns (pg_depend deptype 'e') in case the live
-- project ever installs one in `public`. The trigger functions run as the role
-- doing the DML, and the check helpers run for the role writing the row; only
-- service_role (the Worker) and the migration owner touch these tables, so
-- service_role is granted explicitly.
--
-- supabase/test/privileges.test.ts pins the rule for every table, sequence and
-- function. On a fresh database 0079 runs before later migrations add their
-- functions, so the regression test is the guard that keeps those closed.

do $$
declare
  fn record;
begin
  for fn in
    select p.oid::regprocedure as signature
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and not exists (
         select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e'
       )
     order by 1
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn.signature);
    execute format('grant execute on function %s to service_role', fn.signature);
  end loop;
end $$;
