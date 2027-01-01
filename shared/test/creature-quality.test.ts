import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREATURE_PARTS } from "../src/creature-parts";
import { CREATURE_VARIANTS, normalizeVariants } from "../src/creature-variants";
import {
  CREST_MAX_OFF_HEAD,
  type CreatureGenome,
  type CreatureRender,
  checkLimbPair,
  colourDistance,
  compatibleParts,
  creatureFaults,
  crestOffHead,
  foreignSlots,
  founderGenome,
  founderRenders,
  GENOME_SLOTS,
  GROUND_ROW,
  genomeToRecipe,
  headOnTop,
  isNearDuplicate,
  isPurebred,
  isUprightBody,
  MARK_SLOT_INDEX,
  MAX_BASE_SIMILARITY,
  PART_SLOTS,
  QUALITY_THRESHOLDS,
  qualityScore,
  type RgbaImage,
  randomGenome,
  renderCreature,
  repairGenome,
  resolveGenome,
  SHELL_BODIES,
  SHELL_HEAD_MAX_ON_TOP,
  shapeDistance,
  silhouetteIoU,
  spriteHash,
} from "../src/index";
import { decodePng } from "./helpers/png";

// The composer's quality gate (ADR-0039), run over every pairwise part
// combination, 10,000 random wild genomes and every variant: zero broken
// creatures, a low repair rate, quality above the thresholds, and enough
// variety that distinct genomes look distinct.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const atlas: RgbaImage = decodePng(path.join(ROOT, "extension/public", CREATURE_PARTS.atlas.src));

const render = (g: CreatureGenome) => renderCreature(genomeToRecipe(g), atlas);
const describeFaults = (g: CreatureGenome, r: CreatureRender) =>
  creatureFaults(g, r, atlas).map((f) => `${f.kind}:${f.slot}`);

describe("composer quality gate: exhaustive pairs", () => {
  it("draws every allowed head x body and body x crest/wings/tail/limb pair cleanly", () => {
    const failures: string[] = [];
    let tried = 0;
    for (const body of CREATURE_PARTS.bases) {
      for (const slot of GENOME_SLOTS) {
        for (const donor of compatibleParts(body.id, slot)) {
          const g = founderGenome(body.id);
          (g as Record<string, unknown>)[slot] = donor;
          if (slot === "head") repairGenome(g);
          if (slot === "frontLimbs" && !checkLimbPair(donor, g.backLimbs).ok) g.backLimbs = donor;
          if (slot === "backLimbs" && !checkLimbPair(g.frontLimbs, donor).ok) g.frontLimbs = donor;
          tried++;
          const faults = describeFaults(g, render(g));
          if (faults.length > 0) failures.push(`${body.id} ${slot}=${donor}: ${faults.join(",")}`);
        }
      }
    }
    // ADR-0047: animal families refuse most cross-family pairs (2,000+ before).
    expect(tried).toBeGreaterThan(400);
    expect(failures).toEqual([]);
  }, 60_000);

  it("never lets a seahorse's morph break its S (no raised head, shortened curl or squashed trunk)", () => {
    const g = founderGenome("coral-seahorse");
    const mask = (x: CreatureGenome) =>
      Array.from(render(x).codes, (c) => (c >= 0 ? 1 : 0)).join("");
    const plain = mask(g);
    for (const shape of [
      { neck: 0, tail: -2, legs: 0, girth: 0, crest: 0 },
      { neck: 0, tail: 0, legs: 0, girth: -2, crest: 0 },
    ]) {
      expect(mask({ ...g, morph: { posture: "standard", shape, extra: null, extraSize: 0 } })).toBe(
        plain,
      );
    }
    expect(
      compatibleParts("coral-seahorse", "tail").filter((id) => id !== "coral-seahorse"),
    ).toEqual([]);
    // ADR-0042: on an upright body the neck gene shapes the snout instead. The
    // head never rises (same height), the snout grows or shrinks (width), and
    // the sprite stays clean.
    const at = (neck: number) => {
      const x: CreatureGenome = {
        ...g,
        morph: {
          posture: "standard",
          shape: { neck, tail: 0, legs: 0, girth: 0, crest: 0 },
          extra: null,
          extraSize: 0,
        },
      };
      const r = render(x);
      expect(describeFaults(x, r)).toEqual([]);
      return { w: r.bounds[2] - r.bounds[0], h: r.bounds[3] - r.bounds[1] };
    };
    const [short, base, long] = [at(-2), at(0), at(2)];
    expect(long.h).toBe(base.h);
    expect(short.h).toBe(base.h);
    expect(long.w).toBeGreaterThan(base.w);
    expect(short.w).toBeLessThan(base.w);
  });

  it("stretches every founder's neck without a hair-thin stalk or a floating head", () => {
    for (const base of CREATURE_PARTS.bases) {
      for (const neck of [1, 2]) {
        const g: CreatureGenome = {
          ...founderGenome(base.id),
          morph: {
            posture: "standard",
            shape: { neck, tail: 0, legs: 0, girth: 0, crest: 0 },
            extra: null,
            extraSize: 0,
          },
        };
        const faults = describeFaults(g, render(g)).filter((f) => /^(island|head|neck):/.test(f));
        expect(faults, `${base.id} neck +${neck}`).toEqual([]);
      }
    }
  });

  it("draws every founder cleanly, with its feet on the ground line", () => {
    for (const base of CREATURE_PARTS.bases) {
      const g = founderGenome(base.id);
      const r = render(g);
      expect(describeFaults(g, r), base.id).toEqual([]);
      if (base.parts.frontLimbs || base.parts.backLimbs) expect(r.legged, base.id).toBe(true);
    }
  });
});

describe("composer quality gate: 10,000 random wild genomes", () => {
  const N = 10_000;
  const results = Array.from({ length: N }, (_, i) => {
    const genome = randomGenome(`qa:${i}`);
    return { input: genome, ...resolveGenome(genome, atlas) };
  });

  it("never outputs a broken creature: no islands, detached parts, missing feet or stacked parts", () => {
    const broken = results
      .map((r) => ({ id: r.input.body, faults: describeFaults(r.genome, r.render) }))
      .filter((r) => r.faults.length > 0);
    expect(broken).toEqual([]);
    for (const { render: r } of results.slice(0, 2000)) {
      const [x0, y0, x1, y1] = r.bounds;
      // Fits the 48 px frame with a margin, nothing below the ground line.
      expect(x0).toBeGreaterThanOrEqual(1);
      expect(y0).toBeGreaterThanOrEqual(1);
      expect(x1).toBeLessThanOrEqual(46);
      expect(y1).toBeLessThanOrEqual(r.ground);
    }
  }, 30_000);

  it("stands every creature on one ground line: the lowest pixel is always row 45", () => {
    const off = results.filter(
      (r) => r.render.bounds[3] !== GROUND_ROW || r.render.ground !== GROUND_ROW,
    );
    expect(off.length).toBe(0);
  });

  it("attaches heads at the front of shells, never perched on top", () => {
    let shells = 0;
    for (const r of results) {
      const body = r.render.layout.parts.find((p) => p.slot === "body");
      const head = r.render.layout.parts.find((p) => p.slot === "head");
      if (!body || !head || !SHELL_BODIES.has(body.base)) continue;
      shells++;
      if (head.base !== body.base) {
        expect(headOnTop(head, body), `${body.base} <- ${head.base}`).toBeLessThanOrEqual(
          SHELL_HEAD_MAX_ON_TOP,
        );
      }
    }
    expect(shells).toBeGreaterThan(100);
  });

  it("keeps the seahorse's S: own tail, and crests sit on the head they belong to", () => {
    for (const r of results) {
      if (isUprightBody(r.genome.body)) expect(r.genome.tail).toBe(r.genome.body);
      const head = r.render.layout.parts.find((p) => p.slot === "head");
      const crest = r.render.layout.parts.find((p) => p.slot === "crest");
      if (head && crest && crest.base !== head.base) {
        expect(crestOffHead(crest, head), `${head.base} wears ${crest.base}`).toBeLessThanOrEqual(
          CREST_MAX_OFF_HEAD,
        );
      }
    }
  });

  it("repairs rarely: under 10% of genomes need a part or shape swapped, under 0.5% fall back to founder parts", () => {
    const repaired = results.filter((r) => r.repairs.length > 0).length;
    const founder = results.filter((r) => r.repairs.includes("founder parts")).length;
    // ADR-0047's seam and size checks soften a lifted neck or a stretched tail
    // more often than the older checks did (about 8%, 2-3% before).
    expect(repaired / N).toBeLessThan(0.1);
    expect(founder / N).toBeLessThan(0.005);
  });

  it("scores above the quality thresholds (coherence, overlap, harmony)", () => {
    for (const r of results) {
      const q = qualityScore(r.genome, r.render);
      expect(q.coherence).toBeGreaterThanOrEqual(QUALITY_THRESHOLDS.coherence);
      expect(q.overlap).toBeLessThanOrEqual(QUALITY_THRESHOLDS.overlap);
      expect(q.harmony).toBeGreaterThanOrEqual(QUALITY_THRESHOLDS.harmony);
      expect(q.total).toBeGreaterThanOrEqual(QUALITY_THRESHOLDS.total);
    }
  });

  it("mixes parts: non-purebred wild creatures take most slots from other bases", () => {
    // Bodies that take no foreign part at all (the seahorse keeps its own S)
    // are always purebred; every other body is purebred by choice (4%), or
    // because a slot with one or two foreign options kept its own part
    // (ADR-0047, about 15% together).
    const mixable = results.filter((r) =>
      GENOME_SLOTS.some((s) => compatibleParts(r.input.body, s).some((id) => id !== r.input.body)),
    );
    const pure = mixable.filter((r) => isPurebred(r.input)).length;
    expect(pure / mixable.length).toBeLessThan(0.2);
    const foreign = results
      .filter((r) => !isPurebred(r.input))
      .map(
        (r) =>
          GENOME_SLOTS.filter((s) => r.input[s] !== null && r.input[s] !== r.input.body).length,
      );
    const avg = foreign.reduce((a, b) => a + b, 0) / foreign.length;
    expect(avg).toBeGreaterThan(1.8); // ADR-0047: about 2.0 (2.9 before)
  });
});

describe("variety", () => {
  const N = 2000;
  const sample = Array.from({ length: N }, (_, i) => {
    const r = resolveGenome(randomGenome(`uniq:${i}`), atlas);
    return { genome: r.genome, render: r.render, hash: spriteHash(r.render) };
  });

  it("has at most 1% near-duplicates (silhouette and colour) across 2,000 wild creatures", () => {
    const dup = new Set<number>();
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const a = sample[i]?.hash;
        const b = sample[j]?.hash;
        if (a && b && isNearDuplicate(a, b)) {
          dup.add(i);
          dup.add(j);
        }
      }
    }
    // ADR-0047's one-animal rules left few-option bodies (moths, turtles,
    // golems, bats) less varied (1.85%); ADR-0048's length/span/curl genes,
    // kin fit and wider coats bring it to about 0.6%.
    expect(dup.size / N).toBeLessThanOrEqual(0.01);
  }, 60_000);

  it("never looks like a plain recolour of a base unless it keeps most of its own parts", () => {
    const founders = founderRenders(atlas);
    const offenders: string[] = [];
    for (const s of sample) {
      if (isPurebred(s.genome) || foreignSlots(s.genome) < 3) continue;
      for (const [id, f] of founders) {
        const iou = silhouetteIoU(s.render, f);
        if (iou > MAX_BASE_SIMILARITY) offenders.push(`${s.genome.body} ~ ${id} ${iou.toFixed(3)}`);
      }
    }
    expect(offenders).toEqual([]);
  }, 60_000);

  it("tells two different sprites apart and one sprite from itself", () => {
    const a = sample[0]?.hash;
    const b = sample[1]?.hash;
    if (!a || !b) throw new Error("no sample");
    expect(shapeDistance(a, a)).toBe(0);
    expect(colourDistance(a, a)).toBe(0);
    expect(isNearDuplicate(a, a)).toBe(true);
    expect(isNearDuplicate(a, b)).toBe(false);
  });
});

describe("variants pass the same gate", () => {
  const models = Array.from({ length: 120 }, (_, i) => randomGenome(`variant-model:${i}`));

  it("draws every variant on 120 creatures with zero faults", () => {
    const broken: string[] = [];
    for (const v of CREATURE_VARIANTS) {
      if (v.id === "chimera") continue; // a genome change, covered by the random run
      for (const m of models) {
        const g: CreatureGenome =
          v.id === "shiny" ? { ...m, shiny: true } : { ...m, variants: normalizeVariants([v.id]) };
        const r = resolveGenome(g, atlas);
        const faults = describeFaults(r.genome, r.render);
        if (faults.length > 0) broken.push(`${v.id} on ${m.body}: ${faults.join(",")}`);
      }
    }
    expect(broken).toEqual([]);
  }, 60_000);

  it("only recolours: overlays never add or remove silhouette pixels (size variants aside)", () => {
    for (const v of CREATURE_VARIANTS) {
      if (v.show.scale !== undefined || v.show.chimera) continue;
      for (const model of models.slice(0, 20)) {
        // Compare against the model without its own variants: a wild model
        // may carry Verdant or Frost, whose added pixels the next variant drops.
        const { variants: _own, ...m } = model;
        const plain = resolveGenome(m, atlas);
        const g: CreatureGenome =
          v.id === "shiny"
            ? { ...plain.genome, shiny: true }
            : { ...plain.genome, variants: [v.id] };
        const shown = render(g);
        const mask = (r: CreatureRender) => Array.from(r.codes, (c) => (c >= 0 ? 1 : 0)).join("");
        if (v.show.overlay === "snowcap" || v.show.overlay === "moss") {
          // Frost crystals and Verdant sprouts (ADR-0045) add a few marked
          // pixels above the back; every plain pixel stays.
          for (let i = 0; i < 48 * 48; i++) {
            const was = (plain.render.codes[i] as number) >= 0;
            const now = (shown.codes[i] as number) >= 0;
            if (was) expect(now, `${v.id} on ${m.body}`).toBe(true);
            else if (now) expect(shown.slots[i], `${v.id} on ${m.body}`).toBe(MARK_SLOT_INDEX);
          }
          continue;
        }
        expect(mask(shown), `${v.id} on ${m.body}`).toBe(mask(plain.render));
      }
    }
  }, 60_000);

  it("draws size variants at their own scale, clearly: giants 1.25x+ the area, tiny half or less", () => {
    const area = (r: CreatureRender) => Array.from(r.codes).filter((c) => c >= 0).length;
    const height = (r: CreatureRender) => r.bounds[3] - r.bounds[1] + 1;
    const ratios = { giant: [] as number[], tiny: [] as number[] };
    for (const model of models) {
      // A wild model may itself be a Giant or Titanborn: compare plain sizes.
      const { variants: _own, ...m } = model;
      const plain = resolveGenome(m, atlas);
      const giant = render({ ...plain.genome, variants: ["giant"] });
      const tiny = render({ ...plain.genome, variants: ["tiny"] });
      ratios.giant.push(area(giant) / area(plain.render));
      ratios.tiny.push(area(tiny) / area(plain.render));
      // Every size still stands on the one ground line.
      expect(giant.bounds[3]).toBe(GROUND_ROW);
      expect(tiny.bounds[3]).toBe(GROUND_ROW);
      // No ordinary creature fills the frame the way a giant can.
      expect(height(plain.render)).toBeLessThanOrEqual(38);
      expect(plain.render.bounds[2] - plain.render.bounds[0] + 1).toBeLessThanOrEqual(40);
    }
    const median = (xs: number[]) =>
      [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number;
    expect(Math.min(...ratios.giant)).toBeGreaterThanOrEqual(1.25);
    expect(median(ratios.giant)).toBeGreaterThanOrEqual(1.35);
    expect(Math.max(...ratios.tiny)).toBeLessThanOrEqual(0.5);
  });

  it("makes Striped and Charged clearly visible: bold markings on a good share of the coat", () => {
    const coat = new Set([PART_SLOTS.indexOf("body"), PART_SLOTS.indexOf("tail")]);
    for (const id of ["striped", "charged"]) {
      const shares: number[] = [];
      for (const m of models.slice(0, 40)) {
        const plain = resolveGenome(m, atlas);
        const shown = render({ ...plain.genome, variants: [id] });
        let n = 0;
        let changed = 0;
        for (let i = 0; i < 48 * 48; i++) {
          if (!coat.has(plain.render.slots[i] as number) || (plain.render.codes[i] as number) <= 0)
            continue;
          n++;
          const d = [0, 1, 2].reduce(
            (a, k) =>
              a +
              Math.abs(
                (shown.pixels[i * 4 + k] as number) - (plain.render.pixels[i * 4 + k] as number),
              ),
            0,
          );
          if (d >= 90) changed++; // a strong change, not a tint
        }
        if (n > 0) shares.push(changed / n);
      }
      const mean = shares.reduce((a, b) => a + b, 0) / shares.length;
      expect(mean, id).toBeGreaterThanOrEqual(id === "striped" ? 0.2 : 0.08);
      expect(
        shares.filter((x) => x < 0.03).length,
        `${id}: creatures with barely any marking`,
      ).toBeLessThanOrEqual(2);
    }
  });

  it("gives shiny creatures glints set into the coat, never detached (ADR-0050)", () => {
    let framed = 0;
    for (const m of models.slice(0, 30)) {
      const r = render({ ...m, shiny: true });
      if (r.frame > 0) framed++;
      expect(r.specks.kept).toEqual([]);
    }
    expect(framed).toBeGreaterThan(20);
  });
});
