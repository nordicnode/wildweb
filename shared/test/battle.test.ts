import { describe, expect, it } from "vitest";
import {
  BATTLE,
  BATTLE_VERSION,
  type BattleInput,
  type Combatant,
  simulateBattle,
} from "../src/battle";
import { SPECIES } from "../src/species";
import type { SpeciesId, StatBlock } from "../src/types";

function creature(id: string, speciesId: SpeciesId, stats?: Partial<StatBlock>): Combatant {
  return { creatureId: id, speciesId, stats: { ...SPECIES[speciesId].baseStats, ...stats } };
}

const EVEN: Omit<BattleInput, "seed"> = {
  denBiome: "caverns",
  attackers: [creature("a1", "bognewt"), creature("a2", "reef-puffer")],
  defenders: [creature("d1", "gilded-magpie"), creature("d2", "canopy-howler")],
};

function winRate(make: (seed: string) => BattleInput, side: "attacker" | "defender", n = 400) {
  let wins = 0;
  for (let i = 0; i < n; i += 1) {
    if (simulateBattle(make(`seed-${i}`)).winner === side) {
      wins += 1;
    }
  }
  return wins / n;
}

describe("simulateBattle", () => {
  it("is deterministic for the same input and seed", () => {
    const a = simulateBattle({ ...EVEN, seed: "s1" });
    const b = simulateBattle({ ...EVEN, seed: "s1" });
    expect(a).toEqual(b);
    expect(a.version).toBe(BATTLE_VERSION);
    expect(a.hits.length).toBeGreaterThan(0);
  });

  it("produces different fights for different seeds", () => {
    const logs = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      logs.add(JSON.stringify(simulateBattle({ ...EVEN, seed: `vary-${i}` }).hits));
    }
    expect(logs.size).toBeGreaterThan(1);
  });

  it("knocks out the whole losing side, KOs only creatures at 0 HP, and removes nobody", () => {
    for (let i = 0; i < 50; i += 1) {
      const result = simulateBattle({ ...EVEN, seed: `ko-${i}` });
      const ids = ["a1", "a2", "d1", "d2"];
      expect(new Set(result.knockedOut).size).toBe(result.knockedOut.length);
      for (const id of result.knockedOut) {
        expect(ids).toContain(id);
        const last = result.hits.filter((hit) => hit.targetId === id).at(-1);
        expect(last?.targetHpAfter).toBe(0);
      }
      const loser = result.winner === "attacker" ? ["d1", "d2"] : ["a1", "a2"];
      if (result.rounds < BATTLE.maxRounds) {
        for (const id of loser) {
          expect(result.knockedOut).toContain(id);
        }
      }
      // No creature acts after being knocked out.
      for (const id of result.knockedOut) {
        const koIndex = result.hits.findIndex(
          (hit) => hit.targetId === id && hit.targetHpAfter === 0,
        );
        expect(result.hits.slice(koIndex + 1).some((hit) => hit.attackerId === id)).toBe(false);
      }
    }
  });

  it("never deals less than the minimum damage", () => {
    const result = simulateBattle({
      denBiome: "reef",
      attackers: [creature("weak", "glowmoth", { bite: 0 })],
      defenders: [creature("tank", "highland-ibex", { guard: 50 })],
      seed: "min",
    });
    expect(result.hits.every((hit) => hit.damage >= BATTLE.minDamage)).toBe(true);
  });

  it("lets a much stronger side win nearly always", () => {
    const strong = (seed: string): BattleInput => ({
      denBiome: "caverns",
      attackers: [creature("a1", "bognewt", { vigor: 12, bite: 10, guard: 8 })],
      defenders: [creature("d1", "bognewt", { vigor: 3, bite: 2, guard: 2 })],
      seed,
    });
    expect(winRate(strong, "attacker")).toBeGreaterThan(0.95);
  });

  it("gives defenders the den when the round cap is reached", () => {
    const stalemate = simulateBattle({
      denBiome: "swamp",
      attackers: [creature("a1", "highland-ibex", { vigor: 500, bite: 1 })],
      defenders: [creature("d1", "highland-ibex", { vigor: 500, bite: 1 })],
      seed: "cap",
    });
    expect(stalemate.rounds).toBe(BATTLE.maxRounds);
    expect(stalemate.winner).toBe("defender");
    expect(stalemate.knockedOut).toEqual([]);
  });

  it("gives native species a home advantage in their own biome", () => {
    // Mirror match: the same two species swap sides; the native one should win more at home.
    const nativeDefends = (seed: string): BattleInput => ({
      denBiome: "swamp",
      attackers: [creature("a", "glowmoth", SPECIES.bognewt.baseStats)],
      defenders: [creature("d", "bognewt")],
      seed,
    });
    const neutral = (seed: string): BattleInput => ({
      denBiome: "highlands",
      attackers: [creature("a", "glowmoth", SPECIES.bognewt.baseStats)],
      defenders: [creature("d", "bognewt")],
      seed,
    });
    expect(winRate(nativeDefends, "defender")).toBeGreaterThan(winRate(neutral, "defender"));
  });

  it("makes faded guards weaker, but never below the minimum post strength", () => {
    const withPost =
      (postStrength: number) =>
      (seed: string): BattleInput => ({
        ...EVEN,
        defenders: EVEN.defenders.map((d) => ({ ...d, postStrength })),
        seed,
      });
    const fresh = winRate(withPost(1), "defender");
    const faded = winRate(withPost(0.3), "defender");
    expect(faded).toBeLessThan(fresh);
    expect(winRate(withPost(0), "defender")).toBe(
      winRate(withPost(BATTLE.minPostStrength), "defender"),
    );
  });

  it("handles empty sides without fighting", () => {
    expect(simulateBattle({ ...EVEN, attackers: [], seed: "x" })).toMatchObject({
      winner: "defender",
      rounds: 0,
      hits: [],
    });
    expect(simulateBattle({ ...EVEN, defenders: [], seed: "x" })).toMatchObject({
      winner: "attacker",
      rounds: 0,
      hits: [],
    });
  });
});

describe("battle v1 with base species (ADR-0038)", () => {
  const bat = (id: string): Combatant => ({
    creatureId: id,
    speciesId: "echo-bat",
    stats: { vigor: 4, bite: 4, guard: 3, wits: 7 },
  });

  it("gives a non-founder species home advantage in its own biome only", () => {
    const input = (denBiome: BattleInput["denBiome"]) => ({
      denBiome,
      attackers: [bat("a")],
      // An equal-stat highlands bird: neither side is at home in the swamp.
      defenders: [{ ...bat("d"), speciesId: "crag-eagle" }],
    });
    // Echo Bat is a caverns species: it wins more often at home than in the swamp.
    const home = winRate((seed) => ({ ...input("caverns"), seed }), "attacker");
    const away = winRate((seed) => ({ ...input("swamp"), seed }), "attacker");
    expect(home).toBeGreaterThan(away);
  });

  it("pins a v1 founder battle: the legacy RNG keeps stored battles replayable", () => {
    const result = simulateBattle({ ...EVEN, seed: "0123456789abcdef0123456789abcdef" });
    expect({ winner: result.winner, rounds: result.rounds, hits: result.hits.length }).toEqual(
      PINNED_V1,
    );
  });
});

// Computed with the pre-ADR-0038 code; battle v1 must keep producing it.
const PINNED_V1 = { winner: "defender", rounds: 8, hits: 28 };
