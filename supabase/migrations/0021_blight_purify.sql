-- Wildweb Blighted creature purification (ADR-0108).
--
-- A Blighted creature is caught normally: attempt_catch gains a trailing
-- p_blighted boolean (default false) and stamps creatures.blighted_at = p_now
-- when the Worker's spawn was Blighted. Seven distinct UTC days with a
-- successful POST /tend (tend_creature) purify it and set creatures.cleansed_at;
-- a Blighted creature can be tended for care once per UTC day even when it is
-- not knocked out, and a KO tend on a Blighted creature also counts for that
-- day. No stats change. Existing creatures keep null timestamps and 0 care days.

alter table public.creatures
  add column blighted_at timestamptz null,
  add column cleansed_at timestamptz null,
  add column blight_care_days int not null default 0 check (blight_care_days between 0 and 7),
  add column blight_care_day date null;

-- attempt_catch: same as 0014 with a trailing p_blighted default false.
drop function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb
);

create function public.attempt_catch(
  p_user_id uuid,
  p_den_key text,
  p_slot_start timestamptz,
  p_species_id text,
  p_rarity text,
  p_caught boolean,
  p_stats jsonb,
  p_cost int,
  p_now timestamptz,
  p_daily_cap int,
  p_roster_cap int,
  p_genome jsonb default null,
  p_training jsonb default null,
  p_blighted boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_energy jsonb;
  v_creature public.creatures;
  v_day_start timestamptz;
  v_xp int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  if exists (
    select 1
      from public.encounter_attempts
     where player_id = p_user_id
       and den_key = p_den_key
       and slot_start = p_slot_start
  ) then
    return jsonb_build_object('outcome', 'already_attempted');
  end if;

  v_day_start := date_trunc('day', p_now at time zone 'UTC') at time zone 'UTC';
  if (
    select count(*)
      from public.encounter_attempts
     where player_id = p_user_id
       and attempted_at >= v_day_start
  ) >= p_daily_cap then
    return jsonb_build_object('outcome', 'daily_cap');
  end if;

  if (select count(*) from public.creatures where owner_id = p_user_id) >= p_roster_cap then
    return jsonb_build_object('outcome', 'roster_full');
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  if p_caught then
    v_xp := least(greatest(coalesce((p_training ->> 'xp')::int, 0), 0), 59206);
    insert into public.creatures (
      owner_id, species_id, stats, care, is_starter, genome, genes, temperament, xp, blighted_at
    )
    values (
      p_user_id, p_species_id, p_stats, 0, false, p_genome,
      p_training ->> 'genes', p_training ->> 'temperament', v_xp,
      case when p_blighted then p_now else null end
    )
    returning * into v_creature;
  end if;

  insert into public.encounter_attempts (
    player_id, den_key, slot_start, species_id, rarity, caught, creature_id, attempted_at
  )
  values (
    p_user_id, p_den_key, p_slot_start, p_species_id, p_rarity, p_caught,
    case when p_caught then v_creature.id else null end, p_now
  );

  insert into public.player_dex (
    player_id, species_id, times_seen, first_seen_at, times_caught, first_caught_at
  )
  values (
    p_user_id, p_species_id, 1, p_now,
    case when p_caught then 1 else 0 end,
    case when p_caught then p_now else null end
  )
  on conflict (player_id, species_id) do update
    set times_seen = public.player_dex.times_seen + 1,
        times_caught = public.player_dex.times_caught + excluded.times_caught,
        first_caught_at = coalesce(public.player_dex.first_caught_at, excluded.first_caught_at);

  return jsonb_build_object(
    'outcome', case when p_caught then 'caught' else 'escaped' end,
    'creature', case when p_caught then to_jsonb(v_creature) else null end,
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

revoke execute on function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb, boolean
) from public, anon, authenticated;
grant execute on function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb, boolean
) to service_role;

-- tend_creature: KO tending from 0010, plus Blight care. A Blighted creature
-- that is not KO'd (or whose KO has run out) can be tended once per UTC day;
-- a KO tend on a Blighted creature counts for that UTC day too. Seven distinct
-- care days set cleansed_at = p_now. p_care_days is trailing and defaulted so
-- an older Worker call still works.
drop function public.tend_creature(uuid, uuid, timestamptz, int, int, int);

create function public.tend_creature(
  p_user_id uuid,
  p_creature_id uuid,
  p_now timestamptz,
  p_cut_s int default 1800,
  p_max_tends int default 4,
  p_interval_s int default 3600,
  p_care_days int default 7
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_creature public.creatures;
  v_until timestamptz;
  v_ko boolean;
  v_blighted boolean;
  v_today date;
  v_care_days int;
  v_care_day date;
  v_cleansed_at timestamptz;
begin
  perform 1 from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  select * into v_creature from public.creatures where id = p_creature_id for update;
  if not found or v_creature.owner_id <> p_user_id then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  v_ko := v_creature.status = 'ko'
          and v_creature.ko_until is not null
          and v_creature.ko_until > p_now;
  v_blighted := v_creature.blighted_at is not null and v_creature.cleansed_at is null;

  if not v_ko and not v_blighted then
    return jsonb_build_object('outcome', 'not_ko');
  end if;

  v_today := (p_now at time zone 'UTC')::date;
  v_care_days := v_creature.blight_care_days;
  v_care_day := v_creature.blight_care_day;
  v_cleansed_at := v_creature.cleansed_at;

  if v_ko then
    if v_creature.ko_tends >= p_max_tends then
      return jsonb_build_object('outcome', 'tend_cap');
    end if;
    if v_creature.last_tended_at is not null
       and v_creature.last_tended_at > p_now - make_interval(secs => p_interval_s) then
      return jsonb_build_object(
        'outcome', 'tend_cooldown',
        'retry_at', v_creature.last_tended_at + make_interval(secs => p_interval_s)
      );
    end if;

    v_until := greatest(p_now, v_creature.ko_until - make_interval(secs => p_cut_s));
    if v_until <= p_now then
      -- Fully rested: back home now (still never deleted, rule 1).
      update public.creatures
         set status = 'home', ko_until = null,
             ko_tends = v_creature.ko_tends + 1, last_tended_at = p_now
       where id = p_creature_id
       returning * into v_creature;
    else
      update public.creatures
         set ko_until = v_until,
             ko_tends = v_creature.ko_tends + 1, last_tended_at = p_now
       where id = p_creature_id
       returning * into v_creature;
    end if;
  elsif v_blighted and v_care_day is not null and v_care_day >= v_today then
    -- Already tended for care today: the next care day starts at 00:00 UTC.
    return jsonb_build_object(
      'outcome', 'tend_cooldown',
      'retry_at', ((v_today + 1)::timestamp at time zone 'UTC')
    );
  end if;

  if v_blighted and (v_care_day is null or v_care_day < v_today) then
    v_care_days := least(v_care_days + 1, p_care_days);
    v_care_day := v_today;
    if v_care_days >= p_care_days then
      v_cleansed_at := p_now;
    end if;
    update public.creatures
       set blight_care_days = v_care_days,
           blight_care_day = v_care_day,
           cleansed_at = v_cleansed_at
     where id = p_creature_id
     returning * into v_creature;
  end if;

  return jsonb_build_object(
    'outcome', 'tended',
    'creature', to_jsonb(v_creature),
    'tends_left', greatest(0, p_max_tends - v_creature.ko_tends)
  );
end;
$$;

revoke execute on function public.tend_creature(uuid, uuid, timestamptz, int, int, int, int)
  from public, anon, authenticated;
grant execute on function public.tend_creature(uuid, uuid, timestamptz, int, int, int, int) to service_role;
