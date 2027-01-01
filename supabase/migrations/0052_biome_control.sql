-- Tribes with a stake: weekly biome control (ADR-0160).
--
-- The tribe with the most den strength in a biome at the weekly tally controls
-- it for the next week (Monday 00:00 UTC to Monday 00:00 UTC): its members get
-- +10% catch chance there and home advantage in that biome's dens. A tribe with
-- under 25% of all held den strength is the underdog while it stays there,
-- which raises its energy cap by 1 (apply_energy_cost below).
--
-- Stored results live in biome_control (one row per controlled biome per week);
-- biome_control_state() serves them, falling back to the live leaders until the
-- first tally has been written. Nothing here stores a domain or a URL.

create table public.biome_control (
  week_start date not null,
  biome text not null,
  tribe text not null,
  score int not null,
  share_bp int not null,
  tallied_at timestamptz not null default now(),
  primary key (week_start, biome)
);

alter table public.biome_control enable row level security;
revoke all on public.biome_control from anon, authenticated;
grant select, insert, update, delete on public.biome_control to service_role;

-- Live den strength per biome and owner tribe: the same live filter as
-- den_snapshot_capped (owned dens with a guard posted inside 72 h), weighted by
-- current_den_strength (the 72 h linear fade of the guards' guard stat).
create or replace function public.tribe_biome_strength(p_now timestamptz)
returns table (biome text, tribe text, strength numeric)
language sql
stable
security definer
set search_path = public
as $$
  select d.biome, d.owner_tribe, sum(s.strength)
    from public.dens d
    cross join lateral (
      select public.current_den_strength(d.domain, p_now) as strength
    ) s
   where d.owner_tribe is not null
     and d.biome is not null
     and exists (
       select 1
         from public.den_guards g
        where g.den_domain = d.domain
          and g.posted_at > p_now - interval '72 hours'
     )
   group by d.biome, d.owner_tribe;
$$;

revoke execute on function public.tribe_biome_strength(timestamptz)
  from public, anon, authenticated;
grant execute on function public.tribe_biome_strength(timestamptz) to service_role;

-- Weekly score of one tribe across every biome (0 when it holds nothing).
create or replace function public.tribe_weekly_strength(p_tribe text, p_now timestamptz)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(s.strength), 0)
    from public.tribe_biome_strength(p_now) s
   where s.tribe = p_tribe;
$$;

revoke execute on function public.tribe_weekly_strength(text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.tribe_weekly_strength(text, timestamptz) to service_role;

-- Underdog: the tribe holds under 25% of all the live den strength there is.
-- No held dens at all means nobody is the underdog.
create or replace function public.tribe_is_underdog(p_tribe text, p_now timestamptz)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_total numeric;
  v_mine numeric;
begin
  if p_tribe is null then
    return false;
  end if;
  select coalesce(sum(s.strength), 0) into v_total from public.tribe_biome_strength(p_now) s;
  if v_total <= 0 then
    return false;
  end if;
  v_mine := public.tribe_weekly_strength(p_tribe, p_now);
  return (v_mine / v_total) < 0.25;
end;
$$;

revoke execute on function public.tribe_is_underdog(text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.tribe_is_underdog(text, timestamptz) to service_role;

-- Current week's control and standings (ADR-0160). Control comes from the
-- stored weekly tally for this week when it exists, else from the live leaders.
create or replace function public.biome_control_state(p_now timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_week date;
  v_tallied boolean;
  v_total numeric;
  v_biomes jsonb;
  v_tribes jsonb;
begin
  v_week := date_trunc('week', p_now at time zone 'UTC')::date;
  select count(*) > 0 into v_tallied
    from public.biome_control
   where week_start = v_week;
  select coalesce(sum(s.strength), 0) into v_total from public.tribe_biome_strength(p_now) s;

  if v_tallied then
    with totals as (
      select biome, sum(strength) as total
        from public.tribe_biome_strength(p_now)
       group by biome
    )
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'biome', bc.biome,
          'tribe', bc.tribe,
          'score', bc.score,
          'shareBp', bc.share_bp
        )
        order by bc.biome
      ),
      '[]'::jsonb
    )
      into v_biomes
      from public.biome_control bc
     where bc.week_start = v_week;
  else
    with totals as (
      select biome, sum(strength) as total
        from public.tribe_biome_strength(p_now)
       group by biome
    ), ranked as (
      select s.biome, s.tribe, s.strength, t.total,
             row_number() over (partition by s.biome order by s.strength desc, s.tribe asc) as rn
        from public.tribe_biome_strength(p_now) s
        join totals t on t.biome = s.biome
    )
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'biome', biome,
          'tribe', tribe,
          'score', round(strength)::int,
          'shareBp', case when total > 0 then round(strength / total * 10000)::int else 0 end
        )
        order by biome
      ),
      '[]'::jsonb
    )
      into v_biomes
      from ranked
     where rn = 1;
  end if;

  with totals as (
    select tribe, sum(strength) as strength
      from public.tribe_biome_strength(p_now)
     group by tribe
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'tribe', tribe,
        'score', round(strength)::int,
        'shareBp', case when v_total > 0 then round(strength / v_total * 10000)::int else 0 end,
        'underdog', (v_total > 0 and strength / v_total < 0.25)
      )
      order by tribe
    ),
    '[]'::jsonb
  )
    into v_tribes
    from totals;

  return jsonb_build_object(
    'weekStart', v_week,
    'tallied', v_tallied,
    'total', round(v_total)::int,
    'biomes', v_biomes,
    'tribes', v_tribes
  );
end;
$$;

revoke execute on function public.biome_control_state(timestamptz)
  from public, anon, authenticated;
grant execute on function public.biome_control_state(timestamptz) to service_role;

-- The weekly tally (ADR-0160): on the last day of a week (Sunday UTC) writes
-- the next week's controller per biome from the standings at that moment.
-- Idempotent: an existing week is never rewritten.
create or replace function public.biome_control_tally(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_week date;
  v_written int;
begin
  if extract(dow from (p_now at time zone 'UTC')) <> 0 then
    return jsonb_build_object(
      'weekStart', date_trunc('week', p_now at time zone 'UTC')::date,
      'written', 0
    );
  end if;
  v_week := (date_trunc('week', p_now at time zone 'UTC') + interval '7 days')::date;

  with totals as (
    select biome, sum(strength) as total
      from public.tribe_biome_strength(p_now)
     group by biome
  ), ranked as (
    select s.biome, s.tribe, s.strength, t.total,
           row_number() over (partition by s.biome order by s.strength desc, s.tribe asc) as rn
      from public.tribe_biome_strength(p_now) s
      join totals t on t.biome = s.biome
  )
  insert into public.biome_control (week_start, biome, tribe, score, share_bp, tallied_at)
  select v_week,
         biome,
         tribe,
         round(strength)::int,
         case when total > 0 then round(strength / total * 10000)::int else 0 end,
         p_now
    from ranked
   where rn = 1
  on conflict (week_start, biome) do nothing;

  get diagnostics v_written = row_count;
  return jsonb_build_object('weekStart', v_week, 'written', v_written);
end;
$$;

revoke execute on function public.biome_control_tally(timestamptz)
  from public, anon, authenticated;
grant execute on function public.biome_control_tally(timestamptz) to service_role;

-- Energy cap: 12, plus 1 while the player's tribe is the underdog (ADR-0160).
-- Profiles may now hold 13.
alter table public.profiles drop constraint profiles_energy_check;
alter table public.profiles
  add constraint profiles_energy_check check (energy between 0 and 13);

create or replace function public.apply_energy_cost(p_user_id uuid, p_cost int, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_elapsed_s numeric;
  v_remainder_s numeric;
  v_gained int;
  v_effective int;
  v_new_updated_at timestamptz;
  v_cap int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  v_cap := 12;
  if public.tribe_is_underdog(v_profile.tribe_id, p_now) then
    v_cap := 13;
  end if;

  v_elapsed_s := greatest(extract(epoch from (p_now - v_profile.energy_updated_at)), 0);
  v_gained := floor(v_elapsed_s / 1200)::int;
  if v_profile.energy + v_gained >= v_cap then
    v_effective := v_cap;
    v_new_updated_at := p_now;
  else
    v_effective := v_profile.energy + v_gained;
    v_remainder_s := v_elapsed_s - v_gained * 1200;
    v_new_updated_at := p_now - make_interval(secs => v_remainder_s::double precision);
  end if;

  if v_effective < p_cost then
    update public.profiles
       set energy = v_effective, energy_updated_at = v_new_updated_at
     where id = p_user_id;
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_effective,
      'energy_updated_at', v_new_updated_at,
      'tribe_id', v_profile.tribe_id
    );
  end if;

  update public.profiles
     set energy = v_effective - p_cost, energy_updated_at = v_new_updated_at
   where id = p_user_id
   returning * into v_profile;

  return jsonb_build_object(
    'outcome', 'ok',
    'energy', v_profile.energy,
    'energy_updated_at', v_profile.energy_updated_at,
    'tribe_id', v_profile.tribe_id
  );
end;
$$;

revoke execute on function public.apply_energy_cost(uuid, int, timestamptz)
  from public, anon, authenticated;
grant execute on function public.apply_energy_cost(uuid, int, timestamptz) to service_role;
