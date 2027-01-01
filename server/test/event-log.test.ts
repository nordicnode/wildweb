import type { WorldEventRecord, WorldPulse } from "@wildweb/shared";
import { parseWorldEventRecord } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { noteEventStarts } from "../src/event-log";
import { MemoryGameRepository } from "./helpers";

const NOW = Date.UTC(2027, 7, 13, 12);
const HOUR = 3_600_000;
const SEED = "b".repeat(32);

function starfall(overrides: Partial<WorldEventRecord> = {}): WorldEventRecord {
  const record = parseWorldEventRecord({
    id: "perseids-2027",
    kind: "real",
    category: "starfall",
    source: "imo",
    startsAt: Date.UTC(2027, 7, 13, 0),
    endsAt: Date.UTC(2027, 7, 14, 0),
    biome: "highlands",
    intensity: 2,
    effect: { tag: "starfall", material: "starshard", ambient: "falling-stars", priority: 8 },
    copyKey: "starfall",
    ...overrides,
  });
  if (!record) {
    throw new Error("starfall fixture did not parse");
  }
  return record;
}

function pulse(events: WorldEventRecord[]): WorldPulse {
  const hour = Math.floor(NOW / HOUR);
  return {
    hour,
    seed: SEED,
    state: {
      v: 1,
      weather: { block: Math.floor(hour / 3), seed: SEED, prev: SEED },
      day: { index: Math.floor(hour / 24), seed: SEED },
      activity: { attempts: 0, catches: 0 },
      events,
    },
  };
}

describe("event-start Log line (ADR-0193)", () => {
  it("writes one world row per active package with the plain-words line", async () => {
    const repository = new MemoryGameRepository(() => NOW);
    const written = await noteEventStarts(repository, pulse([starfall()]), NOW);
    expect(written).toBe(1);
    const rows = repository.activityEvents.filter((row) => row.kind === "event_start");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data).toMatchObject({
      eventId: "perseids-2027",
      packageId: "starfall",
      title: "Starfall",
      line: "Starfall is active: Starshards drop in the Highlands. Trade 3 Starshards at the Trader for the Starwatcher title.",
    });
  });

  it("never writes the same event twice", async () => {
    const repository = new MemoryGameRepository(() => NOW);
    await noteEventStarts(repository, pulse([starfall()]), NOW);
    const again = await noteEventStarts(repository, pulse([starfall()]), NOW + 2 * HOUR);
    expect(again).toBe(0);
    expect(repository.activityEvents.filter((row) => row.kind === "event_start")).toHaveLength(1);
  });

  it("ignores events that carry no package and a missing pulse", async () => {
    const repository = new MemoryGameRepository(() => NOW);
    expect(await noteEventStarts(repository, null, NOW)).toBe(0);
    const unpackaged = starfall({
      id: "new-moon-2027",
      category: "sky",
      effect: { tag: "moon-phase", ambient: "lanterns", priority: 4 },
      copyKey: "new-moon",
    });
    expect(await noteEventStarts(repository, pulse([unpackaged]), NOW)).toBe(0);
    expect(repository.activityEvents).toHaveLength(0);
  });
});
