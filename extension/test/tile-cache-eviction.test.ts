import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IndexedDbTileCache,
  MAP_TILE_DB,
  MAP_TILE_MAX_BYTES,
  MAP_TILE_STORE,
  pruneTileCache,
  type TileCacheRow,
} from "../src/map-tile-cache";

// Map tile cache eviction (backlog B-14, ADR-0132): the IndexedDB cache must
// drop the rows it holds least recently so it never grows past its byte budget.
// A small in-test IndexedDB stands in for the browser's — enough of the API for
// the cache (open with one upgrade, get, put and the `at` index cursor the prune
// walks in reverse) so no new dev dependency is needed.

type Store = Map<string, TileCacheRow>;

interface FakeRequest<T> {
  result?: T | undefined;
  onsuccess?: () => void;
  onerror?: () => void;
  onupgradeneeded?: () => void;
}

interface FakeCursor {
  value: TileCacheRow;
  delete(): void;
  continue(): void;
}

const later = (run: () => void): void => {
  Promise.resolve().then(run);
};

class FakeTransaction {
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private pending = 1;
  private done = false;

  constructor(
    private readonly db: FakeDatabase,
    private readonly name: string,
    readonly mode: "readonly" | "readwrite",
  ) {}

  objectStore(storeName?: string): FakeObjectStore {
    return new FakeObjectStore(this, this.db.store(storeName ?? this.name));
  }

  work(): void {
    this.pending += 1;
  }

  settled(): void {
    this.pending -= 1;
    if (this.pending === 0) {
      this.finish();
    }
  }

  private finish(): void {
    if (this.done) {
      return;
    }
    this.done = true;
    later(() => this.oncomplete?.());
  }
}

class FakeObjectStore {
  constructor(
    private readonly tx: FakeTransaction,
    private readonly rows: Store,
  ) {}

  put(row: TileCacheRow): void {
    if (this.tx.mode === "readonly") {
      throw new Error("FakeIndexedDb: put in a readonly transaction");
    }
    this.tx.work();
    later(() => {
      this.rows.set(row.url, row);
      this.tx.settled();
    });
  }

  get(url: string): FakeRequest<TileCacheRow> {
    const req: FakeRequest<TileCacheRow> = {};
    later(() => {
      req.result = this.rows.get(url);
      req.onsuccess?.();
    });
    return req;
  }

  index(_name: string): {
    openCursor: (query: null, direction: "prev" | "next") => FakeRequest<FakeCursor>;
  } {
    return {
      openCursor: (_query, direction) => this.openCursor(direction === "prev"),
    };
  }

  private openCursor(descending: boolean): FakeRequest<FakeCursor> {
    const req: FakeRequest<FakeCursor> = {};
    const snapshot = [...this.rows.values()].sort((a, b) =>
      descending ? b.at - a.at : a.at - b.at,
    );
    this.tx.work();
    const step = (index: number): void => {
      later(() => {
        const row = snapshot[index];
        if (!row) {
          req.result = undefined;
          this.tx.settled();
          return;
        }
        req.result = {
          value: row,
          delete: () => this.rows.delete(row.url),
          continue: () => step(index + 1),
        };
        req.onsuccess?.();
      });
    };
    step(0);
    return req;
  }
}

class FakeDatabase {
  private readonly stores = new Map<string, Store>();

  objectStoreNames = {
    contains: (name: string): boolean => this.stores.has(name),
  };

  store(name: string): Store {
    let store = this.stores.get(name);
    if (!store) {
      store = new Map<string, TileCacheRow>();
      this.stores.set(name, store);
    }
    return store;
  }

  createObjectStore(name: string): { createIndex: () => void } {
    this.store(name);
    return { createIndex: () => undefined };
  }

  transaction(storeName: string, mode: "readonly" | "readwrite" = "readwrite"): FakeTransaction {
    const tx = new FakeTransaction(this, storeName, mode);
    later(() => tx.settled());
    return tx;
  }
}

function installFakeIndexedDb(): { rows: (store: string) => Store; restore: () => void } {
  const db = new FakeDatabase();
  const globalScope = globalThis as { indexedDB?: unknown };
  const original = globalScope.indexedDB;

  globalScope.indexedDB = {
    open: () => {
      const req: FakeRequest<FakeDatabase> = {};
      later(() => {
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    rows: (store: string) => db.store(store),
    restore: () => {
      globalScope.indexedDB = original;
    },
  };
}

const MB = 1024 * 1024;
const PER_TILE = Math.ceil(MAP_TILE_MAX_BYTES / MB);

function body(label: string, bytes: number): string {
  const head = label.padEnd(8, "-");
  return head + "x".repeat(Math.max(0, bytes - head.length));
}

function totalBytes(rows: Store): number {
  let total = 0;
  for (const row of rows.values()) {
    total += row.bytes;
  }
  return total;
}

let fake: ReturnType<typeof installFakeIndexedDb>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2027, 0, 1, 12));
  fake = installFakeIndexedDb();
});

afterEach(() => {
  fake.restore();
  vi.useRealTimers();
});

describe("IndexedDB map tile cache eviction (ADR-0132, B-14)", () => {
  it("stores and returns a tile", async () => {
    const cache = new IndexedDbTileCache();
    await cache.put("https://map.test/a", "tile-a");
    expect(await cache.get("https://map.test/a")).toBe("tile-a");
    expect(fake.rows(MAP_TILE_STORE).size).toBe(1);
  });

  it("drops the least recently stored tile once the byte budget is passed", async () => {
    const cache = new IndexedDbTileCache();
    const urls = Array.from({ length: PER_TILE + 1 }, (_, i) => `https://map.test/${i}`);
    const tile = body("tile", MB);

    for (const url of urls) {
      await cache.put(url, tile);
      vi.advanceTimersByTime(1_000);
    }

    const rows = fake.rows(MAP_TILE_STORE);
    expect(rows.size).toBe(PER_TILE);
    expect(totalBytes(rows)).toBeLessThanOrEqual(MAP_TILE_MAX_BYTES);
    expect(await cache.get(urls[0] as string)).toBeNull();
    expect(await cache.get(urls[urls.length - 1] as string)).not.toBeNull();
  });

  it("never grows unbounded across many writes", async () => {
    const cache = new IndexedDbTileCache();
    const tile = body("w", MB);
    for (let i = 0; i < 40; i++) {
      await cache.put(`https://map.test/w/${i}`, tile);
      vi.advanceTimersByTime(500);
    }

    const rows = fake.rows(MAP_TILE_STORE);
    expect(rows.size).toBeLessThanOrEqual(PER_TILE);
    expect(totalBytes(rows)).toBeLessThanOrEqual(MAP_TILE_MAX_BYTES);
    expect(await cache.get("https://map.test/w/39")).not.toBeNull();
    expect(await cache.get("https://map.test/w/0")).toBeNull();
  });

  it("re-putting a tile refreshes its place in the eviction order", async () => {
    const cache = new IndexedDbTileCache();
    await cache.put("https://map.test/old", body("old", 64));
    vi.advanceTimersByTime(5_000);
    await cache.put("https://map.test/new", body("new", 64));
    vi.advanceTimersByTime(5_000);
    await cache.put("https://map.test/old", body("old-2", 64));

    const rows = fake.rows(MAP_TILE_STORE);
    const row = rows.get("https://map.test/old");
    expect(row?.at).toBe(Date.now());
    expect(row?.body.startsWith("old-2-")).toBe(true);
    expect(rows.size).toBe(2);
  });

  it("keeps the newest rows in the pure budget selector", () => {
    const rows: TileCacheRow[] = [
      { url: "old", at: 1, body: "a", bytes: 10 },
      { url: "mid", at: 2, body: "b", bytes: 10 },
      { url: "new", at: 3, body: "c", bytes: 10 },
    ];
    expect(pruneTileCache(rows, 25).map((row) => row.url)).toEqual(["new", "mid"]);
    expect(pruneTileCache(rows, 10).map((row) => row.url)).toEqual(["new"]);
    expect(pruneTileCache(rows, 0).map((row) => row.url)).toEqual(["new"]);
  });

  it("falls back to memory when IndexedDB is unavailable", async () => {
    (globalThis as { indexedDB?: unknown }).indexedDB = undefined;
    const cache = new IndexedDbTileCache();
    await cache.put("https://map.invalid/fallback", "body");
    expect(await cache.get("https://map.invalid/fallback")).toBe("body");
  });

  it("prunes the memory fallback to the byte budget, oldest first (#220)", async () => {
    (globalThis as { indexedDB?: unknown }).indexedDB = undefined;
    const cache = new IndexedDbTileCache();
    const urls = Array.from({ length: PER_TILE + 1 }, (_, i) => `https://map.invalid/${i}`);
    const tile = body("tile", MB);
    for (const url of urls) {
      await cache.put(url, tile);
      vi.advanceTimersByTime(1_000);
    }
    // One tile over the budget: the oldest is dropped, the rest fit exactly.
    expect(await cache.get(urls[0] as string)).toBeNull();
    expect((await cache.get(urls[1] as string))?.length).toBe(MB);
    expect((await cache.get(urls[urls.length - 1] as string))?.length).toBe(MB);
    let kept = 0;
    for (const url of urls) {
      if ((await cache.get(url)) !== null) kept++;
    }
    expect(kept).toBe(PER_TILE);
    expect(kept * MB).toBeLessThanOrEqual(MAP_TILE_MAX_BYTES);
  });

  it("names the database it opens", () => {
    expect(MAP_TILE_DB).toBe("wildweb-map-tiles");
  });
});
