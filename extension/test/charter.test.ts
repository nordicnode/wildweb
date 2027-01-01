import { readFileSync } from "node:fs";
import { villageOf } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  CHARTER_KEY,
  CHARTER_TTL_MS,
  charterIsFresh,
  loadCharter,
  readStoredCharter,
} from "../src/charter";
import type { KeyValueStore } from "../src/session";

// Living villages C1, second half (ADR-0521): the on-device Charter loader —
// one fixed URL, at most weekly, the bundled copy as the offline fallback, and
// nothing about the current site anywhere in the request.

const BUNDLED = readFileSync(new URL("../public/charter.json", import.meta.url), "utf8");
const NOW = 1_800_000_000_000;

function store(
  initial: Record<string, unknown> = {},
): KeyValueStore & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = { ...initial };
  return {
    data,
    get: async (key: string) => data[key],
    set: async (key: string, value: unknown) => {
      data[key] = value;
    },
    remove: async (key: string) => {
      delete data[key];
    },
  };
}

describe("charter loader (ADR-0522)", () => {
  it("uses the fixed URL when nothing is cached and stores the copy", async () => {
    const kv = store();
    let calls = 0;
    const loaded = await loadCharter({
      store: kv,
      fetchFixed: async () => {
        calls += 1;
        return BUNDLED;
      },
      fetchBundled: async () => {
        throw new Error("should not need the bundled copy");
      },
      now: () => NOW,
    });
    expect(loaded.source).toBe("fixed");
    expect(calls).toBe(1);
    expect(villageOf("github.com", loaded.index).tier).toBeGreaterThanOrEqual(1);
    expect(await readStoredCharter(kv)).toEqual({ text: BUNDLED, fetchedAt: NOW });
  });

  it("serves the cached copy for a week without fetching again", async () => {
    const kv = store({ [CHARTER_KEY]: { text: BUNDLED, fetchedAt: NOW } });
    let calls = 0;
    const loaded = await loadCharter({
      store: kv,
      fetchFixed: async () => {
        calls += 1;
        return BUNDLED;
      },
      fetchBundled: async () => BUNDLED,
      now: () => NOW + CHARTER_TTL_MS - 1,
    });
    expect(loaded.source).toBe("cache");
    expect(calls).toBe(0);
  });

  it("refreshes once the week is up", async () => {
    const kv = store({ [CHARTER_KEY]: { text: BUNDLED, fetchedAt: NOW } });
    let calls = 0;
    const loaded = await loadCharter({
      store: kv,
      fetchFixed: async () => {
        calls += 1;
        return BUNDLED;
      },
      fetchBundled: async () => BUNDLED,
      now: () => NOW + CHARTER_TTL_MS,
    });
    expect(loaded.source).toBe("fixed");
    expect(calls).toBe(1);
    expect(await readStoredCharter(kv)).toEqual({ text: BUNDLED, fetchedAt: NOW + CHARTER_TTL_MS });
  });

  it("falls back to the bundled copy when the fetch fails", async () => {
    const kv = store();
    const loaded = await loadCharter({
      store: kv,
      fetchFixed: async () => {
        throw new Error("offline");
      },
      fetchBundled: async () => BUNDLED,
      now: () => NOW,
    });
    expect(loaded.source).toBe("bundled");
    expect(villageOf("github.com", loaded.index).tier).toBeGreaterThanOrEqual(1);
    expect(await readStoredCharter(kv)).toBeNull();
  });

  it("ignores a corrupt cached copy and refetches", async () => {
    const kv = store({ [CHARTER_KEY]: { text: "{not json", fetchedAt: NOW } });
    const loaded = await loadCharter({
      store: kv,
      fetchFixed: async () => BUNDLED,
      fetchBundled: async () => BUNDLED,
      now: () => NOW + 1000,
    });
    expect(loaded.source).toBe("fixed");
  });

  it("asks one fixed URL: the fetcher takes no arguments, so no site can enter it", async () => {
    const kv = store();
    const seen: unknown[][] = [];
    await loadCharter({
      store: kv,
      fetchFixed: (...args: never[]) => {
        seen.push(args);
        return Promise.resolve(BUNDLED);
      },
      fetchBundled: async () => BUNDLED,
      now: () => NOW,
    });
    expect(seen).toEqual([[]]);
  });

  it("reads only a well-formed stored record and treats an old one as stale", async () => {
    expect(await readStoredCharter(store({ [CHARTER_KEY]: { text: BUNDLED } }))).toBeNull();
    expect(charterIsFresh(null, NOW)).toBe(false);
    expect(charterIsFresh({ text: BUNDLED, fetchedAt: NOW + 1 }, NOW)).toBe(false);
    expect(charterIsFresh({ text: BUNDLED, fetchedAt: NOW }, NOW)).toBe(true);
  });

  it("keeps every wild key a hamlet, even with the full Charter loaded", async () => {
    const loaded = await loadCharter({
      store: store(),
      fetchFixed: async () => BUNDLED,
      fetchBundled: async () => BUNDLED,
      now: () => NOW,
    });
    expect(villageOf("wilds:" + "f".repeat(64), loaded.index).tier).toBe(0);
    expect(villageOf("an-unlisted-site.example", loaded.index).tier).toBe(0);
  });
});
