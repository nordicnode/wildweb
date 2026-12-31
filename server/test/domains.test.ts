import { DOMAIN_BIOMES, wildSiteKey } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { biomeForDomain, resolveDenKey } from "../src/domains";

describe("biomeForDomain", () => {
  it("accepts every listed registrable domain with its bundled biome", () => {
    for (const [domain, biome] of Object.entries(DOMAIN_BIOMES)) {
      expect(biomeForDomain(domain)).toBe(biome);
    }
  });

  it("normalises case and a trailing dot", () => {
    expect(biomeForDomain(" GitHub.com. ")).toBe("caverns");
  });

  it("rejects subdomains, URLs, unlisted and empty domains", () => {
    expect(biomeForDomain("gist.github.com")).toBeNull();
    expect(biomeForDomain("https://github.com/")).toBeNull();
    expect(biomeForDomain("not-listed.example")).toBeNull();
    expect(biomeForDomain("")).toBeNull();
  });
});

describe("resolveDenKey", () => {
  it("resolves curated domains and wild keys, legacy with biome and stable with null", async () => {
    expect(resolveDenKey(" GitHub.com. ")).toEqual({
      key: "github.com",
      biome: "caverns",
      tier: "curated",
    });
    const key = await wildSiteKey("medieval-history-wiki.org", "highlands");
    expect(resolveDenKey(key)).toEqual({ key, biome: "highlands", tier: "wilds" });
    const stable = `wilds:${"ab".repeat(32)}`;
    expect(resolveDenKey(stable)).toEqual({ key: stable, biome: null, tier: "wilds" });
  });

  it("rejects malformed wild keys, unlisted domains and non-strings", async () => {
    const key = await wildSiteKey("medieval-history-wiki.org", "highlands");
    expect(resolveDenKey(key.toUpperCase())).toBeNull();
    expect(resolveDenKey(`${key}0`)).toBeNull();
    expect(resolveDenKey(key.replace("highlands", "tundra"))).toBeNull();
    expect(resolveDenKey("medieval-history-wiki.org")).toBeNull();
    expect(resolveDenKey("")).toBeNull();
    expect(resolveDenKey(null)).toBeNull();
    expect(resolveDenKey("x".repeat(300))).toBeNull();
  });
});
