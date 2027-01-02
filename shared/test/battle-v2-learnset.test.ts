import { describe, expect, it } from "vitest";
import archetypesSource from "../../data/archetypes.json";
import {
  ARCHETYPES,
  archetypeFor,
  canTeach,
  defaultLoadout,
  getScroll,
  isScrollId,
  knownTechniques,
  LEARNSET_LEVELS,
  learnsetAtLevel,
  PART_TECHNIQUES,
  parseArchetypes,
  parsePartTechniques,
  partTechniquesFor,
  pickScrollReward,
  SCROLL_FALLBACK_SHELLS,
  SCROLLS,
  scrollsForTypes,
  scrollsToLearn,
  speciesTypes,
  TECHNIQUES,
} from "../src/battle/v2";

describe("archetype learnsets (B5, ADR-0195)", () => {
  it("covers every base creature with the level schedule and type rules", () => {
    const ids = Object.keys(ARCHETYPES);
    expect(ids).toHaveLength(50);
    for (const id of ids) {
      const arch = archetypeFor(id);
      expect(arch).toBeDefined();
      if (!arch) continue;
      expect(arch.signatures.length).toBeGreaterThanOrEqual(2);
      expect(arch.signatures.length).toBeLessThanOrEqual(3);
      for (const level of LEARNSET_LEVELS) {
        expect(arch.learnset.some((entry) => entry.level === level)).toBe(true);
      }
      const unique = new Set(arch.learnset.map((entry) => entry.technique));
      expect(unique.size).toBe(arch.learnset.length);
      const allowed = new Set([...arch.types, "plain"]);
      for (const entry of arch.learnset) {
        const tech = TECHNIQUES.find((t) => t.id === entry.technique);
        expect(tech).toBeDefined();
        expect(allowed.has(tech?.type ?? "")).toBe(true);
      }
      const levelOne = arch.learnset
        .filter((entry) => entry.level === 1)
        .map((entry) => TECHNIQUES.find((t) => t.id === entry.technique));
      expect(levelOne).toHaveLength(2);
      expect(levelOne.filter((t) => t?.type === "plain")).toHaveLength(1);
      expect(levelOne.filter((t) => t?.type === arch.types[0])).toHaveLength(1);
      for (const signature of arch.signatures) {
        expect(arch.learnset.some((entry) => entry.technique === signature)).toBe(true);
      }
    }
  });

  it("rejects malformed archetype data", () => {
    const base = JSON.parse(JSON.stringify(archetypesSource));
    expect(parseArchetypes(base)).toEqual(ARCHETYPES);
    const badLevel = JSON.parse(JSON.stringify(base));
    badLevel.levels[0] = 3;
    expect(() => parseArchetypes(badLevel)).toThrow(/levels must/);
    const badType = JSON.parse(JSON.stringify(base));
    badType.archetypes.bognewt.l[0] = 7;
    expect(() => parseArchetypes(badType)).toThrow(/type|unknown/);
    const badIndex = JSON.parse(JSON.stringify(base));
    badIndex.archetypes.bognewt.l[0] = 999;
    expect(() => parseArchetypes(badIndex)).toThrow(/unknown technique/);
    const dup = JSON.parse(JSON.stringify(base));
    dup.archetypes.bognewt.l[1] = dup.archetypes.bognewt.l[0];
    expect(() => parseArchetypes(dup)).toThrow(/twice/);
    const short = JSON.parse(JSON.stringify(base));
    short.archetypes.bognewt.l.pop();
    expect(() => parseArchetypes(short)).toThrow(/one technique per level/);
    const missing = JSON.parse(JSON.stringify(base));
    delete missing.archetypes.bognewt;
    expect(() => parseArchetypes(missing)).toThrow(/missing archetype/);
  });

  it("teaches moves up to the creature's level, then parts and scrolls", () => {
    expect(learnsetAtLevel("bognewt", 1)).toEqual(["tackle", "sludge-spit"]);
    expect(learnsetAtLevel("bognewt", 10)).toEqual([
      "tackle",
      "sludge-spit",
      "mudslap",
      "mirefield",
    ]);
    expect(knownTechniques({ speciesId: "bognewt", level: 10 })).toEqual([
      "tackle",
      "sludge-spit",
      "mudslap",
      "mirefield",
    ]);
    expect(knownTechniques({ speciesId: "bognewt", level: 40 })).toHaveLength(10);
    expect(knownTechniques({ speciesId: "unknown-base", level: 40 })).toEqual([]);
    // A genome with wings unlocks Gust and Updraft; horns unlock Crystal moves.
    expect(
      knownTechniques({
        speciesId: "bognewt",
        level: 10,
        genome: { wings: "glowmoth" },
      }),
    ).toEqual(["tackle", "sludge-spit", "mudslap", "mirefield", "gust", "updraft"]);
    expect(
      partTechniquesFor({
        wings: null,
        features: { top: { kind: "horns-ram", size: 1 }, back: { kind: "fin-sail", size: 1 } },
      }),
    ).toEqual(["shard-shot", "crystal-lance", "splash-jet"]);
    expect(
      knownTechniques({
        speciesId: "bognewt",
        level: 1,
        taught: ["zap", "zap", "not-a-tech"],
      }),
    ).toEqual(["tackle", "sludge-spit", "zap"]);
  });

  it("validates part technique tags", () => {
    expect(parsePartTechniques({ version: 1, ...PART_TECHNIQUES })).toEqual(PART_TECHNIQUES);
    expect(() =>
      parsePartTechniques({ version: 1, slots: { wings: ["nope"] }, features: {} }),
    ).toThrow(/unknown technique/);
    expect(() => parsePartTechniques({ version: 2, slots: {}, features: {} })).toThrow(/version 1/);
  });

  it("default loadout only equips moves the creature knows", () => {
    const loadout = defaultLoadout("bognewt");
    expect(loadout).toEqual(["mudslap", "sludge-spit", "tackle", "mirefield"]);
    const known = knownTechniques({ speciesId: "bognewt", level: 10 });
    for (const id of loadout) {
      expect(known).toContain(id);
    }
    const winged = knownTechniques({
      speciesId: "bognewt",
      level: 10,
      genome: { wings: "glowmoth" },
    });
    expect(winged).toContain("gust");
    for (const id of defaultLoadout("bognewt", undefined, 10, { wings: "glowmoth" })) {
      expect(winged).toContain(id);
    }
  });
});

describe("technique scrolls (B5, ADR-0195)", () => {
  it("has one reusable scroll per technique with matching types", () => {
    expect(SCROLLS).toHaveLength(TECHNIQUES.length);
    for (const tech of TECHNIQUES) {
      const scroll = getScroll(`scroll-${tech.id}`);
      expect(scroll).toEqual({
        id: `scroll-${tech.id}`,
        technique: tech.id,
        type: tech.type,
        reusable: true,
      });
      expect(isScrollId(scroll?.id ?? "scroll-nope")).toBe(scroll !== undefined);
    }
  });

  it("teaches matching-type and Plain techniques only", () => {
    expect(canTeach(["mire"], "sludge-spit")).toBe(true);
    expect(canTeach(["mire", "storm"], "zap")).toBe(true);
    expect(canTeach(["mire"], "zap")).toBe(false);
    expect(canTeach(["mire"], "tackle")).toBe(true);
    expect(canTeach(speciesTypes("glowmoth"), "crystal-lance")).toBe(true);
    expect(canTeach(speciesTypes("glowmoth"), "zap")).toBe(false);
    const mireScrolls = scrollsForTypes(["mire"]);
    expect(mireScrolls.some((s) => s.technique === "sludge-spit")).toBe(true);
    expect(mireScrolls.some((s) => s.technique === "zap")).toBe(false);
    expect(mireScrolls.some((s) => s.technique === "tackle")).toBe(true);
  });

  it("lists owned scrolls that can still teach something new", () => {
    const known = knownTechniques({ speciesId: "bognewt", level: 1 });
    const owned = ["scroll-zap", "scroll-sludge-spit", "scroll-mudslap", "scroll-mudslap", "nope"];
    expect(scrollsToLearn(["mire"], known, owned)).toEqual([
      { id: "scroll-mudslap", technique: "mudslap", name: "Mudslap" },
    ]);
  });
});

describe("scroll reward picker (ADR-0705)", () => {
  it("is deterministic per seed and matches the partner's types", () => {
    const a = pickScrollReward({
      seed: "quest:w2975-0:w-win:user-1",
      kind: "type",
      types: ["mire"],
      owned: [],
    });
    const b = pickScrollReward({
      seed: "quest:w2975-0:w-win:user-1",
      kind: "type",
      types: ["mire"],
      owned: [],
    });
    expect(a).toEqual(b);
    expect(a.scrollId).not.toBeNull();
    expect(getScroll(a.scrollId as string)?.type).toBe("mire");
    expect(a.shells).toBe(0);
    const other = pickScrollReward({
      seed: "quest:w2976-0:w-win:user-1",
      kind: "type",
      types: ["mire"],
      owned: [],
    });
    expect(isScrollId(other.scrollId)).toBe(true);
  });

  it("re-rolls owned ids and pays 20 Shells when every candidate is owned", () => {
    const first = pickScrollReward({ seed: "s1", kind: "type", types: ["mire"], owned: [] });
    const rerolled = pickScrollReward({
      seed: "s1",
      kind: "type",
      types: ["mire"],
      owned: [first.scrollId as string],
    });
    expect(rerolled.scrollId).not.toBe(first.scrollId);
    expect(getScroll(rerolled.scrollId as string)?.type).toBe("mire");
    const mire = SCROLLS.filter((x) => x.type === "mire").map((x) => x.id);
    expect(pickScrollReward({ seed: "s1", kind: "type", types: ["mire"], owned: mire })).toEqual({
      scrollId: null,
      shells: SCROLL_FALLBACK_SHELLS,
    });
    expect(SCROLL_FALLBACK_SHELLS).toBe(20);
  });

  it("any draws from all 80 scrolls, still skipping owned", () => {
    const pick = pickScrollReward({ seed: "titan:2975:user-1", kind: "any", owned: [] });
    expect(isScrollId(pick.scrollId)).toBe(true);
    const all = SCROLLS.map((x) => x.id);
    expect(pickScrollReward({ seed: "titan:2975:user-1", kind: "any", owned: all })).toEqual({
      scrollId: null,
      shells: 20,
    });
  });
});
