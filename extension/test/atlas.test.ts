import {
  CONTINENTS,
  hashString,
  LANDMARKS,
  mapPositionFor,
  placeDen,
  sampleWorldTile,
  TERRAIN,
  TRIBE_IDS,
  WORLD_BIOMES,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { type FloraKind, flora } from "../src/hub/atlas/close/flora";
import { closeRoadPts, riverField } from "../src/hub/atlas/close/paths";
import { BANK_CLEAR, SHORE_CLEAR, shoreGap, waterWithin } from "../src/hub/atlas/close/shore";
import { isTrail, lairSpurs, TRAIL_HALF, TRAIL_REACH } from "../src/hub/atlas/close/spurs";
import {
  CELL_TILES,
  influenceFrom,
  MAX_CLOSE_DENS,
  SnapshotDataSource,
  spreadDens,
  territoryAt,
} from "../src/hub/atlas/datasource";
import { buildFeatures, mst, PLACES_PER_BIOME } from "../src/hub/atlas/features";
import { type LabelReq, placeGlyphs, placeLabels } from "../src/hub/atlas/labels";
import { composeLair, LAIR_BASES, lairTierOf, tierFor } from "../src/hub/atlas/lairs/kit";
import { composeLandmark } from "../src/hub/atlas/lairs/landmarks";
import {
  ART_PX,
  CHUNK,
  CLOSE_FROM,
  chunkGrid,
  chunksFor,
  lodForZoom,
  nextZoomStop,
  REGION_FROM,
  snapZoom,
} from "../src/hub/atlas/lod";
import { paintFog, paintRoads, paintTerrain } from "../src/hub/atlas/paint";
import {
  hamletLairs,
  LAIR_FOOT,
  lairSpot,
  lairsClash,
  lairWet,
  wildlifeAt,
} from "../src/hub/atlas/places";
import { resolveTypedSite, searchNames } from "../src/hub/atlas/search";
import { sample } from "../src/hub/atlas/terrain";
import { cardView, lastBattleView } from "../src/hub/den-card";

const features = buildFeatures();

function fakeWildKey(biome: string, i: number): string {
  let hex = "";
  for (let k = 0; k < 8; k++) hex += hashString(`${biome}:${i}:${k}`).toString(16).padStart(8, "0");
  return `wilds:${biome}:${hex}`;
}

describe("atlas terrain matches the world generator", () => {
  it("agrees with sampleWorldTile on every tile centre (land, water, continent)", () => {
    let mismatches = 0;
    for (let y = 0; y < WORLD_HEIGHT; y++)
      for (let x = 0; x < WORLD_WIDTH; x++) {
        const tile = sampleWorldTile(x, y);
        const s = sample(x + 0.5, y + 0.5, 0);
        const dry = tile.terrain === TERRAIN.land || tile.terrain === TERRAIN.beach;
        if (dry !== s.land) mismatches++;
        else if (dry && tile.biome !== WORLD_BIOMES[s.bi]) mismatches++;
      }
    expect(mismatches).toBe(0);
  });

  it("puts placed dens on painted land in their own continent", () => {
    let wet = 0;
    let total = 0;
    for (const biome of WORLD_BIOMES)
      for (let i = 0; i < 300; i++) {
        const p = placeDen(fakeWildKey(biome, i), biome);
        const s = sample(p.x, p.y, 1);
        total++;
        if (!s.land) wet++;
        expect(WORLD_BIOMES[s.bi]).toBe(biome);
      }
    // The fine coastline octave can nibble a den's tile edge; it must stay rare.
    expect(wet / total).toBeLessThan(0.01);
  });
});

describe("seed features", () => {
  it("are deterministic per seed and differ between seeds", () => {
    const again = buildFeatures("wildweb-world-v1");
    expect(again).toBe(features);
    const other = buildFeatures("another-seed");
    expect(JSON.stringify(other.rivers.slice(0, 2))).not.toBe(
      JSON.stringify(features.rivers.slice(0, 2)),
    );
    expect(features.rivers.length).toBeGreaterThan(20);
    expect(features.places.length).toBeGreaterThan(PLACES_PER_BIOME * 5);
    expect(features.places.length).toBeLessThanOrEqual(PLACES_PER_BIOME * 6);
  });

  it("rivers run over land and end in water or another river", () => {
    for (const river of features.rivers) {
      const pts = river.pts;
      expect(pts.length).toBeGreaterThan(14);
      let dry = 0;
      for (const p of pts.slice(0, -4)) if (sample(p.x, p.y, 0.6).land) dry++;
      expect(dry / (pts.length - 4)).toBeGreaterThan(0.9);
      for (let i = 1; i < pts.length; i++) {
        const d = Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
        expect(d).toBeLessThan(0.8);
      }
    }
  });

  it("roads stay on land, are continuous and join every landmark", () => {
    const highways = features.roads.filter((r) => r.kind === "highway");
    for (const road of highways) {
      for (let i = 1; i < road.pts.length; i++) {
        const a = road.pts[i - 1]!;
        const b = road.pts[i]!;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(1.5);
      }
      for (const p of road.pts) {
        const t = sampleWorldTile(Math.floor(p.x), Math.floor(p.y));
        expect([TERRAIN.land, TERRAIN.beach, TERRAIN.lake, TERRAIN.shallow]).toContain(t.terrain);
      }
    }
    // Every landmark is an endpoint of a highway or a ferry.
    const ends = features.roads.flatMap((r) => [r.pts[0]!, r.pts[r.pts.length - 1]!]);
    for (const l of LANDMARKS) {
      const near = ends.some((p) => Math.hypot(p.x - (l.x + 0.5), p.y - (l.y + 0.5)) < 1.01);
      expect(near, l.name).toBe(true);
    }
  });

  it("builds a spanning tree over points", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 1, y: 1 },
      { x: 11, y: 1 },
    ];
    const edges = mst(pts);
    expect(edges).toHaveLength(3);
    const linked = new Set(edges.flat());
    expect(linked.size).toBe(4);
  });

  it("harbours sit on each continent's coast and sea lanes join two continents", () => {
    expect(features.seaLanes.length).toBe(7);
    for (const lane of features.seaLanes) {
      expect(sample(lane.a.x, lane.a.y, 0).land || sample(lane.a.x, lane.a.y, 0).f < 0.9).toBe(
        true,
      );
      expect(Math.hypot(lane.a.x - lane.b.x, lane.a.y - lane.b.y)).toBeGreaterThan(5);
    }
  });

  it("names places from biome syllables, unique, never a domain", () => {
    const names = features.places.map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).not.toMatch(/\.[a-z]{2,}$/);
    // Close view (ADR-0049): hamlets settle against each other, rivers, rock,
    // roads and the landmarks; about three places in four keep a lair (the
    // rest stay names on the Region view only, never a crowded or wet lair).
    const named = features.places.filter((p) => hamletLairs(p, features).length > 0);
    expect(named.length).toBeGreaterThan(features.places.length * 0.72);
  });
});

describe("levels of detail", () => {
  it("selects World, Region and Close by zoom", () => {
    expect(lodForZoom(4)).toBe(0);
    expect(lodForZoom(REGION_FROM - 0.1)).toBe(0);
    expect(lodForZoom(REGION_FROM)).toBe(1);
    expect(lodForZoom(CLOSE_FROM - 0.1)).toBe(1);
    expect(lodForZoom(CLOSE_FROM)).toBe(2);
  });

  it("snaps a resting zoom to whole art pixels at its level", () => {
    for (const z of [7, 13, 17.3, 23, 61, 95, 130]) {
      const s = snapZoom(z, 4);
      expect(lodForZoom(s)).toBe(lodForZoom(z));
      expect((s / ART_PX[lodForZoom(s)]) % 1).toBe(0);
    }
  });

  it("steps through zoom stops and reaches the Close view", () => {
    let z = 4.2;
    const seen = new Set<number>();
    for (let i = 0; i < 10; i++) {
      z = nextZoomStop(z, 1, 4.2);
      seen.add(lodForZoom(z));
    }
    expect([...seen].sort()).toEqual([0, 1, 2]);
    expect(nextZoomStop(80, -1, 4.2)).toBeLessThan(80);
    expect(nextZoomStop(6, -1, 4.2)).toBeCloseTo(4.2);
  });

  it("lists the chunks covering a view, centre first, inside the grid", () => {
    const list = chunksFor(1, { x0: 100, y0: 100, x1: 160, y1: 130 });
    const { cols, rows } = chunkGrid(1);
    const per = CHUNK / ART_PX[1];
    for (const c of list) {
      expect(c.cx).toBeGreaterThanOrEqual(0);
      expect(c.cx).toBeLessThan(cols);
      expect(c.cy).toBeLessThan(rows);
    }
    expect(list).toHaveLength(
      (Math.floor(160 / per) - Math.floor(100 / per) + 1) *
        (Math.floor(130 / per) - Math.floor(100 / per) + 1),
    );
    const first = list[0]!;
    expect(Math.abs((first.cx + 0.5) * per - 130)).toBeLessThan(per);
  });
});

describe("chunk painting", () => {
  it("is deterministic and paints land and sea where the generator says", () => {
    const a = paintTerrain(features, 0, 1, 0);
    const b = paintTerrain(features, 0, 1, 0);
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
    // Bazaar centre (128, 44) is land, the gap at (87, 80) is sea: land is brighter.
    const px = (x: number, y: number) => {
      const i = ((Math.floor(y * 3) - a.oy) * a.w + Math.floor(x * 3) - a.ox) * 4;
      return a.data[i]! + a.data[i + 1]! + a.data[i + 2]!;
    };
    expect(px(128, 44)).toBeGreaterThan(px(100, 75));
    expect(a.data[3]).toBe(255);
  });

  it("draws roads on a transparent layer", () => {
    const roads = paintRoads(features, 0, 1, 0);
    let opaque = 0;
    for (let i = 3; i < roads.data.length; i += 4) if (roads.data[i]) opaque++;
    expect(opaque).toBeGreaterThan(50);
    expect(opaque).toBeLessThan(roads.data.length / 4 / 4);
  });
});

describe("Close view art (ADR-0049)", () => {
  // The jungle landmark's chunk: forest, river, roads, hamlets.
  const lm = LANDMARKS.find((l) => l.biome === "jungle")!;
  const cx = Math.floor(((lm.x + 0.5) * ART_PX[2]) / CHUNK);
  const cy = Math.floor(((lm.y + 0.5) * ART_PX[2]) / CHUNK);

  it("paints the Close terrain and roads deterministically, chunks meeting without seams", () => {
    const a = paintTerrain(features, 2, cx, cy);
    const b = paintTerrain(features, 2, cx, cy);
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
    for (let i = 3; i < a.data.length; i += 4) expect(a.data[i]).toBe(255);
    const r1 = paintRoads(features, 2, cx, cy + 1);
    const r2 = paintRoads(features, 2, cx, cy + 1);
    expect(Buffer.from(r1.data).equals(Buffer.from(r2.data))).toBe(true);
    // The column on either side of a chunk edge comes from one continuous field:
    // painting the neighbour gives the same colours along the shared border rows.
    const right = paintTerrain(features, 2, cx + 1, cy);
    let same = 0;
    for (let y = 0; y < CHUNK; y++) {
      const i = (y * CHUNK + CHUNK - 1) * 4;
      const j = (y * CHUNK + 0) * 4;
      if (Math.abs(a.data[i]! - right.data[j]!) < 40) same++;
    }
    // Tree outlines and canopy edges that cross the border differ from their
    // neighbour column by design; plain ground matches.
    expect(same).toBeGreaterThan(CHUNK * 0.6);
  }, 30_000);

  it("meanders roads but keeps their endpoints, so roads still meet landmarks", () => {
    for (const r of features.roads.slice(0, 20)) {
      if (r.kind === "ferry") continue;
      const pts = closeRoadPts(r, features);
      expect(pts[0]).toEqual(r.pts[0]);
      expect(pts[pts.length - 1]).toEqual(r.pts[r.pts.length - 1]);
      for (let k = 1; k < pts.length; k++) {
        const step = Math.hypot(pts[k]!.x - pts[k - 1]!.x, pts[k]!.y - pts[k - 1]!.y);
        // A river crossing is one straight span from bank to bank (ADR-0072).
        const mx = ((pts[k]!.x + pts[k - 1]!.x) / 2) * ART_PX[2];
        const my = ((pts[k]!.y + pts[k - 1]!.y) / 2) * ART_PX[2];
        const overRiver =
          riverField(features, ART_PX[2], Math.floor(mx), Math.floor(my), 1, 1).d[0]! < 0;
        expect(step).toBeLessThan(overRiver ? 2 : 1.3);
      }
    }
  });

  it("draws every scenery sprite in one piece, outlined, at creature density", () => {
    const kinds: FloraKind[] = [
      "tree",
      "treeAlt",
      "bloomTree",
      "palm",
      "pine",
      "willow",
      "dead",
      "bush",
      "bloomBush",
      "rock",
      "boulder",
      "crag",
      "cragSnow",
      "spire",
      "crystal",
      "cactus",
      "mushroom",
      "reeds",
      "fern",
    ];
    for (const biome of WORLD_BIOMES)
      for (const kind of kinds)
        for (const roll of [0.05, 0.5, 0.95]) {
          const art = flora(biome, kind, roll);
          expect(floating({ ...art, anchorY: art.ay }), `${biome} ${kind}`).toBe(0);
          // No sprite is drawn at a different pixel scale: sizes stay within
          // what sits next to a 48 px creature (bushes to big trees and crags).
          expect(art.h, `${biome} ${kind}`).toBeLessThan(140);
          expect(art.w, `${biome} ${kind}`).toBeLessThan(150);
          // Its outline is dark (the creature rule): the topmost opaque pixel of
          // the middle column is darker than mid grey.
          const mx = art.ax;
          for (let y = 0; y < art.h; y++) {
            const i = (y * art.w + mx) * 4;
            if (art.data[i + 3]! > 127) {
              expect(art.data[i]! + art.data[i + 1]! + art.data[i + 2]!).toBeLessThan(300);
              break;
            }
          }
        }
  });

  it("sizes lairs about tree height (32-90 px wide by tier), landmarks larger", () => {
    for (const biome of WORLD_BIOMES)
      for (let i = 0; i < 6; i++) {
        const tier = (i % 3) as 0 | 1 | 2;
        const art = composeLair(fakeWildKey(biome, 300 + i), biome, tier, null);
        const bw = art.body.x1 - art.body.x0;
        expect(bw, `${biome} tier ${tier}`).toBeGreaterThan(30);
        expect(bw, `${biome} tier ${tier}`).toBeLessThan(92);
      }
    const lmArt = composeLandmark("youtube.com", "jungle", null);
    expect(lmArt.w).toBeGreaterThan(120);
    expect(lmArt.w).toBeLessThan(300);
  });

  it("keeps every hamlet lair clear of the others, of water, rock and roads", () => {
    const all = features.places.flatMap((p) => hamletLairs(p, features));
    expect(all.length).toBeGreaterThan(features.places.length * 0.9);
    for (let i = 0; i < all.length; i++) {
      const a = all[i]!;
      expect(lairWet(features, a.x, a.y, a.tier, true), a.key).toBe(false);
      for (let j = i + 1; j < all.length; j++) {
        const b = all[j]!;
        if (Math.abs(a.x - b.x) > 8 || Math.abs(a.y - b.y) > 8) continue;
        expect(lairsClash(a, b), `${a.key} / ${b.key}`).toBe(false);
      }
    }
  });

  it("puts sea creatures in the water and land creatures on dry ground", () => {
    let swimmers = 0;
    let walkers = 0;
    for (const p of features.places) {
      const w = wildlifeAt(p, features);
      if (!w) continue;
      if (w.species === "reef-puffer") {
        swimmers++;
        for (const [dx, dy] of [
          [0, 0],
          [-0.6, 0],
          [0.6, 0],
          [0, -0.8],
        ] as const)
          expect(sample(w.x + dx, w.y + dy, 1).land, p.name).toBe(false);
      } else {
        walkers++;
        for (const [dx, dy] of [
          [0, 0],
          [-0.6, 0],
          [0.6, 0],
          [0, -0.8],
        ] as const)
          expect(sample(w.x + dx, w.y + dy, 1).land, p.name).toBe(true);
        expect(lairWet(features, w.x, w.y, 0), p.name).toBe(false);
      }
    }
    expect(swimmers).toBeGreaterThan(0);
    expect(walkers).toBeGreaterThan(0);
  });

  it("runs a footpath from lair doors to the roads, never through a lair or water", () => {
    const box = { x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT };
    const spurs = lairSpurs(features, [], box);
    expect(spurs.length).toBeGreaterThan(features.places.length * 0.5);
    const lairs = features.places.flatMap((p) => hamletLairs(p, features));
    for (const s of spurs) {
      const door = s[0]!;
      const own = lairs.find(
        (l) => Math.abs(l.x - door.x) < 1e-6 && Math.abs(l.y + 0.25 - door.y) < 1e-6,
      );
      expect(own).toBeTruthy();
      const hw = LAIR_FOOT[own!.tier].hw;
      for (const p of s) {
        expect(sample(p.x, p.y, 1).land).toBe(true);
        // Never up through its own lair's body (a trail may pass behind it).
        if (Math.abs(p.x - own!.x) < hw - 0.1)
          expect(p.y > own!.y - 0.1 || p.y < own!.y - LAIR_FOOT[own!.tier].up).toBe(true);
      }
    }
  });

  it("draws small props at a believable size next to the trees", () => {
    const h = (b: (typeof WORLD_BIOMES)[number], k: FloraKind) =>
      Math.max(...[0, 0.4, 0.8].map((r) => flora(b, k, r).h));
    for (const b of WORLD_BIOMES) {
      const tree = Math.min(...[0, 0.4, 0.8].map((r) => flora(b, "tree", r).h));
      expect(h(b, "mushroom"), b).toBeLessThanOrEqual(tree * 0.4);
      expect(h(b, "crystal"), b).toBeLessThanOrEqual(tree * 0.5);
      expect(h(b, "rock"), b).toBeLessThanOrEqual(tree * 0.4);
      expect(h(b, "bush"), b).toBeLessThanOrEqual(tree * 0.6);
      expect(h(b, "reeds"), b).toBeLessThanOrEqual(tree * 0.6);
    }
  });

  it("closes every lair doorway with a door, not a black hole", () => {
    for (const biome of WORLD_BIOMES)
      for (let i = 0; i < 4; i++) {
        const art = composeLair(fakeWildKey(biome, 500 + i), biome, (i % 3) as 0 | 1 | 2, null);
        // The old hole's deep tones (#120c12, #2a1c26) never appear: the
        // opening is closed by a lit door or curtain.
        let hole = 0;
        for (let k = 0; k < art.data.length; k += 4) {
          if (!art.data[k + 3]) continue;
          const rgb = (art.data[k]! << 16) | (art.data[k + 1]! << 8) | art.data[k + 2]!;
          if (rgb === 0x120c12 || rgb === 0x2a1c26) hole++;
        }
        expect(hole, `${biome} ${i}`).toBe(0);
      }
  });

  it("moves a den's lair off water onto dry ground, or leaves it out", () => {
    let moved = 0;
    for (let i = 0; i < 300; i++) {
      const x = 20 + ((i * 37) % 240);
      const y = 20 + ((i * 53) % 160);
      const at = lairSpot(features, x, y, 1);
      if (!at) continue;
      expect(lairWet(features, at.x, at.y, 1)).toBe(false);
      if (at.x !== x || at.y !== y) moved++;
    }
    expect(moved).toBeGreaterThan(0);
  });

  it("clears trees and rocks from under a den's lair in the Close terrain", () => {
    // Trees stand in the forest east of the jungle landmark; a den there clears them.
    const tx = cx + 1;
    const ty = cy + 1;
    const plain = paintTerrain(features, 2, tx, ty);
    const den = {
      x: ((tx + 0.5) * CHUNK) / ART_PX[2],
      y: ((ty + 0.6) * CHUNK) / ART_PX[2],
      tier: 1 as const,
    };
    const cleared = paintTerrain(features, 2, tx, ty, [den]);
    let diff = 0;
    for (let i = 0; i < plain.data.length; i += 4) if (plain.data[i] !== cleared.data[i]) diff++;
    // Same seed, same chunk: only the cleared footprint may change.
    const again = paintTerrain(features, 2, tx, ty, [den]);
    expect(Buffer.from(again.data).equals(Buffer.from(cleared.data))).toBe(true);
    expect(diff).toBeLessThan(CHUNK * CHUNK * 0.5);
  });

  it("draws Close fog as outlined cloud banks, nothing where the map is explored", () => {
    const cols = Math.ceil(WORLD_WIDTH / 4);
    const rows = Math.ceil(WORLD_HEIGHT / 4);
    const explored = new Float32Array(cols * rows).fill(1);
    const field = { cols, rows, cellTiles: 4, explored };
    const clear = paintFog(field, 2, cx, cy);
    let any = 0;
    for (let i = 3; i < clear.data.length; i += 4) if (clear.data[i]) any++;
    expect(any).toBe(0);
    explored.fill(0);
    const fogged = paintFog(field, 2, cx, cy);
    const colours = new Set<number>();
    let solid = 0;
    for (let i = 0; i < fogged.data.length; i += 4) {
      if (fogged.data[i + 3] !== 255) continue;
      solid++;
      colours.add((fogged.data[i]! << 16) | (fogged.data[i + 1]! << 8) | fogged.data[i + 2]!);
    }
    expect(solid).toBeGreaterThan(CHUNK * CHUNK * 0.95);
    // Hard-edged tones only (outline, belly, shade, body, crown): no dither, no blends.
    expect(colours.size).toBeLessThanOrEqual(5);
  });
});

describe("den trails (ADR-0066)", () => {
  // The demo snapshot's den set: 150 held wild dens per biome.
  const owners: Record<string, (typeof TRIBE_IDS)[number]> = {};
  for (const b of WORLD_BIOMES)
    for (let i = 0; i < 150; i++) owners[fakeWildKey(b, i)] = TRIBE_IDS[i % 3]!;
  const world = { x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT };
  const dens = new SnapshotDataSource(owners)
    .getRegion(world, 2)
    .dens.filter((d) => !d.landmark)
    .flatMap((d) => {
      const tier = lairTierOf(d);
      const at = lairSpot(features, d.x, d.y, tier);
      return at ? [{ x: at.x, y: at.y, tier }] : [];
    });
  const paths = lairSpurs(features, dens, world);
  const roadPts = features.roads
    .filter((r) => r.kind !== "ferry")
    .flatMap((r) => closeRoadPts(r, features));
  const landings = features.roads
    .filter((r) => r.kind === "ferry")
    .flatMap((r) => [r.pts[0]!, r.pts[r.pts.length - 1]!])
    .map((p) =>
      LANDMARKS.some((l) => Math.abs(l.x + 0.5 - p.x) < 0.1 && Math.abs(l.y + 0.5 - p.y) < 0.1)
        ? { x: p.x, y: p.y + 0.6 }
        : p,
    );
  const pathOf = (d: { x: number; y: number }) =>
    paths.find((p) => Math.abs(p[0]!.x - d.x) < 1e-9 && Math.abs(p[0]!.y - d.y - 0.25) < 1e-9);
  const nearestRoad = (p: { x: number; y: number }) =>
    Math.min(...roadPts.map((q) => Math.hypot(q.x - p.x, q.y - p.y)));

  /**
   * Whether any road or ferry landing can be walked to within TRAIL_REACH
   * over land clear of the shore band (ADR-0072; half-tile flood fill).
   */
  function roadReachable(d: { x: number; y: number }): boolean {
    const gap = shoreGap(TRAIL_HALF);
    if (waterWithin(d.x, d.y + 0.25, gap)) return false;
    const goals = [...roadPts, ...landings].filter(
      (q) => Math.abs(q.x - d.x) < TRAIL_REACH && Math.abs(q.y - d.y) < TRAIL_REACH,
    );
    const seen = new Set<string>();
    const queue: [number, number][] = [[Math.round(d.x * 2), Math.round(d.y * 2 + 1.5)]];
    while (queue.length > 0) {
      const [i, j] = queue.pop()!;
      const k = `${i},${j}`;
      if (seen.has(k) || Math.hypot(i / 2 - d.x, j / 2 - d.y) > TRAIL_REACH) continue;
      seen.add(k);
      if (waterWithin(i / 2, j / 2, gap)) continue;
      if (goals.some((q) => Math.hypot(q.x - i / 2, q.y - j / 2) < 0.5)) return true;
      queue.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
    }
    return false;
  }

  it("connects every den door to a road, unless no road can be walked to from it", () => {
    let joined = 0;
    for (const d of dens) {
      if (pathOf(d)) joined++;
      else expect(roadReachable(d), `den at ${d.x},${d.y}`).toBe(false);
    }
    expect(joined).toBeGreaterThan(dens.length * 0.95);
    // Remote dens (well over 5 tiles from any road) are among them.
    expect(dens.some((d) => nearestRoad(d) > 8 && pathOf(d))).toBe(true);
  }, 60_000);

  it("walks each trail over land, unbroken, out of the door and onto a road or path", () => {
    const trails = paths.filter(isTrail);
    expect(trails.length).toBeGreaterThan(20);
    const ends = [...roadPts, ...landings, ...lairSpurs(features, [], world).flat()];
    for (const t of trails) {
      const door = t[0]!;
      const end = t[t.length - 1]!;
      expect(Math.min(...ends.map((q) => Math.hypot(q.x - end.x, q.y - end.y)))).toBeLessThan(0.45);
      for (let k = 1; k < t.length; k++) {
        expect(sample(t[k]!.x, t[k]!.y, 1).land).toBe(true);
        expect(Math.hypot(t[k]!.x - t[k - 1]!.x, t[k]!.y - t[k - 1]!.y)).toBeLessThan(0.3);
        // Never back up through its own lair (the body stands just above the door).
        if (Math.abs(t[k]!.x - door.x) < 0.8)
          expect(t[k]!.y > door.y - 0.3 || t[k]!.y < door.y - 2.6).toBe(true);
      }
    }
  });

  it("is the same trail on every chunk and every rebuild of the map", () => {
    const again = lairSpurs(buildFeatures(), dens, world);
    expect(again).toEqual(paths);
    // A den's trail does not depend on which other dens are on the page.
    const remote = dens.find((d) => nearestRoad(d) > 8 && pathOf(d))!;
    const box = { x0: remote.x - 2, y0: remote.y - 2, x1: remote.x + 2, y1: remote.y + 2 };
    const alone = lairSpurs(buildFeatures(), [remote], box).find(
      (p) => p[0]!.x === remote.x && p[0]!.y === remote.y + 0.25,
    );
    expect(alone).toEqual(pathOf(remote));
  }, 60_000);

  it("paints trails on the Close roads layer, lighter than the roads", () => {
    const remote = dens.find((d) => nearestRoad(d) > 8 && pathOf(d))!;
    const t = pathOf(remote)!;
    const mid = t[Math.floor(t.length / 2)]!;
    const A = ART_PX[2];
    const cx = Math.floor((mid.x * A) / CHUNK);
    const cy = Math.floor((mid.y * A) / CHUNK);
    const buf = paintRoads(features, 2, cx, cy, [remote]);
    const bare = paintRoads(features, 2, cx, cy, []);
    const lum = (b: typeof buf, x: number, y: number) => {
      const i = ((y - cy * CHUNK) * CHUNK + (x - cx * CHUNK)) * 4;
      return b.data[i + 3]! > 0 ? b.data[i]! + b.data[i + 1]! + b.data[i + 2]! : -1;
    };
    const px = Math.floor(mid.x * A);
    const py = Math.floor(mid.y * A);
    expect(lum(buf, px, py)).toBeGreaterThan(0);
    expect(lum(bare, px, py)).toBe(-1);
  }, 60_000);
});

describe("shore clearance (ADR-0072)", () => {
  // Mikey 2026-12-31: roads and trails never overlap water; keep a clear shore
  // band (bridges excepted). The demo den set, as in the den trail tests.
  const owners: Record<string, (typeof TRIBE_IDS)[number]> = {};
  for (const b of WORLD_BIOMES)
    for (let i = 0; i < 150; i++) owners[fakeWildKey(b, i)] = TRIBE_IDS[i % 3]!;
  const world = { x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT };
  const dens = new SnapshotDataSource(owners)
    .getRegion(world, 2)
    .dens.filter((d) => !d.landmark)
    .flatMap((d) => {
      const tier = lairTierOf(d);
      const at = lairSpot(features, d.x, d.y, tier);
      return at ? [{ x: at.x, y: at.y, tier }] : [];
    });

  it("keeps every road, door path and trail centre line a shore band plus its width off still water", () => {
    for (const r of features.roads) {
      if (r.kind === "ferry") continue;
      const gap = shoreGap(r.kind === "track" ? 4 : 6);
      for (const p of closeRoadPts(r, features))
        expect(waterWithin(p.x, p.y, gap), `road at ${p.x},${p.y}`).toBe(false);
    }
    const paths = lairSpurs(features, dens, world);
    expect(paths.filter(isTrail).length).toBeGreaterThan(20);
    for (const t of paths) {
      const gap = shoreGap(isTrail(t) ? TRAIL_HALF : 3);
      for (let k = 0; k < t.length; k += 2)
        expect(waterWithin(t[k]!.x, t[k]!.y, gap), `path at ${t[k]!.x},${t[k]!.y}`).toBe(false);
    }
  }, 60_000);

  // Painted Close chunks: no opaque road or trail pixel lies on still water or
  // within SHORE_CLEAR px of it, nor on a river or its bank, except on a
  // bridge (planks) and the few px of road joining it.
  const A = ART_PX[2];
  const painted = new Map<string, Uint8ClampedArray>();
  const roadsAt = (cx: number, cy: number): Uint8ClampedArray => {
    const k = `${cx},${cy}`;
    let d = painted.get(k);
    if (!d) {
      d = paintRoads(features, 2, cx, cy, dens).data;
      painted.set(k, d);
    }
    return d;
  };
  function offenders(cx: number, cy: number) {
    // The chunk and its eight neighbours, so a bridge just over the edge counts.
    const W = CHUNK * 3;
    const ox = (cx - 1) * CHUNK;
    const oy = (cy - 1) * CHUNK;
    const road = new Uint8Array(W * W);
    for (let j = 0; j < 3; j++)
      for (let i = 0; i < 3; i++) {
        const b = roadsAt(cx + i - 1, cy + j - 1);
        for (let y = 0; y < CHUNK; y++)
          for (let x = 0; x < CHUNK; x++) {
            const k = (y * CHUNK + x) * 4;
            // Ferry dashes (pale, over the sea) are sea lanes, not roads.
            const ferry = b[k]! > 220 && b[k + 1]! > 235 && b[k + 2]! > 245;
            if (b[k + 3] === 255 && !ferry) road[(j * CHUNK + y) * W + i * CHUNK + x] = 1;
          }
      }
    const rv = riverField(features, A, ox, oy, W, W);
    // Bridge spans and the 16 px of road either side of them.
    const reach = new Int16Array(W * W).fill(-1);
    const queue: number[] = [];
    let planks = 0;
    for (let i = 0; i < W * W; i++)
      if (road[i] && rv.d[i]! < 2.5) {
        reach[i] = 0;
        queue.push(i);
        planks++;
      }
    for (let h = 0; h < queue.length; h++) {
      const i = queue[h]!;
      if (reach[i]! >= 16) continue;
      for (const n of [i - 1, i + 1, i - W, i + W])
        if (n >= 0 && n < W * W && road[n] && reach[n]! < 0) {
          reach[n] = reach[i]! + 1;
          queue.push(n);
        }
    }
    // Still water around the middle chunk.
    const M = SHORE_CLEAR;
    const LW = CHUNK + 2 * M;
    const land = new Uint8Array(LW * LW);
    for (let y = 0; y < LW; y++)
      for (let x = 0; x < LW; x++)
        land[y * LW + x] = sample((cx * CHUNK - M + x + 0.5) / A, (cy * CHUNK - M + y + 0.5) / A, 1)
          .land
          ? 1
          : 0;
    const bad: string[] = [];
    let pixels = 0;
    for (let y = 0; y < CHUNK; y++)
      for (let x = 0; x < CHUNK; x++) {
        const i = (CHUNK + y) * W + CHUNK + x;
        if (!road[i]) continue;
        pixels++;
        if (reach[i]! >= 0) continue;
        let wet = false;
        for (let dy = -M + 1; dy < M && !wet; dy++)
          for (let dx = -M + 1; dx < M && !wet; dx++)
            if (dx * dx + dy * dy < M * M && !land[(y + M + dy) * LW + x + M + dx]) wet = true;
        if (wet || rv.d[i]! < BANK_CLEAR)
          bad.push(`${wet ? "shore" : "bank"} ${(cx * CHUNK + x) / A},${(cy * CHUNK + y) / A}`);
      }
    return { bad, pixels, planks };
  }
  const chunkOf = (x: number, y: number) =>
    [Math.floor((x * A) / CHUNK), Math.floor((y * A) / CHUNK)] as const;

  it("paints no path pixel on water or the shore band in swamp, reef and river-crossing chunks", () => {
    // The swamp lake by the hamlet trail Mikey flagged (ADR-0066 shot): that
    // trail is still there, now well clear of the lake.
    const swamp = lairSpurs(features, dens, { x0: 24, y0: 36, x1: 29, y1: 40 }).find(
      (t) => isTrail(t) && Math.abs(t[0]!.x - 24.67) < 0.1 && Math.abs(t[0]!.y - 36.67) < 0.1,
    );
    expect(swamp).toBeDefined();
    const spots = {
      swampTrail: chunkOf(26.5, 37.5),
      swampLake: chunkOf(27.5, 38.5),
      swampCoast: chunkOf(21.2, 40.3),
      reefCoast: chunkOf(54, 107.3),
      riverBridge: chunkOf(62.1, 43.4),
      riverMouth: chunkOf(188.6, 116),
    };
    expect(sample(54, 107.3, 1).bi).toBe(WORLD_BIOMES.indexOf("reef"));
    let pixels = 0;
    let planks = 0;
    for (const [name, [cx, cy]] of Object.entries(spots)) {
      const o = offenders(cx, cy);
      expect(o.bad, name).toEqual([]);
      pixels += o.pixels;
      planks += o.planks;
    }
    // The spots do carry paths and bridges, so the check is not vacuous.
    expect(pixels).toBeGreaterThan(5000);
    expect(planks).toBeGreaterThan(200);
  }, 120_000);
});

describe("labels", () => {
  const measure = (r: LabelReq) => ({ w: r.text.length * 8, h: 12 });
  const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  it("never overlaps and keeps the higher priority label when crowded", () => {
    const reqs: LabelReq[] = [];
    for (let i = 0; i < 80; i++)
      reqs.push({
        id: `l${i}`,
        text: `Place ${i}`,
        kind: "village",
        x: 100 + (i % 10) * 30,
        y: 100 + Math.floor(i / 10) * 14,
        prio: i,
        icon: [96 + (i % 10) * 30, 92 + Math.floor(i / 10) * 14, 8, 8],
      });
    const placed = placeLabels(reqs, measure, { w: 800, h: 600 });
    for (let i = 0; i < placed.length; i++)
      for (let j = i + 1; j < placed.length; j++)
        expect(overlaps(placed[i]!, placed[j]!)).toBe(false);
    expect(placed.some((p) => p.id === "l79")).toBe(true);
    expect(placed.length).toBeLessThan(80);
  });

  it("nudges a fixed biome title off a UI panel and back into view, never dropping it", () => {
    const reqs: LabelReq[] = [
      // Centred spot sits under the legend panel (bottom-left).
      { id: "bt:reef", text: "THE REEF", kind: "biome", x: 120, y: 520, prio: 100, fixed: true },
      // Centred spot hangs off the right edge.
      {
        id: "bt:highlands",
        text: "THE HIGHLANDS",
        kind: "biome",
        x: 780,
        y: 120,
        prio: 100,
        fixed: true,
      },
      // Clear centred spot: stays exactly on its anchor.
      {
        id: "bt:jungle",
        text: "THE JUNGLE",
        kind: "biome",
        x: 400,
        y: 300,
        prio: 100,
        fixed: true,
      },
    ];
    const legend: [number, number, number, number] = [12, 442, 262, 148];
    const placed = placeLabels(reqs, measure, { w: 800, h: 600 }, [legend]);
    expect(placed.map((p) => p.id).sort()).toEqual(["bt:highlands", "bt:jungle", "bt:reef"]);
    const reef = placed.find((p) => p.id === "bt:reef")!;
    expect(overlaps(reef, { x: legend[0], y: legend[1], w: legend[2], h: legend[3] })).toBe(false);
    const highlands = placed.find((p) => p.id === "bt:highlands")!;
    expect(highlands.x + highlands.w).toBeLessThanOrEqual(798);
    const jungle = placed.find((p) => p.id === "bt:jungle")!;
    expect(jungle.x).toBe(400 - jungle.w / 2);
    expect(jungle.y).toBe(300 - jungle.h / 2);
  });

  it("puts Close-view names under their lair and never on another sprite", () => {
    const lairs: [number, number, number, number][] = [
      [100, 100, 80, 60],
      [100, 166, 80, 60],
    ];
    const reqs: LabelReq[] = [
      {
        id: "a",
        text: "Howlfall +1",
        kind: "den",
        x: 140,
        y: 164,
        prio: 5,
        icon: lairs[0]!,
        below: true,
      },
      {
        id: "b",
        text: "Glowglade",
        kind: "den",
        x: 300,
        y: 164,
        prio: 4,
        icon: [260, 100, 80, 60],
        below: true,
      },
    ];
    const placed = placeLabels(reqs, measure, { w: 600, h: 400 }, [lairs[1]!]);
    const b = placed.find((p) => p.id === "b")!;
    expect(b.y).toBeGreaterThanOrEqual(160);
    expect(Math.abs(b.x + b.w / 2 - 300)).toBeLessThanOrEqual(1);
    for (const p of placed)
      for (const l of lairs)
        expect(overlaps(p, { x: l[0], y: l[1], w: l[2], h: l[3] }), p.id).toBe(false);
  });

  it("keeps labels off blocked UI areas and inside the view", () => {
    const reqs: LabelReq[] = [
      { id: "a", text: "Grand Souk", kind: "city", x: 20, y: 20, prio: 1, icon: [16, 10, 8, 10] },
    ];
    const placed = placeLabels(reqs, measure, { w: 400, h: 300 }, [[0, 0, 200, 60]]);
    expect(placed).toEqual([]);
    const free = placeLabels(reqs, measure, { w: 400, h: 300 });
    expect(free).toHaveLength(1);
    expect(free[0]!.x).toBeGreaterThanOrEqual(2);
  });
});

describe("map data source", () => {
  const owners: Record<string, (typeof TRIBE_IDS)[number]> = {
    "github.com": "mossborn",
    "youtube.com": "emberclaw",
  };
  for (let i = 0; i < 400; i++) owners[fakeWildKey("jungle", i)] = TRIBE_IDS[i % 3]!;
  const source = new SnapshotDataSource(owners);

  it("aggregates tribe counts per cell at World and Region, individual dens only at Close", () => {
    const world = source.getRegion({ x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT }, 0);
    expect(world.dens).toEqual([]);
    const total = world.cells.reduce((s, c) => s + c.total, 0);
    expect(total).toBe(402);
    for (const c of world.cells) expect(c.counts[0] + c.counts[1] + c.counts[2]).toBe(c.total);
    const close = source.getRegion({ x0: 120, y0: 105, x1: 140, y1: 125 }, 2);
    expect(close.cells).toEqual([]);
    expect(close.dens.length).toBeGreaterThan(0);
    for (const d of close.dens) {
      expect(d.x).toBeGreaterThanOrEqual(120);
      expect(d.x).toBeLessThanOrEqual(140);
    }
    expect(source.tribeShares().reduce((a, b) => a + b, 0)).toBe(100);
    expect(source.ownerOf("youtube.com")).toBe("emberclaw");
    expect(source.ownerOf("nope.example")).toBeNull();
  });

  it("exposes the real strength tier on each den point, defaulting to 0 (ADR-0104)", () => {
    const key = fakeWildKey("jungle", 0);
    const tiers = { [key]: 2 as const };
    const withTiers = new SnapshotDataSource({ [key]: "mossborn" }, tiers);
    const bounds = { x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT };
    expect(withTiers.getRegion(bounds, 2).dens.find((d) => d.key === key)?.tier).toBe(2);
    // Owners only (an older snapshot without tiers) still read, with tier 0.
    withTiers.setOwners({ [key]: "mossborn" });
    expect(withTiers.getRegion(bounds, 2).dens.find((d) => d.key === key)?.tier).toBe(0);
  });

  it("sizes lairs from the real tier when the snapshot has one, else from weight (ADR-0058)", () => {
    expect(lairTierOf({ weight: 0.99, tier: 0, hasTier: true })).toBe(0);
    expect(lairTierOf({ weight: 0, tier: 1, hasTier: true })).toBe(1);
    expect(lairTierOf({ weight: 0, tier: 2, hasTier: true })).toBe(1);
    expect(lairTierOf({ weight: 0, tier: 3, hasTier: true })).toBe(2);
    expect(lairTierOf({ weight: 0.1, tier: 0 })).toBe(0);
    expect(lairTierOf({ weight: 0.5, tier: 0, hasTier: false })).toBe(1);
    expect(lairTierOf({ weight: 0.9, tier: 0 })).toBe(2);
    const key = fakeWildKey("jungle", 0);
    const src = new SnapshotDataSource({ [key]: "mossborn" }, { [key]: 3 });
    const bounds = { x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT };
    const d = src.getRegion(bounds, 2).dens.find((p) => p.key === key)!;
    expect(d.hasTier).toBe(true);
    expect(lairTierOf(d)).toBe(2);
    src.setOwners({ [key]: "mossborn" });
    expect(src.getRegion(bounds, 2).dens.find((p) => p.key === key)!.hasTier).toBe(false);
  });

  it("places stable wild dens from the snapshot biome map (ADR-0135)", () => {
    const stable = `wilds:${"7e".repeat(32)}`;
    const src = new SnapshotDataSource(
      { [stable]: "mossborn" },
      { [stable]: 2 },
      { [stable]: "highlands" },
    );
    const bounds = { x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT };
    const point = src.getRegion(bounds, 2).dens.find((d) => d.key === stable);
    expect(point).toMatchObject({ biome: "highlands", tier: 2, tribe: "mossborn" });
    const expected = mapPositionFor(stable, "highlands");
    expect(point?.x).toBeCloseTo(expected.x);
    expect(point?.y).toBeCloseTo(expected.y);
    // Without a biome it cannot be placed and is skipped, not misplaced.
    expect(new SnapshotDataSource({ [stable]: "mossborn" }).getRegion(bounds, 2).dens).toEqual([]);
  });

  it("moves weather glyphs off placed labels, nearest free spot first (ADR-0059)", () => {
    const title = [100, 100, 200, 30] as const;
    const groups = [[260, 100, 66, 32] as const, [500, 500, 32, 32] as const];
    const [a, b] = placeGlyphs(groups, [title], { w: 800, h: 600 });
    const hit = (x: number, y: number, w: number, h: number) =>
      x < title[0] + title[2] && title[0] < x + w && y < title[1] + title[3] && title[1] < y + h;
    expect(hit(a![0], a![1], 66, 32)).toBe(false);
    // It moves only as far as it must, never past the search radius.
    expect(Math.abs(a![0] - 260) + Math.abs(a![1] - 100)).toBeLessThanOrEqual(96 * 2);
    // A glyph already clear stays put.
    expect(b).toEqual([500, 500]);
    // Two glyphs never stack on each other.
    const [c, d] = placeGlyphs(
      [
        [10, 10, 32, 32],
        [10, 10, 32, 32],
      ],
      [],
      { w: 800, h: 600 },
    );
    expect(c).toEqual([10, 10]);
    expect(d).not.toEqual([10, 10]);
  });

  it("caps Close-view dens per request, landmarks first", () => {
    const close = source.getRegion({ x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT }, 2);
    expect(close.dens.length).toBe(MAX_CLOSE_DENS);
    expect(close.truncated).toBe(true);
    expect(close.dens[0]!.landmark).not.toBeNull();
  });

  it("spreads dens that land on the same tile, deterministically", () => {
    const pts = Array.from({ length: 5 }, (_, i) => ({
      key: `k${i}`,
      biome: "jungle" as const,
      tribe: null,
      x: 100.5,
      y: 100.5,
      landmark: null,
      weight: 0,
      tier: 0 as const,
    }));
    const spread = spreadDens(pts);
    const keys = new Set(spread.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`));
    expect(keys.size).toBe(5);
    for (const p of spread) {
      expect(Math.floor(p.x)).toBe(100);
      expect(Math.floor(p.y)).toBe(100);
    }
    expect(spreadDens([...pts].reverse())).toEqual(expect.arrayContaining(spread));
  });

  it("derives territory from cell influence", () => {
    const cells = source.getRegion({ x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT }, 0).cells;
    const grid = influenceFrom(cells);
    const busiest = [...cells].sort((a, b) => b.total - a.total)[0]!;
    const t = territoryAt(grid, (busiest.col + 0.5) * CELL_TILES, (busiest.row + 0.5) * CELL_TILES);
    expect(t.tribe).toBeGreaterThanOrEqual(0);
    expect(territoryAt(grid, 2, 2).tribe).toBe(-1);
  });
});

describe("search", () => {
  it("finds landmarks by name or domain, curated sites and places", () => {
    expect(searchNames({ places: features.places }, "forkdeep")[0]?.title).toBe("Forkdeep");
    expect(searchNames({ places: features.places }, "github.com")[0]?.denKey).toBe("github.com");
    const place = features.places[3]!;
    expect(
      searchNames({ places: features.places }, place.name).some((r) => r.title === place.name),
    ).toBe(true);
    expect(searchNames({ places: features.places }, "")).toEqual([]);
  });

  it("shows a typed long-tail site only where the player has explored, on the device", async () => {
    const keyFor = async () => fakeWildKey("reef", 1);
    const hidden = await resolveTypedSite("my-tiny-blog.example", () => false, keyFor);
    expect(hidden?.kind).toBe("unexplored");
    expect(Number.isNaN(hidden?.x)).toBe(true);
    const shown = await resolveTypedSite("my-tiny-blog.example", () => true, keyFor);
    expect(shown?.kind).toBe("visited");
    expect(Number.isFinite(shown?.x)).toBe(true);
    expect(await resolveTypedSite("not a domain", () => true, keyFor)).toBeNull();
    const stable = `wilds:${"7e".repeat(32)}`;
    const typed = await resolveTypedSite(
      "my-tiny-blog.example",
      () => true,
      async () => stable,
      async () => ({ domain: "my-tiny-blog.example", biome: "highlands", tier: "wilds" }),
    );
    const expected = mapPositionFor(stable, "highlands");
    expect(typed).toMatchObject({ kind: "visited", biome: "highlands", denKey: stable });
    expect(typed?.x).toBeCloseTo(expected.x);
    expect(typed?.y).toBeCloseTo(expected.y);
  });
});

/** Every opaque pixel must connect (8-neighbour) to the ground rows: no floating parts. */
function floating(art: { w: number; h: number; data: Uint8ClampedArray; anchorY: number }): number {
  const { w, h, data } = art;
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  for (let y = Math.max(0, art.anchorY - 2); y < h; y++)
    for (let x = 0; x < w; x++)
      if (data[(y * w + x) * 4 + 3]) {
        seen[y * w + x] = 1;
        stack.push(y * w + x);
      }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    const y = (i / w) | 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (!seen[j] && data[j * 4 + 3]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
  }
  let lost = 0;
  for (let i = 0; i < w * h; i++) if (data[i * 4 + 3] && !seen[i]) lost++;
  return lost;
}

describe("lair kit", () => {
  const tribes = [null, "mossborn", "emberclaw", "tidewalkers"] as const;

  it("is deterministic per den key", () => {
    const a = composeLair(fakeWildKey("swamp", 7), "swamp", 1, "mossborn");
    const b = composeLair(fakeWildKey("swamp", 7), "swamp", 1, "mossborn");
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
    expect(a.parts).toEqual(b.parts);
  });

  it("has no floating pieces in any biome, tier or tribe (attach-or-drop)", () => {
    for (const biome of WORLD_BIOMES)
      for (let i = 0; i < 24; i++) {
        const art = composeLair(fakeWildKey(biome, i), biome, (i % 3) as 0 | 1 | 2, tribes[i % 4]!);
        expect(floating(art), `${biome} #${i} ${art.parts.join(",")}`).toBe(0);
        expect(LAIR_BASES[biome]).toContain(art.parts[0]);
      }
  });

  it("draws a lair for every biome, the same pixels for the same den (ADR-0067)", () => {
    for (const biome of WORLD_BIOMES) {
      expect(LAIR_BASES[biome].length, biome).toBeGreaterThan(0);
      for (let i = 0; i < 6; i++) {
        const key = fakeWildKey(biome, 900 + i);
        const a = composeLair(key, biome, (i % 3) as 0 | 1 | 2, null);
        const b = composeLair(key, biome, (i % 3) as 0 | 1 | 2, null);
        expect(a.w * a.h, `${biome} ${i}`).toBeGreaterThan(0);
        expect(LAIR_BASES[biome]).toContain(a.parts[0]);
        expect(Buffer.from(a.data).equals(Buffer.from(b.data)), `${biome} ${i}`).toBe(true);
      }
    }
  });

  it("gives the swamp nest a shaded tunnel mouth, dark but not a black hole (ADR-0067)", () => {
    const tunnel = [0x4e3f2b, 0x3d3224, 0x31291f, 0x2a251d];
    let nests = 0;
    for (let i = 0; i < 80 && nests < 6; i++) {
      const art = composeLair(fakeWildKey("swamp", i), "swamp", (i % 3) as 0 | 1 | 2, null);
      if (art.parts[0] !== "reed-nest") continue;
      nests++;
      expect(art.parts).toContain("mud-mound");
      expect(art.parts).toContain("reed-heap");
      expect(art.parts).toContain("nest-tunnel");
      const seen = new Set<number>();
      for (let k = 0; k < art.data.length; k += 4) {
        if (!art.data[k + 3]) continue;
        const rgb = (art.data[k]! << 16) | (art.data[k + 1]! << 8) | art.data[k + 2]!;
        if (tunnel.includes(rgb)) seen.add(rgb);
        // Nothing in the mouth goes near black (the old hole was #120c12).
        expect(rgb === 0x120c12 || rgb === 0x2a1c26, `swamp ${i}`).toBe(false);
      }
      // Depth reads as at least three receding tones, down to the deepest.
      expect(seen.size, `swamp ${i}`).toBeGreaterThanOrEqual(3);
      expect(seen.has(0x2a251d), `swamp ${i}`).toBe(true);
    }
    expect(nests).toBeGreaterThan(0);
  });

  it("plants a banner only on held dens and grows with the tier", () => {
    const key = fakeWildKey("highlands", 3);
    const held = composeLair(key, "highlands", 1, "emberclaw");
    const wild = composeLair(key, "highlands", 1, null);
    expect(held.parts).toContain("banner-cloth");
    expect(wild.parts).not.toContain("banner-cloth");
    const small = composeLair(key, "highlands", 0, null);
    const big = composeLair(key, "highlands", 2, null);
    expect(big.body.x1 - big.body.x0).toBeGreaterThan(small.body.x1 - small.body.x0);
    expect(tierFor(10)).toBe(0);
    expect(tierFor(50)).toBe(1);
    expect(tierFor(90)).toBe(2);
  });

  it("rarely makes near-duplicates within a biome", () => {
    for (const biome of WORLD_BIOMES) {
      const arts = Array.from({ length: 40 }, (_, i) =>
        composeLair(fakeWildKey(biome, 100 + i), biome, 1, null),
      );
      let pairs = 0;
      let near = 0;
      for (let i = 0; i < arts.length; i++)
        for (let j = i + 1; j < arts.length; j++) {
          const a = arts[i]!;
          const b = arts[j]!;
          pairs++;
          // Align on the anchor and count differing pixels over the union box
          // (lairs are 64-112 px wide next to 48 px creatures, ADR-0049).
          let diff = 0;
          let area = 0;
          for (let y = -130; y < 14; y++)
            for (let x = -100; x < 100; x++) {
              const pa = pixel(a, a.anchorX + x, a.anchorY + y);
              const pb = pixel(b, b.anchorX + x, b.anchorY + y);
              if (!pa && !pb) continue;
              area++;
              if (pa !== pb) diff++;
            }
          if (diff / area < 0.08) near++;
        }
      expect(near / pairs, biome).toBeLessThan(0.02);
    }
  });

  it("composes a grand landmark per biome with no floating pieces", () => {
    for (const l of LANDMARKS.filter((_, i) => i % 4 === 0)) {
      const art = composeLandmark(l.domain, l.biome, "tidewalkers");
      expect(floating(art), l.name).toBe(0);
      expect(art.w).toBeGreaterThan(90);
      expect(art.parts).toContain("banner-cloth");
    }
  });
});

function pixel(a: { w: number; h: number; data: Uint8ClampedArray }, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= a.w || y >= a.h) return 0;
  const i = (y * a.w + x) * 4;
  if (!a.data[i + 3]) return 0;
  return (a.data[i]! << 16) | (a.data[i + 1]! << 8) | a.data[i + 2]!;
}

describe("den card", () => {
  it("names a curated site, keeps a wild den's site secret, and marks your own site private", () => {
    const curated = cardView(
      {
        kind: "den",
        key: "github.com",
        biome: "caverns",
        tribe: "mossborn",
        name: "Forkdeep",
        x: 1,
        y: 1,
        landmark: null,
        weight: 1,
      },
      null,
    );
    expect(curated.site).toEqual({ text: "github.com", private: false });
    expect(curated.actionable).toBe(true);
    expect(curated.actionSite).toBe("github.com");
    const wild = cardView(
      {
        kind: "den",
        key: fakeWildKey("reef", 2),
        biome: "reef",
        tribe: "emberclaw",
        name: "Coralkey",
        x: 1,
        y: 1,
        landmark: null,
        weight: 1,
      },
      null,
    );
    expect(wild.site).toBeNull();
    expect(wild.actionable).toBe(false);
    const mine = cardView(
      { kind: "here", key: fakeWildKey("reef", 2), biome: "reef", x: 1, y: 1 },
      "my-blog.example",
    );
    expect(mine.site).toEqual({ text: "my-blog.example", private: true });
    expect(mine.actionSite).toBe("my-blog.example");
    const hamlet = cardView({ kind: "hamlet", place: features.places[0]!, x: 1, y: 1 }, null);
    expect(hamlet.actionable).toBe(false);
  });

  it("builds the last-battle text view for the den card (ADR-0105)", () => {
    const log = {
      v: 1,
      winner: "attacker" as const,
      rounds: 1,
      fighters: [
        { id: "c1", side: "attacker" as const, speciesId: "bognewt" as const, maxHp: 20 },
        { id: "c2", side: "defender" as const, speciesId: "glowmoth" as const, maxHp: 18 },
      ],
      hits: [[1, 0, 1, 5, 13] as [number, number, number, number, number]],
    };
    const taken = lastBattleView({
      denKey: "github.com",
      winner: "attacker",
      flipped: true,
      attackerTribe: "mossborn",
      defenderTribe: "emberclaw",
      createdAt: "2027-01-01T00:00:00.000Z",
      log,
    });
    expect(taken?.title).toBe("Mossborn took the den from Emberclaw.");
    expect(taken?.lines[0]).toBe("Attackers: Attacker bognewt vs Defenders: Defender glowmoth.");
    expect(taken?.lines.at(-1)).toBe("Attackers win in 1 round.");

    const held = lastBattleView({
      denKey: "github.com",
      winner: "defender",
      flipped: false,
      attackerTribe: "mossborn",
      defenderTribe: "emberclaw",
      createdAt: "2027-01-01T00:00:00.000Z",
      log: { ...log, winner: "defender", hits: [] },
    });
    expect(held?.title).toBe("Emberclaw held the den against Mossborn.");
    expect(held?.lines.at(-1)).toBe("Defenders hold in 1 round.");

    // A malformed log leaves the card in its error state instead of drawing nonsense.
    expect(
      lastBattleView({
        denKey: "github.com",
        winner: "attacker",
        flipped: true,
        attackerTribe: "mossborn",
        defenderTribe: "emberclaw",
        createdAt: "2027-01-01T00:00:00.000Z",
        log: { ...log, hits: [[1, 0, 9, 5, 13] as [number, number, number, number, number]] },
      }),
    ).toBeNull();
  });
});

describe("continents", () => {
  it("each biome has places inside its continent's box", () => {
    for (const biome of WORLD_BIOMES) {
      const c = CONTINENTS[biome];
      for (const p of features.places.filter((q) => q.biome === biome)) {
        expect(Math.abs(p.x - c.cx)).toBeLessThan(c.rx * 1.4);
        expect(Math.abs(p.y - c.cy)).toBeLessThan(c.ry * 1.4);
      }
    }
  });
});
