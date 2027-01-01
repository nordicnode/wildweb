import {
  featuredBonusText,
  featuredSiteFor,
  type SiteInfo,
  type WorldPulse,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  FEATURED_EMPTY,
  FEATURED_TITLE,
  featuredHereLine,
  featuredPanelModel,
  featuredRows,
  isFeaturedHere,
} from "../src/site-of-the-day";

const DAY = "0123456789abcdef0123456789abcdef";

function pulse(): WorldPulse {
  return {
    hour: 500_000,
    seed: DAY,
    state: {
      v: 1,
      weather: { block: 1, seed: DAY, prev: DAY },
      day: { index: 1, seed: DAY },
      activity: { attempts: 0, catches: 0 },
    },
  };
}

function curated(domain: string, biome: SiteInfo["biome"]): SiteInfo {
  return { tier: "curated", domain, biome };
}

describe("site of the day in plain words (ADR-0225)", () => {
  it("tells the player when the current curated site is today's featured site", () => {
    const p = pulse();
    const biome = "highlands" as const;
    const featured = featuredSiteFor(p, biome) as string;
    const here = curated(featured, biome);
    expect(isFeaturedHere(p, here)).toBe(true);
    expect(featuredHereLine(p, here)).toBe(`${FEATURED_TITLE}: ${featuredBonusText()}.`);
    expect(featuredHereLine(p, here)).toContain("50% more creatures");
  });

  it("says nothing on another curated site, a wild site, or without a pulse", () => {
    const p = pulse();
    const biome = "highlands" as const;
    const featured = featuredSiteFor(p, biome) as string;
    const other = curated(featured === "mit.edu" ? "harvard.edu" : "mit.edu", biome);
    expect(isFeaturedHere(p, other)).toBe(false);
    expect(featuredHereLine(p, other)).toBeNull();
    const wild: SiteInfo = { tier: "wilds", domain: "example.org", biome };
    expect(featuredHereLine(p, wild)).toBeNull();
    expect(featuredHereLine(null, curated(featured, biome))).toBeNull();
  });

  it("lists the six featured sites for the Hub, one plain line per biome", () => {
    const rows = featuredRows(pulse());
    expect(rows).toHaveLength(6);
    expect(new Set(rows.map((row) => row.biome)).size).toBe(6);
    for (const row of rows) {
      expect(row.line).toContain(row.domain);
      expect(row.line).toContain(featuredBonusText());
      expect(row.line).not.toMatch(/[{}]|undefined|null/);
    }
  });

  it("has an empty state that says what to do next", () => {
    expect(featuredRows(null)).toEqual([]);
    expect(FEATURED_EMPTY.length).toBeGreaterThan(10);
  });

  it("hands the Hub a text-only panel model (title, six lines, empty state)", () => {
    const model = featuredPanelModel(pulse());
    expect(model.title).toBe(FEATURED_TITLE);
    expect(model.lines).toHaveLength(6);
    expect(model.lines).toEqual(featuredRows(pulse()).map((row) => row.line));
    expect(featuredPanelModel(null)).toEqual({
      title: FEATURED_TITLE,
      lines: [],
      empty: FEATURED_EMPTY,
    });
  });
});
