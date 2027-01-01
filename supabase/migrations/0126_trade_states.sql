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
-- Deploy order: apply 0126 before the Worker that writes the trade state
-- (the hourly step and `trade` in GET /world read these tables).

create table public.trade_states (
  hour bigint primary key,
  state text not null check (octet_length(state) <= 1024 and state ~ '^[0-9a-f]+$'),
  created_at timestamptz not null default now()
);

create table public.trade_tallies (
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

create index trade_states_hour_desc on public.trade_states (hour desc);
create index trade_tallies_hour on public.trade_tallies (hour);

-- Adds one count to a tally row (the forage, escort and road-clear hooks).
-- Safe to call twice for the same unit: callers pass a delta of 1 per event.
create function public.trade_tally_add(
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
create function public.trade_prune(p_before bigint)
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
