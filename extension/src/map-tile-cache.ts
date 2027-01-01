// IndexedDB cache for versioned map files (ADR-0132). Close tiles and village
// pages are immutable per URL, so they cache forever; the cache keeps itself
// under 20 MB by dropping the least recently stored rows. Public map data only.

export const MAP_TILE_DB = "wildweb-map-tiles";
export const MAP_TILE_STORE = "tiles";
export const MAP_TILE_MAX_BYTES = 20 * 1024 * 1024;

export interface TileCache {
  get(url: string): Promise<string | null>;
  put(url: string, body: string): Promise<void>;
}

export interface TileCacheRow {
  url: string;
  at: number;
  body: string;
  bytes: number;
}

/** The rows to keep, newest first, within the byte budget. */
export function pruneTileCache(
  rows: readonly TileCacheRow[],
  maxBytes: number = MAP_TILE_MAX_BYTES,
): TileCacheRow[] {
  const sorted = [...rows].sort((a, b) => b.at - a.at || a.url.localeCompare(b.url));
  const kept: TileCacheRow[] = [];
  let total = 0;
  for (const row of sorted) {
    if (kept.length > 0 && total + row.bytes > maxBytes) {
      continue;
    }
    kept.push(row);
    total += row.bytes;
  }
  return kept;
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(MAP_TILE_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MAP_TILE_STORE)) {
          const store = db.createObjectStore(MAP_TILE_STORE, { keyPath: "url" });
          store.createIndex("at", "at");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export class IndexedDbTileCache implements TileCache {
  private db: Promise<IDBDatabase | null> = openDb();
  private fallback = new MemoryTileCache();

  async get(url: string): Promise<string | null> {
    const db = await this.db;
    if (!db) {
      return this.fallback.get(url);
    }
    return new Promise((resolve) => {
      try {
        const req = db.transaction(MAP_TILE_STORE, "readonly").objectStore(MAP_TILE_STORE).get(url);
        req.onsuccess = () => resolve((req.result as TileCacheRow | undefined)?.body ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async put(url: string, body: string): Promise<void> {
    const db = await this.db;
    if (!db) {
      return this.fallback.put(url, body);
    }
    const row: TileCacheRow = {
      url,
      at: Date.now(),
      body,
      bytes: new TextEncoder().encode(body).length,
    };
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(MAP_TILE_STORE, "readwrite");
        tx.objectStore(MAP_TILE_STORE).put(row);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    await this.prune(db);
  }

  private async prune(db: IDBDatabase): Promise<void> {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(MAP_TILE_STORE, "readwrite");
        const store = tx.objectStore(MAP_TILE_STORE);
        let total = 0;
        const cursorReq = store.index("at").openCursor(null, "prev");
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) {
            return;
          }
          const row = cursor.value as TileCacheRow;
          total += row.bytes;
          if (total > MAP_TILE_MAX_BYTES) {
            cursor.delete();
          }
          cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export class MemoryTileCache implements TileCache {
  readonly rows = new Map<string, TileCacheRow>();

  async get(url: string): Promise<string | null> {
    return this.rows.get(url)?.body ?? null;
  }

  async put(url: string, body: string): Promise<void> {
    this.rows.set(url, {
      url,
      at: Date.now(),
      body,
      bytes: new TextEncoder().encode(body).length,
    });
    // The fallback prunes to the same byte budget as IndexedDB (#220), so a
    // device without IndexedDB cannot grow the in-memory cache unbounded.
    const kept = pruneTileCache([...this.rows.values()], MAP_TILE_MAX_BYTES);
    if (kept.length < this.rows.size) {
      const keep = new Set(kept.map((row) => row.url));
      for (const key of this.rows.keys()) {
        if (!keep.has(key)) this.rows.delete(key);
      }
    }
  }
}
