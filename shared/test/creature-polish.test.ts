import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREATURE_PARTS } from "../src/creature-parts";
import {
  addChimeraPart,
  breed,
  type CreatureGenome,
  type CreatureRender,
  checkCrest,
  checkSlot,
  colourDistance,
  creatureFaults,
  creatureRng,
  founderGenome,
  GROUND_ROW,
  genomeToRecipe,
  isNearDuplicate,
  PART_SLOTS,
  type RgbaImage,
  randomGenome,
  renderCreature,
  resolveGenome,
  silhouetteIoU,
  spriteHash,
  TAIL_GROUND_MAX,
  tailOnGround,
  thickenStalks,
  WIRY_CRESTS,
} from "../src/index";
import { decodePng } from "./helpers/png";

// ADR-0042: creature polish. Bolder variants (Chimera, Spectral, Nocturnal,
// Charged), no hair-thin stalks, tighter fit and morph rules, visible mixing
// in breeding and more seahorse shapes, on top of ADR-0039's guarantees.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const atlas: RgbaImage = decodePng(path.join(ROOT, "extension/public", CREATURE_PARTS.atlas.src));
const render = (g: CreatureGenome) => renderCreature(genomeToRecipe(g), atlas);
const shown = (g: CreatureGenome) => resolveGenome(g, atlas);

const FX = 4;
const ALT = 5;
const channel = (c: number) => (c >= 0 && c < 100 ? Math.floor(c / 8) : -1);
const shade = (c: number) => c % 8;
const opaque = (r: CreatureRender) => {
  const out: number[] = [];
  for (let i = 0; i < 48 * 48; i++) if ((r.codes[i] as number) >= 0) out.push(i);
  return out;
};
const lum = (r: CreatureRender, i: number) =>
  (0.2126 * (r.pixels[i * 4] as number) +
    0.7152 * (r.pixels[i * 4 + 1] as number) +
    0.0722 * (r.pixels[i * 4 + 2] as number)) /
  255;
const withVariant = (g: CreatureGenome, id: string): CreatureGenome => ({
  ...g,
  mutations: [...g.mutations],
  variants: [id],
});
// Without their own wild variants (a Melanistic model is already dark, ADR-0048).
const wild = Array.from({ length: 60 }, (_, i) => {
  const { variants: _own, ...g } = shown(randomGenome(`polish:${i}`)).genome;
  return g as CreatureGenome;
});

/** 4-connected components of the pixels `pick` selects, by size. */
function components(_r: CreatureRender, pick: (i: number) => boolean): number[] {
  const seen = new Uint8Array(48 * 48);
  const sizes: number[] = [];
  for (let s = 0; s < 48 * 48; s++) {
    if (seen[s] || !pick(s)) continue;
    let n = 0;
    const stack = [s];
    seen[s] = 1;
    while (stack.length > 0) {
      const i = stack.pop() as number;
      n++;
      const x = i % 48;
      for (const j of [i - 1, i + 1, i - 48, i + 48]) {
        if (j < 0 || j >= 48 * 48 || Math.abs((j % 48) - x) > 1 || seen[j] || !pick(j)) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    sizes.push(n);
  }
  return sizes.sort((a, b) => b - a);
}

describe("Chimera reads as two animals fused", () => {
  it("wears a second coat on its back half and foreign part, and passes the gate", () => {
    let flagged = 0;
    for (const [i, base] of wild.entries()) {
      const g: CreatureGenome = { ...base, mutations: [...base.mutations] };
      if (!addChimeraPart(g, creatureRng(`polish:chimera:${i}`))) continue;
      const r = shown(g);
      expect(creatureFaults(r.genome, r.render)).toEqual([]);
      if (!r.genome.mutations.some((m) => m.startsWith("chimera-"))) continue;
      flagged++;
      const px = opaque(r.render);
      const alt = px.filter((p) => channel(r.render.codes[p] as number) === ALT).length;
      // A clearly visible share of the creature wears the second coat.
      expect(alt / px.length, r.genome.body).toBeGreaterThan(0.08);
      // And it is a different colour from the first coat, not a shade of it.
      const plain = render({ ...r.genome, mutations: [] });
      const recoloured = opaque(r.render).filter((p) => {
        if ((plain.codes[p] as number) < 0) return false;
        const d = [0, 1, 2].reduce(
          (a, k) =>
            a +
            Math.abs((r.render.pixels[p * 4 + k] as number) - (plain.pixels[p * 4 + k] as number)),
          0,
        );
        return d > 60;
      }).length;
      expect(recoloured / px.length, r.genome.body).toBeGreaterThan(0.08);
    }
    // The fit table includes chimera donors, so the part nearly always survives the gate.
    expect(flagged).toBeGreaterThanOrEqual(50);
  });

  it("prefers outline parts (wings, tail, crest) over limbs and never swaps the head", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 300; i++) {
      const g = randomGenome(`polish:slot:${i}`);
      g.mutations = [];
      if (!addChimeraPart(g, creatureRng(`polish:slot:${i}`))) continue;
      const slot = g.mutations.find((m) => m.startsWith("chimera-"))?.slice(8) ?? "";
      counts.set(slot, (counts.get(slot) ?? 0) + 1);
    }
    expect(counts.get("head") ?? 0).toBe(0);
    const outline =
      (counts.get("wings") ?? 0) + (counts.get("tail") ?? 0) + (counts.get("crest") ?? 0);
    const limbs = (counts.get("frontLimbs") ?? 0) + (counts.get("backLimbs") ?? 0);
    expect(outline).toBeGreaterThan(limbs * 2);
  });
});

describe("Spectral, Nocturnal, Melanistic and Abyssal are each unmistakable", () => {
  it("Spectral: a glowing outline, a translucent body that fades towards the ground", () => {
    for (const g of wild.slice(0, 20)) {
      const r = render(withVariant(g, "spectral"));
      const px = opaque(r);
      const outline = px.filter((i) => r.codes[i] === 0);
      const meanOutline = outline.reduce((a, i) => a + lum(r, i), 0) / outline.length;
      expect(meanOutline, g.body).toBeGreaterThan(0.6);
      const fill = px.filter(
        (i) => channel(r.codes[i] as number) >= 1 && channel(r.codes[i] as number) <= 3,
      );
      const alpha = (rows: number[]) =>
        rows.reduce((a, i) => a + (r.pixels[i * 4 + 3] as number), 0) / Math.max(1, rows.length);
      const [, y0, , y1] = r.bounds;
      const mid = (y0 + y1) / 2;
      const top = fill.filter((i) => Math.floor(i / 48) < mid);
      const bottom = fill.filter((i) => Math.floor(i / 48) >= mid);
      expect(alpha(top)).toBeLessThan(255);
      expect(alpha(bottom)).toBeLessThan(alpha(top));
    }
  });

  it("Nocturnal: a dark coat with a row of glowing spots and glowing eyes", () => {
    for (const g of wild.slice(0, 20)) {
      const plain = render(g);
      const r = render(withVariant(g, "nocturnal"));
      const glow = opaque(r).filter(
        (i) => channel(r.codes[i] as number) === FX && shade(r.codes[i] as number) >= 5,
      );
      expect(glow.length, g.body).toBeGreaterThanOrEqual(4);
      const mean = (x: CreatureRender) =>
        opaque(x).reduce((a, i) => a + lum(x, i), 0) / opaque(x).length;
      // An already dark coat may lighten a touch from its glowing spots.
      expect(mean(r)).toBeLessThan(mean(plain) + 0.02);
    }
  });

  it("the four dark/ghost colourings look clearly different from each other on the same creature", () => {
    const ids = ["spectral", "nocturnal", "melanistic", "abyssal"];
    for (const g of wild.slice(0, 20)) {
      const hashes = ids.map((id) => spriteHash(render(withVariant(g, id))));
      for (let a = 0; a < ids.length; a++) {
        for (let b = a + 1; b < ids.length; b++) {
          expect(
            colourDistance(hashes[a] as never, hashes[b] as never),
            `${ids[a]} vs ${ids[b]} on ${g.body}`,
          ).toBeGreaterThan(14);
        }
      }
    }
  });
});

describe("Charged", () => {
  it("draws two thick bright bolts, not one thin zigzag", () => {
    let two = 0;
    const bodies = CREATURE_PARTS.bases.map((b) => founderGenome(b.id));
    for (const g of bodies) {
      const r = render(withVariant(g, "charged"));
      const bolts = components(
        r,
        (i) => channel(r.codes[i] as number) === FX && shade(r.codes[i] as number) >= 6,
      ).filter((n) => n >= 6);
      if (bolts.length >= 2) two++;
      // A bolt is at least two pixels thick: most bolt pixels have a bolt neighbour across.
      const bolt = opaque(r).filter(
        (i) => channel(r.codes[i] as number) === FX && shade(r.codes[i] as number) >= 6,
      );
      const thick = bolt.filter((i) => [i - 1, i + 1].some((j) => bolt.includes(j))).length;
      // Every body shows plenty of bolt, at least two pixels thick.
      expect(bolt.length, g.body).toBeGreaterThanOrEqual(12);
      expect(thick / bolt.length, g.body).toBeGreaterThan(0.7);
    }
    // On most bodies the two bolts stand apart; on the slimmest trunks they
    // can touch or be clipped by a leg or the head (ADR-0042, known weakness).
    expect(two / bodies.length).toBeGreaterThan(0.65);
  });
});

describe("stalks", () => {
  it("widens a one-pixel stalk to two pixels", () => {
    const codes = new Int16Array(48 * 48).fill(-1);
    const slots = new Int8Array(48 * 48).fill(-1);
    const crest = PART_SLOTS.indexOf("crest");
    for (let y = 10; y < 20; y++) {
      codes[y * 48 + 20] = 0;
      slots[y * 48 + 20] = crest;
    }
    expect(thickenStalks(codes, slots)).toBeGreaterThan(0);
    for (let y = 11; y < 19; y++) {
      expect(codes[y * 48 + 21], `row ${y}`).toBe(0);
      expect(codes[y * 48 + 20] as number).toBeGreaterThan(0);
    }
  });

  it("widens a one-pixel fill between two outlines (a three-pixel stalk) to two", () => {
    const codes = new Int16Array(48 * 48).fill(-1);
    const slots = new Int8Array(48 * 48).fill(-1);
    const crest = PART_SLOTS.indexOf("crest");
    for (let y = 10; y < 20; y++) {
      codes.set([0, 3 * 8 + 4, 0], y * 48 + 19);
      slots.set([crest, crest, crest], y * 48 + 19);
    }
    thickenStalks(codes, slots);
    for (let y = 11; y < 19; y++) {
      expect(codes[y * 48 + 21]).toBe(3 * 8 + 4);
      expect(codes[y * 48 + 22]).toBe(0);
    }
  });

  it("leaves almost no hair-thin crest, tail or appendage pixels on wild creatures", () => {
    const stalky = new Set([
      PART_SLOTS.indexOf("crest"),
      PART_SLOTS.indexOf("tail"),
      PART_SLOTS.length,
    ]);
    let thin = 0;
    let total = 0;
    for (let i = 0; i < 300; i++) {
      const r = shown(randomGenome(`polish:stalk:${i}`)).render;
      const filled = (x: number, y: number) =>
        x >= 0 && x < 48 && y >= 0 && y < 48 && (r.codes[y * 48 + x] as number) >= 0;
      for (let p = 0; p < 48 * 48; p++) {
        if ((r.codes[p] as number) < 0 || !stalky.has(r.slots[p] as number)) continue;
        total++;
        const x = p % 48;
        const y = Math.floor(p / 48);
        if (!filled(x - 1, y) && !filled(x + 1, y) && filled(x, y - 1) && filled(x, y + 1)) thin++;
      }
    }
    expect(thin / total).toBeLessThan(0.01);
  });

  it("donates narrow beetle horns only to bug heads", () => {
    for (const id of WIRY_CRESTS) {
      expect(checkCrest("saffron-macaw", id).ok).toBe(false);
      expect(checkCrest("highland-ibex", id).ok).toBe(false);
    }
    // A beetle's horn on another beetle (a crab's head is another stance, ADR-0047).
    expect(checkCrest("bark-rhino-beetle", "brass-beetle").ok).toBe(true);
  });
});

describe("tighter fit and morph rules", () => {
  const morph = (shape: Partial<Record<"neck" | "tail" | "legs" | "girth" | "crest", number>>) => ({
    posture: "standard" as const,
    shape: { neck: 0, tail: 0, legs: 0, girth: 0, crest: 0, ...shape },
    extra: null,
    extraSize: 0,
  });
  const mask = (r: CreatureRender) => Array.from(r.codes, (c) => (c >= 0 ? 1 : 0)).join("");

  it("never squashes a flat crab into a table (girth never below 0, no stilts)", () => {
    const g = founderGenome("coin-crab");
    expect(mask(render({ ...g, morph: morph({ girth: -2, legs: 2 }) }))).toBe(
      mask(render({ ...g, morph: morph({}) })),
    );
  });

  it("never stretches squat talons into a box; a long-legs gene deepens the body instead", () => {
    for (const id of ["jungle-toucan", "crag-eagle", "saffron-macaw"]) {
      const g = founderGenome(id);
      const legRows = (r: CreatureRender) => {
        const rows = new Set<number>();
        const legs = PART_SLOTS.indexOf("backLimbs");
        for (let i = 0; i < 48 * 48; i++) if (r.slots[i] === legs) rows.add(Math.floor(i / 48));
        return rows.size;
      };
      const flat = render({ ...g, morph: morph({}) });
      const long = render({ ...g, morph: morph({ legs: 2 }) });
      expect(legRows(long), id).toBeLessThanOrEqual(legRows(flat) + 1);
      expect(mask(long)).not.toBe(mask(flat));
    }
  });

  it("refuses a foreign tail that reaches the ground among the feet", () => {
    let caught = 0;
    for (let i = 0; i < 3000 && caught < 5; i++) {
      const g = randomGenome(`polish:tail:${i}`);
      const r = render(g);
      const body = r.layout.parts.find((p) => p.slot === "body");
      const tail = r.layout.parts.find((p) => p.slot === "tail");
      if (!body || !tail || tail.base === body.base || !r.legged) continue;
      if (tailOnGround(r) < TAIL_GROUND_MAX) continue;
      caught++;
      expect(creatureFaults(g, r).some((f) => f.kind === "tail-low")).toBe(true);
      const fixed = shown(g);
      expect(creatureFaults(fixed.genome, fixed.render)).toEqual([]);
    }
  });
});

describe("breeding mixes both parents visibly", () => {
  it("rarely hatches a child that closely resembles one parent", () => {
    let close = 0;
    const N = 200;
    for (let i = 0; i < N; i++) {
      const a = randomGenome(`polish:pa:${i}`);
      const b = randomGenome(`polish:pb:${i}`);
      const c = breed(a, b, `polish:egg:${i}`).child;
      const [ra, rb, rc] = [a, b, c].map((g) => shown(g).render) as [
        CreatureRender,
        CreatureRender,
        CreatureRender,
      ];
      const hc = spriteHash(rc);
      const like = (r: CreatureRender) =>
        silhouetteIoU(rc, r) >= 0.8 && colourDistance(hc, spriteHash(r)) <= 35;
      if (like(ra) || like(rb)) close++;
    }
    // Measured 2.3% over 400 pairs (8.5% before ADR-0042). ADR-0047's one
    // animal per creature lets fewer of the other parent's parts onto the
    // child's body (a bird's tail no longer fits a fox): 8% over these 200.
    expect(close / N).toBeLessThan(0.1);
  });

  it("a child with its body parent's head wears the other parent's main colour or parts", () => {
    let checked = 0;
    for (let i = 0; i < 200; i++) {
      const a = randomGenome(`polish:ma:${i}`);
      const b = randomGenome(`polish:mb:${i}`);
      const { child } = breed(a, b, `polish:mix:${i}`);
      const [bodyParent, other] = child.body === a.body ? [a, b] : [b, a];
      if (child.shiny || child.head !== bodyParent.head || child.head === other.head) continue;
      if (a.body === b.body) continue;
      checked++;
      const fromOther =
        child.palette[0] === other.palette[0] ||
        child.palette[0] === other.palette[1] ||
        (["tail", "wings", "crest", "frontLimbs", "backLimbs"] as const).some(
          (s) => other[s] !== null && other[s] !== bodyParent[s] && child[s] === other[s],
        );
      expect(fromOther, `pair ${i}`).toBe(true);
    }
    expect(checked).toBeGreaterThan(30);
  });
});

describe("seahorses", () => {
  it("vary in shape, not only colour, and stay clean", () => {
    const seahorses: CreatureRender[] = [];
    for (let i = 0; seahorses.length < 60 && i < 5000; i++) {
      const g = randomGenome(`polish:sea:${i}`, { biome: "reef" });
      if (g.body !== "coral-seahorse") continue;
      const r = shown(g);
      expect(creatureFaults(r.genome, r.render)).toEqual([]);
      expect(r.render.bounds[3]).toBe(GROUND_ROW);
      seahorses.push(r.render);
    }
    expect(seahorses.length).toBe(60);
    const masks = new Set(seahorses.map((r) => Array.from(spriteHash(r).shape).join("")));
    expect(masks.size).toBeGreaterThan(30);
    // Grey everything out: two seahorses whose outlines match within the
    // near-duplicate bound now differ by shape far less often.
    const hashes = seahorses.map((r) => ({ ...spriteHash(r), colour: new Float32Array(48) }));
    let dup = 0;
    for (let a = 0; a < hashes.length; a++) {
      for (let b = a + 1; b < hashes.length; b++) {
        if (isNearDuplicate(hashes[a] as never, hashes[b] as never)) dup++;
      }
    }
    expect(dup / ((hashes.length * (hashes.length - 1)) / 2)).toBeLessThan(0.35);
  });

  it("drops the seahorse's back fins and spines, which read as crumbs at 48 px (ADR-0047)", () => {
    for (const extra of ["fin", "spikes"] as const) {
      for (const extraSize of [0, 2]) {
        const g: CreatureGenome = {
          ...founderGenome("coral-seahorse"),
          morph: {
            posture: "standard",
            shape: { neck: 0, tail: 0, legs: 0, girth: 0, crest: 0 },
            extra,
            extraSize,
          },
        };
        const r = render(g);
        // Drawn where it belongs, but split from the trunk by its own outline.
        const added = Array.from(r.slots).filter((s) => s === PART_SLOTS.length).length;
        expect(added, `${extra} ${extraSize}`).toBeGreaterThan(3);
        expect(creatureFaults(g, r).map((f) => f.kind)).toContain("split");
        const fixed = resolveGenome(g, atlas);
        expect(fixed.genome.morph?.extra ?? null).toBeNull();
        expect(creatureFaults(fixed.genome, fixed.render, atlas)).toEqual([]);
      }
    }
    // Wild seahorses no longer grow them.
    for (let i = 0; i < 400; i++) {
      const g = randomGenome(`seahorse:${i}`, { biome: "reef" });
      expect(g.morph?.extra ?? null).toBeNull();
    }
  });
});

void checkSlot;
