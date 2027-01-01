-- Map scale MS1 (ADR-0132, docs/design/map-scale.md): ranked cells and tiles.
--
-- dens gains its 4x4-tile cell, 31-bit key tie-break, rank score and the
-- per-den map fields the immutable versioned files read. map_cells keeps the
-- aggregate per cell and a version that bumps only when the cell's contents
-- change. map_world / map_close_tile / map_village / map_curated_owners serve
-- the public map files; the Worker caches them in its Cache API. No player,
-- domain or browsing data is stored here beyond the public den keys the
-- snapshot already published (ADR-0043).
--
-- Existing rows get map_bits now; the Worker cron backfills cell positions in
-- batches of 1,000 (positions come from placeDen in shared/) and reconciles
-- map_cells hourly. guard_den, scout_den, challenge_apply and decay_dens keep
-- the map in step. Grants stay service_role only.

create function public.map_hash32(p_text text)
returns bigint
language plpgsql
immutable
parallel safe
as $$
declare
  v_hash bigint := 2166136261;
  v_i int;
  v_char bigint;
begin
  for v_i in 1..char_length(p_text) loop
    v_char := ascii(substr(p_text, v_i, 1));
    v_hash := (v_hash # v_char) & 4294967295;
    v_hash := (v_hash * 16777619) & 4294967295;
  end loop;
  return v_hash;
end;
$$;

create function public.map_bits_for(p_key text)
returns int
language sql
immutable
parallel safe
as $$
  select (public.map_hash32(p_key) & 2147483647)::int;
$$;

create function public.map_key_prefix(p_key text)
returns text
language sql
immutable
parallel safe
as $$
  select lpad(to_hex(public.map_hash32('p1:' || p_key) & 65535), 4, '0')
      || lpad(to_hex(public.map_hash32('p2:' || p_key)), 8, '0');
$$;

create function public.map_settlement_class(p_total int, p_prev int default 0)
returns smallint
language plpgsql
immutable
parallel safe
as $$
declare
  v_up int[] := array[1, 3, 13, 61, 400];
  v_cls int := 0;
  v_c int;
begin
  if p_total is null or p_total <= 0 then
    return 0;
  end if;
  for v_c in 1..4 loop
    if p_total >= v_up[v_c + 1] or (coalesce(p_prev, 0) >= v_c and p_total >= v_up[v_c + 1] * 0.8) then
      v_cls := v_c;
    end if;
  end loop;
  return v_cls::smallint;
end;
$$;

create function public.map_tribe_index(p_tribe text)
returns int
language sql
immutable
parallel safe
as $$
  select case p_tribe
    when 'mossborn' then 0
    when 'emberclaw' then 1
    when 'tidewalkers' then 2
    else null
  end;
$$;

-- ---------------------------------------------------------------------------
-- Columns and the cell table.

alter table public.dens
  add column cell integer,
  add column map_bits integer,
  add column map_score integer not null default 0,
  add column map_active boolean not null default false,
  add column map_tier smallint not null default 0,
  add column map_clan uuid,
  add column map_flags integer not null default 0,
  add column held_since timestamptz;

alter table public.dens
  add constraint dens_cell_range check (cell is null or cell between 0 and 2559),
  add constraint dens_map_tier_range check (map_tier between 0 and 3),
  add constraint dens_map_score_nonneg check (map_score >= 0);

create index dens_map_cell_idx
  on public.dens (cell, map_score desc, map_bits desc, domain)
  where map_active;
create index dens_unpositioned_idx on public.dens (domain) where cell is null;

update public.dens
   set map_bits = public.map_bits_for(domain)
 where map_bits is null;

alter table public.dens alter column map_bits set not null;

update public.dens
   set held_since = coalesce(flipped_at, updated_at)
 where owner_tribe is not null
   and held_since is null;

create function public.dens_map_bits_set()
returns trigger
language plpgsql
as $$
begin
  new.map_bits := public.map_bits_for(new.domain);
  return new;
end;
$$;

create trigger dens_map_bits_set
  before insert or update of domain on public.dens
  for each row execute function public.dens_map_bits_set();

create table public.map_cells (
  cell smallint primary key check (cell between 0 and 2559),
  total int not null default 0 check (total >= 0),
  counts int[] not null default array[0, 0, 0],
  top_clan uuid,
  top_clan_count int not null default 0 check (top_clan_count >= 0),
  class smallint not null default 0 check (class between 0 and 4),
  flags int not null default 0 check (flags >= 0),
  ver bigint not null default 1 check (ver >= 1),
  sig text not null default ''
);

alter table public.map_cells enable row level security;
revoke all on table public.map_cells from public, anon, authenticated;
grant all on table public.map_cells to service_role;

-- ---------------------------------------------------------------------------
-- Ranking helpers.

create function public.map_den_clan(p_domain text, p_now timestamptz)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select cm.clan_id
    from public.den_guards g
    join public.clan_members cm on cm.player_id = g.player_id
   where g.den_domain = p_domain
     and g.posted_at > p_now - interval '72 hours'
   group by cm.clan_id
   order by count(*) desc, cm.clan_id::text asc
   limit 1;
$$;

create function public.map_den_flags(p_domain text, p_cell int, p_now timestamptz)
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_flags int := 0;
  v_week int := floor(extract(epoch from p_now) / 3600 / 168)::int;
begin
  if exists (
    select 1 from public.battles b
     where b.den_domain = p_domain
       and b.created_at > p_now - interval '6 hours'
  ) then
    v_flags := v_flags | 1;
  end if;
  if exists (
    select 1 from public.battles b
     where b.den_domain = p_domain
       and b.flipped
       and b.created_at > p_now - interval '24 hours'
  ) then
    v_flags := v_flags | 2;
  end if;
  if p_cell is not null and exists (
    select 1 from public.blight_hearts h
     where h.cell = p_cell
       and h.week = v_week
  ) then
    v_flags := v_flags | 4;
  end if;
  return v_flags;
end;
$$;

create function public.map_refresh_cell(p_cell int, p_now timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total int := 0;
  v_m int := 0;
  v_e int := 0;
  v_t int := 0;
  v_flags int := 0;
  v_top_clan uuid;
  v_top_count int := 0;
  v_prev int := 0;
  v_class smallint := 0;
  v_sig text;
  v_old_ver bigint;
  v_old_sig text;
  v_new_ver bigint;
begin
  if p_cell is null or p_cell < 0 or p_cell >= 2560 then
    return;
  end if;

  with active as (
    select d.domain,
           (d.owner_tribe is not null and exists (
             select 1 from public.den_guards g
              where g.den_domain = d.domain
                and g.posted_at > p_now - interval '72 hours'
           )) as active,
           public.map_den_clan(d.domain, p_now) as clan,
           public.map_den_flags(d.domain, p_cell, p_now) as flags,
           public.current_den_strength(d.domain, p_now) as strength,
           d.updated_at
      from public.dens d
     where d.cell = p_cell
  ), clans as (
    select a.clan, count(*)::int as n
      from active a
     where a.active and a.clan is not null
     group by a.clan
  ), scored as (
    select a.domain,
           a.active,
           a.clan,
           a.flags,
           a.strength,
           case
             when a.strength >= 15 then 3
             when a.strength >= 9 then 2
             when a.strength >= 4 then 1
             else 0
           end as tier,
           greatest(0, least(72, floor(extract(epoch from (p_now - coalesce(d.held_since, a.updated_at, p_now))) / 3600)::int)) as hours,
           coalesce(c.n, 0) as clan_count
      from active a
      join public.dens d on d.domain = a.domain
      left join clans c on c.clan = a.clan
  )
  update public.dens d
     set map_active = s.active,
         map_clan = case when s.active then s.clan else null end,
         map_flags = case when s.active then s.flags else 0 end,
         map_tier = case when s.active then s.tier else 0 end,
         map_score = case when s.active then
           (case when (s.flags & 4) <> 0 then 1000000 else 0 end) +
           (case when (s.flags & 1) <> 0 then 100000 else 0 end) +
           (case when (s.flags & 2) <> 0 then 50000 else 0 end) +
           (case when s.clan_count >= 3 then 10000 else 0 end) +
           s.tier * 1000 + s.hours
         else 0 end,
         strength = greatest(s.strength, 0),
         held_since = case when s.active then coalesce(d.held_since, d.updated_at, p_now) else null end
    from scored s
   where d.domain = s.domain;

  select count(*)::int,
         count(*) filter (where owner_tribe = 'mossborn')::int,
         count(*) filter (where owner_tribe = 'emberclaw')::int,
         count(*) filter (where owner_tribe = 'tidewalkers')::int,
         coalesce(bit_or(map_flags), 0)::int
    into v_total, v_m, v_e, v_t, v_flags
    from public.dens
   where cell = p_cell
     and map_active;

  select d.map_clan, count(*)::int
    into v_top_clan, v_top_count
    from public.dens d
   where d.cell = p_cell
     and d.map_active
     and d.map_clan is not null
   group by d.map_clan
   order by count(*) desc, d.map_clan::text asc
   limit 1;
  v_top_count := coalesce(v_top_count, 0);

  select coalesce(class, 0) into v_prev from public.map_cells where cell = p_cell;
  v_class := public.map_settlement_class(v_total, v_prev);

  select md5(coalesce(string_agg(
           d.domain || '|' || d.owner_tribe || '|' || d.map_tier || '|' ||
           coalesce(d.map_clan::text, '') || '|' || d.map_flags || '|' ||
           d.map_score || '|' || d.map_bits,
           ',' order by d.domain
         ), ''))
         || '|' || v_total || '|' || v_m || '|' || v_e || '|' || v_t || '|' ||
         coalesce(v_top_clan::text, '') || '|' || v_top_count || '|' ||
         v_class || '|' || v_flags
    into v_sig
    from public.dens d
   where d.cell = p_cell
     and d.map_active;

  select ver, sig into v_old_ver, v_old_sig
    from public.map_cells
   where cell = p_cell
     for update;

  if found and v_old_sig = v_sig then
    return;
  end if;

  v_new_ver := case when v_old_ver is null then 1 else v_old_ver + 1 end;

  insert into public.map_cells (cell, total, counts, top_clan, top_clan_count, class, flags, ver, sig)
  values (p_cell, v_total, array[v_m, v_e, v_t], v_top_clan, v_top_count, v_class, v_flags, v_new_ver, v_sig)
  on conflict (cell) do update
    set total = excluded.total,
        counts = excluded.counts,
        top_clan = excluded.top_clan,
        top_clan_count = excluded.top_clan_count,
        class = excluded.class,
        flags = excluded.flags,
        ver = excluded.ver,
        sig = excluded.sig;
end;
$$;

create function public.map_reconcile(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cell int;
  v_cells int := 0;
begin
  for v_cell in
    select distinct c from (
      select cell as c from public.dens where cell is not null
      union
      select cell::int as c from public.map_cells
    ) s
    order by c
  loop
    perform public.map_refresh_cell(v_cell, p_now);
    v_cells := v_cells + 1;
  end loop;
  return jsonb_build_object('cells', v_cells);
end;
$$;

create function public.map_unpositioned_dens(p_limit int default 1000)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_array(domain, biome) order by domain), '[]'::jsonb)
    from (
      select domain, biome
        from public.dens
       where cell is null
       order by domain
       limit greatest(1, least(1000, coalesce(p_limit, 1000)))
    ) s;
$$;

create function public.map_backfill_dens(p_rows jsonb, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb;
  v_domain text;
  v_cell int;
  v_updated int := 0;
  v_cells int[] := '{}'::int[];
  v_c int;
  v_refreshed int := 0;
begin
  for v_row in select value from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_domain := v_row ->> 'domain';
    v_cell := (v_row ->> 'cell')::int;
    if v_domain is null or v_cell is null or v_cell < 0 or v_cell >= 2560 then
      continue;
    end if;
    update public.dens
       set cell = v_cell
     where domain = v_domain
       and cell is distinct from v_cell;
    get diagnostics v_c = row_count;
    if v_c > 0 then
      v_updated := v_updated + v_c;
      if not (v_cell = any(v_cells)) then
        v_cells := v_cells || v_cell;
      end if;
    end if;
  end loop;

  foreach v_c in array v_cells loop
    perform public.map_refresh_cell(v_c, p_now);
    v_refreshed := v_refreshed + 1;
  end loop;

  return jsonb_build_object('updated', v_updated, 'cells', v_refreshed);
end;
$$;

-- ---------------------------------------------------------------------------
-- Public map files (Worker serves them, Cache API caches them).

create function public.map_world()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with clan_list as (
    select coalesce(array_agg(distinct top_clan order by top_clan), '{}'::uuid[]) as ids
      from public.map_cells
     where top_clan is not null
  ), cells as (
    select coalesce(jsonb_agg(jsonb_build_array(
             m.cell, m.total, m.counts[1], m.counts[2], m.counts[3],
             case when m.top_clan is null then null else array_position(cl.ids, m.top_clan) - 1 end,
             m.top_clan_count, m.class, m.flags
           ) order by m.cell), '[]'::jsonb) as c
      from public.map_cells m
      cross join clan_list cl
     where m.total > 0
  ), tv as (
    select jsonb_agg(coalesce((
             select sum(m.ver)::bigint
               from public.map_cells m
              where (m.cell % 64) / 4 = (t.idx % 16)
                and (m.cell / 64) / 4 = (t.idx / 16)
           ), 0) order by t.idx) as tv
      from generate_series(0, 159) as t(idx)
  )
  select jsonb_build_object(
    'v', 1,
    'clans', to_jsonb((select ids from clan_list)),
    'c', (select c from cells),
    'tv', (select tv from tv)
  );
$$;

create function public.map_close_tile(p_tx int, p_ty int)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_clans uuid[];
  v_cells jsonb := '[]'::jsonb;
  v_ver bigint := 0;
  v_m record;
  v_top jsonb;
  v_roster jsonb;
  v_cell jsonb;
begin
  if p_tx is null or p_ty is null or p_tx < 0 or p_tx >= 16 or p_ty < 0 or p_ty >= 10 then
    return null;
  end if;

  select coalesce(sum(ver), 0) into v_ver
    from public.map_cells
   where (cell % 64) / 4 = p_tx
     and (cell / 64) / 4 = p_ty;
  if v_ver = 0 then
    return null;
  end if;

  select coalesce(array_agg(distinct d.map_clan order by d.map_clan), '{}'::uuid[])
    into v_clans
    from public.dens d
   where d.map_active
     and d.map_clan is not null
     and (d.cell % 64) / 4 = p_tx
     and (d.cell / 64) / 4 = p_ty;

  for v_m in
    select m.*
      from public.map_cells m
     where (m.cell % 64) / 4 = p_tx
       and (m.cell / 64) / 4 = p_ty
       and m.total > 0
     order by m.cell
  loop
    select coalesce(jsonb_agg(jsonb_build_array(
             d.domain,
             public.map_tribe_index(d.owner_tribe),
             d.map_tier,
             case when d.map_clan is null then null else array_position(v_clans, d.map_clan) - 1 end,
             d.map_flags
           ) order by d.map_score desc, d.map_bits desc, d.domain asc), '[]'::jsonb)
      into v_top
      from (
        select d.domain, d.owner_tribe, d.map_tier, d.map_clan, d.map_flags, d.map_score, d.map_bits
          from public.dens d
         where d.cell = v_m.cell
           and d.map_active
         order by d.map_score desc, d.map_bits desc, d.domain asc
         limit 9
      ) d;

    v_roster := null;
    if v_m.total <= 200 then
      select coalesce(jsonb_agg(jsonb_build_array(
               public.map_key_prefix(d.domain),
               public.map_tribe_index(d.owner_tribe),
               d.map_tier
             ) order by d.domain), '[]'::jsonb)
        into v_roster
        from public.dens d
       where d.cell = v_m.cell
         and d.map_active;
    end if;

    v_cell := jsonb_build_array(
      v_m.cell, v_m.total, v_m.counts[1], v_m.counts[2], v_m.counts[3],
      case when v_m.top_clan is null then null else array_position(v_clans, v_m.top_clan) - 1 end,
      v_m.top_clan_count, v_m.class, v_m.flags, v_m.ver, v_top, v_roster
    );
    v_cells := v_cells || jsonb_build_array(v_cell);
  end loop;

  return jsonb_build_object(
    'v', 1,
    'tx', p_tx,
    'ty', p_ty,
    'ver', v_ver,
    'clans', to_jsonb(v_clans),
    'c', v_cells
  );
end;
$$;

create function public.map_village(p_cell int, p_ward int)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_m public.map_cells;
  v_clans uuid[];
  v_dens jsonb;
begin
  if p_cell is null or p_cell < 0 or p_cell >= 2560 or p_ward is null or p_ward <> 0 then
    return null;
  end if;
  select * into v_m from public.map_cells where cell = p_cell;
  if not found or v_m.total = 0 then
    return null;
  end if;

  select coalesce(array_agg(distinct d.map_clan order by d.map_clan), '{}'::uuid[])
    into v_clans
    from public.dens d
   where d.cell = p_cell
     and d.map_active
     and d.map_clan is not null;

  select coalesce(jsonb_agg(jsonb_build_array(
           d.domain,
           public.map_tribe_index(d.owner_tribe),
           d.map_tier,
           case when d.map_clan is null then null else array_position(v_clans, d.map_clan) - 1 end,
           d.map_flags
         ) order by d.map_score desc, d.map_bits desc, d.domain asc), '[]'::jsonb)
    into v_dens
    from (
      select d.domain, d.owner_tribe, d.map_tier, d.map_clan, d.map_flags, d.map_score, d.map_bits
        from public.dens d
       where d.cell = p_cell
         and d.map_active
       order by d.map_score desc, d.map_bits desc, d.domain asc
       limit 48
    ) d;

  return jsonb_build_object(
    'v', 1,
    'cell', p_cell,
    'ward', 0,
    'ver', v_m.ver,
    'total', v_m.total,
    'clans', to_jsonb(v_clans),
    'd', v_dens
  );
end;
$$;

create function public.map_curated_owners(p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'v', 1,
    'd', coalesce(jsonb_agg(jsonb_build_array(
           d.domain,
           public.map_tribe_index(d.owner_tribe),
           case
             when s.strength >= 15 then 3
             when s.strength >= 9 then 2
             when s.strength >= 4 then 1
             else 0
           end
         ) order by d.domain), '[]'::jsonb)
  )
    from public.dens d
    cross join lateral (
      select public.current_den_strength(d.domain, p_now) as strength
    ) s
   where d.domain not like 'wilds:%';
$$;

create function public.player_guarded_dens(p_user_id uuid, p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'domain', t.domain,
    'biome', t.biome,
    'owner_tribe', t.owner_tribe,
    'tier', t.tier
  ) order by t.domain), '[]'::jsonb)
    from (
      select distinct d.domain, d.biome, d.owner_tribe,
             case
               when s.strength >= 15 then 3
               when s.strength >= 9 then 2
               when s.strength >= 4 then 1
               else 0
             end as tier
        from public.den_guards g
        join public.dens d on d.domain = g.den_domain
        cross join lateral (
          select public.current_den_strength(d.domain, p_now) as strength
        ) s
       where g.player_id = p_user_id
         and g.posted_at > p_now - interval '72 hours'
    ) t;
$$;

-- ---------------------------------------------------------------------------
-- Snapshot cap now ranks by map_score, tie-break map_bits (ADR-0132).

create or replace function public.den_snapshot_capped(p_now timestamptz, p_limit int default 1000)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with active as (
    select d.domain,
           d.owner_tribe,
           d.biome,
           d.map_score,
           d.map_bits,
           s.strength,
           case
             when s.strength >= 15 then 3
             when s.strength >= 9 then 2
             when s.strength >= 4 then 1
             else 0
           end as tier
      from public.dens d
      cross join lateral (
        select public.current_den_strength(d.domain, p_now) as strength
      ) s
     where d.owner_tribe is not null
       and exists (
         select 1
           from public.den_guards g
          where g.den_domain = d.domain
            and g.posted_at > p_now - interval '72 hours'
       )
  ), ranked as (
    select domain, owner_tribe, biome, tier,
           row_number() over (order by map_score desc, map_bits desc, domain asc) as rn
      from active
  ), bounded as (
    select greatest(1, least(1000, coalesce(p_limit, 1000))) as lim
  ), picked as (
    select r.domain, r.owner_tribe, r.biome, r.tier, r.rn
      from ranked r
      cross join bounded b
     where r.rn <= b.lim
  ), total as (
    select count(*)::int as n from active
  )
  select jsonb_build_object(
    'total', (select n from total),
    'limit', (select lim from bounded),
    'capped', (select n from total) > (select lim from bounded),
    'dens', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'domain', p.domain,
          'owner_tribe', p.owner_tribe,
          'tier', p.tier,
          'biome', p.biome
        ) order by p.rn
      )
        from picked p
    ), '[]'::jsonb)
  );
$$;

-- ---------------------------------------------------------------------------
-- Den RPCs keep the map in step.

drop function public.guard_den(uuid, uuid, text, text, int, timestamptz);

create function public.guard_den(
  p_user_id uuid,
  p_creature_id uuid,
  p_domain text,
  p_biome text,
  p_cost int,
  p_now timestamptz,
  p_cell int default null,
  p_map_bits int default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_creature public.creatures;
  v_guard public.den_guards;
  v_den public.dens;
  v_energy jsonb;
  v_refresh boolean := false;
  v_strength numeric;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.tribe_id is null then
    return jsonb_build_object('outcome', 'tribe_required');
  end if;

  perform public.expire_den_guards(p_now, p_user_id, null);
  perform public.expire_den_guards(p_now, null, p_domain);

  select * into v_creature from public.creatures where id = p_creature_id for update;
  if not found or v_creature.owner_id <> p_user_id then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  select * into v_den from public.dens where domain = p_domain for update;
  if found
     and v_den.owner_tribe is not null
     and v_den.owner_tribe <> v_profile.tribe_id then
    return jsonb_build_object('outcome', 'enemy_den', 'owner_tribe', v_den.owner_tribe);
  end if;

  if v_creature.status = 'ko'
     and (v_creature.ko_until is null or v_creature.ko_until > p_now) then
    return jsonb_build_object('outcome', 'creature_ko');
  end if;

  if v_creature.status = 'posted' then
    select * into v_guard
      from public.den_guards
     where creature_id = p_creature_id;
    if not found or v_guard.den_domain <> p_domain or v_guard.player_id <> p_user_id then
      return jsonb_build_object('outcome', 'creature_posted');
    end if;
    v_refresh := true;
  elsif (
    select count(*) from public.den_guards where player_id = p_user_id
  ) >= 3 then
    return jsonb_build_object('outcome', 'post_cap');
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  insert into public.dens (domain, biome, owner_tribe, cell, held_since)
  values (p_domain, p_biome, v_profile.tribe_id, p_cell, p_now)
  on conflict (domain) do update
    set owner_tribe = coalesce(public.dens.owner_tribe, excluded.owner_tribe),
        cell = coalesce(public.dens.cell, excluded.cell),
        held_since = case
          when public.dens.owner_tribe is null and excluded.owner_tribe is not null then p_now
          else coalesce(public.dens.held_since, p_now)
        end,
        updated_at = p_now
  returning * into v_den;

  if v_refresh then
    update public.den_guards
       set posted_at = p_now
     where creature_id = p_creature_id
     returning * into v_guard;
  else
    insert into public.den_guards (den_domain, creature_id, player_id, posted_at)
    values (p_domain, p_creature_id, p_user_id, p_now)
    returning * into v_guard;

    update public.creatures
       set status = 'posted', ko_until = null
     where id = p_creature_id;
  end if;

  v_strength := public.current_den_strength(p_domain, p_now);
  update public.dens
     set strength = v_strength, updated_at = p_now
   where domain = p_domain
   returning * into v_den;

  if v_den.cell is not null then
    perform public.map_refresh_cell(v_den.cell, p_now);
  end if;

  select * into v_guard from public.den_guards where creature_id = p_creature_id;

  return jsonb_build_object(
    'outcome', case when v_refresh then 'refreshed' else 'guarded' end,
    'den', to_jsonb(v_den),
    'guard', jsonb_build_object(
      'creature_id', v_guard.creature_id,
      'player_id', v_guard.player_id,
      'den_domain', v_guard.den_domain,
      'species_id', v_creature.species_id,
      'guard_stat', coalesce((v_creature.stats ->> 'guard')::numeric, 0),
      'posted_at', v_guard.posted_at
    ),
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

drop function public.scout_den(uuid, text, text, int, timestamptz, text);

create function public.scout_den(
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
  v_energy jsonb;
  v_den public.dens;
  v_guards jsonb;
  v_egg jsonb := null;
  v_strength numeric;
begin
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  insert into public.dens (domain, biome, cell)
  values (p_domain, p_biome, p_cell)
  on conflict (domain) do update
    set cell = coalesce(public.dens.cell, excluded.cell);

  select * into v_den from public.dens where domain = p_domain for update;

  if p_egg_species_id is not null then
    if (
      select count(*)
        from public.eggs
       where owner_id = p_user_id
         and found_at >= date_trunc('day', p_now)
    ) < 1 then
      insert into public.eggs (owner_id, species_id, domain, found_at)
      values (p_user_id, p_egg_species_id, p_domain, p_now);
      v_egg := jsonb_build_object('species_id', p_egg_species_id);
    end if;
  end if;

  v_strength := public.current_den_strength(p_domain, p_now);
  update public.dens
     set strength = v_strength, updated_at = p_now
   where domain = p_domain
   returning * into v_den;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'creature_id', g.creature_id,
      'player_id', g.player_id,
      'species_id', c.species_id,
      'guard_stat', coalesce((c.stats ->> 'guard')::numeric, 0),
      'posted_at', g.posted_at
    ) order by g.posted_at, g.creature_id
  ), '[]'::jsonb)
    into v_guards
    from public.den_guards g
    join public.creatures c on c.id = g.creature_id
   where g.den_domain = p_domain
     and g.posted_at > p_now - interval '72 hours';

  return jsonb_build_object(
    'outcome', 'scouted',
    'den', to_jsonb(v_den),
    'guards', v_guards,
    'egg', v_egg,
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

create or replace function public.challenge_apply(
  p_user_id uuid,
  p_den_domain text,
  p_creature_ids uuid[],
  p_request_id text,
  p_now timestamptz,
  p_expected_owner text,
  p_expected_guards jsonb,
  p_winner text,
  p_knocked_out uuid[],
  p_seed text,
  p_input jsonb,
  p_cost int,
  p_ko_until timestamptz,
  p_max_attackers int default 3,
  p_cooldown_s int default 600,
  p_min_interval_s int default 5
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing jsonb;
  v_check jsonb;
  v_expected_ids uuid[];
  v_guard_ids uuid[];
  v_actual jsonb;
  v_expected jsonb;
  v_ko uuid[] := coalesce(p_knocked_out, '{}'::uuid[]);
  v_survivors uuid[];
  v_attacker_tribe text;
  v_defender_tribe text;
  v_energy jsonb;
  v_den public.dens;
  v_battle public.battles;
  v_flipped boolean := false;
  v_guards_left boolean := false;
  v_version int;
begin
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  v_existing := public.challenge_existing(p_user_id, p_request_id);
  if v_existing is not null then
    return v_existing;
  end if;

  perform public.expire_den_guards(p_now, p_user_id, null);
  perform public.expire_den_guards(p_now, null, p_den_domain);

  select coalesce(array_agg((g ->> 'creature_id')::uuid), '{}'::uuid[])
    into v_expected_ids
    from jsonb_array_elements(coalesce(p_expected_guards, '[]'::jsonb)) as g;

  perform 1
     from public.creatures
    where id = any(coalesce(p_creature_ids, '{}'::uuid[]) || v_expected_ids)
    order by id
      for update;
  perform 1 from public.dens where domain = p_den_domain for update;

  v_check := public.challenge_check(
    p_user_id, p_den_domain, p_creature_ids, p_now,
    p_max_attackers, p_cooldown_s, p_min_interval_s
  );
  if v_check ->> 'outcome' <> 'ok' then
    return v_check;
  end if;

  v_attacker_tribe := v_check ->> 'attacker_tribe';
  v_defender_tribe := v_check -> 'den' ->> 'owner_tribe';

  select coalesce(jsonb_agg(jsonb_build_object(
           'creature_id', g.value ->> 'creature_id',
           'posted_at', (g.value ->> 'posted_at')::timestamptz
         ) order by g.ordinality), '[]'::jsonb)
    into v_actual
    from jsonb_array_elements(v_check -> 'guards') with ordinality as g(value, ordinality);
  select coalesce(jsonb_agg(jsonb_build_object(
           'creature_id', g.value ->> 'creature_id',
           'posted_at', (g.value ->> 'posted_at')::timestamptz
         ) order by g.ordinality), '[]'::jsonb)
    into v_expected
    from jsonb_array_elements(coalesce(p_expected_guards, '[]'::jsonb)) with ordinality as g(value, ordinality);
  if v_defender_tribe is distinct from p_expected_owner or v_actual <> v_expected then
    return jsonb_build_object('outcome', 'stale');
  end if;

  v_guard_ids := v_expected_ids;
  v_survivors := array(
    select x from unnest(p_creature_ids) as x where not (x = any(v_ko))
  );
  if p_winner is null or p_winner not in ('attacker', 'defender')
     or not (v_ko <@ (p_creature_ids || v_guard_ids))
     or (p_winner = 'attacker' and (not (v_guard_ids <@ v_ko) or cardinality(v_survivors) = 0))
     or (p_winner = 'defender' and (cardinality(v_guard_ids) = 0 or v_guard_ids <@ v_ko))
     or p_seed is null or char_length(p_seed) not between 1 and 128 then
    return jsonb_build_object('outcome', 'invalid_result');
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  delete from public.den_guards
   where den_domain = p_den_domain
     and creature_id = any(v_ko);
  update public.creatures
     set status = 'ko', ko_until = p_ko_until
   where id = any(v_ko);

  if p_winner = 'attacker' then
    select exists (
      select 1
        from public.den_guards g
        join public.profiles p on p.id = g.player_id
       where g.den_domain = p_den_domain
         and g.posted_at > p_now - interval '72 hours'
         and p.tribe_id = v_defender_tribe
    ) into v_guards_left;
    if not v_guards_left then
      v_flipped := true;
      update public.dens
         set owner_tribe = v_attacker_tribe, flipped_at = p_now, held_since = p_now, updated_at = p_now
       where domain = p_den_domain;
    end if;
  end if;

  if v_flipped then
    insert into public.den_guards (den_domain, creature_id, player_id, posted_at)
    select p_den_domain, x, p_user_id, p_now from unnest(v_survivors) as x;
    update public.creatures
       set status = 'posted', ko_until = null
     where id = any(v_survivors);
  else
    update public.creatures
       set status = 'home', ko_until = null
     where id = any(v_survivors);
  end if;

  update public.dens
     set strength = public.current_den_strength(p_den_domain, p_now), updated_at = p_now
   where domain = p_den_domain
   returning * into v_den;

  v_version := case when coalesce((p_input ->> 'v')::int, 1) = 2 then 2 else 1 end;
  insert into public.battles (
    attacker_id, attacker_tribe, defender_tribe, den_domain, winner, flipped,
    request_id, seed, input, knocked_out, created_at, version, data_version
  ) values (
    p_user_id, v_attacker_tribe, v_defender_tribe, p_den_domain, p_winner, v_flipped,
    p_request_id, p_seed, p_input, v_ko, p_now, v_version, p_input ->> 'dataVersion'
  )
  returning * into v_battle;

  if v_den.cell is not null then
    perform public.map_refresh_cell(v_den.cell, p_now);
  end if;

  return jsonb_build_object(
    'outcome', 'resolved',
    'battle', to_jsonb(v_battle),
    'den', to_jsonb(v_den),
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

create or replace function public.decay_dens(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_den_row public.dens;
  v_strength numeric;
  v_expired int;
  v_updated int := 0;
  v_cleared int := 0;
  v_pruned int := 0;
begin
  v_expired := public.expire_den_guards(p_now, null, null);

  for v_den_row in select * from public.dens for update loop
    v_strength := public.current_den_strength(v_den_row.domain, p_now);
    if v_strength <= 0 then
      if v_den_row.owner_tribe is not null then
        v_cleared := v_cleared + 1;
      end if;
      update public.dens
         set strength = 0, owner_tribe = null, held_since = null, updated_at = p_now
       where domain = v_den_row.domain;
    else
      update public.dens
         set strength = v_strength, updated_at = p_now
       where domain = v_den_row.domain;
    end if;
    v_updated := v_updated + 1;
  end loop;

  with pruned as (
      delete from public.dens d
       where d.domain like 'wilds:%'
         and d.owner_tribe is null
         and not exists (
           select 1 from public.den_guards g where g.den_domain = d.domain
         )
      returning 1
    )
  select count(*) into v_pruned from pruned;

  perform public.map_reconcile(p_now);

  return jsonb_build_object(
    'expired_guards', v_expired,
    'dens_updated', v_updated,
    'dens_cleared', v_cleared,
    'dens_pruned', v_pruned
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants: service_role only.

revoke execute on function public.map_hash32(text) from public, anon, authenticated;
revoke execute on function public.map_bits_for(text) from public, anon, authenticated;
revoke execute on function public.map_key_prefix(text) from public, anon, authenticated;
revoke execute on function public.map_settlement_class(int, int) from public, anon, authenticated;
revoke execute on function public.map_tribe_index(text) from public, anon, authenticated;
revoke execute on function public.dens_map_bits_set() from public, anon, authenticated;
revoke execute on function public.map_den_clan(text, timestamptz) from public, anon, authenticated;
revoke execute on function public.map_den_flags(text, int, timestamptz) from public, anon, authenticated;
revoke execute on function public.map_refresh_cell(int, timestamptz) from public, anon, authenticated;
revoke execute on function public.map_reconcile(timestamptz) from public, anon, authenticated;
revoke execute on function public.map_unpositioned_dens(int) from public, anon, authenticated;
revoke execute on function public.map_backfill_dens(jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function public.map_world() from public, anon, authenticated;
revoke execute on function public.map_close_tile(int, int) from public, anon, authenticated;
revoke execute on function public.map_village(int, int) from public, anon, authenticated;
revoke execute on function public.map_curated_owners(timestamptz) from public, anon, authenticated;
revoke execute on function public.player_guarded_dens(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.den_snapshot_capped(timestamptz, int) from public, anon, authenticated;
revoke execute on function public.guard_den(uuid, uuid, text, text, int, timestamptz, int, int) from public, anon, authenticated;
revoke execute on function public.scout_den(uuid, text, text, int, timestamptz, text, int, int) from public, anon, authenticated;
revoke execute on function public.challenge_apply(uuid, text, uuid[], text, timestamptz, text, jsonb, text, uuid[], text, jsonb, int, timestamptz, int, int, int) from public, anon, authenticated;
revoke execute on function public.decay_dens(timestamptz) from public, anon, authenticated;

grant execute on function public.map_hash32(text) to service_role;
grant execute on function public.map_bits_for(text) to service_role;
grant execute on function public.map_key_prefix(text) to service_role;
grant execute on function public.map_settlement_class(int, int) to service_role;
grant execute on function public.map_tribe_index(text) to service_role;
grant execute on function public.dens_map_bits_set() to service_role;
grant execute on function public.map_den_clan(text, timestamptz) to service_role;
grant execute on function public.map_den_flags(text, int, timestamptz) to service_role;
grant execute on function public.map_refresh_cell(int, timestamptz) to service_role;
grant execute on function public.map_reconcile(timestamptz) to service_role;
grant execute on function public.map_unpositioned_dens(int) to service_role;
grant execute on function public.map_backfill_dens(jsonb, timestamptz) to service_role;
grant execute on function public.map_world() to service_role;
grant execute on function public.map_close_tile(int, int) to service_role;
grant execute on function public.map_village(int, int) to service_role;
grant execute on function public.map_curated_owners(timestamptz) to service_role;
grant execute on function public.player_guarded_dens(uuid, timestamptz) to service_role;
grant execute on function public.den_snapshot_capped(timestamptz, int) to service_role;
grant execute on function public.guard_den(uuid, uuid, text, text, int, timestamptz, int, int) to service_role;
grant execute on function public.scout_den(uuid, text, text, int, timestamptz, text, int, int) to service_role;
grant execute on function public.challenge_apply(uuid, text, uuid[], text, timestamptz, text, jsonb, text, uuid[], text, jsonb, int, timestamptz, int, int, int) to service_role;
grant execute on function public.decay_dens(timestamptz) to service_role;
