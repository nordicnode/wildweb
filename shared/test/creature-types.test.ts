import { describe, expect, it } from "vitest";
import basesJson from "../../data/creature-bases.json";
import { CREATURE_BASE_IDS } from "../src/creature-parts";
import { BASE_TYPES, baseTypes, genomeTypes, parseBaseTypes } from "../src/creature-types";
import { SPECIES, SPECIES_IDS } from "../src/species";
import { TYPE_CHART, TYPE_IDS } from "../src/type-chart";

const bases = (basesJson as { bases: Array<{ id: string; biome: string; types: string[] }> }).bases;

describe("base creature types", () => {
  it("types every one of the 50 bases with a primary type from its biome", () => {
    expect(BASE_TYPES.size).toBe(50);
    for (const base of bases) {
      const types = baseTypes(base.id);
      expect(types, base.id).toBeDefined();
      expect(TYPE_CHART.types[types?.[0] ?? "mire"].biome, base.id).toBe(base.biome);
    }
  });

  it("covers the parts atlas bases", () => {
    for (const id of CREATURE_BASE_IDS) {
      expect(baseTypes(id), id).toBeDefined();
    }
  });

  it("uses every type somewhere, and as a primary type at least three times", () => {
    for (const t of TYPE_IDS) {
      const primaries = [...BASE_TYPES.values()].filter((types) => types[0] === t).length;
      expect(primaries, t).toBeGreaterThanOrEqual(3);
    }
  });

  it("agrees with the curated species presets", () => {
    for (const id of SPECIES_IDS) {
      expect(baseTypes(id), id).toEqual(SPECIES[id].types);
    }
  });

  it("gives a generated creature its body's types", () => {
    expect(genomeTypes({ body: "murk-eel" })).toEqual(["storm", "tide"]);
    expect(genomeTypes({ body: "nope" })).toBeUndefined();
  });

  it("rejects bad typings", () => {
    expect(() => parseBaseTypes([{ id: "x", biome: "swamp" }])).toThrow(/one or two/);
    expect(() => parseBaseTypes([{ id: "x", biome: "swamp", types: ["sludge"] }])).toThrow(
      /unknown type/,
    );
    expect(() => parseBaseTypes([{ id: "x", biome: "swamp", types: ["mire", "mire"] }])).toThrow(
      /repeats/,
    );
    expect(() => parseBaseTypes([{ id: "x", biome: "swamp", types: ["frost", "mire"] }])).toThrow(
      /not a swamp type/,
    );
  });
});
