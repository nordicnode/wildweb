-- Wildweb village RPC hardening (board task #65, ADR-0578): F1-F4 from the
-- #315 security audit of the living-villages migrations.
--
-- F1: a village key is a curated den key (a plain registrable domain,
-- ADR-0027), never a URL or arbitrary string (ADR-0043: no scheme, path,
-- query, whitespace or uppercase is stored). Enforced in village_donate and
-- as a villages table check.
-- F2: p_utc_day is bound to the UTC date of p_now with one day of grace
-- either side (clock skew / midnight races), so the daily caps in
-- village_claim and village_donate cannot be day-shifted.
-- F3: p_bonus_material must be in the forage material catalogue
-- (shared/src/materials.ts MATERIAL_IDS); anything else is refused before
-- any spend, instead of minting an arbitrary slug into profiles.materials.
-- F4: the village_claim reward floor is 12, matching the documented
-- 12-18 Shell band (was 10).
--
-- village_actor_counts (0127) is also recreated with the F1 key-shape
-- filter (see the end of this file) so synthetic egg keys cannot abort
-- world_tick against the new table check.
-- Both RPCs are recreated from their latest definitions on main
-- (village_claim 0132, village_donate 0133) with only the guards above
-- changed. Idempotent: safe to re-apply. Deploy order: apply 0150 any time
-- after 0132/0133; no Worker change needed (callers already pass a curated
-- key, the current UTC day, a catalogue bonus material and 12-18 Shells).

-- F1 table check: replace the 0127 key check with the curated-key shape.
do $$
begin
  if to_regclass('public.villages') is not null then
    alter table public.villages drop constraint if exists villages_key_check;
    alter table public.villages add constraint villages_key_check check (
      char_length(key) between 1 and 200
      and key ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
    );
  end if;
end;
$$;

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
     or abs(p_utc_day - (p_now at time zone 'UTC')::date) > 1
     or p_bucket16 is null
     or p_bucket16 !~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4}$'
     or p_kind is null
     or p_kind not in ('delivery', 'show', 'catch') then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  if p_bonus_material is not null
     and p_bonus_material not in (
       'peat', 'reed', 'brass', 'silk', 'crystal', 'wire',
       'coral', 'pearl', 'vine', 'amber', 'slate', 'wool'
     ) then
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
    if p_bonus_material is not null then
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

  v_reward := least(18, greatest(12, coalesce(p_shells, 12)));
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

create or replace function public.village_donate(
  p_user_id uuid,
  p_utc_day date,
  p_bucket16 text,
  p_shells int,
  p_now timestamptz default now(),
  p_village_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_used int;
  v_take int;
  v_shells int;
  v_pending_credited boolean := false;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_utc_day is null
     or p_now is null
     or abs(p_utc_day - (p_now at time zone 'UTC')::date) > 1
     or p_bucket16 is null
     or p_bucket16 !~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4}$'
     or p_shells is null
     or p_shells < 1
     or p_shells > 50 then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  if p_village_key is not null
     and (char_length(p_village_key) < 1
          or char_length(p_village_key) > 200
          or p_village_key !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$') then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  select coalesce(sum(shells), 0)::int into v_used
    from public.village_donations
   where player_id = p_user_id and utc_day = p_utc_day;
  if v_used >= 50 then
    return jsonb_build_object('outcome', 'daily_cap', 'donated_today', v_used, 'remaining', 0);
  end if;

  v_take := least(p_shells, 50 - v_used);
  if coalesce(v_profile.shells, 0) < v_take then
    return jsonb_build_object(
      'outcome', 'insufficient_shells',
      'shells', coalesce(v_profile.shells, 0),
      'remaining', 50 - v_used
    );
  end if;

  insert into public.village_donations (player_id, utc_day, bucket16, shells, donated_at)
  values (p_user_id, p_utc_day, p_bucket16, v_take, p_now);

  update public.profiles
     set shells = shells - v_take
   where id = p_user_id
  returning shells into v_shells;

  if p_village_key is not null and to_regclass('public.villages') is not null then
    execute
      'insert into public.villages (key, pending_d, updated_hour)
       values ($1, $2, $3)
       on conflict (key) do update
         set pending_d = public.villages.pending_d + excluded.pending_d'
    using p_village_key,
          v_take,
          floor(extract(epoch from p_now) / 3600)::int;
    v_pending_credited := true;
  end if;

  return jsonb_build_object(
    'outcome', 'donated',
    'spent_shells', v_take,
    'donated_today', v_used + v_take,
    'remaining', 50 - (v_used + v_take),
    'shells', v_shells,
    'pending_credited', v_pending_credited
  );
end;
$$;

revoke execute on function public.village_claim(
  uuid, date, text, text, int, text, int, text, text, uuid, timestamptz
) from public, anon, authenticated;
grant execute on function public.village_claim(
  uuid, date, text, text, int, text, int, text, text, uuid, timestamptz
) to service_role;

revoke execute on function public.village_donate(uuid, date, text, int, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.village_donate(uuid, date, text, int, timestamptz, text)
  to service_role;

-- F1 follow-through: village_actor_counts (0127) feeds village_tick, which
-- upserts every counted key into villages. Synthetic egg keys such as
-- 'blight:heart:<id>' (and 'world-boss:<week>', 'quest:<id>') are not
-- villages; with the table check above, counting one would abort the whole
-- hourly world_tick. Recreate it from 0127 with the same curated-key shape
-- filter, so non-village keys are skipped instead of stored or fatal.
create or replace function public.village_actor_counts(p_from timestamptz, p_to timestamptz)
returns table (key text, players int)
language sql
stable
security definer
set search_path = public
as $$
  select a.key, count(distinct a.player_id)::int
    from (
      select owner_id as player_id, den_key as key
        from public.material_forages
       where foraged_at >= p_from and foraged_at < p_to
      union all
      select player_id, den_domain
        from public.den_guards
       where posted_at >= p_from and posted_at < p_to
      union all
      select owner_id, domain
        from public.eggs
       where found_at >= p_from and found_at < p_to
      union all
      select attacker_id, den_domain
        from public.battles
       where created_at >= p_from and created_at < p_to
    ) a
   where a.key is not null
     and char_length(a.key) between 1 and 200
     and a.key ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
   group by a.key;
$$;

revoke execute on function public.village_actor_counts(timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.village_actor_counts(timestamptz, timestamptz)
  to service_role;
