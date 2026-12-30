import {
  BATTLE,
  BATTLE_VERSION,
  type BattleInput,
  type BattleResult,
  type BattleSide,
  type Combatant,
} from "./battle";
import { KO_RECOVERY_MS } from "./constants";
import type { CreatureSpeciesId } from "./creature-species";
import { guardContributionAt } from "./den";
import type { CreatureStatus, StatBlock } from "./types";

// Challenge rules (M4-1, ADR-0031). Pure helpers shared by the Worker (which
// runs the battle and applies results in one Postgres transaction) and the
// extension (which replays the returned log). Nothing here deletes or moves a
// creature to another player: losers are knocked out (KO) for KO_RECOVERY_MS
// and recover on their own (rule 1).

/** v0.1 challenge defaults. Changing any of these is a rule change (ask Mikey). */
export const CHALLENGE = {
  /** A challenge brings 1 to 3 of the player's own creatures. */
  minAttackers: 1,
  maxAttackers: 3,
  /** A den that just changed hands cannot be challenged again for this long. */
  denCooldownMs: 10 * 60 * 1000,
  /** One player can start at most one challenge per this interval (anti-spam on top of energy). */
  minIntervalMs: 5 * 1000,
  /** Battle records are kept this long for replays and clan war scoring, then pruned. */
  battleRetentionMs: 28 * 24 * 60 * 60 * 1000,
  /** Idempotency key format: the client sends a fresh random id per challenge attempt. */
  requestIdPattern: /^[A-Za-z0-9_-]{8,64}$/,
} as const;

export function isValidRequestId(value: unknown): value is string {
  return typeof value === "string" && CHALLENGE.requestIdPattern.test(value);
}

/** When a creature knocked out at `now` is healthy again. */
export function koUntilFrom(now: number): number {
  return now + KO_RECOVERY_MS;
}

export interface KoState {
  /** Status as of `now`: a KO whose time has passed reads as "home" (computed on read, no cron). */
  status: CreatureStatus;
  /** ISO time the KO ends, or null when the creature is not recovering. */
  koUntil: string | null;
  /** Milliseconds of recovery left (0 when healthy). */
  koRemainingMs: number;
}

/**
 * Effective KO state at `now`. A creature stored as `ko` whose `koUntil` has
 * passed is available again without any write. A `ko` row with no time is
 * treated as recovered (it can never be stuck forever).
 */
export function koStateAt(status: CreatureStatus, koUntil: string | null, now: number): KoState {
  if (status !== "ko") {
    return { status, koUntil: null, koRemainingMs: 0 };
  }
  const until = koUntil === null ? Number.NaN : Date.parse(koUntil);
  if (!Number.isFinite(until) || until <= now) {
    return { status: "home", koUntil: null, koRemainingMs: 0 };
  }
  return { status: "ko", koUntil: new Date(until).toISOString(), koRemainingMs: until - now };
}

/** "7h 59m", "12m", "45s": short countdown text for a KO timer. */
export function formatKoRemaining(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return "0s";
  }
  const totalSeconds = Math.ceil(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m`;
  }
  return `${totalSeconds}s`;
}

/** Battle hit points of a creature (ADR-0022): 10 + 2 x Vigor. */
export function battleMaxHp(stats: StatBlock): number {
  return BATTLE.baseHp + Math.max(0, stats.vigor) * BATTLE.hpPerVigor;
}

/** A guard's battle freshness at `now`: 1 at posting, fading linearly to 0 over 72h. */
export function postStrengthAt(postedAt: number, now: number): number {
  return guardContributionAt(1, postedAt, now);
}

export interface BattleLogFighter {
  id: string;
  side: BattleSide;
  speciesId: CreatureSpeciesId;
  maxHp: number;
}

/** [round, actor index, target index, damage, target HP after]; indices point into `fighters`. */
export type BattleLogHit = [number, number, number, number, number];

/**
 * Compact round-by-round battle log the extension replays. Fighters are the
 * attackers then the defenders, in battle input order.
 */
export interface BattleLog {
  v: number;
  winner: BattleSide;
  rounds: number;
  fighters: BattleLogFighter[];
  hits: BattleLogHit[];
}

export function toBattleLog(input: BattleInput, result: BattleResult): BattleLog {
  const fighters: BattleLogFighter[] = [
    ...input.attackers.map((c) => fighterOf(c, "attacker")),
    ...input.defenders.map((c) => fighterOf(c, "defender")),
  ];
  const index = new Map(fighters.map((fighter, i) => [fighter.id, i]));
  const hits: BattleLogHit[] = result.hits.map((hit) => [
    hit.round,
    index.get(hit.attackerId) ?? -1,
    index.get(hit.targetId) ?? -1,
    hit.damage,
    hit.targetHpAfter,
  ]);
  return { v: result.version, winner: result.winner, rounds: result.rounds, fighters, hits };
}

function fighterOf(combatant: Combatant, side: BattleSide): BattleLogFighter {
  return {
    id: combatant.creatureId,
    side,
    speciesId: combatant.speciesId,
    maxHp: battleMaxHp(combatant.stats),
  };
}

/** The stored battle input (seed kept separately) is enough to replay exactly. */
export interface StoredBattleInput {
  v: number;
  /**
   * How the combatants' v1 stats were made: absent for the stored 4-stat row
   * (before ADR-0040), else the STATS_BRIDGE version. Informational only: the
   * snapshot keeps the stats themselves, so replays never recompute them.
   */
  bridge?: number;
  denBiome: BattleInput["denBiome"];
  attackers: Combatant[];
  defenders: Combatant[];
}

export function toStoredBattleInput(input: BattleInput): StoredBattleInput {
  return {
    v: BATTLE_VERSION,
    denBiome: input.denBiome,
    attackers: input.attackers.map(copyCombatant),
    defenders: input.defenders.map(copyCombatant),
  };
}

function copyCombatant(c: Combatant): Combatant {
  const copy: Combatant = {
    creatureId: c.creatureId,
    speciesId: c.speciesId,
    stats: { ...c.stats },
  };
  if (c.postStrength !== undefined) {
    copy.postStrength = c.postStrength;
  }
  return copy;
}
