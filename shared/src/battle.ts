import { type CreatureSpeciesId, speciesBiome } from "./creature-species";
import { createLegacyRng, type Rng } from "./rng";
import type { BiomeId, StatBlock } from "./types";

// Deterministic auto-battle (ADR-0005, ADR-0022). Pure: the same input and seed
// always give the same result. The server runs it with its own seed; the client
// may replay it to show the fight. Nothing here kills or removes a creature:
// a creature reduced to 0 HP is knocked out (KO) and recovers at home (rule 1).

/** v0.1 battle defaults. Changing any of these changes outcomes (a rule change). */
export const BATTLE = {
  /** Base hit points before Vigor. */
  baseHp: 10,
  /** Hit points per point of Vigor. */
  hpPerVigor: 2,
  /** Bite and Guard bonus for a creature whose species is native to the den's biome. */
  homeAdvantage: 0.1,
  /** Share of the target's Guard subtracted from each hit. */
  guardMitigation: 0.5,
  /** Each hit is scaled by a roll in [1 - variance, 1 + variance). */
  damageVariance: 0.15,
  /** Minimum damage of a landed hit. */
  minDamage: 1,
  /** Defenders hold the den if the battle is still undecided after this many rounds. */
  maxRounds: 30,
  /** A faded guard still fights with at least this share of its Bite and Guard. */
  minPostStrength: 0.25,
} as const;

export const BATTLE_VERSION = 1;

export type BattleSide = "attacker" | "defender";

export type Combatant = {
  creatureId: string;
  speciesId: CreatureSpeciesId;
  stats: StatBlock;
  /** Defender only: how fresh the den post is, 1 at posting fading to 0 over 72h. */
  postStrength?: number;
};

export type BattleInput = {
  denBiome: BiomeId;
  attackers: readonly Combatant[];
  defenders: readonly Combatant[];
  seed: string;
};

export type BattleHit = {
  round: number;
  attackerId: string;
  targetId: string;
  damage: number;
  targetHpAfter: number;
};

export type BattleResult = {
  version: number;
  winner: BattleSide;
  rounds: number;
  /** Every creature reduced to 0 HP, on either side. They are KO'd, never removed. */
  knockedOut: string[];
  hits: BattleHit[];
};

type Fighter = {
  id: string;
  side: BattleSide;
  hp: number;
  bite: number;
  guard: number;
  wits: number;
  order: number;
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.min(1, Math.max(0, value));
}

function toFighter(
  combatant: Combatant,
  side: BattleSide,
  denBiome: BiomeId,
  order: number,
): Fighter {
  // Home advantage for species native to the den's biome. For the six founders
  // this is exactly the v1 rule (each biome's native founder); other bases
  // (ADR-0038) get it in their own biome.
  const native = speciesBiome(combatant.speciesId) === denBiome;
  const home = native ? 1 + BATTLE.homeAdvantage : 1;
  const post =
    side === "defender"
      ? Math.max(BATTLE.minPostStrength, clamp01(combatant.postStrength ?? 1))
      : 1;
  const stats = combatant.stats;
  return {
    id: combatant.creatureId,
    side,
    hp: BATTLE.baseHp + Math.max(0, stats.vigor) * BATTLE.hpPerVigor,
    bite: Math.max(0, stats.bite) * home * post,
    guard: Math.max(0, stats.guard) * home * post,
    wits: Math.max(0, stats.wits),
    order,
  };
}

function alive(fighters: readonly Fighter[], side: BattleSide): Fighter[] {
  return fighters.filter((fighter) => fighter.side === side && fighter.hp > 0);
}

function turnOrder(fighters: readonly Fighter[], rng: Rng): Fighter[] {
  // Higher Wits acts first; ties break on a seeded roll, then input order.
  const keyed = fighters.map((fighter) => ({ fighter, tie: rng.nextFloat() }));
  keyed.sort(
    (a, b) => b.fighter.wits - a.fighter.wits || a.tie - b.tie || a.fighter.order - b.fighter.order,
  );
  return keyed.map((entry) => entry.fighter);
}

export function simulateBattle(input: BattleInput): BattleResult {
  // Battle v1 keeps the pre-ADR-0038 RNG so stored battles replay exactly
  // (ADR-0031). Seeds are 128 random bits, so the old seed hash is harmless here.
  const rng = createLegacyRng(`battle:v${BATTLE_VERSION}:${input.seed}`);
  const fighters: Fighter[] = [
    ...input.attackers.map((c, i) => toFighter(c, "attacker", input.denBiome, i)),
    ...input.defenders.map((c, i) =>
      toFighter(c, "defender", input.denBiome, input.attackers.length + i),
    ),
  ];
  const hits: BattleHit[] = [];
  const knockedOut: string[] = [];

  if (alive(fighters, "attacker").length === 0) {
    return { version: BATTLE_VERSION, winner: "defender", rounds: 0, knockedOut, hits };
  }
  if (alive(fighters, "defender").length === 0) {
    return { version: BATTLE_VERSION, winner: "attacker", rounds: 0, knockedOut, hits };
  }

  let round = 0;
  while (round < BATTLE.maxRounds) {
    round += 1;
    for (const actor of turnOrder(fighters, rng)) {
      if (actor.hp <= 0) {
        continue;
      }
      const targets = alive(fighters, actor.side === "attacker" ? "defender" : "attacker");
      if (targets.length === 0) {
        break;
      }
      const target = targets[rng.nextInt(0, targets.length)] as Fighter;
      const roll = 1 - BATTLE.damageVariance + rng.nextFloat() * 2 * BATTLE.damageVariance;
      const raw = actor.bite * roll - target.guard * BATTLE.guardMitigation;
      const damage = Math.max(BATTLE.minDamage, Math.round(raw));
      target.hp = Math.max(0, target.hp - damage);
      hits.push({
        round,
        attackerId: actor.id,
        targetId: target.id,
        damage,
        targetHpAfter: target.hp,
      });
      if (target.hp === 0) {
        knockedOut.push(target.id);
      }
    }
    const attackersLeft = alive(fighters, "attacker").length;
    const defendersLeft = alive(fighters, "defender").length;
    if (defendersLeft === 0) {
      return { version: BATTLE_VERSION, winner: "attacker", rounds: round, knockedOut, hits };
    }
    if (attackersLeft === 0) {
      return { version: BATTLE_VERSION, winner: "defender", rounds: round, knockedOut, hits };
    }
  }
  return { version: BATTLE_VERSION, winner: "defender", rounds: round, knockedOut, hits };
}
