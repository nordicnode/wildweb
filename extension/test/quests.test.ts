import { describe, expect, it } from "vitest";
import type { QuestClaimResult, QuestsResponse, QuestView } from "../src/api";
import {
  canClaimQuest,
  canRerollQuest,
  questClaimNotice,
  questProgressText,
  questRewardLine,
  questRow,
  questSectionModel,
  questStreakLine,
} from "../src/quests";

function quest(overrides: Partial<QuestView> = {}): QuestView {
  return {
    id: "d20822-0",
    period: "daily",
    periodIndex: 20822,
    slot: 0,
    templateId: "scout-dens",
    family: "scout",
    trust: "server",
    metric: "scout",
    mode: "count",
    goal: 3,
    title: "Scout 3 dens",
    hint: "Scout dens on any sites you visit.",
    reward: { shells: 15, energy: 1, xp: 30, tp: 0, egg: false, eggSpecies: null },
    param: null,
    rerolled: false,
    progress: 1,
    complete: false,
    claimed: false,
    ...overrides,
  };
}

function listing(overrides: Partial<QuestsResponse> = {}): QuestsResponse {
  return {
    day: 20822,
    week: 2975,
    now: 1,
    resetsAt: 2,
    weekResetsAt: 3,
    daily: [
      quest(),
      quest({
        id: "d20822-1",
        slot: 1,
        templateId: "catch-any",
        family: "catch",
        title: "Catch 2 creatures",
        metric: "catch",
        goal: 2,
        reward: { shells: 15, energy: 2, xp: 35, tp: 0, egg: false, eggSpecies: null },
        progress: 2,
        complete: true,
      }),
      quest({
        id: "d20822-2",
        slot: 2,
        templateId: "cleanse-any",
        family: "cleanse",
        title: "Cleanse 2 blights",
        metric: "cleanse",
        goal: 2,
        reward: { shells: 20, energy: 1, xp: 40, tp: 0, egg: false, eggSpecies: null },
        progress: 2,
        complete: true,
        claimed: true,
      }),
    ],
    weekly: [
      quest({
        id: "w2975-0",
        period: "weekly",
        periodIndex: 2975,
        slot: 0,
        templateId: "w-catch-many",
        family: "catch",
        title: "Catch 15 creatures",
        metric: "catch",
        goal: 15,
        reward: { shells: 80, energy: 4, xp: 130, tp: 2, egg: true, eggSpecies: "bognewt" },
        progress: 15,
        complete: true,
      }),
    ],
    rerolledSlot: null,
    rerollAvailable: true,
    shells: 120,
    streak: { current: 2, best: 4, doneToday: false, toBonus: 5, lastDay: 20821 },
    rules: { streakDays: 7, streakBonusShells: 100, streakBonusXp: 150 },
    ...overrides,
  };
}

describe("quest reward and progress text (ADR-0101)", () => {
  it("formats the reward line with Shells, energy and XP, and the egg when there is one", () => {
    expect(
      questRewardLine({ shells: 20, energy: 1, xp: 40, tp: 0, egg: false, eggSpecies: null }),
    ).toBe("+20 Shells, +1 energy, +40 XP");
    expect(
      questRewardLine({ shells: 80, energy: 4, xp: 130, tp: 2, egg: true, eggSpecies: "bognewt" }),
    ).toBe("+80 Shells, +4 energy, +130 XP, +2 training points, +1 Bognewt egg");
    expect(
      questRewardLine({ shells: 100, energy: 0, xp: 150, tp: 0, egg: true, eggSpecies: null }),
    ).toBe("+100 Shells, +150 XP, +1 egg");
    // Claim responses carry the egg species without the template's egg flag.
    expect(questRewardLine({ shells: 15, energy: 1, xp: 30, tp: 0, eggSpecies: null })).toBe(
      "+15 Shells, +1 energy, +30 XP",
    );
    expect(questRewardLine({ shells: 80, energy: 3, xp: 140, tp: 0, eggSpecies: "glowmoth" })).toBe(
      "+80 Shells, +3 energy, +140 XP, +1 Glowmoth egg",
    );
  });

  it("adds the material a quest pays on claim (ADR-0255)", () => {
    expect(
      questRewardLine({
        shells: 70,
        energy: 3,
        xp: 120,
        tp: 2,
        egg: true,
        eggSpecies: "bognewt",
        material: { id: "peat", count: 2 },
      }),
    ).toBe("+70 Shells, +3 energy, +120 XP, +2 training points, +1 Bognewt egg, +2 Bog Peat");
    expect(
      questRewardLine({ shells: 15, energy: 1, xp: 30, tp: 0, eggSpecies: null, material: null }),
    ).toBe("+15 Shells, +1 energy, +30 XP");
  });

  it("adds the scroll a quest pays, and the Shells fallback (ADR-0705)", () => {
    expect(
      questRewardLine({
        shells: 90,
        energy: 4,
        xp: 150,
        tp: 2,
        eggSpecies: "bognewt",
        scroll: "type",
      }),
    ).toBe(
      "+90 Shells, +4 energy, +150 XP, +2 training points, +1 Bognewt egg, +1 technique scroll for your partner's types",
    );
    expect(
      questRewardLine({
        shells: 90,
        energy: 4,
        xp: 150,
        tp: 2,
        eggSpecies: "bognewt",
        scroll: "scroll-bog-surge",
      }),
    ).toContain("+1 technique scroll");
    expect(
      questRewardLine({
        shells: 90,
        energy: 4,
        xp: 150,
        tp: 2,
        eggSpecies: null,
        scroll: null,
        scrollShells: 20,
      }),
    ).toContain("+20 Shells instead of a scroll");
  });

  it("shows progress as n / goal", () => {
    expect(questProgressText({ progress: 0, goal: 3 })).toBe("0 / 3");
    expect(questProgressText({ progress: 2, goal: 2 })).toBe("2 / 2");
  });

  it("offers Claim only on a complete, unclaimed quest", () => {
    expect(canClaimQuest({ complete: true, claimed: false })).toBe(true);
    expect(canClaimQuest({ complete: true, claimed: true })).toBe(false);
    expect(canClaimQuest({ complete: false, claimed: false })).toBe(false);
  });

  it("offers Reroll only on unclaimed daily slots while today's reroll is unused", () => {
    const available = { rerollAvailable: true };
    expect(canRerollQuest({ period: "daily", claimed: false }, available)).toBe(true);
    expect(canRerollQuest({ period: "daily", claimed: true }, available)).toBe(false);
    expect(canRerollQuest({ period: "weekly", claimed: false }, available)).toBe(false);
    expect(canRerollQuest({ period: "daily", claimed: false }, { rerollAvailable: false })).toBe(
      false,
    );
  });
});

describe("quest streak and section model", () => {
  it("writes the streak as plain text", () => {
    expect(
      questStreakLine({ current: 0, best: 0, doneToday: false, toBonus: 7, lastDay: null }),
    ).toBe("Streak: 0 days · bonus in 7 days");
    expect(questStreakLine({ current: 1, best: 1, doneToday: false, toBonus: 6, lastDay: 1 })).toBe(
      "Streak: 1 day · bonus in 6 days",
    );
    expect(questStreakLine({ current: 2, best: 4, doneToday: false, toBonus: 5, lastDay: 1 })).toBe(
      "Streak: 2 days · best 4 · bonus in 5 days",
    );
    expect(questStreakLine({ current: 7, best: 7, doneToday: true, toBonus: 7, lastDay: 1 })).toBe(
      "Streak: 7 days · today done",
    );
  });

  it("builds rows for today's daily and weekly quests with the right buttons", () => {
    const model = questSectionModel(listing());
    expect(model.shellsText).toBe("Shells: 120");
    expect(model.streakText).toBe("Streak: 2 days · best 4 · bonus in 5 days");
    expect(model.daily).toHaveLength(3);
    expect(model.weekly).toHaveLength(1);

    const [open, complete, claimed] = model.daily;
    expect(open).toMatchObject({
      id: "d20822-0",
      title: "Scout 3 dens",
      progressText: "1 / 3",
      rewardText: "+15 Shells, +1 energy, +30 XP",
      statusText: null,
      canClaim: false,
      canReroll: true,
      claimed: false,
    });
    expect(complete).toMatchObject({
      title: "Catch 2 creatures",
      progressText: "2 / 2",
      statusText: "Ready to claim",
      canClaim: true,
      canReroll: true,
    });
    expect(claimed).toMatchObject({
      progressText: "2 / 2",
      statusText: "Claimed",
      canClaim: false,
      canReroll: false,
      claimed: true,
    });

    const weekly = model.weekly[0];
    expect(weekly).toMatchObject({
      id: "w2975-0",
      period: "weekly",
      title: "Catch 15 creatures",
      progressText: "15 / 15",
      rewardText: "+80 Shells, +4 energy, +130 XP, +2 training points, +1 Bognewt egg",
      statusText: "Ready to claim",
      canClaim: true,
      canReroll: false,
    });
  });

  it("hides every Reroll button once today's reroll is used", () => {
    const model = questSectionModel(listing({ rerollAvailable: false, rerolledSlot: 0 }));
    expect(model.daily.every((row) => !row.canReroll)).toBe(true);
    // Claim still shows on complete, unclaimed quests.
    expect(model.daily[1]?.canClaim).toBe(true);
  });

  it("keeps a rerolled slot's new title and reward from the listing", () => {
    const rerolled = quest({
      slot: 0,
      rerolled: true,
      templateId: "scout-biomes",
      title: "Scout 2 biomes",
      metric: "scout.biome.",
      mode: "distinct",
      goal: 2,
      reward: { shells: 20, energy: 1, xp: 40, tp: 0, egg: false, eggSpecies: null },
      progress: 1,
    });
    const model = questSectionModel(
      listing({ daily: [rerolled], rerollAvailable: false, rerolledSlot: 0 }),
    );
    expect(questRow(rerolled, { rerollAvailable: false })).toMatchObject({
      title: "Scout 2 biomes",
      progressText: "1 / 2",
      rewardText: "+20 Shells, +1 energy, +40 XP",
      rerolled: true,
      canReroll: false,
    });
    expect(model.daily[0]?.rerolled).toBe(true);
  });
});

describe("claim notices", () => {
  const base: QuestClaimResult = {
    outcome: "claimed",
    alreadyClaimed: false,
    quest: quest({ progress: 3, complete: true, claimed: true }),
    reward: { shells: 15, energy: 1, xp: 30, tp: 0, eggSpecies: null },
    bonus: null,
    progress: { creatureId: "c1", xp: 30, tpUnspent: 0, level: 3 },
    shells: 135,
    energy: 12,
    energyUpdatedAt: "2027-01-04T12:10:00.000Z",
    streak: { current: 2, best: 4, doneToday: false, toBonus: 5, lastDay: 20821 },
  };

  it("names the reward claimed", () => {
    expect(questClaimNotice(base)).toBe("You claimed +15 Shells, +1 energy, +30 XP.");
    expect(
      questClaimNotice({
        ...base,
        reward: { shells: 80, energy: 4, xp: 130, tp: 2, eggSpecies: "bognewt" },
      }),
    ).toBe("You claimed +80 Shells, +4 energy, +130 XP, +2 training points, +1 Bognewt egg.");
  });

  it("adds the streak bonus when one was paid", () => {
    expect(
      questClaimNotice({
        ...base,
        bonus: { days: 7, shells: 100, eggSpecies: "glowmoth" },
      }),
    ).toBe(
      "You claimed +15 Shells, +1 energy, +30 XP. 7-day streak! +100 Shells, +150 XP, +1 Glowmoth egg.",
    );
  });

  it("says nothing was granted again on an already claimed quest", () => {
    expect(questClaimNotice({ ...base, outcome: "already_claimed", alreadyClaimed: true })).toBe(
      "That quest was already claimed.",
    );
  });
});
