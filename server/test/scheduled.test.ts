import { CHALLENGE } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { ENCOUNTER_ATTEMPT_RETENTION_MS } from "../src/encounters";
import { createCaptureLogger } from "./../src/logging";
import { RATE_LIMIT_RETENTION_MS } from "../src/rate-limit";
import {
  CRON_SCHEDULES,
  cronTaskFor,
  runDecayTick,
  runScheduled,
  runScheduledTask,
} from "../src/scheduled";
import type { SupabaseRpc } from "../src/supabase-rpc";

describe("scheduled handler", () => {
  it("maps every declared cron trigger to a task", () => {
    expect(cronTaskFor(CRON_SCHEDULES.energy)).toBe("energy");
    expect(cronTaskFor(CRON_SCHEDULES.decay)).toBe("decay");
    expect(cronTaskFor(CRON_SCHEDULES.koRecovery)).toBe("koRecovery");
    expect(cronTaskFor(CRON_SCHEDULES.season)).toBe("season");
    expect(cronTaskFor("1 2 3 4 5")).toBeNull();
  });

  it("logs the tick for the matching cron trigger", () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const task = runScheduled(
      { cron: CRON_SCHEDULES.energy, scheduledTime: 1_800_000_000_000 },
      createCaptureLogger(records),
    );
    expect(task).toBe("energy");
    expect(records).toHaveLength(1);
    expect(records[0]?.event).toBe("cron_tick");
    expect(records[0]?.fields.task).toBe("energy");
  });

  it("runs the decay RPC on the decay tick and logs its counts", async () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const seenNow: number[] = [];
    await runDecayTick(
      {
        decayDens: async (now) => {
          seenNow.push(now);
          return { expiredGuards: 2, densUpdated: 5, densCleared: 1, densPruned: 3 };
        },
      },
      1_800_000_100_000,
      createCaptureLogger(records),
    );
    expect(seenNow).toEqual([1_800_000_100_000]);
    expect(records).toHaveLength(1);
    expect(records[0]?.event).toBe("den_decay");
    expect(records[0]?.fields).toMatchObject({
      expiredGuards: 2,
      densUpdated: 5,
      densCleared: 1,
      densPruned: 3,
    });
  });
});

describe("scheduled database maintenance", () => {
  function fakeRpc(failOn: string | null = null) {
    const calls: Array<{ name: string; body: Record<string, unknown> }> = [];
    const rpc: SupabaseRpc = async <T>(name: string, body: Record<string, unknown>) => {
      calls.push({ name, body });
      if (name === failOn) {
        throw new Error(`Supabase RPC ${name} failed with status 500`);
      }
      if (name === "rate_limit_cleanup") {
        return 7 as T;
      }
      if (name === "encounter_attempts_cleanup") {
        return 3 as T;
      }
      if (name === "battle_cleanup") {
        return 2 as T;
      }
      if (name === "wild_action_cleanup") {
        return 4 as T;
      }
      if (name === "quest_cleanup") {
        return 5 as T;
      }
      return "2026-12-31T00:00:00.123Z" as T;
    };
    return { rpc, calls };
  }

  const ticked: number[] = [];
  const worldTick = async (now: number) => {
    ticked.push(now);
    return null;
  };

  const NOW = Date.parse("2026-12-31T00:00:00.000Z");

  it("pings Supabase with a keep-alive write on the daily tick", async () => {
    const { rpc, calls } = fakeRpc();
    const decayed: number[] = [];
    const decayDens = async (now: number) => {
      decayed.push(now);
      return { expiredGuards: 0, densUpdated: 0, densCleared: 0, densPruned: 0 };
    };
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    await runScheduledTask(
      "season",
      {
        repository: { decayDens, worldTick, ageBlightedGuards: async () => 0 },
        rpc,
      },
      NOW,
      createCaptureLogger(records),
    );
    expect(calls).toEqual([
      { name: "keep_alive", body: { p_source: "worker-cron" } },
      { name: "biome_control_tally", body: { p_now: "2026-12-31T00:00:00.000Z" } },
      { name: "season_apply_tick", body: { p_now: "2026-12-31T00:00:00.000Z" } },
    ]);
    expect(decayed).toEqual([]);
    expect(records.map((r) => r.event)).toEqual([
      "supabase_keep_alive",
      "biome_control_tally",
      "season_tick",
    ]);
  });

  it("runs den decay, rate-limit, encounter and battle cleanup on the hourly tick", async () => {
    const { rpc, calls } = fakeRpc();
    const decayed: number[] = [];
    const decayDens = async (now: number) => {
      decayed.push(now);
      return { expiredGuards: 0, densUpdated: 0, densCleared: 0, densPruned: 0 };
    };
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    await runScheduledTask(
      "decay",
      {
        repository: { decayDens, worldTick, ageBlightedGuards: async () => 0 },
        rpc,
      },
      NOW,
      createCaptureLogger(records),
    );
    expect(decayed).toEqual([NOW]);
    expect(ticked).toContain(NOW);
    expect(records[0]?.event).toBe("world_tick");
    const hour = Math.floor(NOW / 3_600_000);
    expect(calls).toEqual([
      // Trade state for the hour just passed (ADR-0525).
      { name: "trade_tick_read", body: { p_hour: hour - 1, p_since: hour - 4 } },
      { name: "trade_state_write", body: { p_hour: hour, p_state: expect.any(String) } },
      { name: "trade_prune", body: { p_before: hour - 48 } },
      {
        name: "rate_limit_cleanup",
        body: { p_before: new Date(NOW - RATE_LIMIT_RETENTION_MS).toISOString() },
      },
      {
        name: "encounter_attempts_cleanup",
        body: { p_before: new Date(NOW - ENCOUNTER_ATTEMPT_RETENTION_MS).toISOString() },
      },
      {
        name: "battle_cleanup",
        body: { p_before: new Date(NOW - CHALLENGE.battleRetentionMs).toISOString() },
      },
      // Soft-daily-cap counts (ADR-0043): only today's matters; keep yesterday's.
      { name: "wild_action_cleanup", body: { p_before: "2026-12-30" } },
      // Quest counters older than 14 days (ADR-0100).
      {
        name: "quest_cleanup",
        body: { p_before_day: Math.floor(NOW / 86_400_000) - 14 },
      },
      // Activity Log rows older than 14 days (ADR-0156, ADR-0185).
      {
        name: "activity_events_prune",
        body: { p_before: new Date(NOW - 14 * 24 * 60 * 60 * 1000).toISOString() },
      },
      // Trade rows older than 7 days (ADR-0534).
      {
        name: "trades_prune",
        body: { p_before: new Date(NOW - 7 * 24 * 60 * 60 * 1000).toISOString() },
      },
      // Village claim and donation rows older than 48 h (ADR-0537/0538).
      {
        name: "village_cleanup",
        body: { p_before: new Date(NOW - 48 * 60 * 60 * 1000).toISOString() },
      },
    ]);
    expect(records.find((r) => r.event === "wild_action_cleanup")?.fields.deleted).toBe(4);
    expect(records.find((r) => r.event === "quest_cleanup")?.fields.deleted).toBe(5);
    expect(ENCOUNTER_ATTEMPT_RETENTION_MS).toBe(48 * 60 * 60 * 1000);
    expect(records.find((r) => r.event === "rate_limit_cleanup")?.fields.deleted).toBe(7);
    expect(records.find((r) => r.event === "encounter_attempts_cleanup")?.fields.deleted).toBe(3);
    expect(records.find((r) => r.event === "battle_cleanup")?.fields.deleted).toBe(2);
  });

  it("does no database work on the other ticks", async () => {
    const { rpc, calls } = fakeRpc();
    for (const task of ["energy", "koRecovery", null] as const) {
      await runScheduledTask(
        task,
        {
          repository: {
            ageBlightedGuards: async () => 0,
            decayDens: async () => {
              throw new Error("should not run");
            },
            worldTick: async () => {
              throw new Error("should not run");
            },
          },
          rpc,
        },
        NOW,
        createCaptureLogger([]),
      );
    }
    expect(calls).toEqual([]);
  });

  it("logs a failing step and still runs the next one", async () => {
    const { rpc, calls } = fakeRpc();
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    await runScheduledTask(
      "decay",
      {
        repository: {
          ageBlightedGuards: async () => 0,
          decayDens: async () => {
            throw new Error("boom");
          },
          worldTick,
        },
        rpc,
      },
      NOW,
      createCaptureLogger(records),
    );
    expect(calls.map((c) => c.name)).toEqual([
      "trade_tick_read",
      "trade_state_write",
      "trade_prune",
      "rate_limit_cleanup",
      "encounter_attempts_cleanup",
      "battle_cleanup",
      "wild_action_cleanup",
      "quest_cleanup",
      "activity_events_prune",
      "trades_prune",
      "village_cleanup",
    ]);
    expect(records.find((r) => r.event === "cron_step_failed")).toMatchObject({
      level: "error",
      event: "cron_step_failed",
      fields: { step: "den_decay" },
    });
  });

  it("a failing keep-alive is logged, not thrown", async () => {
    const { rpc } = fakeRpc("keep_alive");
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    await expect(
      runScheduledTask(
        "season",
        {
          repository: {
            ageBlightedGuards: async () => 0,
            decayDens: async () => ({
              expiredGuards: 0,
              densUpdated: 0,
              densCleared: 0,
              densPruned: 0,
            }),
            worldTick,
          },
          rpc,
        },
        NOW,
        createCaptureLogger(records),
      ),
    ).resolves.toBeUndefined();
    expect(records[0]?.fields.step).toBe("supabase_keep_alive");
  });
});

describe("world tick on the hourly cron", () => {
  it("writes the pulse first, through the existing hourly trigger (no new cron)", async () => {
    expect(Object.keys(CRON_SCHEDULES)).toHaveLength(4);
    const order: string[] = [];
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const rpc: SupabaseRpc = async <T>(name: string) => {
      order.push(name);
      return 0 as T;
    };
    await runScheduledTask(
      cronTaskFor(CRON_SCHEDULES.decay),
      {
        repository: {
          worldTick: async (now) => {
            order.push(`world_tick@${now}`);
            return {
              hour: Math.floor(now / 3_600_000),
              seed: "a".repeat(32),
              state: {
                v: 1,
                weather: { block: 1, seed: "a".repeat(32), prev: "a".repeat(32) },
                day: { index: 1, seed: "a".repeat(32) },
                activity: { attempts: 0, catches: 0 },
              },
            };
          },
          ageBlightedGuards: async () => 0,
          decayDens: async () => {
            order.push("decay");
            return { expiredGuards: 0, densUpdated: 0, densCleared: 0, densPruned: 0 };
          },
        },
        rpc,
      },
      3_600_000 * 500_000,
      createCaptureLogger(records),
    );
    expect(order[0]).toBe(`world_tick@${3_600_000 * 500_000}`);
    expect(order).toContain("decay");
    expect(records[0]).toMatchObject({
      event: "world_tick",
      fields: { hour: 500_000, written: true },
    });
  });

  it("a failing world tick is logged and the rest of the hourly work still runs", async () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    let decayed = false;
    await runScheduledTask(
      "decay",
      {
        repository: {
          worldTick: async () => {
            throw new Error("db down");
          },
          ageBlightedGuards: async () => 0,
          decayDens: async () => {
            decayed = true;
            return { expiredGuards: 0, densUpdated: 0, densCleared: 0, densPruned: 0 };
          },
        },
        rpc: async <T>() => 0 as T,
      },
      0,
      createCaptureLogger(records),
    );
    expect(decayed).toBe(true);
    expect(records[0]).toMatchObject({ event: "cron_step_failed", fields: { step: "world_tick" } });
  });
});
