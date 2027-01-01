import {
  activityText,
  HEART_STRIKE,
  heartCeremonyText,
  heartDefenderId,
  heartDefenders,
  heartPhase,
  heartPhaseName,
  heartStoryBeat,
  heartStrikeDamage,
  heartStrikeSeed,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";

// Blight Heart strikes (ADR-0215): phases by HP, the Heart's defender squad,
// the damage formula and the break's story lines.

describe("heart phases by HP", () => {
  it("is Waking above two thirds, Raging above one third and Last stand below", () => {
    expect(heartPhase(300, 300)).toBe(1);
    expect(heartPhase(201, 300)).toBe(1);
    expect(heartPhase(200, 300)).toBe(2);
    expect(heartPhase(101, 300)).toBe(2);
    expect(heartPhase(100, 300)).toBe(3);
    expect(heartPhase(1, 300)).toBe(3);
    expect(heartPhase(0, 300)).toBe(3);
    expect(heartPhase(0, 0)).toBe(3);
    expect(heartPhaseName(1)).toBe("Waking");
    expect(heartPhaseName(2)).toBe("Raging");
    expect(heartPhaseName(3)).toBe("Last stand");
  });
});

describe("the Heart's defender squad", () => {
  it("is stable for a heart, week and phase", () => {
    const input = { heartId: 7, week: 2974, biome: "caverns" as const, phase: 2 as const };
    expect(heartDefenders(input)).toEqual(heartDefenders(input));
    expect(heartStrikeSeed(7, 2974)).toBe("heart:7:2974");
    expect(heartDefenderId(7, 0)).toBe("heart:7:0");
  });

  it("grows with the phase: 2 defenders waking, 3 raging and 3 at the last stand", () => {
    const base = { heartId: 3, week: 2974, biome: "swamp" as const };
    expect(heartDefenders({ ...base, phase: 1 })).toHaveLength(HEART_STRIKE.defenderCount[1]);
    expect(heartDefenders({ ...base, phase: 2 })).toHaveLength(HEART_STRIKE.defenderCount[2]);
    expect(heartDefenders({ ...base, phase: 3 })).toHaveLength(HEART_STRIKE.defenderCount[3]);
    const waking = heartDefenders({ ...base, phase: 1 });
    const last = heartDefenders({ ...base, phase: 3 });
    expect(last.map((d) => d.id)).toEqual(["heart:3:0", "heart:3:1", "heart:3:2"]);
    // A later phase is tougher: its average level is higher.
    const avg = (list: typeof waking) =>
      list.reduce((sum, d) => sum + d.level, 0) / Math.max(1, list.length);
    expect(avg(last)).toBeGreaterThan(avg(waking));
    for (const defender of last) {
      expect(defender.level).toBeGreaterThanOrEqual(25);
      expect(defender.level).toBeLessThanOrEqual(50);
    }
  });

  it("starts with the biome's native species and ends with a rare pick", () => {
    const squad = heartDefenders({ heartId: 11, week: 2974, biome: "highlands", phase: 3 });
    expect(squad[0]?.speciesId).toBe("highland-ibex");
    expect(squad[2]?.speciesId).toBe("gilded-magpie");
  });
});

describe("strike damage", () => {
  const defenderIds = ["heart:1:0", "heart:1:1", "heart:1:2"];
  it("pays base, per knocked-out defender and a win bonus", () => {
    expect(heartStrikeDamage({ winner: "defender", knockedOut: [], defenderIds, phase: 1 })).toBe(
      HEART_STRIKE.baseDamage,
    );
    expect(
      heartStrikeDamage({
        winner: "defender",
        knockedOut: ["heart:1:0"],
        defenderIds,
        phase: 2,
      }),
    ).toBe(HEART_STRIKE.baseDamage + HEART_STRIKE.perDefender);
    expect(
      heartStrikeDamage({ winner: "attacker", knockedOut: defenderIds, defenderIds, phase: 1 }),
    ).toBe(HEART_STRIKE.baseDamage + HEART_STRIKE.perDefender * 3 + HEART_STRIKE.winBonus);
  });

  it("hits harder in the Last stand phase and never deals zero", () => {
    const won = heartStrikeDamage({
      winner: "attacker",
      knockedOut: defenderIds,
      defenderIds,
      phase: 1,
    });
    const lastStand = heartStrikeDamage({
      winner: "attacker",
      knockedOut: defenderIds,
      defenderIds,
      phase: 3,
    });
    expect(lastStand).toBe(Math.floor((won * HEART_STRIKE.phaseDamageBp[3]) / 10_000));
    expect(lastStand).toBeGreaterThan(won);
    expect(
      heartStrikeDamage({ winner: "defender", knockedOut: [], defenderIds: [], phase: 3 }),
    ).toBeGreaterThanOrEqual(1);
  });
});

describe("break lines", () => {
  it("tells the season story chapter", () => {
    expect(heartStoryBeat(1)).toBe("Season story, chapter 1: the first Blight Heart falls.");
    expect(heartStoryBeat(2)).toContain("the second Blight Heart falls");
    expect(heartStoryBeat(4)).toContain("the 4th Blight Heart falls");
  });

  it("uses the right ordinal suffix at every chapter (#245)", () => {
    const expected: Record<number, string> = {
      1: "first",
      2: "second",
      3: "third",
      4: "4th",
      11: "11th",
      12: "12th",
      13: "13th",
      21: "21st",
      22: "22nd",
      23: "23rd",
      101: "101st",
      102: "102nd",
      103: "103rd",
      111: "111th",
      112: "112th",
      113: "113th",
    };
    for (const [chapter, ordinal] of Object.entries(expected)) {
      expect(heartStoryBeat(Number(chapter)), chapter).toContain(
        `the ${ordinal} Blight Heart falls`,
      );
    }
  });

  it("names the freed land for the top clan in the Log ceremony", () => {
    expect(
      heartCeremonyText({
        biome: "caverns",
        region: "Glowmere",
        clanName: "Fernwatch",
        chapter: 2,
      }),
    ).toBe(
      "The Fernwatch clan named the freed Caverns land Glowmere. Season story, chapter 2: the second Blight Heart falls.",
    );
    expect(heartCeremonyText({ biome: "reef", chapter: 1 })).toBe(
      "The Blight Heart in the Reef broke. Season story, chapter 1: the first Blight Heart falls.",
    );
  });

  it("is what the activity feed shows for a heart_ceremony event", () => {
    const text = activityText({
      id: 9,
      kind: "heart_ceremony",
      tribe: null,
      data: { biome: "swamp", region: "Mirefen", clan: "Fernwatch", chapter: 3 },
      createdAt: 1,
    });
    expect(text).toContain("The Fernwatch clan named the freed Swamp land Mirefen.");
    expect(text).toContain("chapter 3");
  });
});
