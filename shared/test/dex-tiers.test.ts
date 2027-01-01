import { describe, expect, it } from "vitest";
import {
  DEX_SPECIES_IDS,
  DEX_TIERS,
  dexTierCount,
  dexTierLine,
  dexTierViews,
  mergeDexTierFacts,
  speciesBiome,
  speciesWeatherIds,
  WEATHER_TABLES,
} from "../src";

describe("dex tiers (ADR-0165)", () => {
  it("lists six tiers in display order", () => {
    expect(DEX_TIERS.map((tier) => tier.id)).toEqual([
      "seen",
      "caught",
      "variant",
      "night",
      "weathers",
      "bred",
    ]);
    for (const tier of DEX_TIERS) {
      expect(tier.label.length).toBeGreaterThan(0);
      expect(tier.hint.length).toBeGreaterThan(0);
    }
  });

  it("gives every species the four weathers of its home biome", () => {
    for (const speciesId of DEX_SPECIES_IDS) {
      const biome = speciesBiome(speciesId);
      expect(biome).not.toBeNull();
      const ids = speciesWeatherIds(speciesId);
      expect(ids).toEqual(WEATHER_TABLES[biome as NonNullable<typeof biome>].map((w) => w.id));
      expect(ids).toHaveLength(4);
    }
    expect(speciesWeatherIds("not-a-species")).toEqual([]);
  });

  it("starts an unseen species at 0/6 and completes one tier at a time", () => {
    const bognewt = "bognewt";
    const fresh = dexTierViews(bognewt, {});
    expect(fresh.every((view) => !view.done)).toBe(true);
    expect(fresh.find((view) => view.id === "weathers")).toMatchObject({
      progress: 0,
      total: 4,
      done: false,
    });
    expect(dexTierCount({}, bognewt)).toEqual({ done: 0, total: 6 });

    const seenOnly = dexTierCount({ seen: true }, bognewt);
    expect(seenOnly).toEqual({ done: 1, total: 6 });

    const weathers = speciesWeatherIds(bognewt);
    const record = {
      seen: true,
      caught: true,
      variant: true,
      night: true,
      bred: true,
      weathers,
    };
    expect(dexTierCount(record, bognewt)).toEqual({ done: 6, total: 6 });
    expect(dexTierLine(bognewt, record)).toBe("6/6 · complete");
  });

  it("counts the every-weather tier only when all four are ticked", () => {
    const bognewt = "bognewt";
    const weathers = speciesWeatherIds(bognewt);
    const three = dexTierViews(bognewt, { seen: true, caught: true, weathers: weathers.slice(1) });
    const tier = three.find((view) => view.id === "weathers");
    expect(tier).toMatchObject({ done: false, progress: 3, total: 4 });
    expect(dexTierLine(bognewt, { seen: true, caught: true, weathers: weathers.slice(1) })).toBe(
      "2/6 · next: Variant",
    );
    expect(
      dexTierLine(bognewt, {
        seen: true,
        caught: true,
        variant: true,
        night: true,
        weathers: weathers.slice(1),
      }),
    ).toBe("4/6 · next: Every weather 3/4");

    const allFour = dexTierViews(bognewt, { caught: true, weathers });
    expect(allFour.find((view) => view.id === "weathers")?.done).toBe(true);
  });

  it("ignores weathers that are not in the species' home biome", () => {
    const bognewt = "bognewt";
    const view = dexTierViews(bognewt, { weathers: ["gold-rain", "riptide", "aurora"] });
    expect(view.find((tier) => tier.id === "weathers")).toMatchObject({ progress: 0, total: 4 });
  });

  it("merges recorded events like the SQL upsert: never unsets, keeps weathers sorted", () => {
    const first = mergeDexTierFacts(undefined, { variant: true });
    expect(first).toEqual({ variant: true, night: false, bred: false, weathers: [] });
    const second = mergeDexTierFacts(first, { night: true, weathers: ["drizzle"] });
    expect(second).toEqual({ variant: true, night: true, bred: false, weathers: ["drizzle"] });
    const third = mergeDexTierFacts(second, { weathers: ["drizzle", "clear"], bred: true });
    expect(third).toEqual({
      variant: true,
      night: true,
      bred: true,
      weathers: ["clear", "drizzle"],
    });
    // An empty follow-up never clears a tier.
    expect(mergeDexTierFacts(third, {})).toEqual(third);
  });
});
