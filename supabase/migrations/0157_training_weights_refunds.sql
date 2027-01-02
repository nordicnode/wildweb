-- Wildweb Training Weights refund (ADR-0703, task #161): past buyers get
-- their Shells back.
--
-- Training Weights left the Trader because its headline progression effect
-- (tpPct 100, "TP gain x2") is parsed but read by no award path; the only
-- live effect was the Wits -10% debuff. Stopping the sale does not remedy
-- the players who already paid 120 Shells for that promise, so this
-- migration credits each successful item:training-weights trade back at
-- trades.price, once per trade row.
--
-- Idempotency: training_weights_refunds is the ledger, keyed by the trade's
-- (user_id, request_id). The insert ... on conflict do nothing feeds the
-- Shells credit, so re-applying this migration, re-running
-- training_weights_refund_apply(), or racing two applies pays each trade
-- exactly once and every later run pays 0.
--
-- No silent loss at a cap: the credit is a direct profiles.shells update,
-- not grant_shells (whose 100-Shell single-grant cap would clip a 120
-- refund), and profiles.shells has no balance cap (check shells >= 0,
-- 0017), so a buyer at any balance receives the full price paid.
--
-- The item and any creature holding it are left untouched: buyers keep
-- Training Weights, they are simply no longer out of pocket for the dead
-- effect. No site domain or URL is stored anywhere here (ADR-0043).
-- Deploy order: apply 0157 after 0049 (trades) and 0017 (profiles.shells);
-- the Worker change that stops the sale ships with it.
-- Idempotent: safe to paste twice (0144-0156 claimed by in-flight branches,
-- 0157 assigned to KAI #338 by HAL in agent-irc seq 904).

create table if not exists public.training_weights_refunds (
  user_id uuid not null references public.profiles (id) on delete cascade,
  request_id text not null check (request_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  shells_refunded int not null check (shells_refunded >= 0),
  refunded_at timestamptz not null default now(),
  primary key (user_id, request_id)
);

alter table public.training_weights_refunds enable row level security;
revoke all on table public.training_weights_refunds from public, anon, authenticated;
grant all on table public.training_weights_refunds to service_role;

-- Credits every not-yet-refunded successful Training Weights purchase and
-- returns the total Shells credited by this call (0 when there is nothing
-- left to refund). Only trades the Trader actually completed count: a
-- refused or failed outcome never took Shells, so it never earns a refund.
create or replace function public.training_weights_refund_apply()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total int;
begin
  with inserted as (
    insert into public.training_weights_refunds (user_id, request_id, shells_refunded)
    select t.user_id, t.request_id, t.price
      from public.trades t
     where t.sku = 'item:training-weights'
       and t.outcome ->> 'outcome' = 'purchased'
    on conflict (user_id, request_id) do nothing
    returning user_id, shells_refunded
  ),
  credited as (
    update public.profiles p
       set shells = p.shells + agg.amount
      from (
        select user_id, sum(shells_refunded)::int as amount
          from inserted
         group by user_id
      ) agg
     where p.id = agg.user_id
    returning agg.amount
  )
  select coalesce(sum(amount), 0)::int into v_total from credited;
  return v_total;
end;
$$;

revoke execute on function public.training_weights_refund_apply()
  from public, anon, authenticated;
grant execute on function public.training_weights_refund_apply()
  to service_role;

-- Pay the refunds now; a re-apply finds every trade already in the ledger
-- and credits 0.
select public.training_weights_refund_apply();
