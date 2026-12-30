import { describe, expect, it } from "vitest";
import { createCaptureLogger } from "./../src/logging";
import { CRON_SCHEDULES, cronTaskFor, runDecayTick, runScheduled } from "../src/scheduled";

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
          return { expiredGuards: 2, densUpdated: 5, densCleared: 1 };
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
    });
  });
});
