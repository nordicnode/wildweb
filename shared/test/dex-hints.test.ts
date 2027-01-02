import { describe, expect, it } from "vitest";
import {
  BIOME_TITLES,
  biomeSpecies,
  biomeTitleProgress,
  earnedBiomeTitles,
  SPAWN_TABLES,
  seenNotCaughtHint,
  speciesSpawnBiomes,
  speciesWhereNow,
  type WorldPulse,
  weatherAt,
  whereToFindText,
} from "../src";

function pulse(abundance?: Record<string, Record<string, number>>): WorldPulse {
  return {
    hour: 500_000,
    seed: "0123456789abcdef0123456789abcdef",
    state: {
      v: 1,
      weather: {
        block: 1,
        seed: "0123456789abcdef0123456789abcdef",
        prev: "0123456789abcdef0123456789abcdef",
      },
      day: { index: 1, seed: "0123456789abcdef0123456789abcdef" },
      activity: { attempts: 0, catches: 0 },
      ...(abundance ? { abundance } : {}),
    },
  };
}

describe("dex where-to-find hints (ADR-0166)", () => {
  it("lists the biomes a species spawns in, common first", () => {
    expect(speciesSpawnBiomes("bognewt")).toEqual([
      { biome: "swamp", rarity: "common" },
      { biome: "reef", rarity: "uncommon" },
      { biome: "jungle", rarity: "uncommon" },
      { biome: "caverns", rarity: "rare" },
    ]);
    expect(speciesSpawnBiomes("glowmoth")).toEqual([
      { biome: "caverns", rarity: "common" },
      { biome: "jungle", rarity: "uncommon" },
      { biome: "highlands", rarity: "uncommon" },
      { biome: "swamp", rarity: "rare" },
    ]);
    expect(speciesSpawnBiomes("not-a-species")).toEqual([]);
  });

  it("explains where a species lives without a pulse", () => {
    expect(whereToFindText("bognewt")).toBe(
      "Common in Swamp · Uncommon in Reef and Jungle · Rare in Caverns",
    );
    expect(whereToFindText("not-a-species")).toBe("");
  });

  it("adds today's weather, phase, boost and abundance from the pulse", () => {
    const p = pulse();
    const now = speciesWhereNow("bognewt", p);
    expect(now.map((entry) => entry.biome)).toEqual(["swamp", "reef", "jungle", "caverns"]);
    const swamp = now[0];
    expect(swamp?.weather).toBe(weatherAt(p, "swamp").name);
    expect(swamp?.phaseName.length).toBeGreaterThan(0);
    expect(swamp?.boost).toBeGreaterThan(0);

    const text = whereToFindText("bognewt", p);
    expect(
      text.startsWith("Common in Swamp · Uncommon in Reef and Jungle · Rare in Caverns."),
    ).toBe(true);
    expect(text).toContain("Now — ");
    for (const entry of now) {
      expect(text).toContain(`${entry.biome[0]?.toUpperCase()}${entry.biome.slice(1)}:`);
      expect(text).toContain(entry.weather);
    }
  });

  it("says Scarce and Abundant from the pulse's abundance table", () => {
    const scarce = whereToFindText("bognewt", pulse({ swamp: { bognewt: 200 } }));
    expect(scarce).toContain("Swamp: ");
    expect(scarce).toContain("Scarce");
    const abundant = whereToFindText("bognewt", pulse({ swamp: { bognewt: 1900 } }));
    expect(abundant).toContain("Abundant");
    // A boosted species shows its multiplier (Thunderhead doubles Bognewt in the Swamp).
    const boosted = [...Array(400).keys()].map((i) =>
      whereToFindText("bognewt", {
        ...pulse(),
        state: {
          ...pulse().state,
          weather: {
            block: 1,
            seed: (i + 1).toString(16).padStart(32, "0"),
            prev: "f".repeat(32),
          },
        },
      }),
    );
    expect(boosted.some((line) => line.includes("×"))).toBe(true);
  });
});

describe("seen-not-caught hint (task #37, ADR-0607)", () => {
  it("names the best biome in plain words without a pulse", () => {
    expect(seenNotCaughtHint("bognewt")).toBe("Swamp — look there first");
    expect(seenNotCaughtHint("not-a-species")).toBe("");
  });

  it("says biome, phase and today's weather from the pulse, no multipliers", () => {
    // Hour 500002 puts the Swamp (offset 0) at night; Bognewt is boosted at
    // night in every Swamp weather, and common there, so the Swamp wins.
    const p = { ...pulse(), hour: 500_002 };
    const swamp = speciesWhereNow("bognewt", p)[0];
    expect(swamp?.phaseName).toBe("Night");
    const hint = seenNotCaughtHint("bognewt", p);
    expect(hint).toBe(`Swamp at night, more in ${swamp?.weather} today`);
    expect(hint).not.toContain("×");
  });
});

describe("biome-completion titles (ADR-0166)", () => {
  it("gives every biome a title and its full species list (common, uncommon, rare)", () => {
    expect(Object.keys(BIOME_TITLES)).toHaveLength(6);
    for (const [biome, table] of Object.entries(SPAWN_TABLES)) {
      const species = biomeSpecies(biome as keyof typeof SPAWN_TABLES);
      expect(species).toEqual([
        ...table.common,
        ...table.uncommon.filter((id) => !table.common.includes(id)),
        ...table.rare.filter((id) => !table.common.includes(id) && !table.uncommon.includes(id)),
      ]);
      expect(species).toHaveLength(4);
      expect(BIOME_TITLES[biome as keyof typeof BIOME_TITLES].title.length).toBeGreaterThan(0);
      expect(BIOME_TITLES[biome as keyof typeof BIOME_TITLES].description).toContain("Caught");
    }
  });

  it("earns a title only when every species of the biome is caught", () => {
    const swamp = biomeSpecies("swamp");
    const almost = biomeTitleProgress(swamp.slice(0, 3));
    const swampTitle = almost.find((entry) => entry.biome === "swamp");
    expect(swampTitle).toMatchObject({ caught: swamp.slice(0, 3), total: 4, earned: false });
    expect(almost.filter((entry) => entry.earned)).toEqual([]);

    const complete = biomeTitleProgress(swamp);
    expect(complete.find((entry) => entry.biome === "swamp")?.earned).toBe(true);
    // The Swamp set is also every species of the Jungle, so both titles land.
    expect(earnedBiomeTitles(swamp)).toEqual([BIOME_TITLES.swamp.title, BIOME_TITLES.jungle.title]);
  });

  it("counts shared species toward every biome they spawn in", () => {
    // Bognewt is common in the Swamp and uncommon in the Reef and Jungle.
    const progress = biomeTitleProgress(["bognewt"]);
    for (const biome of ["swamp", "reef", "jungle"] as const) {
      expect(progress.find((entry) => entry.biome === biome)?.caught).toEqual(["bognewt"]);
    }
    expect(progress.find((entry) => entry.biome === "bazaar")?.caught).toEqual([]);
  });
});
