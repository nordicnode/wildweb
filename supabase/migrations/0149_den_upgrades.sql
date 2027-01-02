-- Den upgrades (ADR-0577, task #13): crafted fixtures gain levels.
--
--   level 1  Ward Stone       +4 guard strength
--   level 2  Reinforced Ward  +7 guard strength
--   level 3  Grand Ward       +10 guard strength (hard cap)
--
-- One fixture per den (den_fixtures primary key, migration 0047), fading over
-- 72 hours and counting only while the placing tribe holds the den. Strength
-- feeds current_den_strength, so daily den yield rises through the existing
-- capped strength tier and weekly biome control sees at most +10 per den.
-- craft_recipe below starts from the latest definition (0047) and adds:
-- level/strength pairing checks and upgrade-only placement (a weaker ward
-- never replaces a standing stronger one, outcome 'fixture_stronger').

alter table public.den_fixtures
  add column if not exists level int not null default 1
  check (level between 1 and 3);

update public.den_fixtures
   set level = case kind
     when 'reinforced-ward' then 2
     when 'grand-ward' then 3
     else 1
   end;

-- Fixture strength is capped at 10 in the strength sum itself, so no stored
-- row can ever add more to yield or biome control (ADR-0577).

create or replace function public.current_den_strength(p_domain text, p_now timestamptz)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select sum(
      greatest(coalesce((c.stats ->> 'guard')::numeric, 0), 0)
      * greatest(0, least(1, 1 - extract(epoch from (p_now - g.posted_at)) / 259200))
    )
      from public.den_guards g
      join public.creatures c on c.id = g.creature_id
     where g.den_domain = p_domain
  ), 0)
  + coalesce((
    select sum(
      least(10, f.strength)::numeric
      * greatest(0, least(1, 1 - extract(epoch from (p_now - f.placed_at)) / (f.life_s)))
    )
      from (
        select fx.den_domain, fx.strength, fx.placed_at,
               greatest(1, extract(epoch from (fx.expires_at - fx.placed_at))) as life_s,
               fx.tribe_id
          from public.den_fixtures fx
         where fx.den_domain = p_domain
      ) f
      join public.dens d on d.domain = f.den_domain
     where d.owner_tribe = f.tribe_id
  ), 0);
$$;


create or replace function public.craft_recipe(
  p_user_id uuid,
  p_recipe text,
  p_kind text,
  p_inputs jsonb,
  p_target jsonb,
  p_now timestamptz,
  p_care_days int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_input jsonb;
  v_material text;
  v_need int;
  v_have int;
  v_missing jsonb := '[]'::jsonb;
  v_den_key text;
  v_creature public.creatures;
  v_egg public.eggs;
  v_den public.dens;
  v_lure public.site_lures;
  v_expires timestamptz;
  v_care_days int;
  v_hatch_at timestamptz;
  v_ints int;
  v_hours int;
  v_strength int;
  v_level int;
  v_fixture public.den_fixtures;
  v_tribe text;
  v_creature_id uuid;
  v_egg_id uuid;
begin
  if p_care_days is null or p_care_days < 1 or p_care_days > 7 then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  if p_recipe is null or char_length(p_recipe) > 64
     or p_kind is null or p_kind not in ('lure', 'fixture', 'purifier', 'incubator')
     or p_inputs is null or jsonb_typeof(p_inputs) <> 'array'
     or jsonb_array_length(p_inputs) < 1 or jsonb_array_length(p_inputs) > 4
     or p_target is null or jsonb_typeof(p_target) <> 'object' then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  -- Inputs: shape first, then the balance check (all or nothing).
  for v_input in select jsonb_array_elements(p_inputs) loop
    v_material := v_input ->> 'material';
    begin
      v_need := (v_input ->> 'count')::int;
    exception when others then
      return jsonb_build_object('outcome', 'invalid');
    end;
    if v_material is null or v_material !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
       or char_length(v_material) > 32
       or v_need is null or v_need < 1 or v_need > 99 then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    v_have := coalesce((v_profile.materials ->> v_material)::int, 0);
    if v_have < v_need then
      v_missing := v_missing || jsonb_build_array(
        jsonb_build_object('material', v_material, 'short', v_need - v_have)
      );
    end if;
  end loop;

  v_den_key := nullif(p_target ->> 'den_key', '');

  if p_kind = 'lure' then
    begin
      v_ints := (p_target ->> 'minutes')::int;
    exception when others then
      return jsonb_build_object('outcome', 'invalid');
    end;
    if v_den_key is null or char_length(v_den_key) > 200
       or v_ints is null or v_ints < 1 or v_ints > 240
       or jsonb_typeof(p_target -> 'tiers') <> 'object' then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    -- A weaker lure never replaces a stronger one that is still running.
    select * into v_lure from public.site_lures where den_key = v_den_key for update;
    if found and v_lure.expires_at > p_now
       and (select coalesce(sum(value::numeric), 0) from jsonb_each_text(v_lure.tiers))
         > (select coalesce(sum(value::numeric), 0) from jsonb_each_text(p_target -> 'tiers')) then
      return jsonb_build_object('outcome', 'lure_active', 'expires_at', v_lure.expires_at);
    end if;
  elsif p_kind = 'fixture' then
    begin
      v_strength := (p_target ->> 'strength')::int;
      v_level := coalesce((p_target ->> 'level')::int, 1);
      v_hours := (p_target ->> 'hours')::int;
    exception when others then
      return jsonb_build_object('outcome', 'invalid');
    end;
    v_tribe := nullif(p_target ->> 'tribe', '');
    if v_den_key is null or char_length(v_den_key) > 200
       or v_strength is null or v_strength < 1 or v_strength > 10
       or v_level is null or v_level < 1 or v_level > 3
       or v_strength <> (case v_level when 1 then 4 when 2 then 7 else 10 end)
       or v_hours is null or v_hours < 1 or v_hours > 72
       or v_tribe is null or v_tribe <> coalesce(v_profile.tribe_id, '') then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    select * into v_den from public.dens where domain = v_den_key for update;
    if not found or v_den.owner_tribe is null or v_den.owner_tribe <> v_tribe then
      return jsonb_build_object('outcome', 'den_not_owned');
    end if;
    -- Upgrade-only while a fixture stands (ADR-0577): a weaker ward never
    -- replaces a stronger one; same level refreshes, higher upgrades.
    select * into v_fixture from public.den_fixtures where den_domain = v_den_key for update;
    if found and v_fixture.tribe_id = v_tribe and v_fixture.expires_at > p_now
       and v_fixture.level > v_level then
      return jsonb_build_object('outcome', 'fixture_stronger');
    end if;
  elsif p_kind = 'purifier' then
    begin
      v_creature_id := (p_target ->> 'creature_id')::uuid;
      v_ints := (p_target ->> 'care_days')::int;
    exception when others then
      return jsonb_build_object('outcome', 'invalid');
    end;
    if v_ints is null or v_ints < 1 or v_ints > 7 then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    select * into v_creature
      from public.creatures
     where id = v_creature_id and owner_id = p_user_id
     for update;
    if not found then
      return jsonb_build_object('outcome', 'creature_not_found');
    end if;
    if v_creature.blighted_at is null or v_creature.cleansed_at is not null then
      return jsonb_build_object('outcome', 'not_blighted');
    end if;
  else
    begin
      v_egg_id := (p_target ->> 'egg_id')::uuid;
      v_hours := (p_target ->> 'hours')::int;
    exception when others then
      return jsonb_build_object('outcome', 'invalid');
    end;
    if v_hours is null or v_hours < 1 or v_hours > 24 then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    select * into v_egg
      from public.eggs
     where id = v_egg_id and owner_id = p_user_id and hatched_at is null
     for update;
    if not found then
      return jsonb_build_object('outcome', 'egg_not_found');
    end if;
    if v_egg.warm_nest_at is not null then
      return jsonb_build_object('outcome', 'egg_already_warmed');
    end if;
  end if;

  if jsonb_array_length(v_missing) > 0 then
    return jsonb_build_object('outcome', 'insufficient_materials', 'missing', v_missing);
  end if;

  -- Consume the inputs from the shared materials wallet (profiles.materials).
  for v_input in select jsonb_array_elements(p_inputs) loop
    v_material := v_input ->> 'material';
    v_need := (v_input ->> 'count')::int;
    v_profile.materials := jsonb_set(
      coalesce(v_profile.materials, '{}'::jsonb),
      array[v_material],
      to_jsonb(greatest(0, coalesce((v_profile.materials ->> v_material)::int, 0) - v_need)),
      true
    );
  end loop;
  update public.profiles
     set materials = v_profile.materials
   where id = p_user_id;

  if p_kind = 'lure' then
    insert into public.site_lures (den_key, owner_id, biome, tiers, expires_at, created_at)
    values (
      v_den_key,
      p_user_id,
      coalesce(nullif(p_target ->> 'biome', ''), 'unknown'),
      p_target -> 'tiers',
      p_now + make_interval(mins => v_ints),
      p_now
    )
    on conflict (den_key) do update
      set owner_id = excluded.owner_id,
          biome = excluded.biome,
          tiers = excluded.tiers,
          expires_at = greatest(public.site_lures.expires_at, p_now) + make_interval(mins => v_ints),
          created_at = excluded.created_at
    returning expires_at into v_expires;
    return jsonb_build_object(
      'outcome', 'crafted',
      'kind', 'lure',
      'den_key', v_den_key,
      'tiers', p_target -> 'tiers',
      'expires_at', v_expires
    );
  elsif p_kind = 'fixture' then
    v_expires := p_now + make_interval(hours => v_hours);
    insert into public.den_fixtures (den_domain, owner_id, tribe_id, kind, level, strength, placed_at, expires_at)
    values (v_den_key, p_user_id, v_tribe, p_recipe, v_level, v_strength, p_now, v_expires)
    on conflict (den_domain) do update
      set owner_id = excluded.owner_id,
          tribe_id = excluded.tribe_id,
          kind = excluded.kind,
          level = excluded.level,
          strength = excluded.strength,
          placed_at = excluded.placed_at,
          expires_at = excluded.expires_at;
    update public.dens
       set strength = public.current_den_strength(v_den_key, p_now),
           updated_at = p_now
     where domain = v_den_key
     returning * into v_den;
    if v_den.cell is not null then
      perform public.map_refresh_cell(v_den.cell, p_now);
    end if;
    return jsonb_build_object(
      'outcome', 'crafted',
      'kind', 'fixture',
      'den_key', v_den_key,
      'level', v_level,
      'strength', v_strength,
      'expires_at', v_expires
    );
  elsif p_kind = 'purifier' then
    -- Blight care days count progress toward p_care_days (the same cap and the
    -- same cleanse at the cap that tend_creature applies), so the purifier adds
    -- only one day's worth of care, never a day more than the cap needs.
    update public.creatures
       set blight_care_days = least(p_care_days, public.creatures.blight_care_days + v_ints),
           cleansed_at = case
             when public.creatures.blight_care_days + v_ints >= p_care_days then p_now
             else public.creatures.cleansed_at
           end
     where id = v_creature_id
     returning blight_care_days into v_care_days;
    return jsonb_build_object(
      'outcome', 'crafted',
      'kind', 'purifier',
      'creature_id', v_creature_id,
      'blight_care_days', v_care_days,
      'cleansed', v_care_days >= p_care_days
    );
  else
    update public.eggs
       set hatch_at = greatest(p_now, public.eggs.hatch_at - make_interval(hours => v_hours)),
           warm_nest_at = p_now
     where id = v_egg_id
     returning hatch_at into v_hatch_at;
    return jsonb_build_object(
      'outcome', 'crafted',
      'kind', 'incubator',
      'egg_id', v_egg_id,
      'hatch_at', v_hatch_at
    );
  end if;
end;
$$;

revoke execute on function public.craft_recipe(uuid, text, text, jsonb, jsonb, timestamptz, int)
  from public, anon, authenticated;
grant execute on function public.craft_recipe(uuid, text, text, jsonb, jsonb, timestamptz, int)
  to service_role;
