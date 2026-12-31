import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREATURE_PARTS } from "../src/creature-parts";
import {
  BASE_FAMILY,
  type CreatureGenome,
  checkCrest,
  checkLimbPair,
  checkSlot,
  creatureFaults,
  familyFault,
  familyOf,
  founderGenome,
  genomeToRecipe,
  keepsOwnPart,
  LIMB_STANCE,
  PART_SLOTS,
  type RgbaImage,
  randomGenome,
  renderCreature,
  resolveGenome,
  SEAM_MIN_ROWS,
  seamRun,
  slotRequired,
  validateGenome,
} from "../src/index";
import { decodePng } from "./helpers/png";

// One animal per creature (ADR-0047): families and stances, the seam, split,
// size and family gate checks, and shape-carrying parts.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const atlas: RgbaImage = decodePng(path.join(ROOT, "extension/public", CREATURE_PARTS.atlas.src));
const render = (g: CreatureGenome) => renderCreature(genomeToRecipe(g), atlas);

describe("families and stances", () => {
  it("gives every base a family and every legged base a stance", () => {
    for (const base of CREATURE_PARTS.bases) {
      expect(BASE_FAMILY[base.id], base.id).toBeDefined();
      if (base.parts.frontLimbs || base.parts.backLimbs) {
        expect(LIMB_STANCE[base.id], base.id).toBeDefined();
      }
    }
  });

  it("refuses the owner's toad: an otter's head, a cat's ears and a turtle's legs", () => {
    expect(checkSlot("mire-toad", "head", "marsh-otter").ok).toBe(false);
    expect(checkSlot("mire-toad", "backLimbs", "mossback-turtle").ok).toBe(false);
    expect(checkCrest("mire-toad", "amber-tabby").ok).toBe(false);
    expect(checkLimbPair("mire-toad", "mossback-turtle").ok).toBe(false);
  });

  it("keeps heads, legs and tails in the body's stance, Chimera included", () => {
    // A cat's head on a pony, a horse's legs on a cat, a crab's head on a moth.
    expect(checkSlot("heather-pony", "head", "amber-tabby").ok).toBe(false);
    expect(checkSlot("amber-tabby", "frontLimbs", "heather-pony", true).ok).toBe(false);
    expect(checkSlot("glowmoth", "head", "coin-crab", true).ok).toBe(false);
    expect(checkSlot("gilded-magpie", "tail", "amber-tabby").ok).toBe(false);
    // Within a stance they still mix.
    const hoofHeads = CREATURE_PARTS.bases.filter(
      (b) => b.id !== "heather-pony" && checkSlot("heather-pony", "head", b.id).ok,
    );
    for (const b of hoofHeads) expect(LIMB_STANCE[b.id]).toBe("hoof");
  });

  it("keeps crests on heads of their own kind and never donates the ram's horns", () => {
    expect(checkCrest("seal-pup", "curl-ram").ok).toBe(false);
    for (const base of CREATURE_PARTS.bases) {
      if (base.id !== "curl-ram") expect(checkCrest(base.id, "curl-ram").ok).toBe(false);
    }
    expect(checkCrest("dune-camel", "fennec").ok).toBe(false); // ears on a hoof's head
  });

  it("keeps a ray's tail and a moth's wings: parts that carry the animal's shape", () => {
    expect(keepsOwnPart("lagoon-ray", "tail")).toBe(true);
    expect(slotRequired("lagoon-ray", "tail")).toBe(true);
    expect(checkSlot("lagoon-ray", "tail", "reef-puffer").ok).toBe(false);
    expect(keepsOwnPart("glowmoth", "wings")).toBe(true);
    expect(slotRequired("glowmoth", "wings")).toBe(true);
    expect(checkSlot("glowmoth", "wings", "quartz-crawler").ok).toBe(false);
  });

  it("repairs a stored genome made under the older rules before it is drawn", () => {
    // The owner's r6c6 creature (wildweb:55 under ADR-0046).
    const old: CreatureGenome = {
      ...founderGenome("mire-toad"),
      head: "marsh-otter",
      crest: "amber-tabby",
      backLimbs: "mossback-turtle",
      palette: ["marsh-otter.p", "marsh-otter.s", "marsh-otter.a"],
    };
    expect(validateGenome(old)).toEqual([]); // still valid (rule 1)
    expect(familyFault(old)).not.toBeNull();
    const r = resolveGenome(old, atlas);
    expect(familyFault(r.genome)).toBeNull();
    expect(creatureFaults(r.genome, r.render, atlas)).toEqual([]);
    expect(familyOf(r.genome.head)).toBe("scale");
  });
});

describe("gate checks on the 48 px sprite", () => {
  const wild = Array.from({ length: 300 }, (_, i) =>
    resolveGenome(randomGenome(`coh:${i}`), atlas),
  );

  it("draws 300 wild creatures as one animal each: families, stances, no seams", () => {
    const head = PART_SLOTS.indexOf("head");
    const tail = PART_SLOTS.indexOf("tail");
    for (const r of wild) {
      const g = r.genome;
      expect(familyFault(g), JSON.stringify(g)).toBeNull();
      for (const slot of ["frontLimbs", "backLimbs"] as const) {
        const id = g[slot];
        if (id) expect(LIMB_STANCE[id], `${g.body} ${slot}`).toBe(LIMB_STANCE[g.body]);
      }
      const foreignHead = g.head !== g.body;
      const foreignTail = g.tail !== null && g.tail !== g.body;
      if (foreignHead) expect(seamRun(r.render, head)).toBeLessThan(SEAM_MIN_ROWS);
      if (foreignTail) expect(seamRun(r.render, tail)).toBeLessThan(SEAM_MIN_ROWS);
      expect(creatureFaults(g, r.render, atlas)).toEqual([]);
    }
  });

  it.skip("finds the slit between a foreign head and the body and repairs it", () => {
    // A chameleon's head on a tree frog: the head meets the body only at its
    // chin, with an outlined slit above (the owner's "vertical black bar").
    const g: CreatureGenome = {
      ...founderGenome("ruby-treefrog"),
      head: "leaf-chameleon",
      crest: "leaf-chameleon",
      tail: "leaf-chameleon",
      morph: {
        posture: "standard",
        shape: { neck: -2, tail: 0, legs: -1, girth: -1, crest: 0 },
        extra: null,
        extraSize: 0,
      },
    };
    const raw = render(g);
    expect(seamRun(raw, PART_SLOTS.indexOf("head"))).toBeGreaterThanOrEqual(SEAM_MIN_ROWS);
    expect(creatureFaults(g, raw, atlas).map((f) => f.kind)).toContain("seam");
    const fixed = resolveGenome(g, atlas);
    expect(creatureFaults(fixed.genome, fixed.render, atlas)).toEqual([]);
  });

  it("leaves founders alone: no seam, split or size fault on any base", () => {
    for (const base of CREATURE_PARTS.bases) {
      const g = founderGenome(base.id);
      expect(creatureFaults(g, render(g), atlas), base.id).toEqual([]);
    }
  });

  it("never lets a stored lagoon ray without its tail draw as a speck", () => {
    const g: CreatureGenome = { ...founderGenome("lagoon-ray"), tail: null };
    expect(creatureFaults(g, render(g), atlas).map((f) => f.kind)).toContain("missing");
    const r = resolveGenome(g, atlas);
    expect(r.genome.tail).toBe("lagoon-ray");
  });
});
