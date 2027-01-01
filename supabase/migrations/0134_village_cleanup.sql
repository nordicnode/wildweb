-- Wildweb village claim and donation cleanup (ADR-0537, ADR-0538).
--
-- Both ledgers only need the current UTC day (caps are daily). The hourly
-- decay task prunes rows older than 48 h, the same retention encounter
-- attempts use, so neither table grows past a couple of days of play.
-- Deploy order: apply 0134 after 0132 and 0133; safe before or after the Worker.

create or replace function public.village_cleanup(p_before timestamptz)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_claims int;
  v_donations int;
begin
  if p_before is null then
    return 0;
  end if;
  delete from public.village_claims where claimed_at < p_before;
  get diagnostics v_claims = row_count;
  delete from public.village_donations where donated_at < p_before;
  get diagnostics v_donations = row_count;
  return v_claims + v_donations;
end;
$$;

revoke execute on function public.village_cleanup(timestamptz)
  from public, anon, authenticated;
grant execute on function public.village_cleanup(timestamptz) to service_role;
