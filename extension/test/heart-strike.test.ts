import { HEART_STRIKE } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import type { Creature, HeartStrikeResult } from "../src/api";
import {
  HEART_STRIKE_EMPTY,
  heartPhaseLine,
  heartStrikeSquad,
  strikeNotice,
} from "../src/heart-strike";

// Heart strikes on the device (ADR-0215): the squad picker, the phase line and
// the plain-words feedback after a strike.

const NOW = Date.UTC(2027, 0, 4, 10);

function creature(id: string, overrides: Partial<Creature> = {}): Creature {
  return {
    id,
    ownerId: "owner",
    speciesId: "bognewt",
    stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
    care: 0,
    careDay: null,
    status: "home",
    koUntil: null,
    createdAt: new Date(NOW - 3_600_000).toISOString(),
    ...overrides,
  };
}

function result(overrides: Partial<HeartStrikeResult> = {}): HeartStrikeResult {
  return {
    outcome: "struck",
    heartId: 1,
    biome: "caverns",
    damage: 18,
    hpBefore: 200,
    heart: {
      id: 1,
      cell: 10,
      biome: "caverns",
      hp: 182,
      maxHp: 300,
      defeatedAt: null,
    },
    phaseBefore: 2,
    phaseAfter: 2,
    phaseChanged: false,
    broke: false,
    rewarded: 0,
    blightshards: 0,
    chapter: 1,
    clanCredit: [],
    namedRegion: null,
    reward: null,
    winner: "attacker",
    turns: 4,
    knockedOut: ["heart:1:0", "heart:1:1"],
    log: { v: 2, winner: "attacker", turns: 4, combatants: [], events: [] },
    energy: 10,
    energyUpdatedAt: new Date(NOW).toISOString(),
    replayed: false,
    ...overrides,
  };
}

describe("heart strike squad", () => {
  it("picks up to three healthy creatures and skips those resting after a KO", () => {
    const creatures = [
      creature("a"),
      creature("b", { status: "ko", koUntil: new Date(NOW + 3_600_000).toISOString() }),
      creature("c"),
      creature("d"),
      creature("e"),
    ];
    const squad = heartStrikeSquad(creatures, NOW);
    expect(squad.map((c) => c.id)).toEqual(["a", "c", "d"]);
    expect(squad).toHaveLength(HEART_STRIKE.maxSquad);
  });

  it("treats an expired KO as healthy again", () => {
    const creatures = [
      creature("a", { status: "ko", koUntil: new Date(NOW - 1000).toISOString() }),
    ];
    expect(heartStrikeSquad(creatures, NOW).map((c) => c.id)).toEqual(["a"]);
  });

  it("has a plain-words empty state", () => {
    expect(HEART_STRIKE_EMPTY).toContain("resting");
    expect(HEART_STRIKE_EMPTY).toContain("strike the Heart");
  });
});

describe("heart strike feedback", () => {
  it("names the Heart's phase and guard count", () => {
    expect(heartPhaseLine(300, 300)).toBe("Waking · 2 guards");
    expect(heartPhaseLine(150, 300)).toBe("Raging · 3 guards");
    expect(heartPhaseLine(60, 300)).toBe("Last stand · 3 guards");
  });

  it("reports the damage and the HP left after a hit", () => {
    const text = strikeNotice(result());
    expect(text).toBe("Your squad won the fight. You dealt 18 damage. 182 / 300 HP left.");
  });

  it("calls out a phase change", () => {
    const text = strikeNotice(
      result({
        phaseBefore: 2,
        phaseAfter: 3,
        phaseChanged: true,
        heart: {
          id: 1,
          cell: 10,
          biome: "caverns",
          hp: 90,
          maxHp: 300,
          defeatedAt: null,
        },
      }),
    );
    expect(text).toContain("The Heart is now in its Last stand phase.");
    expect(text).toContain("90 / 300 HP left.");
  });

  it("tells the break's rewards, the naming ceremony and the story chapter", () => {
    const text = strikeNotice(
      result({
        broke: true,
        rewarded: 2,
        blightshards: HEART_STRIKE.blightshards,
        chapter: 2,
        namedRegion: {
          name: "Glowmere",
          cell: 10,
          biome: "caverns",
          clanId: "clan-1",
          clanName: "Fernwatch",
          heartId: 1,
          week: 2974,
        },
        reward: { eggSpeciesId: "glowmoth", energyRefill: true },
        heart: {
          id: 1,
          cell: 10,
          biome: "caverns",
          hp: 0,
          maxHp: 300,
          defeatedAt: new Date(NOW).toISOString(),
        },
      }),
    );
    expect(text).toContain("The Blight Heart breaks!");
    expect(text).toContain("The Fernwatch clan named the freed land Glowmere.");
    expect(text).toContain("You earned 2 Blightshards.");
    expect(text).toContain("Every striker gets an egg and a full energy bar.");
    expect(text).toContain("Season story, chapter 2: the second Blight Heart falls.");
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
      const text = strikeNotice(
        result({
          broke: true,
          chapter: Number(chapter),
          heart: {
            id: 1,
            cell: 10,
            biome: "caverns",
            hp: 0,
            maxHp: 300,
            defeatedAt: new Date(NOW).toISOString(),
          },
        }),
      );
      expect(text, chapter).toContain(`the ${ordinal} Blight Heart falls`);
    }
  });
});
