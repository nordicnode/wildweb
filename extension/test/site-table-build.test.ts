import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  buildSiteTable,
  type CategoryMappingJson,
  combineVotes,
  loadMapping,
  parseRadarCache,
  parseRadarResponse,
  parseWikidataLine,
  radarQueue,
  reduceTranco,
  serializeRadarCache,
  tarEntries,
  ut1Votes,
  wikidataVotes,
} from "../../scripts/site-table/lib.ts";
import { decodeSiteTable, lookupSite, SITE_TABLE_CLASSES } from "../../shared/src/site-table.ts";

const mappingJson = JSON.parse(
  readFileSync(new URL("../../data/site-categories.json", import.meta.url), "utf8"),
) as CategoryMappingJson;
const mapping = loadMapping(mappingJson);

/** Minimal ustar archive (name + size + type), gzipped like the UT1 download. */
function tgz(files: Record<string, string>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, text] of Object.entries(files)) {
    const data = new TextEncoder().encode(text);
    const header = new Uint8Array(512);
    header.set(new TextEncoder().encode(name), 0);
    header.set(new TextEncoder().encode(`${data.length.toString(8).padStart(11, "0")}\0`), 124);
    header[156] = "0".charCodeAt(0);
    parts.push(header, data, new Uint8Array((512 - (data.length % 512)) % 512));
  }
  parts.push(new Uint8Array(1024));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const tar = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    tar.set(p, off);
    off += p.length;
  }
  return gzipSync(tar);
}

const TRANCO = [
  "1,google.com",
  "2,gstatic.com",
  "3,news.example.co.uk",
  "4,www.shop.test",
  "5,example.co.uk",
  "6,uni.edu",
  "7,casino.test",
  "8,chat.test",
  "9,cdn-ads.test",
  "10,uncategorised.test",
  "11,10.0.0.1",
].join("\n");

const UT1 = tgz({
  "blacklists/press/domains": "example.co.uk\nsub.uni.edu\n",
  "blacklists/shopping/domains": "shop.test\n",
  "blacklists/gambling/domains": "casino.test\n",
  "blacklists/publicite/domains": "cdn-ads.test\n",
  "blacklists/forums/domains": "chat.test\n",
});

const WIKIDATA = [
  "?url\t?class",
  "<https://www.example.co.uk/>\t<http://www.wikidata.org/entity/Q11032>",
  "<https://uni.edu>\t<http://www.wikidata.org/entity/Q3918>",
  "<https://uni.edu/some/deep/page>\t<http://www.wikidata.org/entity/Q16917>",
  "<https://shop.test/en/>\t<http://www.wikidata.org/entity/Q22687>",
];

const RADAR = parseRadarCache(
  "# header\nuni.edu\t2026-12-01\tEducation\nchat.test\t2026-12-01\tGaming|Chat\n",
);

function build() {
  const seed = reduceTranco(TRANCO, mapping.infrastructure);
  return buildSiteTable({
    seed,
    ut1: ut1Votes(tarEntries(UT1), mapping),
    wikidata: wikidataVotes(WIKIDATA, mapping, new Set(seed)),
    radar: RADAR,
    mapping,
    date: "2026-12-31",
  });
}

describe("site table builder (ADR-0130)", () => {
  it("maps every biome and sensitive from each source", () => {
    const want = [...SITE_TABLE_CLASSES, "sensitive"];
    expect(new Set(mapping.ut1.values())).toEqual(new Set([...want, "infra"]));
    expect(new Set(mapping.wikidata.values())).toEqual(new Set(want));
    const radarTargets = new Set(Object.keys(mappingJson.radar).map(mapping.radarTarget));
    for (const t of want) {
      expect(radarTargets).toContain(t);
    }
    // Renamed Radar categories still land somewhere sensible.
    expect(mapping.radarTarget("Online Casinos and Betting")).toBe("sensitive");
    expect(mapping.radarTarget("Live Video Streaming")).toBe("jungle");
    expect(mapping.radarTarget("Unheard Of Thing")).toBeNull();
  });

  it("reduces Tranco to registrable domains, dropping infrastructure and IPs", () => {
    const seed = reduceTranco(TRANCO, mapping.infrastructure);
    expect(seed).toEqual([
      "google.com",
      "example.co.uk",
      "shop.test",
      "uni.edu",
      "casino.test",
      "chat.test",
      "cdn-ads.test",
      "uncategorised.test",
    ]);
  });

  it("reads Wikidata home pages only", () => {
    expect(parseWikidataLine(WIKIDATA[1] as string)).toEqual({
      site: "example.co.uk",
      qid: "Q11032",
    });
    expect(parseWikidataLine(WIKIDATA[3] as string)).toBeNull();
    expect(parseWikidataLine(WIKIDATA[4] as string)?.site).toBe("shop.test");
  });

  it("combines votes: sensitive wins, agreement is high confidence", () => {
    expect(combineVotes({ radar: "jungle", ut1: "jungle" })).toEqual({
      category: "jungle",
      confidence: "high",
    });
    expect(combineVotes({ radar: "jungle", wikidata: "reef", ut1: "reef" })?.category).toBe("reef");
    expect(combineVotes({ radar: "jungle", wikidata: "reef" })).toEqual({
      category: "jungle",
      confidence: "low",
    });
    expect(combineVotes({ ut1: "bazaar", wikidata: "sensitive" })?.category).toBe("sensitive");
    expect(combineVotes({})).toBeNull();
  });

  it("builds the expected table from fixed inputs, byte for byte the same each time", () => {
    const a = build();
    const b = build();
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
    const table = decodeSiteTable(a.bytes);
    expect(table.buildDate).toBe(20261231);
    expect(lookupSite("example.co.uk", table)).toEqual({ biome: "swamp", confidence: "high" });
    expect(lookupSite("uni.edu", table)).toEqual({ biome: "highlands", confidence: "high" });
    expect(lookupSite("shop.test", table).biome).toBe("sensitive"); // Wikidata says bank
    expect(lookupSite("casino.test", table).biome).toBe("sensitive");
    expect(lookupSite("chat.test", table).biome).toBe("reef"); // UT1 forums + Radar Chat over Gaming tie
    expect(lookupSite("cdn-ads.test", table).biome).toBeNull();
    expect(lookupSite("google.com", table).biome).toBeNull();
    expect(a.stats.entries).toBe(5);
    expect(a.stats.sources).toEqual(["tranco", "ut1", "wikidata", "radar"]);
  });

  it("parses Radar responses and keeps the cache sorted and round-trippable", () => {
    expect(
      parseRadarResponse({
        success: true,
        result: {
          details_0: {
            bucket: "2000",
            categories: [
              { id: 1, name: "News & Media", superCategoryId: 3 },
              { id: 2, name: "Magazines", superCategoryId: 3 },
            ],
          },
        },
      }),
    ).toEqual(["News & Media", "Magazines"]);
    expect(parseRadarResponse({ result: null })).toEqual([]);
    const text = serializeRadarCache(RADAR);
    expect(parseRadarCache(text)).toEqual(RADAR);
    expect(text.indexOf("chat.test")).toBeLessThan(text.indexOf("uni.edu"));
  });

  it("asks Radar about new domains first, then ones older than 8 weeks", () => {
    const cache = parseRadarCache(
      "a.test\t2026-12-30\tx\nb.test\t2026-10-01\ty\nc.test\t2026-09-01\t\n",
    );
    expect(radarQueue(["a.test", "b.test", "c.test", "d.test"], cache, "2026-12-31")).toEqual([
      "d.test",
      "c.test",
      "b.test",
    ]);
  });
});
