import { describe, expect, it } from "vitest";
import type { DexResponse, DexTitleView } from "../src/api";
import { dexEntryDetail, dexTitleLines } from "../src/dex-view";

function entry(overrides: Partial<DexResponse["species"][number]> = {}) {
  return {
    speciesId: "bognewt",
    seen: true,
    caught: true,
    timesSeen: 1,
    timesCaught: 1,
    owned: 1,
    variant: false,
    night: false,
    weathers: [],
    bred: false,
    where: "Common in Swamp · Uncommon in Reef and Jungle · Rare in Caverns",
    ...overrides,
  };
}

function title(overrides: Partial<DexTitleView> = {}): DexTitleView {
  return {
    biome: "swamp",
    title: "Mire Warden",
    description: "Caught every creature of the Swamp.",
    species: ["bognewt", "reef-puffer", "canopy-howler", "glowmoth"],
    caught: ["bognewt"],
    total: 4,
    earned: false,
    ...overrides,
  };
}

describe("dex view (ADR-0166)", () => {
  it("puts the tier count and next tier beside where to find it", () => {
    const line = dexEntryDetail(entry());
    expect(line).toBe(
      "2/6 · next: Variant · Common in Swamp · Uncommon in Reef and Jungle · Rare in Caverns",
    );
    const complete = dexEntryDetail(
      entry({
        variant: true,
        night: true,
        bred: true,
        weathers: ["mist", "drizzle", "clear", "thunderhead"],
      }),
    );
    expect(complete.startsWith("6/6 · complete · Common in Swamp")).toBe(true);
  });

  it("leads a seen-not-caught entry with its short where-to-find hint (task #37)", () => {
    const line = dexEntryDetail(
      entry({
        seen: true,
        caught: false,
        timesCaught: 0,
        owned: 0,
        hint: "Swamp at night, more in Drizzle today",
      } as Partial<DexResponse["species"][number]>),
    );
    expect(line.startsWith("Swamp at night, more in Drizzle today · ")).toBe(true);
    expect(line).toContain("Common in Swamp");
  });

  it("hides the name but keeps a where-to-look hint for unseen species", () => {
    const line = dexEntryDetail(
      entry({
        seen: false,
        caught: false,
        timesSeen: 0,
        timesCaught: 0,
        owned: 0,
        where: "Common in Swamp",
      }),
    );
    expect(line).toBe("Where to look — Common in Swamp");
    expect(line).not.toContain("Bognewt");
  });

  it("reads an older server without where or title fields", () => {
    const older: Record<string, unknown> = entry();
    delete older.where;
    const line = dexEntryDetail(older as unknown as Parameters<typeof dexEntryDetail>[0]);
    expect(line).toBe("2/6 · next: Variant");
    expect(dexTitleLines(undefined)).toEqual([]);
    expect(dexTitleLines([])).toEqual([]);
  });

  it("lists earned titles and progress toward the rest", () => {
    const lines = dexTitleLines([
      title({ earned: true, caught: ["bognewt", "reef-puffer", "canopy-howler", "glowmoth"] }),
      title({ biome: "reef", title: "Reef Keeper", caught: ["bognewt", "reef-puffer"] }),
    ]);
    expect(lines).toEqual([
      "Title earned — Mire Warden (Swamp): Caught every creature of the Swamp.",
      "Reef Keeper (Reef) — 2 of 4 caught",
    ]);
  });
});
