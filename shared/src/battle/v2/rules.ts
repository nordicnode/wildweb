import { BP } from "../../type-chart";
import type { PriorityTier } from "./techniques";

// Battle engine v2 rules and constants (ADR-0113/0115, creature-depth 4.7 / 5.1 / 5.2).
// Integer maths only: multipliers are basis points (x1 = 10,000) and every
// step floors, so the Worker, the extension and tests always agree.

/** v2 battle defaults. Changing any of these changes outcomes (a rule change). */
export const BATTLE_V2 = {
  version: 2,
  /** At most 12 turns; if both sides stand after turn 12 the defender holds (design 10.1). */
  maxTurns: 12,
  /** From turn 9 Dusk falls (design 10.1; damage x1.25 lands in B4). */
  duskStartTurn: 9,
  /** Active slots per side (B4 doubles; B1 tests use one). */
  maxActive: 2,
  /** Same-type attack bonus x1.5. */
  stabBp: 15_000,
  /** Spread moves hit each foe at x0.75 when two foes are on the field. */
  spreadBp: 7_500,
  /** Crit chance 1/16 and high-crit 1/4 (625 / 2,500 basis points). */
  critBp: 625,
  highCritBp: 2_500,
  critDamageBp: 15_000,
  /** Damage roll in [0.90, 1.00], in basis points (inclusive). */
  rollMinBp: 9_000,
  rollMaxBp: 10_000,
  /** Rest restores 35% of max stamina; end-of-turn regen is 2 + ceil(max / 10). */
  restPct: 35,
  regenBase: 2,
  /** Overexertion costs 1 + ceil(level / 25) HP per missing stamina point. */
  overexertBaseHp: 1,
  overexertLevelStep: 25,
  /** A x2 or better hit refunds 2 stamina to the attacker (design 3.2). */
  chemistryRefund: 2,
  chemistryMinBp: 20_000,
  /** Minimum damage of a landed hit. */
  minDamage: 1,
  /** Default AI expectations (design 10.2). */
  aiRollBp: 9_500,
  aiStaminaPenalty: 8,
  aiStatusValue: 60,
  aiStatusTurnValue: 25,
  aiStageValue: 60,
  aiFieldValue: 220,
  aiBuffValue: 120,
  aiCleanseValue: 150,
  aiRestoreStaminaPerMille: 2,
  aiTauntValue: 120,
  aiBraceValue: 120,
  aiCoverValue: 100,
  aiResetValue: 150,
  aiKoBonus: 300,
  aiRestMissingFactor: 300,
  aiHpCostPenalty: 10,
  snowFrostGuardBp: 12_000,
  /** Status and field caps (design 7.1-7.7). */
  maxNegativeStatuses: 2,
  maxPositiveStatuses: 2,
  maxVeilsPerSide: 2,
  maxHazardsPerSide: 1,
  maxAurasPerSide: 2,
  crowdControlMaxTurns: 2,
  /** Facet Wall takes 30% off physical damage for its side; Tailwind is Wits x1.5. */
  facetWallBp: 7_000,
  tailwindBp: 15_000,
  /** Timed buffs on one stat stay within x0.5 to x2.0. */
  buffCapLowBp: 5_000,
  buffCapHighBp: 20_000,
} as const;

/** Stage multipliers in basis points for stages -4..+4 (design 7.1). */
export const STAGE_BP: readonly number[] = [
  5_000, 5_700, 6_700, 8_000, 10_000, 12_500, 15_000, 17_500, 20_000,
];
export const STAGE_MIN = -4;
export const STAGE_MAX = 4;

export function clampStage(stage: number): number {
  return Math.max(STAGE_MIN, Math.min(STAGE_MAX, Math.trunc(stage)));
}

/** Stage multiplier in basis points (+1 = 12,500, -2 = 6,700). */
export function stageBp(stage: number): number {
  return STAGE_BP[clampStage(stage) + 4] as number;
}

/** Turn-order rank per priority tier: Swift first, Slow last. */
export const PRIORITY_RANK: Readonly<Record<PriorityTier, number>> = {
  swift: 0,
  /** Rank 1 is a Lightweight Quick acting as Swift, below real Swift. */
  quick: 2,
  normal: 3,
  slow: 4,
};
export const LIGHTWEIGHT_QUICK_RANK = 1;

/** Initiative value within a priority tier: Quick x1.5 Wits, Slow x0.5, else Wits. */
export function initiativeWits(wits: number, priority: PriorityTier): number {
  const w = Math.max(0, Math.floor(wits));
  if (priority === "quick") {
    return Math.floor((w * 3) / 2);
  }
  if (priority === "slow") {
    return Math.floor(w / 2);
  }
  return w;
}

export function clampLevel(level: number): number {
  if (!Number.isFinite(level)) {
    return 1;
  }
  return Math.min(50, Math.max(1, Math.floor(level)));
}

/** Overexertion HP paid per missing stamina point: 2 at L1-25, 3 at L26-50. */
export function overexertHpPerPoint(level: number): number {
  return BATTLE_V2.overexertBaseHp + Math.ceil(clampLevel(level) / BATTLE_V2.overexertLevelStep);
}

/** End-of-turn stamina regen: 2 + ceil(maxStamina / 10). */
export function staminaRegen(maxStamina: number): number {
  return BATTLE_V2.regenBase + Math.ceil(Math.max(0, maxStamina) / 10);
}

/** Stamina restored by Rest: 35% of max, at least 1. */
export function restAmount(maxStamina: number): number {
  return Math.max(1, Math.floor((Math.max(0, maxStamina) * BATTLE_V2.restPct) / 100));
}

/**
 * Base damage before multipliers (design 4.7):
 *   floor( floor( floor((2*L/5 + 2) * Power * A / D) / 50 ) + 2 )
 * Written as integers: floor((2L + 10) * Power * A / (5 * D)) / 50 + 2.
 */
export function baseDamage(level: number, power: number, attack: number, defense: number): number {
  const L = clampLevel(level);
  const P = Math.max(0, Math.floor(power));
  const A = Math.max(1, Math.floor(attack));
  const D = Math.max(1, Math.floor(defense));
  const inner = Math.floor(((2 * L + 10) * P * A) / (5 * D));
  return Math.floor(inner / 50) + 2;
}

/**
 * Applies basis-point multipliers in order (design 7.9: STAB, type, spread,
 * crit, weather, terrain, trait, item, roll), flooring after each step and
 * clamping a landed hit to at least 1.
 */
export function applyDamageModifiers(base: number, steps: readonly number[]): number {
  let damage = Math.max(0, Math.floor(base));
  for (const bp of steps) {
    damage = Math.floor((damage * bp) / BP);
  }
  return Math.max(BATTLE_V2.minDamage, damage);
}

/** Hit flags carried in the compact event log. */
export const HIT_FLAGS = {
  stab: 1,
  crit: 2,
  superEffective: 4,
  resisted: 8,
  spread: 16,
} as const;
