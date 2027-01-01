import { BLIGHT_COLS, type Quest, type WorldPulse, weatherBlock, worldHour } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { mapMarkers } from "../src/map-markers";

const NOW = Date.UTC(2027, 0, 1, 12, 5);
const HOUR = worldHour(NOW);

function pulse(over: Partial<WorldPulse["state"]> = {}): WorldPulse {
  const seed = "a".repeat(32);
  return {
    hour: HOUR,
    seed,
    state: {
      v: 1,
      weather: { block: weatherBlock(HOUR), seed, prev: seed },
      day: { index: Math.floor(HOUR / 24), seed },
      activity: { attempts: 0, catches: 0 },
      ...over,
    },
  };
}

const quest: Quest = {
  id: "d1-0",
  period: "daily",
  periodIndex: 1,
  slot: 0,
  templateId: "catch-biome",
  family: "catch",
  trust: "server",
  metric: "catch:swamp",
  mode: "count",
  goal: 3,
  title: "Catch 3 creatures in the Swamp",
  hint: "Swamp",
  reward: { shells: 10, energy: 1, xp: 20, tp: 0, egg: false, eggSpecies: null },
  param: "swamp",
  rerolled: false,
};

describe("map markers (ADR-0221)", () => {
  it("returns quest pins with real progress from the counters", () => {
    const markers = mapMarkers({
      pulse: pulse(),
      nowMs: NOW,
      quests: [quest],
      counters: { "catch:swamp": 2 },
    });
    expect(markers.quests).toHaveLength(1);
    expect(markers.quests[0]).toMatchObject({ biome: "swamp", progress: 2, goal: 3, done: false });
  });

  it("places a Heart at its cell centre from the pulse", () => {
    const cell = BLIGHT_COLS * 2 + 3;
    const markers = mapMarkers({
      pulse: pulse({
        blight: { grid: "", cells: 0, week: 1, hearts: [{ id: 1, cell, hp: 300, maxHp: 300 }] },
      }),
      nowMs: NOW,
      quests: [],
    });
    expect(markers.hearts).toHaveLength(1);
    expect(markers.hearts[0]).toMatchObject({ id: 1, cell, x: 14, y: 10, hp: 300, broken: false });
  });

  it("is empty without a pulse or quests", () => {
    const markers = mapMarkers({ pulse: null, nowMs: NOW, quests: [] });
    expect(markers).toEqual({ quests: [], events: [], hearts: [] });
  });
});
