import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREATURE_PARTS } from "../src/creature-parts";
import {
  BOX_HEAD_MIN_EDGE,
  boxHead,
  type CreatureGenome,
  creatureFaults,
  founderGenome,
  genomeToRecipe,
  hipBar,
  type RgbaImage,
  renderCreature,
  resolveGenome,
} from "../src/index";
import { decodePng } from "./helpers/png";

// ADR-0061: legs hanging from a bare hip bar, and foreign heads cut square.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const atlas: RgbaImage = decodePng(path.join(ROOT, "extension/public", CREATURE_PARTS.atlas.src));
const render = (g: CreatureGenome) => renderCreature(genomeToRecipe(g), atlas);

describe("floating hips and box heads (ADR-0061)", () => {
  // The beetle Mikey spotted: crawler legs under a dragonfly head, tall and slim.
  const beetle: CreatureGenome = {
    ...founderGenome("bark-rhino-beetle"),
    head: "fen-dragonfly",
    crest: null,
    wings: null,
    tail: null,
    frontLimbs: "quartz-crawler",
    backLimbs: "quartz-crawler",
    size: 3,
    morph: {
      posture: "tall",
      shape: { neck: 1, tail: -1, legs: 0, girth: -2, crest: -1, length: -1, span: 0, curl: -1 },
      extra: null,
      extraSize: 0,
    },
  };

  it("flags the beetle's hanging leg and repairs it", () => {
    expect(hipBar(render(beetle))).not.toBeNull();
    expect(creatureFaults(beetle, render(beetle), atlas).map((f) => f.kind)).toContain("hip-bar");
    const fixed = resolveGenome(beetle, atlas);
    expect(fixed.repairs.length).toBeGreaterThan(0);
    expect(creatureFaults(fixed.genome, fixed.render, atlas)).toEqual([]);
  });

  it("measures the mole's otter head as cut square, and its own head as not", () => {
    const otter = { ...founderGenome("crystal-mole"), head: "marsh-otter" };
    expect(boxHead(render(otter))).toBeGreaterThanOrEqual(BOX_HEAD_MIN_EDGE);
    expect(boxHead(render(founderGenome("crystal-mole")))).toBeLessThan(BOX_HEAD_MIN_EDGE);
  });

  it("never flags a founder: every body's own parts pass", () => {
    for (const base of CREATURE_PARTS.bases) {
      const g = founderGenome(base.id);
      const kinds = creatureFaults(g, render(g), atlas).map((f) => f.kind);
      expect(kinds, base.id).not.toContain("hip-bar");
      expect(kinds, base.id).not.toContain("box-head");
    }
  });
});
