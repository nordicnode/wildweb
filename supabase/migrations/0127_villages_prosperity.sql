-- Wildweb living villages C7: village prosperity (ADR-0530, ADR-0531,
-- docs/design/living-villages.md decisions 10 and 11, villages.md §6.1).
--
-- One small row per chartered village (`villages`), updated once an hour inside
-- the existing world tick (village_tick, called from world_tick). Nothing is
-- written per player action: the hour's players are counted from the action
-- logs the game already keeps (catches, forages, guards), so there is no new
-- write path and no KV. Rows are created lazily, only for chartered keys (a
-- plain site key; a `wilds:` hashed key is never stored, ADR-0043) and a row
-- that has decayed to nothing is deleted again, so the table stays tiny (the
-- Charter is about 7k sites, and only played villages hold rows).
--
-- Prosperity (0..1000) each hour:
--   P' = clamp(P + round(40 * ln(1 + players)) + donations
--              - ceil(P / 48) - 30 * [blighted in biome >= 4]
--              - 60 * [the village's own cell is Blighted], 0, 1000)
-- `ceil(P / 48)` is a 33 h half-life (48 * ln 2 = 33.27 h): a village needs
-- steady play to stay golden. `donations` is `villages.pending_d`, which the
-- donation RPC (villages V6) will add to and this tick consumes; until then it
-- stays 0. The Blight terms read the fresh pulse's Blight grid: four or more
-- Blighted cells in the village's biome cost 30 an hour, and the village's own
-- cell being Blighted (it is besieged) costs 60 more. A village with no den row
-- has no map cell and takes neither penalty.
--
-- Growth stages (0..3) rise at prosperity 250 / 500 / 800 and fall only below
-- 80% of the stage's threshold (200 / 400 / 640), so a village does not flicker
-- across a line. The stage stored on the row is the published stage; a tick
-- that changes it records `changed_hour` so the pulse can publish the change.
--
-- Deploy order: apply 0127 before 0128 before the Worker that ships the shared
-- pulse parse (ADR-0531). No data is moved.

create table public.villages (
  key text primary key check (
    char_length(key) between 1 and 200 and key !~ '^wilds:'
  ),
  prosperity smallint not null default 0 check (prosperity between 0 and 1000),
  fort smallint not null default 0 check (fort between 0 and 5),
  stage smallint not null default 0 check (stage between 0 and 3),
  -- Donations credited by the next tick (villages V6 /village/donate).
  pending_d int not null default 0 check (pending_d >= 0),
  -- UTC hour index (hours since the epoch) the row was last updated.
  updated_hour int not null,
  -- UTC hour index the published stage (or fort) last changed.
  changed_hour int not null default 0
);

alter table public.villages enable row level security;

revoke all on table public.villages from public, anon, authenticated;
grant all on table public.villages to service_role;

-- The next growth stage: up at 250 / 500 / 800, down only below 80% of the
-- stage's threshold (200 / 400 / 640). Pure, pinned by PGlite tests.
create function public.village_stage_next(p_prosperity int, p_stage int)
returns smallint
language plpgsql
immutable
set search_path = public
as $$
declare
  v_p int := coalesce(p_prosperity, 0);
  v_stage int := least(greatest(coalesce(p_stage, 0), 0), 3);
  v_floor int[] := array[0, 200, 400, 640];
begin
  if v_p >= 800 then
    v_stage := 3;
  elsif v_p >= 500 then
    v_stage := greatest(v_stage, 2);
  elsif v_p >= 250 then
    v_stage := greatest(v_stage, 1);
  end if;
  while v_stage > 0 and v_p < v_floor[v_stage + 1] loop
    v_stage := v_stage - 1;
  end loop;
  return v_stage::smallint;
end;
$$;

-- One hour of prosperity: the formula in the header, clamped to 0..1000.
create function public.village_prosperity_next(
  p_prosperity int,
  p_players int,
  p_donations int,
  p_blight_cells int,
  p_besieged boolean
)
returns int
language sql
immutable
set search_path = public
as $$
  select (least(1000, greatest(0,
    coalesce(p_prosperity, 0)
    + round(40 * ln(greatest(coalesce(p_players, 0), 0)::numeric + 1))
    + greatest(coalesce(p_donations, 0), 0)
    - ceil(greatest(coalesce(p_prosperity, 0), 0)::numeric / 48)
    - case when coalesce(p_blight_cells, 0) >= 4 then 30 else 0 end
    - case when coalesce(p_besieged, false) then 60 else 0 end
  )))::int;
$$;

-- Distinct players who acted at each chartered key inside [p_from, p_to),
-- counted from the action logs the game already keeps (decision 10: nothing
-- is written per player action):
--   forage    material_forages (owner_id, den_key, foraged_at)
--   guard     den_guards (player_id, den_domain, posted_at)
--   scout     eggs (owner_id, domain, found_at)
--   challenge battles (attacker_id, den_domain, created_at)
-- A catch cannot be attributed to a village: since ADR-0043 encounter_attempts
-- keeps only a biome and a 16-bit bucket, never a site key. Cleanse points are
-- per Blight cell and trades and quest claims carry no key either, so those
-- four actions never count (the Blight itself still bites through the grid
-- terms in village_tick). Wild keys (`wilds:`) are never counted: only
-- chartered sites have prosperity (decision 2).
create function public.village_actor_counts(p_from timestamptz, p_to timestamptz)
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
     and a.key !~ '^wilds:'
   group by a.key;
$$;

-- The hour's prosperity step, run inside world_tick() with the hour boundary
-- and the fresh pulse's Blight object. Updates every stored village (decay and
-- the Blight terms with no play), inserts the villages played this hour, and
-- answers the stage changes to publish:
-- `[[village_id, stage, fort], ...]`, at most 64 entries so the pulse stays
-- small. `village_id` is the site-free token `substr(sha256('wildweb:village:v1:'
-- || key), 1, 16)` — the same `villageId(denKey)` the client derives from a den
-- key (ADR-0522) — so the public, unauthenticated pulse never carries a site
-- key or a domain (ADR-0043, ADR-0530).
create function public.village_tick(p_hour timestamptz, p_blight jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hour_index int := floor(extract(epoch from p_hour) / 3600)::int;
  v_grid text := p_blight ->> 'grid';
  -- Blighted land cells per biome in this hour's grid.
  v_biomes jsonb := '{}'::jsonb;
  v_changed jsonb;
begin
  if v_grid is not null then
    select coalesce(jsonb_object_agg(t.b, t.n), '{}'::jsonb)
      into v_biomes
      from (
        select (array['swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands'])[c.biome + 1]
                 as b,
               count(*)::int as n
          from public.blight_cells c
         where (get_byte(decode(v_grid, 'base64'), c.land_index / 8)
                & (1 << (c.land_index % 8))) <> 0
         group by c.biome
      ) t;
  end if;

  with acts as (
    select a.key, a.players
      from public.village_actor_counts(p_hour - interval '1 hour', p_hour) a
  ),
  keys as (
    select key from public.villages
    union
    select key from acts
  ),
  den as (
    select d.domain as key,
           d.biome,
           exists (
             select 1
               from public.blight_cells c
              where c.cell = d.cell
                and (get_byte(decode(v_grid, 'base64'), c.land_index / 8)
                     & (1 << (c.land_index % 8))) <> 0
           ) as besieged
      from public.dens d
     where d.cell is not null
       and v_grid is not null
       and d.domain in (select key from keys)
  ),
  calc as (
    select k.key,
           coalesce(v.prosperity, 0) as prosperity,
           coalesce(v.fort, 0) as fort,
           coalesce(v.stage, 0) as stage,
           coalesce(v.changed_hour, 0) as changed_hour,
           coalesce(a.players, 0) as players,
           coalesce(v.pending_d, 0) as donations,
           coalesce((v_biomes ->> d.biome)::int, 0) as blight_cells,
           coalesce(d.besieged, false) as besieged
      from keys k
      left join public.villages v on v.key = k.key
      left join acts a on a.key = k.key
      left join den d on d.key = k.key
  ),
  stepped as (
    select c.*,
           public.village_prosperity_next(
             c.prosperity, c.players, c.donations, c.blight_cells, c.besieged
           ) as next_p
      from calc c
  ),
  staged as (
    select s.*,
           public.village_stage_next(s.next_p, s.stage)::int as next_stage
      from stepped s
  ),
  saved as (
    insert into public.villages (
      key, prosperity, fort, stage, pending_d, updated_hour, changed_hour
    )
    select st.key,
           st.next_p::smallint,
           st.fort::smallint,
           st.next_stage::smallint,
           0,
           v_hour_index,
           case when st.next_stage <> st.stage then v_hour_index else st.changed_hour end
      from staged st
    on conflict (key) do update
      set prosperity = excluded.prosperity,
          fort = excluded.fort,
          stage = excluded.stage,
          pending_d = 0,
          updated_hour = excluded.updated_hour,
          changed_hour = excluded.changed_hour
    returning key, stage, fort, changed_hour
  )
  select coalesce(
           jsonb_agg(
             jsonb_build_array(x.village_id, x.stage, x.fort) order by x.village_id
           ),
           '[]'::jsonb
         )
    into v_changed
    from (
      select substr(
               encode(extensions.digest('wildweb:village:v1:' || s.key, 'sha256'), 'hex'),
               1,
               16
             ) as village_id,
             s.stage,
             s.fort
        from saved s
       where s.changed_hour = v_hour_index
       order by s.key
       limit 64
    ) x;

  -- A village that has faded to nothing and was not played this hour is gone
  -- (its walls and stage are 0 too): the table only keeps live villages.
  delete from public.villages v
   where v.prosperity = 0
     and v.fort = 0
     and v.stage = 0
     and v.pending_d = 0
     and v.key not in (
       select a.key from public.village_actor_counts(p_hour - interval '1 hour', p_hour) a
     );

  return v_changed;
end;
$$;

revoke execute on function public.village_stage_next(int, int)
  from public, anon, authenticated;
revoke execute on function public.village_prosperity_next(int, int, int, int, boolean)
  from public, anon, authenticated;
revoke execute on function public.village_actor_counts(timestamptz, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.village_tick(timestamptz, jsonb)
  from public, anon, authenticated;

grant execute on function public.village_stage_next(int, int) to service_role;
grant execute on function public.village_prosperity_next(int, int, int, int, boolean)
  to service_role;
grant execute on function public.village_actor_counts(timestamptz, timestamptz)
  to service_role;
grant execute on function public.village_tick(timestamptz, jsonb) to service_role;
