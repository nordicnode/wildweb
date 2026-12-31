import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ART_SIZES, MATERIAL_ART, MATERIAL_IDS, materialArt } from "../src/art";

// Forage material icons (ADR-0068): one code-drawn 16 px icon per id in
// data/materials.json, each distinct and filling its cell without spilling.

const publicDir = new URL("../public/", import.meta.url);
const materials = (
  JSON.parse(readFileSync(new URL("../../data/materials.json", import.meta.url), "utf8")) as {
    materials: { id: string; name: string; biome: string }[];
  }
).materials;

/** Decodes the RGBA, filter-0 PNGs written by scripts/art/material-icons.ts. */
function decode(relative: string): { width: number; height: number; rgba: Buffer } {
  const file = readFileSync(new URL(relative, publicDir));
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  expect(file.readUInt8(25), `${relative} colour type`).toBe(6);
  const idat: Buffer[] = [];
  for (let at = 8; at < file.length; ) {
    const len = file.readUInt32BE(at);
    if (file.toString("ascii", at + 4, at + 8) === "IDAT") {
      idat.push(file.subarray(at + 8, at + 8 + len));
    }
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (width * 4 + 1)], "filter byte").toBe(0);
    raw.copy(rgba, y * width * 4, y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1));
  }
  return { width, height, rgba };
}

describe("material icons", () => {
  it("lists twelve kebab-case materials, two per biome, matching the manifest", () => {
    expect(materials.map((m) => m.id)).toEqual([...MATERIAL_IDS]);
    for (const m of materials) {
      expect(m.id).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(m.name.length).toBeGreaterThan(0);
    }
    const perBiome = new Map<string, number>();
    for (const m of materials) perBiome.set(m.biome, (perBiome.get(m.biome) ?? 0) + 1);
    expect([...perBiome.keys()].sort()).toEqual([
      "bazaar",
      "caverns",
      "highlands",
      "jungle",
      "reef",
      "swamp",
    ]);
    expect([...perBiome.values()].every((n) => n === 2)).toBe(true);
  });

  it("maps every id to one icon and nothing else", () => {
    expect(Object.keys(MATERIAL_ART).sort()).toEqual([...MATERIAL_IDS].sort());
    expect(new Set(Object.values(MATERIAL_ART)).size).toBe(MATERIAL_IDS.length);
    expect(materialArt("amber")).toBe("art/materials/amber.png");
    expect(materialArt("blightshard")).toBeUndefined();
  });

  it("draws each icon at 16 px, filling the cell and outlined in a dark tint", () => {
    for (const id of MATERIAL_IDS) {
      const { width, height, rgba } = decode(MATERIAL_ART[id]);
      expect({ width, height }).toEqual(ART_SIZES.icon);
      let minX = 16;
      let minY = 16;
      let maxX = -1;
      let maxY = -1;
      let opaque = 0;
      for (let i = 0; i < width * height; i++) {
        const a = rgba[i * 4 + 3] as number;
        expect([0, 255], `${id} alpha is binary`).toContain(a);
        if (a === 0) continue;
        opaque++;
        const x = i % width;
        const y = Math.floor(i / width);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        // never pure black
        expect(
          rgba.readUInt8(i * 4) + rgba.readUInt8(i * 4 + 1) + rgba.readUInt8(i * 4 + 2),
          `${id} pure black`,
        ).toBeGreaterThan(0);
      }
      expect(maxX - minX + 1, `${id} width`).toBeGreaterThanOrEqual(12);
      expect(maxY - minY + 1, `${id} height`).toBeGreaterThanOrEqual(12);
      expect(opaque / (width * height), `${id} coverage`).toBeGreaterThan(0.3);
      expect(opaque / (width * height), `${id} coverage`).toBeLessThan(0.9);
    }
  });

  it("gives every material a distinct icon", () => {
    const decoded = MATERIAL_IDS.map((id) => ({ id, rgba: decode(MATERIAL_ART[id]).rgba }));
    for (let i = 0; i < decoded.length; i++) {
      for (let j = i + 1; j < decoded.length; j++) {
        const a = decoded[i] as { id: string; rgba: Buffer };
        const b = decoded[j] as { id: string; rgba: Buffer };
        let differ = 0;
        for (let p = 0; p < 256; p++) {
          if (a.rgba.readUInt32BE(p * 4) !== b.rgba.readUInt32BE(p * 4)) differ++;
        }
        expect(differ, `${a.id} vs ${b.id}`).toBeGreaterThan(64);
      }
    }
  });
});
