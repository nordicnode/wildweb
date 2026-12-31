import { fileURLToPath } from "node:url";
import {
  atlasCode,
  CREATURE_PARTS,
  composeCreature,
  EYE_STAMPS,
  founderGenome,
  GROUND_ROW,
  genomeKey,
  genomeToRecipe,
  makeRamp,
  PART_SLOTS,
  randomGenome,
  resolveGenome,
  rgbToOklab,
  SHADES,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { decodePng } from "./png";

const atlas = decodePng(
  fileURLToPath(new URL(`../public/${CREATURE_PARTS.atlas.src}`, import.meta.url)),
);

describe("parts atlas", () => {
  it("matches the size the parts data declares", () => {
    expect(atlas.width).toBe(CREATURE_PARTS.atlas.width);
    expect(atlas.height).toBe(CREATURE_PARTS.atlas.height);
  });

  it("has every referenced part inside the atlas, opaque, with anchors and sockets inside it", () => {
    let parts = 0;
    for (const base of CREATURE_PARTS.bases) {
      for (const slot of PART_SLOTS) {
        const part = base.parts[slot];
        if (!part) continue;
        parts++;
        const where = `${base.id}/${slot}`;
        expect(part.x + part.w, where).toBeLessThanOrEqual(atlas.width);
        expect(part.y + part.h, where).toBeLessThanOrEqual(atlas.height);
        let opaque = 0;
        for (let y = part.y; y < part.y + part.h; y++) {
          for (let x = part.x; x < part.x + part.w; x++) {
            if (atlasCode(atlas, x, y) >= 0) opaque++;
          }
        }
        expect(opaque, where).toBeGreaterThanOrEqual(part.px);
        const inside = ([x, y]: readonly [number, number], margin = 0) =>
          x >= -margin && y >= -margin && x < part.w + margin && y < part.h + margin;
        if (slot !== "body") expect(part.anchor && inside(part.anchor), where).toBe(true);
        // A socket is the centre of the joint, which sits on or just past the parent's edge.
        for (const socket of Object.values(part.sockets ?? {})) {
          expect(inside(socket, 2), `${where} socket`).toBe(true);
        }
      }
    }
    expect(parts).toBeGreaterThanOrEqual(200);
  });

  it("stores only valid (channel, shade) codes", () => {
    for (let y = 0; y < atlas.height; y += 3) {
      for (let x = 0; x < atlas.width; x++) {
        const c = atlasCode(atlas, x, y);
        expect(c).toBeGreaterThanOrEqual(-1);
        expect(c).toBeLessThan(4 * SHADES);
      }
    }
  });
});

describe("composer", () => {
  it("renders the same pixels for the same genome", () => {
    const genome = randomGenome("compose-1");
    expect(Buffer.from(composeCreature(genome, atlas))).toEqual(
      Buffer.from(composeCreature(structuredClone(genome), atlas)),
    );
    expect(genomeKey(genome)).toBe(genomeKey(structuredClone(genome)));
  });

  it("draws parts back to front, centred across the frame and standing on the ground line (ADR-0039)", () => {
    for (let i = 0; i < 40; i++) {
      const genome = randomGenome(`stand:${i}`);
      const recipe = genomeToRecipe(genome);
      const order = recipe.layers.map((l) => PART_SLOTS.indexOf(l.slot));
      expect([...order].sort((p, q) => p - q)).toEqual(order);
      const px = composeCreature(genome, atlas);
      expect(px.length).toBe(48 * 48 * 4);
      // The silhouette (codes); water under an aquatic creature (ADR-0045) is pixels only.
      const { codes } = resolveGenome(genome, atlas).render;
      let top = 48;
      let bottom = -1;
      let opaque = 0;
      for (let p = 0; p < 48 * 48; p++) {
        if ((codes[p] as number) >= 0) {
          expect(px[p * 4 + 3] as number).toBeGreaterThan(0);
          opaque++;
          top = Math.min(top, Math.floor(p / 48));
          bottom = Math.max(bottom, Math.floor(p / 48));
        }
      }
      expect(opaque, genomeKey(genome)).toBeGreaterThan(150);
      expect(top).toBeGreaterThanOrEqual(1);
      // Every creature stands on the same ground line, whatever its size.
      expect(bottom).toBe(GROUND_ROW);
      let left = 48;
      let right = -1;
      for (let p = 0; p < 48 * 48; p++) {
        if ((codes[p] as number) >= 0) {
          left = Math.min(left, p % 48);
          right = Math.max(right, p % 48);
        }
      }
      // Centred across by its real bounds, give or take one column.
      // Whiskers (ADR-0045) are drawn after the fit, so they may push it off by their reach.
      const whiskers = genome.features?.face?.kind.startsWith("whiskers") ? 4 : 0;
      expect(Math.abs(left - (47 - right)), genomeKey(genome)).toBeLessThanOrEqual(1 + whiskers);
    }
  });

  it("paints a founder with its own colours", () => {
    const px = composeCreature(founderGenome("fennec"), atlas);
    const colours = new Set<number>();
    for (let p = 0; p < 48 * 48; p++) {
      if ((px[p * 4 + 3] as number) === 255) {
        colours.add(
          ((px[p * 4] as number) << 16) |
            ((px[p * 4 + 1] as number) << 8) |
            (px[p * 4 + 2] as number),
        );
      }
    }
    expect(colours.size).toBeGreaterThan(6);
    expect(colours.size).toBeLessThanOrEqual(4 * SHADES + 2);
  });

  it("recolours from the palette genes and hue mutations", () => {
    const base = {
      ...founderGenome("fennec"),
      palette: ["reef-deep", "reef-pearl", "reef-coral"] as [string, string, string],
    };
    const shifted = { ...base, hue: 4, mutations: ["hue" as const] };
    expect(Buffer.from(composeCreature(base, atlas))).not.toEqual(
      Buffer.from(composeCreature(shifted, atlas)),
    );
  });

  it("builds ramps that get lighter shade by shade", () => {
    const ramp = makeRamp("#3fa35c");
    expect(ramp.length).toBe(SHADES);
    for (let i = 1; i < ramp.length; i++) {
      expect(rgbToOklab(ramp[i] as [number, number, number])[0]).toBeGreaterThan(
        rgbToOklab(ramp[i - 1] as [number, number, number])[0],
      );
    }
    for (const stamp of Object.values(EYE_STAMPS)) {
      expect(stamp.every((row) => row.length === (stamp[0] as string).length)).toBe(true);
    }
  });
});
