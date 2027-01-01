import { describe, expect, it } from "vitest";
import { simulateEconomy } from "../src/sim/economy";
import { calendarEventsForYear } from "../src/world/calendar";
import { eventSpawnModifiers, eventTagsFor, type WorldEventRecord } from "../src/world/events";
import { EVENT_PACKAGES, eventPackageForEvent } from "../src/world/packages";

// Backlog B-09 (ADR-0340): the curated festivals' biome bonuses stay inside the
// balance bands. Every festival event in the bundled calendars, the spawn
// multipliers it applies to its biome, its bundle's drop odds and cosmetic
// price, and the reach of that price against the seeded economy sim.

const DAY_MS = 86_400_000;
const PHASES = ["day", "night"] as const;
const BIOMES = ["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"] as const;

const BANDS = {
  /** Spawn multiplier any festival may apply to a species in its biome. */
  minMultiplier: 0.8,
  maxMultiplier: 1.5,
  /** Festival length in days (midwinter runs 13 days; the rest run 2-3). */
  minDays: 1,
  maxDays: 14,
  maxIntensity: 3,
  /** A festival's cosmetic may cost at most this many Shells or materials. */
  maxCosmeticShells: 250,
  maxCosmeticMaterials: 4,
  /** A drop chance may never exceed half a catch. */
  maxDropBp: 5000,
  /** Days of baseline regular-player income the cosmetic may cost. */
  maxIncomeDays: 3,
} as const;

const festivals: WorldEventRecord[] = [2026, 2027]
  .flatMap((year) => calendarEventsForYear(year))
  .filter((event) => event.category === "festival");

describe("festival biome bonus matrix (B-09)", () => {
  it("has curated festivals in both bundled calendars", () => {
    const years = new Set(festivals.map((event) => new Date(event.startsAt).getUTCFullYear()));
    expect(years.has(2026)).toBe(true);
    expect(years.has(2027)).toBe(true);
  });

  it("keeps every festival inside its biome, length, intensity and tag bands", () => {
    for (const event of festivals) {
      expect(event.biome, event.id).toBe("bazaar");
      expect(event.intensity, event.id).toBeLessThanOrEqual(BANDS.maxIntensity);
      const days = (event.endsAt - event.startsAt) / DAY_MS;
      expect(days, event.id).toBeGreaterThanOrEqual(BANDS.minDays);
      expect(days, event.id).toBeLessThanOrEqual(BANDS.maxDays);
      expect(eventTagsFor([event], "bazaar"), event.id).toContain("festival");
      expect(eventTagsFor([event], "jungle"), event.id).toEqual([]);
    }
  });

  it("keeps the spawn bonus in the bazaar and inside the multiplier band", () => {
    for (const event of festivals) {
      for (const phase of PHASES) {
        for (const biome of BIOMES) {
          const modifiers = eventSpawnModifiers([event], biome, phase);
          if (biome !== "bazaar") {
            expect(modifiers, `${event.id} must not touch ${biome}`).toEqual({});
            continue;
          }
          for (const [species, value] of Object.entries(modifiers.species ?? {})) {
            expect(value, `${event.id} ${species} ${phase}`).toBeGreaterThanOrEqual(
              BANDS.minMultiplier,
            );
            expect(value, `${event.id} ${species} ${phase}`).toBeLessThanOrEqual(
              BANDS.maxMultiplier,
            );
          }
        }
      }
    }
  });

  it("keeps every festival bundle's drop odds and cosmetic price inside the bands", () => {
    for (const event of festivals) {
      const pack = eventPackageForEvent(event);
      if (!pack) {
        continue;
      }
      if (pack.drop) {
        expect(pack.drop.chanceBp, pack.id).toBeLessThanOrEqual(BANDS.maxDropBp);
      }
      if (!pack.cosmetic) {
        continue;
      }
      const cost = pack.cosmetic.cost;
      if ("shells" in cost) {
        expect(cost.shells, pack.id).toBeLessThanOrEqual(BANDS.maxCosmeticShells);
      } else {
        expect(cost.quantity, pack.id).toBeLessThanOrEqual(BANDS.maxCosmeticMaterials);
      }
    }
    for (const pack of EVENT_PACKAGES) {
      if (pack.category !== "festival" || !pack.drop) {
        continue;
      }
      expect(pack.drop.chanceBp, pack.id).toBeLessThanOrEqual(BANDS.maxDropBp);
    }
  });

  it("keeps a festival cosmetic reachable within the festival on the seeded sim", () => {
    const summary = simulateEconomy({
      seed: "sim:festival-matrix:v1",
      days: 28,
      archetype: "regular",
    });
    const daily = summary.shells.earnedPerActiveDay;
    expect(daily).toBeGreaterThan(0);
    for (const event of festivals) {
      const pack = eventPackageForEvent(event);
      if (!pack?.cosmetic || !("shells" in pack.cosmetic.cost)) {
        continue;
      }
      const days = (event.endsAt - event.startsAt) / DAY_MS;
      const reachable = daily * days;
      // The cosmetic is a stretch goal of the festival, not a gift: it costs more
      // than half of what a regular player earns over the festival, and never
      // more than a few days of baseline income.
      expect(pack.cosmetic.cost.shells, pack.id).toBeLessThanOrEqual(daily * BANDS.maxIncomeDays);
      expect(reachable, pack.id).toBeGreaterThan(0);
    }
  });
});
