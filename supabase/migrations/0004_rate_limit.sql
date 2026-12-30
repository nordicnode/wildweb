-- Wildweb per-account rate limiting and keep-alive heartbeat (ADR-0025).
-- Replaces the Workers KV counter (ADR-0014): KV's free tier allows only
-- 1,000 writes/day, and the limiter wrote KV on every action. The Worker now
-- calls rate_limit_hit() once per authenticated action over PostgREST, using
-- the service role only, like every other RPC (ADR-0016).

-- Fixed-window counters. UNLOGGED: counters are throwaway (a crash simply
-- resets the current minute), and skipping WAL keeps the per-action write
-- cheap on the free plan. Old windows are deleted by rate_limit_cleanup(),
-- which the Worker's hourly cron calls.
create unlogged table public.rate_limit_windows (
  key text not null check (char_length(key) between 1 and 200),
  window_start timestamptz not null,
  hits integer not null default 1 check (hits >= 0),
  primary key (key, window_start)
);

create index rate_limit_windows_window_start_idx on public.rate_limit_windows (window_start);

-- One row, touched by the Worker's daily keep-alive so the free Supabase
-- project always sees activity and is never paused for inactivity.
create table public.heartbeat (
  id smallint primary key default 1 check (id = 1),
  source text not null,
  beat_at timestamptz not null default now()
);

alter table public.rate_limit_windows enable row level security;
alter table public.heartbeat enable row level security;

revoke all on table public.rate_limit_windows, public.heartbeat
  from public, anon, authenticated;
grant all on table public.rate_limit_windows, public.heartbeat
  to service_role;

-- Counts one hit for (key, window) atomically and reports whether it is
-- within the limit. A single INSERT ... ON CONFLICT DO UPDATE takes the row
-- lock, so concurrent hits from different Worker isolates never lose counts.
-- The stored count is capped at limit + 1 so a hammering client cannot grow
-- it without bound; denied hits still return false.
create function public.rate_limit_hit(p_key text, p_window_start timestamptz, p_limit int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hits integer;
begin
  if p_key is null or char_length(p_key) = 0 or char_length(p_key) > 200 then
    raise exception 'rate_limit_hit: invalid key' using errcode = 'invalid_parameter_value';
  end if;
  if p_window_start is null then
    raise exception 'rate_limit_hit: window_start is required' using errcode = 'invalid_parameter_value';
  end if;
  if p_limit is null or p_limit < 1 then
    raise exception 'rate_limit_hit: limit must be at least 1' using errcode = 'invalid_parameter_value';
  end if;

  insert into public.rate_limit_windows as w (key, window_start, hits)
  values (p_key, p_window_start, 1)
  on conflict (key, window_start)
  do update set hits = least(w.hits + 1, p_limit + 1)
  returning w.hits into v_hits;

  return v_hits <= p_limit;
end;
$$;

-- Deletes windows that started before p_before; returns how many went.
create function public.rate_limit_cleanup(p_before timestamptz)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer;
begin
  delete from public.rate_limit_windows where window_start < p_before;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

-- Daily keep-alive: a real write so the project registers activity.
create function public.keep_alive(p_source text)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_beat timestamptz;
begin
  insert into public.heartbeat (id, source, beat_at)
  values (1, left(coalesce(nullif(btrim(p_source), ''), 'worker'), 40), now())
  on conflict (id)
  do update set source = excluded.source, beat_at = excluded.beat_at
  returning beat_at into v_beat;
  return v_beat;
end;
$$;

revoke execute on function public.rate_limit_hit(text, timestamptz, int)
  from public, anon, authenticated;
revoke execute on function public.rate_limit_cleanup(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.keep_alive(text)
  from public, anon, authenticated;

grant execute on function public.rate_limit_hit(text, timestamptz, int) to service_role;
grant execute on function public.rate_limit_cleanup(timestamptz) to service_role;
grant execute on function public.keep_alive(text) to service_role;
