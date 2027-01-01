import { describe, expect, it } from "vitest";
import { BIOMES } from "../src/constants";
import { validateGenome } from "../src/creature-genome";
import { getBase } from "../src/creature-parts";
import { DOMAIN_BIOMES } from "../src/domains";
import {
  CATCH_CHANCE,
  ENCOUNTER,
  FIRST_WILD,
  firstWildReady,
  firstWildTableSpawn,
  SPAWN_TABLES,
} from "../src/encounter";
import type { BiomeId } from "../src/types";
import {
  BLIGHT_CELL_COUNT,
  encodeBlightGrid,
  isDenBlighted,
  rollWorldSpawn,
  type WorldPulse,
  weatherBlock,
  worldHour,
} from "../src/world";

// Guaranteed first wild creature (onboarding v2 O3, ADR-0127).

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];
const HOUR = worldHour(Date.UTC(2027, 0, 1, 12, 30));
const PLAYER = "11111111-1111-4111-8111-111111111111";

function hex(i: number): string {
  let out = "";
  let x = (i + 1) * 2654435761;
  for (let k = 0; k < 4; k++) {
    x = Math.imul(x ^ (x >>> 13), 0x5bd1e995) >>> 0;
    out += x.toString(16).padStart(8, "0");
  }
  return out;
}

function pulse(hour: number, options: { blightAll?: boolean } = {}): WorldPulse {
  const seed = hex(hour);
  return {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: weatherBlock(hour), seed, prev: hex(hour + 7) },
      day: { index: Math.floor(hour / 24), seed },
      activity: { attempts: 0, catches: 0 },
      ...(options.blightAll
        ? {
            blight: {
              grid: encodeBlightGrid(new Uint8Array(BLIGHT_CELL_COUNT).fill(1)),
              cells: BLIGHT_CELL_COUNT,
              week: 0,
              hearts: [],
            },
          }
        : {}),
    },
  };
}

const KEYS = Array.from({ length: 400 }, (_, i) => `site${i}.example.com`);

describe("firstWildReady", () => {
  it("is owed only after hatching and before the first wild catch", () => {
    expect(firstWildReady({ hatchedAt: "2027-01-01T00:00:00Z", firstCatchAt: null })).toBe(true);
    expect(firstWildReady({ hatchedAt: null, firstCatchAt: null })).toBe(false);
    expect(
      firstWildReady({ hatchedAt: "2027-01-01T00:00:00Z", firstCatchAt: "2027-01-01T00:01:00Z" }),
    ).toBe(false);
    expect(firstWildReady(null)).toBe(false);
    expect(firstWildReady(undefined)).toBe(false);
  });

  it("is never owed by a server without the 0060 column (firstCatchAt absent)", () => {
    expect(firstWildReady({ hatchedAt: "2027-01-01T00:00:00Z" })).toBe(false);
  });
});

describe("rollWorldSpawn with firstWild", () => {
  it("leaves every other player's spawns exactly as they were", () => {
    for (const biome of BIOME_IDS) {
      for (const denKey of KEYS.slice(0, 100)) {
        const input = { playerId: PLAYER, denKey, biome, pulse: pulse(HOUR) };
        const plain = rollWorldSpawn(input);
        expect(rollWorldSpawn({ ...input, firstWild: false })).toEqual(plain);
        if (plain) expect(plain.firstWild).toBeUndefined();
      }
    }
  });

  it("always has a creature, and never replaces one that spawned anyway", () => {
    let filled = 0;
    let kept = 0;
    for (const biome of BIOME_IDS) {
      for (const denKey of KEYS) {
        const input = { playerId: PLAYER, denKey, biome, pulse: pulse(HOUR) };
        const plain = rollWorldSpawn(input);
        const first = rollWorldSpawn({ ...input, firstWild: true });
        expect(first, `${biome} ${denKey}`).not.toBeNull();
        expect(first?.firstWild).toBe(true);
        if (plain) {
          kept += 1;
          expect(first).toEqual({ ...plain, firstWild: true });
        } else {
          filled += 1;
        }
      }
    }
    // About 30% of (site, hour) pairs spawn anyway (ENCOUNTER.spawnChance).
    expect(kept / (kept + filled)).toBeGreaterThan(ENCOUNTER.spawnChance - 0.1);
    expect(filled).toBeGreaterThan(0);
  });

  it("fills an empty hour with the easiest creature grown in the site's own biome", () => {
    expect(FIRST_WILD.rarity).toBe("common");
    expect(CATCH_CHANCE[FIRST_WILD.rarity]).toBe(Math.max(...Object.values(CATCH_CHANCE)));
    for (const biome of BIOME_IDS) {
      for (const denKey of KEYS) {
        const input = { playerId: PLAYER, denKey, biome, pulse: pulse(HOUR) };
        if (rollWorldSpawn(input)) continue;
        const first = rollWorldSpawn({ ...input, firstWild: true });
        if (!first) throw new Error("no first wild");
        expect(first.rarity).toBe("common");
        expect(first.slot).toBe(HOUR);
        expect(first.speciesId).toBe(first.genome.body);
        expect(getBase(first.speciesId).biome).toBe(biome);
        expect(validateGenome(first.genome)).toEqual([]);
        // Deterministic: the device and the Worker compute the same creature.
        expect(rollWorldSpawn({ ...input, firstWild: true })).toEqual(first);
      }
    }
  });

  it("picks the table spawn from the biome's common band, seeded like the spawn roll", () => {
    for (const biome of BIOME_IDS) {
      const spawn = firstWildTableSpawn({
        playerId: PLAYER,
        denKey: "github.com",
        biome,
        slot: HOUR,
        pulseSeed: hex(1),
      });
      expect(SPAWN_TABLES[biome].common).toContain(spawn.speciesId);
      expect(spawn).toEqual({ speciesId: spawn.speciesId, rarity: "common", slot: HOUR });
    }
    expect(() =>
      firstWildTableSpawn({ playerId: PLAYER, denKey: "x.com", biome: "reef", slot: 1.5 }),
    ).toThrow(RangeError);
  });

  it("never fills an empty hour with a Blighted creature, even on a Blighted den", () => {
    const blighted = pulse(HOUR, { blightAll: true });
    let checked = 0;
    // Curated dens have a map position, so their cell can be Blighted.
    for (const [denKey, biome] of Object.entries(DOMAIN_BIOMES)) {
      const input = { playerId: PLAYER, denKey, biome, pulse: blighted };
      // Only dens whose cell is land can be Blighted.
      if (!isDenBlighted(blighted, denKey)) continue;
      const plain = rollWorldSpawn(input);
      const first = rollWorldSpawn({ ...input, firstWild: true });
      if (plain) {
        // A creature that spawned anyway keeps its Blighted variant.
        expect(first).toEqual({ ...plain, firstWild: true });
        expect(plain.blighted).toBe(true);
      } else {
        checked += 1;
        expect(first?.blighted).toBeUndefined();
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
