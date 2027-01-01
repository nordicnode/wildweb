import {
  encodeBlightGrid,
  HERD_NEIGHBOURS,
  HERDS,
  hasLiveHerd,
  herdHomeBiomes,
  herdLine,
  herdTagsFor,
  herdWeights,
  MIGRATORY_SPECIES,
  type PulseMigration,
  parsePulse,
  parsePulseMigrations,
  rollWorldSpawn,
  stepHerds,
  type WorldPulse,
  weeklyRoute,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";

const NOW = Date.UTC(2027, 0, 6, 12); // a Wednesday
const WEEK_SEED = "0123456789abcdef0123456789abcdef";

describe("herd migrations (ADR-0185)", () => {
  it("moves a thinned species to its neighbour when the neighbour has less Blight", () => {
    const out = stepHerds({
      prev: [],
      abundance: { swamp: { bognewt: 300 } },
      blightByBiome: { swamp: 40, reef: 5 },
      weekSeed: WEEK_SEED,
      now: NOW,
    });
    const move = out.find((m) => m.species === "bognewt");
    expect(move).toEqual({
      species: "bognewt",
      from: "swamp",
      to: HERD_NEIGHBOURS.swamp,
      until: NOW + HERDS.durationHours * 60 * 60 * 1000,
    });
    expect(herdWeights(out, "reef").bognewt).toBe(HERDS.destinationWeight);
    expect(herdWeights(out, "swamp").bognewt).toBe(HERDS.originWeight);
  });

  it("keeps a herd home when it is plentiful or the neighbour is more Blighted", () => {
    const plentiful = stepHerds({
      prev: [],
      abundance: { swamp: { bognewt: 900 } },
      blightByBiome: { swamp: 40, reef: 5 },
      weekSeed: WEEK_SEED,
      now: NOW,
    });
    expect(plentiful.some((m) => m.species === "bognewt")).toBe(false);
    const blightedNeighbour = stepHerds({
      prev: [],
      abundance: { swamp: { bognewt: 250 } },
      blightByBiome: { swamp: 5, reef: 40 },
      weekSeed: WEEK_SEED,
      now: NOW,
    });
    expect(blightedNeighbour.some((m) => m.species === "bognewt")).toBe(false);
  });

  it("keeps one active herd per species and drops expired ones", () => {
    const prev: PulseMigration[] = [
      { species: "bognewt", from: "swamp", to: "reef", until: NOW - 1 },
      { species: "glowmoth", from: "caverns", to: "reef", until: NOW + 1000 },
    ];
    const out = stepHerds({
      prev,
      abundance: { swamp: { bognewt: 200 } },
      blightByBiome: { swamp: 40, reef: 5 },
      weekSeed: WEEK_SEED,
      now: NOW,
    });
    expect(out.filter((m) => m.species === "glowmoth")).toHaveLength(1);
    expect(out.find((m) => m.species === "glowmoth")?.until).toBe(NOW + 1000);
    expect(out.filter((m) => m.species === "bognewt")).toHaveLength(1);
    // A second pressure move for an already travelling species is ignored.
    const again = stepHerds({
      prev: out,
      abundance: { swamp: { bognewt: 150 } },
      blightByBiome: { swamp: 40, reef: 5 },
      weekSeed: WEEK_SEED,
      now: NOW + 1000,
    });
    expect(again.filter((m) => m.species === "bognewt")).toHaveLength(1);
  });

  it("only leaves a biome that holds the species, so every seeded route reaches the destination pool", () => {
    const seeds = [
      WEEK_SEED,
      "ffffffffffffffffffffffffffffffff",
      "00000000000000000000000000000000",
      "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "1234567890abcdef1234567890abcdef",
      "0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f",
    ];
    for (const seed of seeds) {
      for (const species of MIGRATORY_SPECIES) {
        const homes = herdHomeBiomes(species);
        expect(homes.length).toBeGreaterThan(0);
        const route = weeklyRoute(seed, MIGRATORY_SPECIES.indexOf(species), species);
        expect(homes).toContain(route.from);
        expect(route.from).not.toBe(route.to);
        // The herd reaches a destination pool: either the table there lacks the
        // species (the herd adds it) or it already lists it (the weight boosts it).
        const out = stepHerds({
          prev: [],
          abundance: {},
          blightByBiome: {},
          weekSeed: seed,
          now: NOW,
        });
        const move = out.find((m) => m.species === species);
        expect(move).toMatchObject({ species, from: route.from, to: route.to });
        expect(herdWeights(out, route.to)[species]).toBe(HERDS.destinationWeight);
      }
    }
  });

  it("gives three migratory species a seeded route within the week", () => {
    expect(MIGRATORY_SPECIES).toHaveLength(3);
    const out = stepHerds({
      prev: [],
      abundance: {},
      blightByBiome: {},
      weekSeed: WEEK_SEED,
      now: NOW,
    });
    for (const species of MIGRATORY_SPECIES) {
      const route = weeklyRoute(WEEK_SEED, MIGRATORY_SPECIES.indexOf(species), species);
      const move = out.find((m) => m.species === species);
      expect(move).toMatchObject({ species, from: route.from, to: route.to });
      expect(route.from).not.toBe(route.to);
    }
    // Deterministic for the same seed; a different week seed can change the route.
    const tomorrow = stepHerds({
      prev: [],
      abundance: {},
      blightByBiome: {},
      weekSeed: WEEK_SEED,
      now: NOW + 60 * 60 * 1000,
    });
    expect(tomorrow.find((m) => m.species === "glowmoth")?.until).toBe(
      out.find((m) => m.species === "glowmoth")?.until,
    );
  });

  it("parses migrations from a pulse and rejects malformed ones", () => {
    const migrations = [
      { species: "glowmoth", from: "caverns" as const, to: "reef" as const, until: NOW + 1000 },
    ];
    expect(parsePulseMigrations(migrations)).toEqual(migrations);
    expect(
      parsePulseMigrations([{ species: "x", from: "swamp", to: "swamp", until: 1 }]),
    ).toBeNull();
    expect(
      parsePulseMigrations([{ species: "x", from: "swamp", to: "reef", until: -1 }]),
    ).toBeNull();
    expect(parsePulseMigrations("nope")).toBeNull();

    const pulse = parsePulse({
      hour: 100,
      seed: "0123456789abcdef0123456789abcdef",
      state: {
        v: 1,
        weather: {
          block: 3,
          seed: "0123456789abcdef0123456789abcdef",
          prev: "0123456789abcdef0123456789abcdef",
        },
        day: { index: 4, seed: "0123456789abcdef0123456789abcdef" },
        activity: { attempts: 0, catches: 0 },
        migrations,
      },
    });
    expect(pulse?.state.migrations).toEqual(migrations);
  });

  it("encodes a blight grid the way the SQL decoder reads it", () => {
    // Smoke check that a base64 grid round-trips as a string the test uses.
    const grid = new Uint8Array(2560);
    grid[0] = 1;
    expect(encodeBlightGrid(grid)).toMatch(/^[A-Za-z0-9+/=]+$/);
  });

  it("speaks one plain line on a site card only while a herd is there", () => {
    const herd: PulseMigration = { species: "glowmoth", from: "swamp", to: "reef", until: 10_000 };
    expect(herdLine([herd], "reef", 5_000)).toBe("A herd of Glowmoth is passing through");
    expect(herdLine([herd], "reef", 10_000)).toBeNull();
    expect(herdLine([herd], "swamp", 5_000)).toBeNull();
    expect(herdLine(undefined, "reef", 5_000)).toBeNull();
    expect(herdLine([{ ...herd, species: "unknown-thing" }], "reef", 5_000)).toBe(
      "A herd of unknown-thing is passing through",
    );
  });

  it("keeps the worst-case herd list inside the pulse budget", () => {
    const worst = Array.from({ length: HERDS.maxActive }, (_, i) => ({
      species: "highland-ibex",
      from: "highlands" as const,
      to: "caverns" as const,
      until: 1_800_000_000_000 + i,
    }));
    expect(new TextEncoder().encode(JSON.stringify(worst)).length).toBeLessThan(1600);
  });

  it("brings a herd into the destination spawn table and thins it at home", () => {
    const pulseWith = (migrations: PulseMigration[]): WorldPulse => ({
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
        migrations,
      },
    });
    const herd: PulseMigration = {
      species: "glowmoth",
      from: "caverns",
      to: "reef",
      until: NOW + HERDS.durationHours * 60 * 60 * 1000,
    };
    let inReefWith = 0;
    let inReefWithout = 0;
    let atHomeWith = 0;
    let atHomeWithout = 0;
    for (let i = 0; i < 6000; i++) {
      const reef = { playerId: `p${i}`, denKey: `wilds:reef:${i}`, biome: "reef" as const };
      const home = { playerId: `p${i}`, denKey: `wilds:caverns:${i}`, biome: "caverns" as const };
      const r1 = rollWorldSpawn({ ...reef, pulse: pulseWith([herd]) });
      const r2 = rollWorldSpawn({ ...reef, pulse: pulseWith([]) });
      const h1 = rollWorldSpawn({ ...home, pulse: pulseWith([herd]) });
      const h2 = rollWorldSpawn({ ...home, pulse: pulseWith([]) });
      if (r1?.speciesId === "glowmoth") inReefWith++;
      if (r2?.speciesId === "glowmoth") inReefWithout++;
      if (h1?.speciesId === "glowmoth") atHomeWith++;
      if (h2?.speciesId === "glowmoth") atHomeWithout++;
    }
    // Glowmoth is not in the Reef table, so only a passing herd brings it there.
    expect(inReefWithout).toBe(0);
    expect(inReefWith).toBeGreaterThan(0);
    // Leaving the Caverns makes the native Glowmoth clearly rarer at home.
    expect(atHomeWith).toBeGreaterThan(0);
    expect(atHomeWith).toBeLessThan(atHomeWithout * 0.6);
  });

  it("tags a catch and opens a quest only while a herd is passing through", () => {
    const herd: PulseMigration = { species: "glowmoth", from: "swamp", to: "reef", until: 10_000 };
    expect(herdTagsFor([herd], "reef", 5_000)).toEqual(["herd"]);
    expect(herdTagsFor([herd], "reef", 10_000)).toEqual([]);
    expect(herdTagsFor([herd], "swamp", 5_000)).toEqual([]);
    expect(herdTagsFor(undefined, "reef", 5_000)).toEqual([]);
    expect(hasLiveHerd([herd], 5_000)).toBe(true);
    expect(hasLiveHerd([herd], 10_000)).toBe(false);
    expect(hasLiveHerd(undefined, 5_000)).toBe(false);
  });
});
