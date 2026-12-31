-- Wildweb region bustle pipeline (L1, ADR-0120, docs/design/bustle.md).
--
-- Public web traffic makes the world feel lived in. The daily 00:00 UTC cron
-- fetches Tranco's top-10k CSV and Wikimedia's top-article pageviews; hourly
-- ticks process ~420 Tranco domains each (24 x 420 = 10,080) inside Postgres
-- queue storage, so the Worker stays within its CPU budget. When the day's
-- batch finishes, the Worker computes six region bustle bytes with the shared
-- score formulas (shared/src/world/bustle.ts) and publishes:
--   * bustle_region_days: one row per region per day (bustle byte + flags)
--   * bustle_publications: the fixed-URL compact sites table (domain tier)
--   * bustle_runs: the day's raw fetch, progress and Wikimedia views/Radar data
--   * bustle_domains: classified top-10k domains for the day being processed
--
-- Privacy (ADR-0043): these tables hold only public source data (Tranco,
-- Wikimedia, optional Radar); no player domain, hash, query or browsing data
-- is ever stored or read here. The sites table is a fixed public URL with no
-- query parameters and is looked up on the device. No Workers KV writes.

create table public.bustle_runs (
  day int primary key check (day >= 0),
  tranco_list_id text not null check (char_length(tranco_list_id) between 1 and 64),
  tranco_raw text not null check (octet_length(tranco_raw) between 1 and 262144),
  total int not null default 0 check (total between 0 and 10000),
  processed int not null default 0 check (processed between 0 and 10000),
  views jsonb not null default '{}'::jsonb check (jsonb_typeof(views) = 'object'),
  radar jsonb not null default '{}'::jsonb check (jsonb_typeof(radar) = 'object'),
  status text not null default 'processing' check (status in ('processing', 'done', 'failed')),
  error text,
  fetched_at timestamptz not null,
  updated_at timestamptz not null
);

create table public.bustle_domains (
  day int not null references public.bustle_runs (day) on delete cascade,
  domain text not null check (domain ~ '^[a-z0-9][a-z0-9.-]{0,252}$'),
  rank int not null check (rank between 1 and 1000000),
  biome text check (biome in ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands')),
  tier smallint not null check (tier between 0 and 7),
  primary key (day, domain)
);

create index bustle_domains_biome_idx on public.bustle_domains (day, biome);

create table public.bustle_region_days (
  day int not null check (day >= 0),
  biome text not null check (biome in ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands')),
  views bigint not null default 0 check (views >= 0),
  base_score double precision not null default 0 check (base_score >= 0 and base_score <= 1),
  trend double precision not null default 0 check (trend >= -3 and trend <= 3),
  bustle_byte smallint not null check (bustle_byte between 0 and 255),
  festival boolean not null default false,
  quiet boolean not null default false,
  created_at timestamptz not null,
  primary key (day, biome)
);

create index bustle_region_days_day_idx on public.bustle_region_days (day desc);

create table public.bustle_publications (
  kind text primary key check (kind in ('sites')),
  day int not null check (day >= 0),
  etag text not null check (char_length(etag) between 1 and 80),
  body text not null check (octet_length(body) <= 524288),
  updated_at timestamptz not null
);

alter table public.bustle_runs enable row level security;
alter table public.bustle_domains enable row level security;
alter table public.bustle_region_days enable row level security;
alter table public.bustle_publications enable row level security;

revoke all on table public.bustle_runs, public.bustle_domains, public.bustle_region_days,
  public.bustle_publications
  from public, anon, authenticated;
grant all on table public.bustle_runs, public.bustle_domains, public.bustle_region_days,
  public.bustle_publications
  to service_role;

-- Parses a Tranco top-10k CSV body into at most 10,000 valid (idx, rank, domain)
-- lines. The raw body is stored once; each hourly batch only asks for a slice.
create function public.bustle_lines(p_raw text)
returns table (idx int, rank int, domain text)
language sql
immutable
parallel safe
set search_path = public
as $$
  with raw as (
    select lower(btrim(line, E' \r\t')) as line, row_number() over () as rn
      from regexp_split_to_table(coalesce(p_raw, ''), E'\n') as line
  ), parsed as (
    select rn,
           split_part(line, ',', 1) as rank_text,
           split_part(line, ',', 2) as domain_text
      from raw
  ), valid as (
    select (row_number() over (order by rn))::int as idx,
           rank_text::int as rank,
           domain_text as domain
      from parsed
     where rank_text ~ '^[0-9]{1,7}$'
       and domain_text ~ '^[a-z0-9][a-z0-9.-]{0,252}$'
       and rank_text::int between 1 and 1000000
  )
  select idx, rank, domain from valid where idx <= 10000;
$$;

revoke execute on function public.bustle_lines(text) from public, anon, authenticated;
grant execute on function public.bustle_lines(text) to service_role;

-- Stores the day's raw Tranco CSV plus Wikimedia views / optional Radar trends.
-- Idempotent per day; a re-fetch resets that day's batch progress and domains.
create function public.bustle_store_fetch(
  p_day int,
  p_list_id text,
  p_raw text,
  p_views jsonb,
  p_radar jsonb,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total int;
begin
  if p_day is null or p_day < 0 then
    return jsonb_build_object('outcome', 'invalid', 'reason', 'bad_day');
  end if;
  if p_list_id is null or char_length(p_list_id) < 1 or char_length(p_list_id) > 64 then
    return jsonb_build_object('outcome', 'invalid', 'reason', 'bad_list');
  end if;
  if p_raw is null or octet_length(p_raw) < 1 or octet_length(p_raw) > 262144 then
    return jsonb_build_object('outcome', 'invalid', 'reason', 'bad_raw');
  end if;
  select count(*)::int into v_total from public.bustle_lines(p_raw);
  if v_total = 0 then
    return jsonb_build_object('outcome', 'invalid', 'reason', 'no_lines');
  end if;

  insert into public.bustle_runs (
    day, tranco_list_id, tranco_raw, total, processed, views, radar, status, fetched_at, updated_at
  ) values (
    p_day,
    p_list_id,
    p_raw,
    v_total,
    0,
    coalesce(case when jsonb_typeof(p_views) = 'object' then p_views else '{}'::jsonb end, '{}'::jsonb),
    coalesce(case when jsonb_typeof(p_radar) = 'object' then p_radar else '{}'::jsonb end, '{}'::jsonb),
    'processing',
    p_now,
    p_now
  )
  on conflict (day) do update
    set tranco_list_id = excluded.tranco_list_id,
        tranco_raw = excluded.tranco_raw,
        total = excluded.total,
        processed = 0,
        views = excluded.views,
        radar = excluded.radar,
        status = 'processing',
        error = null,
        fetched_at = excluded.fetched_at,
        updated_at = excluded.updated_at;

  delete from public.bustle_domains where day = p_day;
  delete from public.bustle_region_days where day = p_day;

  return jsonb_build_object('outcome', 'stored', 'day', p_day, 'total', v_total);
end;
$$;

revoke execute on function public.bustle_store_fetch(int, text, text, jsonb, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.bustle_store_fetch(int, text, text, jsonb, jsonb, timestamptz)
  to service_role;

-- Returns the next ~420 raw lines of the oldest unfinished run, or none.
create function public.bustle_next_batch(p_limit int default 420)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.bustle_runs;
  v_limit int := greatest(1, least(1000, coalesce(p_limit, 420)));
  v_rows jsonb;
begin
  select * into v_run
    from public.bustle_runs
   where status = 'processing' and processed < total
   order by day asc
   limit 1
   for update;
  if not found then
    select * into v_run
      from public.bustle_runs
     where status = 'processing' and processed >= total
     order by day asc
     limit 1
     for update;
    if not found then
      return jsonb_build_object('outcome', 'none');
    end if;
    return jsonb_build_object(
      'outcome', 'finalize',
      'day', v_run.day,
      'offset', v_run.processed,
      'total', v_run.total,
      'rows', '[]'::jsonb
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('rank', x.rank, 'domain', x.domain) order by x.idx), '[]'::jsonb)
    into v_rows
    from public.bustle_lines(v_run.tranco_raw) x
   where x.idx > v_run.processed
     and x.idx <= v_run.processed + v_limit;

  return jsonb_build_object(
    'outcome', 'batch',
    'day', v_run.day,
    'offset', v_run.processed,
    'total', v_run.total,
    'rows', v_rows
  );
end;
$$;

revoke execute on function public.bustle_next_batch(int) from public, anon, authenticated;
grant execute on function public.bustle_next_batch(int) to service_role;

-- Stores a classified batch (domain, rank, biome or null, tier 0-7) and advances
-- the day's offset. processed is the number of raw lines attempted, so skipped
-- or sensitive lines still advance the queue.
create function public.bustle_apply_batch(
  p_day int,
  p_offset int,
  p_rows jsonb,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.bustle_runs;
  v_count int := jsonb_array_length(case when jsonb_typeof(p_rows) = 'array' then p_rows else '[]'::jsonb end);
  v_processed int;
begin
  select * into v_run from public.bustle_runs where day = p_day for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_run.status = 'done' then
    return jsonb_build_object(
      'outcome', 'done',
      'day', p_day,
      'processed', v_run.processed,
      'total', v_run.total,
      'done', true
    );
  end if;

  insert into public.bustle_domains (day, domain, rank, biome, tier)
  select p_day,
         lower(x.domain),
         x.rank,
         case when x.biome in ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands')
              then x.biome else null end,
         x.tier
    from jsonb_to_recordset(case when jsonb_typeof(p_rows) = 'array' then p_rows else '[]'::jsonb end)
      as x(rank int, domain text, biome text, tier int)
   where x.domain ~ '^[a-z0-9][a-z0-9.-]{0,252}$'
     and x.rank between 1 and 1000000
     and x.tier between 0 and 7
  on conflict (day, domain) do nothing;

  v_processed := least(v_run.total, greatest(v_run.processed, coalesce(p_offset, v_run.processed) + v_count));
  update public.bustle_runs
     set processed = v_processed,
         updated_at = p_now
   where day = p_day;

  return jsonb_build_object(
    'outcome', 'applied',
    'day', p_day,
    'processed', v_processed,
    'total', v_run.total,
    'done', v_processed >= v_run.total
  );
end;
$$;

revoke execute on function public.bustle_apply_batch(int, int, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.bustle_apply_batch(int, int, jsonb, timestamptz) to service_role;

-- Region base sums S_r = sum(1/rank) over the day's classified domains.
create function public.bustle_region_bases(p_day int)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(biome, base), '{}'::jsonb)
    from (
      select biome, sum(1.0 / rank)::double precision as base
        from public.bustle_domains
       where day = p_day and biome is not null
       group by biome
    ) s;
$$;

revoke execute on function public.bustle_region_bases(int) from public, anon, authenticated;
grant execute on function public.bustle_region_bases(int) to service_role;

-- Today's Wikimedia views/Radar plus the previous days' region rows (history).
create function public.bustle_history(p_day int)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_run public.bustle_runs;
  v_history jsonb;
begin
  select * into v_run from public.bustle_runs where day = p_day;
  select coalesce(jsonb_agg(jsonb_build_object(
           'day', day,
           'biome', biome,
           'views', views,
           'bustle_byte', bustle_byte
         ) order by day asc, biome asc), '[]'::jsonb)
    into v_history
    from public.bustle_region_days
   where day < p_day and day >= p_day - 35;

  return jsonb_build_object(
    'outcome', 'ok',
    'views', coalesce(v_run.views, '{}'::jsonb),
    'radar', coalesce(v_run.radar, '{}'::jsonb),
    'history', v_history
  );
end;
$$;

revoke execute on function public.bustle_history(int) from public, anon, authenticated;
grant execute on function public.bustle_history(int) to service_role;

-- Publishes the day's six region rows and builds the compact fixed-URL sites
-- table from bustle_domains. Prunes old queue rows and history beyond 35 days.
create function public.bustle_publish_day(
  p_day int,
  p_regions jsonb,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.bustle_runs;
  v_sites int;
  v_body text;
  v_etag text;
begin
  select * into v_run from public.bustle_runs where day = p_day for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  delete from public.bustle_region_days where day = p_day;
  insert into public.bustle_region_days (
    day, biome, views, base_score, trend, bustle_byte, festival, quiet, created_at
  )
  select p_day,
         x.biome,
         coalesce((v_run.views ->> x.biome)::bigint, 0),
         least(1.0, greatest(0.0, coalesce(x.base_score, 0))),
         least(3.0, greatest(-3.0, coalesce(x.trend, 0))),
         x.bustle_byte,
         coalesce(x.festival, false),
         coalesce(x.quiet, false),
         p_now
    from jsonb_to_recordset(case when jsonb_typeof(p_regions) = 'array' then p_regions else '[]'::jsonb end)
      as x(biome text, base_score double precision, trend double precision, bustle_byte int, festival boolean, quiet boolean)
   where x.biome in ('swamp', 'bazaar', 'caverns', 'reef', 'jungle', 'highlands')
     and x.bustle_byte between 0 and 255;

  select count(*)::int, coalesce(string_agg(domain || ' ' || tier, E'\n' order by domain), '')
    into v_sites, v_body
    from public.bustle_domains
   where day = p_day;
  if v_body <> '' then
    v_body := v_body || E'\n';
  end if;
  v_etag := '"bustle-' || p_day::text || '-' || left(md5(v_body), 12) || '"';

  insert into public.bustle_publications (kind, day, etag, body, updated_at)
  values ('sites', p_day, v_etag, v_body, p_now)
  on conflict (kind) do update
    set day = excluded.day,
        etag = excluded.etag,
        body = excluded.body,
        updated_at = excluded.updated_at;

  update public.bustle_runs
     set status = 'done',
         error = null,
         updated_at = p_now
   where day = p_day;

  delete from public.bustle_region_days where day < p_day - 35;
  delete from public.bustle_runs where day < p_day - 1;

  return jsonb_build_object(
    'outcome', 'published',
    'day', p_day,
    'etag', v_etag,
    'sites', v_sites,
    'bytes', octet_length(v_body)
  );
end;
$$;

revoke execute on function public.bustle_publish_day(int, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.bustle_publish_day(int, jsonb, timestamptz) to service_role;

-- Latest published region bytes for GET /world.
create function public.bustle_regions()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_day int;
  v_rows jsonb;
begin
  select max(day) into v_day from public.bustle_region_days;
  if v_day is null then
    return jsonb_build_object('outcome', 'none');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'biome', biome,
           'bustle_byte', bustle_byte,
           'festival', festival,
           'quiet', quiet
         ) order by biome), '[]'::jsonb)
    into v_rows
    from public.bustle_region_days
   where day = v_day;
  return jsonb_build_object('outcome', 'ok', 'day', v_day, 'rows', v_rows);
end;
$$;

revoke execute on function public.bustle_regions() from public, anon, authenticated;
grant execute on function public.bustle_regions() to service_role;

-- Latest fixed-URL sites publication for GET /sites.
create function public.bustle_sites()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select jsonb_build_object(
       'outcome', 'ok',
       'day', day,
       'etag', etag,
       'body', body
     )
       from public.bustle_publications
      where kind = 'sites'),
    jsonb_build_object('outcome', 'none')
  );
$$;

revoke execute on function public.bustle_sites() from public, anon, authenticated;
grant execute on function public.bustle_sites() to service_role;
