import { diffControl, diffPulses, type WorldPulse, weatherAt } from "@wildweb/shared";
import { describe, expect, it } from "vitest";

const SEED = "0123456789abcdef0123456789abcdef";

function pulse(over: Partial<WorldPulse["state"]> = {}, hour = 500_000): WorldPulse {
  return {
    hour,
    seed: SEED,
    state: {
      v: 1,
      weather: { block: 1, seed: SEED, prev: SEED },
      day: { index: 1, seed: SEED },
      activity: { attempts: 0, catches: 0 },
      ...over,
    },
  };
}

describe("pulse diff (Backlog B-11, ADR-0188)", () => {
  it("reports a weather change per biome", () => {
    // A different weather seed rolls new weather in at least one biome.
    let seed = "ffffffffffffffffffffffffffffffff";
    const base = weatherAt(pulse(), "reef").id;
    for (
      let i = 0;
      i < 40 && weatherAt(pulse({ weather: { block: 1, seed, prev: SEED } }), "reef").id === base;
      i++
    ) {
      seed = (i + 1).toString(16).padStart(32, "0");
    }
    const next = pulse({ weather: { block: 1, seed, prev: SEED } });
    const changes = diffPulses(pulse(), next);
    const reef = changes.find((c) => c.kind === "weather" && c.biome === "reef");
    expect(reef?.text).toBe(`The weather in the Reef turned to ${weatherAt(next, "reef").name}.`);
  });

  it("reports a species that became scarce or recovered", () => {
    const thinned = pulse({ abundance: { swamp: { bognewt: 200 } } });
    const base = pulse();
    const down = diffPulses(base, thinned);
    expect(down).toContainEqual({
      kind: "abundance",
      biome: "swamp",
      species: "bognewt",
      text: "Bognewt is scarce in the Swamp.",
    });
    const up = diffPulses(thinned, base);
    expect(
      up.some(
        (c) => c.kind === "abundance" && c.text === "Bognewt is back to normal in the Swamp.",
      ),
    ).toBe(true);
  });

  it("reports a herd arriving and moving on", () => {
    const herd = {
      species: "glowmoth",
      from: "caverns" as const,
      to: "reef" as const,
      until: 1_800_000_000_000,
    };
    const arrived = diffPulses(pulse({ migrations: [] }), pulse({ migrations: [herd] }));
    expect(arrived).toContainEqual({
      kind: "herd",
      biome: "reef",
      species: "glowmoth",
      text: "A herd of Glowmoth is passing into the Reef.",
    });
    const gone = diffPulses(pulse({ migrations: [herd] }), pulse({ migrations: [] }));
    expect(
      gone.some((c) => c.kind === "herd" && c.text === "Glowmoth has moved on from the Caverns."),
    ).toBe(true);
  });

  it("reports the Blight spreading, receding and a broken Heart", () => {
    const grid = "";
    const before = pulse({
      blight: {
        grid,
        cells: 10,
        week: 0,
        hearts: [{ id: 0, cell: 1, hp: 40, maxHp: 40 }],
      },
    });
    const after = pulse({
      blight: {
        grid,
        cells: 13,
        week: 0,
        hearts: [{ id: 0, cell: 1, hp: 0, maxHp: 40 }],
      },
    });
    const changes = diffPulses(before, after);
    expect(
      changes.some((c) => c.kind === "blight" && c.text === "The Blight spread by 3 cells."),
    ).toBe(true);
    expect(changes).toContainEqual({ kind: "blight", text: "A Blight Heart broke." });
    const back = diffPulses(after, before);
    expect(
      back.some((c) => c.kind === "blight" && c.text === "The Blight receded by 3 cells."),
    ).toBe(true);
  });

  it("reports a world event beginning and ending", () => {
    const event = {
      id: "evt-1",
      kind: "real" as const,
      category: "sky" as const,
      source: "sky" as const,
      startsAt: 0,
      endsAt: 1,
      biome: null,
      intensity: 1,
      effect: {},
      copyKey: "starfall",
    };
    const begun = diffPulses(pulse({ events: [] }), pulse({ events: [event] }));
    expect(begun.some((c) => c.kind === "event" && /has begun\.$/.test(c.text))).toBe(true);
    const ended = diffPulses(pulse({ events: [event] }), pulse({ events: [] }));
    expect(ended.some((c) => c.kind === "event" && /has ended\.$/.test(c.text))).toBe(true);
  });

  it("reports biome control changes", () => {
    const changes = diffControl({ swamp: null }, { swamp: "mossborn" });
    expect(changes).toEqual([
      { kind: "control", biome: "swamp", text: "Mossborn now holds the Swamp." },
    ]);
    expect(diffControl({ swamp: "mossborn" }, { swamp: null })).toEqual([
      { kind: "control", biome: "swamp", text: "Nobody holds the Swamp any more." },
    ]);
    expect(diffControl({ swamp: "mossborn" }, { swamp: "mossborn" })).toEqual([]);
  });
});
