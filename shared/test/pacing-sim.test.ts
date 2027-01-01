import { describe, expect, it } from "vitest";
import { ENERGY } from "../src/constants";
import {
  type PacingDay,
  reachableDailyQuests,
  simulateFreshPlayer,
  sweepFreshPlayers,
} from "../src/sim/pacing";

// Fresh-player pacing bands (ADR-0295). These pin where a brand-new account's
// loop works and where it stalls: energy inside a session, the first catch,
// and how many of the day-one daily quests a fresh player can actually finish.

const DAY_MINUTES = 24 * 60;

describe("fresh-player pacing (ADR-0295)", () => {
  const sim = simulateFreshPlayer({ seed: "pacing:test:v1", days: 3 });

  it("is deterministic for a seed", () => {
    const a = simulateFreshPlayer({ seed: "pacing:det", days: 2, playerId: "p1" });
    const b = simulateFreshPlayer({ seed: "pacing:det", days: 2, playerId: "p1" });
    expect(b).toEqual(a);
    // Quest ids are day+slot; the draw itself comes from the player's seed.
    const draws = new Set(
      ["p1", "p2", "p3", "p4", "p5"].map((playerId) =>
        simulateFreshPlayer({ seed: "pacing:det", days: 1, playerId })
          .perDay[0]?.quests.map((q) => q.title)
          .join("|"),
      ),
    );
    expect(draws.size).toBeGreaterThan(1);
  });

  it("never spends more energy than the tank refills in a day", () => {
    const perDayCap = ENERGY.cap + (DAY_MINUTES * 60_000) / ENERGY.regenMs;
    for (const day of sim.perDay) {
      expect(day.energySpent, `day ${day.day}`).toBeLessThanOrEqual(perDayCap);
      expect(day.energyEnd).toBeLessThanOrEqual(ENERGY.cap);
      expect(day.energyEnd).toBeGreaterThanOrEqual(0);
    }
    // A 10-minute session never runs dry: energy only stalls inside long sessions.
    expect(sim.perDay[0]?.stallMinutes).toBe(0);
  });

  it("reaches a first scout and a first catch inside day one", () => {
    expect(sim.milestones.firstActionMinute).not.toBeNull();
    expect(sim.milestones.firstScoutMinute).not.toBeNull();
    expect(sim.milestones.firstCatchMinute).not.toBeNull();
    expect(sim.milestones.firstActionMinute as number).toBeLessThan(DAY_MINUTES);
    expect(sim.milestones.firstCatchMinute as number).toBeLessThan(DAY_MINUTES);
    // The first catch is a whole creature, not an evening's grind.
    expect(sim.perDay[0]?.catches).toBeGreaterThanOrEqual(1);
  });

  it("gives every daily quest either a claim or a plain reason it was not claimed", () => {
    const reasons = new Set(["claimed", "system-locked", "other-biome", "energy", "luck"]);
    for (const day of sim.perDay as PacingDay[]) {
      expect(day.quests).toHaveLength(3);
      for (const quest of day.quests) {
        expect(reasons.has(quest.reason), quest.id).toBe(true);
        expect(quest.progress).toBeLessThanOrEqual(quest.goal);
        if (quest.claimedMinute !== null) {
          expect(quest.reason).toBe("claimed");
          expect(quest.progress).toBe(quest.goal);
        }
        if (quest.reason === "system-locked") {
          expect(quest.claimedMinute).toBeNull();
        }
      }
    }
    // Over a full week the same player does claim quests on some days.
    const week = simulateFreshPlayer({ seed: "pacing:test:v1", days: 7 });
    const claimedTotal = week.perDay.reduce((sum, d) => sum + d.questsClaimed, 0);
    expect(claimedTotal).toBeGreaterThanOrEqual(1);
  });

  it("flags that a fresh player's day-one quest set is mostly out of reach", () => {
    // The stall the onboarding has to cover: a brand-new account can only
    // scout and catch, while the daily set draws from every family.
    const sweep = sweepFreshPlayers({ players: 60, seed: "pacing:test:sweep", sessionMinutes: 10 });
    expect(sweep.players).toBe(60);
    expect(sweep.averageLockedDayOne).toBeGreaterThanOrEqual(1);
    expect(sweep.claimedDayOnePct).toBeLessThan(1);
    expect(sweep.caughtInFirstSessionPct).toBeGreaterThanOrEqual(0.7);
    expect(sweep.medianFirstCatchMinute).not.toBeNull();
    expect(sweep.medianFirstCatchMinute as number).toBeLessThan(10);
    expect(reachableDailyQuests(sim)).toBeGreaterThanOrEqual(0);
  });

  it("shows the guaranteed first catch only matters for the stragglers", () => {
    const plain = sweepFreshPlayers({
      players: 60,
      seed: "pacing:test:sweep",
      sessionMinutes: 10,
      firstCatchGuaranteed: false,
    });
    const guaranteed = sweepFreshPlayers({
      players: 60,
      seed: "pacing:test:sweep",
      sessionMinutes: 10,
      firstCatchGuaranteed: true,
    });
    expect(guaranteed.caughtInFirstSessionPct).toBeGreaterThanOrEqual(
      plain.caughtInFirstSessionPct,
    );
    expect(guaranteed.caughtInFirstSessionPct).toBeGreaterThanOrEqual(0.95);
    expect(guaranteed.caughtOnDayOnePct).toBeGreaterThanOrEqual(plain.caughtOnDayOnePct);
    expect(guaranteed.caughtOnDayOnePct).toBeGreaterThanOrEqual(0.95);
  });

  it("stalls on energy only once a session runs longer than the tank", () => {
    const short = simulateFreshPlayer({ seed: "pacing:test:v1", days: 1, sessionMinutes: 10 });
    const long = simulateFreshPlayer({ seed: "pacing:test:v1", days: 1, sessionMinutes: 45 });
    expect(short.totalStallMinutes).toBe(0);
    expect(long.totalStallMinutes).toBeGreaterThan(0);
    expect(long.perDay[0]?.longestStallMinutes).toBeLessThanOrEqual(ENERGY.regenMs / 60_000);
  });
});
