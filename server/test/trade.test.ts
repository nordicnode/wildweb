import {
  defaultTradeState,
  encodeTradeState,
  TRADE_SUPPLY_SLOTS,
  tradeForageScope,
  tradeInputsFromTallies,
  tradeSupplyScope,
  tradeTick,
  tradeTopology,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createCaptureLogger } from "../src/logging";
import type { SupabaseRpc } from "../src/supabase-rpc";
import { runTradeTick, TRADE_RETENTION_HOURS } from "../src/trade";

const NOW = 1_800_000_000_000;
const HOUR = Math.floor(NOW / 3_600_000);

function fakeRpc(read: unknown) {
  const calls: Array<{ name: string; body: Record<string, unknown> }> = [];
  const rpc: SupabaseRpc = async (name, body) => {
    calls.push({ name, body });
    if (name === "trade_tick_read") return read as never;
    if (name === "trade_prune") return 0 as never;
    return undefined as never;
  };
  return { rpc, calls };
}

describe("trade tick step (ADR-0525)", () => {
  it("writes a neutral state for the hour when there is no previous state or tally", async () => {
    const { rpc, calls } = fakeRpc({ state: null, tallies: [] });
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    await runTradeTick(rpc, NOW, createCaptureLogger(records));
    expect(calls.map((c) => c.name)).toEqual([
      "trade_tick_read",
      "trade_state_write",
      "trade_prune",
    ]);
    expect(calls[0]?.body).toEqual({
      p_hour: HOUR - 1,
      p_since: HOUR - 1 - 3,
    });
    const topology = tradeTopology();
    const expected = tradeTick(
      defaultTradeState(topology),
      tradeInputsFromTallies([], topology),
      topology,
    );
    expect(calls[1]?.body).toEqual({ p_hour: HOUR, p_state: encodeTradeState(expected) });
    expect(calls[2]?.body).toEqual({ p_before: HOUR - TRADE_RETENTION_HOURS });
  });

  it("ticks from the stored previous state and the last hour's tallies", async () => {
    const topology = tradeTopology();
    const prev = defaultTradeState(topology);
    prev.supply[0] = 40;
    const { rpc, calls } = fakeRpc({
      state: encodeTradeState(prev),
      tallies: [{ scope: tradeForageScope(0), kind: 1, n: 5 }],
    });
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    await runTradeTick(rpc, NOW, createCaptureLogger(records));
    const written = String(calls[1]?.body.p_state ?? "");
    // Safety eases from 128 toward a clear road (255), so the first byte is 192;
    // a biome's own good is its production, 4 per forage: five forages give 20.
    expect(Number.parseInt(written.slice(0, 2), 16)).toBe(192);
    expect(
      Number.parseInt(written.slice(2 * topology.legCount, 2 * topology.legCount + 2), 16),
    ).toBe(20);
    expect(records.map((r) => r.event)).toContain("trade_tick");
  });

  it("replays the same hour's write byte for byte when the tick runs twice", async () => {
    const topology = tradeTopology();
    const read = { state: encodeTradeState(defaultTradeState(topology)), tallies: [] };
    const first = fakeRpc(read);
    await runTradeTick(first.rpc, NOW, createCaptureLogger([]));
    const second = fakeRpc(read);
    await runTradeTick(second.rpc, NOW, createCaptureLogger([]));
    expect(second.calls[0]?.body).toEqual(first.calls[0]?.body);
    expect(second.calls[1]?.body).toEqual(first.calls[1]?.body);
    expect(second.calls[1]?.body.p_hour).toBe(HOUR);
    expect(String(second.calls[1]?.body.p_state)).toMatch(/^[0-9a-f]+$/);
  });

  it("ignores junk tallies and falls back to neutral on a malformed previous state", async () => {
    const { rpc, calls } = fakeRpc({
      state: "not-hex",
      tallies: [
        { scope: 999, kind: 1, n: 3 },
        { scope: tradeSupplyScope(1, 0), kind: 2, n: 2 },
      ],
    });
    await runTradeTick(rpc, NOW, createCaptureLogger([]));
    const topology = tradeTopology();
    const written = String(calls[1]?.body.p_state ?? "");
    expect(written).toHaveLength((topology.legCount + TRADE_SUPPLY_SLOTS + 24) * 2);
  });
});
