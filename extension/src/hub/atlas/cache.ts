// On-device caches for procedural art, in IndexedDB.
//
// AtlasCache (ADR-0044): the features JSON and painted terrain/road chunks as
// PNG blobs. Everything cached there is derived from the public world seed.
// Live layers (territory, fog, dens) are never cached.
//
// ArtCache (ADR-0080): genome-only creature sprite bakes, in their own
// database so neither cache's pruning can drop the other's rows. Keys are
// hashes; no browsing data, site names or URLs are stored.
//
// Every key starts with a version prefix. Pruning drops rows of any other
// prefix (an older style) and then the oldest rows past the size cap.

export const CACHE_MAX_ENTRIES = 1600;
const STORE = "kv";

function open(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(name, 1);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore(STORE);
      store.createIndex("at", "at");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

interface Row {
  at: number;
  value: unknown;
}

/**
 * Which keys to delete, given every key oldest first: rows from another
 * version prefix always go, and then the oldest until at most `max` remain.
 */
export function keysToPrune(
  keysOldestFirst: readonly string[],
  prefix: string,
  max: number,
): string[] {
  const current = (key: string) => key.startsWith(`${prefix}:`);
  let extra = keysOldestFirst.filter(current).length - max;
  const out: string[] = [];
  for (const key of keysOldestFirst) {
    if (!current(key)) out.push(key);
    else if (extra > 0) {
      out.push(key);
      extra--;
    }
  }
  return out;
}

export class IdbCache {
  private db: Promise<IDBDatabase | null>;

  constructor(
    private readonly prefix: string,
    dbName: string,
    private readonly maxEntries: number,
  ) {
    this.db = open(dbName);
  }

  async get<T>(key: string): Promise<T | null> {
    const db = await this.db;
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const req = db
          .transaction(STORE, "readonly")
          .objectStore(STORE)
          .get(`${this.prefix}:${key}`);
        req.onsuccess = () => resolve(((req.result as Row | undefined)?.value as T) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async put(key: string, value: unknown): Promise<void> {
    const db = await this.db;
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put({ at: Date.now(), value } satisfies Row, `${this.prefix}:${key}`);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  /** Keeps the store under its cap, dropping other versions and then the oldest rows. */
  async prune(): Promise<void> {
    const db = await this.db;
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE, "readwrite");
        const store = tx.objectStore(STORE);
        const keys: string[] = [];
        const cursor = store.index("at").openKeyCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (c) {
            keys.push(String(c.primaryKey));
            c.continue();
            return;
          }
          for (const key of keysToPrune(keys, this.prefix, this.maxEntries)) store.delete(key);
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

/** Seed-only atlas data (ADR-0044). */
export class AtlasCache extends IdbCache {
  constructor(prefix: string) {
    super(prefix, "wildweb-atlas", CACHE_MAX_ENTRIES);
  }
}
