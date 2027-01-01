import { describe, expect, it } from "vitest";
import {
  type BattleLogV2,
  battleSummaryLinesV2,
  battleSummaryV2,
  effectivenessBp,
  speciesName,
  TECHNIQUES,
  TYPE_CHART,
  TYPE_IDS,
  type TypeId,
} from "../src/index";

function strongAgainst(defender: TypeId): TypeId {
  const found = TYPE_IDS.find((type) => TYPE_CHART.types[type].strong.includes(defender));
  if (!found) {
    throw new Error(`no type is strong against ${defender}`);
  }
  return found;
}

function techOfType(type: TypeId): string {
  const found = TECHNIQUES.find((tech) => tech.type === type);
  if (!found) {
    throw new Error(`no technique of type ${type}`);
  }
  return found.id;
}

function techName(id: string): string {
  return TECHNIQUES.find((tech) => tech.id === id)?.name ?? id;
}

const HIT_TYPE = strongAgainst("crystal");
const HIT_TECH = techOfType(HIT_TYPE);
const RESIST_TYPE = TYPE_IDS.find((type) => TYPE_CHART.types[type].resisted.includes("crystal"));
const PLAIN_TECH =
  TECHNIQUES.find((tech) => tech.type === "plain" && tech.power > 0)?.id ?? "tackle";

function log(
  events: BattleLogV2["events"],
  winner: BattleLogV2["winner"] = "attacker",
): BattleLogV2 {
  return {
    v: 2,
    winner,
    turns: 3,
    combatants: [
      {
        id: "a1",
        side: "attacker",
        speciesId: "bognewt",
        level: 10,
        types: ["mire"],
        maxHp: 40,
        maxStamina: 20,
        techniques: [HIT_TECH, PLAIN_TECH],
      },
      {
        id: "d1",
        side: "defender",
        speciesId: "glowmoth",
        level: 10,
        types: ["crystal"],
        maxHp: 35,
        maxStamina: 20,
        techniques: [PLAIN_TECH],
      },
    ],
    events,
  };
}

describe("battleSummaryV2 (ADR-0172)", () => {
  it("summarises the biggest hit, the type edge and what knocked the last creature out", () => {
    const summary = battleSummaryV2(
      log([
        [1, "hit", 0, 1, 1, 6, 29, 0],
        [1, "hit", 0, 1, 0, 18, 11, 0],
        [2, "hit", 1, 0, 0, 9, 31, 0],
        [2, "ko", 1],
      ]),
    );
    expect(summary.lines).toHaveLength(3);
    const attacker = speciesName("bognewt");
    const defender = speciesName("glowmoth");
    expect(summary.lines[0]).toBe(
      `Biggest hit: your ${attacker}'s ${techName(HIT_TECH)} dealt 18 to their ${defender}.`,
    );
    expect(summary.lines[1]).toContain("Type edge:");
    expect(summary.lines[1]).toContain("×2");
    expect(summary.lines[1]).toContain(techName(HIT_TECH));
    expect(summary.lines[2]).toBe(
      `Knockout: your ${attacker}'s ${techName(HIT_TECH)} knocked out their ${defender}.`,
    );
  });

  it("reads the same fight from the defender's side", () => {
    const summary = battleSummaryV2(
      log([
        [1, "hit", 0, 1, 0, 18, 11, 0],
        [2, "ko", 1],
      ]),
      "defender",
    );
    expect(summary.lines[0]).toContain(`their ${speciesName("bognewt")}`);
    expect(summary.lines[2]).toContain(`their ${speciesName("bognewt")}'s`);
    expect(summary.lines[2]).toContain(`your ${speciesName("glowmoth")}`);
  });

  it("names both sides in the third person for a reader who fought neither", () => {
    const summary = battleSummaryV2(
      log([
        [1, "hit", 0, 1, 0, 18, 11, 0],
        [2, "ko", 1],
      ]),
      "none",
    );
    expect(summary.lines[0]).toContain(`the attacker's ${speciesName("bognewt")}`);
    expect(summary.lines[2]).toContain(`the defender's ${speciesName("glowmoth")}`);
    expect(summary.lines.join(" ")).not.toContain("your");
  });

  it("names the status when a tick finishes a creature off", () => {
    const summary = battleSummaryV2(
      log([
        [1, "hit", 0, 1, 0, 10, 25, 0],
        [1, "status", 1, "poisoned", 3, 25],
        [2, "tick", 1, "poisoned", 25, 0],
        [2, "ko", 1],
      ]),
    );
    expect(summary.lines).toHaveLength(3);
    expect(summary.lines[2]).toContain("went down to");
    expect(summary.lines[2]).toContain("their");
  });

  it("says when nothing had a type edge", () => {
    const summary = battleSummaryV2(
      log([
        [1, "hit", 0, 1, 1, 5, 30, 0],
        [1, "hit", 1, 0, 0, 4, 36, 0],
        [2, "ko", 1],
      ]),
    );
    expect(summary.lines[1]).toBe("No type edge: every hit landed for neutral damage.");
  });

  it("handles an empty or damaged log without throwing", () => {
    const empty = battleSummaryV2({ ...log([]), events: [] });
    expect(empty.lines).toEqual([]);
    expect(battleSummaryLinesV2(log([[1, "ko", 1]]))).toHaveLength(1);
  });

  it("the strong type really is strong against crystal", () => {
    expect(effectivenessBp(HIT_TYPE, ["crystal"])).toBeGreaterThan(10_000);
    if (RESIST_TYPE) {
      expect(effectivenessBp(RESIST_TYPE, ["crystal"])).toBeLessThan(10_000);
    }
  });
});
