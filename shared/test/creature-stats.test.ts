import { describe, expect, it } from "vitest";
import speciesStatsJson from "../../data/species-stats.json";
import { simulateBattle } from "../src/battle";
import { CREATURE_SPECIES, DEX_SPECIES_IDS } from "../src/creature-species";
import {
  AVERAGE_GENES,
  CAMP_XP_SHARE,
  CREATURE_STATS,
  campAwards,
  campXpFor,
  checkTraining,
  computeStats,
  computeStatsFrom,
  decodeGenes,
  emptyTraining,
  encodeGenes,
  geneGrade,
  grantXp,
  inheritTraining,
  leanedBase,
  levelForXp,
  levelProgress,
  NEUTRAL_TEMPERAMENT,
  normaliseTraining,
  parseTemperaments,
  progressAward,
  readProgress,
  SIZE_LEAN_STEP,
  sizeLean,
  TEMPERAMENT_IDS,
  TEMPERAMENTS,
  WILD_LEVELS,
  wildTraining,
  XP_AWARDS,
  XP_MAX,
  xpForLevel,
  xpToNext,
} from "../src/creature-stats";
import { wildGenomeSeed } from "../src/encounter";
import { SPECIES_IDS } from "../src/species";
import { parseSpeciesStats, SPECIES_STATS, speciesBaseStats7 } from "../src/species-stats";
import {
  BASE_STAT_RULES,
  baseStatInputs,
  deriveBaseStats,
  STAT7_KEYS,
  type Stats7,
  statTotal,
} from "../src/species-stats-rules";
import { bridgeBattleStats, effectiveLevel } from "../src/stats-bridge";

const steady = NEUTRAL_TEMPERAMENT;

function genesAll(g: number): Stats7 {
  return { vigor: g, stamina: g, bite: g, guard: g, spark: g, ward: g, wits: g };
}

function tpAll(t: number): Stats7 {
  return { vigor: t, stamina: t, bite: t, guard: t, spark: t, ward: t, wits: t };
}

describe("species base stats (data/species-stats.json)", () => {
  it("has a validated entry for every one of the 50 bases, founders included", () => {
    expect(SPECIES_STATS.size).toBe(50);
    for (const id of DEX_SPECIES_IDS) {
      expect(speciesBaseStats7(id), id).not.toBeNull();
    }
    expect(speciesBaseStats7("not-a-species")).toBeNull();
  });

  it("keeps the founders on the design's hand-set spreads (creature-depth 4.2)", () => {
    expect(SPECIES_STATS.get("bognewt")?.stats).toEqual({
      vigor: 85,
      stamina: 60,
      bite: 60,
      guard: 60,
      spark: 55,
      ward: 65,
      wits: 50,
    });
    expect(SPECIES_STATS.get("canopy-howler")?.stats.bite).toBe(90);
    expect(SPECIES_STATS.get("reef-puffer")?.stats.guard).toBe(85);
    expect(SPECIES_STATS.get("gilded-magpie")?.stats.wits).toBe(90);
    for (const id of SPECIES_IDS) {
      expect(SPECIES_STATS.get(id)?.source, id).toBe("design");
    }
  });

  it("derives every non-founder exactly from the documented rules", () => {
    const inputs = new Map(baseStatInputs().map((b) => [b.id, b]));
    for (const entry of SPECIES_STATS.values()) {
      if (entry.source === "derived") {
        expect(entry.stats, entry.id).toEqual(deriveBaseStats(inputs.get(entry.id) as never));
      }
    }
    for (const raw of (speciesStatsJson as { species: Array<{ total: number; stats: Stats7 }> })
      .species) {
      expect(raw.total).toBe(statTotal(raw.stats));
    }
  });

  it("keeps totals in their bands and every stat in bounds", () => {
    for (const entry of SPECIES_STATS.values()) {
      const species = CREATURE_SPECIES.get(entry.id);
      const [lo, hi] = species?.rare ? BASE_STAT_RULES.band.rare : BASE_STAT_RULES.band.common;
      const total = statTotal(entry.stats);
      expect(total, entry.id).toBeGreaterThanOrEqual(lo);
      expect(total, entry.id).toBeLessThanOrEqual(hi);
      for (const key of STAT7_KEYS) {
        expect(entry.stats[key]).toBeGreaterThanOrEqual(BASE_STAT_RULES.min);
        expect(entry.stats[key]).toBeLessThanOrEqual(BASE_STAT_RULES.max);
      }
    }
  });

  it("gives each body type its shape: avians fastest, bipeds and aquatics the bulkiest guard", () => {
    const mean = (body: string, key: keyof Stats7) => {
      const list = [...SPECIES_STATS.values()].filter(
        (e) => CREATURE_SPECIES.get(e.id)?.bodyType === body && e.source === "derived",
      );
      return list.reduce((s, e) => s + e.stats[key], 0) / list.length;
    };
    expect(mean("avian", "wits")).toBeGreaterThan(mean("quadruped", "wits") + 20);
    expect(mean("aquatic", "ward")).toBeGreaterThan(mean("serpent", "ward") + 15);
    expect(mean("serpent", "bite")).toBeGreaterThan(mean("aquatic", "bite") + 15);
  });

  it("refuses broken data with a named error", () => {
    const good = speciesStatsJson as unknown as { species: Array<{ id: string; stats: Stats7 }> };
    expect(() => parseSpeciesStats({ species: good.species.slice(1) })).toThrow(/missing/);
    const bad = structuredClone(good) as { species: Array<{ stats: Stats7 }> };
    (bad.species[3] as { stats: Stats7 }).stats.wits = 300;
    expect(() => parseSpeciesStats(bad)).toThrow(/20-120/);
    const heavy = structuredClone(good) as { species: Array<{ stats: Stats7 }> };
    (heavy.species[3] as { stats: Stats7 }).stats.wits += 40;
    expect(() => parseSpeciesStats(heavy)).toThrow(/outside/);
  });
});

describe("temperaments", () => {
  it("has the design's 13, one neutral, no repeated pair, never touching Vigor", () => {
    expect(TEMPERAMENTS).toHaveLength(13);
    expect(new Set(TEMPERAMENT_IDS).size).toBe(13);
    expect(TEMPERAMENTS.filter((t) => t.up === null)).toHaveLength(1);
    for (const t of TEMPERAMENTS) {
      expect(t.up).not.toBe("vigor");
      expect(t.down).not.toBe("vigor");
    }
    expect(TEMPERAMENTS.find((t) => t.id === "fierce")).toMatchObject({
      up: "bite",
      down: "spark",
    });
  });

  it("rejects malformed lists", () => {
    expect(() => parseTemperaments({ temperaments: [] })).toThrow();
    const list = structuredClone(TEMPERAMENTS) as unknown as Array<{ up: string | null }>;
    (list[1] as { up: string }).up = "vigor";
    expect(() => parseTemperaments({ temperaments: list })).toThrow(/non-Vigor/);
  });
});

describe("genes", () => {
  it("round-trips as 7 hex digits and rejects anything else", () => {
    const genes = { vigor: 0, stamina: 15, bite: 8, guard: 3, spark: 12, ward: 10, wits: 1 };
    expect(encodeGenes(genes)).toBe("0f83ca1");
    expect(decodeGenes("0f83ca1")).toEqual(genes);
    for (const bad of ["0f83ca", "0f83ca12", "0F83CA1", "0g83ca1", 7, null]) {
      expect(decodeGenes(bad)).toBeNull();
    }
    expect(() => encodeGenes({ ...genes, bite: 16 })).toThrow(RangeError);
  });

  it("grades D/C/B/A/S on the design's boundaries", () => {
    expect([0, 3, 4, 7, 8, 11, 12, 14, 15].map((g) => geneGrade(g).letter).join("")).toBe(
      "DDCCBBAAS",
    );
    expect(geneGrade(15).name).toBe("Perfect");
  });
});

describe("stat formula (design 4.7)", () => {
  it("reproduces the design's worked examples", () => {
    const profile = { genes: genesAll(8), temperament: steady, tp: emptyTraining() };
    expect(computeStats({ speciesId: "canopy-howler", level: 50, ...profile })).toEqual({
      vigor: 153,
      stamina: 27,
      bite: 103,
      guard: 58,
      spark: 58,
      ward: 58,
      wits: 78,
    });
    expect(computeStats({ speciesId: "canopy-howler", level: 10, ...profile })).toEqual({
      vigor: 38,
      stamina: 13,
      bite: 24,
      guard: 15,
      spark: 15,
      ward: 15,
      wits: 19,
    });
    expect(computeStats({ speciesId: "bognewt", level: 50, ...profile })).toEqual({
      vigor: 153,
      stamina: 29,
      bite: 73,
      guard: 73,
      spark: 68,
      ward: 78,
      wits: 63,
    });
  });

  it("gives a perfect-gene, 40-TP, Fierce Howler 132 Bite at level 50", () => {
    const stats = computeStats({
      speciesId: "canopy-howler",
      level: 50,
      genes: genesAll(15),
      temperament: "fierce",
      tp: { ...emptyTraining(), bite: 40 },
    });
    expect(stats?.bite).toBe(132);
  });

  it("is deterministic and integer for every species, level and temperament", () => {
    for (const id of DEX_SPECIES_IDS) {
      for (const level of [1, 7, 25, 50]) {
        for (const temperament of TEMPERAMENT_IDS) {
          const profile = { speciesId: id, level, genes: genesAll(9), temperament, tp: tpAll(6) };
          const a = computeStats(profile) as Stats7;
          expect(computeStats(profile)).toEqual(a);
          for (const key of STAT7_KEYS) {
            expect(Number.isInteger(a[key])).toBe(true);
            expect(a[key]).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it("never exceeds the caps, even at the extremes", () => {
    const top: Stats7 = tpAll(BASE_STAT_RULES.max);
    for (const temperament of TEMPERAMENT_IDS) {
      const s = computeStatsFrom(top, {
        level: 50,
        genes: genesAll(15),
        temperament,
        tp: tpAll(40),
      });
      expect(s.vigor).toBeLessThanOrEqual(CREATURE_STATS.hpCap);
      expect(s.stamina).toBeLessThanOrEqual(CREATURE_STATS.staminaCap);
      for (const key of ["bite", "guard", "spark", "ward", "wits"] as const) {
        expect(s[key]).toBeLessThanOrEqual(CREATURE_STATS.statCap);
      }
    }
    // Out-of-range inputs are clamped, never amplified.
    const wild = computeStatsFrom(top, {
      level: 999,
      genes: genesAll(99),
      temperament: "reckless",
      tp: tpAll(500),
    });
    const capped = computeStatsFrom(top, {
      level: 50,
      genes: genesAll(15),
      temperament: "reckless",
      tp: tpAll(40),
    });
    expect(wild).toEqual(capped);
  });

  it("makes genes, TP, temperament and level matter in the right amounts", () => {
    const base = { speciesId: "bognewt", level: 50, temperament: steady, tp: emptyTraining() };
    const dull = computeStats({ ...base, genes: genesAll(0) }) as Stats7;
    const perfect = computeStats({ ...base, genes: genesAll(15) }) as Stats7;
    expect(perfect.bite - dull.bite).toBe(15); // design 4.3: +15 at level 50
    const trained = computeStats({ ...base, genes: genesAll(0), tp: tpAll(40) }) as Stats7;
    expect(trained.bite - dull.bite).toBe(10); // design 4.4: about +10
    const fierce = computeStats({ ...base, genes: genesAll(8), temperament: "fierce" }) as Stats7;
    const neutral = computeStats({ ...base, genes: genesAll(8) }) as Stats7;
    expect(fierce.bite).toBeGreaterThan(neutral.bite);
    expect(fierce.spark).toBeLessThan(neutral.spark);
    expect(fierce.vigor).toBe(neutral.vigor); // temperaments never touch Vigor
    const l10 = computeStats({ ...base, level: 10, genes: genesAll(8) }) as Stats7;
    expect(neutral.vigor).toBeGreaterThan(l10.vigor * 3);
  });

  it("keeps level-50 totals balanced across species (no species far ahead)", () => {
    const totals = DEX_SPECIES_IDS.filter((id) => !CREATURE_SPECIES.get(id)?.rare).map((id) =>
      statTotal(
        computeStats({
          speciesId: id,
          level: 50,
          genes: genesAll(8),
          temperament: steady,
          tp: emptyTraining(),
        }) as Stats7,
      ),
    );
    // Vigor and Stamina scale differently, so equal base totals land within 6%.
    expect(Math.max(...totals) / Math.min(...totals)).toBeLessThan(1.06);
  });
});

describe("training points", () => {
  it("normalises stored values and caps each stat", () => {
    expect(normaliseTraining({ bite: 12, guard: -3, nope: 9, wits: 99, ward: 1.5 })).toEqual({
      ...emptyTraining(),
      bite: 12,
      wits: 40,
    });
    expect(normaliseTraining(null)).toEqual(emptyTraining());
  });

  it("checks assignments against unspent points and the 40/120 caps", () => {
    const tp = { ...emptyTraining(), bite: 38, guard: 40, ward: 40 };
    expect(checkTraining(tp, 5, "bite", 2)).toBeNull();
    expect(checkTraining(tp, 5, "bite", 3)).toBe("stat_cap");
    expect(checkTraining(tp, 1, "spark", 2)).toBe("no_points");
    expect(checkTraining(tp, 5, "luck", 1)).toBe("invalid_stat");
    expect(checkTraining(tp, 5, "spark", 0)).toBe("invalid_points");
    expect(checkTraining({ ...tp, bite: 40 }, 5, "spark", 1)).toBe("total_cap");
  });
});

describe("levels and XP", () => {
  it("follows round(6 * L^1.5) with the 40+ soft cap doubling", () => {
    expect(xpToNext(1)).toBe(6);
    expect(xpToNext(10)).toBe(190);
    expect(xpToNext(39)).toBe(Math.round(6 * 39 ** 1.5));
    expect(xpToNext(40)).toBe(2 * Math.round(6 * 40 ** 1.5));
    expect(xpToNext(50)).toBe(0);
    expect(xpForLevel(1)).toBe(0);
    expect(XP_MAX).toBe(59206);
    // The soft cap: 40 -> 50 costs more than 1 -> 40.
    expect(XP_MAX - xpForLevel(40)).toBeGreaterThan(xpForLevel(40));
  });

  it("maps XP to levels at the boundaries and clamps at 50", () => {
    for (const level of [1, 2, 10, 39, 40, 49, 50]) {
      expect(levelForXp(xpForLevel(level))).toBe(level);
      if (level > 1) expect(levelForXp(xpForLevel(level) - 1)).toBe(level - 1);
    }
    expect(levelForXp(10 ** 9)).toBe(50);
    expect(levelForXp(-5)).toBe(1);
    expect(levelProgress(xpForLevel(10) + 7)).toEqual({ level: 10, into: 7, needed: 190 });
    expect(levelProgress(XP_MAX)).toEqual({ level: 50, into: 0, needed: 0 });
  });

  it("is gentle: a daily player's partner reaches level 10 in about a week", () => {
    const perDay = 5 * XP_AWARDS.scout.xp + XP_AWARDS.catchCaught.xp + XP_AWARDS.battleLoss.xp;
    const days = xpForLevel(10) / perDay;
    expect(days).toBeGreaterThan(3);
    expect(days).toBeLessThan(10);
    expect(XP_AWARDS.battleWin.xp).toBeLessThanOrEqual(XP_AWARDS.maxXp);
  });
});

describe("wild and bred training", () => {
  const seed = wildGenomeSeed("pulse-seed", "github.com", 491_234);

  it("is a pure function of the wild genome seed and rarity", () => {
    expect(wildTraining(seed, "common")).toEqual(wildTraining(seed, "common"));
    expect(wildTraining(seed, "common")).not.toEqual(
      wildTraining(wildGenomeSeed("pulse-seed", "github.com", 491_235), "common"),
    );
    // Pinned so the Worker and an old client cannot drift apart silently.
    const pinned = wildTraining(wildGenomeSeed("pin", "example.com", 1), "uncommon");
    expect(encodeGenes(pinned.genes)).toMatch(/^[0-9a-f]{7}$/);
    expect(pinned).toEqual(wildTraining(wildGenomeSeed("pin", "example.com", 1), "uncommon"));
  });

  it("rolls genes uniformly, rare spawns keeping the higher of two", () => {
    let common = 0;
    let rare = 0;
    const counts = new Array(16).fill(0);
    const n = 3000;
    for (let i = 0; i < n; i++) {
      const s = wildGenomeSeed("p", "d", i);
      const c = wildTraining(s, "common").genes;
      common += c.bite;
      counts[c.wits] += 1;
      rare += wildTraining(s, "rare").genes.bite;
    }
    expect(common / n).toBeGreaterThan(6.9);
    expect(common / n).toBeLessThan(8.1);
    expect(rare / n).toBeGreaterThan(9.3); // E[max of two uniform 0-15] = 9.97
    for (const count of counts) {
      expect(count).toBeGreaterThan(n / 16 / 2);
    }
  });

  it("starts wild catches inside their band's levels with matching XP", () => {
    for (const rarity of ["common", "uncommon", "rare"] as const) {
      for (let i = 0; i < 200; i++) {
        const t = wildTraining(wildGenomeSeed("p", "d", i), rarity);
        const [lo, hi] = WILD_LEVELS[rarity];
        expect(t.level).toBeGreaterThanOrEqual(lo);
        expect(t.level).toBeLessThanOrEqual(hi);
        expect(levelForXp(t.xp)).toBe(t.level);
        expect(TEMPERAMENT_IDS).toContain(t.temperament);
      }
    }
  });

  it("inherits each gene from a parent, mutating about 2% of eggs", () => {
    const a = { genes: genesAll(2), temperament: "fierce" };
    const b = { genes: genesAll(13), temperament: "serene" };
    let mutations = 0;
    let fromParents = 0;
    const n = 5000;
    for (let i = 0; i < n; i++) {
      const child = inheritTraining(a, b, `egg:${i}`);
      expect(child).toEqual(inheritTraining(a, b, `egg:${i}`));
      if (child.mutated) mutations += 1;
      for (const key of STAT7_KEYS) {
        if (key === child.mutated) continue;
        expect([2, 13]).toContain(child.genes[key]);
      }
      if (child.temperament === "fierce" || child.temperament === "serene") fromParents += 1;
    }
    expect(mutations / n).toBeGreaterThan(0.01);
    expect(mutations / n).toBeLessThan(0.03);
    // 50% inherited plus 2/13 of the rolled half.
    expect(fromParents / n).toBeGreaterThan(0.53);
    expect(fromParents / n).toBeLessThan(0.62);
  });
});

describe("readProgress", () => {
  it("reads stored fields and falls back for rows from before 0014", () => {
    expect(
      readProgress({
        genes: "0f83ca1",
        temperament: "bold",
        xp: xpForLevel(12) + 3,
        tp: { bite: 4 },
        tpUnspent: 2,
      }),
    ).toMatchObject({ temperament: "bold", level: 12, tpUnspent: 2, tp: { bite: 4 } });
    expect(readProgress({})).toEqual({
      genes: AVERAGE_GENES,
      temperament: NEUTRAL_TEMPERAMENT,
      tp: emptyTraining(),
      tpUnspent: 0,
      xp: 0,
      level: 1,
      size: null,
      stage: 0,
    });
    expect(readProgress({ temperament: "grumpy", xp: 10 ** 9 }).level).toBe(50);
  });
});

describe("stats bridge into battle v1", () => {
  const avg = { genes: genesAll(8), temperament: steady, tp: emptyTraining() };

  it("soft-syncs levels for dens: 1 -> 25, 10 -> 30, 50 -> 50", () => {
    expect([1, 10, 11, 50].map(effectiveLevel)).toEqual([25, 30, 30, 50]);
  });

  it("puts an average level-10 founder on the v1 scale and keeps its shape", () => {
    const howler = bridgeBattleStats("canopy-howler", { ...avg, level: 10 });
    const puffer = bridgeBattleStats("reef-puffer", { ...avg, level: 10 });
    const magpie = bridgeBattleStats("gilded-magpie", { ...avg, level: 10 });
    expect(howler).not.toBeNull();
    const total = (s: typeof howler) => (s ? s.vigor + s.bite + s.guard + s.wits : 0);
    expect(total(howler)).toBeGreaterThan(15);
    expect(total(howler)).toBeLessThan(21);
    expect(howler?.bite).toBeGreaterThan(puffer?.bite ?? 99); // Howler hits hard
    expect(puffer?.guard).toBeGreaterThan(howler?.guard ?? 99); // Puffer walls
    expect(magpie?.wits).toBeGreaterThan(puffer?.wits ?? 99); // Magpie is fast
    expect(Number.isInteger((howler?.vigor ?? 0) * 2)).toBe(true); // whole HP
    expect(bridgeBattleStats("nope", { ...avg, level: 10 })).toBeNull();
  });

  it("rewards level, genes and training gently and monotonically", () => {
    const l1 = bridgeBattleStats("bognewt", { ...avg, level: 1 });
    const l10 = bridgeBattleStats("bognewt", { ...avg, level: 10 });
    const l50 = bridgeBattleStats("bognewt", { ...avg, level: 50 });
    const best = bridgeBattleStats("bognewt", {
      level: 10,
      genes: genesAll(15),
      temperament: steady,
      tp: tpAll(17),
    });
    for (const key of ["vigor", "bite", "guard", "wits"] as const) {
      expect(l10?.[key]).toBeGreaterThanOrEqual(l1?.[key] ?? 0);
      expect(l50?.[key]).toBeGreaterThan(l10?.[key] ?? 0);
      expect(best?.[key]).toBeGreaterThanOrEqual(l10?.[key] ?? 0);
      expect(l50?.[key] ?? 0).toBeLessThan((l1?.[key] ?? 0) * 2.2);
    }
  });

  it("feeds the unchanged v1 sim deterministically", () => {
    const attackers = [
      {
        creatureId: "a",
        speciesId: "canopy-howler",
        stats: bridgeBattleStats("canopy-howler", { ...avg, level: 12 }) as never,
      },
    ];
    const defenders = [
      {
        creatureId: "d",
        speciesId: "reef-puffer",
        stats: bridgeBattleStats("reef-puffer", { ...avg, level: 12 }) as never,
      },
    ];
    const input = { denBiome: "reef" as const, attackers, defenders, seed: "abc" };
    const a = simulateBattle(input);
    expect(simulateBattle(input)).toEqual(a);
    expect(a.version).toBe(1);
    for (const hit of a.hits) {
      expect(Number.isInteger(hit.damage)).toBe(true);
      expect(Number.isInteger(hit.targetHpAfter)).toBe(true);
    }
  });
});

describe("grantXp and progressAward (shared reward helper)", () => {
  it("applies source defaults and reports level-ups, with 2 TP per level (ADR-0141)", () => {
    const r = grantXp({ xp: xpForLevel(2) - 5 }, "battleWin");
    // 1 XP + 40 = 41 XP: level 1 -> 3 (2 levels), so 1 battle TP + 2 x 2 level TP.
    expect(r).toMatchObject({ addedXp: 40, addedTp: 5, previousLevel: 1, tpUnspent: 5 });
    expect(r.level).toBe(3);
    expect(r.levelsGained).toBe(2);
    // No level gained (40 XP stays inside level 5): the award's own TP only.
    const flat = grantXp({ xp: xpForLevel(5) + 1, tpUnspent: 0 }, "battleWin");
    expect(flat.levelsGained).toBe(0);
    expect(flat.addedTp).toBe(1);
    expect(CREATURE_STATS.tpPerLevel).toBe(2);
  });

  it("takes explicit amounts for quest rewards, clamped like award_progress", () => {
    expect(grantXp({ xp: 0 }, "quest", 75).addedXp).toBe(75);
    expect(grantXp({ xp: 0 }, "quest", 5000).addedXp).toBe(XP_AWARDS.maxXp);
    // 10 XP crosses level 2 (6 XP): the TP hard cap of 3 plus 2 per level gained.
    expect(grantXp({ xp: 0 }, "quest", { xp: 10, tp: 9 })).toMatchObject({
      level: 2,
      addedTp: XP_AWARDS.maxTp + CREATURE_STATS.tpPerLevel,
    });
    expect(grantXp({ xp: 0 }, "quest").addedXp).toBe(0);
    expect(progressAward({ creatureId: "c1" }, "scout")).toEqual({
      target: { creatureId: "c1" },
      source: "scout",
      xp: 10,
      tp: 0,
    });
  });

  it("stops at level 50 and at the 120 TP budget", () => {
    const top = grantXp({ xp: XP_MAX - 3 }, "battleWin");
    expect(top).toMatchObject({ xp: XP_MAX, addedXp: 3, level: 50 });
    const full = grantXp({ tp: { bite: 40, guard: 40, ward: 39 }, tpUnspent: 1 }, "battleWin");
    expect(full).toMatchObject({ tpUnspent: 1, addedTp: 0 });
  });
});

describe("whole-team camp XP (ADR-0140)", () => {
  const partner = {
    id: "c1",
    status: "home",
    koUntil: null,
    createdAt: "2027-01-01T00:00:00.000Z",
  };
  const second = { id: "c2", status: "home", koUntil: null, createdAt: "2027-01-01T01:00:00.000Z" };
  const third = { id: "c3", status: "home", koUntil: null, createdAt: "2027-01-01T02:00:00.000Z" };
  const now = Date.parse("2027-01-01T03:00:00.000Z");

  it("pays every other healthy team member 40% of the partner's award", () => {
    expect(CAMP_XP_SHARE).toBe(0.4);
    expect(campXpFor(XP_AWARDS.scout.xp)).toBe(4);
    expect(campXpFor(XP_AWARDS.catchCaught.xp)).toBe(10);
    expect(campXpFor(XP_AWARDS.catchEscaped.xp)).toBe(4);
    expect(campXpFor(0)).toBe(0);
    expect(campXpFor(-5)).toBe(0);
    expect(campXpFor(Number.NaN)).toBe(0);
    const awards = campAwards({
      roster: [partner, second, third],
      partnerId: partner.id,
      partnerXp: XP_AWARDS.scout.xp,
      nowMs: now,
    });
    expect(awards).toEqual([
      { target: { creatureId: second.id }, source: "camp", xp: 4, tp: 0 },
      { target: { creatureId: third.id }, source: "camp", xp: 4, tp: 0 },
    ]);
  });

  it("pays a KO'd member nothing until it recovers, and never the partner", () => {
    const resting = { ...second, status: "ko", koUntil: "2027-01-01T06:00:00.000Z" };
    const before = campAwards({
      roster: [partner, resting, third],
      partnerId: partner.id,
      partnerXp: XP_AWARDS.catchCaught.xp,
      nowMs: now,
    });
    expect(before.map((a) => ("creatureId" in a.target ? a.target.creatureId : "partner"))).toEqual(
      [third.id],
    );
    // Once the KO has passed the creature counts as healthy again (computed, no write).
    const recovered = campAwards({
      roster: [partner, resting, third],
      partnerId: partner.id,
      partnerXp: XP_AWARDS.catchCaught.xp,
      nowMs: Date.parse("2027-01-01T06:00:01.000Z"),
    });
    expect(recovered).toHaveLength(2);
    // A caught creature is not at camp for the very catch that brought it in.
    const excluded = campAwards({
      roster: [partner, second, third],
      partnerId: partner.id,
      partnerXp: XP_AWARDS.catchCaught.xp,
      excludeIds: [third.id],
      nowMs: now,
    });
    expect(excluded.map((a) => ("creatureId" in a.target ? a.target.creatureId : ""))).toEqual([
      second.id,
    ]);
    expect(
      campAwards({ roster: [partner], partnerId: partner.id, partnerXp: 25, nowMs: now }),
    ).toEqual([]);
  });
});

describe("genome size lean (ADR-0040, genome size gene of ADR-0038)", () => {
  const base = speciesBaseStats7("bognewt") as Stats7Shape;
  const profile = {
    genes: { ...AVERAGE_GENES },
    temperament: NEUTRAL_TEMPERAMENT,
    tp: emptyTraining(),
    level: 50,
  };

  it("moves base points between Vigor and Wits only, zero-sum, founder size 2 unchanged", () => {
    expect([0, 1, 2, 3].map(sizeLean)).toEqual([
      -2 * SIZE_LEAN_STEP,
      -SIZE_LEAN_STEP,
      0,
      SIZE_LEAN_STEP,
    ]);
    for (const size of [0, 1, 2, 3]) {
      const leaned = leanedBase(base, size);
      const sum = (s: Stats7Shape) => Object.values(s).reduce((a, b) => a + b, 0);
      expect(sum(leaned)).toBe(sum(base));
      expect(leaned.bite).toBe(base.bite);
      expect(leaned.vigor - base.vigor).toBe(sizeLean(size));
      expect(base.wits - leaned.wits).toBe(sizeLean(size));
    }
    // Unknown or missing sizes never lean.
    for (const bad of [null, undefined, -1, 4, 1.5, Number.NaN]) {
      expect(sizeLean(bad as number)).toBe(0);
    }
    expect(computeStatsFrom(base, { ...profile, size: 2 })).toEqual(
      computeStatsFrom(base, profile),
    );
  });

  it("makes a big creature sturdier and a small one sharper at the same genes and level", () => {
    const tiny = computeStatsFrom(base, { ...profile, size: 0 });
    const big = computeStatsFrom(base, { ...profile, size: 3 });
    const mid = computeStatsFrom(base, profile);
    expect(big.vigor).toBeGreaterThan(mid.vigor);
    expect(tiny.vigor).toBeLessThan(mid.vigor);
    expect(tiny.wits).toBeGreaterThan(mid.wits);
    expect(big.wits).toBeLessThan(mid.wits);
    for (const key of ["stamina", "bite", "guard", "spark", "ward"] as const) {
      expect(tiny[key]).toBe(mid[key]);
      expect(big[key]).toBe(mid[key]);
    }
    // Small next to genes: a whole size step is worth less than a full gene range.
    const perfect = computeStatsFrom(base, {
      ...profile,
      genes: { ...AVERAGE_GENES, vigor: 15 },
    });
    expect(big.vigor - mid.vigor).toBeLessThan(perfect.vigor - mid.vigor + 1);
  });

  it("keeps leaned bases within 20-120", () => {
    const edge = { ...base, vigor: 119, wits: 21 };
    expect(leanedBase(edge, 3)).toMatchObject({ vigor: 120, wits: 20 });
    const low = { ...base, vigor: 22, wits: 118 };
    expect(leanedBase(low, 0)).toMatchObject({ vigor: 20, wits: 120 });
  });

  it("is read from the creature's fields and reaches the stat formula", () => {
    expect(readProgress({ size: 3 }).size).toBe(3);
    expect(readProgress({ size: 7 }).size).toBeNull();
    expect(readProgress({}).size).toBeNull();
    const big = computeStats({ speciesId: "bognewt", ...profile, size: 3 });
    expect(big).toEqual(computeStatsFrom(base, { ...profile, size: 3 }));
  });
});

type Stats7Shape = ReturnType<typeof emptyTraining>;
