import {
  hashString,
  type SiteInfo,
  WORLD_BIOMES,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from "@wildweb/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createVisitRecorder, FOG_KEY } from "../src/fog";
import { lairSpurs } from "../src/hub/atlas/close/spurs";
import { SnapshotDataSource } from "../src/hub/atlas/datasource";
import { buildFeatures } from "../src/hub/atlas/features";
import { composeLair, lairTierOf } from "../src/hub/atlas/lairs/kit";
import { lairSpot, lairWet } from "../src/hub/atlas/places";
import { searchNames } from "../src/hub/atlas/search";
import { sample } from "../src/hub/atlas/terrain";
import {
  clearVisitedPlaces,
  decodeVisited,
  readVisitedPlaces,
  rememberVisitedPlace,
  VISITED_PLACES_KEY,
  VISITED_PLACES_MAX,
} from "../src/visited-places";
import { MemoryKeyValueStore } from "./fakes";

// ADR-0077: every site the player visited is a place on their own map.

function wildKey(biome: string, i: number): string {
  let hex = "";
  for (let k = 0; k < 8; k++)
    hex += hashString(`vp:${biome}:${i}:${k}`).toString(16).padStart(8, "0");
  return `wilds:${biome}:${hex}`;
}

const site = (domain: string): SiteInfo => ({ domain, biome: "swamp", tier: "wilds" });

afterEach(() => vi.restoreAllMocks());

describe("visited places store (ADR-0077)", () => {
  it("keeps the most recent first, caps at VISITED_PLACES_MAX and dedupes", async () => {
    const store = new MemoryKeyValueStore();
    for (let i = 0; i < VISITED_PLACES_MAX + 40; i++)
      await rememberVisitedPlace(
        store,
        site(`site-${i}.example`),
        wildKey("swamp", i),
        "swamp",
        i * 1000,
      );
    let list = await readVisitedPlaces(store);
    expect(list).toHaveLength(VISITED_PLACES_MAX);
    expect(list[0]?.name).toBe(`site-${VISITED_PLACES_MAX + 39}.example`);
    expect(list.some((e) => e.name === "site-0.example")).toBe(false);
    // A revisit moves the site to the front without duplicating it.
    await rememberVisitedPlace(
      store,
      site("site-100.example"),
      wildKey("swamp", 100),
      "swamp",
      9e9,
    );
    list = await readVisitedPlaces(store);
    expect(list[0]?.name).toBe("site-100.example");
    expect(list.filter((e) => e.name === "site-100.example")).toHaveLength(1);
    expect(list).toHaveLength(VISITED_PLACES_MAX);
  });

  it("does not rewrite on a quick revisit", async () => {
    const store = new MemoryKeyValueStore();
    expect(
      await rememberVisitedPlace(store, site("a.example"), wildKey("swamp", 1), "swamp", 1000),
    ).toBe(true);
    expect(
      await rememberVisitedPlace(store, site("a.example"), wildKey("swamp", 1), "swamp", 5000),
    ).toBe(false);
  });

  it("clears completely, and drops malformed records", async () => {
    const store = new MemoryKeyValueStore();
    await rememberVisitedPlace(store, site("a.example"), wildKey("swamp", 1), "swamp", 1);
    await clearVisitedPlaces(store);
    expect(store.data.has(VISITED_PLACES_KEY)).toBe(false);
    expect(await readVisitedPlaces(store)).toEqual([]);
    expect(
      decodeVisited({
        v: 1,
        places: [
          ["x.example", "wilds:moon:zz", 1, "swamp"],
          ["y.example", "y.example", 1, "moon"],
          5,
          null,
        ],
      }),
    ).toEqual([]);
    expect(decodeVisited("junk")).toEqual([]);
  });

  it("a real visit records the place on the device and sends nothing", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    const store = new MemoryKeyValueStore();
    const record = createVisitRecorder(store);
    await record({ domain: "freebuff.com", biome: "swamp", tier: "wilds" });
    await record({ domain: "github.com", biome: "caverns", tier: "curated" });
    const list = await readVisitedPlaces(store);
    expect(list.map((e) => e.name)).toEqual(["github.com", "freebuff.com"]);
    expect(list[0]?.key).toBe("github.com");
    expect(list[1]?.key.startsWith("wilds:swamp:")).toBe(true);
    // The fog stays site-free; only the visited list names sites, and only locally.
    expect(JSON.stringify(store.data.get(FOG_KEY))).not.toContain("freebuff");
    // Building the map's places from it is local too.
    const source = new SnapshotDataSource();
    source.setVisited(list.map((e) => ({ key: e.key, name: e.name, biome: e.biome })));
    source.getRegion({ x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT }, 2);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("unclaimed places on the map (ADR-0077)", () => {
  const world = { x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT };

  it("visited sites nobody holds become unclaimed places; held ones stay dens", () => {
    const held = wildKey("swamp", 1);
    const open = wildKey("swamp", 2);
    const source = new SnapshotDataSource({ [held]: "mossborn" });
    source.setVisited([
      { key: held, name: "held.example" },
      { key: open, name: "open.example" },
    ]);
    const close = source.getRegion(world, 2).dens;
    expect(close.filter((d) => d.key === held)).toHaveLength(1);
    expect(close.find((d) => d.key === held)?.unclaimed).toBeFalsy();
    expect(close.find((d) => d.key === open)).toMatchObject({ unclaimed: true, tribe: null });
    const region = source.getRegion(world, 1);
    expect(region.places.map((p) => p.key)).toEqual([open]);
    expect(source.getRegion(world, 0).places).toEqual([]);
    // Unclaimed places never count as territory.
    expect(source.tribeShares()).toEqual([100, 0, 0]);
  });

  it("places a stable den key (ADR-0135) in the biome remembered with it", () => {
    const stable = `wilds:${"ab".repeat(32)}`;
    const source = new SnapshotDataSource();
    source.setVisited([{ key: stable, name: "stable.example", biome: "jungle" }]);
    expect(source.visitedPlaces()[0]).toMatchObject({ biome: "jungle", unclaimed: true });
  });

  it("search finds visited places by name", () => {
    const source = new SnapshotDataSource();
    source.setVisited([{ key: wildKey("swamp", 3), name: "freebuff.com" }]);
    const hits = searchNames({ places: [], visited: source.visitedPlaces() }, "freeb");
    expect(hits[0]).toMatchObject({ kind: "visited", title: "freebuff.com" });
  });

  it("the unclaimed lair is the site's future lair: deterministic, no banner, with a signpost", () => {
    for (const biome of WORLD_BIOMES) {
      const key = wildKey(biome, 7);
      const a = composeLair(key, biome, 1, null, true);
      const b = composeLair(key, biome, 1, null, true);
      expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
      expect(a.parts).toContain("sign-post");
      expect(a.parts).not.toContain("banner-cloth");
      expect(a.door).toBeDefined();
      // Same structure as the held lair it will become (same base part first).
      expect(composeLair(key, biome, 1, "emberclaw").parts[0]).toBe(a.parts[0]);
      // Held dens keep today's look.
      expect(composeLair(key, biome, 1, null).parts).not.toContain("sign-post");
    }
  }, 30_000);

  it("no unclaimed lair or its trail stands on water", () => {
    const features = buildFeatures();
    const source = new SnapshotDataSource();
    const visited = WORLD_BIOMES.flatMap((b) =>
      Array.from({ length: 40 }, (_, i) => ({ key: wildKey(b, i), name: `${b}-${i}.example` })),
    );
    source.setVisited(visited);
    const feet = source
      .getRegion(world, 2)
      .dens.filter((d) => d.unclaimed)
      .flatMap((d) => {
        const tier = lairTierOf(d);
        const at = lairSpot(features, d.x, d.y, tier);
        return at ? [{ x: at.x, y: at.y, tier }] : [];
      });
    expect(feet.length).toBeGreaterThan(40); // capped per request (MAX_CLOSE_PLACES)
    for (const f of feet) {
      expect(lairWet(features, f.x, f.y, f.tier)).toBe(false);
      expect(sample(f.x, f.y, 1).land).toBe(true);
    }
    for (const path of lairSpurs(features, feet, world))
      for (const p of path) expect(sample(p.x, p.y, 1).land, `trail at ${p.x},${p.y}`).toBe(true);
  }, 60_000);
});
