-- Wildweb L3: the Blight and Cleanse (ADR-0037).
--
-- The Blight is a 64 x 40 grid of 4 x 4-tile cells (the fog grid, ADR-0028).
-- Only land cells (at least one dry-land tile) can be Blighted; there are 784.
-- Each hour `world_tick()` moves it one step from the hour's fresh pulse seed and
-- stores the result in the pulse state as a land-packed bitset (98 bytes,
-- base64). This SQL is a port of shared/src/world/blight.ts (`stepBlight`,
-- `placeHearts`); a test runs both on the same inputs and compares bit for bit.
-- All rolls are integer: a murmur3 fmix32 hash of (seed word, cell, salt) mod 1000.
--
-- Cleanse (POST /cleanse, 2 energy): a point on a Blighted cell, or 10 damage on a
-- Blight Heart. Three points clear a cell at the next pulse. Each week the first
-- pulse places 1-3 hearts on deep Blight; a heart's cell stays Blighted until its
-- shared HP pool reaches 0, then every contributor gets an egg and a full energy
-- bar, and the next pulse clears the heart's radius. Contributions are aggregate
-- rows: one per player per week, one per player per heart.

-- ---------------------------------------------------------------------------
-- Land mask: one character per cell, row-major ('.' sea, '0'-'5' biome index in
-- WORLD_BIOMES order: swamp, bazaar, caverns, reef, jungle, highlands). Generated
-- from the world map by `blightCellCodes()`; a test pins it to the TypeScript.

create table public.blight_cells (
  cell smallint primary key check (cell between 0 and 2559),
  land_index smallint not null unique,
  biome smallint not null check (biome between 0 and 5)
);

insert into public.blight_cells (cell, land_index, biome)
select s.cell, (row_number() over (order by s.cell) - 1)::smallint, s.code::smallint
  from (
    select (i - 1)::smallint as cell,
           substr(replace($codes$
................................................................
................................................................
................................................................
................................................................
...................................................222..........
........0000..000...........111...................22222.........
.......0000000000..........1111111...........2...2222222222.....
......000000000000........1111111111.........22222222222222.....
.....0000000000000........1111111111111......22222222222222.....
.....0000000000000........1111111111111.......2222222222222.....
.....000000000000........11111111111111......22222222222222.....
.....0000000000000.......11111111111111......22222222222222.....
.....0000000000000.......11111111111111......222222222222222....
......0000.0000000.......1111111111111.........2222222222222....
......000000000000........111111111111.........222222222222.....
.......00000000...............1111111...........2222222222......
..........0000.................11111............222222222.......
................................................................
................................................................
................................................................
................................................................
................................................................
..................................44............55555...........
...........3.333.............44444444............555555.........
.......3333333333..........44444444444.........55555555.........
........33333333..........44444444444444.......55555555555......
.......3333333333........444444444444444.......555555555555.....
....333.333333333........444444444444444.......555555555555.....
....33.333333333333......44444444444444........555555555555.....
.......333333333333......4444444444444.........55555555555......
........33333.33333......4444444444444.........55555555555......
......3.....333333.......44444444444444........55555555555......
.......3333.3.333........444444444444444.......5555555555.......
.......33333...33.........4444444444444..........5555555........
.........33................444444444..............5555..........
.............................44.44..............................
................................................................
................................................................
................................................................
................................................................
$codes$, chr(10), ''), i, 1) as code
      from generate_series(1, 2560) as i
  ) s
 where s.code <> '.';

create table public.blight_hearts (
  id bigint generated always as identity primary key,
  week int not null,
  cell smallint not null references public.blight_cells (cell),
  biome text not null check (biome in ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands')),
  max_hp int not null check (max_hp > 0),
  hp int not null check (hp between 0 and max_hp),
  placed_at timestamptz not null,
  defeated_at timestamptz,
  -- The pulse after the defeat cleared the heart's radius.
  cleared boolean not null default false,
  unique (week, cell),
  check ((hp = 0) = (defeated_at is not null))
);

create index blight_hearts_week_idx on public.blight_hearts (week);

-- Cleanse points per cell since it was last cleared (rows only for Blighted cells).
create table public.blight_cell_points (
  cell smallint primary key references public.blight_cells (cell),
  points int not null check (points > 0),
  updated_at timestamptz not null
);

-- One row per player per heart week: what they did and the anti-spam counters.
create table public.blight_contributions (
  player_id uuid not null references public.profiles (id) on delete cascade,
  week int not null,
  cleanses int not null default 0 check (cleanses >= 0),
  cell_points int not null default 0 check (cell_points >= 0),
  heart_damage int not null default 0 check (heart_damage >= 0),
  day_index int not null,
  day_count int not null default 0 check (day_count >= 0),
  last_at timestamptz not null,
  primary key (player_id, week)
);

create table public.blight_heart_contributions (
  heart_id bigint not null references public.blight_hearts (id) on delete cascade,
  player_id uuid not null references public.profiles (id) on delete cascade,
  damage int not null check (damage >= 0),
  strikes int not null check (strikes > 0),
  rewarded boolean not null default false,
  primary key (heart_id, player_id)
);

create index blight_heart_contributions_player_idx on public.blight_heart_contributions (player_id);

alter table public.blight_cells enable row level security;
alter table public.blight_hearts enable row level security;
alter table public.blight_cell_points enable row level security;
alter table public.blight_contributions enable row level security;
alter table public.blight_heart_contributions enable row level security;

revoke all on table public.blight_cells, public.blight_hearts, public.blight_cell_points,
  public.blight_contributions, public.blight_heart_contributions
  from public, anon, authenticated;
grant all on table public.blight_cells, public.blight_hearts, public.blight_cell_points,
  public.blight_contributions, public.blight_heart_contributions
  to service_role;

-- ---------------------------------------------------------------------------
-- Integer helpers (all values are unsigned 32-bit numbers held in bigint).

-- (a * b) mod 2^32 without overflowing bigint: split b into 16-bit halves.
create function public.blight_mul32(a bigint, b bigint)
returns bigint
language sql
immutable
parallel safe
as $$
  select ((a * (b & 65535)) + (((a * (b >> 16)) & 65535) << 16)) & 4294967295;
$$;

-- blightHash in shared/src/world/blight.ts: murmur3 fmix32 of (seed, cell, salt).
create function public.blight_hash(p_seed bigint, p_cell int, p_salt int)
returns bigint
language plpgsql
immutable
parallel safe
as $$
declare
  h bigint;
begin
  h := p_seed # public.blight_mul32(p_cell + 1, 2654435761) # public.blight_mul32(p_salt, 2246822519);
  h := h # (h >> 16);
  h := public.blight_mul32(h, 2246822507);
  h := h # (h >> 13);
  h := public.blight_mul32(h, 3266489909);
  h := h # (h >> 16);
  return h;
end;
$$;

-- The first 32 bits of a pulse seed (32 hex chars).
create function public.blight_seed_word(p_seed text)
returns bigint
language sql
immutable
parallel safe
as $$
  select ('x' || lpad(substr(p_seed, 1, 8), 16, '0'))::bit(64)::bigint;
$$;

create function public.blight_dist_sq(a int, b int)
returns int
language sql
immutable
parallel safe
as $$
  select ((a % 64) - (b % 64)) * ((a % 64) - (b % 64)) + ((a / 64) - (b / 64)) * ((a / 64) - (b / 64));
$$;

-- Blighted 4-neighbours of a cell; grids are smallint[2560], index = cell + 1.
create function public.blight_neighbours(p_grid smallint[], p_cell int)
returns int
language plpgsql
immutable
parallel safe
as $$
declare
  cx int := p_cell % 64;
  cy int := p_cell / 64;
  k int := 0;
begin
  if cy > 0 and p_grid[p_cell - 63] = 1 then k := k + 1; end if;
  if cx > 0 and p_grid[p_cell] = 1 then k := k + 1; end if;
  if cx < 63 and p_grid[p_cell + 2] = 1 then k := k + 1; end if;
  if cy < 39 and p_grid[p_cell + 65] = 1 then k := k + 1; end if;
  return k;
end;
$$;

create function public.blight_count(p_grid smallint[])
returns int
language sql
immutable
parallel safe
as $$
  select count(*)::int from unnest(p_grid) as g where g = 1;
$$;

-- Land-packed bitset <-> grid. Bit j is land cell j (cell order), least
-- significant bit first in each byte: Postgres get_bit/set_bit numbering.
create function public.blight_encode(p_grid smallint[])
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  v_bytes bytea;
  r record;
begin
  select decode(repeat('00', ((count(*) + 7) / 8)::int), 'hex') into v_bytes from public.blight_cells;
  for r in select cell, land_index from public.blight_cells loop
    if p_grid[r.cell + 1] = 1 then
      v_bytes := set_bit(v_bytes, r.land_index, 1);
    end if;
  end loop;
  return replace(encode(v_bytes, 'base64'), chr(10), '');
end;
$$;

create function public.blight_decode(p_text text)
returns smallint[]
language plpgsql
stable
set search_path = public
as $$
declare
  v_bytes bytea;
  v_grid smallint[] := array_fill(0::smallint, array[2560]);
  r record;
begin
  if p_text is null then
    return null;
  end if;
  begin
    v_bytes := decode(p_text, 'base64');
  exception when others then
    return null;
  end;
  if length(v_bytes) <> (select (count(*) + 7) / 8 from public.blight_cells) then
    return null;
  end if;
  for r in select cell, land_index from public.blight_cells loop
    if get_bit(v_bytes, r.land_index) = 1 then
      v_grid[r.cell + 1] := 1;
    end if;
  end loop;
  return v_grid;
end;
$$;

-- ---------------------------------------------------------------------------
-- The simulation (ports of grow, initialBlight, stepBlight, placeHearts).

-- Grow to p_target cells in rounds along the frontier, in hash order (salt 3).
-- Cells in p_exclude are used only when nothing else is left.
create function public.blight_grow(p_grid smallint[], p_target int, p_seed bigint, p_exclude int[])
returns smallint[]
language plpgsql
stable
set search_path = public
as $$
declare
  v_grid smallint[] := p_grid;
  v_count int := public.blight_count(p_grid);
  v_skip int[] := coalesce(p_exclude, '{}'::int[]);
  v_round int := 0;
  v_empty boolean;
  v_take int;
  v_frontier int[];
begin
  while v_round < 256 and v_count < p_target loop
    v_round := v_round + 1;
    v_empty := v_count = 0;
    select array_agg(c.cell order by public.blight_hash(p_seed, c.cell, 3), c.cell)
      into v_frontier
      from public.blight_cells c
     where v_grid[c.cell + 1] = 0
       and not (c.cell = any (v_skip))
       and (v_empty or public.blight_neighbours(v_grid, c.cell) > 0);
    if v_frontier is null then
      if cardinality(v_skip) = 0 then
        exit;
      end if;
      v_skip := '{}'::int[];
      continue;
    end if;
    v_take := case when v_empty then 1 else least(cardinality(v_frontier), p_target - v_count) end;
    for i in 1..v_take loop
      v_grid[v_frontier[i] + 1] := 1;
    end loop;
    v_count := v_count + v_take;
  end loop;
  return v_grid;
end;
$$;

-- The seeded first grid: 3 spaced cluster centres (salt 5), grown to 8%.
create function public.blight_initial(p_seed text)
returns smallint[]
language plpgsql
stable
set search_path = public
as $$
declare
  v_seed bigint := public.blight_seed_word(p_seed);
  v_grid smallint[] := array_fill(0::smallint, array[2560]);
  v_centres int[] := '{}'::int[];
  v_land int;
  r record;
begin
  for r in select cell from public.blight_cells order by public.blight_hash(v_seed, cell, 5), cell loop
    exit when cardinality(v_centres) >= 3;
    if not exists (select 1 from unnest(v_centres) as x where public.blight_dist_sq(x, r.cell) < 144) then
      v_centres := v_centres || r.cell::int;
      v_grid[r.cell + 1] := 1;
    end if;
  end loop;
  select count(*) into v_land from public.blight_cells;
  return public.blight_grow(v_grid, (v_land * 8) / 100, v_seed, '{}'::int[]);
end;
$$;

-- One hourly step (stepBlight): spread (salt 1), recede (salt 2), cleansed cells,
-- broken hearts' radius, live hearts pinned, then the hard bounds: regrow below
-- 3% avoiding cells cleared this hour (salt 3), trim above 25% (salt 4).
create function public.blight_step(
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
              * (case when ((p_hour - r.biome) % 6 + 6) % 6 >= 4 then 150 else 100 end)) / 1000000;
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

-- The week's hearts (placeHearts): 1-3 (salt 6), deep Blight first, then hash
-- order (salt 7), at least 10 cells apart.
create function public.blight_place_hearts(p_grid smallint[], p_seed text)
returns int[]
language plpgsql
stable
set search_path = public
as $$
declare
  v_seed bigint := public.blight_seed_word(p_seed);
  v_want int := 1 + (public.blight_hash(public.blight_seed_word(p_seed), 0, 6) % 3)::int;
  v_hearts int[] := '{}'::int[];
  r record;
begin
  for r in
    select c.cell
      from public.blight_cells c
     where p_grid[c.cell + 1] = 1
     order by public.blight_neighbours(p_grid, c.cell) desc, public.blight_hash(v_seed, c.cell, 7), c.cell
  loop
    exit when cardinality(v_hearts) >= v_want;
    if not exists (select 1 from unnest(v_hearts) as x where public.blight_dist_sq(x, r.cell) < 100) then
      v_hearts := v_hearts || r.cell::int;
    end if;
  end loop;
  return v_hearts;
end;
$$;

-- ---------------------------------------------------------------------------
-- The hourly Blight tick, called by world_tick() when it writes a new pulse.
-- Returns the pulse's `blight` member.
create function public.blight_tick(p_hour bigint, p_seed text, p_prev jsonb, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_week int := floor(p_hour / 168.0)::int;
  v_prev smallint[] := public.blight_decode(p_prev ->> 'grid');
  v_hearts int[];
  v_broken int[];
  v_cleansed int[];
  v_next smallint[];
  v_new int[];
  v_active int;
  v_max_hp int;
begin
  select coalesce(array_agg(cell::int order by id), '{}'::int[]) into v_hearts
    from public.blight_hearts where week = v_week and defeated_at is null;
  select coalesce(array_agg(cell::int order by id), '{}'::int[]) into v_broken
    from public.blight_hearts where defeated_at is not null and not cleared;
  select coalesce(array_agg(cell::int order by cell), '{}'::int[]) into v_cleansed
    from public.blight_cell_points where points >= 3;

  v_next := public.blight_step(v_prev, p_seed, p_hour, v_cleansed, v_hearts, v_broken);

  update public.blight_hearts set cleared = true where defeated_at is not null and not cleared;

  if not exists (select 1 from public.blight_hearts where week = v_week) then
    v_new := public.blight_place_hearts(v_next, p_seed);
    -- Weekly active players: anyone who spent energy in the last 7 days.
    select count(*) into v_active
      from public.profiles where energy_updated_at > p_now - interval '7 days';
    v_max_hp := least(20000, greatest(300, 20 * v_active));
    insert into public.blight_hearts (week, cell, biome, max_hp, hp, placed_at)
    select v_week, x::smallint,
           (array['swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands'])[c.biome + 1],
           v_max_hp, v_max_hp, p_now
      from unnest(v_new) with ordinality as u(x, n)
      join public.blight_cells c on c.cell = u.x
     order by u.n;
  end if;

  -- Points only count on a Blighted cell, and only for a day.
  delete from public.blight_cell_points p
   where p.points >= 3 or v_next[p.cell + 1] = 0 or p.updated_at < p_now - interval '24 hours';
  -- Eight weeks of history (hearts cascade to their contributions).
  delete from public.blight_hearts where week < v_week - 8;
  delete from public.blight_contributions where week < v_week - 8;

  return jsonb_build_object(
    'grid', public.blight_encode(v_next),
    'cells', public.blight_count(v_next),
    'week', v_week,
    'hearts', (
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'cell', cell, 'hp', hp, 'maxHp', max_hp) order by id), '[]'::jsonb)
        from public.blight_hearts where week = v_week
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- world_tick (0009) with the Blight: the same pulse, plus `state.blight`.
-- An advisory lock serialises concurrent first calls of an hour (cron and a
-- lazy GET /world), so the Blight steps and hearts are placed exactly once.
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
    )
  );

  delete from public.world_pulses where hour <= v_hour - interval '48 hours';

  select * into v_row from public.world_pulses where hour = v_hour;
  return public.world_pulse_json(v_row);
end;
$$;

-- ---------------------------------------------------------------------------
-- Cleanse (POST /cleanse). The Worker has already checked that the cell is
-- Blighted in the current pulse and that the den key the player sent is of the
-- cell's biome. Here, under the profile lock: the 3-second interval, the daily
-- cap, heart cells, a cell already fully cleansed, energy, then the write.
-- p_heart_id null = cleanse p_cell; otherwise strike that heart.
create function public.blight_cleanse(
  p_user_id uuid,
  p_cell int,
  p_heart_id bigint,
  p_cost int,
  p_now timestamptz,
  p_interval_ms int,
  p_daily_cap int,
  p_clear_points int,
  p_heart_damage int,
  p_reward_species jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_week int := floor(extract(epoch from p_now) / 3600 / 168)::int;
  v_day int := floor(extract(epoch from p_now) / 86400)::int;
  v_contrib public.blight_contributions;
  v_heart public.blight_hearts;
  v_energy jsonb;
  v_points int;
  v_damage int := 0;
  v_rewarded int := 0;
  v_profile public.profiles;
begin
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  select * into v_contrib from public.blight_contributions where player_id = p_user_id and week = v_week;
  if found then
    if v_contrib.last_at > p_now - make_interval(secs => (p_interval_ms / 1000.0)::double precision) then
      return jsonb_build_object(
        'outcome', 'throttled',
        'retry_at', v_contrib.last_at + make_interval(secs => (p_interval_ms / 1000.0)::double precision)
      );
    end if;
    if v_contrib.day_index = v_day and v_contrib.day_count >= p_daily_cap then
      return jsonb_build_object('outcome', 'daily_cap');
    end if;
  end if;

  if p_heart_id is null then
    if not exists (select 1 from public.blight_cells where cell = p_cell) then
      return jsonb_build_object('outcome', 'not_blighted');
    end if;
    if exists (
      select 1 from public.blight_hearts
       where cell = p_cell and week = v_week and defeated_at is null
    ) then
      return jsonb_build_object('outcome', 'heart_cell');
    end if;
    select points into v_points from public.blight_cell_points where cell = p_cell for update;
    if coalesce(v_points, 0) >= p_clear_points then
      return jsonb_build_object('outcome', 'cell_cleansing', 'cell', p_cell, 'points', v_points);
    end if;
  else
    select * into v_heart from public.blight_hearts where id = p_heart_id for update;
    if not found or v_heart.week <> v_week or v_heart.defeated_at is not null then
      return jsonb_build_object('outcome', 'heart_gone');
    end if;
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  if p_heart_id is null then
    insert into public.blight_cell_points (cell, points, updated_at)
    values (p_cell, 1, p_now)
    on conflict (cell) do update
       set points = public.blight_cell_points.points + 1, updated_at = p_now
    returning points into v_points;
  else
    v_damage := least(p_heart_damage, v_heart.hp);
    update public.blight_hearts
       set hp = hp - v_damage,
           defeated_at = case when hp - v_damage = 0 then p_now else null end
     where id = p_heart_id
     returning * into v_heart;
    insert into public.blight_heart_contributions (heart_id, player_id, damage, strikes)
    values (p_heart_id, p_user_id, v_damage, 1)
    on conflict (heart_id, player_id) do update
       set damage = public.blight_heart_contributions.damage + v_damage,
           strikes = public.blight_heart_contributions.strikes + 1;
  end if;

  insert into public.blight_contributions as bc
    (player_id, week, cleanses, cell_points, heart_damage, day_index, day_count, last_at)
  values (
    p_user_id, v_week, 1,
    case when p_heart_id is null then 1 else 0 end,
    v_damage, v_day, 1, p_now
  )
  on conflict (player_id, week) do update
     set cleanses = bc.cleanses + 1,
         cell_points = bc.cell_points + excluded.cell_points,
         heart_damage = bc.heart_damage + excluded.heart_damage,
         day_count = case when bc.day_index = v_day then bc.day_count + 1 else 1 end,
         day_index = v_day,
         last_at = p_now;

  -- The heart broke: everyone who struck it gets an egg of the biome's native
  -- species and a full energy bar. Rows are touched in id order.
  if p_heart_id is not null and v_heart.defeated_at is not null then
    update public.blight_heart_contributions
       set rewarded = true
     where heart_id = p_heart_id and not rewarded;
    get diagnostics v_rewarded = row_count;
    insert into public.eggs (owner_id, species_id, domain, found_at)
    select hc.player_id, p_reward_species ->> v_heart.biome, 'blight:heart:' || p_heart_id, p_now
      from public.blight_heart_contributions hc
     where hc.heart_id = p_heart_id and p_reward_species ? v_heart.biome
     order by hc.player_id;
    update public.profiles p
       set energy = 12, energy_updated_at = p_now
      from (
        select hc.player_id from public.blight_heart_contributions hc
         where hc.heart_id = p_heart_id order by hc.player_id
      ) w
     where p.id = w.player_id;
  end if;

  select * into v_profile from public.profiles where id = p_user_id;

  return jsonb_build_object(
    'outcome', case when p_heart_id is null then 'cleansed' else 'struck' end,
    'cell', case when p_heart_id is null then p_cell else v_heart.cell end,
    'points', v_points,
    'heart', case when p_heart_id is null then null else jsonb_build_object(
      'id', v_heart.id, 'cell', v_heart.cell, 'biome', v_heart.biome,
      'hp', v_heart.hp, 'max_hp', v_heart.max_hp, 'defeated_at', v_heart.defeated_at
    ) end,
    'damage', v_damage,
    'rewarded', v_rewarded,
    'energy', v_profile.energy,
    'energy_updated_at', v_profile.energy_updated_at
  );
end;
$$;

-- The Blight panel (GET /blight): this week's hearts with live HP and the
-- player's contribution to each and to the week.
create function public.blight_status(p_user_id uuid, p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with wk as (select floor(extract(epoch from p_now) / 3600 / 168)::int as week)
  select jsonb_build_object(
    'week', (select week from wk),
    'hearts', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', h.id, 'cell', h.cell, 'biome', h.biome, 'hp', h.hp, 'max_hp', h.max_hp,
        'defeated_at', h.defeated_at,
        'contributors', (select count(*) from public.blight_heart_contributions x where x.heart_id = h.id),
        'my_damage', coalesce(hc.damage, 0),
        'rewarded', coalesce(hc.rewarded, false)
      ) order by h.id), '[]'::jsonb)
        from public.blight_hearts h
        left join public.blight_heart_contributions hc
          on hc.heart_id = h.id and hc.player_id = p_user_id
       where h.week = (select week from wk)
    ),
    'me', (
      select jsonb_build_object(
        'cleanses', coalesce(c.cleanses, 0),
        'cell_points', coalesce(c.cell_points, 0),
        'heart_damage', coalesce(c.heart_damage, 0),
        'today', case when c.day_index = floor(extract(epoch from p_now) / 86400)::int
                      then c.day_count else 0 end
      )
        from (select 1) one
        left join public.blight_contributions c
          on c.player_id = p_user_id and c.week = (select week from wk)
    )
  );
$$;

revoke execute on function public.blight_mul32(bigint, bigint) from public, anon, authenticated;
revoke execute on function public.blight_hash(bigint, int, int) from public, anon, authenticated;
revoke execute on function public.blight_seed_word(text) from public, anon, authenticated;
revoke execute on function public.blight_dist_sq(int, int) from public, anon, authenticated;
revoke execute on function public.blight_neighbours(smallint[], int) from public, anon, authenticated;
revoke execute on function public.blight_count(smallint[]) from public, anon, authenticated;
revoke execute on function public.blight_encode(smallint[]) from public, anon, authenticated;
revoke execute on function public.blight_decode(text) from public, anon, authenticated;
revoke execute on function public.blight_grow(smallint[], int, bigint, int[]) from public, anon, authenticated;
revoke execute on function public.blight_initial(text) from public, anon, authenticated;
revoke execute on function public.blight_step(smallint[], text, bigint, int[], int[], int[])
  from public, anon, authenticated;
revoke execute on function public.blight_place_hearts(smallint[], text) from public, anon, authenticated;
revoke execute on function public.blight_tick(bigint, text, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function public.world_tick(timestamptz) from public, anon, authenticated;
revoke execute on function public.blight_cleanse(uuid, int, bigint, int, timestamptz, int, int, int, int, jsonb)
  from public, anon, authenticated;
revoke execute on function public.blight_status(uuid, timestamptz) from public, anon, authenticated;

grant execute on function public.blight_mul32(bigint, bigint) to service_role;
grant execute on function public.blight_hash(bigint, int, int) to service_role;
grant execute on function public.blight_seed_word(text) to service_role;
grant execute on function public.blight_dist_sq(int, int) to service_role;
grant execute on function public.blight_neighbours(smallint[], int) to service_role;
grant execute on function public.blight_count(smallint[]) to service_role;
grant execute on function public.blight_encode(smallint[]) to service_role;
grant execute on function public.blight_decode(text) to service_role;
grant execute on function public.blight_grow(smallint[], int, bigint, int[]) to service_role;
grant execute on function public.blight_initial(text) to service_role;
grant execute on function public.blight_step(smallint[], text, bigint, int[], int[], int[]) to service_role;
grant execute on function public.blight_place_hearts(smallint[], text) to service_role;
grant execute on function public.blight_tick(bigint, text, jsonb, timestamptz) to service_role;
grant execute on function public.world_tick(timestamptz) to service_role;
grant execute on function public.blight_cleanse(uuid, int, bigint, int, timestamptz, int, int, int, int, jsonb)
  to service_role;
grant execute on function public.blight_status(uuid, timestamptz) to service_role;
