import type { WorldEventRecord } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  eventCountdownLine,
  eventMarksBetween,
  eventPhaseAt,
  seasonEventLines,
} from "../src/world/event-season";

const START = Date.UTC(2027, 0, 1, 12);
const END = Date.UTC(2027, 0, 1, 15);

function event(overrides: Partial<WorldEventRecord> = {}): WorldEventRecord {
  return {
    id: "test-event",
    kind: "real",
    category: "sky",
    source: "sky",
    startsAt: START,
    endsAt: END,
    biome: null,
    intensity: 2,
    effect: {},
    copyKey: "eclipse",
    ...overrides,
  };
}

describe("event countdown and season tie-in (Backlog B-07, ADR-0330)", () => {
  it("treats the start boundary as active and the end boundary as ended", () => {
    const e = event();
    expect(eventPhaseAt(e, START - 1)).toBe("upcoming");
    expect(eventPhaseAt(e, START)).toBe("active");
    expect(eventPhaseAt(e, END - 1)).toBe("active");
    expect(eventPhaseAt(e, END)).toBe("ended");
    expect(eventPhaseAt(e, END + 1)).toBe("ended");
  });

  it("marks a start and an end in the half-open hour window (from, to]", () => {
    const e = event();
    expect(eventMarksBetween([e], END - 1, END)).toEqual([
      { kind: "event_end", eventId: "test-event", copyKey: "eclipse", title: "Eclipse", at: END },
    ]);
    expect(eventMarksBetween([e], START - 1, START)).toEqual([
      {
        kind: "event_start",
        eventId: "test-event",
        copyKey: "eclipse",
        title: "Eclipse",
        at: START,
      },
    ]);
    // The left edge is exclusive: an event starting exactly at fromMs is not re-marked.
    expect(eventMarksBetween([e], START, START + 1)).toEqual([]);
    // The right edge is inclusive.
    expect(eventMarksBetween([e], START - 1, START)).toHaveLength(1);
    expect(eventMarksBetween([e], START, END + 1).map((m) => m.kind)).toEqual(["event_end"]);
  });

  it("gives a countdown line that changes at the boundaries", () => {
    const e = event();
    expect(eventCountdownLine(e, START - 60_000)).toBeNull();
    expect(eventCountdownLine(e, START)).toBe("Eclipse ends in 3 h.");
    expect(eventCountdownLine(e, END - 60_000)).toBe("Eclipse ends in 1 min.");
    expect(eventCountdownLine(e, END)).toBeNull();
    const announced = event({ effect: { announceHours: 2 } });
    expect(eventCountdownLine(announced, START - 3 * 60 * 60 * 1000)).toBeNull();
    expect(eventCountdownLine(announced, START - 60 * 60 * 1000)).toBe("Eclipse starts in 1 h.");
  });

  it("builds one line per live or announced event for the season track", () => {
    const live = event({ id: "live" });
    const far = event({
      id: "far",
      startsAt: START + 48 * 60 * 60 * 1000,
      endsAt: END + 48 * 60 * 60 * 1000,
    });
    expect(seasonEventLines([far, live], START + 60_000)).toEqual(["Eclipse ends in 3 h."]);
    expect(seasonEventLines([live], END)).toEqual([]);
  });
});
