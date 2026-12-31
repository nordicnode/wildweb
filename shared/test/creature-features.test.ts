import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREATURE_PARTS } from "../src/creature-parts";
import {
  addChimeraPart,
  breed,
  breedClutch,
  CLUTCH_MIN_DISTANCE,
  type CreatureGenome,
  type CreatureRender,
  creatureFaults,
  creatureRng,
  ENABLED_FEATURE_KINDS,
  EXTRA_SLOT_INDEX,
  FEATURE_KINDS,
  FEATURE_RULES,
  FEATURE_SLOT_INDEX,
  FEATURE_SLOTS,
  type FeatureKind,
  featureAllowed,
  featureEnabled,
  founderGenome,
  GROUND_ROW,
  genomeKey,
  genomePalette,
  genomeSpace,
  genomeToRecipe,
  isCreatureGenome,
  isNearDuplicate,
  MARK_SLOT_INDEX,
  MAX_WILD_FEATURES,
  PART_SLOTS,
  type RgbaImage,
  randomGenome,
  renderCreature,
  resolveGenome,
  rgbToOklch,
  setFeature,
  siblingDistance,
  spriteHash,
  validateGenome,
} from "../src/index";
import { decodePng } from "./helpers/png";

// ADR-0045: more creature parts (code-drawn features on fixed anchors), and
// the review fixes folded into it: readable Chimeras, bolder variant marks,
// water under aquatic creatures, a lifted rim on dark coats, varied clutches.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const atlas: RgbaImage = decodePng(path.join(ROOT, "extension/public", CREATURE_PARTS.atlas.src));
const render = (g: CreatureGenome) => renderCreature(genomeToRecipe(g), atlas);
/** Draws every feature kind, switched on or not (ADR-0046 keeps the art behind a flag). */
const renderAll = (g: CreatureGenome) =>
  renderCreature(genomeToRecipe(g, { features: "all" }), atlas);
const shown = (g: CreatureGenome) => resolveGenome(g, atlas);
const FX = 4;
const channel = (c: number) => (c >= 0 && c < 100 ? Math.floor(c / 8) : -1);
const count = (_r: CreatureRender | null, pick: (i: number) => boolean) => {
  let n = 0;
  for (let i = 0; i < 48 * 48; i++) if (pick(i)) n++;
  return n;
};
const slotPixels = (r: CreatureRender, slot: number) =>
  count(r, (i) => r.slots[i] === slot && (r.codes[i] as number) >= 0);
const box = (r: CreatureRender, slots: ReadonlySet<number>) => {
  let x0 = 48;
  let y0 = 48;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < 48 * 48; i++) {
    if ((r.codes[i] as number) < 0 || !slots.has(r.slots[i] as number)) continue;
    const x = i % 48;
    const y = Math.floor(i / 48);
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { x0, y0, x1, y1 };
};
const HEAD = PART_SLOTS.indexOf("head");
const BODY = PART_SLOTS.indexOf("body");
const TAIL = PART_SLOTS.indexOf("tail");

/** A founder (crest or wings cleared when the anchor needs it) wearing one feature, or null. */
function wearing(base: string, kind: FeatureKind, size = 1): CreatureGenome | null {
  const g = founderGenome(base);
  const slot = FEATURE_RULES[kind].slot;
  if (slot === "top") g.crest = null;
  if (slot === "back") g.wings = null;
  if (!featureAllowed(g, kind)) return null;
  setFeature(g, slot, { kind, size });
  return validateGenome(g).length === 0 ? g : null;
}

const BASES = CREATURE_PARTS.bases.map((b) => b.id);

describe("features: new part kinds on fixed anchors", () => {
  it("has horns, ears, fins, frills, antlers, tusks, whiskers, tail tips, back plates and code tails", () => {
    for (const prefix of [
      "horns",
      "ears",
      "fin",
      "frill",
      "antlers",
      "tusks",
      "whiskers",
      "tip",
      "plates",
      "tail",
    ]) {
      expect(
        FEATURE_KINDS.some((k) => k.startsWith(prefix)),
        prefix,
      ).toBe(true);
    }
    expect(FEATURE_KINDS.length).toBeGreaterThanOrEqual(25);
  });

  it("draws every kind at every size on suitable founders: attached, on its anchor, no faults", () => {
    for (const kind of FEATURE_KINDS) {
      const slot = FEATURE_RULES[kind].slot;
      const index = FEATURE_SLOT_INDEX[slot];
      let drawn = 0;
      for (const base of BASES) {
        for (const size of [0, 1, 2]) {
          const g = wearing(base, kind, size);
          if (!g) continue;
          const r = renderAll(g);
          const px = slotPixels(r, index);
          if (px === 0) continue;
          drawn++;
          // Never below the ground line, always inside the frame.
          expect(r.bounds[3], `${kind} on ${base}`).toBe(GROUND_ROW);
          const f = box(r, new Set([index]));
          expect(f.y1, `${kind} on ${base}`).toBeLessThanOrEqual(GROUND_ROW);
          // On its anchor.
          const head = box(r, new Set([HEAD]));
          const body = box(r, new Set([BODY]));
          if (slot === "top") expect(f.y0, `${kind} on ${base}`).toBeLessThan(head.y0 + 2);
          if (slot === "face")
            expect(f.x1, `${kind} on ${base}`).toBeGreaterThan((head.x0 + head.x1) / 2);
          if (slot === "back")
            expect(f.y0, `${kind} on ${base}`).toBeLessThan((body.y0 + body.y1) / 2);
          if (slot === "tail") {
            expect(f.x0, `${kind} on ${base}`).toBeLessThan((body.x0 + body.x1) / 2);
          }
          if (slot === "tip") {
            // Grows out of the tail: some tip pixel touches a tail pixel.
            let touches = false;
            for (let i = 0; i < 48 * 48 && !touches; i++) {
              if (r.slots[i] !== index) continue;
              touches = [i - 1, i + 1, i - 48, i + 48].some((j) => r.slots[j] === TAIL);
            }
            expect(touches, `${kind} on ${base}`).toBe(true);
          }
        }
      }
      expect(drawn, kind).toBeGreaterThan(0);
    }
  }, 120_000);

  it("grows and draws only switched-on kinds (ADR-0046): none while every kind is off", () => {
    expect(ENABLED_FEATURE_KINDS.size).toBe(0);
    for (let i = 0; i < 400; i++) {
      const r = shown(randomGenome(`features:gate:${i}`));
      expect(creatureFaults(r.genome, r.render)).toEqual([]);
      for (const f of Object.values(r.genome.features ?? {})) {
        expect(featureEnabled(f.kind), f.kind).toBe(true);
      }
    }
    for (let i = 0; i < 2000; i++) {
      const g = randomGenome(`features:wild:${i}`);
      const n = Object.keys(g.features ?? {}).length;
      expect(n).toBeLessThanOrEqual(MAX_WILD_FEATURES);
      expect(n).toBe(0);
      expect(validateGenome(g), JSON.stringify(g.features)).toEqual([]);
      // Legacy appendages stay only on upright bodies (seahorses).
      if (g.morph?.extra) expect(g.body).toBe("coral-seahorse");
    }
  }, 120_000);

  it("ignores a switched-off feature in a stored genome: valid, drawn exactly as without it", () => {
    let checked = 0;
    for (const kind of FEATURE_KINDS) {
      for (const base of BASES) {
        const g = wearing(base, kind, 2);
        if (!g) continue;
        // The art is still there behind the flag.
        const index = FEATURE_SLOT_INDEX[FEATURE_RULES[kind].slot];
        if (slotPixels(renderAll(g), index) === 0) continue;
        expect(validateGenome(g)).toEqual([]);
        const plain: CreatureGenome = { ...g };
        delete plain.features;
        const a = render(g);
        const b = render(plain);
        expect(Buffer.from(a.pixels).equals(Buffer.from(b.pixels)), `${kind} on ${base}`).toBe(
          true,
        );
        checked++;
        break;
      }
    }
    expect(checked).toBe(FEATURE_KINDS.length);
  }, 120_000);

  it("keeps stored genomes valid and drawn exactly as before (features are optional)", () => {
    for (const base of BASES) {
      const g = founderGenome(base);
      expect(g.features).toBeUndefined();
      expect(isCreatureGenome(g)).toBe(true);
      expect(genomeKey(g).endsWith("|-,-,-,-,-,-,-")).toBe(true);
    }
    // A legacy appendage genome still validates and renders.
    const old: CreatureGenome = {
      ...founderGenome("highland-ibex"),
      crest: null,
      morph: {
        posture: "standard",
        shape: { neck: 0, tail: 0, legs: 0, girth: 0, crest: 0 },
        extra: "horns",
        extraSize: 1,
      },
    };
    expect(validateGenome(old)).toEqual([]);
    expect(slotPixels(render(old), EXTRA_SLOT_INDEX)).toBeGreaterThan(0);
    // A feature cannot share the anchor with the legacy appendage.
    expect(featureAllowed(old, "horns-ram")).toBe(false);
  });

  it("validates features: unknown kinds, wrong anchors, sizes and anchors already taken", () => {
    const g = founderGenome("jaguar-cub");
    expect(validateGenome({ ...g, features: { top: { kind: "horns-ram", size: 1 } } })).toEqual([]);
    expect(
      validateGenome({ ...g, features: { top: { kind: "laser" as never, size: 1 } } }),
    ).toContain("unknown feature");
    expect(
      validateGenome({ ...g, features: { back: { kind: "horns-ram", size: 1 } } }).join(),
    ).toMatch(/not a back feature/);
    expect(validateGenome({ ...g, features: { top: { kind: "horns-ram", size: 5 } } })).toContain(
      "feature size out of range",
    );
    // Jaguar's head has ears drawn in: no second pair.
    expect(
      validateGenome({ ...g, features: { top: { kind: "ears-long", size: 1 } } }).join(),
    ).toMatch(/no room/);
    // A crest on the head leaves no room for horns.
    const ibex = founderGenome("highland-ibex");
    expect(featureAllowed(ibex, "horns-bull")).toBe(false);
    expect(validateGenome({ ...g, features: [] as never })).toContain("unknown features");
  });

  it("does not pass switched-off features on in breeding, nor grow new ones", () => {
    const a = wearing("heather-pony", "horns-bull") as CreatureGenome;
    const b = wearing("jaguar-cub", "horns-bull") as CreatureGenome;
    for (let i = 0; i < 300; i++) {
      const c = breed(a, b, `feat:both:${i}`).child;
      expect(c.features).toBeUndefined();
      expect(validateGenome(c)).toEqual([]);
    }
    for (const egg of breedClutch(a, b, "feat:clutch", 4))
      expect(egg.child.features).toBeUndefined();
  });

  it("counts only switched-on features in the genome space", () => {
    const space = genomeSpace();
    expect(space.features).toBe(1);
    // About 9.7e19 since ADR-0047 narrowed the part combinations to one animal each.
    expect(space.total).toBeGreaterThan(5e19);
  });

  it("paints horns, tusks and antlers in their own ivory ramp, lighter in the light", () => {
    const g = wearing("heather-pony", "horns-ram") as CreatureGenome;
    const horn = genomePalette(g).horn as readonly (readonly number[])[];
    const l = horn.map((c) => rgbToOklch(c as [number, number, number]).l);
    for (let i = 1; i < l.length; i++) expect(l[i] as number).toBeGreaterThan(l[i - 1] as number);
    // Shadows lean violet-red, lights warm yellow: a hue-shifted ramp.
    const h0 = rgbToOklch(horn[1] as [number, number, number]).h;
    const h7 = rgbToOklch(horn[7] as [number, number, number]).h;
    expect(Math.abs(((h7 - h0 + 540) % 360) - 180)).toBeGreaterThan(40);
    const r = renderAll(g);
    expect(count(r, (i) => channel(r.codes[i] as number) === 6)).toBeGreaterThan(8);
  });
});

// Without their own wild variants (a Giant or Verdant model would skew the comparisons).
const models = Array.from({ length: 60 }, (_, i) => {
  const { variants: _own, ...g } = shown(randomGenome(`marks:${i}`)).genome;
  return g as CreatureGenome;
});
const withVariant = (g: CreatureGenome, id: string): CreatureGenome => ({
  ...g,
  mutations: [...g.mutations],
  variants: [id],
});

describe("review fixes (ADR-0045)", () => {
  it("keeps a Chimera's head and legs readable and never swaps its legs", () => {
    const legs = new Set([PART_SLOTS.indexOf("frontLimbs"), PART_SLOTS.indexOf("backLimbs")]);
    for (const [i, m] of models.entries()) {
      const g = { ...m, mutations: [...m.mutations] };
      if (!addChimeraPart(g, creatureRng(`marks:chimera:${i}`))) continue;
      expect(g.mutations.some((x) => x === "chimera-frontLimbs" || x === "chimera-backLimbs")).toBe(
        false,
      );
      const plain = render(m);
      const r = shown(g).render;
      // Relative to the body, so the fit's rescaling does not count.
      const share = (x: CreatureRender, pick: (j: number) => boolean) =>
        count(x, pick) / Math.max(1, slotPixels(x, BODY));
      const isHead = (x: CreatureRender) => (j: number) => x.slots[j] === HEAD;
      const isLeg = (x: CreatureRender) => (j: number) => legs.has(x.slots[j] as number);
      expect(share(r, isHead(r)), m.body).toBeGreaterThanOrEqual(share(plain, isHead(plain)) * 0.7);
      if (count(plain, isLeg(plain)) > 0) {
        // 0.6 (0.7 before ADR-0048): a crouched creature given a tall Chimera
        // crest is scaled down to fit, and its short legs lose a row or two.
        expect(share(r, isLeg(r)), m.body).toBeGreaterThanOrEqual(share(plain, isLeg(plain)) * 0.6);
      }
    }
  });

  it("makes Runed, Blighted and Titanborn instantly readable", () => {
    for (const m of models.slice(0, 30)) {
      const plain = render(m);
      const runed = render(withVariant(m, "runed"));
      const bright = count(runed, (i) => (runed.codes[i] as number) === FX * 8 + 7);
      // A slim serpent trunk has room for fewer glyph pixels (4 on one vine python).
      expect(bright, `runed ${m.body}`).toBeGreaterThanOrEqual(4);
      const blight = render(withVariant(m, "blighted"));
      const dark = count(blight, (i) => [FX * 8, FX * 8 + 1].includes(blight.codes[i] as number));
      const veins = count(blight, (i) =>
        [FX * 8 + 5, FX * 8 + 6].includes(blight.codes[i] as number),
      );
      expect(dark, `blight patches ${m.body}`).toBeGreaterThanOrEqual(6);
      expect(veins, `blight veins ${m.body}`).toBeGreaterThanOrEqual(3);
      const titan = render(withVariant(m, "titanborn"));
      const area = (r: CreatureRender) => count(r, (i) => (r.codes[i] as number) >= 0);
      // A tall creature meets the top of the Titanborn box first (1.096 on one axolotl).
      expect(area(titan) / area(plain), `titan ${m.body}`).toBeGreaterThan(1.08);
      // A pale coat wears one soft row of gold instead of two (ADR-0051): 19 on one hare.
      expect(count(titan, (i) => channel(titan.codes[i] as number) === FX)).toBeGreaterThan(14);
    }
  });

  it("gives Frost, Ember, Abyssal and Verdant a signature mark beyond their colour", () => {
    let crystals = 0;
    let sprouts = 0;
    for (const m of models.slice(0, 30)) {
      const fxPx = (r: CreatureRender, shades: number[]) =>
        count(r, (i) => shades.map((s) => FX * 8 + s).includes(r.codes[i] as number));
      const frost = render(withVariant(m, "frost"));
      crystals += slotPixels(frost, MARK_SLOT_INDEX) > 0 ? 1 : 0;
      expect(fxPx(frost, [7]), `frost ${m.body}`).toBeGreaterThanOrEqual(4);
      const ember = render(withVariant(m, "ember"));
      expect(fxPx(ember, [6, 7]), `ember ${m.body}`).toBeGreaterThanOrEqual(2);
      const abyss = render(withVariant(m, "abyssal"));
      expect(fxPx(abyss, [7]), `abyssal spots ${m.body}`).toBeGreaterThanOrEqual(1);
      expect(fxPx(abyss, [5]), `abyssal edge ${m.body}`).toBeGreaterThanOrEqual(8);
      const verdant = render(withVariant(m, "verdant"));
      sprouts += slotPixels(verdant, MARK_SLOT_INDEX) > 0 ? 1 : 0;
      expect(creatureFaults(withVariant(m, "verdant"), verdant)).toEqual([]);
      expect(creatureFaults(withVariant(m, "frost"), frost)).toEqual([]);
    }
    expect(crystals).toBeGreaterThan(24);
    expect(sprouts).toBeGreaterThan(24);
  });

  it("draws water under aquatic creatures, outside the silhouette and the ground line", () => {
    let aquatic = 0;
    for (let i = 0; i < 80; i++) {
      const r = shown(randomGenome(`marks:reef:${i}`, { biome: "reef" })).render;
      const body = r.layout.parts.find((p) => p.slot === "body")?.base as string;
      const isAquatic = CREATURE_PARTS.bases.find((b) => b.id === body)?.type === "aquatic";
      expect(r.bounds[3]).toBe(GROUND_ROW);
      if (!isAquatic) {
        expect(r.puddle ?? 0).toBe(0);
        continue;
      }
      aquatic++;
      expect(r.puddle as number).toBeGreaterThan(10);
      // Water lies below the ground row too, in pixels only.
      let below = 0;
      for (let x = 0; x < 48; x++) {
        const j = (GROUND_ROW + 1) * 48 + x;
        if ((r.pixels[j * 4 + 3] as number) > 0) below++;
        expect(r.codes[j] as number).toBeLessThan(0);
      }
      expect(below).toBeGreaterThan(5);
    }
    expect(aquatic).toBeGreaterThan(10);
  });

  it("lifts dark coats off the darkest panel colour (#0b1329)", () => {
    const bg = rgbToOklch([11, 19, 41]).l;
    const edgeL = (r: CreatureRender) => {
      // Mean lightness of the silhouette's edge ring: outline pixels plus the rim inside.
      let sum = 0;
      let n = 0;
      for (let i = 0; i < 48 * 48; i++) {
        if ((r.codes[i] as number) < 0 || (r.pixels[i * 4 + 3] as number) === 0) continue;
        const x = i % 48;
        const near = [i - 1, i + 1, i - 48, i + 48, i - 2, i - 96].some(
          (j) => j >= 0 && j < 48 * 48 && Math.abs((j % 48) - x) <= 2 && (r.codes[j] as number) < 0,
        );
        if (!near) continue;
        sum += rgbToOklch([
          r.pixels[i * 4] as number,
          r.pixels[i * 4 + 1] as number,
          r.pixels[i * 4 + 2] as number,
        ]).l;
        n++;
      }
      return sum / Math.max(1, n);
    };
    const lifts: number[] = [];
    for (const m of models.slice(0, 30)) {
      for (const id of ["melanistic", "nocturnal", "abyssal"]) {
        const g = withVariant(m, id);
        const pal = genomePalette(g);
        if (!pal.dark) continue;
        expect(rgbToOklch(pal.outline).l - bg, `${id} outline`).toBeGreaterThan(0.12);
        const lift = edgeL(render(g)) - bg;
        expect(lift, `${id} edge on ${m.body}`).toBeGreaterThan(0.13);
        lifts.push(lift);
      }
    }
    expect(lifts.reduce((x, y) => x + y, 0) / lifts.length).toBeGreaterThan(0.18);
    // Melanistic is always a dark coat.
    expect(genomePalette(withVariant(models[0] as CreatureGenome, "melanistic")).dark).toBe(true);
  });

  it("makes siblings in a clutch visibly differ", () => {
    let pairs = 0;
    let close = 0;
    let dupes = 0;
    let oldClose = 0;
    for (let p = 0; p < 40; p++) {
      const a = randomGenome(`clutch:a:${p}`);
      const b = randomGenome(`clutch:b:${p}`);
      const clutch = breedClutch(a, b, `clutch:${p}`, 4).map((r) => r.child);
      const old = [0, 1, 2, 3].map((k) => breed(a, b, `clutch:${p}:${k}`).child);
      const hashes = clutch.map((c) => spriteHash(shown(c).render));
      for (let i = 0; i < 4; i++) {
        expect(validateGenome(clutch[i] as CreatureGenome)).toEqual([]);
        for (let j = i + 1; j < 4; j++) {
          pairs++;
          if (siblingDistance(clutch[i] as never, clutch[j] as never) < CLUTCH_MIN_DISTANCE)
            close++;
          if (siblingDistance(old[i] as never, old[j] as never) < CLUTCH_MIN_DISTANCE) oldClose++;
          if (isNearDuplicate(hashes[i] as never, hashes[j] as never)) dupes++;
        }
      }
    }
    // Fewer parts fit across animal families (ADR-0047): 5.4% of sibling pairs (under 5% before).
    expect(close / pairs).toBeLessThan(0.07);
    expect(close).toBeLessThan(oldClose);
    expect(dupes / pairs).toBeLessThan(0.05); // 4.2% since ADR-0047 (under 3% before)
  }, 60_000);
});

void FEATURE_SLOTS;
