// Building kit checks (art kit trial B): determinism, one connected piece per
// sprite, a closed dark outline, a hard contact shadow, size budgets, six
// distinct biome variants per piece and a pinned pixel hash per variant.

import { BIOMES, type BiomeId } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  BUILDING_KINDS,
  type BuildingArt,
  type BuildingKind,
  composeBuilding,
  hashBuilding,
} from "../src/hub/atlas/buildings/kit";

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];

function opaqueAt(art: BuildingArt, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= art.w || y >= art.h) return false;
  return art.data[(y * art.w + x) * 4 + 3] === 255;
}

function connectedComponents(art: BuildingArt): number {
  const seen = new Uint8Array(art.w * art.h);
  let components = 0;
  for (let y = 0; y < art.h; y++) {
    for (let x = 0; x < art.w; x++) {
      if (!opaqueAt(art, x, y) || seen[y * art.w + x]) continue;
      components++;
      const stack: [number, number][] = [[x, y]];
      seen[y * art.w + x] = 1;
      while (stack.length > 0) {
        const [cx, cy] = stack.pop()!;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (!opaqueAt(art, nx, ny) || seen[ny * art.w + nx]) continue;
          seen[ny * art.w + nx] = 1;
          stack.push([nx, ny]);
        }
      }
    }
  }
  return components;
}

const every = (): { kind: BuildingKind; biome: BiomeId; art: BuildingArt }[] =>
  BUILDING_KINDS.flatMap((kind) =>
    BIOME_IDS.map((biome) => ({ kind, biome, art: composeBuilding(kind, biome, biome) })),
  );

describe("building kit", () => {
  it("is deterministic: the same inputs give the same pixels", () => {
    for (const kind of BUILDING_KINDS) {
      for (const biome of BIOME_IDS) {
        const a = hashBuilding(composeBuilding(kind, biome, "seed-a"));
        const b = hashBuilding(composeBuilding(kind, biome, "seed-a"));
        expect(a, `${kind}/${biome}`).toBe(b);
      }
    }
  });

  it("changes with the seed", () => {
    for (const kind of BUILDING_KINDS) {
      let differs = 0;
      for (const biome of BIOME_IDS) {
        const a = hashBuilding(composeBuilding(kind, biome, "one"));
        const b = hashBuilding(composeBuilding(kind, biome, "two"));
        if (a !== b) differs++;
      }
      expect(differs, `${kind} seed variety`).toBeGreaterThanOrEqual(3);
    }
  });

  it("gives six distinct biome variants for every piece", () => {
    for (const kind of BUILDING_KINDS) {
      const hashes = BIOME_IDS.map((biome) => hashBuilding(composeBuilding(kind, biome, biome)));
      expect(new Set(hashes).size, kind).toBe(BIOME_IDS.length);
    }
  });

  it("draws every piece as one connected sprite with a closed dark outline", () => {
    for (const { kind, biome, art } of every()) {
      expect(connectedComponents(art), `${kind}/${biome} islands`).toBe(1);
      for (let y = 0; y < art.h; y++) {
        for (let x = 0; x < art.w; x++) {
          if (!opaqueAt(art, x, y)) continue;
          const edge =
            !opaqueAt(art, x + 1, y) ||
            !opaqueAt(art, x - 1, y) ||
            !opaqueAt(art, x, y + 1) ||
            !opaqueAt(art, x, y - 1);
          if (!edge) continue;
          const i = (y * art.w + x) * 4;
          const luma =
            0.2126 * art.data[i]! + 0.7152 * art.data[i + 1]! + 0.0722 * art.data[i + 2]!;
          expect(luma, `${kind}/${biome} outline at ${x},${y}`).toBeLessThan(70);
        }
      }
    }
  });

  it("uses only opaque pixels, transparent pixels and the flat contact shadow", () => {
    for (const { kind, biome, art } of every()) {
      let shadow = 0;
      for (let i = 0; i < art.data.length; i += 4) {
        const a = art.data[i + 3]!;
        expect([0, 96, 255], `${kind}/${biome}`).toContain(a);
        if (a === 96) shadow++;
      }
      if (kind === "dock") expect(shadow, "dock sits over water: no land shadow").toBe(0);
      else expect(shadow, `${kind}/${biome} shadow`).toBeGreaterThan(20);
    }
  });

  it("keeps every piece inside the size budget", () => {
    for (const { kind, biome, art } of every()) {
      expect(art.w, `${kind}/${biome} width`).toBeLessThanOrEqual(96);
      expect(art.h, `${kind}/${biome} height`).toBeLessThanOrEqual(96);
      let opaque = 0;
      for (let i = 0; i < art.data.length; i += 4) if (art.data[i + 3] === 255) opaque++;
      expect(opaque, `${kind}/${biome} pixels`).toBeGreaterThan(180);
      expect(art.parts.length, `${kind}/${biome} parts`).toBeGreaterThan(3);
      expect(art.dropped, `${kind}/${biome} dropped parts`).toEqual([]);
    }
  });

  it("stands on the ground line with the anchor at the base", () => {
    for (const { kind, biome, art } of every()) {
      // The anchor row is the bottom of the structure (or of the dock's stilts).
      expect(art.anchorY, `${kind}/${biome}`).toBeGreaterThan(art.h * 0.5);
      expect(art.anchorX, `${kind}/${biome}`).toBeGreaterThan(art.w * 0.3);
      expect(art.anchorX, `${kind}/${biome}`).toBeLessThan(art.w * 0.7);
    }
  });

  it("matches the pinned pixel hashes (update the table only with Hark's review)", () => {
    const expected: Record<BuildingKind, Record<string, string>> = {
      "house-small": {
        swamp: "9324254e",
        bazaar: "be089025",
        caverns: "e5847747",
        reef: "62d5313a",
        jungle: "ab8c4543",
        highlands: "79fe21a8",
      },
      "house-medium": {
        swamp: "3c3f2eae",
        bazaar: "328235c0",
        caverns: "a4b01322",
        reef: "23dd3731",
        jungle: "1b929ff9",
        highlands: "136eda0d",
      },
      "house-large": {
        swamp: "b6146f17",
        bazaar: "58ea3f98",
        caverns: "aeef3884",
        reef: "e9f0b8e0",
        jungle: "8b732c76",
        highlands: "41587ad3",
      },
      "market-stall": {
        swamp: "9768a76f",
        bazaar: "448ec147",
        caverns: "9fc1584e",
        reef: "e9b1c4c4",
        jungle: "2f49e1a9",
        highlands: "bee52cd3",
      },
      tavern: {
        swamp: "9b9e5fe3",
        bazaar: "28f22cfc",
        caverns: "cd6fcffd",
        reef: "24f3d3fd",
        jungle: "fdf00971",
        highlands: "e2b15060",
      },
      shrine: {
        swamp: "8a32ab94",
        bazaar: "2fa14a31",
        caverns: "3243e7d8",
        reef: "82b1c2ea",
        jungle: "456387d0",
        highlands: "02560b6e",
      },
      dock: {
        swamp: "807697f7",
        bazaar: "444ea661",
        caverns: "8fceeaa2",
        reef: "10554698",
        jungle: "b53f2bd7",
        highlands: "84488ce3",
      },
      "wall-gate": {
        swamp: "1518dca6",
        bazaar: "28e544ec",
        caverns: "6583d8d6",
        reef: "74d64738",
        jungle: "007b4268",
        highlands: "02cd338b",
      },
    };
    const actual = {} as Record<BuildingKind, Record<string, string>>;
    for (const kind of BUILDING_KINDS) {
      actual[kind] = {};
      for (const biome of BIOME_IDS)
        actual[kind]![biome] = hashBuilding(composeBuilding(kind, biome, biome));
      expect(actual[kind], kind).toEqual(expected[kind]);
    }
  });
});
