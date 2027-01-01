import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AnyTypeId,
  BIOMES,
  type BiomeId,
  CREATURE_PARTS,
  PHASE_IDS,
  SPECIES_IDS,
  TRIBE_IDS,
  TYPE_IDS,
  WEATHER_ICONS,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  ART_SIZES,
  type ArtKind,
  BIOME_ART,
  CREATURE_ART,
  CREATURE_PARTS_ART,
  LOGO_ART,
  MATERIAL_ART,
  PHASE_ART,
  TRIBE_ART,
  TYPE_ART,
  WEATHER_ART,
} from "../src/art";

const ALL_TYPE_IDS: readonly AnyTypeId[] = [...TYPE_IDS, "plain", "blight"];

const publicDir = fileURLToPath(new URL("../public", import.meta.url));
const artDir = path.join(publicDir, "art");
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_TOTAL_BYTES = 600 * 1024;

function readPng(relative: string): { width: number; height: number; colourType: number } {
  const file = readFileSync(path.join(publicDir, relative));
  expect(file.subarray(0, 8).equals(PNG_SIGNATURE), `${relative} is not a PNG`).toBe(true);
  expect(file.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return {
    width: file.readUInt32BE(16),
    height: file.readUInt32BE(20),
    colourType: file.readUInt8(25),
  };
}

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

const groups: Array<{ kind: ArtKind; ids: readonly string[]; map: Record<string, string> }> = [
  { kind: "creature", ids: SPECIES_IDS, map: CREATURE_ART },
  { kind: "biome", ids: Object.keys(BIOMES) as BiomeId[], map: BIOME_ART },
  { kind: "tribe", ids: TRIBE_IDS, map: TRIBE_ART },
  { kind: "icon", ids: PHASE_IDS, map: PHASE_ART },
  { kind: "icon", ids: WEATHER_ICONS, map: WEATHER_ART },
  { kind: "type", ids: ALL_TYPE_IDS, map: TYPE_ART },
];

describe("pixel-art asset manifest", () => {
  for (const { kind, ids, map } of groups) {
    it(`maps every ${kind} id in shared to an existing PNG of the right size`, () => {
      expect(ids.length).toBeGreaterThan(0);
      expect(Object.keys(map).sort()).toEqual([...ids].sort());
      for (const id of ids) {
        const relative = map[id];
        expect(relative, `${kind} ${id} has no art`).toBeTruthy();
        expect(relative).toMatch(/^art\/[a-z]+\/[a-z-]+\.png$/);
        const png = readPng(relative as string);
        expect({ width: png.width, height: png.height }, `${relative} size`).toEqual(
          ART_SIZES[kind],
        );
      }
    });
  }

  it("keeps sprites, emblems and icons transparent (RGBA or palette)", () => {
    for (const relative of [
      ...Object.values(CREATURE_ART),
      ...Object.values(TRIBE_ART),
      ...Object.values(PHASE_ART),
      ...Object.values(WEATHER_ART),
      ...Object.values(TYPE_ART),
    ]) {
      // 6 = truecolour + alpha, 3 = indexed (tRNS carries alpha)
      expect([3, 6], relative).toContain(readPng(relative).colourType);
    }
  });

  it("ships the logo lockup at its declared size, transparent (ADR-0081)", () => {
    const png = readPng(LOGO_ART.lockup);
    expect({ width: png.width, height: png.height }).toEqual(ART_SIZES.logo);
    expect(png.colourType).toBe(6);
  });

  it("ships no art file that the manifest does not reference", () => {
    const referenced = new Set(
      [
        ...Object.values(CREATURE_ART),
        ...Object.values(BIOME_ART),
        ...Object.values(TRIBE_ART),
        ...Object.values(PHASE_ART),
        ...Object.values(WEATHER_ART),
        CREATURE_PARTS_ART,
        ...Object.values(TYPE_ART),
        ...Object.values(MATERIAL_ART),
        ...Object.values(LOGO_ART),
      ].map((relative) => path.join(publicDir, relative)),
    );
    for (const file of listFiles(artDir)) {
      expect(referenced.has(file), `${path.relative(publicDir, file)} is unreferenced`).toBe(true);
    }
  });

  it("ships the procedural parts atlas the parts data describes", () => {
    expect(CREATURE_PARTS.atlas.src).toBe(CREATURE_PARTS_ART);
    const png = readPng(CREATURE_PARTS_ART);
    expect({ width: png.width, height: png.height }).toEqual({
      width: CREATURE_PARTS.atlas.width,
      height: CREATURE_PARTS.atlas.height,
    });
    expect(png.colourType).toBe(4); // grey + alpha: encoded (channel, shade)
  });

  it("keeps the procedural creature assets small (atlas + parts data under 400 KB)", () => {
    const atlas = statSync(path.join(publicDir, CREATURE_PARTS_ART)).size;
    const data = statSync(
      fileURLToPath(new URL("../../data/creature-parts.json", import.meta.url)),
    ).size;
    expect(atlas + data).toBeLessThan(400 * 1024);
  });

  it("stays within the art size budget", () => {
    const total = listFiles(artDir).reduce((sum, file) => sum + statSync(file).size, 0);
    expect(total).toBeLessThan(MAX_TOTAL_BYTES);
  });
});

describe("pixelArt", () => {
  it("builds a decorative, integer-scaled image", async () => {
    const attributes: Record<string, string> = {};
    const fake = {
      setAttribute: (name: string, value: string) => {
        attributes[name] = value;
      },
    } as unknown as HTMLImageElement;
    const previous = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { createElement: () => fake };
    try {
      const { pixelArt } = await import("../src/art");
      const img = pixelArt(CREATURE_ART.glowmoth, "creature", 2.4);
      expect(img.src).toBe("art/creatures/glowmoth.png");
      expect(img.alt).toBe("");
      expect(attributes["aria-hidden"]).toBe("true");
      expect(img.className).toBe("pixel-art art-creature");
      expect([img.width, img.height]).toEqual([96, 96]);
      const banner = pixelArt(BIOME_ART.reef, "biome", 0);
      expect([banner.width, banner.height]).toEqual([192, 64]);
    } finally {
      (globalThis as { document?: unknown }).document = previous;
    }
  });
});
