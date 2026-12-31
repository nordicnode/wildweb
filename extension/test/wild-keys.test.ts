import type { SiteInfo } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  cachedDenInfo,
  cachedDenKey,
  clearWildKeys,
  rememberDenKey,
  WILD_KEYS_KEY,
  WILD_KEYS_MAX,
} from "../src/wild-keys";
import { MemoryKeyValueStore } from "./fakes";

const WILD: SiteInfo = { domain: "tiny-blog.example", biome: "reef", tier: "wilds" };
const CURATED: SiteInfo = { domain: "github.com", biome: "caverns", tier: "curated" };
const KEY = `wilds:reef:${"ab".repeat(32)}`;
const STABLE = `wilds:${"cd".repeat(32)}`;

describe("wild den key cache (on-device only, ADR-0043)", () => {
  it("knows curated keys, and wild keys only after the server returned one", async () => {
    const store = new MemoryKeyValueStore();
    expect(await cachedDenKey(store, CURATED)).toBe("github.com");
    expect(await cachedDenKey(store, WILD)).toBeNull();
    expect(await cachedDenKey(store, null)).toBeNull();
    expect(await rememberDenKey(store, WILD, KEY, 1000)).toBe(true);
    expect(await cachedDenKey(store, WILD)).toBe(KEY);
  });

  it("refuses anything that is not a wild key of the site's biome", async () => {
    const store = new MemoryKeyValueStore();
    for (const bad of [
      "tiny-blog.example",
      `wilds:jungle:${"ab".repeat(32)}`,
      "wilds:reef:abc",
      undefined,
      42,
    ]) {
      expect(await rememberDenKey(store, WILD, bad, 1), String(bad)).toBe(false);
    }
    expect(await rememberDenKey(store, CURATED, KEY, 1)).toBe(false);
    expect(store.data.has(WILD_KEYS_KEY)).toBe(false);
  });

  it("ignores corrupt records and stale keys from another biome", async () => {
    const store = new MemoryKeyValueStore();
    await store.set(WILD_KEYS_KEY, { v: 1, entries: { "tiny-blog.example": ["junk", 1] } });
    expect(await cachedDenKey(store, WILD)).toBeNull();
    await store.set(WILD_KEYS_KEY, "nonsense");
    expect(await cachedDenKey(store, WILD)).toBeNull();
    await rememberDenKey(store, { ...WILD, biome: "jungle" }, `wilds:jungle:${"cd".repeat(32)}`, 1);
    expect(await cachedDenKey(store, WILD)).toBeNull();
  });

  it("keeps at most WILD_KEYS_MAX sites, dropping the least recently used", async () => {
    const store = new MemoryKeyValueStore();
    for (let i = 0; i < WILD_KEYS_MAX + 5; i++) {
      await rememberDenKey(
        store,
        { domain: `site-${i}.example`, biome: "reef", tier: "wilds" },
        `wilds:reef:${i.toString(16).padStart(64, "0")}`,
        i * 1000,
      );
    }
    const stored = store.data.get(WILD_KEYS_KEY) as { entries: Record<string, unknown> };
    expect(Object.keys(stored.entries)).toHaveLength(WILD_KEYS_MAX);
    expect(stored.entries["site-0.example"]).toBeUndefined();
    expect(stored.entries[`site-${WILD_KEYS_MAX + 4}.example`]).toBeDefined();
  });

  it("caches stable wild keys with their fixed biome and adopts it (ADR-0135)", async () => {
    const store = new MemoryKeyValueStore();
    expect(await rememberDenKey(store, WILD, STABLE, 1000, "highlands")).toBe(true);
    expect(await cachedDenInfo(store, WILD.domain)).toEqual({ key: STABLE, biome: "highlands" });
    expect(await cachedDenKey(store, WILD)).toBe(STABLE);
    // Even if the classifier currently says another biome, the cached stable key is kept.
    expect(await cachedDenKey(store, { ...WILD, biome: "jungle" })).toBe(STABLE);
    expect(store.data.get(WILD_KEYS_KEY)).toEqual({
      v: 1,
      entries: { [WILD.domain]: [STABLE, 1000, "highlands"] },
    });
    // A stable key without a biome falls back to the site's classification.
    await store.remove(WILD_KEYS_KEY);
    expect(await rememberDenKey(store, WILD, STABLE, 1000)).toBe(true);
    expect(await cachedDenInfo(store, WILD.domain)).toEqual({ key: STABLE, biome: "reef" });
  });

  it("ignores a stable cache entry with no biome and malformed entries", async () => {
    const store = new MemoryKeyValueStore();
    await store.set(WILD_KEYS_KEY, {
      v: 1,
      entries: {
        [WILD.domain]: [STABLE, 1],
        "other.example": [KEY, 1, "desert"],
      },
    });
    expect(await cachedDenKey(store, WILD)).toBeNull();
    expect(await cachedDenInfo(store, "other.example")).toBeNull();
  });

  it("is cleared on sign-out", async () => {
    const store = new MemoryKeyValueStore();
    await rememberDenKey(store, WILD, KEY, 1);
    await clearWildKeys(store);
    expect(await cachedDenKey(store, WILD)).toBeNull();
  });
});
