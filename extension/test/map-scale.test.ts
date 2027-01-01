import {
  denCell,
  MAP_CLOSE_COLS,
  MAP_CLOSE_TILE_COUNT,
  MAP_FLAG_CONTESTED,
  MAP_TOP_DENS,
  type MapCloseCellWire,
  type MapCloseTile,
  type MapCuratedOwnersFile,
  type MapWorldCellWire,
  type MapWorldFile,
  mapKeyPrefix,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { badgeFor, DEN_SNAPSHOT_KEY, readStoredSnapshot } from "../src/dens";
import { TileDataSource } from "../src/hub/tile-source";
import {
  CURATED_OWNERS_MAX_AGE_MS,
  mergeOwnerSnapshot,
  refreshCuratedOwners,
  refreshMapFeeds,
  refreshWildBadges,
  takeRecentWildKeys,
  WILD_BADGE_KEY_LIMIT,
  WILD_BADGES_KEY,
  WILD_BADGES_MAX_AGE_MS,
} from "../src/map-feeds";
import { MemoryTileCache, pruneTileCache } from "../src/map-tile-cache";
import { rememberDenKey } from "../src/wild-keys";
import { MemoryKeyValueStore } from "./fakes";

const CLAN_A = "11111111-1111-4111-8111-111111111111";
const CLAN_B = "22222222-2222-4222-8222-222222222222";
const WILD_A = `wilds:${"ab".repeat(32)}`;
const NOW = Date.UTC(2027, 0, 1, 12);

function emptyTv(): number[] {
  return Array.from({ length: MAP_CLOSE_TILE_COUNT }, () => 0);
}

function worldFile(
  cells: MapWorldCellWire[],
  tv = emptyTv(),
  clans = [CLAN_A, CLAN_B],
): MapWorldFile {
  return { v: 1, clans, c: cells, tv };
}

function ownersFile(entries: MapCuratedOwnersFile["d"]): MapCuratedOwnersFile {
  return { v: 1, d: entries };
}

function fakeFetch(routes: Record<string, unknown>) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const impl: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init: init ?? undefined });
    const path = new URL(url).pathname;
    if (!(path in routes)) {
      return new Response("not found", { status: 404 });
    }
    return new Response(JSON.stringify(routes[path]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { impl, calls };
}

function tileFor(cell: number) {
  const tx = Math.floor((cell % 64) / 4);
  const ty = Math.floor(Math.floor(cell / 64) / 4);
  return { tx, ty, index: ty * MAP_CLOSE_COLS + tx };
}

function closeCell(
  cell: number,
  total: number,
  top: MapCloseCellWire[10],
  roster: MapCloseCellWire[11],
  ver = 3,
): MapCloseCellWire {
  return [cell, total, 1, 0, 0, null, 0, 0, 0, ver, top, roster];
}

function closeTileFor(
  cell: number,
  rows: MapCloseCellWire[],
  clans = [CLAN_A, CLAN_B],
): { tile: MapCloseTile; ver: number; tx: number; ty: number; index: number } {
  const { tx, ty, index } = tileFor(cell);
  const ver = rows.reduce((sum, row) => sum + row[9], 0);
  return {
    tile: { v: 1, tx, ty, ver, clans, c: rows },
    ver,
    tx,
    ty,
    index,
  };
}

describe("TileDataSource (ADR-0132)", () => {
  it("calls an injected fetch as a plain function (browser fetch rejects a data source as this)", async () => {
    let calls = 0;
    const impl = function (this: unknown, input: RequestInfo | URL) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      calls++;
      const url = String(input);
      const body = url.endsWith("/owners") ? ownersFile([]) : worldFile([]);
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    } as typeof fetch;
    const source = new TileDataSource({
      apiUrl: "https://api.example",
      cache: new MemoryTileCache(),
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(await source.ensureWorld(true)).toBe(true);
    expect(calls).toBe(2);
  });

  it("loads the world and curated owners, computes shares and filters Region to top 80 plus flagged cells", async () => {
    const cells: MapWorldCellWire[] = [];
    for (let cell = 0; cell < 100; cell++) {
      cells.push([
        cell,
        cell === 0 ? 1 : 2 + (cell % 7),
        1,
        cell === 0 ? 0 : 1,
        0,
        cell % 2,
        1,
        cell === 0 ? 0 : 1,
        cell === 0 ? MAP_FLAG_CONTESTED : 0,
      ]);
    }
    const world = worldFile(cells);
    const owners = ownersFile([
      ["github.com", 0, 2],
      ["youtube.com", 1, 1],
    ]);
    const { impl, calls } = fakeFetch({
      "/map/v1/world": world,
      "/map/v1/owners": owners,
    });
    const source = new TileDataSource({
      apiUrl: "https://api.example",
      cache: new MemoryTileCache(),
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(await source.ensureWorld()).toBe(true);
    expect(source.hasWorld()).toBe(true);
    expect(source.heldCount()).toBe(cells.reduce((sum, row) => sum + row[1], 0));
    expect(source.ownerOf("github.com")).toBe("mossborn");
    expect(source.ownerOf("youtube.com")).toBe("emberclaw");
    expect(source.ownerOf("unknown.example")).toBeNull();
    expect(source.tribeShares()[0] + source.tribeShares()[1] + source.tribeShares()[2]).toBe(100);
    for (const call of calls) {
      expect(call.url).not.toContain("?");
      expect(new Headers(call.init?.headers).has("Authorization")).toBe(false);
      expect(call.init?.credentials).toBe("omit");
    }

    const full = source.getRegion({ x0: 0, y0: 0, x1: 256, y1: 160 }, 0);
    expect(full.cells).toHaveLength(100);
    const region = source.getRegion({ x0: 0, y0: 0, x1: 256, y1: 160 }, 1);
    expect(region.cells.length).toBeLessThanOrEqual(80);
    expect(region.cells.some((cell) => cell.col === 0 && cell.row === 0)).toBe(true);
    expect(region.truncated).toBe(true);
  });

  it("fetches versioned Close tiles with a cache, caps K=9 per cell and promotes own dens", async () => {
    const guardedKey = "github.com";
    const guardedBiome = "caverns";
    const actedBiome = "caverns";
    const guardedCell = denCell(guardedKey, guardedBiome) as number;
    let actedKey = "";
    for (let i = 0; i < 20000 && !actedKey; i++) {
      const candidate = `acted-${i}.example`;
      if (denCell(candidate, actedBiome) === guardedCell) actedKey = candidate;
    }
    expect(actedKey).not.toBe("");
    const cell = guardedCell;
    const top: MapCloseCellWire[10] = [
      ["youtube.com", 1, 2, 1, 0],
      ["reddit.com", 0, 1, 0, 0],
      ["wikipedia.org", 2, 0, null, 0],
      ["example.com", 0, 0, null, 0],
      ["example.net", 1, 0, null, 0],
      ["example.org", 0, 0, null, 0],
      ["iana.org", 1, 0, null, 0],
      ["w3.org", 0, 0, null, 0],
      ["ietf.org", 1, 0, null, 0],
    ];
    const roster: NonNullable<MapCloseCellWire[11]> = [
      [mapKeyPrefix(actedKey), 2, 1],
      ...top.map((d): [string, number, number] => [mapKeyPrefix(d[0]), d[1], d[2]]),
    ];
    const rows: MapCloseCellWire[] = [closeCell(cell, 12, top, roster, 3)];
    const tile = closeTileFor(cell, rows);
    const tv = emptyTv();
    tv[tile.index] = tile.ver;
    const world = worldFile(
      rows.map((row): MapWorldCellWire => [row[0], row[1], row[2], row[3], row[4], null, 0, 0, 0]),
      tv,
    );
    const { impl, calls } = fakeFetch({
      "/map/v1/world": world,
      "/map/v1/owners": ownersFile([]),
      [`/map/v1/close/${tile.tx}/${tile.ty}/${tile.ver}`]: tile.tile,
    });
    const cache = new MemoryTileCache();
    const source = new TileDataSource({
      apiUrl: "https://api.example",
      cache,
      fetchImpl: impl,
      now: () => NOW,
    });
    source.setPromotion({
      guarded: [{ key: guardedKey, biome: guardedBiome, tribe: "mossborn", tier: 2 }],
      acted: [{ key: actedKey, biome: actedBiome }],
      myClanId: CLAN_A,
    });
    const bounds = { x0: 0, y0: 0, x1: 256, y1: 160 };
    expect(await source.ensureView(bounds, 2)).toBe(true);
    const closeCalls = () => calls.filter((c) => c.url.includes("/map/v1/close/")).length;
    expect(closeCalls()).toBe(1);
    const region = source.getRegion(bounds, 2);
    const guardedDens = region.dens.filter((d) => d.key === guardedKey);
    expect(guardedDens).toHaveLength(1);
    expect(guardedDens[0]).toMatchObject({ tribe: "mossborn", tier: 2, hasTier: true });
    expect(region.dens.some((d) => d.key === actedKey && d.tribe === "tidewalkers")).toBe(true);
    expect(region.dens).toHaveLength(MAP_TOP_DENS);
    expect(region.dens[0]?.key).toBe(guardedKey);
    expect(region.dens.some((d) => d.key === actedKey)).toBe(true);
    expect(region.dens.some((d) => d.key === "reddit.com")).toBe(true);
    expect(region.dens.some((d) => d.key === "w3.org")).toBe(false);
    expect(region.truncated).toBe(true);

    // Second view call uses the cached immutable URL; no extra close request.
    expect(await source.ensureView(bounds, 2)).toBe(false);
    expect(closeCalls()).toBe(1);
    expect([...cache.rows.keys()].some((url) => url.includes(`/map/v1/close/${tile.tx}/`))).toBe(
      true,
    );
    for (const call of calls) {
      expect(call.url).not.toContain("?");
      expect(call.init?.credentials).toBe("omit");
    }
  });

  it("refetches a Close tile when its version changes", async () => {
    const cell = denCell("github.com", "caverns") as number;
    const info = tileFor(cell);
    const row = closeCell(cell, 1, [["github.com", 0, 1, null, 0]], null, 1);
    const tile1 = closeTileFor(cell, [row]);
    const tv1 = emptyTv();
    tv1[info.index] = tile1.ver;
    const routes: Record<string, unknown> = {
      "/map/v1/world": worldFile([[cell, 1, 1, 0, 0, null, 0, 0, 0]], tv1),
      "/map/v1/owners": ownersFile([]),
      [`/map/v1/close/${tile1.tx}/${tile1.ty}/${tile1.ver}`]: tile1.tile,
    };
    let current = routes;
    const calls: string[] = [];
    const impl: typeof fetch = async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      const body = current[new URL(url).pathname];
      return body === undefined
        ? new Response("not found", { status: 404 })
        : new Response(JSON.stringify(body), { status: 200 });
    };
    let now = NOW;
    const source = new TileDataSource({
      apiUrl: "https://api.example",
      cache: new MemoryTileCache(),
      fetchImpl: impl,
      now: () => now,
    });
    const bounds = { x0: 0, y0: 0, x1: 256, y1: 160 };
    await source.ensureView(bounds, 2);
    const row2 = closeCell(cell, 1, [["github.com", 0, 2, null, 0]], null, 2);
    const tile2 = closeTileFor(cell, [row2]);
    const tv2 = emptyTv();
    tv2[info.index] = tile2.ver;
    current = {
      "/map/v1/world": worldFile([[cell, 1, 1, 0, 0, null, 0, 0, 0]], tv2),
      "/map/v1/owners": ownersFile([]),
      [`/map/v1/close/${tile2.tx}/${tile2.ty}/${tile2.ver}`]: tile2.tile,
    };
    now += 61_000;
    expect(await source.ensureView(bounds, 2)).toBe(true);
    expect(calls.some((u) => u.includes(`/${tile2.ver}`))).toBe(true);
    const dens = source.getRegion(bounds, 2).dens;
    expect(dens.find((d) => d.key === "github.com")?.tier).toBe(2);
  });
});

describe("map badge feeds (ADR-0132 §2.6)", () => {
  it("caches the curated owners file and falls back to the cached copy on failure", async () => {
    const store = new MemoryKeyValueStore();
    const { impl, calls } = fakeFetch({
      "/map/v1/owners": ownersFile([["github.com", 0, 2]]),
    });
    const first = await refreshCuratedOwners({
      store,
      apiUrl: "https://api.example",
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(first).toEqual({
      fetchedAt: NOW,
      owners: { "github.com": "mossborn" },
      tiers: { "github.com": 2 },
    });
    expect(calls).toHaveLength(1);
    await refreshCuratedOwners({
      store,
      apiUrl: "https://api.example",
      fetchImpl: impl,
      now: () => NOW + CURATED_OWNERS_MAX_AGE_MS - 1,
    });
    expect(calls).toHaveLength(1);
    const stale = await refreshCuratedOwners({
      store,
      apiUrl: "https://api.example",
      fetchImpl: async () => new Response("down", { status: 500 }),
      now: () => NOW + CURATED_OWNERS_MAX_AGE_MS + 1,
    });
    expect(stale?.owners["github.com"]).toBe("mossborn");
    expect(
      badgeFor(
        { domain: "github.com", biome: "caverns", tier: "curated" },
        "github.com",
        mergeOwnerSnapshot(stale, null, NOW),
      ),
    ).toMatchObject({ text: "M" });
  });

  it("refreshes the 50 most recent wild keys from Close tiles hourly and merges them", async () => {
    const store = new MemoryKeyValueStore();
    const site = { domain: "example.org", biome: "reef" as const, tier: "wilds" as const };
    expect(await rememberDenKey(store, site, WILD_A, NOW - 1000, "reef")).toBe(true);
    const cell = denCell(WILD_A, "reef") as number;
    const info = tileFor(cell);
    const row = closeCell(cell, 1, [[WILD_A, 1, 2, null, 0]], [[mapKeyPrefix(WILD_A), 1, 2]], 4);
    const tile = closeTileFor(cell, [row]);
    const tv = emptyTv();
    tv[info.index] = tile.ver;
    const routes: Record<string, unknown> = {
      "/map/v1/world": worldFile([[cell, 1, 0, 1, 0, null, 0, 0, 0]], tv),
      "/map/v1/owners": ownersFile([["github.com", 0, 1]]),
      [`/map/v1/close/${tile.tx}/${tile.ty}/${tile.ver}`]: tile.tile,
    };
    const { impl, calls } = fakeFetch(routes);
    const cache = new MemoryTileCache();
    const first = await refreshWildBadges({
      store,
      apiUrl: "https://api.example",
      fetchImpl: impl,
      cache,
      now: () => NOW,
    });
    expect(first?.owners[WILD_A]).toBe("emberclaw");
    expect(first?.tiers[WILD_A]).toBe(2);
    expect(first?.biomes[WILD_A]).toBe("reef");
    expect(calls.some((c) => c.url.includes("/map/v1/close/"))).toBe(true);
    expect(calls.every((c) => !c.url.includes("?"))).toBe(true);
    expect(calls.every((c) => c.init?.credentials === "omit")).toBe(true);
    expect(calls.every((c) => !new Headers(c.init?.headers).has("Authorization"))).toBe(true);

    const before = calls.length;
    await refreshWildBadges({
      store,
      apiUrl: "https://api.example",
      fetchImpl: impl,
      cache,
      now: () => NOW + WILD_BADGES_MAX_AGE_MS - 1,
    });
    expect(calls.length).toBe(before);
    expect(store.data.get(WILD_BADGES_KEY)).toMatchObject({ owners: { [WILD_A]: "emberclaw" } });

    const merged = await refreshMapFeeds({
      store,
      apiUrl: "https://api.example",
      fetchImpl: impl,
      cache,
      now: () => NOW + 1000,
      forceCurated: true,
      forceWild: true,
    });
    expect(merged.snapshot.owners[WILD_A]).toBe("emberclaw");
    expect(merged.snapshot.owners["github.com"]).toBe("mossborn");
    expect((await readStoredSnapshot(store))?.owners[WILD_A]).toBe("emberclaw");
    expect(store.data.get(DEN_SNAPSHOT_KEY)).toEqual(merged.snapshot);
    expect(badgeFor(site, WILD_A, merged.snapshot)).toEqual({ text: "E", color: "#e0552b" });
  });

  it("keeps only the 50 most recently used wild keys and prunes the tile cache by age", async () => {
    const store = new MemoryKeyValueStore();
    for (let i = 0; i < WILD_BADGE_KEY_LIMIT + 5; i++) {
      const hex = i.toString(16).padStart(64, "0");
      const key = `wilds:${hex}`;
      const domain = `site${i}.example`;
      await rememberDenKey(
        store,
        { domain, biome: "jungle", tier: "wilds" },
        key,
        NOW + i * 1000,
        "jungle",
      );
    }
    const recent = await takeRecentWildKeys(store);
    expect(recent).toHaveLength(WILD_BADGE_KEY_LIMIT);
    expect(recent[0]?.lastUsed).toBeGreaterThan(recent.at(-1)?.lastUsed ?? 0);
    const rows = [
      { url: "a", at: 1, body: "x".repeat(10), bytes: 10 },
      { url: "b", at: 3, body: "x".repeat(10), bytes: 10 },
      { url: "c", at: 2, body: "x".repeat(10), bytes: 10 },
    ];
    expect(pruneTileCache(rows, 20).map((r) => r.url)).toEqual(["b", "c"]);
    expect(pruneTileCache(rows, 5).map((r) => r.url)).toEqual(["b"]);
    const memory = new MemoryTileCache();
    await memory.put("u", "body");
    expect(await memory.get("u")).toBe("body");
    expect(await memory.get("missing")).toBeNull();
  });
});
