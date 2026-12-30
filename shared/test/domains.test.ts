import { describe, expect, it } from "vitest";
import domainsJson from "../../data/domains.json";
import domainsText from "../../data/domains.json?raw";
import type { BiomeId } from "../src/index";
import { BIOMES, DOMAIN_BIOMES, findListedDomain, lookupBiome } from "../src/index";

const domainsOnDisk = domainsJson as Record<string, string>;
const domains = Object.entries(domainsOnDisk);
const biomeIds = new Set(Object.keys(BIOMES));

const COMMON_SECOND_LEVEL_SUFFIXES = new Set([
  "ac.jp",
  "ac.kr",
  "ac.nz",
  "ac.uk",
  "ac.za",
  "co.jp",
  "co.ke",
  "co.kr",
  "co.nz",
  "co.uk",
  "co.za",
  "com.ar",
  "com.au",
  "com.br",
  "com.cn",
  "com.hk",
  "com.mx",
  "com.sg",
  "com.tw",
  "co.in",
  "edu.au",
  "edu.cn",
  "edu.co",
  "edu.hk",
  "edu.in",
  "edu.sg",
  "net.au",
  "or.jp",
  "or.kr",
  "org.uk",
]);

const BLOCKED_DOMAINS = [
  "pornhub.com",
  "xhamster.com",
  "xvideos.com",
  "xnxx.com",
  "redtube.com",
  "youporn.com",
  "onlyfans.com",
  "fansly.com",
  "chaturbate.com",
  "livejasmin.com",
  "stripchat.com",
  "sex.com",
  "bet365.com",
  "betway.com",
  "draftkings.com",
  "fanduel.com",
  "pokerstars.com",
  "partypoker.com",
  "betfair.com",
  "williamhill.com",
  "ladbrokes.com",
  "unibet.com",
  "bwin.com",
  "stake.com",
  "bovada.lv",
  "888casino.com",
  "casumo.com",
  "leovegas.com",
  "sportsbet.com.au",
  "tab.com.au",
  "chase.com",
  "bankofamerica.com",
  "wellsfargo.com",
  "citi.com",
  "citibank.com",
  "hsbc.com",
  "barclays.com",
  "natwest.com",
  "lloydsbank.com",
  "santander.com",
  "goldmansachs.com",
  "jpmorganchase.com",
  "americanexpress.com",
  "visa.com",
  "mastercard.com",
  "capitalone.com",
  "usbank.com",
  "truist.com",
  "pnc.com",
  "td.com",
  "anz.com",
  "westpac.com.au",
  "nab.com.au",
  "commonwealthbank.com.au",
  "coinbase.com",
  "binance.com",
  "kraken.com",
  "crypto.com",
  "gemini.com",
  "bybit.com",
  "okx.com",
  "webmd.com",
  "healthline.com",
  "mayoclinic.org",
  "clevelandclinic.org",
  "hopkinsmedicine.org",
  "kaiserpermanente.org",
  "nhs.uk",
  "cdc.gov",
  "nih.gov",
  "patient.info",
  "drugs.com",
  "medicalnewstoday.com",
  "verywellhealth.com",
  "unitedhealthcare.com",
  "cigna.com",
  "aetna.com",
  "humana.com",
  "cerner.com",
  "athenahealth.com",
];

describe("data/domains.json", () => {
  it("contains at least 900 domains", () => {
    expect(domains.length).toBeGreaterThanOrEqual(900);
  });

  it("has no duplicate keys in the file text", () => {
    const keysInText = [...domainsText.matchAll(/^\s*"([^"]+)":/gm)].map((match) => match[1]);
    expect(keysInText.length).toBe(domains.length);
    expect(new Set(keysInText).size).toBe(keysInText.length);
  });

  it("is bundled unchanged as DOMAIN_BIOMES", () => {
    expect(DOMAIN_BIOMES).toEqual(domainsOnDisk);
  });

  it("maps every domain to exactly one known biome, with at least 100 per biome", () => {
    const counts = new Map<string, number>();
    for (const [, biome] of domains) {
      expect(biomeIds.has(biome)).toBe(true);
      counts.set(biome, (counts.get(biome) ?? 0) + 1);
    }
    expect([...counts.keys()].sort()).toEqual([...biomeIds].sort());
    for (const biomeId of biomeIds) {
      expect(counts.get(biomeId) ?? 0, biomeId).toBeGreaterThanOrEqual(100);
    }
  });

  it("stores only lowercase registrable domains, with no www or subdomain keys", () => {
    for (const [domain] of domains) {
      expect(domain, domain).toBe(domain.toLowerCase());
      expect(domain.startsWith("www."), domain).toBe(false);
      expect(domain, domain).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
      const labels = domain.split(".");
      expect(labels.length, domain).toBeLessThanOrEqual(3);
      const lastTwo = labels.slice(-2).join(".");
      if (labels.length === 3) {
        expect(COMMON_SECOND_LEVEL_SUFFIXES.has(lastTwo), domain).toBe(true);
      } else {
        expect(COMMON_SECOND_LEVEL_SUFFIXES.has(domain), domain).toBe(false);
      }
    }
  });

  it("has no key that is a parent of another key", () => {
    const keys = new Set(domains.map(([domain]) => domain));
    for (const domain of keys) {
      for (const other of keys) {
        if (other !== domain && other.endsWith(`.${domain}`)) {
          expect(other, `${domain} is a parent of ${other}`).toBe(`${domain}.never`);
        }
      }
    }
  });

  it("excludes adult, gambling, banking, finance and health-record sites", () => {
    const keys = new Set(domains.map(([domain]) => domain));
    for (const blocked of BLOCKED_DOMAINS) {
      expect(keys.has(blocked), blocked).toBe(false);
    }
    for (const domain of keys) {
      for (const label of domain.split(".")) {
        expect(label.includes("porn"), domain).toBe(false);
        expect(label.includes("casino"), domain).toBe(false);
        expect(label.includes("escort"), domain).toBe(false);
        expect(label.includes("onlyfans"), domain).toBe(false);
      }
    }
  });

  it("round-trips every listed domain, with and without www", () => {
    for (const [domain, biome] of domains) {
      expect(lookupBiome(domain), domain).toBe(biome);
      expect(lookupBiome(`www.${domain}`), `www.${domain}`).toBe(biome);
    }
  });
});

describe("lookupBiome", () => {
  it.each([
    ["bbc.co.uk", "swamp"],
    ["www.bbc.co.uk", "swamp"],
    ["https://www.bbc.co.uk/news/articles/c123?at_medium=RSS", "swamp"],
    ["news.bbc.co.uk", "swamp"],
    ["WWW.BBC.CO.UK", "swamp"],
    ["bbc.co.uk.", "swamp"],
    ["nytimes.com", "swamp"],
    ["www.amazon.com", "bazaar"],
    ["amazon.co.uk", "bazaar"],
    ["shop.sainsburys.co.uk", "bazaar"],
    ["github.com", "caverns"],
    ["api.github.com", "caverns"],
    ["https://user:pass@www.github.com:8443/org/repo?tab=readme", "caverns"],
    ["github.com:443", "caverns"],
    ["m.facebook.com", "reef"],
    ["en.wikipedia.org", "highlands"],
    ["https://en.wikipedia.org/wiki/Steel", "highlands"],
    ["youtube.com", "jungle"],
    ["www.netflix.com", "jungle"],
  ])("looks up %s as %s", (input, biome) => {
    expect(lookupBiome(input)).toBe(biome);
  });

  it.each([
    "www.bbc.co.uk",
    "www.theguardian.co.uk",
    "shop.woolworths.com.au",
    "www.rakuten.co.jp",
    "www.mercadolivre.com.br",
    "www.cambridge.ac.uk",
    "www.unimelb.edu.au",
  ])("handles two-part TLDs in %s", (input) => {
    expect(lookupBiome(input)).not.toBeNull();
  });

  it("returns null for unknown and spoofed sites", () => {
    for (const input of [
      "example.com",
      "www.example.co.uk",
      "notbbc.co.uk",
      "fakewikipedia.org",
      "bbc.co.uk.evil-example.com",
      "wikipedia.org.evil-example.com",
      "https://bbc.co.uk@evil-example.com/phish",
      "com",
      "",
      "   ",
      "/just/a/path",
    ]) {
      expect(lookupBiome(input), input).toBeNull();
    }
  });

  it("returns null for IP addresses and localhost", () => {
    for (const input of [
      "127.0.0.1",
      "8.8.8.8",
      "192.168.1.1:8080/admin",
      "https://10.0.0.1/path",
      "[::1]",
      "https://[::1]:3000/",
      "::1",
      "localhost",
      "localhost:3000",
      "http://localhost:3000/path",
      "api.localhost",
    ]) {
      expect(lookupBiome(input), input).toBeNull();
    }
  });

  it("returns null for non-http schemes", () => {
    for (const input of [
      "chrome://extensions/",
      "chrome-extension://abcdefghijklmnop/popup.html",
      "moz-extension://abcdefghijklmnop/popup.html",
      "file:///home/user/page.html",
      "about:blank",
      "data:text/html,<h1>hi</h1>",
      "javascript:alert(1)",
      "mailto:someone@bbc.co.uk",
      "ftp://bbc.co.uk/file.txt",
    ]) {
      expect(lookupBiome(input), input).toBeNull();
    }
  });

  it("accepts a caller-supplied domain map", () => {
    expect(
      lookupBiome("www.example.co.uk", new Map<string, BiomeId>([["example.co.uk", "swamp"]])),
    ).toBe("swamp");
    expect(lookupBiome("shop.example.com", { "example.com": "bazaar" })).toBe("bazaar");
    expect(lookupBiome("other.example.org", { "example.com": "bazaar" })).toBeNull();
    expect(
      lookupBiome("news.bbc.co.uk", {
        "bbc.co.uk": "swamp",
        "news.bbc.co.uk": "jungle",
      }),
    ).toBe("jungle");
  });

  it("ignores invalid biome values in a caller-supplied map", () => {
    const invalid = { "example.com": "bogus" } as unknown as Record<string, BiomeId>;
    expect(lookupBiome("www.example.com", invalid)).toBeNull();
  });

  it("findListedDomain returns the registrable den key with its biome", () => {
    expect(findListedDomain("https://www.bbc.co.uk/news/world")).toEqual({
      domain: "bbc.co.uk",
      biome: DOMAIN_BIOMES["bbc.co.uk"],
    });
    expect(findListedDomain("gist.github.com")).toEqual({ domain: "github.com", biome: "caverns" });
    expect(findListedDomain("not-listed.example")).toBeNull();
    expect(findListedDomain("http://127.0.0.1:8080/")).toBeNull();
  });
});
