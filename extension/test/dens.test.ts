import { TRIBES, wildDenKey } from "@wildweb/shared";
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
import { MemoryKeyValueStore } from "./fakes";

describe("den snapshot cache", () => {
  it("keeps only well-formed entries with known tribes", () => {
    const stored = toStoredSnapshot(
      [
        { domain: "github.com", ownerTribe: "mossborn" },
        { domain: "bbc.co.uk", ownerTribe: "bogus" as never },
        { domain: 42 as never, ownerTribe: "emberclaw" },
      ],
      1000,
    );
    expect(stored).toEqual({ fetchedAt: 1000, owners: { "github.com": "mossborn" } });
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
      { domain: "github.com", ownerTribe: "tidewalkers" as const },
    ]);
    const now = DEN_SNAPSHOT_MAX_AGE_MS + 5;
    const snap = await loadDenSnapshot({ store, fetchSnapshot, now: () => now });
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(snap).toEqual({ fetchedAt: now, owners: { "github.com": "tidewalkers" } });
    expect(await store.get(DEN_SNAPSHOT_KEY)).toEqual(snap);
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

describe("siteBadge for wild dens (ADR-0027)", () => {
  const site = {
    domain: "obscure-birding-forum.org",
    biome: "reef" as const,
    tier: "wilds" as const,
  };

  it("looks the owner up by the hashed den key, not the raw domain", async () => {
    const key = await wildDenKey(site.domain, site.biome);
    const owned = { fetchedAt: 0, owners: { [key]: "emberclaw" as const } };
    expect(await siteBadge(site, owned)).toEqual({
      text: "E",
      color: TRIBES.emberclaw.colour,
    });
  });

  it("shows a tilde for an unclaimed wild site, even if the raw domain is a snapshot key", async () => {
    const rawKeyed = { fetchedAt: 0, owners: { [site.domain]: "emberclaw" as const } };
    expect((await siteBadge(site, rawKeyed)).text).toBe("~");
    expect((await siteBadge(site, null)).text).toBe("~");
  });

  it("ignores a wild key claimed for a different biome", async () => {
    const otherBiome = await wildDenKey(site.domain, "jungle");
    const ghost = { fetchedAt: 0, owners: { [otherBiome]: "mossborn" as const } };
    expect((await siteBadge(site, ghost)).text).toBe("~");
  });

  it("keeps curated sites on their plain domain key", async () => {
    const snapshot = { fetchedAt: 0, owners: { "github.com": "tidewalkers" as const } };
    expect(
      (await siteBadge({ domain: "github.com", biome: "caverns", tier: "curated" }, snapshot)).text,
    ).toBe("T");
    expect((await siteBadge(null, snapshot)).text).toBe("");
  });
});
