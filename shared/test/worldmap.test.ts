import { describe, expect, it } from "vitest";
import { BIOMES } from "../src/constants";
import { wildSiteKey } from "../src/den-key";
import { DOMAIN_BIOMES } from "../src/domains";
import type { BiomeId } from "../src/types";
import {
  biomeOfDenKey,
  CONTINENTS,
  continentAt,
  curatedBiome,
  denKeyPosition,
  generateWorld,
  isDenGround,
  LANDMARKS,
  landmarkFor,
  mapPositionFor,
  NO_BIOME,
  placeDen,
  sampleWorldTile,
  TERRAIN,
  WORLD_BIOMES,
  WORLD_HEIGHT,
  WORLD_SEED,
  WORLD_WIDTH,
} from "../src/worldmap";

const biomeIds = Object.keys(BIOMES) as BiomeId[];

function fnv(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

describe("world generator", () => {
  it("covers every biome exactly once", () => {
    expect([...WORLD_BIOMES].sort()).toEqual([...biomeIds].sort());
    expect(Object.keys(CONTINENTS).sort()).toEqual([...biomeIds].sort());
  });

  it("is identical across runs and matches per-tile sampling", () => {
    const world = generateWorld();
    expect(world.width).toBe(WORLD_WIDTH);
    expect(world.height).toBe(WORLD_HEIGHT);
    expect(world.terrain.length).toBe(WORLD_WIDTH * WORLD_HEIGHT);
    for (const [x, y] of [
      [0, 0],
      [46, 44],
      [128, 116],
      [200, 30],
      [255, 159],
      [90, 80],
    ] as const) {
      const tile = sampleWorldTile(x, y);
      const index = y * WORLD_WIDTH + x;
      expect(world.terrain[index]).toBe(tile.terrain);
      expect(world.biome[index]).toBe(
        tile.biome === null ? NO_BIOME : WORLD_BIOMES.indexOf(tile.biome),
      );
    }
    // Regenerating under a fresh cache key path must give the same bytes.
    const again = generateWorld(`${WORLD_SEED}`);
    expect(fnv(again.terrain)).toBe(fnv(world.terrain));
  });

  it("is pinned: changing the generator moves every den, so it needs a new WORLD_SEED version", () => {
    expect(fnv(generateWorld().terrain)).toBe(3989412432);
    // Den placement seeds moved to den:v2 with the ADR-0038 seed mixer; the
    // terrain has its own noise hash and did not change.
    expect(placeDen("example-den", "caverns")).toEqual({
      x: 220.15482107508927,
      y: 42.89338920690119,
    });
  });

  it("changes with the seed", () => {
    const a = generateWorld("seed-a");
    const b = generateWorld("seed-b");
    expect(fnv(a.terrain)).not.toBe(fnv(b.terrain));
  });

  it("gives every continent a solid block of dry land around its centre", () => {
    const world = generateWorld();
    for (const biome of biomeIds) {
      const index = WORLD_BIOMES.indexOf(biome);
      let land = 0;
      for (let i = 0; i < world.terrain.length; i++) {
        if (world.terrain[i] === TERRAIN.land && world.biome[i] === index) {
          land++;
        }
      }
      // Reef is an archipelago, so it has less dry land than the others.
      expect(land, biome).toBeGreaterThan(biome === "reef" ? 300 : 1200);
    }
  });

  it("keeps the world's edges and the middle strait as open sea", () => {
    for (let x = 0; x < WORLD_WIDTH; x++) {
      expect(continentAt(x, 0)).toBeNull();
      expect(continentAt(x, WORLD_HEIGHT - 1)).toBeNull();
      expect(continentAt(x, 80)).toBeNull();
    }
    for (let y = 0; y < WORLD_HEIGHT; y++) {
      expect(continentAt(0, y)).toBeNull();
      expect(continentAt(WORLD_WIDTH - 1, y)).toBeNull();
      expect(continentAt(87, y)).toBeNull();
      expect(continentAt(169, y)).toBeNull();
    }
  });

  it("treats tiles outside the world as deep sea", () => {
    expect(sampleWorldTile(-1, 5).terrain).toBe(TERRAIN.deep);
    expect(sampleWorldTile(5, WORLD_HEIGHT).biome).toBeNull();
  });
});

describe("placeDen", () => {
  it("puts the same key on the same spot every time", () => {
    const first = placeDen("example-den", "caverns");
    const second = placeDen("example-den", "caverns");
    expect(second).toEqual(first);
  });

  it("puts every den on dry land of its own continent", () => {
    for (const biome of biomeIds) {
      for (let i = 0; i < 200; i++) {
        const key = `${biome}-site-${i}.example`;
        const point = placeDen(key, biome);
        expect(isDenGround(point.x, point.y, biome), `${key} at ${point.x},${point.y}`).toBe(true);
        expect(continentAt(point.x, point.y)).toBe(biome);
      }
    }
  });

  it("places wild den keys inside the biome carried in the key", async () => {
    for (const biome of biomeIds) {
      for (let i = 0; i < 25; i++) {
        const key = await wildSiteKey(`tiny-site-${i}.example`, biome);
        expect(biomeOfDenKey(key)).toBe(biome);
        const point = denKeyPosition(key);
        expect(point, key).not.toBeNull();
        expect(point).toEqual(placeDen(key, biome));
        expect(isDenGround(point?.x ?? -1, point?.y ?? -1, biome), key).toBe(true);
      }
    }
  });

  it("reads biomes from den keys and rejects anything else", () => {
    const hash = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    expect(biomeOfDenKey("github.com")).toBe("caverns");
    expect(biomeOfDenKey(`wilds:reef:${hash}`)).toBe("reef");
    expect(biomeOfDenKey(`wilds:moon:${hash}`)).toBeNull();
    expect(biomeOfDenKey(`wilds:reef:${hash.toUpperCase()}`)).toBeNull();
    expect(biomeOfDenKey("unknown.example")).toBeNull();
    expect(denKeyPosition("unknown.example")).toBeNull();
    expect(denKeyPosition("github.com")).toEqual(mapPositionFor("github.com", "caverns"));
  });

  it("spreads different keys across the continent", () => {
    const spots = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const point = placeDen(`spread-${i}`, "jungle");
      spots.add(`${Math.floor(point.x)},${Math.floor(point.y)}`);
    }
    expect(spots.size).toBeGreaterThan(80);
  });

  it("depends on the biome as well as the key", () => {
    expect(placeDen("same-key", "swamp")).not.toEqual(placeDen("same-key", "highlands"));
  });

  it("places every curated domain inside its biome's continent", () => {
    for (const [domain, biome] of Object.entries(DOMAIN_BIOMES)) {
      const point = mapPositionFor(domain, biome);
      expect(isDenGround(point.x, point.y, biome), domain).toBe(true);
    }
  });
});

describe("landmarks", () => {
  it("are curated sites on dry land of their own biome, at distinct spots", () => {
    const spots = new Set<string>();
    expect(LANDMARKS.length).toBeGreaterThanOrEqual(biomeIds.length * 3);
    for (const landmark of LANDMARKS) {
      expect(DOMAIN_BIOMES[landmark.domain], landmark.domain).toBe(landmark.biome);
      expect(isDenGround(landmark.x, landmark.y, landmark.biome), landmark.domain).toBe(true);
      spots.add(`${landmark.x},${landmark.y}`);
    }
    expect(spots.size).toBe(LANDMARKS.length);
    for (const biome of biomeIds) {
      expect(
        LANDMARKS.filter((landmark) => landmark.biome === biome).length,
        biome,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it("override placement for their domain", () => {
    const github = landmarkFor("github.com");
    expect(github).not.toBeNull();
    expect(mapPositionFor("github.com", "caverns")).toEqual({
      x: (github?.x ?? 0) + 0.5,
      y: (github?.y ?? 0) + 0.5,
    });
    expect(landmarkFor("not-a-landmark.example")).toBeNull();
    expect(mapPositionFor("not-a-landmark.example", "caverns")).toEqual(
      placeDen("not-a-landmark.example", "caverns"),
    );
  });

  it("curatedBiome reads the curated list only", () => {
    expect(curatedBiome("github.com")).toBe("caverns");
    expect(curatedBiome("constructor")).toBeNull();
    expect(curatedBiome("unknown.example")).toBeNull();
  });
});
