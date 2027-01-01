-- Dex tiers (cohesion audit #8, ADR-0165).
--
-- After the first catch of a species the dex still has reasons to meet it again:
-- a variant, at night, in every weather of its home biome, and bred. The Worker
-- records those facts from real events (catch, hatch, breed) through
-- `note_dex_tier`, one row per player and species, and `player_dex_list`
-- returns them next to the seen/caught counts. Additive only: existing
-- `player_dex` rows are untouched, and a player with no tier row reads as
-- false / empty for every tier.

create table public.player_dex_tiers (
  player_id uuid not null references public.profiles (id) on delete cascade,
  species_id text not null check (char_length(trim(species_id)) > 0),
  variant boolean not null default false,
  night boolean not null default false,
  weathers text[] not null default '{}'::text[],
  bred boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (player_id, species_id),
  constraint player_dex_tiers_weathers_card check (cardinality(weathers) <= 32)
);

alter table public.player_dex_tiers enable row level security;

revoke all on table public.player_dex_tiers from public, anon, authenticated;
grant all on table public.player_dex_tiers to service_role;

-- Records one real event for a species: variant, night, the weather it was
-- caught in, bred. Each flag only ever turns on; weathers accumulate sorted and
-- unique. The Worker computes every value from its own pulse and secrets.
create function public.note_dex_tier(
  p_user_id uuid,
  p_species_id text,
  p_variant boolean default false,
  p_night boolean default false,
  p_weather text default null,
  p_bred boolean default false,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_weather text[];
begin
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_species_id is null or p_species_id !~ '^[a-z0-9-]{1,40}$' then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  if p_weather is not null and p_weather !~ '^[a-z0-9-]{1,40}$' then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  v_weather := case when p_weather is null then '{}'::text[] else array[p_weather] end;
  insert into public.player_dex_tiers (
    player_id, species_id, variant, night, weathers, bred, updated_at
  )
  values (
    p_user_id,
    p_species_id,
    coalesce(p_variant, false),
    coalesce(p_night, false),
    v_weather,
    coalesce(p_bred, false),
    coalesce(p_now, now())
  )
  on conflict (player_id, species_id) do update
    set variant = public.player_dex_tiers.variant or excluded.variant,
        night = public.player_dex_tiers.night or excluded.night,
        bred = public.player_dex_tiers.bred or excluded.bred,
        weathers = (
          select coalesce(array_agg(distinct w order by w), '{}'::text[])
            from unnest(public.player_dex_tiers.weathers || excluded.weathers) as w
        ),
        updated_at = excluded.updated_at;
  return jsonb_build_object('outcome', 'ok');
end;
$$;

-- player_dex_list (0006) with the tier columns. The return type changes, so
-- the function is dropped and recreated with the same arguments.
drop function public.player_dex_list(uuid);

create function public.player_dex_list(p_user_id uuid)
returns table (
  species_id text,
  times_seen int,
  times_caught int,
  first_seen_at timestamptz,
  first_caught_at timestamptz,
  owned int,
  variant boolean,
  night boolean,
  weathers text[],
  bred boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with owned as (
    select c.species_id, count(*)::int as owned, min(c.created_at) as first_owned_at
      from public.creatures c
     where c.owner_id = p_user_id
     group by c.species_id
  ), tiers as (
    select * from public.player_dex_tiers where player_id = p_user_id
  )
  select coalesce(d.species_id, o.species_id) as species_id,
         coalesce(d.times_seen, 0) as times_seen,
         coalesce(d.times_caught, 0) as times_caught,
         coalesce(d.first_seen_at, o.first_owned_at) as first_seen_at,
         coalesce(d.first_caught_at, o.first_owned_at) as first_caught_at,
         coalesce(o.owned, 0) as owned,
         coalesce(t.variant, false) as variant,
         coalesce(t.night, false) as night,
         coalesce(t.weathers, '{}'::text[]) as weathers,
         coalesce(t.bred, false) as bred
    from (select * from public.player_dex where player_id = p_user_id) d
    full join owned o on o.species_id = d.species_id
    left join tiers t on t.species_id = coalesce(d.species_id, o.species_id)
   order by 1;
$$;

revoke execute on function public.note_dex_tier(
  uuid, text, boolean, boolean, text, boolean, timestamptz
) from public, anon, authenticated;
revoke execute on function public.player_dex_list(uuid) from public, anon, authenticated;

grant execute on function public.note_dex_tier(
  uuid, text, boolean, boolean, text, boolean, timestamptz
) to service_role;
grant execute on function public.player_dex_list(uuid) to service_role;
