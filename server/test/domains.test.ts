import { DOMAIN_BIOMES } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { biomeForDomain } from "../src/domains";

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
