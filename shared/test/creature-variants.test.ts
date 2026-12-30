import { describe, expect, it } from "vitest";
import { CREATURE_VARIANTS, getVariant } from "../src/creature-variants";
import {
  breed,
  type CreatureGenome,
  cleanseVariant,
  creatureDisplayName,
  creatureName,
  creatureRng,
  creatureVariants,
  founderGenome,
  grantVariant,
  inheritVariants,
  isCreatureGenome,
  normalizeVariants,
  randomGenome,
  rollWildVariants,
  validateGenome,
  variantApplies,
  variantBadges,
} from "../src/index";

describe("variant data", () => {
  it("gives every variant odds, a prefix, a badge and something to show", () => {
    expect(CREATURE_VARIANTS.length).toBeGreaterThanOrEqual(18);
    for (const v of CREATURE_VARIANTS) {
      expect(v.prefix.length, v.id).toBeGreaterThan(0);
      expect(v.badge.length, v.id).toBeGreaterThan(0);
      expect(v.odds, v.id).toBeGreaterThanOrEqual(0);
      expect(v.odds, v.id).toBeLessThanOrEqual(1);
      expect(Object.keys(v.show).length, v.id).toBeGreaterThan(0);
    }
    expect(getVariant("shiny")?.odds).toBeCloseTo(1 / 256);
    expect(getVariant("titanborn")?.odds).toBe(0);
  });

  it("ties biome and context variants to their biome, phase, weather and source", () => {
    const at = (id: string, ctx: Parameters<typeof variantApplies>[1]) =>
      variantApplies(getVariant(id) as NonNullable<ReturnType<typeof getVariant>>, ctx);
    expect(at("abyssal", { biome: "reef" })).toBe(true);
    expect(at("abyssal", { biome: "jungle" })).toBe(false);
    expect(at("frost", { biome: "swamp", weather: "snow" })).toBe(true);
    expect(at("nocturnal", { biome: "swamp", phase: "night" })).toBe(true);
    expect(at("nocturnal", { biome: "swamp", phase: "day" })).toBe(false);
    expect(at("charged", { weather: "thunderhead" })).toBe(true);
    expect(at("charged", { weather: "clear" })).toBe(false);
    expect(at("blighted", { source: "blighted-den" })).toBe(true);
    expect(at("blighted", { source: "wild" })).toBe(false);
    expect(at("albino", { biome: "reef" })).toBe(true);
  });
});

describe("wild variants", () => {
  it("rolls rare looks at about their odds and only where they apply", () => {
    let night = 0;
    let day = 0;
    for (let i = 0; i < 20_000; i++) {
      if (
        rollWildVariants(creatureRng(`n:${i}`), {
          biome: "caverns",
          phase: "night",
        }).variants.includes("nocturnal")
      )
        night++;
      if (
        rollWildVariants(creatureRng(`d:${i}`), {
          biome: "caverns",
          phase: "day",
        }).variants.includes("nocturnal")
      )
        day++;
    }
    expect(day).toBe(0);
    expect(night / 20_000).toBeGreaterThan(0.025);
    expect(night / 20_000).toBeLessThan(0.055);
  });

  it("always shows Blighted on a Blighted den and never elsewhere", () => {
    for (let i = 0; i < 200; i++) {
      expect(randomGenome(`b:${i}`, { context: { source: "blighted-den" } }).variants).toContain(
        "blighted",
      );
      expect(randomGenome(`b:${i}`).variants ?? []).not.toContain("blighted");
    }
  });

  it("keeps one variant per group, at most three, and validates them", () => {
    expect(
      normalizeVariants(["frost", "albino", "giant", "tiny", "runed", "charged"]),
    ).toHaveLength(3);
    expect(normalizeVariants(["frost", "albino"])).toEqual(["albino"]);
    const g: CreatureGenome = { ...founderGenome("fennec"), variants: ["frost", "ember"] };
    expect(validateGenome(g)).toContain("conflicting variants");
    expect(validateGenome({ ...founderGenome("fennec"), variants: ["sparkly"] })).toContain(
      "unknown variant",
    );
    expect(
      isCreatureGenome({ ...founderGenome("fennec"), variants: ["frost"], carriers: ["albino"] }),
    ).toBe(true);
  });
});

describe("variant inheritance (recessive)", () => {
  const show = (id: string): CreatureGenome => ({ ...founderGenome("fennec"), variants: [id] });
  const carry = (id: string): CreatureGenome => ({
    ...founderGenome("jaguar-cub"),
    carriers: [id],
  });

  it("two carriers show it about a quarter of the time and carry it about half", () => {
    let shown = 0;
    let carried = 0;
    const n = 8000;
    for (let i = 0; i < n; i++) {
      const g = inheritVariants(carry("albino"), carry("albino"), creatureRng(`cc:${i}`));
      if (g.variants.includes("albino")) shown++;
      else if (g.carriers.includes("albino")) carried++;
    }
    expect(shown / n).toBeGreaterThan(0.22);
    expect(shown / n).toBeLessThan(0.28);
    expect(carried / n).toBeGreaterThan(0.46);
    expect(carried / n).toBeLessThan(0.54);
  });

  it("one parent showing it and one without: never shown, always carried", () => {
    for (let i = 0; i < 500; i++) {
      const g = inheritVariants(
        show("spectral"),
        founderGenome("tapir-calf"),
        creatureRng(`sx:${i}`),
      );
      expect(g.variants).not.toContain("spectral");
      expect(g.carriers).toContain("spectral");
    }
  });

  it("two parents showing it always pass it on, through breed()", () => {
    for (let i = 0; i < 200; i++) {
      const { child } = breed(
        show("melanistic"),
        { ...show("melanistic"), body: "jaguar-cub" },
        `mm:${i}`,
      );
      expect(child.variants).toContain("melanistic");
      expect(validateGenome(child)).toEqual([]);
    }
  });

  it("never passes on Blighted or legendary variants", () => {
    const parent = { ...founderGenome("fennec"), variants: ["blighted", "titanborn"] };
    const g = inheritVariants(parent, parent, creatureRng("x"));
    expect(g.variants).toEqual([]);
    expect(g.carriers).toEqual([]);
  });
});

describe("names, badges, cleansing and legendary hooks", () => {
  it("prefixes the rarest variant and badges every variant", () => {
    const g: CreatureGenome = { ...randomGenome("names:1"), variants: ["spectral", "giant"] };
    expect(creatureDisplayName(g)).toBe(`Spectral ${creatureName(g)}`);
    expect(variantBadges(g).map((b) => b.id)).toEqual(["giant", "spectral"]);
    expect(creatureVariants({ ...g, shiny: true })).toContain("shiny");
    expect(creatureDisplayName(founderGenome("fennec"))).toBe("Fennec");
  });

  it("cleanses Blighted but nothing else", () => {
    const g: CreatureGenome = { ...founderGenome("fennec"), variants: ["blighted", "frost"] };
    expect(cleanseVariant(g, "blighted").variants).toEqual(["frost"]);
    expect(cleanseVariant(g, "frost").variants).toEqual(["blighted", "frost"]);
  });

  it("grants legendary variants only from their source", () => {
    const g = founderGenome("aurora-stag");
    expect(grantVariant(g, "titanborn", "titan").variants).toEqual(["titanborn"]);
    expect(() => grantVariant(g, "titanborn", "event")).toThrow();
    expect(() => grantVariant(g, "albino", "titan")).toThrow();
  });
});

describe("backwards compatibility", () => {
  it("keeps genomes from before ADR-0039 valid (no morph or variants, ADR-0033 part rules)", () => {
    const old = {
      v: 1 as const,
      body: "crystal-mole",
      head: "crystal-mole",
      crest: null,
      wings: "crystal-mole",
      tail: "crystal-mole",
      frontLimbs: "geode-tortoise",
      backLimbs: "geode-tortoise",
      eyes: "wide" as const,
      palette: ["crystal-mole.p", "crystal-mole.s", "crystal-mole.a"] as [string, string, string],
      hue: 0,
      pattern: "stripes" as const,
      size: 3 as const,
      shiny: false,
      mutations: [],
    };
    expect(validateGenome(old)).toEqual([]);
    // A serpent with a beast head met the ADR-0033 table; ADR-0039 refuses it
    // for new creatures but keeps the old one valid (the composer repairs it).
    const legacy: CreatureGenome = { ...founderGenome("murk-eel"), head: "marsh-otter" };
    expect(validateGenome(legacy)).toEqual([]);
    expect(validateGenome(legacy, { strict: true }).length).toBeGreaterThan(0);
  });

  it("checks the new genes", () => {
    const g = randomGenome("genes");
    expect(
      validateGenome({
        ...g,
        morph: {
          ...(g.morph as NonNullable<CreatureGenome["morph"]>),
          posture: "sideways" as never,
        },
      }),
    ).toContain("unknown posture");
    expect(
      validateGenome({
        ...g,
        morph: {
          posture: "tall",
          shape: { neck: 5, tail: 0, legs: 0, girth: 0, crest: 0 },
          extra: null,
          extraSize: 0,
        },
      }),
    ).toContain("shape neck out of range");
  });
});
