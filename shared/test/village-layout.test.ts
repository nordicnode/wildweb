import {
  GATE_SIDES,
  STAGE_VISIBLE_BP,
  VILLAGE_AGENT_CAPS,
  VILLAGE_CATEGORIES,
  VILLAGE_DEN_LOTS,
  VILLAGE_GEN_VERSION,
  VILLAGE_PLOT,
  VILLAGE_SIGNATURE_SLOTS,
  VILLAGE_SIGNATURES,
  type VillageCategory,
  villageName,
  villageSig,
  villageSpec,
  visibleLots,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";

// Living villages C5: the VillageSpec generator (ADR-0524,
// docs/design/living-villages/villages.md §4). The same input must always build
// the same plot, every lot must sit inside the plot on a street, and the plot
// must grow as the village does.

const BIOMES = ["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"] as const;
const CATEGORIES = ["news", "gaming", "none"] as const;
const WORLD_SEED = "0123456789abcdef0123456789abcdef";

function specKey(biome: (typeof BIOMES)[number], tier: number): string {
  return `example-${biome}-${tier}.test`;
}

function input(
  biome: (typeof BIOMES)[number],
  tier: 0 | 1 | 2 | 3 | 4,
  category: VillageCategory,
  overrides: Partial<Parameters<typeof villageSpec>[0]> = {},
) {
  return {
    key: specKey(biome, tier),
    biome,
    tier,
    category,
    stage: 3 as const,
    quarters: [],
    geo: {
      gateSide: "s" as const,
      onRoad: true,
      ...(tier >= 2 ? { shoreSide: "e" as const } : {}),
    },
    worldSeed: WORLD_SEED,
    ...overrides,
  };
}

function streetTiles(spec: ReturnType<typeof villageSpec>): Set<number> {
  const tiles = new Set<number>();
  const { w, h } = spec.plot;
  for (const road of spec.roads) {
    for (let i = 0; i < road.pts.length - 1; i++) {
      const [ax, ay] = road.pts[i] as [number, number];
      const [bx, by] = road.pts[i + 1] as [number, number];
      const x0 = Math.min(ax, bx);
      const x1 = Math.max(ax, bx);
      const y0 = Math.min(ay, by);
      const y1 = Math.max(ay, by);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          for (let d = 0; d < road.width; d++) {
            const px = x + (ax === bx ? d : 0);
            const py = y + (ax === bx ? 0 : d);
            if (px >= 0 && py >= 0 && px < w && py < h) {
              tiles.add(py * w + px);
            }
          }
        }
      }
    }
  }
  return tiles;
}

function lotTouchesStreet(
  spec: ReturnType<typeof villageSpec>,
  lot: ReturnType<typeof villageSpec>["lots"][number],
  streets: Set<number>,
): boolean {
  const { w, h } = spec.plot;
  for (let dx = 0; dx < lot.w; dx++) {
    for (const [px, py] of [
      [lot.x + dx, lot.y - 1],
      [lot.x + dx, lot.y + lot.h],
    ] as const) {
      if (px >= 0 && py >= 0 && px < w && py < h && streets.has(py * w + px)) return true;
    }
  }
  for (let dy = 0; dy < lot.h; dy++) {
    for (const [px, py] of [
      [lot.x - 1, lot.y + dy],
      [lot.x + lot.w, lot.y + dy],
    ] as const) {
      if (px >= 0 && py >= 0 && px < w && py < h && streets.has(py * w + px)) return true;
    }
  }
  return false;
}

describe("the village spec generator", () => {
  it("is deterministic for the same input", () => {
    const a = villageSpec(input("swamp", 3, "news"));
    const b = villageSpec(input("swamp", 3, "news"));
    expect(a).toEqual(b);
    expect(a.sig).toBe(b.sig);
    expect(a.v).toBe(VILLAGE_GEN_VERSION);
    // A different category (a different village) has a different signature.
    expect(villageSpec(input("swamp", 3, "gaming")).sig).not.toBe(a.sig);
  });

  it("gives a hamlet no plot at all", () => {
    const spec = villageSpec(input("reef", 0, "none"));
    expect(spec.tier).toBe(0);
    expect(spec.plot).toEqual({ w: 0, h: 0 });
    expect(spec.lots).toEqual([]);
    expect(spec.roads).toEqual([]);
    expect(spec.denLots).toEqual([]);
    expect(spec.services).toEqual([]);
    expect(spec.walls).toBeUndefined();
    expect(spec.agents).toEqual({ close: VILLAGE_AGENT_CAPS[0]?.[0], plot: 0 });
  });

  it("builds every lot inside the plot, on a street, with no overlaps", () => {
    for (const biome of BIOMES) {
      for (let tier = 1 as 1 | 2 | 3 | 4; tier <= 4; tier++) {
        for (const category of CATEGORIES) {
          const spec = villageSpec(input(biome, tier, category));
          const { w, h } = spec.plot;
          expect(spec.plot).toEqual(VILLAGE_PLOT[tier]);
          expect(spec.lots.length).toBeGreaterThan(0);
          const streets = streetTiles(spec);
          const taken = new Set<number>();
          for (const lot of spec.lots) {
            expect(lot.x, `${biome} ${tier} lot x`).toBeGreaterThanOrEqual(0);
            expect(lot.y).toBeGreaterThanOrEqual(0);
            expect(lot.x + lot.w).toBeLessThanOrEqual(w);
            expect(lot.y + lot.h).toBeLessThanOrEqual(h);
            expect(
              lotTouchesStreet(spec, lot, streets),
              `${biome} ${tier} lot ${lot.id} on a street`,
            ).toBe(true);
            for (let dy = 0; dy < lot.h; dy++) {
              for (let dx = 0; dx < lot.w; dx++) {
                const idx = (lot.y + dy) * w + lot.x + dx;
                expect(taken.has(idx), `${biome} ${tier} lot ${lot.id} overlaps`).toBe(false);
                expect(streets.has(idx), `${biome} ${tier} lot ${lot.id} sits on a street`).toBe(
                  false,
                );
                taken.add(idx);
              }
            }
          }
        }
      }
    }
  });

  it("closes the walls from town up, with a gate and a tower ring", () => {
    for (const biome of BIOMES) {
      expect(villageSpec(input(biome, 1, "news")).walls).toBeUndefined();
      for (const tier of [2, 3, 4] as const) {
        const spec = villageSpec(input(biome, tier, "news"));
        const walls = spec.walls;
        expect(walls).toBeDefined();
        if (!walls) continue;
        expect(walls.kind).toBe(tier === 2 ? "palisade" : "wall");
        expect(walls.pts[0]).toEqual(walls.pts[walls.pts.length - 1]);
        expect(walls.pts.length).toBeGreaterThanOrEqual(4);
        expect(walls.gates.length).toBeGreaterThanOrEqual(1);
        expect(walls.towers.length).toBeGreaterThanOrEqual(4);
        const xs = walls.pts.map((p) => p[0]);
        const ys = walls.pts.map((p) => p[1]);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);
        for (const lot of spec.lots) {
          expect(lot.x).toBeGreaterThanOrEqual(minX);
          expect(lot.y).toBeGreaterThanOrEqual(minY);
          expect(lot.x + lot.w).toBeLessThanOrEqual(maxX + 1);
          expect(lot.y + lot.h).toBeLessThanOrEqual(maxY + 1);
        }
        expect(spec.services).toContain("walls");
      }
    }
  });

  it("places the civic set, the signature chain and the dens by tier", () => {
    for (const biome of BIOMES) {
      for (const tier of [1, 2, 3, 4] as const) {
        const spec = villageSpec(input(biome, tier, "news"));
        const features = spec.lots.filter((lot) => lot.use === "feature");
        const kinds = features.map((lot) => lot.feature);
        expect(kinds).toContain("well");
        expect(kinds).toContain("tavern");
        expect(kinds).toContain("notice");
        expect(kinds).toContain("signature");
        expect(kinds.includes("market")).toBe(tier >= 2);
        expect(kinds.includes("shrine")).toBe(tier >= 2);
        expect(kinds.includes("guildhall")).toBe(tier >= 3);
        expect(kinds.includes("barracks")).toBe(tier >= 3);
        expect(kinds.includes("citadel")).toBe(tier === 4);
        const signatures = features.filter((lot) => lot.feature === "signature");
        expect(signatures.length).toBe(VILLAGE_SIGNATURE_SLOTS[tier]);
        const chain = VILLAGE_SIGNATURES.news;
        expect(new Set(signatures.map((lot) => lot.sig))).toEqual(
          new Set(chain.slice(0, VILLAGE_SIGNATURE_SLOTS[tier])),
        );
        for (const slot of signatures) {
          const step = chain.indexOf(slot.sig ?? "");
          expect(slot.level).toBe(Math.min(step, 2));
        }
        // Dens are the ward lots, and they are real lots.
        expect(spec.denLots.length).toBeGreaterThan(0);
        expect(spec.denLots.length).toBeLessThanOrEqual(VILLAGE_DEN_LOTS[tier]);
        for (const id of spec.denLots) {
          expect(spec.lots[id]?.use).toBe("den");
        }
        expect(spec.services).toContain("tavern");
      }
    }
  });

  it("adds docks on a shore and a road stop at town and up", () => {
    const shore = villageSpec(
      input("reef", 2, "social", { geo: { gateSide: "n", shoreSide: "w", onRoad: true } }),
    );
    const features = shore.lots.filter((lot) => lot.use === "feature").map((lot) => lot.feature);
    expect(features).toContain("docks");
    expect(features).toContain("caravanserai");
    expect(shore.services).toContain("trade");
    expect(shore.districts.some((d) => d.kind === "docks")).toBe(true);

    const dry = villageSpec(input("reef", 2, "social", { geo: { gateSide: "n", onRoad: false } }));
    expect(dry.lots.some((lot) => lot.feature === "docks")).toBe(false);
    expect(dry.lots.some((lot) => lot.feature === "caravanserai")).toBe(false);
    expect(dry.services).not.toContain("trade");
  });

  it("seats one quarter district per charter quarter, never more than three", () => {
    const spec = villageSpec(
      input("bazaar", 3, "shopping", {
        quarters: [
          { key: "alpha.test", category: "news" },
          { key: "beta.test", category: "music" },
          { key: "gamma.test", category: "gaming" },
          { key: "delta.test", category: "sports" },
        ],
      }),
    );
    const quarters = spec.districts.filter((d) => d.kind === "quarter");
    expect(quarters.length).toBe(3);
    expect(quarters.map((d) => d.quarterKey)).toEqual(["alpha.test", "beta.test", "gamma.test"]);
    for (const district of spec.districts) {
      expect(district.seed[0]).toBeGreaterThanOrEqual(0);
      expect(district.seed[1]).toBeGreaterThanOrEqual(0);
    }
  });

  it("grows by prefix: stage n+1 holds every lot of stage n", () => {
    const spec = villageSpec(input("jungle", 3, "gaming"));
    const counts = [0, 1, 2, 3].map((stage) => visibleLots(spec, stage).length);
    expect(counts[0]).toBeLessThanOrEqual(counts[1] as number);
    expect(counts[1]).toBeLessThanOrEqual(counts[2] as number);
    expect(counts[2]).toBeLessThanOrEqual(counts[3] as number);
    expect(counts[3]).toBe(spec.lots.length);
    for (let stage = 0; stage < 3; stage++) {
      const before = visibleLots(spec, stage).map((lot) => lot.id);
      const after = visibleLots(spec, stage + 1).map((lot) => lot.id);
      for (const id of before) {
        expect(after).toContain(id);
      }
    }
    // The stage only reveals a prefix of the growth order.
    const visible = visibleLots(spec, 1);
    expect(visible.map((lot) => lot.order)).toEqual(
      spec.lots.slice(0, visible.length).map((lot) => lot.order),
    );
    expect(STAGE_VISIBLE_BP[3]).toBe(10_000);
    expect(visibleLots(villageSpec(input("reef", 0, "none")), 3)).toEqual([]);
  });

  it("gives every gate side and every category a valid plot", () => {
    for (const gateSide of GATE_SIDES) {
      for (const category of VILLAGE_CATEGORIES) {
        const spec = villageSpec(
          input("caverns", 2, "news", { category, geo: { gateSide, onRoad: true } }),
        );
        expect(spec.lots.length).toBeGreaterThan(0);
        const sigs = spec.lots.filter((lot) => lot.feature === "signature").map((lot) => lot.sig);
        expect(sigs).toContain(VILLAGE_SIGNATURES[category][1]);
      }
    }
  });

  it("names a village from its biome, never from the key, and hashes its content", () => {
    const name = villageName("swamp", "opensea.io", WORLD_SEED);
    expect(name).not.toContain("opensea");
    expect(name).not.toContain(".io");
    expect(name).toBe(villageName("swamp", "opensea.io", WORLD_SEED));
    const spec = villageSpec(input("swamp", 2, "none"));
    expect(spec.name).toBe(villageName("swamp", specKey("swamp", 2), WORLD_SEED));
    expect(spec.name).not.toContain("swamp");
    const { sig, ...body } = spec;
    expect(villageSig(body)).toBe(villageSig({ ...body }));
    expect(villageSig({ ...body, tier: 1 })).not.toBe(villageSig(body));
    expect(spec.sig).toMatch(/^[0-9a-f]{16}$/);
  });

  it("pins the 90 layout vectors (6 biomes x 5 tiers x 3 categories)", () => {
    const lines: string[] = [];
    for (const biome of BIOMES) {
      for (let tier = 0 as 0 | 1 | 2 | 3 | 4; tier <= 4; tier++) {
        for (const category of CATEGORIES) {
          const spec = villageSpec(input(biome, tier, category));
          lines.push(`${biome}/${tier}/${category}:${spec.sig}:${spec.lots.length}`);
        }
      }
    }
    expect(lines).toHaveLength(90);
    expect(villageSig(lines)).toBe("ac7ddabe6e67fa45");
  });

  it("builds a city inside the 3 ms budget", () => {
    const city = input("highlands", 3, "social");
    for (let i = 0; i < 20; i++) {
      villageSpec(city);
    }
    const times: number[] = [];
    for (let i = 0; i < 200; i++) {
      const start = performance.now();
      villageSpec(city);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)] ?? 0;
    expect(p95).toBeLessThan(3);
  });
});
