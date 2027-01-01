import { describe, expect, it } from "vitest";
import rawMaterials from "../../data/materials.json";
import {
  BIOMES,
  BLIGHT_SHARDS,
  biomeForageMaterials,
  FORAGE,
  FORAGE_MATERIALS,
  forageSeed,
  isKnownMaterialId,
  isMaterialId,
  MATERIAL_PRICES,
  MATERIALS,
  materialById,
  materialPrice,
  parseMaterials,
  rollForageMaterial,
  SPECIAL_MATERIALS,
} from "../src/index";

// Materials (ADR-0145): the twelve forage materials, one special cleanse
// material, their prices and the seeded biome roll.

describe("materials data", () => {
  it("has twelve forage materials, two in each of the six biomes", () => {
    expect(FORAGE_MATERIALS).toHaveLength(12);
    for (const biome of Object.values(BIOMES)) {
      expect(biomeForageMaterials(biome.id), biome.id).toHaveLength(2);
    }
    expect(new Set(MATERIALS.map((m) => m.id)).size).toBe(MATERIALS.length);
  });

  it("lists Blightshard as the one cleanse material, with no biome", () => {
    expect(SPECIAL_MATERIALS.map((m) => m.id)).toEqual(["blightshard"]);
    expect(materialById("blightshard")).toEqual({
      id: "blightshard",
      name: "Blightshard",
      biome: null,
      source: "cleanse",
    });
    expect(MATERIALS.every((m) => m.source === "cleanse") === false).toBe(true);
    // It is never a forage pick: no biome lists it.
    for (const biome of Object.values(BIOMES)) {
      expect(biomeForageMaterials(biome.id).map((m) => m.id)).not.toContain("blightshard");
    }
  });

  it("prices every material in Shells and nothing else", () => {
    for (const material of MATERIALS) {
      expect(materialPrice(material.id), material.id).toBeGreaterThan(0);
    }
    expect(Object.keys(MATERIAL_PRICES).sort()).toEqual(MATERIALS.map((m) => m.id).sort());
    expect(materialPrice("blightshard")).toBeGreaterThan(materialPrice("peat") as number);
    expect(materialPrice("unobtainium")).toBeUndefined();
  });

  it("recognises material ids only", () => {
    expect(isMaterialId("peat")).toBe(true);
    // The twelve forage ids are the den-yield set; the cleanse material is known
    // to the material table but is not one of them (ADR-0145).
    expect(isMaterialId("blightshard")).toBe(false);
    expect(isKnownMaterialId("blightshard")).toBe(true);
    expect(isKnownMaterialId("peat")).toBe(true);
    expect(isMaterialId("Peat")).toBe(false);
    expect(isMaterialId("")).toBe(false);
    expect(isMaterialId(42)).toBe(false);
    expect(isMaterialId(null)).toBe(false);
  });

  it("rejects a malformed materials file", () => {
    const good = structuredClone(rawMaterials);
    expect(parseMaterials(good).forage).toHaveLength(12);
    expect(() => parseMaterials({ version: 1, materials: [{ id: "peat" }] })).toThrow();
    expect(() =>
      parseMaterials({
        version: 1,
        materials: [{ id: "peat", name: "Peat", biome: "swamp" }],
        special: [{ id: "peat", name: "Dup", source: "cleanse" }],
      }),
    ).toThrow(/duplicate/);
    expect(() =>
      parseMaterials({
        version: 1,
        materials: [],
        special: [{ id: "shard", name: "Shard", source: "forage" }],
      }),
    ).toThrow(/non-forage/);
    expect(() =>
      parseMaterials({ version: 1, materials: [{ id: "peat", name: "Peat", biome: "moon" }] }),
    ).toThrow(/biome/);
    expect(() =>
      parseMaterials({ version: 1, materials: [{ id: "Peat!", name: "Peat", biome: "swamp" }] }),
    ).toThrow(/kebab-case/);
  });
});

describe("forage roll", () => {
  it("picks one of the biome's own two materials, seeded and steady", () => {
    const seed = forageSeed("secret", "player-1", "wilds:abc", "2027-01-01");
    for (const biome of Object.values(BIOMES)) {
      const pool = biomeForageMaterials(biome.id).map((m) => m.id);
      const rolled = new Set<string>();
      for (let i = 0; i < 200; i++) {
        const pick = rollForageMaterial(biome.id, `${seed}:${i}`);
        expect(pool).toContain(pick);
        rolled.add(pick);
      }
      // Both materials show up: the roll is not stuck on one.
      expect(rolled.size, biome.id).toBe(2);
    }
    expect(rollForageMaterial("swamp", seed)).toBe(rollForageMaterial("swamp", seed));
  });

  it("changes with the day, the site and the player", () => {
    const a = forageSeed("secret", "player-1", "wilds:abc", "2027-01-01");
    const b = forageSeed("secret", "player-1", "wilds:abc", "2027-01-02");
    const c = forageSeed("secret", "player-2", "wilds:abc", "2027-01-01");
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    // Across many days the pick is not constant.
    const picks = new Set(
      Array.from({ length: 40 }, (_, i) =>
        rollForageMaterial(
          "highlands",
          forageSeed(
            "secret",
            "player-1",
            "wilds:abc",
            `2027-02-${String(i + 1).padStart(2, "0")}`,
          ),
        ),
      ),
    );
    expect(picks.size).toBe(2);
  });

  it("keeps the tuning constants small and named", () => {
    expect(FORAGE.perSitePerDay).toBe(1);
    expect(FORAGE.dailyCap).toBeGreaterThanOrEqual(FORAGE.perSitePerDay);
    expect(FORAGE.yieldPerForage).toBe(1);
    expect(BLIGHT_SHARDS.perCleanse).toBe(1);
    expect(BLIGHT_SHARDS.perHeartStrike).toBeGreaterThanOrEqual(BLIGHT_SHARDS.perCleanse);
  });
});
