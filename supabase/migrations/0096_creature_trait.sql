-- Creature traits on the row (cohesion audit §3.3, ADR-0290).
--
-- `data/traits.json` holds 36 traits the v2 battle engine already understands
-- (`CombatantV2.trait`); no creature stored one. `creatures.trait` keeps the
-- trait id (a lowercase slug from that file) and a creature keeps what it got:
-- one-way, never replaced, never removed (rule 1).
--
-- The Worker decides which trait a hatch, an evolution, a bond tier or a wild
-- catch gives (shared/src/traits.ts) and calls grant_creature_trait. Existing
-- creatures read null (no trait) and keep working exactly as before.
--
-- Deploy order: apply 0096 before the Worker that ships ADR-0290.

alter table public.creatures
  add column trait text check (trait is null or trait ~ '^[a-z][a-z0-9-]{1,31}$');

-- Grants a creature its one trait. Refuses to replace an existing one (answers
-- unchanged with the creature), refuses another player's creature and a
-- malformed id.
create function public.grant_creature_trait(
  p_user_id uuid,
  p_creature_id uuid,
  p_trait text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.creatures;
begin
  if p_trait is null or p_trait !~ '^[a-z][a-z0-9-]{1,31}$' then
    return jsonb_build_object('outcome', 'invalid_trait');
  end if;

  select * into v_row
    from public.creatures
   where id = p_creature_id and owner_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  if v_row.trait is not null then
    return jsonb_build_object(
      'outcome', 'unchanged',
      'creature', to_jsonb(v_row)
    );
  end if;

  update public.creatures
     set trait = p_trait
   where id = p_creature_id
   returning * into v_row;

  return jsonb_build_object('outcome', 'granted', 'creature', to_jsonb(v_row));
end;
$$;

revoke execute on function public.grant_creature_trait(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.grant_creature_trait(uuid, uuid, text) to service_role;
