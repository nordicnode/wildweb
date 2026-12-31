-- Species abundance, the first slice of living world L5 (ADR-0109).
--
-- Per biome and species an abundance A (thousandths, 100-2000, base 1000) moves
-- once an hour inside world_tick(): A' = A + r (A0 - A) - h C / E with r 0.04,
-- h 0.15, E = max(5, 0.5 x active players in the biome) and C the catches of the
-- species there in the hour. The SQL is a port of shared/src/world/abundance.ts
-- (all integer maths) and supabase/test/abundance.test.ts compares them.
--
-- No new table: the hour's catches are counted from encounter_attempts, whose
-- rows already name only a biome and a 16-bit bucket (ADR-0043) and are pruned
-- after 48 hours. "Active players" is the distinct players who attempted a catch
-- in the biome that hour. Only species off the base are stored in the pulse, as
-- `state.abundance` { biome: { species: thousandths } }, absent when all are 1000.

create function public.abundance_tick(p_prev jsonb, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_out jsonb := '{}'::jsonb;
  v_row jsonb;
  v_biome text;
  v_players int;
  v_e2 numeric;
  v_num numeric;
  v_den numeric;
  v_next numeric;
  rec record;
begin
  foreach v_biome in array array['swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands'] loop
    select count(distinct player_id)::int into v_players
      from public.encounter_attempts
     where attempted_at >= p_from and attempted_at < p_to
       and den_key like 'wilds:' || v_biome || ':%';
    v_e2 := greatest(10, v_players);
    v_den := 100 * v_e2;
    v_row := '{}'::jsonb;
    for rec in
      with prev as (
        select key as species, value::int as a
          from jsonb_each_text(coalesce(p_prev -> v_biome, '{}'::jsonb))
      ), c as (
        select species_id as species, count(*)::int as n
          from public.encounter_attempts
         where caught and attempted_at >= p_from and attempted_at < p_to
           and den_key like 'wilds:' || v_biome || ':%'
         group by species_id
      ), s as (
        select species from prev union select species from c
      )
      select s.species, coalesce(prev.a, 1000) as a, coalesce(c.n, 0) as n
        from s left join prev using (species) left join c using (species)
    loop
      v_num := rec.a * 100 * v_e2 + 4 * (1000 - rec.a) * v_e2 - 30000 * rec.n;
      v_next := floor((2 * v_num + v_den) / (2 * v_den));
      -- Without catches, always move at least one thousandth toward the base.
      if v_next = rec.a and rec.n = 0 and rec.a <> 1000 then
        v_next := v_next + case when rec.a < 1000 then 1 else -1 end;
      end if;
      v_next := least(2000, greatest(100, v_next));
      if v_next <> 1000 then
        v_row := v_row || jsonb_build_object(rec.species, v_next::int);
      end if;
    end loop;
    if v_row <> '{}'::jsonb then
      v_out := v_out || jsonb_build_object(v_biome, v_row);
    end if;
  end loop;
  return v_out;
end;
$$;

revoke execute on function public.abundance_tick(jsonb, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.abundance_tick(jsonb, timestamptz, timestamptz) to service_role;

-- world_tick (0011) with the abundance step: the same pulse, plus `state.abundance`.
create or replace function public.world_tick(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hour_index bigint := floor(extract(epoch from p_now) / 3600)::bigint;
  v_hour timestamptz := to_timestamp(v_hour_index * 3600);
  v_block bigint := floor(v_hour_index / 3.0)::bigint;
  v_day bigint := floor(v_hour_index / 24.0)::bigint;
  v_row public.world_pulses;
  v_prev public.world_pulses;
  v_seed text;
  v_weather jsonb;
  v_day_state jsonb;
  v_attempts int;
  v_catches int;
  v_blight jsonb;
  v_abundance jsonb;
begin
  select * into v_row from public.world_pulses where hour = v_hour;
  if found then
    return public.world_pulse_json(v_row);
  end if;

  perform pg_advisory_xact_lock(hashtext('wildweb.world_tick'));

  select * into v_row from public.world_pulses where hour = v_hour;
  if found then
    return public.world_pulse_json(v_row);
  end if;

  if exists (select 1 from public.world_pulses where hour > v_hour) then
    return null;
  end if;

  select * into v_prev
    from public.world_pulses
   where hour < v_hour
   order by hour desc
   limit 1;

  v_seed := encode(extensions.gen_random_bytes(16), 'hex');

  if v_prev.hour is not null and (v_prev.state -> 'weather' ->> 'block')::bigint = v_block then
    v_weather := v_prev.state -> 'weather';
  else
    v_weather := jsonb_build_object(
      'block', v_block,
      'seed', v_seed,
      'prev', coalesce(v_prev.state -> 'weather' ->> 'seed', v_seed)
    );
  end if;

  if v_prev.hour is not null and (v_prev.state -> 'day' ->> 'index')::bigint = v_day then
    v_day_state := v_prev.state -> 'day';
  else
    v_day_state := jsonb_build_object('index', v_day, 'seed', v_seed);
  end if;

  select count(*)::int, (count(*) filter (where caught))::int
    into v_attempts, v_catches
    from public.encounter_attempts
   where attempted_at >= v_hour - interval '1 hour'
     and attempted_at < v_hour;

  v_blight := public.blight_tick(v_hour_index, v_seed, v_prev.state -> 'blight', p_now);

  v_abundance := public.abundance_tick(
    v_prev.state -> 'abundance', v_hour - interval '1 hour', v_hour
  );

  insert into public.world_pulses (hour, seed, state)
  values (
    v_hour,
    v_seed,
    jsonb_build_object(
      'v', 1,
      'weather', v_weather,
      'day', v_day_state,
      'activity', jsonb_build_object('attempts', v_attempts, 'catches', v_catches),
      'blight', v_blight
    ) || case
      when v_abundance = '{}'::jsonb then '{}'::jsonb
      else jsonb_build_object('abundance', v_abundance)
    end
  );

  delete from public.world_pulses where hour <= v_hour - interval '48 hours';

  select * into v_row from public.world_pulses where hour = v_hour;
  return public.world_pulse_json(v_row);
end;
$$;
