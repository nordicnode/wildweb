-- Wildweb L4 daily and weekly quests, Shells and streaks (ADR-0041).
-- Quests themselves are never stored: the Worker generates them with
-- shared/src/quests.ts from the World Pulse day seed (daily) or the week seed
-- recorded here (weekly) and the player id. Postgres keeps only what the
-- server must remember:
--   quest_activity  one row per player per UTC day: counters the Worker adds
--                   after an action the database already accepted (catch,
--                   scout, guard, cleanse, tend). Browsing never reaches it.
--   quest_weeks     the seed of each quest week (the first day seed seen).
--   quest_rerolls   the one daily reroll.
--   quest_claims    one row per claimed quest: the idempotency key.
--   quest_streaks   one row per player.
--   profiles.shells the new soft currency (cosmetics and consumables later).
-- All writes go through the service role RPCs below (ADR-0012, ADR-0016).

alter table public.profiles
  add column shells int not null default 0 check (shells >= 0);

create table public.quest_activity (
  player_id uuid not null references public.profiles (id) on delete cascade,
  day int not null,
  counters jsonb not null default '{}'::jsonb check (jsonb_typeof(counters) = 'object'),
  updated_at timestamptz not null,
  primary key (player_id, day)
);

create index quest_activity_day_idx on public.quest_activity (day);

create table public.quest_weeks (
  week int primary key,
  seed text not null check (seed ~ '^[0-9a-f]{32}$'),
  created_at timestamptz not null
);

create table public.quest_rerolls (
  player_id uuid not null references public.profiles (id) on delete cascade,
  day int not null,
  slot smallint not null check (slot between 0 and 2),
  rerolled_at timestamptz not null,
  primary key (player_id, day)
);

create table public.quest_claims (
  player_id uuid not null references public.profiles (id) on delete cascade,
  period_kind text not null check (period_kind in ('daily', 'weekly')),
  period int not null,
  slot smallint not null check (slot between 0 and 2),
  template_id text not null check (template_id ~ '^[a-z0-9-]{2,40}$'),
  device boolean not null,
  reward jsonb not null check (jsonb_typeof(reward) = 'object'),
  claimed_at timestamptz not null,
  primary key (player_id, period_kind, period, slot)
);

create index quest_claims_claimed_at_idx on public.quest_claims (claimed_at);

create table public.quest_streaks (
  player_id uuid primary key references public.profiles (id) on delete cascade,
  current int not null default 0 check (current >= 0),
  best int not null default 0 check (best >= 0),
  last_day int,
  bonuses int not null default 0 check (bonuses >= 0)
);

alter table public.quest_activity enable row level security;
alter table public.quest_weeks enable row level security;
alter table public.quest_rerolls enable row level security;
alter table public.quest_claims enable row level security;
alter table public.quest_streaks enable row level security;

revoke all on table public.quest_activity, public.quest_weeks, public.quest_rerolls,
  public.quest_claims, public.quest_streaks
  from public, anon, authenticated;
grant all on table public.quest_activity, public.quest_weeks, public.quest_rerolls,
  public.quest_claims, public.quest_streaks
  to service_role;

-- ---------------------------------------------------------------------------
-- quest_note: +1 on each tag of one verified action. Tags are validated and
-- capped (16 per call, 1,000 per counter, 200 keys per day) so a row stays a
-- few hundred bytes. Unknown players are ignored.
create function public.quest_note(
  p_user_id uuid,
  p_day int,
  p_tags text[],
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_counters jsonb;
  v_tag text;
  v_n int := 0;
begin
  perform 1 from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  insert into public.quest_activity (player_id, day, counters, updated_at)
  values (p_user_id, p_day, '{}'::jsonb, p_now)
  on conflict (player_id, day) do nothing;
  select counters into v_counters from public.quest_activity
   where player_id = p_user_id and day = p_day for update;
  foreach v_tag in array coalesce(p_tags, '{}'::text[]) loop
    exit when v_n >= 16;
    continue when v_tag is null or v_tag !~ '^[a-z0-9._-]{1,64}$';
    continue when not (v_counters ? v_tag) and (select count(*) from jsonb_object_keys(v_counters)) >= 200;
    v_counters := jsonb_set(
      v_counters, array[v_tag],
      to_jsonb(least(1000, coalesce((v_counters ->> v_tag)::int, 0) + 1))
    );
    v_n := v_n + 1;
  end loop;
  update public.quest_activity
     set counters = v_counters, updated_at = p_now
   where player_id = p_user_id and day = p_day;
  return jsonb_build_object('outcome', 'noted', 'tags', v_n);
end;
$$;

-- ---------------------------------------------------------------------------
-- Readings derived from the server's own records for a window starting at
-- p_from: new dex catches, challenge wins and flips. The guard hold gauge is a
-- live reading: whole hours the player's longest current post has stood at a
-- den their tribe holds.
create function public.quest_readings(p_user_id uuid, p_from timestamptz, p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'dex.new', (select count(*) from public.player_dex
                 where player_id = p_user_id and first_caught_at >= p_from),
    'win', (select count(*) from public.battles
             where attacker_id = p_user_id and winner = 'attacker' and created_at >= p_from),
    'flip', (select count(*) from public.battles
              where attacker_id = p_user_id and flipped and created_at >= p_from),
    'hold.hours', coalesce((
      select max(floor(extract(epoch from (p_now - g.posted_at)) / 3600))::int
        from public.den_guards g
        join public.dens d on d.domain = g.den_domain
        join public.profiles p on p.id = g.player_id
       where g.player_id = p_user_id
         and p.tribe_id is not null
         and d.owner_tribe = p.tribe_id
         and g.posted_at <= p_now
    ), 0)
  );
$$;

-- ---------------------------------------------------------------------------
-- quest_state: everything the Worker needs to list or verify quests in one
-- call. Records the week seed on the first call of a week (p_week_seed is the
-- current pulse day seed), so weekly quests come from a pulse seed too.
create function public.quest_state(
  p_user_id uuid,
  p_day int,
  p_week int,
  p_week_start_day int,
  p_week_seed text,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_seed text;
  v_day_counters jsonb;
  v_week_counters jsonb;
  v_day_start timestamptz := to_timestamp(p_day::double precision * 86400);
  v_week_start timestamptz := to_timestamp(p_week_start_day::double precision * 86400);
  v_streak public.quest_streaks;
begin
  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  if p_week_seed is not null and p_week_seed ~ '^[0-9a-f]{32}$' then
    insert into public.quest_weeks (week, seed, created_at)
    values (p_week, p_week_seed, p_now)
    on conflict (week) do nothing;
  end if;
  select seed into v_seed from public.quest_weeks where week = p_week;

  select coalesce(counters, '{}'::jsonb) into v_day_counters
    from public.quest_activity where player_id = p_user_id and day = p_day;
  v_day_counters := coalesce(v_day_counters, '{}'::jsonb)
    || public.quest_readings(p_user_id, v_day_start, p_now);

  select coalesce(jsonb_object_agg(key, total), '{}'::jsonb) into v_week_counters
    from (
      select e.key, sum((e.value)::int) as total
        from public.quest_activity a, jsonb_each_text(a.counters) e
       where a.player_id = p_user_id and a.day between p_week_start_day and p_day
       group by e.key
    ) s;
  v_week_counters := v_week_counters || public.quest_readings(p_user_id, v_week_start, p_now);

  select * into v_streak from public.quest_streaks where player_id = p_user_id;

  return jsonb_build_object(
    'outcome', 'ok',
    'week_seed', v_seed,
    'shells', v_profile.shells,
    'reroll_slot', (select slot from public.quest_rerolls
                     where player_id = p_user_id and day = p_day),
    'day_counters', v_day_counters,
    'week_counters', v_week_counters,
    'active_today', exists (select 1 from public.quest_activity
                             where player_id = p_user_id and day = p_day and counters <> '{}'::jsonb),
    'claims', coalesce((
      select jsonb_agg(jsonb_build_object(
               'period_kind', c.period_kind, 'period', c.period, 'slot', c.slot,
               'template_id', c.template_id, 'reward', c.reward, 'claimed_at', c.claimed_at)
             order by c.period_kind, c.slot)
        from public.quest_claims c
       where c.player_id = p_user_id
         and ((c.period_kind = 'daily' and c.period = p_day)
           or (c.period_kind = 'weekly' and c.period = p_week))
    ), '[]'::jsonb),
    'streak', case when v_streak.player_id is null then null else jsonb_build_object(
      'current', v_streak.current, 'best', v_streak.best, 'last_day', v_streak.last_day) end
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- quest_reroll: once per UTC day, an unclaimed daily slot.
create function public.quest_reroll(p_user_id uuid, p_day int, p_slot int, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if exists (select 1 from public.quest_rerolls where player_id = p_user_id and day = p_day) then
    return jsonb_build_object('outcome', 'already_rerolled');
  end if;
  if exists (select 1 from public.quest_claims
              where player_id = p_user_id and period_kind = 'daily'
                and period = p_day and slot = p_slot) then
    return jsonb_build_object('outcome', 'claimed');
  end if;
  insert into public.quest_rerolls (player_id, day, slot, rerolled_at)
  values (p_user_id, p_day, p_slot, p_now);
  return jsonb_build_object('outcome', 'rerolled', 'slot', p_slot);
end;
$$;

-- Adds energy after banking regen (apply_energy_cost with cost 0), never past the cap.
create function public.quest_grant_energy(p_user_id uuid, p_amount int, p_now timestamptz, p_cap int)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_amount <= 0 then
    return;
  end if;
  perform public.apply_energy_cost(p_user_id, 0, p_now);
  update public.profiles
     set energy = least(p_cap, energy + p_amount),
         energy_updated_at = case when energy + p_amount >= p_cap then p_now else energy_updated_at end
   where id = p_user_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- quest_claim: grants one quest's reward exactly once. The Worker has already
-- checked completion (server quests) or accepted a device claim; Postgres owns
-- idempotency, the device-claim rules, the grant and the streak, under the
-- profile lock so concurrent claims serialise. A repeat returns the original
-- reward with outcome 'already_claimed' and grants nothing.
create function public.quest_claim(
  p_user_id uuid,
  p_period_kind text,
  p_period int,
  p_slot int,
  p_template_id text,
  p_device boolean,
  p_shells int,
  p_energy int,
  p_egg_species text,
  p_day int,
  p_now timestamptz,
  p_daily_slots int default 3,
  p_streak_days int default 7,
  p_bonus_shells int default 100,
  p_bonus_egg_species text default null,
  p_device_cap int default 2,
  p_energy_cap int default 12
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_existing public.quest_claims;
  v_reward jsonb;
  v_streak public.quest_streaks;
  v_bonus jsonb := null;
  v_claimed_today int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_shells < 0 or p_energy < 0 or p_slot < 0 or p_slot >= p_daily_slots then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  select * into v_existing from public.quest_claims
   where player_id = p_user_id and period_kind = p_period_kind
     and period = p_period and slot = p_slot;
  if found then
    select * into v_streak from public.quest_streaks where player_id = p_user_id;
    return jsonb_build_object(
      'outcome', 'already_claimed',
      'reward', v_existing.reward,
      'template_id', v_existing.template_id,
      'shells', v_profile.shells,
      'energy', v_profile.energy,
      'energy_updated_at', v_profile.energy_updated_at,
      'streak', case when v_streak.player_id is null then null else jsonb_build_object(
        'current', v_streak.current, 'best', v_streak.best, 'last_day', v_streak.last_day) end
    );
  end if;

  if p_device then
    -- Browsing cannot be verified: the player must have done something the
    -- server saw today, and device claims are capped per day.
    if not exists (select 1 from public.quest_activity
                    where player_id = p_user_id and day = p_day and counters <> '{}'::jsonb) then
      return jsonb_build_object('outcome', 'needs_activity');
    end if;
    select count(*) into v_claimed_today from public.quest_claims
     where player_id = p_user_id and device
       and claimed_at >= to_timestamp(p_day::double precision * 86400);
    if v_claimed_today >= p_device_cap then
      return jsonb_build_object('outcome', 'device_cap');
    end if;
  end if;

  v_reward := jsonb_build_object(
    'shells', p_shells, 'energy', p_energy, 'egg_species', p_egg_species);
  insert into public.quest_claims
    (player_id, period_kind, period, slot, template_id, device, reward, claimed_at)
  values (p_user_id, p_period_kind, p_period, p_slot, p_template_id, p_device, v_reward, p_now);

  update public.profiles set shells = shells + p_shells where id = p_user_id;
  perform public.quest_grant_energy(p_user_id, p_energy, p_now, p_energy_cap);
  if p_egg_species is not null then
    insert into public.eggs (owner_id, species_id, domain, found_at)
    values (p_user_id, p_egg_species,
            'quest:' || p_period_kind || ':' || p_period || ':' || p_slot, p_now);
  end if;

  -- A streak day: every daily slot of today claimed (mirrors advanceStreak).
  if p_period_kind = 'daily' and p_period = p_day then
    select count(*) into v_claimed_today from public.quest_claims
     where player_id = p_user_id and period_kind = 'daily' and period = p_day;
    if v_claimed_today >= p_daily_slots then
      insert into public.quest_streaks (player_id) values (p_user_id)
      on conflict (player_id) do nothing;
      select * into v_streak from public.quest_streaks where player_id = p_user_id for update;
      if v_streak.last_day is distinct from p_day then
        update public.quest_streaks
           set current = case when last_day = p_day - 1 then current + 1 else 1 end,
               best = greatest(best, case when last_day = p_day - 1 then current + 1 else 1 end),
               last_day = p_day
         where player_id = p_user_id
         returning * into v_streak;
        if v_streak.current % p_streak_days = 0 then
          update public.quest_streaks set bonuses = bonuses + 1 where player_id = p_user_id;
          update public.profiles set shells = shells + p_bonus_shells where id = p_user_id;
          if p_bonus_egg_species is not null then
            insert into public.eggs (owner_id, species_id, domain, found_at)
            values (p_user_id, p_bonus_egg_species, 'quest:streak:' || p_day, p_now);
          end if;
          v_bonus := jsonb_build_object(
            'days', v_streak.current, 'shells', p_bonus_shells, 'egg_species', p_bonus_egg_species);
        end if;
      end if;
    end if;
  end if;

  select * into v_profile from public.profiles where id = p_user_id;
  select * into v_streak from public.quest_streaks where player_id = p_user_id;
  return jsonb_build_object(
    'outcome', 'claimed',
    'reward', v_reward,
    'template_id', p_template_id,
    'bonus', v_bonus,
    'shells', v_profile.shells,
    'energy', v_profile.energy,
    'energy_updated_at', v_profile.energy_updated_at,
    'streak', case when v_streak.player_id is null then null else jsonb_build_object(
      'current', v_streak.current, 'best', v_streak.best, 'last_day', v_streak.last_day) end
  );
end;
$$;

-- Hourly cleanup (the decay cron): counters older than the retention, old
-- rerolls, claims after 60 days (streaks keep the lasting record), old week seeds.
create function public.quest_cleanup(p_before_day int)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total int := 0;
  v_n int;
begin
  delete from public.quest_activity where day < p_before_day;
  get diagnostics v_n = row_count;
  v_total := v_total + v_n;
  delete from public.quest_rerolls where day < p_before_day;
  get diagnostics v_n = row_count;
  v_total := v_total + v_n;
  delete from public.quest_claims
   where claimed_at < to_timestamp((p_before_day - 46)::double precision * 86400);
  get diagnostics v_n = row_count;
  v_total := v_total + v_n;
  delete from public.quest_weeks where week < floor((p_before_day + 3) / 7.0)::int - 8;
  get diagnostics v_n = row_count;
  return v_total + v_n;
end;
$$;

revoke execute on function public.quest_note(uuid, int, text[], timestamptz)
  from public, anon, authenticated;
revoke execute on function public.quest_readings(uuid, timestamptz, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.quest_state(uuid, int, int, int, text, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.quest_reroll(uuid, int, int, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.quest_grant_energy(uuid, int, timestamptz, int)
  from public, anon, authenticated;
revoke execute on function public.quest_claim(
  uuid, text, int, int, text, boolean, int, int, text, int, timestamptz, int, int, int, text, int, int
) from public, anon, authenticated;
revoke execute on function public.quest_cleanup(int) from public, anon, authenticated;

grant execute on function public.quest_note(uuid, int, text[], timestamptz) to service_role;
grant execute on function public.quest_readings(uuid, timestamptz, timestamptz) to service_role;
grant execute on function public.quest_state(uuid, int, int, int, text, timestamptz) to service_role;
grant execute on function public.quest_reroll(uuid, int, int, timestamptz) to service_role;
grant execute on function public.quest_grant_energy(uuid, int, timestamptz, int) to service_role;
grant execute on function public.quest_claim(
  uuid, text, int, int, text, boolean, int, int, text, int, timestamptz, int, int, int, text, int, int
) to service_role;
grant execute on function public.quest_cleanup(int) to service_role;
