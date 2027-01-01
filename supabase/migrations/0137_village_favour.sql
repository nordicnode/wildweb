-- Wildweb living villages C12: tribe favour per village (ADR-0546, ADR-0547;
-- docs/design/living-villages.md decision 11, reasons.md §4.6).
--
-- Helping a village earns favour for the player's tribe at that village,
-- credited inside the RPCs that already touch the den row (no cron, no KV, no
-- extra round trip):
--   Scout   +1  (scout_den wrapper below)
--   Cleanse +2  (blight_cleanse wrapper below, a Cell Cleanse from that village)
--   Claim   +3  (village_claim, when slice C9 lands, calls
--                village_favour_credit with its den key and this constant)
--
-- Favour lives on the den row for one Monday-anchored UTC week:
-- `dens.favour_week` says which week `dens.favour` (three slots, one per tribe:
-- 1 mossborn, 2 emberclaw, 3 tidewalkers) belongs to. The reset is lazy: a row
-- stored in an older week reads as three zeros, and the first credit of a new
-- week starts from zeros, so nothing has to run at the week boundary.
--
-- A tribe is the village's favoured tribe when it is the strict leader and has
-- at least 10 points. Only the leader and the village's total are ever shown
-- (reasons.md §3: per-village state is aggregate and public-game), never a row
-- per player and never a domain: the key is the den key the game already uses
-- (a peppered `wilds:` key or a curated site key), not a visited URL.
--
-- Deploy order: apply 0137 and 0138 before the Worker that ships the favour
-- route and the /scout favour field. No data is moved.

alter table public.dens
  add column if not exists favour_week smallint not null default 0,
  add column if not exists favour smallint[] not null default array[0, 0, 0]::smallint[];

alter table public.dens
  drop constraint if exists dens_favour_week_check;
alter table public.dens
  add constraint dens_favour_week_check check (favour_week >= 0);

alter table public.dens
  drop constraint if exists dens_favour_shape_check;
alter table public.dens
  add constraint dens_favour_shape_check check (
    coalesce(array_length(favour, 1), 0) = 3
    and coalesce(favour[1], 0) >= 0
    and coalesce(favour[2], 0) >= 0
    and coalesce(favour[3], 0) >= 0
  );

-- Monday-anchored UTC week index (0 for the week of 1970-01-05). The same
-- number shared/src/village-favour.ts villageWeek() returns.
create or replace function public.village_favour_week(p_now timestamptz)
returns smallint
language sql
immutable
set search_path = public
as $$
  select ((date_trunc('week', p_now at time zone 'UTC')::date - date '1970-01-05') / 7)::smallint;
$$;

-- Slot in dens.favour for a tribe id, null for anything else.
create or replace function public.tribe_favour_slot(p_tribe text)
returns smallint
language sql
immutable
set search_path = public
as $$
  select case p_tribe
    when 'mossborn' then 1::smallint
    when 'emberclaw' then 2::smallint
    when 'tidewalkers' then 3::smallint
  end;
$$;

-- The lazy weekly reset on read: an array stored in another week is zeros.
create or replace function public.village_favour_current(
  p_stored_week smallint,
  p_favour smallint[],
  p_week smallint
)
returns smallint[]
language sql
immutable
set search_path = public
as $$
  select case
    when p_stored_week = p_week
     and p_favour is not null
     and coalesce(array_length(p_favour, 1), 0) = 3
      then p_favour
    else array[0, 0, 0]::smallint[]
  end;
$$;

-- The public answer for one village: week, favoured tribe (strict leader with
-- at least 10 points, null on a tie or below the threshold), its points and the
-- village's total. Never the per-tribe breakdown.
create or replace function public.village_favour_json(
  p_stored_week smallint,
  p_favour smallint[],
  p_week smallint
)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_f smallint[];
  v_top smallint;
  v_tribe text := null;
  v_leader_points smallint := 0;
  v_at_top int;
begin
  v_f := public.village_favour_current(p_stored_week, p_favour, p_week);
  v_top := greatest(v_f[1], v_f[2], v_f[3]);
  v_at_top := (case when v_f[1] = v_top then 1 else 0 end)
            + (case when v_f[2] = v_top then 1 else 0 end)
            + (case when v_f[3] = v_top then 1 else 0 end);
  if v_top >= 10 and v_at_top = 1 then
    v_tribe := case
      when v_f[1] = v_top then 'mossborn'
      when v_f[2] = v_top then 'emberclaw'
      else 'tidewalkers'
    end;
    v_leader_points := v_top;
  end if;
  return jsonb_build_object(
    'week', p_week,
    'leader', v_tribe,
    'leaderPoints', v_leader_points,
    'total', v_f[1] + v_f[2] + v_f[3]
  );
end;
$$;

-- Credit favour to one tribe at one village (1..10 points). Lazy weekly reset on
-- write: a row from an older week restarts from zeros. Locked on the den row so
-- two credits in the same week add up. Weekly cap 1000 per tribe per village
-- (shared VILLAGE_FAVOUR.weeklyCap). Returns the village's public favour, or
-- null when the den does not exist or the input is not valid.
create or replace function public.village_favour_credit(
  p_den text,
  p_tribe text,
  p_points int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_week smallint;
  v_slot smallint;
  v_row public.dens;
  v_favour smallint[];
  v_add int;
begin
  if p_den is null
     or p_tribe is null
     or p_points is null
     or p_points < 1
     or p_points > 10
     or p_now is null then
    return null;
  end if;
  v_slot := public.tribe_favour_slot(p_tribe);
  if v_slot is null then
    return null;
  end if;
  v_week := public.village_favour_week(p_now);

  select * into v_row from public.dens where domain = p_den for update;
  if not found then
    return null;
  end if;

  v_favour := public.village_favour_current(v_row.favour_week, v_row.favour, v_week);
  v_add := least(1000 - v_favour[v_slot], p_points);
  if v_add > 0 then
    v_favour[v_slot] := v_favour[v_slot] + v_add;
  end if;
  if v_add > 0 or v_row.favour_week <> v_week then
    update public.dens
       set favour = v_favour,
           favour_week = v_week
     where domain = p_den;
  end if;
  return public.village_favour_json(v_week, v_favour, v_week);
end;
$$;

-- Read one village's favour without writing: a stored week that is not the
-- current week answers zeros.
create or replace function public.village_favour_state(p_den text, p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select public.village_favour_json(
              d.favour_week, d.favour, public.village_favour_week(p_now)
            )
       from public.dens d
      where d.domain = p_den),
    jsonb_build_object(
      'week', public.village_favour_week(p_now),
      'leader', null,
      'leaderPoints', 0,
      'total', 0
    )
  );
$$;

-- Scout +1 favour: wrap the existing scout_den (0041) so its body is untouched.
-- The rename is guarded so re-running this migration is a no-op (it must never
-- wrap the wrapper, which would credit +2 per Scout).
do $$
begin
  if to_regprocedure(
       'public.scout_den_core(uuid,text,text,int,timestamptz,text,int,int)'
     ) is null then
    alter function public.scout_den(uuid, text, text, int, timestamptz, text, int, int)
      rename to scout_den_core;
  end if;
end $$;

create or replace function public.scout_den(
  p_user_id uuid,
  p_domain text,
  p_biome text,
  p_cost int,
  p_now timestamptz,
  p_egg_species_id text default null,
  p_cell int default null,
  p_map_bits int default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
  v_tribe text;
  v_favour jsonb;
begin
  v_result := public.scout_den_core(
    p_user_id, p_domain, p_biome, p_cost, p_now, p_egg_species_id, p_cell, p_map_bits
  );
  if v_result ->> 'outcome' = 'scouted' then
    select p.tribe_id into v_tribe from public.profiles p where p.id = p_user_id;
    if v_tribe is not null then
      v_favour := public.village_favour_credit(p_domain, v_tribe, 1, p_now);
      if v_favour is not null then
        v_result := jsonb_set(v_result, '{den,favour}', v_favour, true);
      end if;
    end if;
  end if;
  return v_result;
end;
$$;

-- Cleanse +2 favour: wrap the existing blight_cleanse (0028) so its body is
-- untouched. Only a completed Cell Cleanse credits, and only when the Worker
-- names the verified den the player cleansed from (p_den); a Heart strike or a
-- refused cleanse credits nothing.
do $$
begin
  if to_regprocedure(
       'public.blight_cleanse_core(uuid,int,bigint,int,timestamptz,int,int,int,int,jsonb)'
     ) is null then
    alter function public.blight_cleanse(uuid, int, bigint, int, timestamptz, int, int, int, int, jsonb)
      rename to blight_cleanse_core;
  end if;
end $$;

create or replace function public.blight_cleanse(
  p_user_id uuid,
  p_cell int,
  p_heart_id bigint,
  p_cost int,
  p_now timestamptz,
  p_interval_ms int,
  p_daily_cap int,
  p_clear_points int,
  p_heart_damage int,
  p_reward_species jsonb,
  p_den text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
  v_tribe text;
begin
  v_result := public.blight_cleanse_core(
    p_user_id,
    p_cell,
    p_heart_id,
    p_cost,
    p_now,
    p_interval_ms,
    p_daily_cap,
    p_clear_points,
    p_heart_damage,
    p_reward_species
  );
  if v_result ->> 'outcome' = 'cleansed' and p_den is not null then
    select p.tribe_id into v_tribe from public.profiles p where p.id = p_user_id;
    if v_tribe is not null then
      perform public.village_favour_credit(p_den, v_tribe, 2, p_now);
    end if;
  end if;
  return v_result;
end;
$$;

-- Grants: service_role only, like every RPC (ADR-0236).
revoke execute on function public.village_favour_week(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.tribe_favour_slot(text)
  from public, anon, authenticated;
revoke execute on function public.village_favour_current(smallint, smallint[], smallint)
  from public, anon, authenticated;
revoke execute on function public.village_favour_json(smallint, smallint[], smallint)
  from public, anon, authenticated;
revoke execute on function public.village_favour_credit(text, text, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.village_favour_state(text, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.scout_den(uuid, text, text, int, timestamptz, text, int, int)
  from public, anon, authenticated;
revoke execute on function public.scout_den_core(uuid, text, text, int, timestamptz, text, int, int)
  from public, anon, authenticated;
revoke execute on function public.blight_cleanse(uuid, int, bigint, int, timestamptz, int, int, int, int, jsonb, text)
  from public, anon, authenticated;
revoke execute on function public.blight_cleanse_core(uuid, int, bigint, int, timestamptz, int, int, int, int, jsonb)
  from public, anon, authenticated;

grant execute on function public.village_favour_week(timestamptz) to service_role;
grant execute on function public.tribe_favour_slot(text) to service_role;
grant execute on function public.village_favour_current(smallint, smallint[], smallint) to service_role;
grant execute on function public.village_favour_json(smallint, smallint[], smallint) to service_role;
grant execute on function public.village_favour_credit(text, text, int, timestamptz) to service_role;
grant execute on function public.village_favour_state(text, timestamptz) to service_role;
grant execute on function public.scout_den(uuid, text, text, int, timestamptz, text, int, int)
  to service_role;
grant execute on function public.scout_den_core(uuid, text, text, int, timestamptz, text, int, int)
  to service_role;
grant execute on function public.blight_cleanse(uuid, int, bigint, int, timestamptz, int, int, int, int, jsonb, text)
  to service_role;
grant execute on function public.blight_cleanse_core(uuid, int, bigint, int, timestamptz, int, int, int, int, jsonb)
  to service_role;
