-- Wildweb M3-2 wild dens (ADR-0027).
-- Any site can hold a den. Curated sites keep their plain registrable domain as
-- the den key; every other site is keyed by `wilds:<biome>:<sha256 hex>`,
-- hashed on the device so the long-tail domain never reaches the server.
-- The key is stored in the existing dens.domain / den_guards.den_domain /
-- eggs.domain columns; only constraints and decay change here.

-- Defence in depth behind the Worker's strict validation: a den key is either a
-- lowercase hostname-shaped registrable domain or a well-formed wild key, and a
-- wild den's biome column always matches the biome in its key.
alter table public.dens
  add constraint dens_domain_key_format check (
    domain ~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{64}$'
    or domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
  );

alter table public.dens
  add constraint dens_wild_biome_matches_key check (
    domain not like 'wilds:%' or split_part(domain, ':', 2) = biome
  );

-- Same as 0003, plus: wild dens with no owner and no guard rows are deleted, so
-- the table (and the hourly loop) only holds dens that exist in play. Curated
-- dens are a bounded list (~1,000) and keep their row. Eggs reference the key
-- as text, not a foreign key, so they are unaffected.
create or replace function public.decay_dens(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_den_row public.dens;
  v_strength numeric;
  v_expired int;
  v_updated int := 0;
  v_cleared int := 0;
  v_pruned int := 0;
begin
  v_expired := public.expire_den_guards(p_now, null, null);

  for v_den_row in select * from public.dens for update loop
    v_strength := public.current_den_strength(v_den_row.domain, p_now);
    if v_strength <= 0 then
      if v_den_row.owner_tribe is not null then
        v_cleared := v_cleared + 1;
      end if;
      update public.dens
         set strength = 0, owner_tribe = null, updated_at = p_now
       where domain = v_den_row.domain;
    else
      update public.dens
         set strength = v_strength, updated_at = p_now
       where domain = v_den_row.domain;
    end if;
    v_updated := v_updated + 1;
  end loop;

  with pruned as (
      delete from public.dens d
       where d.domain like 'wilds:%'
         and d.owner_tribe is null
         and not exists (
           select 1 from public.den_guards g where g.den_domain = d.domain
         )
      returning 1
    )
  select count(*) into v_pruned from pruned;

  return jsonb_build_object(
    'expired_guards', v_expired,
    'dens_updated', v_updated,
    'dens_cleared', v_cleared,
    'dens_pruned', v_pruned
  );
end;
$$;

revoke execute on function public.decay_dens(timestamptz)
  from public, anon, authenticated;
grant execute on function public.decay_dens(timestamptz) to service_role;
