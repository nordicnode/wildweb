// On-device cache for seed-only atlas data (ADR-0044): the features JSON and
// painted terrain/road chunks as PNG blobs in IndexedDB. Everything cached here
// is derived from the public world seed; no browsing or player data is stored.
// Live layers (territory, fog, dens) are never cached here.

const DB = "wildweb-atlas";
const STORE = "kv";
export const CACHE_MAX_ENTRIES = 1600;

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DB, 1);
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

export class AtlasCache {
  private db: Promise<IDBDatabase | null> = open();

  constructor(private readonly prefix: string) {}

  async get<T>(key: string): Promise<T | null> {
    const db = await this.db;
    if (!db) return null;
    return new Promise((resolve) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).get(`${this.prefix}:${key}`);
      req.onsuccess = () => resolve(((req.result as Row | undefined)?.value as T) ?? null);
      req.onerror = () => resolve(null);
    });
  }

  async put(key: string, value: unknown): Promise<void> {
    const db = await this.db;
    if (!db) return;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put({ at: Date.now(), value } satisfies Row, `${this.prefix}:${key}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  /** Keeps the store under CACHE_MAX_ENTRIES, dropping the oldest rows and other versions. */
  async prune(): Promise<void> {
    const db = await this.db;
    if (!db) return;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const count = store.count();
      count.onsuccess = () => {
        let extra = count.result - CACHE_MAX_ENTRIES;
        const cursor = store.index("at").openCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (!c) return;
          const stale =
            typeof c.primaryKey === "string" && !c.primaryKey.startsWith(`${this.prefix}:`);
          if (stale || extra > 0) {
            c.delete();
            extra--;
          }
          c.continue();
        };
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }
}
