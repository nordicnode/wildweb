import { describe, expect, it } from "vitest";
import type { Creature, MeResponse, QuestClaimResult } from "../src/api";
import { applyQuestClaim } from "../src/quest-claim-state";

// A claimed quest must show its Shells, XP and training points at once
// (ADR-0251): the Trader, the Train spot and the creature card read state.me.

function creature(id: string, xp: number, tpUnspent: number): Creature {
  return {
    id,
    ownerId: "u1",
    speciesId: "bognewt",
    stats: { vigor: 1, bite: 1, guard: 1, wits: 1 },
    care: 0,
    careDay: null,
    status: "home",
    koUntil: null,
    createdAt: "2026-12-31T00:00:00.000Z",
    xp,
    tpUnspent,
  };
}

function me(): MeResponse {
  return {
    userId: "u1",
    profile: {
      id: "u1",
      displayName: "Mikey",
      tribeId: "mossborn",
      tribePickedAt: null,
      energy: 4,
      energyUpdatedAt: "2027-01-01T00:00:00.000Z",
      hatchedAt: null,
      createdAt: "2026-12-31T00:00:00.000Z",
      smallestTribeBonus: false,
      shells: 10,
    },
    creatures: [creature("c1", 100, 1), creature("c2", 40, 0)],
  };
}

function claim(overrides: Partial<QuestClaimResult> = {}): QuestClaimResult {
  return {
    outcome: "claimed",
    alreadyClaimed: false,
    quest: {} as QuestClaimResult["quest"],
    reward: { shells: 15, energy: 2, xp: 130, tp: 2, eggSpecies: null },
    bonus: null,
    progress: { creatureId: "c1", xp: 230, tpUnspent: 3, level: 2 },
    shells: 25,
    energy: 6,
    energyUpdatedAt: "2027-01-01T00:10:00.000Z",
    streak: {} as QuestClaimResult["streak"],
    ...overrides,
  };
}

describe("quest claim state (ADR-0251)", () => {
  it("updates Shells and the claimed creature's XP and training points", () => {
    const next = applyQuestClaim(me(), claim());
    expect(next.profile?.shells).toBe(25);
    const c1 = next.creatures.find((c) => c.id === "c1");
    expect(c1?.xp).toBe(230);
    expect(c1?.tpUnspent).toBe(3);
    const c2 = next.creatures.find((c) => c.id === "c2");
    expect(c2?.xp).toBe(40);
    expect(c2?.tpUnspent).toBe(0);
    expect(next.creatures).toHaveLength(2);
  });

  it("still updates Shells when the reward had no creature progress", () => {
    const next = applyQuestClaim(me(), claim({ progress: null, shells: 32 }));
    expect(next.profile?.shells).toBe(32);
    expect(next.creatures.find((c) => c.id === "c1")?.xp).toBe(100);
  });

  it("leaves a profile-less account alone", () => {
    const next = applyQuestClaim({ ...me(), profile: null }, claim());
    expect(next.profile).toBeNull();
    expect(next.creatures.find((c) => c.id === "c1")?.xp).toBe(230);
  });
});
