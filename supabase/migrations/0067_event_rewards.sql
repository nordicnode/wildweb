-- Wildweb event rewards (audit #15, ADR-0191): the Starshard sink.
--
-- trade_buy_cosmetic is the Trader's second currency: one atomic, idempotent
-- purchase of an event cosmetic (a title) paid with an event material instead
-- of Shells. The Worker decides the material and the quantity from the shared
-- catalogue and passes them here; the client sends only the sku and a request
-- id. Event materials live in the one materials purse (profiles.materials,
-- ADR-0155), the same one 0066 writes; the trades table makes a repeated
-- request id return the original result instead of charging twice.
-- Ownership of the bought title is recorded in the one titles ledger,
-- trainer_titles (0084), so the title stays equippable through the normal
-- equip path; 0067 must therefore be applied after 0084.
--
-- Deploy order: apply 0066, 0067 and 0084 before the Worker that ships ADR-0191.

create function public.trade_buy_cosmetic(
  p_user_id uuid,
  p_request_id text,
  p_sku text,
  p_title text,
  p_material_id text,
  p_quantity int,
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
  v_balance int;
  v_outcome jsonb;
begin
  if p_request_id is null or p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' then
    return jsonb_build_object('outcome', 'invalid_request');
  end if;
  if p_sku is null or p_sku !~ '^[a-z0-9][a-z0-9:-]{1,63}$' then
    return jsonb_build_object('outcome', 'invalid_trade');
  end if;
  if p_title is null or p_title !~ '^[a-z][a-z0-9-]{1,31}$' then
    return jsonb_build_object('outcome', 'invalid_trade');
  end if;
  if p_material_id is null or p_material_id !~ '^[a-z][a-z0-9-]{1,31}$' then
    return jsonb_build_object('outcome', 'invalid_trade');
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 99 then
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

  v_balance := coalesce((v_profile.materials ->> p_material_id)::int, 0);
  if v_balance < p_quantity then
    return jsonb_build_object(
      'outcome', 'insufficient_material',
      'material_id', p_material_id,
      'quantity', v_balance,
      'cost', p_quantity
    );
  end if;

  update public.profiles
     set materials = jsonb_set(
           materials,
           array[p_material_id],
           to_jsonb(v_balance - p_quantity)
         ),
         title = p_title
   where id = p_user_id
   returning (materials ->> p_material_id)::int into v_balance;

  insert into public.trainer_titles (player_id, title_id, earned_at)
  values (p_user_id, p_title, coalesce(p_now, now()))
  on conflict (player_id, title_id) do nothing;

  v_outcome := jsonb_build_object(
    'outcome', 'purchased',
    'kind', 'cosmetic',
    'title', p_title,
    'material_id', p_material_id,
    'material_quantity', p_quantity,
    'material_balance', v_balance,
    'price', 0,
    'shells', v_profile.shells
  );

  insert into public.trades (user_id, request_id, sku, price, outcome, created_at)
  values (p_user_id, p_request_id, p_sku, 0, v_outcome, p_now);

  return v_outcome;
end;
$$;

revoke execute on function public.trade_buy_cosmetic(uuid, text, text, text, text, int, timestamptz)
  from public, anon, authenticated;
grant execute on function public.trade_buy_cosmetic(uuid, text, text, text, text, int, timestamptz)
  to service_role;
