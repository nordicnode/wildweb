-- Wildweb village requests and claims (living villages C9, ADR-0537).
--
-- One paid request per village per UTC day and five a day in total. The row
-- names the player, the UTC day and a 16-bit bucket of the peppered den key
-- (the same bucket form encounter_attempts uses, ADR-0043): it never stores a
-- domain or a full den key, so a leaked claim row cannot say which site a
-- player was on. The Worker derives the request itself from the pulse day
-- seed and the den key, checks the delivery/show/catch condition against
-- server-owned state and passes the reward it computed; this RPC enforces the
-- caps, the material spend and the payout atomically under the profile lock.
-- Deploy order: apply 0132 before the Worker that ships POST /village/claim.

create table if not exists public.village_claims (
  player_id uuid not null references public.profiles (id) on delete cascade,
  utc_day date not null,
  bucket16 text not null check (
    bucket16 ~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4}$'
  ),
  claimed_at timestamptz not null,
  primary key (player_id, utc_day, bucket16)
);

create index if not exists village_claims_day_idx on public.village_claims (player_id, utc_day);
create index if not exists village_claims_claimed_at_idx on public.village_claims (claimed_at);

alter table public.village_claims enable row level security;

revoke all on table public.village_claims from public, anon, authenticated;
grant all on table public.village_claims to service_role;

-- Lifetime count of paid village requests, no village identity (reasons 4.5:
-- titles like "Good Neighbour" read this aggregate).
alter table public.profiles
  add column if not exists village_helps int not null default 0 check (village_helps >= 0);

-- village_claim: spend the delivery materials (if any), pay 12–18 Shells,
-- record the claim and count the help. `p_shells` is capped to the tuned band
-- here so a buggy caller cannot mint Shells.
create or replace function public.village_claim(
  p_user_id uuid,
  p_utc_day date,
  p_bucket16 text,
  p_kind text,
  p_shells int,
  p_material text default null,
  p_material_count int default null,
  p_bonus_material text default null,
  p_species_id text default null,
  p_creature_id uuid default null,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_count int;
  v_held int;
  v_reward int;
  v_shells int;
  v_helps int;
  v_day_start timestamptz;
  v_day_end timestamptz;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_utc_day is null
     or p_now is null
     or p_bucket16 is null
     or p_bucket16 !~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4}$'
     or p_kind is null
     or p_kind not in ('delivery', 'show', 'catch') then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  if exists (
    select 1 from public.village_claims
     where player_id = p_user_id and utc_day = p_utc_day and bucket16 = p_bucket16
  ) then
    return jsonb_build_object('outcome', 'already_helped');
  end if;

  select count(*) into v_count
    from public.village_claims
   where player_id = p_user_id and utc_day = p_utc_day;
  if v_count >= 5 then
    return jsonb_build_object('outcome', 'daily_limit');
  end if;

  v_day_start := (p_utc_day::timestamp at time zone 'UTC');
  v_day_end := ((p_utc_day + 1)::timestamp at time zone 'UTC');

  if p_kind = 'delivery' then
    if p_material is null or p_material !~ '^[a-z][a-z0-9-]{0,31}$'
       or p_material_count is null or p_material_count < 1 or p_material_count > 10 then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    v_held := coalesce((v_profile.materials ->> p_material)::int, 0);
    if v_held < p_material_count then
      return jsonb_build_object(
        'outcome', 'materials_missing',
        'material', p_material,
        'have', v_held,
        'need', p_material_count
      );
    end if;
  elsif p_kind = 'show' then
    if p_species_id is null or p_creature_id is null then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    if not exists (
      select 1 from public.creatures
       where id = p_creature_id and owner_id = p_user_id and species_id = p_species_id
    ) then
      return jsonb_build_object('outcome', 'condition_not_met');
    end if;
  elsif p_kind = 'catch' then
    if p_species_id is null then
      return jsonb_build_object('outcome', 'invalid');
    end if;
    if not exists (
      select 1 from public.encounter_attempts
       where player_id = p_user_id
         and den_key = p_bucket16
         and species_id = p_species_id
         and caught
         and attempted_at >= v_day_start
         and attempted_at < v_day_end
    ) then
      return jsonb_build_object('outcome', 'condition_not_met');
    end if;
  end if;

  if p_kind = 'delivery' then
    update public.profiles
       set materials = jsonb_set(
             materials,
             array[p_material],
             to_jsonb(v_held - p_material_count),
             true)
     where id = p_user_id;
    if p_bonus_material is not null
       and p_bonus_material ~ '^[a-z][a-z0-9-]{0,31}$' then
      update public.profiles
         set materials = jsonb_set(
               materials,
               array[p_bonus_material],
               to_jsonb(least(1000, coalesce((materials ->> p_bonus_material)::int, 0) + 1)),
               true)
       where id = p_user_id;
    end if;
  end if;

  insert into public.village_claims (player_id, utc_day, bucket16, claimed_at)
  values (p_user_id, p_utc_day, p_bucket16, p_now);

  v_reward := least(18, greatest(10, coalesce(p_shells, 10)));
  update public.profiles
     set shells = shells + v_reward,
         village_helps = village_helps + 1
   where id = p_user_id
  returning shells, village_helps into v_shells, v_helps;

  return jsonb_build_object(
    'outcome', 'claimed',
    'shells', v_shells,
    'reward_shells', v_reward,
    'village_helps', v_helps,
    'claims_today', v_count + 1
  );
end;
$$;

revoke execute on function public.village_claim(
  uuid, date, text, text, int, text, int, text, text, uuid, timestamptz
) from public, anon, authenticated;
grant execute on function public.village_claim(
  uuid, date, text, text, int, text, int, text, text, uuid, timestamptz
) to service_role;
