-- Wildweb battle orders (D5/B3, ADR-0117): one orders document per creature.
--
-- creatures.orders stores saved orders ({ "rules": [...], "overexert"?: ... })
-- as jsonb, defaulting to an empty rules list (automatic suggested orders).
-- Existing creatures keep their rows and gain the default. The Worker validates
-- conditions, targets, technique ids and the creature's rule slots before
-- calling the RPC; Postgres checks the document shape, the 7-rule ceiling and
-- the 1 KB size cap.

alter table public.creatures
  add column orders jsonb not null default '{"rules":[]}'::jsonb;

create function public.creature_orders_ok(p_orders jsonb)
returns boolean
language sql
immutable
as $$
  select p_orders is not null
     and jsonb_typeof(p_orders) = 'object'
     and p_orders ? 'rules'
     and jsonb_typeof(p_orders->'rules') = 'array'
     and jsonb_array_length(p_orders->'rules') <= 7
     and octet_length(p_orders::text) <= 1024
     and (p_orders - 'rules' - 'overexert') = '{}'::jsonb
     and (
       p_orders->'overexert' is null
       or (
         jsonb_typeof(p_orders->'overexert') = 'string'
         and p_orders->>'overexert' in ('never', 'if-ko')
       )
     )
     and not exists (
       select 1
         from jsonb_array_elements(p_orders->'rules') as rule
        where jsonb_typeof(rule) <> 'object'
     );
$$;

alter table public.creatures
  add constraint creatures_orders_shape check (public.creature_orders_ok(orders));

-- Replace a creature's orders (ADR-0117). Empty rules reset to automatic
-- suggested orders. Allowed in any state (like training, loadouts and items).
-- Unknown creatures or someone else's creature answer creature_not_found; a
-- malformed document answers invalid_orders and changes nothing.
create function public.set_creature_orders(
  p_user_id uuid,
  p_creature_id uuid,
  p_orders jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_creature public.creatures;
begin
  if p_orders is null or not public.creature_orders_ok(p_orders) then
    return jsonb_build_object('outcome', 'invalid_orders');
  end if;

  select * into v_creature
    from public.creatures
   where id = p_creature_id and owner_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  update public.creatures
     set orders = p_orders
   where id = p_creature_id
   returning * into v_creature;

  return jsonb_build_object('outcome', 'updated', 'creature', to_jsonb(v_creature));
end;
$$;

revoke execute on function public.creature_orders_ok(jsonb) from public, anon, authenticated;
grant execute on function public.creature_orders_ok(jsonb) to service_role;
revoke execute on function public.set_creature_orders(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.set_creature_orders(uuid, uuid, jsonb) to service_role;
