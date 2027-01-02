-- Evolution with branches (creature depth D8 / B6, ADR-0176).
--
-- An evolved creature keeps its species and its genome (rule 1: evolution never
-- deletes or replaces a creature, and old genomes keep drawing exactly as they
-- did): `stage` goes from 0 to 1, `evolution` records the branch key
-- (`weather:storm`, `phase:night`, `biome:reef`, `item:mire-totem`),
-- `evolved_from` keeps the prior form and `evolved_at` when it happened.
--
-- The Worker never reads a biome from the client: weather and phase are
-- re-derived from the stored World Pulse in the species' home biome, and a
-- biome branch needs a den action by the player in that biome in the last
-- 24 h (player_recent_den_biomes below; catch attempts, guard posts and
-- challenges — scouting leaves no per-player row). Postgres re-checks the
-- level (xp), the bond, the one-way stage and appends the branch's signature
-- technique to the loadout when there is room. A held item is checked by the
-- Worker for the item branch but never consumed.
--
-- Deploy order: apply 0139 (after 0058 bond and 0138) before the Worker
-- that ships ADR-0176. Renumbered from 0059 on the 2027-01-01 revival
-- (task #32): 0059 was never applied; 0139 is the next free number.

alter table public.creatures
  add column if not exists stage smallint not null default 0 check (stage between 0 and 1),
  add column if not exists evolution text
    check (evolution is null or evolution ~ '^[a-z]+:[a-z0-9-]{1,32}$'),
  add column if not exists evolved_from jsonb,
  add column if not exists evolved_at timestamptz;

create or replace function public.evolve_creature(
  p_user_id uuid,
  p_creature_id uuid,
  p_branch text,
  p_min_xp int,
  p_min_bond int,
  p_signature text,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.creatures;
  v_loadout text[];
begin
  if p_branch is null or p_branch !~ '^[a-z]+:[a-z0-9-]{1,32}$' then
    return jsonb_build_object('outcome', 'invalid_branch');
  end if;

  select * into v_row
    from public.creatures
   where id = p_creature_id and owner_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  if v_row.stage >= 1 then
    return jsonb_build_object(
      'outcome', 'already_evolved',
      'branch', v_row.evolution,
      'creature', to_jsonb(v_row)
    );
  end if;

  if v_row.xp < greatest(coalesce(p_min_xp, 0), 0) then
    return jsonb_build_object('outcome', 'too_early');
  end if;
  if v_row.bond < greatest(coalesce(p_min_bond, 0), 0) then
    return jsonb_build_object('outcome', 'bond_low');
  end if;

  v_loadout := v_row.loadout;
  if p_signature is not null and p_signature <> ''
     and cardinality(v_loadout) between 1 and 3
     and not (p_signature = any(v_loadout)) then
    v_loadout := array_append(v_loadout, p_signature);
  end if;

  update public.creatures
     set stage = 1,
         evolution = p_branch,
         evolved_from = jsonb_build_object(
           'stage', 0,
           'species_id', v_row.species_id,
           'at', p_now
         ),
         evolved_at = p_now,
         loadout = v_loadout
   where id = p_creature_id
   returning * into v_row;

  return jsonb_build_object('outcome', 'evolved', 'creature', to_jsonb(v_row));
end;
$$;

revoke execute on function public.evolve_creature(uuid, uuid, text, int, int, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.evolve_creature(uuid, uuid, text, int, int, text, timestamptz)
  to service_role;

-- Biomes where the player acted at a den at or after p_since: a catch attempt
-- (encounter_attempts), a guard post (den_guards) or a challenge (battles as
-- attacker). The biome comes from the den row (ADR-0135 stable keys carry no
-- biome); catch rows name only wilds:<biome>:<bucket> (ADR-0043) and a
-- legacy wilds:<biome>:<hash> battle key still names its biome. No site or
-- domain leaves the database, only biome ids.
create or replace function public.player_recent_den_biomes(
  p_user_id uuid,
  p_since timestamptz
)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(distinct biome), '{}'::text[])
    from (
      select coalesce(
               d.biome,
               substring(e.den_key from
                 '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4,64}$')
             ) as biome
        from public.encounter_attempts e
        left join public.dens d on d.domain = e.den_key
       where e.player_id = p_user_id
         and e.attempted_at >= p_since
      union all
      select d.biome
        from public.den_guards g
        join public.dens d on d.domain = g.den_domain
       where g.player_id = p_user_id
         and g.posted_at >= p_since
      union all
      select coalesce(
               d.biome,
               substring(b.den_domain from
                 '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4,64}$')
             )
        from public.battles b
        left join public.dens d on d.domain = b.den_domain
       where b.attacker_id = p_user_id
         and b.created_at >= p_since
    ) actions
   where biome is not null;
$$;

revoke execute on function public.player_recent_den_biomes(uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.player_recent_den_biomes(uuid, timestamptz)
  to service_role;
