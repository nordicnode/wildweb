import { describe, expect, it } from "vitest";
import type { DexResponse } from "../src/api";
import { DEX_TAB_EMPTY, DEX_TAB_SIGNED_OUT, dexTabModel } from "../src/hub/dex-tab";

function dex(): DexResponse {
  return {
    species: [
      {
        speciesId: "bognewt",
        seen: true,
        caught: true,
        timesSeen: 3,
        timesCaught: 2,
        owned: 1,
        variant: false,
        night: false,
        weathers: [],
        bred: false,
        where: "Common in Swamp · Uncommon in Reef and Jungle",
      },
      {
        speciesId: "glowmoth",
        seen: true,
        caught: false,
        timesSeen: 1,
        timesCaught: 0,
        owned: 0,
        where: "Common in Caverns",
      },
      {
        speciesId: "reef-puffer",
        seen: false,
        caught: false,
        timesSeen: 0,
        timesCaught: 0,
        owned: 0,
        where: "Common in Reef",
      },
    ],
    seen: 2,
    caught: 1,
    total: 3,
    titles: [
      {
        biome: "swamp",
        title: "Mire Warden",
        description: "Caught every creature of the Swamp.",
        species: ["bognewt", "reef-puffer", "canopy-howler", "glowmoth"],
        caught: ["bognewt"],
        total: 4,
        earned: false,
      },
    ],
  };
}

describe("Hub dex tab model (ADR-0168)", () => {
  it("asks the player to sign in when there is no dex", () => {
    const model = dexTabModel(null);
    expect(model.loaded).toBe(false);
    expect(model.summary).toBe(DEX_TAB_SIGNED_OUT);
    expect(model.entries).toEqual([]);
    expect(model.titles).toEqual([]);
  });

  it("lists entries in dex order with hidden unseen names and tier plus hint lines", () => {
    const model = dexTabModel(dex());
    expect(model.loaded).toBe(true);
    expect(model.summary).toBe("Dex · 1 caught · 2 seen of 3");
    expect(model.entries.map((entry) => entry.state)).toEqual(["caught", "seen", "unseen"]);
    expect(model.entries.map((entry) => entry.label)).toEqual(["Bognewt", "Glowmoth", "???"]);
    expect(model.entries[0]?.detail).toContain("2/6 · next: Variant");
    expect(model.entries[0]?.detail).toContain("Common in Swamp");
    expect(model.entries[2]?.detail).toBe("Where to look — Common in Reef");
    expect(model.entries[2]?.detail).not.toContain("Reef Puffer");
  });

  it("carries the biome title lines and an empty-state message", () => {
    const model = dexTabModel(dex());
    expect(model.titles).toEqual(["Mire Warden (Swamp) — 1 of 4 caught"]);
    expect(model.empty).toBe("");
    const empty = dexTabModel({ species: [], seen: 0, caught: 0, total: 0 });
    expect(empty.empty).toBe(DEX_TAB_EMPTY);
    expect(empty.entries).toEqual([]);
  });
});
