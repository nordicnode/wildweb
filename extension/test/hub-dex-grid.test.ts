import { describe, expect, it } from "vitest";
import type { DexResponse } from "../src/api";
import {
  DEX_NOTHING_YET,
  DEX_SIGNED_OUT_TITLE,
  dexGridModel,
  dexShowingText,
  dexTabBadge,
  filterDexCards,
  NO_FILTERS,
} from "../src/hub/dex";
import { TEAM_EMPTY_TITLE, teamSummary } from "../src/hub/team";

function entry(speciesId: string, seen: boolean, caught: boolean, extra: object = {}) {
  return {
    speciesId,
    seen,
    caught,
    timesSeen: seen ? 2 : 0,
    timesCaught: caught ? 1 : 0,
    owned: caught ? 1 : 0,
    ...extra,
  } as DexResponse["species"][number];
}

function dex(): DexResponse {
  return {
    species: [
      entry("bognewt", true, true, { night: true, where: "Common in Swamp" }),
      entry("glowmoth", true, false, { where: "Common in Caverns" }),
      entry("reef-puffer", false, false, { where: "Common in Reef" }),
    ],
    seen: 2,
    caught: 1,
    total: 50,
    titles: [
      {
        biome: "swamp",
        title: "Mire Warden",
        description: "Caught every creature of the Swamp.",
        species: ["bognewt"],
        caught: ["bognewt"],
        total: 9,
        earned: false,
      },
    ],
  };
}

describe("Hub Dex grid model (ADR-0083)", () => {
  it("signed out shows the sign-in copy and no cards", () => {
    const model = dexGridModel(null);
    expect(model.loaded).toBe(false);
    expect(model.headline).toBe(DEX_SIGNED_OUT_TITLE);
    expect(model.cards).toEqual([]);
    expect(dexTabBadge(model)).toBe("");
  });

  it("counts kinds, numbers cards and hides unseen types", () => {
    const model = dexGridModel(dex());
    expect(model.headline).toBe("1 of 50 kinds caught");
    expect(model.subline).toBe("2 seen · no titles yet");
    expect(dexTabBadge(model)).toBe("1/50");
    expect(model.cards.map((c) => c.number)).toEqual([1, 2, 3]);
    const [bognewt, glowmoth, puffer] = model.cards;
    expect(bognewt?.state).toBe("caught");
    expect(bognewt?.tiersDone).toBe(3); // seen, caught, at night
    expect(bognewt?.biomes[0]).toBe("swamp");
    expect(bognewt?.types.length).toBeGreaterThan(0);
    expect(glowmoth?.state).toBe("seen");
    expect(puffer?.label).toBe("???");
    expect(puffer?.types).toEqual([]);
    expect(puffer?.where).toBe("Common in Reef");
    expect(model.titles[0]).toMatchObject({ title: "Mire Warden", caught: 1, total: 9 });
    expect(model.empty).toBe("");
  });

  it("says what to do when nothing is caught yet", () => {
    const d = dex();
    d.species = d.species.map((s) => ({ ...s, caught: false }));
    expect(dexGridModel(d).empty).toBe(DEX_NOTHING_YET);
  });

  it("filters by progress, biome and type", () => {
    const { cards } = dexGridModel(dex());
    expect(
      filterDexCards(cards, { ...NO_FILTERS, state: "caught" }).map((c) => c.speciesId),
    ).toEqual(["bognewt"]);
    expect(
      filterDexCards(cards, { ...NO_FILTERS, biome: "reef" }).map((c) => c.speciesId),
    ).toContain("reef-puffer");
    const type = cards[0]?.types[0] ?? "";
    // Unseen kinds never match a type filter, so the filter cannot spoil them.
    expect(filterDexCards(cards, { ...NO_FILTERS, type }).every((c) => c.state !== "unseen")).toBe(
      true,
    );
    expect(dexShowingText(3, 3)).toBe("All 3 kinds");
    expect(dexShowingText(1, 3)).toBe("Showing 1 of 3 kinds");
    expect(dexShowingText(0, 3)).toBe("No kinds match these filters.");
  });
});

describe("Hub Team summary", () => {
  it("names guards and resting creatures in plain words", () => {
    expect(teamSummary([])).toBe(TEAM_EMPTY_TITLE);
    expect(teamSummary([{ status: "home" }, { status: "posted" }, { status: "ko" }])).toBe(
      "3 creatures · 1 guarding · 1 resting",
    );
    expect(teamSummary([{ status: "home" }])).toBe("1 creature");
  });
});
