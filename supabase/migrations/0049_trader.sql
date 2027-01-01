-- Wildweb Trader (audit #1, ADR-0151): the Shells sink.
--
-- trade_buy is one atomic, idempotent purchase. The Worker decides the price
-- from the shared catalogue (data in shared/src/trader.ts) and passes it here;
-- the client sends only the sku and a request id. Every refusal returns before
-- any Shells are taken, and the trades table makes a repeated request id
-- return the original result instead of charging twice. profiles.shells has a
-- check (shells >= 0), so a balance can never go negative.
--
-- kinds:
--   item    adds one held item to player_items (stacks to 99)
--   tonic   adds p_amount training points to one owned creature (capped at 120)
--   warmth  takes p_amount hours off one unhatched, not-yet-ready owned egg
--   rename  sets profiles.display_name to p_text (1-20 printable characters)
--   title   sets profiles.title (cosmetic slug)

alter table public.profiles
  add column title text;

alter table public.profiles
  add constraint profiles_title_shape check (
    title is null or title ~ '^[a-z][a-z0-9-]{1,31}$'
  );

create table public.trades (
  user_id uuid not null references public.profiles (id) on delete cascade,
  request_id text not null check (request_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  sku text not null check (sku ~ '^[a-z0-9][a-z0-9:-]{1,63}$'),
  price int not null check (price >= 0 and price <= 100000),
  outcome jsonb not null check (jsonb_typeof(outcome) = 'object'),
  created_at timestamptz not null default now(),
  primary key (user_id, request_id)
);

alter table public.trades enable row level security;

revoke all on table public.trades from public, anon, authenticated;
grant all on table public.trades to service_role;

create function public.trade_buy(
  p_user_id uuid,
  p_request_id text,
  p_sku text,
  p_kind text,
  p_price int,
  p_item_id text default null,
  p_creature_id uuid default null,
  p_egg_id uuid default null,
  p_text text default null,
  p_amount int default 0,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_existing jsonb;
  v_shells int;
  v_outcome jsonb;
  v_quantity int;
  v_creature public.creatures;
  v_egg public.eggs;
  v_used int;
  v_unspent int;
  v_name text;
  v_title text;
  v_hatch_at timestamptz;
begin
  if p_request_id is null or p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' then
    return jsonb_build_object('outcome', 'invalid_request');
  end if;
  if p_sku is null or p_sku !~ '^[a-z0-9][a-z0-9:-]{1,63}$' then
    return jsonb_build_object('outcome', 'invalid_trade');
  end if;
  if p_kind is null or p_kind not in ('item', 'tonic', 'warmth', 'rename', 'title') then
    return jsonb_build_object('outcome', 'invalid_trade');
  end if;
  if p_price is null or p_price < 0 or p_price > 100000 then
    return jsonb_build_object('outcome', 'invalid_trade');
  end if;

  select * into v_profile
    from public.profiles
   where id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  -- Idempotency: a repeated request id returns the original purchase.
  select outcome into v_existing
    from public.trades
   where user_id = p_user_id and request_id = p_request_id;
  if found then
    return v_existing || jsonb_build_object(
      'outcome', 'replayed',
      'shells', v_profile.shells
    );
  end if;

  if v_profile.shells < p_price then
    return jsonb_build_object(
      'outcome', 'insufficient_shells',
      'shells', v_profile.shells,
      'price', p_price
    );
  end if;

  if p_kind = 'item' then
    if p_item_id is null or p_item_id !~ '^[a-z][a-z0-9-]{1,31}$' then
      return jsonb_build_object('outcome', 'invalid_trade');
    end if;
    insert into public.player_items (user_id, item_id, quantity)
    values (p_user_id, p_item_id, 1)
    on conflict (user_id, item_id) do update
      set quantity = least(99, public.player_items.quantity + 1)
    returning quantity into v_quantity;
    v_outcome := jsonb_build_object(
      'outcome', 'purchased',
      'kind', 'item',
      'item_id', p_item_id,
      'quantity', v_quantity
    );
  elsif p_kind = 'tonic' then
    if p_creature_id is null or p_amount is null or p_amount < 1 or p_amount > 40 then
      return jsonb_build_object('outcome', 'invalid_trade');
    end if;
    select * into v_creature
      from public.creatures
     where id = p_creature_id and owner_id = p_user_id
     for update;
    if not found then
      return jsonb_build_object('outcome', 'creature_not_found');
    end if;
    v_used := public.creature_tp_sum(v_creature.tp);
    if v_used + v_creature.tp_unspent >= 120 then
      return jsonb_build_object('outcome', 'tp_full');
    end if;
    v_unspent := least(120 - v_used, v_creature.tp_unspent + p_amount);
    update public.creatures
       set tp_unspent = v_unspent
     where id = p_creature_id;
    v_outcome := jsonb_build_object(
      'outcome', 'purchased',
      'kind', 'tonic',
      'creature_id', p_creature_id,
      'tp_unspent', v_unspent
    );
  elsif p_kind = 'warmth' then
    if p_egg_id is null or p_amount is null or p_amount < 1 or p_amount > 24 then
      return jsonb_build_object('outcome', 'invalid_trade');
    end if;
    select * into v_egg
      from public.eggs
     where id = p_egg_id and owner_id = p_user_id
     for update;
    if not found then
      return jsonb_build_object('outcome', 'egg_not_found');
    end if;
    if v_egg.hatched_at is not null then
      return jsonb_build_object('outcome', 'egg_hatched');
    end if;
    if v_egg.hatch_at <= p_now then
      return jsonb_build_object('outcome', 'egg_ready');
    end if;
    v_hatch_at := greatest(v_egg.hatch_at - make_interval(hours => p_amount), p_now);
    update public.eggs
       set hatch_at = v_hatch_at
     where id = p_egg_id;
    v_outcome := jsonb_build_object(
      'outcome', 'purchased',
      'kind', 'warmth',
      'egg_id', p_egg_id,
      'hatch_at', v_hatch_at
    );
  elsif p_kind = 'rename' then
    v_name := btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'));
    if char_length(v_name) < 1
       or char_length(v_name) > 20
       or v_name ~ '[[:cntrl:]<>\\]' then
      return jsonb_build_object('outcome', 'invalid_trainer_name');
    end if;
    update public.profiles
       set display_name = v_name
     where id = p_user_id;
    v_outcome := jsonb_build_object(
      'outcome', 'purchased',
      'kind', 'rename',
      'display_name', v_name
    );
  else
    if p_text is null or p_text !~ '^[a-z][a-z0-9-]{1,31}$' then
      return jsonb_build_object('outcome', 'invalid_trade');
    end if;
    v_title := p_text;
    update public.profiles
       set title = v_title
     where id = p_user_id;
    v_outcome := jsonb_build_object(
      'outcome', 'purchased',
      'kind', 'title',
      'title', v_title
    );
  end if;

  update public.profiles
     set shells = shells - p_price
   where id = p_user_id
   returning shells into v_shells;

  v_outcome := v_outcome || jsonb_build_object('shells', v_shells, 'price', p_price);

  insert into public.trades (user_id, request_id, sku, price, outcome, created_at)
  values (p_user_id, p_request_id, p_sku, p_price, v_outcome, p_now);

  return v_outcome;
end;
$$;

revoke execute on function public.trade_buy(uuid, text, text, text, int, text, uuid, uuid, text, int, timestamptz)
  from public, anon, authenticated;
grant execute on function public.trade_buy(uuid, text, text, text, int, text, uuid, uuid, text, int, timestamptz)
  to service_role;
