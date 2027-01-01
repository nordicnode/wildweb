-- Blight surge (ADR-0281): one 24-hour push each Blight week (week hours
-- 120..143, Friday in a Monday-start week) when the Blight spreads at 160% of
-- its normal rate. The shared model (shared/src/world/blight.ts, blightSurgeAt)
-- is the source of truth; blight_surge_pct mirrors it for blight_step.
create function public.blight_surge_pct(p_hour bigint)
returns int
language sql
immutable
set search_path = public
as $$
  select case
    when (((p_hour % 168) + 168) % 168) between 120 and 143 then 160
    else 100
  end;
$$;

create or replace function public.blight_step(
  p_prev smallint[],
  p_seed text,
  p_hour bigint,
  p_cleansed int[],
  p_hearts int[],
  p_broken int[]
)
returns smallint[]
language plpgsql
stable
set search_path = public
as $$
declare
  v_seed bigint := public.blight_seed_word(p_seed);
  v_hearts int[] := coalesce(p_hearts, '{}'::int[]);
  v_next smallint[] := array_fill(0::smallint, array[2560]);
  v_cleared int[] := '{}'::int[];
  v_land int;
  v_min int;
  v_max int;
  v_target int;
  v_covered int;
  v_adapt int;
  v_k int;
  v_p bigint;
  v_count int;
  v_cell int;
  v_trim int[];
  r record;
begin
  select count(*) into v_land from public.blight_cells;
  v_min := (v_land * 3 + 99) / 100;
  v_max := (v_land * 25) / 100;
  v_target := (v_land * 12) / 100;

  if p_prev is null then
    v_next := public.blight_initial(p_seed);
    foreach v_cell in array v_hearts loop
      v_next[v_cell + 1] := 1;
    end loop;
    return v_next;
  end if;

  v_covered := public.blight_count(p_prev);
  v_adapt := least(200, greatest(0, 100 + (100 * (v_target - v_covered)) / v_target));

  for r in select cell, biome from public.blight_cells order by cell loop
    v_k := public.blight_neighbours(p_prev, r.cell);
    if p_prev[r.cell + 1] = 1 then
      if r.cell = any (v_hearts) then
        v_next[r.cell + 1] := 1;
      elsif public.blight_hash(v_seed, r.cell, 2) % 1000 < 25 * (4 - v_k) then
        v_next[r.cell + 1] := 0;
      else
        v_next[r.cell + 1] := 1;
      end if;
    elsif v_k > 0 then
      v_p := (40::bigint * v_k
              * (case r.biome when 0 then 140 when 1 then 80 when 2 then 110
                              when 3 then 90 when 4 then 130 else 70 end)
              * v_adapt
              * (case when ((p_hour - r.biome) % 6 + 6) % 6 >= 4 then 150 else 100 end)
              * public.blight_surge_pct(p_hour)) / 100000000;
      if public.blight_hash(v_seed, r.cell, 1) % 1000 < v_p then
        v_next[r.cell + 1] := 1;
      end if;
    end if;
  end loop;

  foreach v_cell in array coalesce(p_cleansed, '{}'::int[]) loop
    if not (v_cell = any (v_hearts)) and exists (select 1 from public.blight_cells where cell = v_cell) then
      v_next[v_cell + 1] := 0;
      v_cleared := v_cleared || v_cell;
    end if;
  end loop;

  foreach v_cell in array coalesce(p_broken, '{}'::int[]) loop
    for r in
      select cell from public.blight_cells
       where not (cell = any (v_hearts)) and public.blight_dist_sq(cell, v_cell) <= 9
    loop
      v_next[r.cell + 1] := 0;
      v_cleared := v_cleared || r.cell::int;
    end loop;
  end loop;

  foreach v_cell in array v_hearts loop
    v_next[v_cell + 1] := 1;
  end loop;

  v_count := public.blight_count(v_next);
  if v_count < v_min then
    v_next := public.blight_grow(v_next, v_min, v_seed, v_cleared);
    v_count := public.blight_count(v_next);
  end if;
  if v_count > v_max then
    select array_agg(s.cell order by s.k, s.h, s.cell)
      into v_trim
      from (
        select c.cell, public.blight_neighbours(v_next, c.cell) as k, public.blight_hash(v_seed, c.cell, 4) as h
          from public.blight_cells c
         where v_next[c.cell + 1] = 1 and not (c.cell = any (v_hearts))
      ) s;
    for i in 1..least(v_count - v_max, coalesce(cardinality(v_trim), 0)) loop
      v_next[v_trim[i] + 1] := 0;
    end loop;
  end if;
  return v_next;
end;
$$;
