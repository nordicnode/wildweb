import { describe, expect, it } from "vitest";
import {
  ABUNDANCE,
  abundanceLevel,
  abundanceWeights,
  nextAbundance,
  parsePulse,
  parsePulseAbundance,
  rollWorldSpawn,
  SPAWN_TABLES,
  scaleCatchXp,
  stepAbundance,
  type WorldPulse,
} from "../src";

function pulse(abundance?: Record<string, Record<string, number>>): WorldPulse {
  return {
    hour: 500_000,
    seed: "0123456789abcdef0123456789abcdef",
    state: {
      v: 1,
      weather: {
        block: 1,
        seed: "0123456789abcdef0123456789abcdef",
        prev: "0123456789abcdef0123456789abcdef",
      },
      day: { index: 1, seed: "0123456789abcdef0123456789abcdef" },
      activity: { attempts: 0, catches: 0 },
      ...(abundance ? { abundance } : {}),
    },
  };
}

describe("species abundance (ADR-0109)", () => {
  it("stays at the base when nothing is caught", () => {
    expect(nextAbundance(1000, 0, 0)).toBe(1000);
    expect(stepAbundance(undefined, { catches: {}, players: {} })).toEqual({});
  });

  it("drops with catches per effort and recovers by 4% of the gap", () => {
    // 10 players: E = 5, h C / E = 0.15 x 5 / 5 = 0.15 -> 850.
    expect(nextAbundance(1000, 5, 10)).toBe(850);
    // Recovery from 500: +0.04 x 500 = 20.
    expect(nextAbundance(500, 0, 0)).toBe(520);
    // A quiet biome still has E = 5 at least.
    expect(nextAbundance(1000, 1, 0)).toBe(970);
  });

  it("is clamped to 0.1-2.0", () => {
    expect(nextAbundance(150, 500, 10)).toBe(ABUNDANCE.min);
    expect(nextAbundance(2000, 0, 0)).toBeLessThanOrEqual(ABUNDANCE.max);
  });

  it("stores only species off the base and drops them once recovered", () => {
    const hit = stepAbundance(undefined, {
      catches: { swamp: { bognewt: 5 } },
      players: { swamp: 10 },
    });
    expect(hit).toEqual({ swamp: { bognewt: 850 } });
    let table: ReturnType<typeof stepAbundance> | undefined = hit;
    for (let i = 0; i < 400; i++) {
      table = stepAbundance(table, { catches: {}, players: {} });
    }
    expect(table).toEqual({});
  });

  it("names Scarce below 0.3 and Abundant from 1.5", () => {
    expect(abundanceLevel(299)).toBe("scarce");
    expect(abundanceLevel(300)).toBe("normal");
    expect(abundanceLevel(1500)).toBe("abundant");
    expect(scaleCatchXp(25, "scarce")).toBe(12);
    expect(scaleCatchXp(25, "normal")).toBe(25);
  });

  it("validates the pulse member and keeps old pulses readable", () => {
    expect(parsePulseAbundance({ swamp: { bognewt: 850 } })).toEqual({ swamp: { bognewt: 850 } });
    expect(parsePulseAbundance({ swamp: { bognewt: 50 } })).toBeNull();
    expect(parsePulseAbundance({ nowhere: { x: 500 } })).toBeNull();
    expect(parsePulse(pulse())?.state.abundance).toBeUndefined();
    expect(parsePulse(pulse({ swamp: { bognewt: 850 } }))?.state.abundance).toEqual({
      swamp: { bognewt: 850 },
    });
    expect(parsePulse(pulse({ swamp: { bognewt: 5 } }))?.state.abundance).toBeUndefined();
  });

  it("scales spawn weights and tags thinned or plentiful spawns", () => {
    expect(abundanceWeights(pulse({ swamp: { bognewt: 500 } }), "swamp")).toEqual({ bognewt: 0.5 });
    let scarce = 0;
    let plain = 0;
    let rolls = 0;
    for (let i = 0; i < 4000 && rolls < 400; i++) {
      const input = { playerId: `p${i}`, denKey: `wilds:swamp:${i}`, biome: "swamp" as const };
      const a = rollWorldSpawn({ ...input, pulse: pulse({ swamp: { bognewt: 200 } }) });
      const b = rollWorldSpawn({ ...input, pulse: pulse() });
      if (a) rolls++;
      if (a?.speciesId === "bognewt") {
        scarce++;
        expect(a.abundance).toBe("scarce");
      }
      if (b?.speciesId === "bognewt") {
        plain++;
        expect(b.abundance).toBeUndefined();
      }
    }
    expect(rolls).toBeGreaterThan(0);
    // The common swamp creature spawns clearly less when it is Scarce.
    expect(scarce).toBeLessThan(plain);
  });

  it("keeps the worst-case pulse member small (every species off the base in every biome)", () => {
    const worst: Record<string, Record<string, number>> = {};
    for (const [biome, table] of Object.entries(SPAWN_TABLES)) {
      worst[biome] = Object.fromEntries(
        Object.values(table)
          .flat()
          .map((id) => [id, 1234]),
      );
    }
    expect(parsePulseAbundance(worst)).not.toBeNull();
    expect(new TextEncoder().encode(JSON.stringify(worst)).length).toBeLessThan(700);
  });
});
