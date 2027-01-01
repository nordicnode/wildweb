-- Wildweb security review of the Trader (ADR-0235): trade_buy refuses
-- purchases that would take Shells and hand back nothing.
--
-- trade_buy is recreated from its 0049 definition with three guards added
-- before any write:
--   1. item    a stack already at 99 (INVENTORY_MAX_STACK) is refused with
--              `inventory_full` instead of charging for a no-op.
--   2. tonic   a tonic is only sold when all of its training points fit under
--              the 120 budget; a partial fill is refused with `tp_overflow`
--              (a full creature keeps answering `tp_full`).
--   3. rename  a name another trainer already uses (case-insensitive) is
--              refused with `trainer_name_taken`; an advisory lock on the
--              lowercased name keeps two concurrent renames from both winning.
--
-- Every refusal returns before Shells are taken and before a trades row is
-- written, so the same request id can be retried with a valid target. The
-- signature, idempotency, row locks and prices are unchanged (0049, ADR-0151).

create or replace function public.trade_buy(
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
    -- A full stack buys nothing: refuse before charging.
    select quantity into v_quantity
      from public.player_items
     where user_id = p_user_id and item_id = p_item_id
       for update;
    if coalesce(v_quantity, 0) >= 99 then
      return jsonb_build_object('outcome', 'inventory_full');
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
    -- Only sell a tonic when every point of it fits: no paying for a partial.
    if v_used + v_creature.tp_unspent + p_amount > 120 then
      return jsonb_build_object('outcome', 'tp_overflow');
    end if;
    v_unspent := v_creature.tp_unspent + p_amount;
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
    -- No impersonating another trainer: one lock per lowercased name.
    perform pg_advisory_xact_lock(hashtext('wildweb.trainer_name:' || lower(v_name)));
    if exists (
      select 1 from public.profiles
       where id <> p_user_id and lower(display_name) = lower(v_name)
    ) then
      return jsonb_build_object('outcome', 'trainer_name_taken');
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
