-- Living villages trade slice S2 (ADR-0525, docs/design/living-villages/trade.md §4):
-- the hourly trade state and the per-hour tallies the Worker sums into it.
--
-- One row per UTC hour: `state` is the encoded TradeState (safety per leg,
-- supply per biome and family, prosperity per hub) as hex, at most 1 KB so a
-- bad write cannot bloat the table. `trade_tallies` holds the counts the next
-- tick reads (forages per family, deliveries, escorts, road clears) by scope
-- and kind — never a den key, a domain or a player, so nothing about a visit
-- is stored (ADR-0043).
--
-- Deploy order: apply 0144 (renumbered from 0126, ADR-0583) before the Worker that writes the trade state
-- (the hourly step and `trade` in GET /world read these tables).

create table if not exists public.trade_states (
  hour bigint primary key,
  state text not null check (octet_length(state) <= 1024 and state ~ '^[0-9a-f]+$'),
  created_at timestamptz not null default now()
);

create table if not exists public.trade_tallies (
  hour bigint not null,
  scope smallint not null,
  kind smallint not null,
  n int not null default 0 check (n >= 0),
  primary key (hour, scope, kind)
);

alter table public.trade_states enable row level security;
alter table public.trade_tallies enable row level security;

revoke all on table public.trade_states from public, anon, authenticated;
revoke all on table public.trade_tallies from public, anon, authenticated;
grant all on table public.trade_states to service_role;
grant all on table public.trade_tallies to service_role;

create index if not exists trade_states_hour_desc on public.trade_states (hour desc);
create index if not exists trade_tallies_hour on public.trade_tallies (hour);

-- Adds one count to a tally row (the forage, escort and road-clear hooks).
-- Safe to call twice for the same unit: callers pass a delta of 1 per event.
create or replace function public.trade_tally_add(
  p_hour bigint,
  p_scope smallint,
  p_kind smallint,
  p_n int default 1
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.trade_tallies (hour, scope, kind, n)
  values (p_hour, p_scope, p_kind, greatest(0, p_n))
  on conflict (hour, scope, kind)
  do update set n = public.trade_tallies.n + greatest(0, excluded.n);
$$;

revoke all on function public.trade_tally_add(bigint, smallint, smallint, int) from public, anon, authenticated;
grant execute on function public.trade_tally_add(bigint, smallint, smallint, int) to service_role;

-- Drops trade rows older than the retention the tick keeps (48 h), called by
-- the existing hourly cleanup step. Returns how many rows went.
create or replace function public.trade_prune(p_before bigint)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_states bigint;
  v_tallies bigint;
begin
  delete from public.trade_states where hour < p_before;
  get diagnostics v_states = row_count;
  delete from public.trade_tallies where hour < p_before;
  get diagnostics v_tallies = row_count;
  return v_states + v_tallies;
end;
$$;

revoke all on function public.trade_prune(bigint) from public, anon, authenticated;
grant execute on function public.trade_prune(bigint) to service_role;

-- The hourly tick's one read: the newest state at or above `p_since` (a gap in
-- ticks eases from a state up to 3 h old, then from neutral) and the tallies
-- counted during `p_hour`.
create or replace function public.trade_tick_read(p_hour bigint, p_since bigint)
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  select jsonb_build_object(
    'state', (
      select state from public.trade_states
      where hour <= p_hour and hour >= p_since
      order by hour desc
      limit 1
    ),
    'tallies', coalesce((
      select jsonb_agg(jsonb_build_object('scope', scope, 'kind', kind, 'n', n))
      from public.trade_tallies
      where hour = p_hour
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.trade_tick_read(bigint, bigint) from public, anon, authenticated;
grant execute on function public.trade_tick_read(bigint, bigint) to service_role;

-- Writes one hour's state, replacing an earlier write for the same hour so a
-- retried tick is idempotent.
create or replace function public.trade_state_write(p_hour bigint, p_state text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.trade_states (hour, state)
  values (p_hour, p_state)
  on conflict (hour) do update set state = excluded.state, created_at = now();
$$;

revoke all on function public.trade_state_write(bigint, text) from public, anon, authenticated;
grant execute on function public.trade_state_write(bigint, text) to service_role;

-- The newest state within the reader's window: `GET /world` serves this with
-- the pulse, and falls back to neutral when nothing is recent enough.
create or replace function public.trade_state_latest(p_since bigint)
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  select jsonb_build_object('hour', hour, 'state', state)
  from public.trade_states
  where hour >= p_since
  order by hour desc
  limit 1;
$$;

revoke all on function public.trade_state_latest(bigint) from public, anon, authenticated;
grant execute on function public.trade_state_latest(bigint) to service_role;
