import {
  closeTileOfCell,
  denCell,
  type MapCloseCellWire,
  type MapCloseDenWire,
  type MapCloseTile,
  type MapCuratedOwnersFile,
  type MapVillagePage,
  type MapWorldCellWire,
  type MapWorldFile,
  mapKeyPrefix,
  parseMapCloseTile,
  parseMapCuratedOwners,
  parseMapVillagePage,
  parseMapWorldFile,
  type TribeId,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createCaptureLogger } from "../src/logging";
import type { MapCache } from "../src/map";
import type { CreatureRecord, MapBackfillRow } from "../src/repository";
import { runScheduledTask } from "../src/scheduled";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const DAY = Date.UTC(2027, 0, 1);
const GAME_SEED = "test-game-seed";
const PEPPER = "test-wilds-secret-pepper-0123456789abcdef";

class MemoryMapCache implements MapCache {
  readonly entries = new Map<string, Response>();

  async match(request: Request): Promise<Response | null> {
    const hit = this.entries.get(request.url);
    return hit ? hit.clone() : null;
  }

  async put(request: Request, response: Response): Promise<void> {
    this.entries.set(request.url, response.clone());
  }
}

function setup(options: { cache?: MapCache | null } = {}) {
  const nowMs = DAY;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  const principals = new Map([
    ["token-user", { userId: "user-1", displayName: "Ada" }],
    ["token-other", { userId: "user-2", displayName: null }],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: GAME_SEED,
    now,
    domainResolver: async () => "no_records",
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    mapCache: options.cache ?? null,
  });
  const env = {
    EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN,
    WILDS_SECRET_PEPPER: PEPPER,
  };
  async function seedPlayer(userId: string, tribe: TribeId = "mossborn"): Promise<CreatureRecord> {
    await repository.createProfileIfMissing(userId, "Fixture");
    await repository.pickTribe(userId, tribe);
    const creature: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId: userId,
      speciesId: "bognewt",
      stats: { vigor: 6, bite: 4, guard: 6, wits: 4 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(DAY).toISOString(),
    };
    repository.creatures.push(creature);
    return creature;
  }
  function request(path: string, init: RequestInit = {}, token: string | null = null) {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return app.request(path, { ...init, headers }, env);
  }
  function postJson(path: string, body: unknown, token: string | null = "token-user") {
    return request(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      token,
    );
  }
  return { repository, request, postJson, seedPlayer };
}

describe("map files (ADR-0132)", () => {
  it("serves world, close, village and curated owners from stored cells without auth", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    const guarded = await ctx.postJson("/guard", {
      domain: "youtube.com",
      creatureId: mine.id,
    });
    expect(guarded.status).toBe(200);

    const me = await ctx.request("/me", {}, "token-user");
    expect(((await me.json()) as { guardedDens: unknown[] }).guardedDens).toEqual([
      { domain: "youtube.com", biome: "jungle", ownerTribe: "mossborn", tier: 1 },
    ]);

    const cell = denCell("youtube.com", "jungle") as number;
    const tile = closeTileOfCell(cell);

    const worldRes = await ctx.request("/map/v1/world");
    expect(worldRes.status).toBe(200);
    expect(worldRes.headers.get("Cache-Control")).toBe("public, max-age=60");
    const worldText = await worldRes.text();
    expect(worldText).not.toContain("youtube.com");
    expect(worldText).not.toContain("user-1");
    const world = parseMapWorldFile(JSON.parse(worldText));
    expect(world).not.toBeNull();
    const worldCell = world?.c.find((row) => row[0] === cell);
    expect(worldCell).toMatchObject([cell, 1, 1, 0, 0, null, 0, 0, 0]);
    const tileVer = world?.tv[tile.index] as number;
    expect(tileVer).toBeGreaterThan(0);

    const closeRes = await ctx.request(`/map/v1/close/${tile.tx}/${tile.ty}/${tileVer}`);
    expect(closeRes.status).toBe(200);
    expect(closeRes.headers.get("Cache-Control")).toContain("immutable");
    const closeJson = await closeRes.json();
    const close = parseMapCloseTile(closeJson);
    expect(close?.ver).toBe(tileVer);
    const closeCell = close?.c.find((row) => row[0] === cell);
    expect(closeCell?.[10]).toEqual([["youtube.com", 0, 1, null, 0]]);
    expect(closeCell?.[11]).toEqual([[mapKeyPrefix("youtube.com"), 0, 1]]);
    const cellVer = closeCell?.[9] as number;

    const villageRes = await ctx.request(`/map/v1/village/${cell}/0/${cellVer}`);
    expect(villageRes.status).toBe(200);
    expect(villageRes.headers.get("Cache-Control")).toContain("immutable");
    const village = parseMapVillagePage(await villageRes.json());
    expect(village?.d).toEqual([["youtube.com", 0, 1, null, 0]]);

    const ownersRes = await ctx.request("/map/v1/owners");
    expect(ownersRes.status).toBe(200);
    expect(ownersRes.headers.get("Cache-Control")).toBe("public, max-age=600");
    const owners = parseMapCuratedOwners(await ownersRes.json());
    expect(owners?.d).toContainEqual(["youtube.com", 0, 1]);

    // Query strings are ignored and never stored in a cache key.
    const withQuery = await ctx.request(
      `/map/v1/close/${tile.tx}/${tile.ty}/${tileVer}?domain=secret`,
    );
    expect(withQuery.status).toBe(200);
    expect(await withQuery.json()).toEqual(closeJson);

    // Stale versions, unknown wards and out-of-range tiles are not found.
    const stale = await ctx.request(`/map/v1/close/${tile.tx}/${tile.ty}/${tileVer + 1}`);
    expect(stale.status).toBe(404);
    expect(stale.headers.get("Cache-Control")).toBe("no-store");
    expect((await ctx.request(`/map/v1/village/${cell}/1/${cellVer}`)).status).toBe(404);
    expect((await ctx.request("/map/v1/close/99/0/1")).status).toBe(404);
    expect((await ctx.request("/map/v1/village/9999/0/1")).status).toBe(404);
  });

  it("stores map files in the Cache API and serves immutable hits", async () => {
    const cache = new MemoryMapCache();
    const ctx = setup({ cache });
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    await ctx.postJson("/guard", { domain: "youtube.com", creatureId: mine.id });
    let worldCalls = 0;
    const original = ctx.repository.mapWorld.bind(ctx.repository);
    ctx.repository.mapWorld = async () => {
      worldCalls += 1;
      return original();
    };
    const first = await ctx.request("/map/v1/world");
    expect(first.status).toBe(200);
    expect(first.headers.get("X-Map-Cache")).toBe("miss");
    const second = await ctx.request("/map/v1/world?ignored=1");
    expect(second.status).toBe(200);
    expect(second.headers.get("X-Map-Cache")).toBe("hit");
    expect(worldCalls).toBe(1);
    expect(cache.entries.size).toBe(1);
    for (const key of cache.entries.keys()) {
      expect(key).not.toContain("?");
    }

    const world = parseMapWorldFile(await first.json()) as MapWorldFile;
    const cell = denCell("youtube.com", "jungle") as number;
    const tile = closeTileOfCell(cell);
    const ver = world.tv[tile.index] as number;
    let closeCalls = 0;
    const originalClose = ctx.repository.mapCloseTile.bind(ctx.repository);
    ctx.repository.mapCloseTile = async (tx, ty) => {
      closeCalls += 1;
      return originalClose(tx, ty);
    };
    const c1 = await ctx.request(`/map/v1/close/${tile.tx}/${tile.ty}/${ver}`);
    const c2 = await ctx.request(`/map/v1/close/${tile.tx}/${tile.ty}/${ver}`);
    expect(c1.headers.get("X-Map-Cache")).toBe("miss");
    expect(c2.headers.get("X-Map-Cache")).toBe("hit");
    expect(closeCalls).toBe(1);
  });

  it("backfills positions and reconciles cells on the hourly cron", async () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const calls: string[] = [];
    let backfilled: unknown[] = [];
    const repository = {
      worldTick: async () => null,
      ageBlightedGuards: async () => 0,
      decayDens: async () => {
        calls.push("decay");
        return { expiredGuards: 0, densUpdated: 1, densCleared: 0, densPruned: 0 };
      },
      listUnpositionedDens: async () => [{ domain: "youtube.com", biome: "jungle" as const }],
      mapBackfill: async (rows: readonly MapBackfillRow[]) => {
        calls.push("backfill");
        backfilled = [...rows];
        return { updated: 1, cells: 1 };
      },
      mapReconcile: async () => {
        calls.push("reconcile");
        return { cells: 1 };
      },
    };
    await runScheduledTask(
      "decay",
      {
        repository,
        rpc: (async () => 0) as never,
      },
      DAY,
      createCaptureLogger(records),
    );
    expect(calls).toEqual(["backfill", "decay", "reconcile"]);
    expect(backfilled).toEqual([
      { domain: "youtube.com", cell: denCell("youtube.com", "jungle"), mapBits: 1180843885 },
    ]);
    expect(records.map((r) => r.event)).toContain("map_backfill");
    expect(records.map((r) => r.event)).toContain("map_reconcile");
  });
});

describe("map file payload budgets on a synthetic 1M-den world", () => {
  const clans = Array.from(
    { length: 64 },
    (_, i) => `${String(i + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
  );
  const wildKey = (cell: number, i: number) =>
    `wilds:${`${cell.toString(16).padStart(4, "0")}${i.toString(16).padStart(60, "0")}`.slice(0, 64)}`;
  const bytes = async (value: unknown) => {
    const input = new TextEncoder().encode(JSON.stringify(value));
    const stream = new Blob([input]).stream().pipeThrough(new CompressionStream("gzip"));
    return (await new Response(stream).arrayBuffer()).byteLength;
  };

  it("keeps the world file within 20 KB gzip at 900 occupied cells", async () => {
    const cells: MapWorldCellWire[] = [];
    for (let i = 0; i < 900; i++) {
      const total = 1000 + ((i * 7919) % 9000);
      const m = Math.floor(total * 0.42);
      const e = Math.floor(total * 0.33);
      cells.push([i, total, m, e, total - m - e, i % clans.length, 300, i % 5, i % 2]);
    }
    const world: MapWorldFile = {
      v: 1,
      clans,
      c: cells,
      tv: Array.from({ length: 160 }, (_, i) => (i % 16 === 0 ? 0 : 100 + i)),
    };
    expect(await bytes(world)).toBeLessThanOrEqual(20 * 1024);
  });

  it("keeps a close tile within 32 KB gzip with 16 cells of 200 dens and top 9", async () => {
    const cells: MapCloseCellWire[] = [];
    for (let c = 0; c < 16; c++) {
      const cell = c;
      const top: MapCloseDenWire[] = Array.from({ length: 9 }, (_, i) => [
        wildKey(cell, i),
        i % 3,
        i % 4,
        i % clans.length,
        i === 0 ? 1 : 0,
      ]);
      const roster: [string, number, number][] = Array.from({ length: 200 }, (_, i) => [
        mapKeyPrefix(wildKey(cell, i)),
        i % 3,
        i % 4,
      ]);
      cells.push([cell, 200, 84, 66, 50, c % clans.length, 10, 2, 0, 3, top, roster]);
    }
    const tile: MapCloseTile = { v: 1, tx: 0, ty: 0, ver: 123456, clans, c: cells };
    expect(await bytes(tile)).toBeLessThanOrEqual(32 * 1024);
  });

  it("keeps a village page within 6 KB gzip with 48 lots", async () => {
    const dens: MapVillagePage["d"] = Array.from({ length: 48 }, (_, i) => [
      wildKey(7, i),
      i % 3,
      i % 4,
      i % clans.length,
      0,
    ]);
    const page: MapVillagePage = {
      v: 1,
      cell: 7,
      ward: 0,
      ver: 123456,
      total: 201,
      clans,
      d: dens,
    };
    expect(await bytes(page)).toBeLessThanOrEqual(6 * 1024);
  });

  it("keeps the curated owners file about 30 KB raw for 1,084 curated dens", async () => {
    const file: MapCuratedOwnersFile = {
      v: 1,
      d: Array.from({ length: 1084 }, (_, i) => [
        `curated-site-${String(i).padStart(4, "0")}.example`,
        i % 3,
        i % 4,
      ]),
    };
    expect(JSON.stringify(file).length).toBeLessThan(40 * 1024);
    expect(await bytes(file)).toBeLessThan(12 * 1024);
  });
});
