-- Bond storage and growth (cohesion audit #10, ADR-0175).
--
-- Every creature carries a bond 0-100 that rises as the player spends time with
-- it: guarding a den, fighting side by side, tending it after a knock-out, and
-- working together on a catch. The Worker passes the numbers to award_bond;
-- the client never writes bond. A nickname unlocks at Trusted (30).
--
-- Bond never falls below the tier it has reached: creatures_bond_guard clamps
-- any decrease to the floor of the highest tier reached. The thresholds mirror
-- BOND_TIERS in shared/src/bond.ts (a PGlite test pins the two together).
--
-- Deploy order: apply 0058 before the Worker that ships ADR-0175.

alter table public.creatures
  add column bond int not null default 0 check (bond >= 0 and bond <= 100),
  add column bond_tier smallint not null default 0 check (bond_tier between 0 and 4),
  add column bond_day int,
  add column bond_day_gain int not null default 0 check (bond_day_gain >= 0),
  add column nickname text check (nickname is null or (char_length(nickname) between 1 and 16));

-- Tier thresholds, the SQL copy of BOND_TIERS (shared/src/bond.ts).
create function public.bond_tier_of(p_bond int)
returns smallint
language sql
immutable
as $$
  select case
    when p_bond >= 85 then 4::smallint
    when p_bond >= 60 then 3::smallint
    when p_bond >= 30 then 2::smallint
    when p_bond >= 10 then 1::smallint
    else 0::smallint
  end;
$$;

create function public.bond_tier_floor(p_tier smallint)
returns int
language sql
immutable
as $$
  select case
    when p_tier >= 4 then 85
    when p_tier >= 3 then 60
    when p_tier >= 2 then 30
    when p_tier >= 1 then 10
    else 0
  end;
$$;

-- The tier a creature has reached never slips, and a decrease in bond is held
-- at the floor of the tier reached (a bond never decays below its last tier).
create function public.creatures_bond_guard()
returns trigger
language plpgsql
as $$
begin
  if new.bond < old.bond then
    new.bond := greatest(new.bond, public.bond_tier_floor(old.bond_tier));
  end if;
  new.bond_tier := greatest(old.bond_tier, public.bond_tier_of(new.bond));
  return new;
end;
$$;

create trigger creatures_bond_guard
before update on public.creatures
for each row execute function public.creatures_bond_guard();

-- Awards bond to up to 12 creatures of one owner in one call. Each target is
-- { creature_id } or { partner: true } (the starter, else the oldest), with an
-- optional amount (1-5, clamped). The daily cap (12 per creature per UTC day)
-- and the 100 ceiling are applied here. Answers the creatures that changed.
create function public.award_bond(
  p_user_id uuid,
  p_awards jsonb,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_award jsonb;
  v_id uuid;
  v_amount int;
  v_day int := floor(extract(epoch from (p_now at time zone 'UTC')) / 86400)::int;
  v_row public.creatures;
  v_gain int;
  v_added int;
  v_out jsonb := '[]'::jsonb;
begin
  if p_awards is null or jsonb_typeof(p_awards) <> 'array' or jsonb_array_length(p_awards) > 12 then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  for v_award in select value from jsonb_array_elements(p_awards) loop
    v_id := null;
    if jsonb_typeof(v_award) <> 'object' then
      continue;
    end if;
    v_amount := least(greatest(coalesce((v_award ->> 'amount')::numeric, 0)::int, 0), 5);
    if v_amount <= 0 then
      continue;
    end if;
    if (v_award ->> 'partner') = 'true' then
      select id into v_id
        from public.creatures
       where owner_id = p_user_id
       order by is_starter desc, created_at, id
       limit 1;
    elsif (v_award ->> 'creature_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_id := (v_award ->> 'creature_id')::uuid;
    end if;
    if v_id is null then
      continue;
    end if;

    select * into v_row from public.creatures
     where id = v_id and owner_id = p_user_id
     for update;
    if not found then
      continue;
    end if;

    v_gain := case when v_row.bond_day = v_day then v_row.bond_day_gain else 0 end;
    v_added := least(v_amount, greatest(0, 12 - v_gain), greatest(0, 100 - v_row.bond));
    if v_added <= 0 then
      continue;
    end if;

    update public.creatures
       set bond = v_row.bond + v_added,
           bond_day = v_day,
           bond_day_gain = v_gain + v_added
     where id = v_id
     returning * into v_row;

    v_out := v_out || jsonb_build_object(
      'creature_id', v_row.id,
      'bond', v_row.bond,
      'bond_tier', v_row.bond_tier,
      'added', v_added
    );
  end loop;

  return jsonb_build_object('outcome', 'ok', 'creatures', v_out);
end;
$$;

-- Give a creature a nickname (or clear it with an empty string / null). Unlocks
-- at Trusted (bond 30); the Worker checks the text, this checks the gate and
-- the 16-character ceiling again under the row lock.
create function public.set_creature_nickname(
  p_user_id uuid,
  p_creature_id uuid,
  p_nickname text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.creatures;
  v_name text := nullif(btrim(coalesce(p_nickname, '')), '');
begin
  if v_name is not null and char_length(v_name) > 16 then
    return jsonb_build_object('outcome', 'invalid_nickname');
  end if;

  select * into v_row from public.creatures
   where id = p_creature_id and owner_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;
  if v_name is not null and v_row.bond < 30 then
    return jsonb_build_object('outcome', 'bond_low');
  end if;

  update public.creatures
     set nickname = v_name
   where id = p_creature_id
   returning * into v_row;

  return jsonb_build_object('outcome', 'updated', 'creature', to_jsonb(v_row));
end;
$$;

revoke execute on function public.bond_tier_of(int) from public, anon, authenticated;
grant execute on function public.bond_tier_of(int) to service_role;
revoke execute on function public.bond_tier_floor(smallint) from public, anon, authenticated;
grant execute on function public.bond_tier_floor(smallint) to service_role;
revoke execute on function public.award_bond(uuid, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.award_bond(uuid, jsonb, timestamptz) to service_role;
revoke execute on function public.set_creature_nickname(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.set_creature_nickname(uuid, uuid, text) to service_role;
