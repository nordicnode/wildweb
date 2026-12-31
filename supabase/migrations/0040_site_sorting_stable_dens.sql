-- Site sorting v2 S3: stable dens (ADR-0135).
--
-- A wild den's biome is fixed when the den is first claimed, so a smarter
-- classifier (category table + on-device page signals) can never move an
-- existing den. The den key becomes `wilds:<64 hex>` (the same secret HMAC of
-- the domain, without the biome prefix); the dens.biome column keeps the biome.
-- Existing legacy keys `wilds:<biome>:<64 hex>` are rekeyed to the stable form,
-- keeping their current biome, moving guards and battle rows with them.
--
-- Rolling deploy: legacy `wilds:<biome>:<hash>` keys stay valid in the check
-- constraint so an old Worker can still write during the deploy gap. The new
-- Worker only uses stable keys. Apply this migration before deploying the new
-- Worker; the old den_snapshot RPC keeps its 3-column shape for old Workers.
--
-- Privacy: unchanged (ADR-0043). Keys are HMACs; the biome is public game data.
-- den_biome and den_snapshot_capped stay service-role only.

-- 1. Drop the constraints and guard FK while rows move.
alter table public.den_guards drop constraint if exists den_guards_den_domain_fkey;
alter table public.dens drop constraint if exists dens_domain_key_format;
alter table public.dens drop constraint if exists dens_wild_biome_matches_key;

-- 2. Rekey every legacy wild den to `wilds:<hash>`.
create temp table _wild_rekey as
with old as (
  select d.domain as old_domain,
         'wilds:' || split_part(d.domain, ':', 3) as new_domain,
         d.biome,
         d.owner_tribe,
         d.strength,
         d.updated_at
    from public.dens d
   where d.domain ~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{64}$'
), ranked as (
  select old.*,
         row_number() over (
           partition by new_domain
           order by (owner_tribe is not null) desc,
                    strength desc,
                    updated_at desc,
                    old_domain asc
         ) as rn
    from old
)
select old_domain, new_domain, biome, rn from ranked;

update public.den_guards g
   set den_domain = m.new_domain
  from _wild_rekey m
 where g.den_domain = m.old_domain;

update public.battles b
   set den_domain = m.new_domain
  from _wild_rekey m
 where b.den_domain = m.old_domain;

-- If a stable row already exists (partial rollout), it wins; drop all legacy
-- rows for that hash. Otherwise keep the best legacy row (owned, strongest,
-- newest) and drop the other legacy rows that collide on the same hash.
delete from public.dens d
 using _wild_rekey m
 where d.domain = m.old_domain
   and (
     m.rn > 1
     or exists (select 1 from public.dens s where s.domain = m.new_domain)
   );

update public.dens d
   set domain = m.new_domain
  from _wild_rekey m
 where d.domain = m.old_domain
   and m.rn = 1
   and not exists (select 1 from public.dens s where s.domain = m.new_domain);

drop table _wild_rekey;

alter table public.den_guards
  add constraint den_guards_den_domain_fkey
  foreign key (den_domain) references public.dens (domain) on delete cascade;

-- 3. Constraints: stable wild keys and curated domains are the new format;
-- legacy biome-prefixed keys are accepted during the rolling deploy. Only a
-- legacy key's biome must match its key; a stable key keeps its biome column.
alter table public.dens
  add constraint dens_domain_key_format check (
    domain ~ '^wilds:[0-9a-f]{64}$'
    or domain ~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{64}$'
    or domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
  );

alter table public.dens
  add constraint dens_wild_biome_matches_key check (
    domain not like 'wilds:%'
    or domain ~ '^wilds:[0-9a-f]{64}$'
    or split_part(domain, ':', 2) = biome
  );

-- 3b. Wild eggs keep only the den's biome (ADR-0043). A stable key has no
-- biome segment, so look the biome up on the den row; legacy keys still work.
create or replace function public.eggs_strip_wild_key()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_biome text;
begin
  if new.domain like 'wilds:%' then
    select d.biome into v_biome from public.dens d where d.domain = new.domain;
    if v_biome is not null then
      new.domain := 'wilds:' || v_biome;
    elsif new.domain like 'wilds:%:%' then
      new.domain := 'wilds:' || split_part(new.domain, ':', 2);
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.eggs_strip_wild_key() from public, anon, authenticated;
grant execute on function public.eggs_strip_wild_key() to service_role;

-- 4. Biome of a den, for the Worker to adopt when a known den is acted on
-- again (ADR-0135). Null for an unknown key.
create function public.den_biome(p_domain text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select d.biome from public.dens d where d.domain = p_domain;
$$;

revoke execute on function public.den_biome(text) from public, anon, authenticated;
grant execute on function public.den_biome(text) to service_role;

-- 5. Guard keys with their biomes, so the hourly Blight guard aging can place
-- stable wild dens (their key no longer carries a biome). den_guard_keys stays
-- unchanged for older Workers.
create function public.den_guard_biomes()
returns table (den_key text, biome text)
language sql
stable
security definer
set search_path = public
as $$
  select distinct g.den_domain, d.biome
    from public.den_guards g
    join public.dens d on d.domain = g.den_domain;
$$;

revoke execute on function public.den_guard_biomes() from public, anon, authenticated;
grant execute on function public.den_guard_biomes() to service_role;

-- 6. The capped snapshot now carries each den's biome so the device can place
-- stable wild dens on the map and in the fog (ADR-0135). Same ranking and cap;
-- the old den_snapshot RPC is untouched for older Workers.
create or replace function public.den_snapshot_capped(p_now timestamptz, p_limit int default 1000)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with active as (
    select d.domain,
           d.owner_tribe,
           d.biome,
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
    select domain, owner_tribe, biome, tier,
           row_number() over (order by strength desc, domain asc) as rn
      from active
  ), bounded as (
    select greatest(1, least(1000, coalesce(p_limit, 1000))) as lim
  ), picked as (
    select r.domain, r.owner_tribe, r.biome, r.tier, r.rn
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
        jsonb_build_object(
          'domain', p.domain,
          'owner_tribe', p.owner_tribe,
          'tier', p.tier,
          'biome', p.biome
        )
        order by p.rn
      )
        from picked p
    ), '[]'::jsonb)
  );
$$;

revoke execute on function public.den_snapshot_capped(timestamptz, int)
  from public, anon, authenticated;
grant execute on function public.den_snapshot_capped(timestamptz, int) to service_role;
