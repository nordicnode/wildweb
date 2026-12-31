-- Wildweb held items (D4/B2b, ADR-0116): one held item per creature.
--
-- creatures.held_item stores a held item id from data/items.json, or null for
-- none. Existing creatures keep their rows and start with no held item. The
-- Worker validates the id against data/items.json before calling the RPC;
-- Postgres checks the slug shape only.

alter table public.creatures
  add column held_item text;

alter table public.creatures
  add constraint creatures_held_item_shape check (
    held_item is null or held_item ~ '^[a-z][a-z0-9-]{1,31}$'
  );

-- Equip or clear a creature's held item (ADR-0116). p_held_item null clears
-- it; a valid item id from data/items.json equips it. Allowed in any state
-- (like training and loadouts). Unknown creatures or someone else's creature
-- answer creature_not_found; a malformed item id answers invalid_item and
-- changes nothing.
create function public.set_creature_item(
  p_user_id uuid,
  p_creature_id uuid,
  p_held_item text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_creature public.creatures;
begin
  if p_held_item is not null and p_held_item !~ '^[a-z][a-z0-9-]{1,31}$' then
    return jsonb_build_object('outcome', 'invalid_item');
  end if;

  select * into v_creature
    from public.creatures
   where id = p_creature_id and owner_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  update public.creatures
     set held_item = p_held_item
   where id = p_creature_id
   returning * into v_creature;

  return jsonb_build_object('outcome', 'updated', 'creature', to_jsonb(v_creature));
end;
$$;

revoke execute on function public.set_creature_item(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.set_creature_item(uuid, uuid, text) to service_role;
