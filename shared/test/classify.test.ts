import { describe, expect, it } from "vitest";
import {
  BIOMES,
  classifySite,
  DOMAIN_BIOMES,
  isSensitiveDomain,
  registrableDomain,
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
