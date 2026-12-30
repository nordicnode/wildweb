import { SPECIES_IDS, TYPE_IDS } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  chipTextColour,
  relativeLuminance,
  speciesTypeChips,
  typeChipViews,
} from "../src/type-chips";

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

describe("type chips", () => {
  it("builds one chip per species type, in order, with icon and colour", () => {
    expect(speciesTypeChips("gilded-magpie").map((c) => c.name)).toEqual(["Gilt", "Gale"]);
    expect(speciesTypeChips("canopy-howler").map((c) => c.id)).toEqual(["feral", "verdant"]);
    const [tide] = speciesTypeChips("reef-puffer");
    expect(tide).toMatchObject({ id: "tide", icon: "art/types/tide.png" });
    expect(tide?.colour).toMatch(/^#[0-9a-f]{6}$/);
    for (const id of SPECIES_IDS) {
      expect(speciesTypeChips(id).length).toBeGreaterThan(0);
    }
  });

  it("covers Plain and Blight too", () => {
    expect(typeChipViews(["plain", "blight"]).map((c) => c.name)).toEqual(["Plain", "Blight"]);
  });

  it("keeps chip text readable (WCAG AA large text, 3:1) on every type colour", () => {
    for (const view of typeChipViews([...TYPE_IDS, "plain", "blight"])) {
      expect(contrastRatio(view.colour, view.textColour), view.id).toBeGreaterThanOrEqual(3);
    }
    expect(chipTextColour("#ffffff")).toBe("#1a1626");
    expect(chipTextColour("#000000")).toBe("#ffffff");
  });
});

describe("creature type chips", () => {
  it("uses the genome body's types for generated creatures and species types otherwise", async () => {
    const { creatureTypeChips } = await import("../src/type-chips");
    const { founderGenome } = await import("@wildweb/shared");
    const genome = founderGenome("murk-eel");
    expect(creatureTypeChips({ speciesId: "bognewt", genome }).map((c) => c.id)).toEqual([
      "storm",
      "tide",
    ]);
    expect(creatureTypeChips({ speciesId: "bognewt" }).map((c) => c.id)).toEqual(["mire"]);
    expect(creatureTypeChips({ speciesId: "glowmoth", genome: { junk: true } })[0]?.id).toBe(
      "crystal",
    );
  });
});
