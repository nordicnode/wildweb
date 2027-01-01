import { describe, expect, it } from "vitest";
import {
  buildDenMatchup,
  CREATURE_SPECIES,
  effectivenessBp,
  rankAttackTypes,
  TYPE_IDS,
  typeAdviceLine,
  typeDisplay,
} from "../src/index";

const SPECIES = [...CREATURE_SPECIES.keys()];
const MONO = SPECIES.find((id) => CREATURE_SPECIES.get(id)!.types.length === 1)!;
const DUAL = SPECIES.find((id) => CREATURE_SPECIES.get(id)!.types.length === 2)!;

function averageBp(attack: (typeof TYPE_IDS)[number], defenders: string[]): number {
  let total = 0;
  for (const id of defenders) {
    total += effectivenessBp(attack, CREATURE_SPECIES.get(id)!.types);
  }
  return Math.round(total / defenders.length);
}

describe("buildDenMatchup", () => {
  it("shows the defenders' species and types from the scouted guards", () => {
    const matchup = buildDenMatchup([
      { speciesId: MONO },
      { speciesId: DUAL },
      { speciesId: MONO },
    ]);
    expect(matchup.defenders).toHaveLength(3);
    expect(matchup.defenders[0]!.types.map((t) => t.id)).toEqual([
      ...CREATURE_SPECIES.get(MONO)!.types,
    ]);
    const monoType = CREATURE_SPECIES.get(MONO)!.types[0];
    expect(matchup.defenderTypes[0]).toMatchObject({ id: monoType, count: 2 });
    expect(matchup.defenderTypes.reduce((n, t) => n + t.count, 0)).toBe(4);
    for (const type of matchup.defenderTypes) {
      expect(type.name).toBe(typeDisplay(type.id).name);
      expect(type.colour).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("picks the best attacking type against the guards and names it in plain words", () => {
    const matchup = buildDenMatchup([{ speciesId: MONO }, { speciesId: DUAL }]);
    const expected = TYPE_IDS.map((id) => ({ id, bp: averageBp(id, [MONO, DUAL]) })).sort(
      (a, b) => b.bp - a.bp,
    )[0]!;
    expect(matchup.bring).not.toBeNull();
    expect(matchup.bring!.id).toBe(expected.id);
    expect(matchup.bring!.averageBp).toBe(expected.bp);
    expect(matchup.line).toContain(`Bring ${typeDisplay(expected.id).name}.`);
    expect(matchup.line).toContain("Their guard is");
    for (const other of matchup.alsoGood) {
      expect(other.averageBp).toBeGreaterThan(10_000);
      expect(other.averageBp).toBeLessThanOrEqual(matchup.bring!.averageBp);
    }
    expect(matchup.alsoGood.length).toBeLessThanOrEqual(2);
    expect(matchup.note).toBeNull();
  });

  it("says when the guard has no weak spot", () => {
    const matchup = buildDenMatchup([{ speciesId: "unknown-species" }]);
    expect(matchup.bring).toBeNull();
    expect(matchup.defenderTypes).toEqual([]);
    expect(matchup.line).toBe("No guards are posted here yet.");
  });

  it("handles an empty guard list", () => {
    const matchup = buildDenMatchup([]);
    expect(matchup.defenders).toEqual([]);
    expect(matchup.bring).toBeNull();
    expect(matchup.note).toBeNull();
    expect(rankAttackTypes([])).toEqual([]);
  });

  it("accepts explicit defender types over the species lookup", () => {
    const matchup = buildDenMatchup([{ speciesId: MONO, types: ["gilt", "gale"] }]);
    expect(matchup.defenders[0]!.types.map((t) => t.id)).toEqual(["gilt", "gale"]);
    expect(matchup.bring!.averageBp).toBe(
      Math.round(effectivenessBp(matchup.bring!.id, ["gilt", "gale"])),
    );
  });

  it("ranks attack types by average effectiveness with neutrals after the strong picks", () => {
    const ranked = rankAttackTypes([["mire"]]);
    expect(ranked).toHaveLength(TYPE_IDS.length);
    for (let i = 1; i < ranked.length; i++) {
      expect(ranked[i - 1]!.averageBp).toBeGreaterThanOrEqual(ranked[i]!.averageBp);
    }
    expect(typeAdviceLine("crystal")).toContain("Crystal:");
  });
});
