import { describe, expect, it } from "vitest";
import { energyStatus } from "../src/panel-state";
import { badgeControlTitle, siteControlLine, underdogNote } from "../src/tribe-control";

// Weekly biome control in plain words (ADR-0160).

const STATE = {
  weekStart: "2026-12-28",
  tallied: false,
  total: 100,
  biomes: [{ biome: "jungle" as const, tribe: "mossborn" as const, score: 30, shareBp: 6000 }],
  tribes: [
    { tribe: "mossborn" as const, score: 60, shareBp: 6000, underdog: false },
    { tribe: "emberclaw" as const, score: 20, shareBp: 2000, underdog: true },
  ],
};

describe("tribe control copy", () => {
  it("names the controller and what it means on the site card", () => {
    expect(siteControlLine(STATE, "jungle", "mossborn")).toBe(
      "Your tribe holds Jungle this week: +10% catch chance here and home advantage in its dens.",
    );
    expect(siteControlLine(STATE, "jungle", "tidewalkers")).toBe(
      "Mossborn holds Jungle this week: +10% catch chance here for its members. Your tribe is the underdog: +1 max energy while under 25% of held dens.",
    );
    expect(siteControlLine(STATE, "swamp", "mossborn")).toBeNull();
    expect(siteControlLine(null, "jungle", "mossborn")).toBeNull();
  });

  it("gives the badge tooltip and the underdog note", () => {
    expect(badgeControlTitle(STATE, "jungle")).toBe(
      "Jungle is held by Mossborn this week: +10% catch chance for its members",
    );
    expect(badgeControlTitle(STATE, "swamp")).toBeNull();
    expect(badgeControlTitle(STATE, null)).toBeNull();
    expect(underdogNote(STATE, "emberclaw")).toContain("+1 max energy");
    expect(underdogNote(STATE, "mossborn")).toBeNull();
  });

  it("shows the underdog's energy cap of 13 in the panel", () => {
    const now = Date.UTC(2027, 0, 1, 12);
    const profile = { energy: 12, energyUpdatedAt: new Date(now).toISOString() };
    expect(energyStatus(profile, now).cap).toBe(12);
    const underdog = energyStatus(profile, now, 1);
    expect(underdog.cap).toBe(13);
    expect(underdog.text).toBe("Energy 12/13 · +1 in 20m");
  });
});
