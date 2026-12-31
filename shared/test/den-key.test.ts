import { describe, expect, it } from "vitest";
import {
  BIOMES,
  classifySite,
  DOMAIN_BIOMES,
  isWildDenKey,
  parseWildDenKey,
  siteKeyFor,
  WILDS_PEPPER,
  wildSiteHash,
  wildSiteKey,
} from "../src/index";

// Reference vectors computed independently (Python hashlib.sha256) so a change to
// the pepper or the hashing input fails loudly: it would change every wild spawn.
const VECTORS: Record<string, string> = {
  "wildweb:wilds-den-pepper:v1:chicotimes-daily.com":
    "743e2646cffacea3b891ef43ff2b32c905c040c7465c0f77ff6b7165348be259",
  "wildweb:wilds-den-pepper:v1:example-site.org":
    "a33068c2db5a08e7ac8cce7ed204e3bddd924547bf6335da192c5d5dcbb0d645",
  "chicotimes-daily.com": "86b8faf117c35ebc7729a34265b0854334adee327b54a046e245274417d160f0",
};

function nodeSha256(text: string): string {
  const hex = VECTORS[text];
  if (!hex) {
    throw new Error(`no reference vector for ${text}`);
  }
  return hex;
}

describe("wild site keys (public pepper, on-device only)", () => {
  it("hashes the pepper plus the registrable domain with SHA-256", async () => {
    expect(await wildSiteHash("chicotimes-daily.com")).toBe(
      nodeSha256(`${WILDS_PEPPER}chicotimes-daily.com`),
    );
    // The pepper matters: the bare domain hash is not the key.
    expect(await wildSiteHash("chicotimes-daily.com")).not.toBe(nodeSha256("chicotimes-daily.com"));
    expect(WILDS_PEPPER).toBe("wildweb:wilds-den-pepper:v1:");
  });

  it("builds wilds:<biome>:<hash> for wilds sites and keeps curated domains plain", async () => {
    const wild = classifySite("https://www.chicotimes-daily.com/story");
    expect(wild?.tier).toBe("wilds");
    const key = await siteKeyFor(wild as NonNullable<typeof wild>);
    expect(key).toBe(`wilds:swamp:${nodeSha256(`${WILDS_PEPPER}chicotimes-daily.com`)}`);
    expect(key).not.toContain("chicotimes");

    const curated = classifySite("https://gist.github.com/x");
    expect(await siteKeyFor(curated as NonNullable<typeof curated>)).toBe("github.com");
    expect(DOMAIN_BIOMES["github.com"]).toBeDefined();
  });

  it("gives every subdomain of a site the same key", async () => {
    const a = classifySite("https://blog.knitting-supply-shop.co.uk/a");
    const b = classifySite("knitting-supply-shop.co.uk");
    expect(await siteKeyFor(a as NonNullable<typeof a>)).toBe(
      await siteKeyFor(b as NonNullable<typeof b>),
    );
  });

  it("round-trips through the strict parser for every biome and stable den keys", async () => {
    for (const biome of Object.keys(BIOMES) as Array<keyof typeof BIOMES>) {
      const key = await wildSiteKey("example-site.org", biome);
      expect(parseWildDenKey(key)).toEqual({
        biome,
        hash: nodeSha256(`${WILDS_PEPPER}example-site.org`),
      });
      expect(isWildDenKey(key)).toBe(true);
    }
    const stable = `wilds:${nodeSha256(`${WILDS_PEPPER}example-site.org`)}`;
    expect(parseWildDenKey(stable)).toEqual({
      biome: null,
      hash: nodeSha256(`${WILDS_PEPPER}example-site.org`),
    });
    expect(isWildDenKey(stable)).toBe(true);
  });

  it("rejects malformed wild keys", () => {
    const hash = "a".repeat(64);
    for (const bad of [
      `wilds:desert:${hash}`,
      `wilds:swamp:${"A".repeat(64)}`,
      `wilds:swamp:${"a".repeat(63)}`,
      `wilds:swamp:${"a".repeat(65)}`,
      `wilds:swamp:${"g".repeat(64)}`,
      ` wilds:swamp:${hash}`,
      `wilds:swamp:${hash}\n`,
      `WILDS:swamp:${hash}`,
      "github.com",
      "",
      null,
      42,
    ]) {
      expect(parseWildDenKey(bad), String(bad)).toBeNull();
    }
  });
});
