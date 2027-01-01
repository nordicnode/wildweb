import { describe, expect, it } from "vitest";
import { BIOMES } from "../src/constants";
import { SPAWN_TABLES } from "../src/encounter";
import { biomeForageMaterials } from "../src/materials";
import { placeName, villageName } from "../src/place-names";
import { sha256Hex } from "../src/sha256";
import type { BiomeId } from "../src/types";
import { villageFor, villageId, villageSeed } from "../src/village";

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];
const SAMPLE_KEY = `wilds:${"a".repeat(64)}`;
const CURATED_KEY = "github.com";

describe("sha256Hex (FIPS 180-4 vectors)", () => {
  it("matches the published digests", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
  });

  it("hashes a 64-hex den key to a stable 64-hex seed", () => {
    const seed = villageSeed(SAMPLE_KEY);
    expect(seed).toMatch(/^[0-9a-f]{64}$/);
    expect(villageSeed(SAMPLE_KEY)).toBe(seed);
    expect(villageSeed(`wilds:${"b".repeat(64)}`)).not.toBe(seed);
  });
});

describe("place names (moved to shared, ADR-0522)", () => {
  it("keeps the same name for every key and biome", () => {
    for (const biome of BIOME_IDS) {
      const name = placeName(SAMPLE_KEY, biome);
      expect(name.length).toBeGreaterThan(2);
      expect(placeName(SAMPLE_KEY, biome)).toBe(name);
    }
  });

  it("gives a map place and a village different names from the same key", () => {
    for (const biome of BIOME_IDS) {
      expect(villageName(SAMPLE_KEY, biome)).not.toBe(placeName(SAMPLE_KEY, biome));
      expect(villageName(SAMPLE_KEY, biome)).not.toBe(placeName(`village:${SAMPLE_KEY}`, biome));
      expect(villageName(SAMPLE_KEY, biome)).toBe(placeName(villageNameKey(SAMPLE_KEY), biome));
    }
  });

  function villageNameKey(denKey: string): string {
    return `wildweb:village-name:v1:${denKey}`;
  }
});

describe("villageFor (ADR-0522)", () => {
  it("derives the same village from the same den key and biome on every call", () => {
    const a = villageFor(SAMPLE_KEY, "swamp");
    const b = villageFor(SAMPLE_KEY, "swamp");
    expect(b).toEqual(a);
    expect(villageFor(SAMPLE_KEY, "bazaar").id).toBe(a.id);
  });

  it("names the village from the key only, and its id is the seed's first 16 hex", () => {
    const village = villageFor(SAMPLE_KEY, "swamp");
    expect(village.id).toBe(villageSeed(SAMPLE_KEY).slice(0, 16));
    expect(village.id).toBe(villageId(SAMPLE_KEY));
    expect(village.id).toMatch(/^[0-9a-f]{16}$/);
    expect(village.name).toBe(villageName(SAMPLE_KEY, "swamp"));
    expect(village.name.length).toBeGreaterThan(2);
  });

  it("keeps the den key out of the village it describes", () => {
    for (const key of [SAMPLE_KEY, CURATED_KEY]) {
      const dump = JSON.stringify(villageFor(key, "jungle"));
      expect(dump).not.toContain(key);
      expect(dump).not.toContain("wilds:");
    }
  });

  it("picks a patron from the biome's own spawn table, weighted to the common species", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 400; i++) {
      const key = `wilds:${i.toString(16).padStart(64, "0")}`;
      const { patron, biome } = villageFor(key, "swamp");
      const table = SPAWN_TABLES[biome];
      expect([...table.common, ...table.uncommon, ...table.rare]).toContain(patron);
      counts.set(patron, (counts.get(patron) ?? 0) + 1);
    }
    const common = counts.get(SPAWN_TABLES.swamp.common[0] ?? "") ?? 0;
    const rare = counts.get(SPAWN_TABLES.swamp.rare[0] ?? "") ?? 0;
    expect(common).toBeGreaterThan(rare);
    expect(common).toBeGreaterThan(150);
  });

  it("leads with one of the biome's two forage materials, then the other", () => {
    for (const biome of BIOME_IDS) {
      const village = villageFor(SAMPLE_KEY, biome);
      const forage = biomeForageMaterials(biome).map((material) => material.id);
      expect(village.specialities).toHaveLength(2);
      expect([...village.specialities].sort()).toEqual([...forage].sort());
      expect(village.specialities[0]).toBe(village.speciality);
      expect(forage).toContain(village.speciality);
    }
  });

  it("has both forage materials lead across keys", () => {
    const leads = new Set<string>();
    for (let i = 0; i < 40; i++) {
      leads.add(villageFor(`wilds:${i.toString(16).padStart(64, "0")}`, "reef").speciality);
    }
    expect(leads.size).toBe(2);
  });

  it("gives three distinct plain-words greetings that name the village", () => {
    const village = villageFor(SAMPLE_KEY, "caverns");
    expect(village.greetings).toHaveLength(3);
    expect(new Set(village.greetings).size).toBe(3);
    for (const line of village.greetings) {
      expect(line).toContain(village.name);
      expect(line).not.toMatch(/[{}[\]]|"[a-z_]+":|wilds:/);
      expect(line.endsWith(".")).toBe(true);
    }
  });
});
