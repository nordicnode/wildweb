import {
  defaultTradeState,
  encodeTradeState,
  encounterSlot,
  HOUR_MS,
  parsePulse,
  tradeTopology,
  type WorldPulse,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createPulseSource, pulseMaxAgeSeconds } from "../src/world";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const START = Date.UTC(2027, 0, 1, 12, 10);

function setup(nowStart = START) {
  let nowMs = nowStart;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  const app = createApp({
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now,
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  return {
    repository,
    get: (path = "/world", headers: Record<string, string> = {}) =>
      app.request(path, { headers }, env),
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

interface WorldBody {
  now: number;
  pulse: WorldPulse;
  nextPulseAt: number;
  trade: {
    hour: number;
    safety: number[];
    supply: number[];
    prosper: number[];
  } | null;
}

describe("GET /world", () => {
  it("serves the current pulse publicly, without auth, cached until the hour ends", async () => {
    const ctx = setup();
    const res = await ctx.get();
    expect(res.status).toBe(200);
    const body = (await res.json()) as WorldBody;
    expect(parsePulse(body.pulse)).toEqual(body.pulse);
    expect(body.pulse.hour).toBe(encounterSlot(START));
    expect(body.now).toBe(START);
    expect(body.nextPulseAt).toBe((encounterSlot(START) + 1) * HOUR_MS);
    // 12:10 -> 50 minutes left in the hour.
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=3000");
  });

  it("writes the hour's pulse when the cron is late, then serves it from the isolate cache", async () => {
    const ctx = setup();
    const first = (await (await ctx.get()).json()) as WorldBody;
    const second = (await (await ctx.get()).json()) as WorldBody;
    expect(second.pulse).toEqual(first.pulse);
    expect(ctx.repository.worldTickCalls).toBe(1);
    expect(ctx.repository.pulses.size).toBe(1);

    ctx.setNow(START + HOUR_MS);
    const next = (await (await ctx.get()).json()) as WorldBody;
    expect(next.pulse.hour).toBe(first.pulse.hour + 1);
    expect(next.pulse.seed).not.toBe(first.pulse.seed);
    expect(ctx.repository.worldTickCalls).toBe(2);
  });

  it("serves the pulse the cron already wrote", async () => {
    const ctx = setup();
    const written = await ctx.repository.worldTick(Date.UTC(2027, 0, 1, 12, 0, 0));
    const body = (await (await ctx.get()).json()) as WorldBody;
    expect(body.pulse).toEqual(written);
  });

  it("answers 503 (not cached) when no pulse can be served for this hour", async () => {
    const ctx = setup();
    await ctx.repository.worldTick(START + 3 * HOUR_MS); // a newer pulse blocks backfill
    const res = await ctx.get();
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "world_unavailable",
    );
  });

  it("allows the extension origin (CORS)", async () => {
    const ctx = setup();
    const res = await ctx.get("/world", { Origin: TEST_EXTENSION_ORIGIN });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(TEST_EXTENSION_ORIGIN);
  });
});

describe("pulse source", () => {
  it("only reads pulses from the stored 48-hour window, never the future", async () => {
    const repository = new MemoryGameRepository();
    const source = createPulseSource();
    const now = START;
    const hour = encounterSlot(now);
    for (const h of [hour - 50, hour - 47, hour - 1]) {
      await repository.worldTick(h * HOUR_MS);
    }
    expect(await source.forHour(repository, hour + 1, now)).toBeNull();
    expect(await source.forHour(repository, hour - 48, now)).toBeNull();
    expect(repository.getPulseCalls).toBe(0);
    expect((await source.forHour(repository, hour - 47, now))?.hour).toBe(hour - 47);
    expect((await source.forHour(repository, hour - 1, now))?.hour).toBe(hour - 1);
    expect(await source.forHour(repository, hour - 2, now)).toBeNull();
    // Cached: a second read does not hit the database.
    await source.forHour(repository, hour - 1, now);
    expect(repository.getPulseCalls).toBe(3);
  });

  it("rejects a pulse whose hour does not match the request", async () => {
    const source = createPulseSource();
    const wrong = {
      worldTick: async () => ({
        hour: 1,
        seed: "a".repeat(32),
        state: {
          v: 1 as const,
          weather: { block: 0, seed: "a".repeat(32), prev: "a".repeat(32) },
          day: { index: 0, seed: "a".repeat(32) },
          activity: { attempts: 0, catches: 0 },
        },
      }),
      getPulse: async () => null,
    };
    expect(await source.current(wrong, START)).toBeNull();
  });

  it("caches until the end of the hour", () => {
    expect(pulseMaxAgeSeconds(Date.UTC(2027, 0, 1, 12, 0, 0))).toBe(3600);
    expect(pulseMaxAgeSeconds(Date.UTC(2027, 0, 1, 12, 59, 59, 500))).toBe(1);
    expect(pulseMaxAgeSeconds(Date.UTC(2027, 0, 1, 12, 59, 59, 999))).toBe(1);
  });

  it("serves the hour's trade state, and null when the newest is more than 3 h old", async () => {
    const ctx = setup();
    const topology = tradeTopology();
    const state = defaultTradeState(topology);
    state.prosper[0] = 200;
    const stored = encodeTradeState(state);
    const hour = encounterSlot(START);
    Object.assign(ctx.repository, {
      tradeStateLatest: async (sinceHour: number) =>
        hour >= sinceHour ? { hour, state: stored } : null,
    });
    const body = (await (await ctx.get()).json()) as WorldBody;
    expect(body.trade).toEqual({ hour, ...state });

    const stale = setup(START + 4 * HOUR_MS);
    Object.assign(stale.repository, {
      tradeStateLatest: async () => ({ hour: encounterSlot(START), state: stored }),
    });
    const staleBody = (await (await stale.get()).json()) as WorldBody;
    expect(staleBody.trade).toBeNull();
  });
});
