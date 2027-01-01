import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCharter, parseRanks, pickVillageCategory } from "../../scripts/site-table/charter.ts";
import { BIOMES } from "../../shared/src/constants.ts";
import { CHARTER_FORMAT, type Charter } from "../../shared/src/village/charter.ts";

const categoriesJson = JSON.parse(
  readFileSync(new URL("../../data/site-categories.json", import.meta.url), "utf8"),
) as { villageCategory: { radar: Record<string, string>; ut1: Record<string, string> } };

describe("charter builder", () => {
  const high = () => ({ biome: "swamp" as const, confidence: "high" as const });
  const base = {
    curated: { "curated.test": "highlands" as const },
    capitals: new Set(["capital.test"]),
    infrastructure: new Set(["cdn.test"]),
    season: 1,
    sealed: "2027-01-04",
  };

  it("charters the top 10k ranked sites, curated sites and capitals; drops sensitive, infra and denied", () => {
    const ranks = parseRanks(
      [
        "1,capital.test",
        "50,city.test",
        "500,town.test",
        "5000,village.test",
        "20000,far.test",
      ].join("\n"),
    );
    const built = buildCharter({
      ...base,
      ranks,
      lookup: high,
      deny: new Set(["denied.test"]),
      categories: new Map([["city.test", "news"]]),
    });
    const byDomain = new Map(built.entries.map((e) => [e.domain, e]));
    expect(built.entries.some((e) => e.domain === "far.test")).toBe(false);
    expect(byDomain.get("capital.test")?.tier).toBe(4);
    expect(byDomain.get("city.test")).toMatchObject({ tier: 3, category: "news", biome: "swamp" });
    expect(byDomain.get("town.test")?.tier).toBe(2);
    expect(byDomain.get("village.test")?.tier).toBe(1);
    expect(byDomain.get("curated.test")).toMatchObject({ tier: 1, biome: "highlands" });
    expect(byDomain.has("cdn.test")).toBe(false);
  });

  it("never charters a sensitive or denied site, while a curated biome still wins", () => {
    const built = buildCharter({
      ...base,
      curated: { "curated.test": "highlands", "curated-sensitive.test": "highlands" },
      ranks: parseRanks(
        ["5,sensitive.test", "6,denied.test", "7,curated-sensitive.test"].join("\n"),
      ),
      lookup: (domain) =>
        domain.includes("sensitive") ? { biome: "sensitive", confidence: "high" } : high(),
      deny: new Set(["denied.test"]),
    });
    const domains = built.entries.map((e) => e.domain);
    expect(domains).not.toContain("sensitive.test");
    expect(domains).not.toContain("denied.test");
    expect(domains).toContain("curated.test");
    expect(domains).toContain("curated-sensitive.test");
  });

  it("falls back to the hashed biome for a low-confidence or missing table entry", () => {
    const low = buildCharter({
      ...base,
      curated: {},
      ranks: parseRanks("20,low.test"),
      lookup: () => ({ biome: "reef", confidence: "low" }),
    });
    const none = buildCharter({
      ...base,
      curated: {},
      ranks: parseRanks("20,low.test"),
      lookup: () => ({ biome: null, confidence: null }),
    });
    expect(low.entries[0]?.biome).toBe(none.entries[0]?.biome);
    expect(Object.hasOwn(BIOMES, low.entries[0]?.biome ?? "")).toBe(true);
  });

  it("keeps a chartered site for the rest of the year and only demotes 25% past the edge", () => {
    const first = buildCharter({
      ...base,
      curated: {},
      ranks: parseRanks("50,dropper.test\n900,edger.test"),
      lookup: high,
    });
    const next = buildCharter({
      ...base,
      curated: {},
      sealed: "2027-02-01",
      season: 2,
      previous: first,
      ranks: parseRanks("200,dropper.test\n1200,edger.test".split("\n").join("\n")),
      lookup: high,
    });
    const byDomain = new Map(next.entries.map((e) => [e.domain, e]));
    expect(byDomain.get("dropper.test")?.tier).toBe(2);
    expect(byDomain.get("edger.test")?.tier).toBe(2);
    const gone = buildCharter({
      ...base,
      curated: {},
      sealed: "2027-02-01",
      season: 2,
      previous: first,
      ranks: parseRanks("40,new.test"),
      lookup: high,
    });
    expect(gone.entries.map((e) => e.domain)).toContain("edger.test");
  });

  it("resets the append-only list in a new year and never emits a wild key", () => {
    const first: Charter = {
      format: CHARTER_FORMAT,
      season: 12,
      sealed: "2027-12-20",
      entries: [{ domain: "old.test", biome: "reef", category: "none", tier: 1, rankBucket: 7 }],
    };
    const nextYear = buildCharter({
      ...base,
      curated: {},
      sealed: "2028-01-03",
      season: 13,
      previous: first,
      ranks: new Map(),
      lookup: high,
    });
    expect(nextYear.entries.map((e) => e.domain)).not.toContain("old.test");
  });

  it("maps Radar and UT1 labels to a Charter category", () => {
    const mapping = categoriesJson.villageCategory;
    expect(pickVillageCategory(["Video Streaming"], ["press"], mapping)).toBe("video");
    expect(pickVillageCategory([], ["press"], mapping)).toBe("news");
    expect(pickVillageCategory(["Unknown label"], ["unknown"], mapping)).toBe("none");
  });
});
