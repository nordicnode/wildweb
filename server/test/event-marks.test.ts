import { HOUR_MS } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createCaptureLogger } from "../src/logging";
import { recordEventBoundaries } from "../src/world-events";

interface Recorded {
  playerId: string | null;
  kind: string;
  tribe: string | null;
  data: Record<string, unknown>;
  now: number;
}

function repository(sink: Recorded[]) {
  return {
    async activityEventAdd(input: Recorded): Promise<number> {
      sink.push(input);
      return sink.length;
    },
  };
}

describe("event boundary marks (Backlog B-07, ADR-0330)", () => {
  it("records an event_start and an event_end once each, at the boundary instant", async () => {
    const sink: Recorded[] = [];
    const logger = createCaptureLogger([]);
    // A fixed bundled event: the eclipse starts 2027-08-02 09:00 UTC and ends 12:00 UTC.
    const startMs = Date.UTC(2027, 7, 2, 9);
    const endMs = Date.UTC(2027, 7, 2, 12);

    const started = await recordEventBoundaries(repository(sink), startMs, logger);
    expect(started).toBeGreaterThanOrEqual(1);
    const startRow = sink.find((row) => row.kind === "event_start" && row.now === startMs);
    expect(startRow).toMatchObject({ playerId: null, kind: "event_start", tribe: null });
    expect(startRow?.data).toMatchObject({ title: "Eclipse" });

    const ended = await recordEventBoundaries(repository(sink), endMs, logger);
    expect(ended).toBeGreaterThanOrEqual(1);
    const endRow = sink.find((row) => row.kind === "event_end" && row.now === endMs);
    expect(endRow).toMatchObject({ playerId: null, kind: "event_end", tribe: null });

    // The window is (from, to]: the next hourly tick does not record the same boundary again.
    const again: Recorded[] = [];
    await recordEventBoundaries(repository(again), endMs + HOUR_MS, logger);
    expect(again.some((row) => row.now === endMs)).toBe(false);
  });

  it("never fails the cron when the Log write throws", async () => {
    const logger = createCaptureLogger([]);
    const broken = {
      async activityEventAdd(): Promise<number> {
        throw new Error("db down");
      },
    };
    await expect(recordEventBoundaries(broken, Date.UTC(2027, 7, 2, 9), logger)).resolves.toBe(0);
  });
});
