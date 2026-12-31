import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRng } from "../src/rng";
import {
  decodeSiteTable,
  decodeSiteValue,
  encodeSiteTable,
  encodeSiteValue,
  lookupSite,
  SITE_TABLE_CLASSES,
  SITE_TABLE_SOURCE,
  type SiteCategory,
  type SiteTableEntry,
  siteTableEntries,
  siteTableHash,
  siteTableValue,
} from "../src/site-table";

function randomEntries(n: number, seed: string): SiteTableEntry[] {
  const rng = createRng(seed);
  const seen = new Set<number>();
  const out: SiteTableEntry[] = [];
  while (out.length < n) {
    const hash = Math.floor(rng.nextFloat() * 2 ** 32);
    if (seen.has(hash)) {
      continue;
    }
    seen.add(hash);
    out.push({ hash, value: rng.nextInt(1, 8) | (rng.nextInt(0, 2) * 8) });
  }
  return out;
}

const OPTS = { buildDate: 20261231, sources: SITE_TABLE_SOURCE.tranco | SITE_TABLE_SOURCE.ut1 };

describe("site table format (ADR-0130)", () => {
  it("round-trips entries of many sizes, including block edges", () => {
    for (const n of [0, 1, 2, 127, 128, 129, 255, 256, 257, 1000, 5000]) {
      const entries = randomEntries(n, `rt:${n}`);
      const table = decodeSiteTable(encodeSiteTable(entries, OPTS));
      expect(table.count).toBe(n);
      expect(table.buildDate).toBe(20261231);
      expect(table.sources).toBe(OPTS.sources);
      const sorted = [...entries].sort((a, b) => a.hash - b.hash);
      expect(siteTableEntries(table)).toEqual(sorted);
      for (const e of entries.slice(0, 300)) {
        expect(siteTableValue(table, e.hash)).toBe(e.value);
      }
    }
  });

  it("handles the extreme hashes 0 and 2^32-1", () => {
    const entries = [
      { hash: 0, value: 1 },
      { hash: 0xffffffff, value: 15 },
      { hash: 0x80000000, value: 7 },
    ];
    const table = decodeSiteTable(encodeSiteTable(entries, OPTS));
    expect(siteTableValue(table, 0)).toBe(1);
    expect(siteTableValue(table, 0xffffffff)).toBe(15);
    expect(siteTableValue(table, 0x80000000)).toBe(7);
    expect(siteTableValue(table, 1)).toBe(0);
  });

  it("packs every class and confidence into 4 bits and back", () => {
    const cats: SiteCategory[] = [...SITE_TABLE_CLASSES, "sensitive"];
    for (const c of cats) {
      for (const conf of ["high", "low"] as const) {
        const v = encodeSiteValue(c, conf);
        expect(v).toBeGreaterThan(0);
        expect(v).toBeLessThan(16);
        expect(decodeSiteValue(v)).toEqual({ biome: c, confidence: conf });
      }
    }
    expect(decodeSiteValue(0)).toEqual({ biome: null, confidence: null });
  });

  it("keeps false positives near count / 2^32", () => {
    const n = 100_000;
    const table = decodeSiteTable(encodeSiteTable(randomEntries(n, "fp"), OPTS));
    let hits = 0;
    const probes = 50_000;
    for (let i = 0; i < probes; i++) {
      if (siteTableValue(table, siteTableHash(`not-a-real-site-${i}.example`)) !== 0) {
        hits++;
      }
    }
    // Expected ~ probes * n / 2^32 = 1.2; allow a wide margin.
    expect(hits).toBeLessThanOrEqual(10);
  }, 30_000);

  it("uses about 2-3 bytes per entry", () => {
    const n = 100_000;
    const bytes = encodeSiteTable(randomEntries(n, "size"), OPTS);
    expect(bytes.length / n).toBeLessThan(2.7);
  });

  it("rejects malformed tables and bad entries", () => {
    expect(() => decodeSiteTable(new Uint8Array(10))).toThrow();
    const good = encodeSiteTable(randomEntries(10, "bad"), OPTS);
    const bad = good.slice();
    bad[0] = 0;
    expect(() => decodeSiteTable(bad)).toThrow(/magic/);
    expect(() =>
      encodeSiteTable(
        [
          { hash: 5, value: 1 },
          { hash: 5, value: 2 },
        ],
        OPTS,
      ),
    ).toThrow(/duplicate/);
    expect(() => encodeSiteTable([{ hash: 5, value: 0 }], OPTS)).toThrow();
  });
});

describe("bundled snapshot data/site-table.bin", () => {
  const bytes = new Uint8Array(readFileSync(new URL("../../data/site-table.bin", import.meta.url)));
  const table = decodeSiteTable(bytes);

  it("is under 1 MB and carries Tranco, UT1 and Wikidata", () => {
    expect(bytes.length).toBeLessThan(1_000_000);
    expect(table.count).toBeGreaterThan(50_000);
    expect(table.sources & SITE_TABLE_SOURCE.ut1).toBeTruthy();
    expect(table.sources & SITE_TABLE_SOURCE.wikidata).toBeTruthy();
  });

  it("looks up well-known sites from URLs, hostnames and subdomains", () => {
    expect(lookupSite("amazon.com", table).biome).toBe("bazaar");
    expect(lookupSite("https://www.harvard.edu/about", table)).toEqual({
      biome: "highlands",
      confidence: "high",
    });
    expect(lookupSite("edition.cnn.com", table).biome).toBe("swamp");
    expect(lookupSite("reddit.com", table).biome).toBe("reef");
    expect(lookupSite("chase.com", table).biome).toBe("sensitive");
    expect(lookupSite("pornhub.com", table).biome).toBe("sensitive");
  });

  it("returns nothing for unknown sites, non-web input and no table", () => {
    expect(lookupSite("zz-no-such-site-wildweb-test.example", table)).toEqual({
      biome: null,
      confidence: null,
    });
    expect(lookupSite("chrome://settings", table).biome).toBeNull();
    expect(lookupSite("192.168.0.1", table).biome).toBeNull();
    expect(lookupSite("amazon.com", null).biome).toBeNull();
  });
});
