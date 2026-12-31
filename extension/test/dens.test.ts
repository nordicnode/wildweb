import { TRIBES, wildSiteKey } from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import {
  badgeFor,
  DEN_SNAPSHOT_KEY,
  DEN_SNAPSHOT_MAX_AGE_MS,
  isSnapshotFresh,
  loadDenSnapshot,
  siteBadge,
  toStoredSnapshot,
} from "../src/dens";
import { rememberDenKey } from "../src/wild-keys";
import { MemoryKeyValueStore } from "./fakes";

describe("den snapshot cache", () => {
  it("keeps only well-formed entries with known tribes, and valid strength tiers (ADR-0104)", () => {
    const stored = toStoredSnapshot(
      [
        { domain: "github.com", ownerTribe: "mossborn", tier: 2 },
        { domain: "bbc.co.uk", ownerTribe: "bogus" as never },
        { domain: 42 as never, ownerTribe: "emberclaw" },
        { domain: "youtube.com", ownerTribe: "emberclaw", tier: 9 as never },
        { domain: "reddit.com", ownerTribe: "tidewalkers" },
      ],
      1000,
    );
    expect(stored).toEqual({
      fetchedAt: 1000,
      owners: {
        "github.com": "mossborn",
        "youtube.com": "emberclaw",
        "reddit.com": "tidewalkers",
      },
      tiers: { "github.com": 2 },
      biomes: {},
    });
  });

  it("reads a cached snapshot from before tiers were stored", async () => {
    const store = new MemoryKeyValueStore();
    await store.set(DEN_SNAPSHOT_KEY, { fetchedAt: 1_000, owners: { "github.com": "emberclaw" } });
    const fetchSnapshot = vi.fn(async () => []);
    const snap = await loadDenSnapshot({ store, fetchSnapshot, now: () => 2_000 });
    expect(fetchSnapshot).not.toHaveBeenCalled();
    expect(snap).toEqual({ fetchedAt: 1_000, owners: { "github.com": "emberclaw" } });
    expect(snap?.tiers).toBeUndefined();
  });

  it("treats snapshots older than 10 minutes, or from the future, as stale", () => {
    const snap = { fetchedAt: 10_000, owners: {} };
    expect(isSnapshotFresh(snap, 10_000)).toBe(true);
    expect(isSnapshotFresh(snap, 10_000 + DEN_SNAPSHOT_MAX_AGE_MS - 1)).toBe(true);
    expect(isSnapshotFresh(snap, 10_000 + DEN_SNAPSHOT_MAX_AGE_MS)).toBe(false);
    expect(isSnapshotFresh(snap, 9_000)).toBe(false);
    expect(isSnapshotFresh(null, 10_000)).toBe(false);
  });

  it("uses a fresh cached snapshot without fetching", async () => {
    const store = new MemoryKeyValueStore();
    await store.set(DEN_SNAPSHOT_KEY, { fetchedAt: 1_000, owners: { "github.com": "emberclaw" } });
    const fetchSnapshot = vi.fn(async () => []);
    const snap = await loadDenSnapshot({ store, fetchSnapshot, now: () => 2_000 });
    expect(fetchSnapshot).not.toHaveBeenCalled();
    expect(snap?.owners["github.com"]).toBe("emberclaw");
  });

  it("refreshes a stale snapshot and stores it", async () => {
    const store = new MemoryKeyValueStore();
    await store.set(DEN_SNAPSHOT_KEY, { fetchedAt: 0, owners: { "github.com": "emberclaw" } });
    const fetchSnapshot = vi.fn(async () => [
      { domain: "github.com", ownerTribe: "tidewalkers" as const, tier: 3 as const },
    ]);
    const now = DEN_SNAPSHOT_MAX_AGE_MS + 5;
    const snap = await loadDenSnapshot({ store, fetchSnapshot, now: () => now });
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(snap).toEqual({
      fetchedAt: now,
      owners: { "github.com": "tidewalkers" },
      tiers: { "github.com": 3 },
      biomes: {},
    });
    expect(await store.get(DEN_SNAPSHOT_KEY)).toEqual(snap);
  });

  it("stores the fixed biome per den and reads older snapshots without it (ADR-0135)", async () => {
    const store = new MemoryKeyValueStore();
    const stable = `wilds:${"ab".repeat(32)}`;
    const snap = await loadDenSnapshot({
      store,
      fetchSnapshot: async () => [
        { domain: stable, ownerTribe: "mossborn", tier: 2, biome: "reef" },
        { domain: "github.com", ownerTribe: "emberclaw", biome: "caverns" },
        { domain: "bad.example", ownerTribe: "mossborn", biome: "desert" as never },
      ],
      now: () => 1000,
    });
    expect(snap?.biomes).toEqual({ [stable]: "reef", "github.com": "caverns" });
    expect(snap?.owners["bad.example"]).toBe("mossborn");
    await store.set(DEN_SNAPSHOT_KEY, { fetchedAt: 1000, owners: {}, tiers: {}, biomes: "junk" });
    expect(
      await loadDenSnapshot({
        store,
        fetchSnapshot: async () => {
          throw new Error("offline");
        },
        now: () => 1000,
      }),
    ).toBeNull();
  });

  it("falls back to the cached snapshot when the refresh fails", async () => {
    const store = new MemoryKeyValueStore();
    await store.set(DEN_SNAPSHOT_KEY, { fetchedAt: 0, owners: { "github.com": "emberclaw" } });
    const snap = await loadDenSnapshot({
      store,
      fetchSnapshot: async () => {
        throw new Error("offline");
      },
      now: () => DEN_SNAPSHOT_MAX_AGE_MS * 2,
      force: true,
    });
    expect(snap?.owners["github.com"]).toBe("emberclaw");
  });
});

describe("badgeFor", () => {
  const snapshot = { fetchedAt: 0, owners: { "github.com": "mossborn" as const } };

  it("shows the owning tribe's initial and colour", () => {
    expect(
      badgeFor({ domain: "github.com", biome: "caverns", tier: "curated" }, "github.com", snapshot),
    ).toEqual({
      text: "M",
      color: TRIBES.mossborn.colour,
    });
  });

  it("shows a neutral dot for a listed but unowned den", () => {
    const badge = badgeFor(
      { domain: "bbc.co.uk", biome: "swamp", tier: "curated" },
      "bbc.co.uk",
      snapshot,
    );
    expect(badge.text).toBe("·");
    expect(Object.values(TRIBES).map((tribe) => tribe.colour)).not.toContain(badge.color);
  });

  it("clears the badge text for sites outside the game", () => {
    expect(badgeFor(null, null, snapshot).text).toBe("");
  });

  it("does not treat inherited object keys as owners", () => {
    const badge = badgeFor(
      { domain: "constructor", biome: "swamp", tier: "curated" },
      "constructor",
      snapshot,
    );
    expect(badge.text).toBe("·");
  });
});

describe("siteBadge for wild dens (ADR-0027, ADR-0043)", () => {
  const site = {
    domain: "obscure-birding-forum.org",
    biome: "reef" as const,
    tier: "wilds" as const,
  };
  // A den key as the server returns it (secret-peppered HMAC; any 64 hex here).
  const serverKey = `wilds:reef:${"5e".repeat(32)}`;

  it("looks the owner up by the den key cached on the device, not the raw domain", async () => {
    const store = new MemoryKeyValueStore();
    const owned = { fetchedAt: 0, owners: { [serverKey]: "emberclaw" as const } };
    // Before any action the device does not know the key: unclaimed tilde.
    expect((await siteBadge(store, site, owned)).text).toBe("~");
    await rememberDenKey(store, site, serverKey, 1);
    expect(await siteBadge(store, site, owned)).toEqual({
      text: "E",
      color: TRIBES.emberclaw.colour,
    });
  });

  it("never matches the public site key or the raw domain", async () => {
    const store = new MemoryKeyValueStore();
    const siteKey = await wildSiteKey(site.domain, site.biome);
    const leaky = {
      fetchedAt: 0,
      owners: { [site.domain]: "emberclaw" as const, [siteKey]: "mossborn" as const },
    };
    expect((await siteBadge(store, site, leaky)).text).toBe("~");
    expect((await siteBadge(store, site, null)).text).toBe("~");
  });

  it("ignores a cached key of a different biome", async () => {
    const store = new MemoryKeyValueStore();
    await rememberDenKey(store, site, `wilds:jungle:${"5e".repeat(32)}`, 1);
    const ghost = {
      fetchedAt: 0,
      owners: { [`wilds:jungle:${"5e".repeat(32)}`]: "mossborn" as const },
    };
    expect((await siteBadge(store, site, ghost)).text).toBe("~");
  });

  it("keeps curated sites on their plain domain key", async () => {
    const store = new MemoryKeyValueStore();
    const snapshot = { fetchedAt: 0, owners: { "github.com": "tidewalkers" as const } };
    expect(
      (
        await siteBadge(
          store,
          { domain: "github.com", biome: "caverns", tier: "curated" },
          snapshot,
        )
      ).text,
    ).toBe("T");
    expect((await siteBadge(store, null, snapshot)).text).toBe("");
  });
});
