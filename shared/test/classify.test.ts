import { describe, expect, it } from "vitest";
import {
  BIOMES,
  biomeForDenKey,
  classifySite,
  DOMAIN_BIOMES,
  decodeSiteTable,
  denPosition,
  encodeSiteTable,
  isSensitiveDomain,
  registrableDomain,
  type SiteCategory,
  siteTableHash,
} from "../src/index";

describe("registrableDomain", () => {
  it("keeps the last two labels, or three under a two-part suffix", () => {
    expect(registrableDomain("blog.example.com")).toBe("example.com");
    expect(registrableDomain("a.b.shop.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("example.com")).toBe("example.com");
  });
});

describe("classifySite", () => {
  it("keeps curated sites on their hand-tuned biome", () => {
    expect(classifySite("https://gist.github.com/x")).toEqual({
      domain: "github.com",
      biome: DOMAIN_BIOMES["github.com"],
      tier: "curated",
    });
  });

  it("puts any other site in the wilds with a keyword biome", () => {
    expect(classifySite("https://www.chicotimes-daily.com/story")).toEqual({
      domain: "chicotimes-daily.com",
      biome: "swamp",
      tier: "wilds",
    });
    expect(classifySite("knitting-supply-shop.co.uk")?.biome).toBe("bazaar");
    expect(classifySite("tiny-rust-docs.dev")?.biome).toBe("caverns");
    expect(classifySite("retro-arcade-games.net")?.biome).toBe("jungle");
    expect(classifySite("birdwatchers-forum.org")?.biome).toBe("reef");
    expect(classifySite("medieval-history-wiki.org")?.biome).toBe("highlands");
  });

  it("gives unmatched sites a stable hashed biome", () => {
    const a = classifySite("zxqvbn.com");
    const b = classifySite("https://www.zxqvbn.com/anything");
    expect(a?.tier).toBe("wilds");
    expect(a).toEqual(b);
    expect(Object.keys(BIOMES)).toContain(a?.biome);
  });

  it("spreads unmatched sites across every biome", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 300; i += 1) {
      seen.add(classifySite(`qz${i}xk.com`)?.biome ?? "none");
    }
    expect([...seen].sort()).toEqual(Object.keys(BIOMES).sort());
  });

  it("never makes sensitive sites playable", () => {
    for (const site of [
      "mycitybank.com",
      "online-banking.example.co.uk",
      "chico-health-clinic.org",
      "irs.gov",
      "dmv.ca.gov",
      "best-casino-bonus.com",
      "someone.xxx",
      "quick-loans-now.net",
      "dating-for-gamers.com",
      "login.example.com",
    ]) {
      expect(classifySite(site), site).toBeNull();
    }
    expect(isSensitiveDomain("knittingclub.org")).toBe(false);
  });

  it("ignores non-web URLs, IPs and localhost", () => {
    for (const input of [
      "chrome://settings",
      "file:///tmp/a.html",
      "http://192.168.1.10/",
      "localhost",
      "intranet",
    ]) {
      expect(classifySite(input), input).toBeNull();
    }
  });
});

function tableFor(entries: Array<[string, SiteCategory]>) {
  return decodeSiteTable(
    encodeSiteTable(
      entries.map(([domain, category]) => ({
        hash: siteTableHash(domain),
        value:
          category === "sensitive"
            ? 7
            : (["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"].indexOf(category) +
                1) |
              8,
      })),
      { buildDate: 20261231, sources: 1 },
    ),
  );
}

describe("classifySite v2 lookup order (ADR-0135)", () => {
  it("uses the category table before name rules, including sensitive entries", () => {
    const table = tableFor([
      ["bank-themed-shop.com", "sensitive"],
      ["quiet-heron-birding-forum.org", "caverns"],
      ["knitting-supply-shop.co.uk", "reef"],
    ]);
    expect(classifySite("https://www.bank-themed-shop.com/x", DOMAIN_BIOMES, { table })).toBeNull();
    expect(classifySite("quiet-heron-birding-forum.org", DOMAIN_BIOMES, { table })).toEqual({
      domain: "quiet-heron-birding-forum.org",
      biome: "caverns",
      tier: "wilds",
    });
    expect(classifySite("knitting-supply-shop.co.uk", DOMAIN_BIOMES, { table })?.biome).toBe(
      "reef",
    );
  });

  it("keeps curated sites above the table and stable biome above both", () => {
    const table = tableFor([["github.com", "swamp"]]);
    expect(classifySite("gist.github.com", DOMAIN_BIOMES, { table })?.tier).toBe("curated");
    expect(classifySite("github.com", DOMAIN_BIOMES, { table, stableBiome: "reef" })?.tier).toBe(
      "curated",
    );
    expect(
      classifySite("bank-themed-shop.com", DOMAIN_BIOMES, {
        table: tableFor([["bank-themed-shop.com", "sensitive"]]),
        stableBiome: "jungle",
      }),
    ).toEqual({ domain: "bank-themed-shop.com", biome: "jungle", tier: "wilds" });
  });

  it("uses page signals when the table has no entry, and abstains back to name rules", () => {
    const page = { title: "Documentation", schemaTypes: ["APIReference"] };
    expect(
      classifySite("quiet-heron-birding-forum.org", DOMAIN_BIOMES, { pageSignals: page })?.biome,
    ).toBe("caverns");
    // An empty page abstains, so the name rule still picks reef.
    expect(
      classifySite("quiet-heron-birding-forum.org", DOMAIN_BIOMES, {
        pageSignals: { title: "" },
      })?.biome,
    ).toBe("reef");
    // A sensitive page verdict is never playable.
    expect(
      classifySite("quiet-heron-birding-forum.org", DOMAIN_BIOMES, {
        pageSignals: { title: "", schemaTypes: ["BankOrCreditUnion"] },
      }),
    ).toBeNull();
  });

  it("honours an explicit page verdict (locked vote) and stable biome above it", () => {
    expect(
      classifySite("quiet-heron-birding-forum.org", DOMAIN_BIOMES, { pageBiome: "highlands" })
        ?.biome,
    ).toBe("highlands");
    expect(
      classifySite("quiet-heron-birding-forum.org", DOMAIN_BIOMES, { pageBiome: "sensitive" }),
    ).toBeNull();
    expect(
      classifySite("quiet-heron-birding-forum.org", DOMAIN_BIOMES, {
        pageBiome: "highlands",
        stableBiome: "jungle",
      })?.biome,
    ).toBe("jungle");
  });

  it("places stable wild den keys with an explicit biome", () => {
    const key = `wilds:${"ab".repeat(32)}`;
    expect(biomeForDenKey(key, "reef")).toBe("reef");
    expect(biomeForDenKey(key)).toBeNull();
    const point = denPosition(key, "reef");
    expect(point).not.toBeNull();
    expect(denPosition(key)).toBeNull();
  });
});
