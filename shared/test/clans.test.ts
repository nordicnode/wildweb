import { describe, expect, it } from "vitest";
import {
  CLAN,
  CLAN_NAME_PREFIXES,
  CLAN_NAME_SUFFIXES,
  CLAN_SIZE_BRACKETS,
  CLAN_WARBAND_GOALS,
  CLAN_WEEKLY_GOALS,
  clanGoalEggSpecies,
  clanGoalMaterial,
  clanGoalRateBp,
  clanGoalTarget,
  clanGoalThreshold,
  clanGoalView,
  clanNameChoices,
  clanNameFromSeed,
  clanOfficerCap,
  clanRankLabel,
  clanSizeBracket,
  clanWarbandGoal,
  clanWarbandGoalView,
  clanWeeklyGoal,
  isCuratedClanName,
  REGION_NAME_PREFIXES,
  REGION_NAME_SUFFIXES,
  regionNameFor,
} from "../src/clans";

describe("clans shared rules (ADR-0119)", () => {
  it("validates the curated word lists and names", () => {
    for (const list of [
      CLAN_NAME_PREFIXES,
      CLAN_NAME_SUFFIXES,
      REGION_NAME_PREFIXES,
      REGION_NAME_SUFFIXES,
    ]) {
      expect(list.length).toBeGreaterThanOrEqual(20);
      expect(new Set(list).size).toBe(list.length);
      for (const word of list) {
        expect(word).toMatch(/^[A-Z][a-z]{2,15}$/);
      }
    }
    expect(isCuratedClanName("Amber Wardens")).toBe(true);
    expect(isCuratedClanName("Bramble Kin")).toBe(true);
    expect(isCuratedClanName("Amber Free Text")).toBe(false);
    expect(isCuratedClanName("amber wardens")).toBe(false);
    expect(isCuratedClanName("Amber")).toBe(false);
    expect(isCuratedClanName(null)).toBe(false);
    expect(isCuratedClanName(42)).toBe(false);
  });

  it("builds deterministic curated name choices and seed names", () => {
    const choices = clanNameChoices("seed-a", 8);
    expect(choices).toHaveLength(8);
    expect(new Set(choices).size).toBe(8);
    for (const name of choices) {
      expect(isCuratedClanName(name)).toBe(true);
    }
    expect(clanNameChoices("seed-a", 8)).toEqual(choices);
    expect(clanNameChoices("seed-b", 8)).not.toEqual(choices);
    for (let i = 0; i < 50; i++) {
      expect(isCuratedClanName(clanNameFromSeed(`s${i}`))).toBe(true);
    }
    expect(clanNameFromSeed("same")).toBe(clanNameFromSeed("same"));
  });

  it("names regions from curated words deterministically", () => {
    const input = { heartId: 12, cell: 345, clanId: "12345678-1234-4234-8234-123456789abc" };
    const name = regionNameFor(input);
    expect(name).toBe(regionNameFor(input));
    const [prefix, suffix] = name.split(" ");
    expect(REGION_NAME_PREFIXES).toContain(prefix);
    expect(REGION_NAME_SUFFIXES).toContain(suffix);
    expect(regionNameFor({ ...input, heartId: 13 })).not.toBe(name);
  });

  it("brackets clans by size and caps officers at one per 50", () => {
    expect(CLAN_SIZE_BRACKETS.map((b) => b.id)).toEqual(["small", "medium", "large", "huge"]);
    expect(clanSizeBracket(1).id).toBe("small");
    expect(clanSizeBracket(30).id).toBe("small");
    expect(clanSizeBracket(31).id).toBe("medium");
    expect(clanSizeBracket(100).id).toBe("medium");
    expect(clanSizeBracket(101).id).toBe("large");
    expect(clanSizeBracket(500).id).toBe("large");
    expect(clanSizeBracket(501).id).toBe("huge");
    expect(clanSizeBracket(CLAN.maxMembers).id).toBe("huge");
    expect(clanSizeBracket(999999).id).toBe("huge");
    expect(clanOfficerCap(1)).toBe(1);
    expect(clanOfficerCap(49)).toBe(1);
    expect(clanOfficerCap(50)).toBe(1);
    expect(clanOfficerCap(100)).toBe(2);
    expect(clanOfficerCap(500)).toBe(10);
  });

  it("cycles the seeded weekly goal and scales its target log-wise", () => {
    expect(CLAN_WEEKLY_GOALS).toHaveLength(7);
    const weeks = new Set(CLAN_WEEKLY_GOALS.map((_, i) => clanWeeklyGoal(i).kind));
    expect(weeks.size).toBe(7);
    expect(CLAN_WEEKLY_GOALS.map((g) => g.kind)).toContain("yield");
    expect(clanWeeklyGoal(0).kind).toBe(CLAN_WEEKLY_GOALS[0]?.kind);
    expect(clanWeeklyGoal(7).kind).toBe(clanWeeklyGoal(0).kind);
    expect(clanWeeklyGoal(-1).kind).toBe(clanWeeklyGoal(6).kind);
    expect(clanGoalTarget(20, 1)).toBe(20);
    expect(clanGoalTarget(20, 2)).toBe(40);
    expect(clanGoalTarget(20, 3)).toBe(40);
    expect(clanGoalTarget(20, 4)).toBe(60);
    expect(clanGoalTarget(20, 7)).toBe(60);
    expect(clanGoalTarget(20, 8)).toBe(80);
    expect(clanGoalTarget(20, 30)).toBe(100);
    expect(clanGoalTarget(20, 5000)).toBe(260);
    expect(clanGoalTarget(20, 0)).toBe(20);
    expect(clanGoalThreshold(30, 25)).toBe(8);
    expect(clanGoalThreshold(30, 60)).toBe(18);
    expect(clanGoalThreshold(30, 100)).toBe(30);
    expect(clanGoalRateBp(15, 3)).toBe(50_000);
    expect(clanGoalRateBp(15, 0)).toBe(150_000);
  });

  it("rotates the tier-3 egg species by week and builds the goal view", () => {
    const eggs = new Set<string>();
    for (let week = 0; week < 6; week++) {
      eggs.add(clanGoalEggSpecies(week));
    }
    expect(eggs.size).toBe(6);
    expect(clanGoalEggSpecies(6)).toBe(clanGoalEggSpecies(0));

    const view = clanGoalView({ week: 0, progress: 15, activeMembers: 2, claimedTiers: [1] });
    expect(view.target).toBe(60);
    expect(view.progress).toBe(15);
    expect(view.tiers.map((t) => t.threshold)).toEqual([15, 36, 60]);
    expect(view.tiers[0]).toMatchObject({
      claimed: true,
      claimable: false,
      shells: 30,
      material: 2,
      materialId: clanGoalMaterial(0),
    });
    expect(view.tiers[1]).toMatchObject({
      claimed: false,
      claimable: false,
      shells: 60,
      material: 4,
    });
    expect(view.tiers[2]).toMatchObject({
      claimed: false,
      claimable: false,
      shells: 100,
      material: 6,
      egg: true,
      eggSpecies: clanGoalEggSpecies(0),
    });
    expect(clanGoalMaterial(0)).not.toBe(clanGoalMaterial(1));
    expect(clanGoalMaterial(6)).toBe(clanGoalMaterial(0));

    const nearly = clanGoalView({ week: 0, progress: 40, activeMembers: 2 });
    expect(nearly.tiers[1]).toMatchObject({ claimed: false, claimable: true });
    expect(nearly.tiers[2]).toMatchObject({ claimed: false, claimable: false });
    const done = clanGoalView({ week: 0, progress: 60, activeMembers: 2 });
    expect(done.tiers.every((t) => t.claimable)).toBe(true);
  });

  it("seeds a small weekly goal per warband that pays Shells and the week's material", () => {
    expect(CLAN_WARBAND_GOALS.length).toBe(7);
    const kinds = new Set(CLAN_WARBAND_GOALS.map((g) => g.kind));
    expect(kinds.has("yield")).toBe(true);
    const distinct = new Set([1, 2, 3, 4, 5].map((w) => clanWarbandGoal(0, w).kind));
    expect(distinct.size).toBeGreaterThan(1);
    expect(clanWarbandGoal(0, 1).kind).toBe(clanWarbandGoal(0, 1).kind);
    expect(clanWarbandGoal(-1, 1).kind).toBe(
      CLAN_WARBAND_GOALS[(((-3 + 1) % 7) + 7) % 7]?.kind,
    );
    const def = clanWarbandGoal(2, 1);
    const view = clanWarbandGoalView({ week: 2, warband: 1, progress: 0, activeMembers: 3 });
    expect(view.kind).toBe(def.kind);
    expect(view.target).toBe(def.baseTarget * 2);
    expect(view.claimable).toBe(false);
    expect(view.materialId).toBe(clanGoalMaterial(2));
    expect(view.shells).toBe(CLAN.warbandReward.shells);
    expect(view.material).toBe(CLAN.warbandReward.material);
    const done = clanWarbandGoalView({
      week: 2,
      warband: 1,
      progress: view.target,
      activeMembers: 3,
    });
    expect(done.claimable).toBe(true);
    const claimed = clanWarbandGoalView({
      week: 2,
      warband: 1,
      progress: view.target,
      activeMembers: 3,
      claimed: true,
    });
    expect(claimed.claimable).toBe(false);
    expect(claimed.claimed).toBe(true);
  });

  it("labels ranks", () => {
    expect(clanRankLabel("leader")).toBe("Leader");
    expect(clanRankLabel("officer")).toBe("Officer");
    expect(clanRankLabel("captain")).toBe("Warband captain");
    expect(clanRankLabel("member")).toBe("Member");
  });
});
