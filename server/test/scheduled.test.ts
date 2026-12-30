import { describe, expect, it } from "vitest";
import { createCaptureLogger } from "./../src/logging";
import { CRON_SCHEDULES, cronTaskFor, runScheduled } from "../src/scheduled";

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
});
