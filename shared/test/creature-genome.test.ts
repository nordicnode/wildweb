import { describe, expect, it } from "vitest";
import {
  BIOME_SWATCHES,
  breed,
  CREATURE_BASE_IDS,
  CREATURE_PARTS,
  type CreatureGenome,
  checkSlot,
  compatibleParts,
  creatureName,
  creatureRng,
  founderGenome,
  GENOME_SLOTS,
  genomeBiomes,
  genomeSpace,
  getBase,
  isCreatureGenome,
  isHybrid,
  MUTATION_RATE,
  mutate,
  randomGenome,
  validateGenome,
} from "../src/index";

const BIOME_IDS = ["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"] as const;

describe("creature bases", () => {
  it("covers all six biomes with about eight bases each, plus rare ones", () => {
    expect(CREATURE_BASE_IDS.length).toBe(50);
    for (const biome of BIOME_IDS) {
      const count = CREATURE_PARTS.bases.filter((b) => b.biome === biome && !b.rare).length;
      expect(count, biome).toBe(8);
    }
    expect(CREATURE_PARTS.bases.filter((b) => b.rare).length).toBeGreaterThanOrEqual(2);
  });

  it("gives every base a body and a head", () => {
    for (const base of CREATURE_PARTS.bases) {
      expect(base.parts.body.px, base.id).toBeGreaterThan(20);
      expect(base.parts.head.anchor, base.id).toBeDefined();
      expect(base.parts.head.eye, base.id).toBeDefined();
    }
  });

  it("accepts every founder (all parts from one base) under its own rules", () => {
    for (const id of CREATURE_BASE_IDS) {
      expect(validateGenome(founderGenome(id)), id).toEqual([]);
      expect(creatureName(founderGenome(id))).toBe(getBase(id).name);
    }
  });
});

describe("compatibility rules", () => {
  it("keeps fins off land bodies, Chimera included (legs never cross families, ADR-0047)", () => {
    const finDonors = CREATURE_PARTS.bases.filter((b) => b.parts.frontLimbs?.kind === "fin");
    expect(finDonors.length).toBeGreaterThan(0);
    const quadrupeds = CREATURE_PARTS.bases.filter((b) => b.type === "quadruped");
    let lifted = 0;
    for (const body of quadrupeds) {
      for (const donor of finDonors) {
        const plain = checkSlot(body.id, "frontLimbs", donor.id);
        expect(plain.ok, `${donor.id} fins on ${body.id}`).toBe(false);
        if (checkSlot(body.id, "frontLimbs", donor.id, true).ok) lifted++;
      }
    }
    expect(lifted).toBe(0);
    for (const body of CREATURE_PARTS.bases.filter(
      (b) => b.type === "aquatic" && b.parts.frontLimbs,
    )) {
      expect(
        compatibleParts(body.id, "frontLimbs").every(
          (id) => getBase(id).parts.frontLimbs?.kind === "fin",
        ),
      ).toBe(true);
    }
  });

  it("puts insect wings only on insects and birds", () => {
    for (const body of CREATURE_PARTS.bases) {
      const kinds = compatibleParts(body.id, "wings").map((id) => getBase(id).parts.wings?.kind);
      if (kinds.includes("insect")) {
        expect(["insectoid", "avian"]).toContain(body.type);
      }
    }
  });

  it("requires legs where the body has hips and refuses them where it has none", () => {
    expect(checkSlot("fennec", "frontLimbs", null).ok).toBe(false);
    expect(checkSlot("vine-python", "frontLimbs", "fennec").ok).toBe(false);
    expect(checkSlot("vine-python", "frontLimbs", null).ok).toBe(true);
    expect(checkSlot("fennec", "frontLimbs", "jaguar-cub").ok).toBe(true);
  });

  it("refuses unknown bases and parts a base does not have", () => {
    expect(checkSlot("fennec", "head", "dragon-king").ok).toBe(false);
    expect(checkSlot("fennec", "wings", "jaguar-cub").ok).toBe(false);
    expect(validateGenome({ ...founderGenome("fennec"), body: "nope" })).not.toEqual([]);
    expect(isCreatureGenome({ v: 1 })).toBe(false);
    expect(isCreatureGenome(founderGenome("fennec"))).toBe(true);
  });
});

describe("random wild genomes", () => {
  it("is deterministic for a seed and varied across seeds", () => {
    expect(randomGenome("seed-1")).toEqual(randomGenome("seed-1"));
    const bodies = new Set(Array.from({ length: 200 }, (_, i) => randomGenome(`v:${i}`).body));
    expect(bodies.size).toBeGreaterThan(30);
  });

  it("always produces a valid genome", () => {
    for (let i = 0; i < 600; i++) {
      const genome = randomGenome(`valid:${i}`, { mutationRate: i % 3 === 0 ? 1 : 0.02 });
      expect(validateGenome(genome, { strict: true }), JSON.stringify(genome)).toEqual([]);
    }
  });

  it("grows wild creatures on a body native to the requested biome", () => {
    for (const biome of BIOME_IDS) {
      for (let i = 0; i < 20; i++) {
        expect(getBase(randomGenome(`b:${biome}:${i}`, { biome }).body).biome).toBe(biome);
      }
    }
  });

  it("fills the palette from biome or natural swatches and keeps shiny rare", () => {
    let shiny = 0;
    for (let i = 0; i < 3000; i++) {
      if (randomGenome(`shiny:${i}`).shiny) shiny++;
    }
    expect(shiny).toBeLessThan(40);
    expect(BIOME_SWATCHES.length).toBeGreaterThanOrEqual(36);
  });
});

describe("breeding", () => {
  it("never hatches a look-alike of a parent (same parts and main colour)", () => {
    const parts = ["body", "head", "crest", "wings", "tail", "frontLimbs", "backLimbs"] as const;
    const clone = (c: CreatureGenome, p: CreatureGenome) =>
      parts.every((k) => c[k] === p[k]) && c.palette[0] === p.palette[0] && c.hue === p.hue;
    let clones = 0;
    for (let i = 0; i < 2000; i++) {
      const a = randomGenome(`clone-a:${i}`);
      const b =
        i % 2 === 0
          ? randomGenome(`clone-b:${i}`)
          : randomGenome(`clone-b:${i}`, { biome: getBase(a.body).biome });
      const { child, mutated } = breed(a, b, `clone:${i}`);
      if (mutated === null && (clone(child, a) || clone(child, b))) clones++;
    }
    expect(clones).toBe(0);
  });

  const a = founderGenome("fennec");
  const b = founderGenome("amber-tabby");

  it("is deterministic for a seed", () => {
    expect(breed(a, b, "egg-1")).toEqual(breed(a, b, "egg-1"));
  });

  it("inherits each slot from one parent at about even odds", () => {
    const fromA: Record<string, number> = {};
    const N = 2000;
    let bodyA = 0;
    for (let i = 0; i < N; i++) {
      const { child } = breed(a, b, `even:${i}`);
      expect(validateGenome(child)).toEqual([]);
      if (child.body === a.body) bodyA++;
      for (const slot of GENOME_SLOTS) {
        const value = child[slot];
        if (value === a[slot] && value !== b[slot]) fromA[slot] = (fromA[slot] ?? 0) + 1;
      }
      expect(
        child.palette.every(
          (id, n) =>
            id === a.palette[n] || id === b.palette[n] || child.mutations.length > 0 || child.shiny,
        ),
      ).toBe(true);
    }
    expect(bodyA / N).toBeGreaterThan(0.44);
    expect(bodyA / N).toBeLessThan(0.56);
    for (const slot of ["head", "frontLimbs", "backLimbs", "tail"] as const) {
      // Legs must share the body's stance (ADR-0047), so a parent's legs that
      // do not suit the other parent's body fall back a little more often.
      const high = slot === "frontLimbs" || slot === "backLimbs" ? 0.68 : 0.6;
      expect((fromA[slot] ?? 0) / N, slot).toBeGreaterThan(0.4);
      expect((fromA[slot] ?? 0) / N, slot).toBeLessThan(high);
    }
  });

  it("mutates about 2% of eggs", () => {
    const N = 6000;
    let mutated = 0;
    for (let i = 0; i < N; i++) {
      if (breed(a, b, `mut:${i}`).mutated) mutated++;
    }
    expect(MUTATION_RATE).toBe(0.02);
    expect(mutated / N).toBeGreaterThan(0.013);
    expect(mutated / N).toBeLessThan(0.028);
  });

  it("makes cross-biome hybrids from compatible parents of different biomes", () => {
    const fox = founderGenome("fennec"); // bazaar
    const cub = founderGenome("jaguar-cub"); // jungle
    let hybrids = 0;
    for (let i = 0; i < 300; i++) {
      const result = breed(fox, cub, `hy:${i}`);
      expect(result.crossBiome).toBe(true);
      expect(validateGenome(result.child)).toEqual([]);
      if (isHybrid(result.child)) hybrids++;
    }
    expect(hybrids).toBeGreaterThan(200);
    expect(genomeBiomes(founderGenome("fennec"))).toEqual(["bazaar"]);
    expect(isHybrid({ ...fox, head: "jaguar-cub" })).toBe(true);
  });

  it("falls back to parts that fit when parents' body plans differ", () => {
    const fish = founderGenome("anemone-fish");
    const fox = founderGenome("fennec");
    for (let i = 0; i < 300; i++) {
      const { child } = breed(fish, fox, `fit:${i}`);
      expect(validateGenome(child, { strict: true })).toEqual([]);
      // A fox body never takes fish fins as legs without a chimera flag.
      if (child.body === "fennec" && !child.mutations.includes("chimera-frontLimbs")) {
        expect(getBase(child.frontLimbs as string).parts.frontLimbs?.kind).toBe("leg");
      }
    }
  });

  it("carries chimera flags only when the inherited part still needs them", () => {
    const rng = creatureRng("chimera");
    let genome: CreatureGenome = founderGenome("jaguar-cub");
    for (let i = 0; i < 200 && !genome.mutations.some((m) => m.startsWith("chimera-")); i++) {
      genome = founderGenome("jaguar-cub");
      mutate(genome, rng);
    }
    expect(genome.mutations.some((m) => m.startsWith("chimera-"))).toBe(true);
    expect(validateGenome(genome)).toEqual([]);
    const { child } = breed(genome, genome, "self");
    expect(validateGenome(child)).toEqual([]);
  });
});

describe("names and the combinatorial space", () => {
  it("builds a name from the parts' syllables", () => {
    const genome = { ...founderGenome("fennec"), head: "jaguar-cub", tail: "marsh-otter" };
    expect(validateGenome(genome)).toEqual([]);
    expect(creatureName(genome)).toBe("Janekter");
    expect(creatureName(genome)).toBe(creatureName({ ...genome }));
  });

  it("reports a practically unlimited space of creatures", () => {
    const space = genomeSpace();
    expect(space.bodies).toBe(50);
    // Stricter fit rules (ADR-0039) trade some raw combinations for clean
    // drawings, and one animal per creature (ADR-0047: heads, legs and tails
    // from the body's family and stance) many more: about 8,500 part
    // combinations (5.4M before); colours, shapes and sizes still multiply it
    // past 1e18. Kin fit (ADR-0048) brings it back to about 13,800.
    expect(space.partCombinations).toBeGreaterThan(12_000);
    expect(space.shapes).toBeGreaterThan(1e4);
    expect(space.total).toBeGreaterThan(1e18);
  });
});
