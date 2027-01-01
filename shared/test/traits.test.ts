import { describe, expect, it } from "vitest";
import { getTrait, isTraitId, TRAIT_IDS, TRAITS } from "../src/battle/v2";
import {
  rollWildTrait,
  TRAIT_BOND_AT,
  TRAIT_CATCH_ODDS_BP,
  TRAIT_SOURCES_TEXT,
  traitForBond,
  traitForEvolution,
  traitForHatch,
  traitLine,
} from "../src/traits";

describe("traits (ADR-0290)", () => {
  it("loads every trait from the data file with a name and a description", () => {
    expect(TRAITS.length).toBe(36);
    expect(new Set(TRAIT_IDS).size).toBe(TRAITS.length);
    for (const trait of TRAITS) {
      expect(isTraitId(trait.id)).toBe(true);
      expect(trait.name.length).toBeGreaterThan(2);
      expect(trait.description.length).toBeGreaterThan(5);
    }
    expect(isTraitId("not-a-trait")).toBe(false);
    expect(isTraitId("")).toBe(false);
    expect(isTraitId(42)).toBe(false);
    expect(getTrait("warden")?.name).toBe("Warden");
    expect(getTrait("nope")).toBeUndefined();
  });

  it("writes a plain-words trait line", () => {
    expect(traitLine("warden")).toBe(`Warden — ${getTrait("warden")?.description as string}`);
    expect(traitLine(null)).toBeNull();
    expect(traitLine("nope")).toBeNull();
  });

  it("gives a hatched creature a trait, deterministically", () => {
    const first = traitForHatch("bognewt", "seed-1");
    expect(isTraitId(first)).toBe(true);
    expect(traitForHatch("bognewt", "seed-1")).toBe(first);
    const ids = new Set<string>();
    for (let i = 0; i < 200; i++) {
      ids.add(traitForHatch("bognewt", `seed-${i}`));
    }
    expect(ids.size).toBeGreaterThan(10);
  });

  it("gives an evolved creature a trait seeded by its species and branch", () => {
    const evolved = traitForEvolution("bognewt", "weather:storm");
    expect(isTraitId(evolved)).toBe(true);
    expect(traitForEvolution("bognewt", "weather:storm")).toBe(evolved);
    expect(traitForEvolution("glowmoth", "phase:night")).not.toBe(evolved);
  });

  it("gives a Devoted creature a trait and states the bond gate", () => {
    expect(TRAIT_BOND_AT).toBe(60);
    const bonded = traitForBond("bognewt");
    expect(isTraitId(bonded)).toBe(true);
    expect(traitForBond("bognewt")).toBe(bonded);
  });

  it("rolls wild traits by rarity band", () => {
    expect(TRAIT_CATCH_ODDS_BP.common).toBe(1500);
    expect(TRAIT_CATCH_ODDS_BP.uncommon).toBe(3000);
    expect(TRAIT_CATCH_ODDS_BP.rare).toBe(5000);
    const tally = (rarity: "common" | "uncommon" | "rare", n: number) => {
      let hits = 0;
      for (let i = 0; i < n; i++) {
        const roll = rollWildTrait(`catch-${i}`, rarity);
        if (roll !== null) {
          expect(isTraitId(roll)).toBe(true);
          hits += 1;
        }
      }
      return hits;
    };
    const common = tally("common", 2000);
    const rare = tally("rare", 2000);
    expect(common).toBeGreaterThan(200);
    expect(common).toBeLessThan(400);
    expect(rare).toBeGreaterThan(880);
    expect(rare).toBeLessThan(1120);
    // the same seed always rolls the same answer
    expect(rollWildTrait("catch-7", "common")).toBe(rollWildTrait("catch-7", "common"));
  });

  it("says in plain words where traits come from", () => {
    expect(TRAIT_SOURCES_TEXT).toContain("hatched creature");
    expect(TRAIT_SOURCES_TEXT).toContain("Devoted bond");
  });
});
