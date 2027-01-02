-- Living villages trade slice S3 (ADR-0534, docs/design/living-villages/trade.md §5.1):
-- market_trade, one atomic and idempotent batch of buys and sells at a hub
-- city market.
--
-- The Worker prices every line from the shared market rules and the stored
-- trade state, and sends only the intent plus each line's unit price and the
-- supply scope its delivery feeds. This function re-checks everything it can
-- on its own: the buy floor (10) is above the sell ceiling (8) whatever the
-- Worker sends, the 12-unit daily sell cap and the 20-unit 4-hour buy limit
-- live in `profiles.market_day` (0145), the profile row is locked for the
-- whole batch, and a repeated request id returns the stored result without
-- charging again. Every refusal returns before any Shells or materials move.
--
-- On a completed batch the function writes the `trades` row (sku
-- `market:batch`), adds the deliveries to `trade_tallies` (the same scope the
-- hourly tick reads for supply and hub prosperity) and answers the outcome.
-- Nothing here stores or returns a site, a domain or a player id (ADR-0043).
--
-- Deploy order: apply 0145, then this file (0146, renumbered from 0130,
-- ADR-0583), before the Worker that ships POST /market.

create or replace function public.market_trade(
  p_user_id uuid,
  p_request_id text,
  p_hub smallint,
  p_hub_at boolean,
  p_hour bigint,
  p_state_hour bigint,
  p_lines jsonb,
  p_buy_limit int,
  p_sell_cap int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_existing jsonb;
  v_existing_sku text;
  v_outcome jsonb;
  v_line jsonb;
  v_record record;
  v_side text;
  v_material text;
  v_qty int;
  v_unit int;
  v_scope int;
  v_day text;
  v_bucket bigint;
  v_sold int;
  v_sold_after int;
  v_buys jsonb;
  v_sells jsonb;
  v_buying jsonb;
  v_materials jsonb;
  v_held int;
  v_have int;
  v_shells int;
  v_cost int := 0;
  v_earned int := 0;
  v_total_buy int := 0;
  v_total_sell int := 0;
begin
  if p_request_id is null or p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' then
    return jsonb_build_object('outcome', 'invalid_request');
  end if;
  if p_hub is null or p_hub < 0 or p_hub > 23
     or p_hour is null or p_hour < 0
     or p_state_hour is null or p_state_hour < 0
     or p_sell_cap is null or p_sell_cap < 0 or p_sell_cap > 100
     or p_buy_limit is null or p_buy_limit < 0 or p_buy_limit > 1000
     or p_lines is null or jsonb_typeof(p_lines) <> 'array'
     or jsonb_array_length(p_lines) < 1 or jsonb_array_length(p_lines) > 8 then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  v_sells := '{}'::jsonb;
  v_buying := '{}'::jsonb;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(v_line) <> 'object'
       or jsonb_typeof(v_line -> 'qty') <> 'number'
       or jsonb_typeof(v_line -> 'unit') <> 'number'
       or jsonb_typeof(v_line -> 'scope') <> 'number' then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    v_side := v_line ->> 'side';
    v_material := v_line ->> 'material';
    if v_side is null or v_side not in ('buy', 'sell')
       or v_material is null or v_material !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
       or char_length(v_material) > 32 then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    v_qty := (v_line ->> 'qty')::int;
    v_unit := (v_line ->> 'unit')::int;
    v_scope := (v_line ->> 'scope')::int;
    if v_qty < 1 or v_qty > 50 then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    if v_scope < 100 or v_scope > 145 then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    if v_side = 'buy' and (v_unit < 10 or v_unit > 50) then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    if v_side = 'sell' and (v_unit < 1 or v_unit > 8) then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    if v_side = 'buy' then
      v_buying := v_buying || jsonb_build_object(
        v_material, coalesce((v_buying ->> v_material)::int, 0) + v_qty
      );
      v_cost := v_cost + v_unit * v_qty;
      v_total_buy := v_total_buy + v_qty;
    else
      v_sells := v_sells || jsonb_build_object(
        v_material, coalesce((v_sells ->> v_material)::int, 0) + v_qty
      );
      v_earned := v_earned + v_unit * v_qty;
      v_total_sell := v_total_sell + v_qty;
    end if;
  end loop;
  if v_cost > 100000 or v_earned > 100000 then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  select * into v_profile
    from public.profiles
   where id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  -- Idempotency: a repeated market request id returns the original result.
  -- A request id already used by a Trader purchase is refused, never replayed
  -- as a market batch (audit WILA-43).
  select outcome, sku into v_existing, v_existing_sku
    from public.trades
   where user_id = p_user_id and request_id = p_request_id;
  if found then
    if v_existing_sku is distinct from 'market:batch' then
      return jsonb_build_object('outcome', 'invalid_request');
    end if;
    return v_existing || jsonb_build_object('outcome', 'replayed', 'shells', v_profile.shells);
  end if;

  v_shells := v_profile.shells;
  v_materials := coalesce(v_profile.materials, '{}'::jsonb);
  v_day := to_char(p_now at time zone 'utc', 'YYYY-MM-DD');
  v_bucket := floor(extract(epoch from p_now) / 14400)::bigint;
  v_sold := case
    when v_profile.market_day ->> 'day' = v_day
      then coalesce((v_profile.market_day ->> 'sold')::int, 0)
    else 0
  end;
  if v_profile.market_day ->> 'bucket' = v_bucket::text then
    v_buys := coalesce(v_profile.market_day -> 'buys', '{}'::jsonb);
  else
    v_buys := '{}'::jsonb;
  end if;

  if v_sold + v_total_sell > p_sell_cap then
    return jsonb_build_object(
      'outcome', 'sell_cap',
      'cap', p_sell_cap,
      'sold', v_sold,
      'requested', v_total_sell,
      'shells', v_shells
    );
  end if;

  for v_record in
    select key as material, (value)::int as qty from jsonb_each(v_buying)
  loop
    v_have := coalesce((v_buys ->> v_record.material)::int, 0);
    if v_have + v_record.qty > p_buy_limit then
      return jsonb_build_object(
        'outcome', 'buy_limit',
        'material', v_record.material,
        'limit', p_buy_limit,
        'bought', v_have,
        'requested', v_record.qty,
        'shells', v_shells
      );
    end if;
  end loop;

  for v_record in
    select key as material, (value)::int as qty from jsonb_each(v_sells)
  loop
    v_held := coalesce((v_materials ->> v_record.material)::int, 0);
    if v_held < v_record.qty then
      return jsonb_build_object(
        'outcome', 'insufficient_materials',
        'material', v_record.material,
        'have', v_held,
        'want', v_record.qty,
        'shells', v_shells
      );
    end if;
  end loop;

  for v_record in
    select key as material, (value)::int as qty from jsonb_each(v_buying)
  loop
    v_held := coalesce((v_materials ->> v_record.material)::int, 0);
    if v_held + v_record.qty > 1000 then
      return jsonb_build_object(
        'outcome', 'inventory_full',
        'material', v_record.material,
        'have', v_held,
        'requested', v_record.qty,
        'shells', v_shells
      );
    end if;
  end loop;

  if v_shells + v_earned < v_cost then
    return jsonb_build_object(
      'outcome', 'insufficient_shells',
      'shells', v_shells,
      'cost', v_cost,
      'earned', v_earned
    );
  end if;

  for v_record in
    select key as material, (value)::int as qty from jsonb_each(v_sells)
  loop
    v_materials := jsonb_set(
      v_materials,
      array[v_record.material],
      to_jsonb(coalesce((v_materials ->> v_record.material)::int, 0) - v_record.qty),
      true
    );
  end loop;
  for v_record in
    select key as material, (value)::int as qty from jsonb_each(v_buying)
  loop
    v_materials := jsonb_set(
      v_materials,
      array[v_record.material],
      to_jsonb(coalesce((v_materials ->> v_record.material)::int, 0) + v_record.qty),
      true
    );
    v_buys := v_buys || jsonb_build_object(
      v_record.material,
      coalesce((v_buys ->> v_record.material)::int, 0) + v_record.qty
    );
  end loop;
  v_sold_after := v_sold + v_total_sell;

  update public.profiles
     set shells = v_shells + v_earned - v_cost,
         materials = v_materials,
         market_day = jsonb_build_object(
           'day', v_day,
           'sold', v_sold_after,
           'bucket', v_bucket,
           'buys', v_buys
         )
   where id = p_user_id
  returning shells into v_shells;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_qty := (v_line ->> 'qty')::int;
    v_scope := (v_line ->> 'scope')::int;
    perform public.trade_tally_add(p_hour, v_scope::smallint, 2::smallint, v_qty);
    if v_line ->> 'side' = 'sell' then
      -- One prosperity credit per sold unit. The client-asserted hub_at
      -- flag buys nothing extra (audit WILA-43): it stays in the signature
      -- only so a caller can pass it without a second migration.
      perform public.trade_tally_add(p_hour, (200 + p_hub)::smallint, 2::smallint, v_qty);
    end if;
  end loop;

  v_outcome := jsonb_build_object(
    'outcome', 'traded',
    'hub', p_hub,
    'state_hour', p_state_hour,
    'shells', v_shells,
    'spent', v_cost,
    'earned', v_earned,
    'bought', v_total_buy,
    'sold', v_total_sell,
    'sold_today', v_sold_after,
    'sell_cap', p_sell_cap
  );

  insert into public.trades (user_id, request_id, sku, price, outcome)
  values (p_user_id, p_request_id, 'market:batch', v_cost, v_outcome);

  return v_outcome;
end;
$$;

revoke all on function public.market_trade(
  uuid, text, smallint, boolean, bigint, bigint, jsonb, int, int, timestamptz
) from public, anon, authenticated;
grant execute on function public.market_trade(
  uuid, text, smallint, boolean, bigint, bigint, jsonb, int, int, timestamptz
) to service_role;
