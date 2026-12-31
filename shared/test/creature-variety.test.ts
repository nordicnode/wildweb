import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREATURE_PARTS } from "../src/creature-parts";
import {
  type CreatureGenome,
  type CreatureRender,
  checkSlot,
  compatibleParts,
  creatureFaults,
  EXTRA_SHAPE_GENES,
  familyOf,
  founderGenome,
  genomeToRecipe,
  isKin,
  isNearDuplicate,
  LIMB_STANCE,
  loneMarks,
  MARK_SLOT_INDEX,
  PART_SLOTS,
  type RgbaImage,
  randomGenome,
  renderCreature,
  resolveGenome,
  SHINY_HALO,
  spikeTip,
  spriteHash,
  validateGenome,
} from "../src/index";
import { decodePng } from "./helpers/png";

// Variety within families (ADR-0048): length, span and curl genes, kin fit,
// and variant marks (the Titanborn crown) that stay attached to the creature.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const atlas: RgbaImage = decodePng(path.join(ROOT, "extension/public", CREATURE_PARTS.atlas.src));
const render = (g: CreatureGenome) => renderCreature(genomeToRecipe(g), atlas);
const HEAD = PART_SLOTS.indexOf("head");

const FEW_PART_BODIES = [
  "echo-bat",
  "glowmoth",
  "seal-pup",
  "mossback-turtle",
  "geode-tortoise",
  "pebble-golem",
  "lagoon-ray",
  "tide-turtle",
];

const withShape = (id: string, gene: string, v: number): CreatureGenome => {
  const g = founderGenome(id);
  g.morph = {
    posture: "standard",
    shape: { neck: 0, tail: 0, legs: 0, girth: 0, crest: 0, [gene]: v },
    extra: null,
    extraSize: 0,
  };
  return g;
};

const mask = (r: CreatureRender) => Array.from(r.codes, (c) => (c >= 0 ? 1 : 0)).join("");

describe("shape genes (ADR-0048)", () => {
  it("are optional: a stored morph without them validates and draws as before", () => {
    const g = withShape("marsh-otter", "neck", 1);
    const explicit = withShape("marsh-otter", "neck", 1);
    explicit.morph = {
      ...(explicit.morph as NonNullable<CreatureGenome["morph"]>),
      shape: { neck: 1, tail: 0, legs: 0, girth: 0, crest: 0, length: 0, span: 0, curl: 0 },
    };
    expect(validateGenome(g)).toEqual([]);
    expect(mask(render(g))).toBe(mask(render(explicit)));
  });

  it("rejects out-of-range new genes", () => {
    const g = withShape("marsh-otter", "length", 3);
    expect(validateGenome(g)).toContain("shape length out of range");
  });

  it("change the silhouette of the few-part bodies, and every step passes the gate", () => {
    for (const id of FEW_PART_BODIES) {
      const plain = mask(render(founderGenome(id)));
      let changed = 0;
      for (const gene of EXTRA_SHAPE_GENES) {
        for (const v of [-2, -1, 1, 2]) {
          const g = withShape(id, gene, v);
          if (mask(render(g)) !== plain) changed++;
          const r = resolveGenome(g, atlas);
          expect(creatureFaults(r.genome, r.render, atlas), `${id} ${gene} ${v}`).toEqual([]);
        }
      }
      expect(changed, id).toBeGreaterThanOrEqual(4);
    }
  });

  it("wild creatures carry all three", () => {
    for (let i = 0; i < 50; i++) {
      const g = randomGenome(`variety:${i}`);
      for (const gene of EXTRA_SHAPE_GENES) {
        expect(g.morph?.shape[gene], gene).toBeTypeOf("number");
      }
    }
  });
});

describe("kin fit (ADR-0048)", () => {
  it("only widens the size ratios for the body's own family and stance", () => {
    for (const body of CREATURE_PARTS.bases) {
      for (const slot of ["head", "frontLimbs", "backLimbs", "tail"] as const) {
        for (const donor of compatibleParts(body.id, slot)) {
          if (donor === body.id) continue;
          expect(familyOf(donor), `${donor} ${slot} on ${body.id}`).toBe(familyOf(body.id));
          if (slot !== "tail" || LIMB_STANCE[body.id] !== undefined) {
            expect(isKin(body.id, donor), `${donor} ${slot} on ${body.id}`).toBe(true);
          }
        }
      }
    }
  });

  it("never donates the hedgehog's head", () => {
    for (const body of CREATURE_PARTS.bases) {
      if (body.id === "thistle-hedgehog") continue;
      expect(checkSlot(body.id, "head", "thistle-hedgehog").ok).toBe(false);
    }
  });
});

describe("few-part bodies stay varied (ADR-0048)", () => {
  it("has under 2% near-duplicates among 120 wild creatures of each few-part body", () => {
    for (const id of FEW_PART_BODIES) {
      const biome = CREATURE_PARTS.bases.find((b) => b.id === id)?.biome;
      const hashes = Array.from({ length: 120 }, (_, i) =>
        spriteHash(
          resolveGenome(
            randomGenome(`few:${id}:${i}`, {
              ...(biome ? { biome } : {}),
              bodyWeight: (b) => (b.id === id ? 1 : 0),
            }),
            atlas,
          ).render,
        ),
      );
      let pairs = 0;
      let dup = 0;
      for (let a = 0; a < hashes.length; a++) {
        for (let b = a + 1; b < hashes.length; b++) {
          pairs++;
          if (isNearDuplicate(hashes[a] as never, hashes[b] as never)) dup++;
        }
      }
      // Same body, so far more alike than the whole population.
      expect(dup / pairs, id).toBeLessThan(0.02);
    }
  }, 60_000);
});

describe("variant marks stay attached (ADR-0048)", () => {
  const titan = (g: CreatureGenome): CreatureGenome => ({ ...g, variants: ["titanborn"] });

  it("seats the Titanborn crown on the head on every founder that has room for it", () => {
    let crowns = 0;
    for (const base of CREATURE_PARTS.bases) {
      const r = render(titan(founderGenome(base.id)));
      expect(loneMarks(r), base.id).toBe(0);
      const crown: number[] = [];
      for (let i = 0; i < 48 * 48; i++) if (r.slots[i] === MARK_SLOT_INDEX) crown.push(i);
      if (crown.length === 0) continue;
      crowns++;
      // Its band rests on the head: at least three crown pixels sit right on head pixels.
      const onHead = crown.filter((i) => r.slots[i + 48] === HEAD).length;
      expect(onHead, base.id).toBeGreaterThanOrEqual(3);
      // And it is low: rim, two point rows and the two band rows that replace
      // the head's top rows, so at most five rows above what is left of the head.
      let headTop = 48;
      for (let i = 0; i < 48 * 48; i++)
        if (r.slots[i] === HEAD) headTop = Math.min(headTop, Math.floor(i / 48));
      const crownTop = Math.min(...crown.map((i) => Math.floor(i / 48)));
      expect(headTop - crownTop, base.id).toBeLessThanOrEqual(5);
    }
    expect(crowns).toBeGreaterThan(30);
  });

  it("never draws a crown, shard or sprout floating on 400 wild creatures", () => {
    for (let i = 0; i < 400; i++) {
      for (const v of ["titanborn", "frost", "verdant"]) {
        const g = randomGenome(`marks-attached:${i}`);
        g.variants = [v];
        const r = resolveGenome(g, atlas);
        expect(loneMarks(r.render), `${v} ${i}`).toBe(0);
        expect(creatureFaults(r.genome, r.render, atlas)).toEqual([]);
      }
    }
  }, 120_000);

  it("the gate catches a floating mark", () => {
    const r = render(titan(founderGenome("marsh-otter")));
    const codes = Int16Array.from(r.codes);
    const slots = Int8Array.from(r.slots);
    // A lone 2x2 gold block in the empty top-left corner.
    for (const i of [2 * 48 + 2, 2 * 48 + 3, 3 * 48 + 2, 3 * 48 + 3]) {
      codes[i] = 4 * 8 + 6;
      slots[i] = MARK_SLOT_INDEX;
    }
    const broken = { ...r, codes, slots };
    expect(loneMarks(broken)).toBe(1);
    expect(
      creatureFaults(titan(founderGenome("marsh-otter")), broken).map((f) => f.kind),
    ).toContain("mark");
  });
});

describe("Titanborn gold and shiny glints (ADR-0050)", () => {
  const FX = 4;
  const isFx = (c: number) => c >= FX * 8 && c < FX * 8 + 8;

  it("golds only the upper contour of every founder: no plates on legs, bellies or faces", () => {
    for (const base of CREATURE_PARTS.bases) {
      const r = render({ ...founderGenome(base.id), variants: ["titanborn"] });
      let gold = 0;
      for (let i = 0; i < 48 * 48; i++) {
        if (r.slots[i] === MARK_SLOT_INDEX || !isFx(r.codes[i] as number)) continue;
        gold++;
        // Above it in its column: only outline (code 0), the crown and at most one gold row.
        let above = 0;
        for (let y = Math.floor(i / 48) - 1; y >= 0; y--)
          if (
            (r.codes[y * 48 + (i % 48)] as number) > 0 &&
            r.slots[y * 48 + (i % 48)] !== MARK_SLOT_INDEX
          )
            above++;
        expect(above, `${base.id} gold pixel ${i}`).toBeLessThanOrEqual(1);
      }
      // Winged bodies (bats, moths) show gold only where the head and body reach the top.
      expect(gold, base.id).toBeGreaterThanOrEqual(3);
    }
  });

  it("never draws a shiny glint pixel off the creature", () => {
    let glints = 0;
    for (let n = 0; n < 200; n++) {
      const g = { ...randomGenome(`shiny-attached:${n}`), shiny: true };
      const r = render(g);
      if ((r.puddle ?? 0) > 0) continue;
      glints += r.frame;
      for (let i = 0; i < 48 * 48; i++) {
        if ((r.pixels[i * 4 + 3] as number) === 0) continue;
        if ((r.codes[i] as number) >= 0) continue;
        // Off the creature only the soft halo (ADR-0060), never a glint.
        expect([...r.pixels.slice(i * 4, i * 4 + 3)], `shiny ${n} pixel ${i}`).toEqual([
          ...SHINY_HALO.slice(0, 3),
        ]);
        expect(r.pixels[i * 4 + 3] as number).toBeLessThanOrEqual(SHINY_HALO[3]);
      }
    }
    expect(glints).toBeGreaterThan(200);
  });
});

describe("Titanborn: one crown, soft gold on pale coats (ADR-0051)", () => {
  const FX = 4;
  const isFx = (c: number) => c >= FX * 8 && c < FX * 8 + 8;
  const titanOf = (g: CreatureGenome) => render({ ...g, variants: ["titanborn"] });
  /** Connected groups (4-neighbour) of added mark pixels: the crown is the only one. */
  const markGroups = (r: CreatureRender) => {
    const seen = new Uint8Array(48 * 48);
    let groups = 0;
    for (let i = 0; i < 48 * 48; i++) {
      if (seen[i] || r.slots[i] !== MARK_SLOT_INDEX) continue;
      groups++;
      const stack = [i];
      seen[i] = 1;
      while (stack.length) {
        const j = stack.pop() as number;
        const x = j % 48;
        for (const k of [j - 48, j + 48, x > 0 ? j - 1 : -1, x < 47 ? j + 1 : -1]) {
          if (k < 0 || k >= 48 * 48 || seen[k] || r.slots[k] !== MARK_SLOT_INDEX) continue;
          seen[k] = 1;
          stack.push(k);
        }
      }
    }
    return groups;
  };

  it("draws at most one crown on every founder and on 300 wild creatures", () => {
    const genomes = [
      ...CREATURE_PARTS.bases.map((b) => founderGenome(b.id)),
      ...Array.from({ length: 300 }, (_, i) => randomGenome(`one-crown:${i}`)),
    ];
    for (const g of genomes) {
      expect(markGroups(titanOf(g)), g.body).toBeLessThanOrEqual(1);
    }
  });

  it("leaves spike tips on the back in their coat, so a jagged shell never reads as crown points", () => {
    let tips = 0;
    for (const id of ["mossback-turtle", "geode-tortoise", "tide-turtle", "spiny-urchin"]) {
      if (!CREATURE_PARTS.bases.some((b) => b.id === id)) continue;
      const r = titanOf(founderGenome(id));
      const tops = Array.from({ length: 48 }, (_, x) => {
        for (let y = 0; y < 48; y++) if ((r.codes[y * 48 + x] as number) >= 0) return y;
        return -1;
      });
      for (let x = 0; x < 48; x++) {
        const t = tops[x] as number;
        if (t < 0 || r.slots[t * 48 + x] === HEAD || r.slots[t * 48 + x] === MARK_SLOT_INDEX)
          continue;
        if (!spikeTip(tops, x)) continue;
        tips++;
        // The pixel under the tip's outline is coat, not gold.
        expect(isFx(r.codes[(t + 1) * 48 + x] as number), `${id} tip ${x}`).toBe(false);
      }
    }
    // The mossback's scutes alone give several tips.
    expect(tips).toBeGreaterThan(2);
  });

  it("finds spike tips: one or two columns standing above both neighbours", () => {
    expect(spikeTip([5, 3, 5], 1)).toBe(true);
    expect(spikeTip([5, 3, 3, 5], 1)).toBe(true);
    expect(spikeTip([5, 3, 3, 3, 5], 2)).toBe(false);
    expect(spikeTip([5, 3, 2, 3, 5], 1)).toBe(false);
    expect(spikeTip([-1, 4, -1], 1)).toBe(true);
  });

  it("keeps the brightest gold for the crown on coloured coats, and a single soft row on pale ones", () => {
    let pale = 0;
    for (const base of CREATURE_PARTS.bases) {
      const g = { ...founderGenome(base.id), variants: ["titanborn"] };
      const recipe = genomeToRecipe(g);
      const r = renderCreature(recipe, atlas);
      for (let x = 0; x < 48; x++) {
        // The rim in this column: gold pixels under the top, outside the crown.
        const rim: number[] = [];
        for (let y = 0; y < 48; y++) {
          const i = y * 48 + x;
          if (r.slots[i] === MARK_SLOT_INDEX) continue;
          if (isFx(r.codes[i] as number)) rim.push(r.codes[i] as number);
          else if ((r.codes[i] as number) > 0 && rim.length > 0) break;
        }
        if (rim.length === 0) continue;
        if (rim.includes(FX * 8 + 7)) {
          // fx 7 outside the crown only as the single soft row on a pale coat.
          expect(rim.length, `${base.id} column ${x}`).toBe(1);
          pale++;
        }
        expect(rim.length, `${base.id} column ${x}`).toBeLessThanOrEqual(2);
      }
    }
    // The snow hare, the frost deer and other pale founders take the soft row.
    expect(pale).toBeGreaterThan(10);
  });
});
