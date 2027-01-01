-- Wildweb item ownership (audit #1, ADR-0150).
--
-- Held items are owned, not a free setting: player_items holds how many of each
-- item a player owns, and set_creature_item only equips an item the player owns.
-- Every player starts with one starter item (berry-pouch, shared STARTER_ITEM_ID)
-- and keeps it: it is never consumed, so nobody is locked out.
--
-- Existing players keep the items their creatures already hold (granted once
-- here) and get the starter item. The Worker checks item ids against
-- data/items.json; Postgres checks the slug shape and the stack cap only.

create table public.player_items (
  user_id uuid not null references public.profiles (id) on delete cascade,
  item_id text not null check (item_id ~ '^[a-z][a-z0-9-]{1,31}$'),
  quantity int not null default 1 check (quantity between 0 and 99),
  first_at timestamptz not null default now(),
  primary key (user_id, item_id)
);

alter table public.player_items enable row level security;

revoke all on table public.player_items from public, anon, authenticated;
grant all on table public.player_items to service_role;

-- Every existing profile gets the starter item.
insert into public.player_items (user_id, item_id, quantity)
select id, 'berry-pouch', 1 from public.profiles
on conflict (user_id, item_id) do nothing;

-- Every item a creature already holds stays equippable for its owner.
insert into public.player_items (user_id, item_id, quantity)
select distinct owner_id, held_item, 1
  from public.creatures
 where held_item is not null
on conflict (user_id, item_id) do nothing;

-- New profiles get the starter item as they are created.
create function public.profiles_grant_starter_item()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.player_items (user_id, item_id, quantity)
  values (new.id, 'berry-pouch', 1)
  on conflict (user_id, item_id) do nothing;
  return new;
end;
$$;

create trigger profiles_grant_starter_item
  after insert on public.profiles
  for each row execute function public.profiles_grant_starter_item();

revoke execute on function public.profiles_grant_starter_item() from public, anon, authenticated;

-- grant_item: adds an item to a player's inventory (the Trader, rewards and
-- future gifts all go through here). Quantities stack up to 99.
create function public.grant_item(
  p_user_id uuid,
  p_item_id text,
  p_quantity int default 1
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_quantity int;
begin
  if p_item_id is null or p_item_id !~ '^[a-z][a-z0-9-]{1,31}$' then
    return jsonb_build_object('outcome', 'invalid_item');
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 99 then
    return jsonb_build_object('outcome', 'invalid_quantity');
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  insert into public.player_items (user_id, item_id, quantity)
  values (p_user_id, p_item_id, least(p_quantity, 99))
  on conflict (user_id, item_id) do update
    set quantity = least(99, public.player_items.quantity + excluded.quantity)
  returning quantity into v_quantity;

  return jsonb_build_object(
    'outcome', 'granted',
    'item_id', p_item_id,
    'quantity', v_quantity
  );
end;
$$;

revoke execute on function public.grant_item(uuid, text, int) from public, anon, authenticated;
grant execute on function public.grant_item(uuid, text, int) to service_role;

-- set_creature_item (replaces 0025): an item can only be equipped when the
-- player owns it. Clearing (null) always works; the ownership check runs
-- before any write and leaves the creature untouched when it refuses.
create or replace function public.set_creature_item(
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

  if p_held_item is not null and not exists (
    select 1 from public.player_items
     where user_id = p_user_id and item_id = p_held_item and quantity > 0
  ) then
    return jsonb_build_object('outcome', 'item_not_owned');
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
