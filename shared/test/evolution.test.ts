import { describe, expect, it } from "vitest";
import { DEX_SPECIES_IDS } from "../src/creature-species";
import { levelForXp, xpForLevel } from "../src/creature-stats";
import {
  branchPreview,
  EVOLUTION,
  evolutionBranches,
  evolutionName,
  evolutionPreview,
  findEvolutionBranch,
  isEvolutionKey,
  isEvolved,
  loadoutWithSignature,
  signatureTechnique,
} from "../src/evolution";

describe("evolution branches (ADR-0176)", () => {
  it("gives every species four branches: weather, phase, biome and item", () => {
    for (const speciesId of DEX_SPECIES_IDS) {
      const branches = evolutionBranches(speciesId);
      expect(branches.map((b) => b.kind)).toEqual(["weather", "phase", "biome", "item"]);
      for (const branch of branches) {
        expect(branch.key).toBe(`${branch.kind}:${branch.value}`);
        expect(isEvolutionKey(branch.key)).toBe(true);
        expect(branch.name).not.toBe(branch.value);
        expect(branch.signature).not.toBe("");
        expect(branch.condition.length).toBeGreaterThan(5);
        expect(branch.minBond).toBeGreaterThan(0);
      }
      expect(new Set(branches.map((b) => b.key)).size).toBe(4);
    }
  });

  it("is deterministic: the same species always offers the same paths", () => {
    const first = evolutionBranches("bognewt");
    const again = evolutionBranches("bognewt");
    expect(again).toEqual(first);
    expect(findEvolutionBranch("bognewt", first[0]?.key ?? "")?.key).toBe(first[0]?.key);
  });

  it("refuses a key that belongs to another species", () => {
    const theirs = evolutionBranches("glowmoth")[0]?.key ?? "";
    expect(findEvolutionBranch("bognewt", theirs)).toBeNull();
    expect(isEvolutionKey("weather:")).toBe(false);
    expect(isEvolutionKey("nope")).toBe(false);
    expect(isEvolutionKey("weather:Storm!")).toBe(false);
  });

  it("meets every gate before it offers the form", () => {
    const branch = evolutionBranches("bognewt")[0];
    if (!branch) throw new Error("no branch");
    const ready = {
      level: branch.minLevel,
      bond: branch.minBond,
      heldItem: null,
      biome: "swamp",
      weather: branch.kind === "weather" ? branch.value : "clear",
      phase: branch.kind === "phase" ? branch.value : "day",
    };
    expect(branchPreview(branch, ready).available).toBe(true);
    expect(branchPreview(branch, ready).reason).toBe("Ready to evolve.");

    const early = branchPreview(branch, { ...ready, level: branch.minLevel - 1 });
    expect(early.available).toBe(false);
    expect(early.reason).toContain(`reach level ${branch.minLevel}`);

    const cold = branchPreview(branch, { ...ready, bond: branch.minBond - 1 });
    expect(cold.available).toBe(false);
    expect(cold.reason).toContain(`bond ${branch.minBond}`);

    const wrongWeather = branchPreview(branch, {
      ...ready,
      weather: branch.value === "clear" ? "storm" : "clear",
    });
    expect(wrongWeather.available).toBe(false);
    expect(wrongWeather.reason).toContain("Still needs:");
  });

  it("checks the phase, the biome and the held item branches", () => {
    const [weather, phase, biome, item] = evolutionBranches("bognewt");
    if (!weather || !phase || !biome || !item) throw new Error("missing branch");
    const base = {
      level: 50,
      bond: 100,
      heldItem: null as string | null,
      biome: "swamp",
      weather: "clear",
      phase: "day",
    };
    expect(branchPreview(phase, { ...base, phase: phase.value }).available).toBe(true);
    expect(
      branchPreview(phase, { ...base, phase: phase.value === "day" ? "night" : "day" }).available,
    ).toBe(false);
    expect(branchPreview(biome, { ...base, biome: biome.value }).available).toBe(true);
    expect(
      branchPreview(biome, { ...base, biome: biome.value === "swamp" ? "reef" : "swamp" })
        .available,
    ).toBe(false);
    expect(branchPreview(item, { ...base, heldItem: item.value }).available).toBe(true);
    expect(branchPreview(item, { ...base, heldItem: null }).available).toBe(false);
  });

  it("previews every path at once, in the same order", () => {
    const previews = evolutionPreview("bognewt", {
      level: 1,
      bond: 0,
      heldItem: null,
      biome: "swamp",
      weather: "clear",
      phase: "day",
    });
    expect(previews).toHaveLength(4);
    expect(previews.every((p) => !p.available)).toBe(true);
  });

  it("names the evolved form and keeps the base form when the key is unknown", () => {
    const branch = evolutionBranches("bognewt")[2];
    if (!branch) throw new Error("no branch");
    expect(evolutionName("bognewt", branch.key, 1)).toBe(branch.name);
    expect(evolutionName("bognewt", branch.key, 0)).toBe("Bognewt");
    expect(evolutionName("bognewt", "weather:unknown", 1)).toBe("Bognewt");
    expect(isEvolved(1)).toBe(true);
    expect(isEvolved(0)).toBe(false);
    expect(isEvolved(null)).toBe(false);
  });

  it("gives a signature technique from the species' own type and adds it to a short loadout", () => {
    const technique = signatureTechnique("bognewt", "weather:clear");
    expect(technique).toBeTruthy();
    expect(signatureTechnique("bognewt", "weather:clear")).toBe(technique);
    expect(loadoutWithSignature(["tackle"], technique ?? "")).toContain(technique);
    expect(loadoutWithSignature(["a", "b", "c", "d"], technique ?? "")).toHaveLength(4);
    expect(loadoutWithSignature([technique ?? ""], technique ?? "")).toHaveLength(1);
  });

  it("pins the stat bonus and the stored key shape", () => {
    expect(EVOLUTION.statBonusBp).toBe(1100);
    expect(EVOLUTION.recentDenActionMs).toBe(24 * 60 * 60 * 1000);
    expect(levelForXp(xpForLevel(16))).toBe(16);
  });
});
