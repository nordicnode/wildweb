-- Wildweb materials: inventory and forage (ADR-0145).
--
--   inventory         one row per player per material, the count held.
--   material_forages  one row per player per den key per UTC day: the once-a-
--                     day-per-site rule. Like dens and den_guards, den_key is
--                     the Worker's key (a curated domain or a secret-peppered
--                     wild key, ADR-0043); no visited domain is ever stored.
--
-- The Worker rolls which of the biome's two materials a forage yields from a
-- seed only it has (shared rollForageMaterial) and passes the id here.
-- Blightshards come from blight_cleanse's caller only (grant_material), never
-- from forage_material: no biome lists that id.

create table public.inventory (
  owner_id uuid not null references public.profiles (id) on delete cascade,
  material text not null check (material ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and char_length(material) <= 32),
  count int not null default 0 check (count between 0 and 1000000),
  updated_at timestamptz not null,
  primary key (owner_id, material)
);

create table public.material_forages (
  owner_id uuid not null references public.profiles (id) on delete cascade,
  den_key text not null check (char_length(den_key) between 1 and 200),
  day date not null,
  material text not null check (material ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and char_length(material) <= 32),
  foraged_at timestamptz not null,
  primary key (owner_id, den_key, day)
);

create index material_forages_owner_day_idx on public.material_forages (owner_id, day);

alter table public.inventory enable row level security;
alter table public.material_forages enable row level security;

revoke all on table public.inventory, public.material_forages from public, anon, authenticated;
grant all on table public.inventory, public.material_forages to service_role;

-- ---------------------------------------------------------------------------
-- forage_material: the one forage a player may take on a site today.

create function public.forage_material(
  p_user_id uuid,
  p_den_key text,
  p_material text,
  p_day date,
  p_daily_cap int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_today int;
  v_count int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_daily_cap is null or p_daily_cap < 1
     or p_den_key is null or char_length(p_den_key) = 0
     or p_material is null or p_material !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  if exists (
    select 1
      from public.material_forages
     where owner_id = p_user_id
       and den_key = p_den_key
       and day = p_day
  ) then
    return jsonb_build_object('outcome', 'already_foraged');
  end if;

  select count(*) into v_today
    from public.material_forages
   where owner_id = p_user_id
     and day = p_day;
  if v_today >= p_daily_cap then
    return jsonb_build_object('outcome', 'daily_cap');
  end if;

  insert into public.material_forages (owner_id, den_key, day, material, foraged_at)
  values (p_user_id, p_den_key, p_day, p_material, p_now);

  insert into public.inventory (owner_id, material, count, updated_at)
  values (p_user_id, p_material, 1, p_now)
  on conflict (owner_id, material) do update
    set count = public.inventory.count + 1,
        updated_at = p_now
  returning count into v_count;

  return jsonb_build_object(
    'outcome', 'foraged',
    'material', p_material,
    'count', v_count,
    'forages_today', v_today + 1
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- grant_material: add a material the game granted (Blightshards from a
-- cleanse, later den yield). Bounded per call; the player needs a profile.

create function public.grant_material(
  p_user_id uuid,
  p_material text,
  p_count int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_count int;
begin
  if p_count is null or p_count < 1 or p_count > 100
     or p_material is null or p_material !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  insert into public.inventory (owner_id, material, count, updated_at)
  values (p_user_id, p_material, p_count, p_now)
  on conflict (owner_id, material) do update
    set count = least(public.inventory.count + p_count, 1000000),
        updated_at = p_now
  returning count into v_count;

  return jsonb_build_object('outcome', 'granted', 'material', p_material, 'count', v_count);
end;
$$;

revoke execute on function public.forage_material(uuid, text, text, date, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.grant_material(uuid, text, int, timestamptz)
  from public, anon, authenticated;
grant execute on function public.forage_material(uuid, text, text, date, int, timestamptz)
  to service_role;
grant execute on function public.grant_material(uuid, text, int, timestamptz)
  to service_role;
