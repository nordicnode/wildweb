// Living villages, trade slice S2 (ADR-0525): the hourly Worker step that
// ticks the trade state. It reads the newest state (up to 3 h old, else
// neutral) and last hour's tallies, ticks, writes the row and prunes old ones.

import {
  defaultTradeState,
  encodeTradeState,
  parseTradeState,
  TRADE_STATE_MAX_AGE_HOURS,
  type TradeTally,
  tradeInputsFromTallies,
  tradeTick,
  tradeTopology,
} from "@wildweb/shared";
import type { Logger } from "./logging";
import type { SupabaseRpc } from "./supabase-rpc";

export const TRADE_HOUR_MS = 3_600_000;
/** Retention the tick keeps: 48 h of rows for the reader's 3 h window. */
export const TRADE_RETENTION_HOURS = 48;

export interface TradeTickRead {
  state?: string | null;
  tallies?: TradeTally[];
}

export async function runTradeTick(rpc: SupabaseRpc, nowMs: number, logger: Logger): Promise<void> {
  const hour = Math.floor(nowMs / TRADE_HOUR_MS);
  const sampleHour = hour - 1;
  const read = await rpc<TradeTickRead>("trade_tick_read", {
    p_hour: sampleHour,
    p_since: sampleHour - TRADE_STATE_MAX_AGE_HOURS,
  });
  const topology = tradeTopology();
  const prev = parseTradeState(read?.state ?? null, topology) ?? defaultTradeState(topology);
  const inputs = tradeInputsFromTallies(read?.tallies ?? [], topology);
  const next = tradeTick(prev, inputs, topology);
  await rpc<void>("trade_state_write", { p_hour: hour, p_state: encodeTradeState(next) });
  const pruned = await rpc<number>("trade_prune", { p_before: hour - TRADE_RETENTION_HOURS });
  logger.info("trade_tick", { hour, pruned: Number(pruned) || 0 });
}
