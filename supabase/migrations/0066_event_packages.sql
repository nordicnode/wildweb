-- Wildweb event packages (audit #15, ADR-0190): what a real-world event pays.
--
-- Event materials live in the one materials purse the game already has
-- (profiles.materials jsonb, migration 0050; ADR-0155/ADR-0145), the same way
-- den_yield credits it, so a Starshard is visible to the inventory and can be
-- spent at the Trader (ADR-0191) without a second wallet.
-- event_grants makes every event reward one-time per grant key, so a replayed
-- catch or a retried cron never pays twice. grant_event_reward is the single
-- writer: the Worker decides the drop and passes the key and the item.
-- Event titles (Starwatcher and the rest) are priced at the Trader and bought
-- there (ADR-0151, ADR-0191); this function pays materials only and refuses a
-- cosmetic grant with `invalid_reward`, so nothing equips a title for free.
-- Deploy order: apply 0066 before the Worker that ships ADR-0190.

create table public.event_grants (
  user_id uuid not null references public.profiles (id) on delete cascade,
  grant_key text not null check (grant_key ~ '^[a-z0-9:-]{2,96}$'),
  event_id text not null check (event_id ~ '^[a-z0-9-]{2,64}$'),
  kind text not null check (kind = 'material'),
  item_id text not null check (item_id ~ '^[a-z][a-z0-9-]{1,31}$'),
  quantity int not null default 1 check (quantity between 1 and 99),
  granted_at timestamptz not null default now(),
  primary key (user_id, grant_key)
);

alter table public.event_grants enable row level security;

revoke all on table public.event_grants from public, anon, authenticated;
grant all on table public.event_grants to service_role;

create function public.grant_event_reward(
  p_user_id uuid,
  p_grant_key text,
  p_event_id text,
  p_kind text,
  p_item_id text,
  p_quantity int default 1,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing public.event_grants;
  v_before int;
  v_balance int;
  v_capped boolean := false;
begin
  if p_grant_key is null or p_grant_key !~ '^[a-z0-9:-]{2,96}$' then
    return jsonb_build_object('outcome', 'invalid_reward');
  end if;
  if p_event_id is null or p_event_id !~ '^[a-z0-9-]{2,64}$' then
    return jsonb_build_object('outcome', 'invalid_reward');
  end if;
  if p_kind is null or p_kind <> 'material' then
    return jsonb_build_object('outcome', 'invalid_reward');
  end if;
  if p_item_id is null or p_item_id !~ '^[a-z][a-z0-9-]{1,31}$' then
    return jsonb_build_object('outcome', 'invalid_reward');
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 99 then
    return jsonb_build_object('outcome', 'invalid_reward');
  end if;

  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  select * into v_existing
    from public.event_grants
   where user_id = p_user_id and grant_key = p_grant_key;
  if found then
    select coalesce((materials ->> v_existing.item_id)::int, 0) into v_balance
      from public.profiles
     where id = p_user_id;
    return jsonb_build_object(
      'outcome', 'already_granted',
      'kind', v_existing.kind,
      'item_id', v_existing.item_id,
      'quantity', v_existing.quantity,
      'balance', coalesce(v_balance, 0),
      'capped', false
    );
  end if;

  insert into public.event_grants (user_id, grant_key, event_id, kind, item_id, quantity, granted_at)
  values (p_user_id, p_grant_key, p_event_id, p_kind, p_item_id, p_quantity, p_now);

  select coalesce((materials ->> p_item_id)::int, 0) into v_before
    from public.profiles
   where id = p_user_id;
  v_capped := v_before + p_quantity > 1000;
  update public.profiles
     set materials = jsonb_set(
       materials,
       array[p_item_id],
       to_jsonb(least(1000, v_before + p_quantity))
     )
   where id = p_user_id
   returning (materials ->> p_item_id)::int into v_balance;

  return jsonb_build_object(
    'outcome', 'granted',
    'kind', p_kind,
    'item_id', p_item_id,
    'quantity', p_quantity,
    'balance', v_balance,
    'capped', v_capped
  );
end;
$$;

revoke execute on function public.grant_event_reward(uuid, text, text, text, text, int, timestamptz)
  from public, anon, authenticated;
grant execute on function public.grant_event_reward(uuid, text, text, text, text, int, timestamptz)
  to service_role;
