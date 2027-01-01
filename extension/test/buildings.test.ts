// Building kit checks (ADR-0556, reused with the kit): determinism, one connected
// piece per sprite, a closed dark outline, a hard contact shadow, size budgets,
// seed variety, a wall segment that tiles, and pinned pixel hashes for the six
// bazaar pieces.

import { BIOMES, type BiomeId } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  BUILDING_BIOME,
  BUILDING_KINDS,
  type BuildingArt,
  type BuildingKind,
  composeBuilding,
  hashBuilding,
} from "../src/hub/atlas/buildings/kit";

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];
const SEEDS = ["one", "two", "three", "four"] as const;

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

const bazaarPieces = (seed: string): { kind: BuildingKind; art: BuildingArt }[] =>
  BUILDING_KINDS.map((kind) => ({ kind, art: composeBuilding(kind, BUILDING_BIOME, seed) }));

const every = (): { kind: BuildingKind; biome: BiomeId; seed: string; art: BuildingArt }[] =>
  BUILDING_KINDS.flatMap((kind) =>
    BIOME_IDS.flatMap((biome) =>
      SEEDS.map((seed) => ({ kind, biome, seed, art: composeBuilding(kind, biome, seed) })),
    ),
  );

describe("building kit", () => {
  it("delivers the six bazaar pieces", () => {
    expect(BUILDING_BIOME).toBe("bazaar");
    expect([...BUILDING_KINDS]).toEqual([
      "house",
      "market-stall",
      "well",
      "wall",
      "shrine",
      "tavern",
    ]);
  });

  it("is deterministic: the same inputs give the same pixels", () => {
    for (const kind of BUILDING_KINDS) {
      for (const biome of BIOME_IDS) {
        const a = hashBuilding(composeBuilding(kind, biome, "seed-a"));
        const b = hashBuilding(composeBuilding(kind, biome, "seed-a"));
        expect(a, `${kind}/${biome}`).toBe(b);
      }
    }
  });

  it("varies with the seed for every piece", () => {
    for (const kind of BUILDING_KINDS) {
      const hashes = SEEDS.map((seed) => hashBuilding(composeBuilding(kind, BUILDING_BIOME, seed)));
      expect(new Set(hashes).size, `${kind} seeds`).toBeGreaterThanOrEqual(3);
    }
  });

  it("gives six distinct biome variants for every piece", () => {
    for (const kind of BUILDING_KINDS) {
      const hashes = BIOME_IDS.map((biome) => hashBuilding(composeBuilding(kind, biome, biome)));
      expect(new Set(hashes).size, kind).toBe(BIOME_IDS.length);
    }
  });

  it("draws every piece as one connected sprite", () => {
    for (const { kind, biome, seed, art } of every()) {
      expect(connectedComponents(art), `${kind}/${biome}/${seed} islands`).toBe(1);
    }
  });

  it("closes every sprite in a dark outline", () => {
    for (const { kind, biome, seed, art } of every()) {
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
          expect(luma, `${kind}/${biome}/${seed} outline at ${x},${y}`).toBeLessThan(70);
        }
      }
    }
  });

  it("uses only opaque pixels, transparent pixels and the flat contact shadow", () => {
    for (const { kind, biome, seed, art } of every()) {
      let shadow = 0;
      // One expect per sprite, not per pixel: a per-pixel expect made this
      // test take ~22 s on CI runners and time out at the 20 s limit.
      const stray = new Set<number>();
      for (let i = 0; i < art.data.length; i += 4) {
        const a = art.data[i + 3]!;
        if (a === 96) shadow++;
        else if (a !== 0 && a !== 255) stray.add(a);
      }
      expect([...stray], `${kind}/${biome}/${seed} stray alpha values`).toEqual([]);
      expect(shadow, `${kind}/${biome}/${seed} shadow`).toBeGreaterThan(20);
    }
  });

  it("keeps every piece inside the size budget with no floating parts", () => {
    for (const { kind, biome, seed, art } of every()) {
      const tag = `${kind}/${biome}/${seed}`;
      expect(art.w, `${tag} width`).toBeLessThanOrEqual(96);
      expect(art.h, `${tag} height`).toBeLessThanOrEqual(96);
      expect(art.w, `${tag} width floor`).toBeGreaterThanOrEqual(20);
      expect(art.h, `${tag} height floor`).toBeGreaterThanOrEqual(20);
      let opaque = 0;
      for (let i = 0; i < art.data.length; i += 4) if (art.data[i + 3] === 255) opaque++;
      expect(opaque, `${tag} pixels`).toBeGreaterThan(180);
      expect(art.parts.length, `${tag} parts`).toBeGreaterThan(3);
      expect(art.dropped, `${tag} dropped parts`).toEqual([]);
    }
  });

  it("stands on the ground line with the anchor at the base centre", () => {
    for (const { kind, biome, seed, art } of every()) {
      const tag = `${kind}/${biome}/${seed}`;
      expect(art.anchorY, tag).toBeGreaterThan(art.h * 0.5);
      expect(art.anchorX, tag).toBeGreaterThan(art.w * 0.3);
      expect(art.anchorX, tag).toBeLessThan(art.w * 0.7);
      // The structure's foot sits on the anchor row.
      for (let x = 0; x < art.w; x++) expect(opaqueAt(art, x, art.anchorY + 1), tag).toBe(false);
    }
  });

  it("tiles wall segments end to end as one connected run", () => {
    const art = composeBuilding("wall", BUILDING_BIOME, SEEDS[0]);
    // The contact shadow reaches past the wall body, so the tiling step is the
    // opaque extent of the sprite (anchorX is its centre).
    let xop0 = art.w;
    let xop1 = -1;
    for (let y = 0; y < art.h; y++)
      for (let x = 0; x < art.w; x++)
        if (opaqueAt(art, x, y)) {
          xop0 = Math.min(xop0, x);
          xop1 = Math.max(xop1, x);
        }
    const step = xop1 - xop0 + 1;
    expect(
      Math.abs(art.anchorX - (xop0 + xop1 + 1) / 2),
      "anchor centres the wall",
    ).toBeLessThanOrEqual(1);
    const total = step * 3;
    const row = new Uint8Array(art.h * total);
    for (let i = 0; i < 3; i++)
      for (let y = 0; y < art.h; y++)
        for (let x = xop0; x <= xop1; x++)
          if (opaqueAt(art, x, y)) row[y * total + i * step + (x - xop0)] = 1;
    const at = (x: number, y: number): boolean =>
      x >= 0 && y >= 0 && x < total && y < art.h && row[y * total + x] === 1;
    let components = 0;
    const seen = new Uint8Array(total * art.h);
    for (let y = 0; y < art.h; y++)
      for (let x = 0; x < total; x++) {
        if (!at(x, y) || seen[y * total + x]) continue;
        components++;
        const stack: [number, number][] = [[x, y]];
        seen[y * total + x] = 1;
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
            if (!at(nx, ny) || seen[ny * total + nx]) continue;
            seen[ny * total + nx] = 1;
            stack.push([nx, ny]);
          }
        }
      }
    expect(components).toBe(1);
  });

  it("composes the whole set quickly", () => {
    const times: number[] = [];
    for (const kind of BUILDING_KINDS) {
      for (const seed of SEEDS) {
        const t0 = performance.now();
        composeBuilding(kind, BUILDING_BIOME, seed);
        times.push(performance.now() - t0);
      }
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)]!;
    expect(p95, `p95 ${p95.toFixed(2)} ms`).toBeLessThan(60);
  });

  it("matches the pinned pixel hashes (update the table only with Hark's review)", () => {
    const expected: Record<BuildingKind, Record<string, string>> = {
      house: { bazaar: "c4558fa2" },
      "market-stall": { bazaar: "c9d3c35b" },
      well: { bazaar: "e169348a" },
      wall: { bazaar: "bdc21af0" },
      shrine: { bazaar: "7285df8d" },
      tavern: { bazaar: "651f0e5e" },
    };
    for (const { kind, art } of bazaarPieces("bazaar")) {
      expect(hashBuilding(art), kind).toBe(expected[kind]!.bazaar);
    }
  });
});
