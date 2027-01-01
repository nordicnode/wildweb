-- Evolution with branches (creature depth D8 / B6, ADR-0176).
--
-- An evolved creature keeps its species and its genome (rule 1: evolution never
-- deletes or replaces a creature, and old genomes keep drawing exactly as they
-- did): `stage` goes from 0 to 1, `evolution` records the branch key
-- (`weather:storm`, `phase:night`, `biome:reef`, `item:mire-totem`),
-- `evolved_from` keeps the prior form and `evolved_at` when it happened.
--
-- The Worker re-derives the weather and phase from the stored World Pulse and
-- checks the branch before calling evolve_creature; Postgres re-checks the
-- level (xp), the bond, the one-way stage and appends the branch's signature
-- technique to the loadout when there is room.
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
