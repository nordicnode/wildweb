-- Living villages trade slice S3 (ADR-0534, docs/design/living-villages/trade.md §5.1):
-- the market's per-player counters and the 7-day `trades` prune.
--
-- `market_day` is one small object per profile: the UTC day's sold count
-- against the 12-unit sell cap, and the current 4-hour buy window's units per
-- material against the 20-unit buy limit. No new table, no site, no domain and
-- no player id beyond the profile row itself (ADR-0043).
--
-- Deploy order: apply 0142 (renumbered from 0129, ADR-0583) before the Worker
-- that ships POST /market; apply 0143 (market_trade) after this file.

alter table public.profiles
  add column if not exists market_day jsonb not null default '{}'::jsonb;

-- Guarded so re-applying this migration is a no-op (ADR-0552).
do $$
begin
  alter table public.profiles
    add constraint profiles_market_day_shape check (
      jsonb_typeof(market_day) = 'object' and octet_length(market_day::text) <= 512
    );
exception
  when duplicate_object then null;
end
$$;

-- Drops trade rows older than the retention the hourly cleanup asks for (7
-- days, ADR-0534). Returns how many rows went.
create or replace function public.trades_prune(p_before timestamptz)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted bigint;
begin
  delete from public.trades where created_at < p_before;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.trades_prune(timestamptz) from public, anon, authenticated;
grant execute on function public.trades_prune(timestamptz) to service_role;
