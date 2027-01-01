import { BIOMES } from "./constants";
import type { CreatureSpeciesId } from "./creature-species";
import { type Genes, wildTraining } from "./creature-stats";
import { SPAWN_TABLES } from "./encounter";
import type { HeartDefender, HeartPhase } from "./heart-strike";
import { createRng } from "./rng";
import type { BiomeId } from "./types";
import { BLIGHT_WEEK_HOURS } from "./world/blight";
import { HOUR_MS, worldHour } from "./world/clock";
import { WORLD_BIOMES } from "./worldmap";

// World bosses (ADR-0283, cohesion audit: the Blight's shared raid). One
// Heart-aligned boss rises in a biome for the last day of every Blight week.
// The boss's identity is a pure function of the week, so every Worker, the
// extension and Postgres agree without anyone rolling dice. A strike is a
// short battle on the v2 engine; its damage feeds the boss's shared HP, and
// when the boss falls every striker is paid once in the economies that already
// exist (Blightshards, Shells, a full energy bar) — no new currency.

export const WORLD_BOSS = {
  /** World hour of the Blight week when the boss arrives (the last day of seven). */
  openHour: 120,
  /** Hours the boss stays open before it sinks back into the Blight. */
  windowHours: 24,
  /** The boss's shared HP. */
  maxHp: 1_500,
  /** Energy per strike, the same as a Cleanse (ADR-0037). */
  energyCost: 2,
  /** Minimum gap between strikes per player, the same as a Cleanse. */
  intervalMs: 3_000,
  /** Strikes per UTC day per player while the boss is up. */
  dailyCap: 6,
  /** A lost battle still chips the boss: base damage. */
  baseDamage: 8,
  /** Each defender knocked out adds this much damage. */
  perDefender: 5,
  /** A won battle adds this much damage on top. */
  winBonus: 5,
  /** Damage in basis points by the boss's phase when the strike lands (phase 3: x1.5). */
  phaseDamageBp: { 1: 10_000, 2: 10_000, 3: 15_000 } as Readonly<Record<HeartPhase, number>>,
  /** Defenders in the boss's squad by phase (the v2 side fields at most three). */
  defenderCount: { 1: 3, 2: 3, 3: 3 } as Readonly<Record<HeartPhase, number>>,
  /** Defender level by phase (before the squad's small deterministic spread). */
  defenderLevel: { 1: 30, 2: 34, 3: 38 } as Readonly<Record<HeartPhase, number>>,
  /** Most creatures one squad can bring. */
  maxSquad: 3,
  /** Paid once to every striker when the boss falls, in existing economies only. */
  rewards: { blightshards: 40, shells: 30, topShards: 25 },
} as const;

/** The boss of each biome: a Heart-touched creature that leads the Blight there. */
export const WORLD_BOSS_NAMES: Readonly<Record<BiomeId, string>> = {
  swamp: "the Gloam Elder",
  bazaar: "the Brass Tyrant",
  caverns: "the Crystal Maw",
  reef: "the Tide Colossus",
  jungle: "the Vine Sovereign",
  highlands: "the Storm Peak",
};

export interface WorldBossRecord {
  week: number;
  biome: BiomeId;
  speciesId: CreatureSpeciesId;
  /** Plain-words name, e.g. "the Gloam Elder". */
  name: string;
  maxHp: number;
  /** World hours the boss is up (inclusive start, exclusive end). */
  opensAtHour: number;
  closesAtHour: number;
  /** The same window in epoch milliseconds. */
  opensAt: number;
  closesAt: number;
}

export type WorldBossStatus = "upcoming" | "open" | "defeated" | "closed";

/** The Blight week index of a moment, the same index the pulse's blight carries. */
export function worldBossWeekAt(nowMs: number): number {
  return Math.floor(worldHour(nowMs) / BLIGHT_WEEK_HOURS);
}

/** The world hours a boss stays up: the last day of the week `week`. */
export function worldBossWindow(week: number): { opensAtHour: number; closesAtHour: number } {
  const start = week * BLIGHT_WEEK_HOURS;
  return {
    opensAtHour: start + WORLD_BOSS.openHour,
    closesAtHour: start + WORLD_BOSS.openHour + WORLD_BOSS.windowHours,
  };
}

/**
 * The week's boss: its biome, species and name are drawn from the week index
 * alone, so every reader computes the same boss and Postgres stores the one the
 * Worker opened.
 */
export function worldBossFor(week: number): WorldBossRecord {
  const safeWeek = Math.max(0, Math.floor(Number.isFinite(week) ? week : 0));
  const rng = createRng(`world-boss:v1:${safeWeek}`);
  const biome = WORLD_BIOMES[rng.nextInt(0, WORLD_BIOMES.length)] as BiomeId;
  const rare = SPAWN_TABLES[biome].rare;
  const speciesId = rare[rng.nextInt(0, rare.length)] as CreatureSpeciesId;
  const window = worldBossWindow(safeWeek);
  return {
    week: safeWeek,
    biome,
    speciesId,
    name: WORLD_BOSS_NAMES[biome],
    maxHp: WORLD_BOSS.maxHp,
    ...window,
    opensAt: window.opensAtHour * HOUR_MS,
    closesAt: window.closesAtHour * HOUR_MS,
  };
}

/** Where the boss stands at `nowMs`, given its hp and when it fell (if it did). */
export function worldBossStatus(
  boss: Pick<WorldBossRecord, "opensAt" | "closesAt">,
  nowMs: number,
  defeatedAt: number | null = null,
): WorldBossStatus {
  if (defeatedAt !== null) {
    return "defeated";
  }
  if (nowMs < boss.opensAt) {
    return "upcoming";
  }
  if (nowMs >= boss.closesAt) {
    return "closed";
  }
  return "open";
}

/** Plain-words line for the boss card: what it is doing and how much HP is left. */
export function worldBossLine(
  boss: WorldBossRecord,
  nowMs: number,
  hp: number = boss.maxHp,
  defeatedAt: number | null = null,
): string {
  const biome = BIOMES[boss.biome].name;
  const status = worldBossStatus(boss, nowMs, defeatedAt);
  if (status === "defeated") {
    return `${boss.name} was brought down.`;
  }
  if (status === "closed") {
    return `${boss.name} sank back into the Blight. It returns next week.`;
  }
  if (status === "upcoming") {
    const hours = Math.max(1, Math.ceil((boss.opensAt - nowMs) / HOUR_MS));
    return `${boss.name} reaches the ${biome} in ${hours} h.`;
  }
  return `${boss.name} is rampaging in the ${biome}: ${Math.max(0, hp)} of ${boss.maxHp} HP left.`;
}

/** A strike's plain-words result line for the battle screen. */
export function worldBossStrikeLine(damage: number, broke: boolean, boss: WorldBossRecord): string {
  if (broke) {
    return `${boss.name} falls. Every striker is paid.`;
  }
  return `You dealt ${damage} damage to ${boss.name}.`;
}

/** What one striker is paid when the boss falls: existing economies only. */
export function worldBossRewards(top = false): { blightshards: number; shells: number } {
  return {
    blightshards: WORLD_BOSS.rewards.blightshards + (top ? WORLD_BOSS.rewards.topShards : 0),
    shells: WORLD_BOSS.rewards.shells,
  };
}

/** Plain-words reward line for the toast after the boss falls. */
export function worldBossRewardLine(rewards: { blightshards: number; shells: number }): string {
  return `You earned ${rewards.blightshards} Blightshards and ${rewards.shells} Shells.`;
}

/** Combatant id of one of the boss's defenders; never a player's creature id. */
export function worldBossDefenderId(week: number, index: number): string {
  return `boss:${week}:${index}`;
}

/**
 * The boss's defender squad for a phase: the biome's native species first,
 * then the uncommon band, then a rare one, so a later phase faces a wider
 * squad. Deterministic for (week, phase): the same battle replays the same
 * creatures.
 */
export function worldBossDefenders(input: {
  week: number;
  biome: BiomeId;
  phase: HeartPhase;
}): HeartDefender[] {
  const table = SPAWN_TABLES[input.biome];
  const count = WORLD_BOSS.defenderCount[input.phase];
  const rng = createRng(`world-boss-defenders:v1:${input.week}:${input.phase}`);
  const out: HeartDefender[] = [];
  for (let index = 0; index < count; index++) {
    const band = index === 0 ? table.common : index === 1 ? table.uncommon : table.rare;
    const speciesId = band[rng.nextInt(0, band.length)] as CreatureSpeciesId;
    const training: { genes: Genes; temperament: string } = wildTraining(
      `boss:${input.week}:${index}`,
      "rare",
    );
    const level = WORLD_BOSS.defenderLevel[input.phase] + rng.nextInt(0, 4) - 1;
    out.push({
      id: worldBossDefenderId(input.week, index),
      speciesId,
      level: Math.max(1, Math.min(50, level)),
      genes: training.genes,
      temperament: training.temperament,
    });
  }
  return out;
}

export interface WorldBossDamageInput {
  winner: "attacker" | "defender";
  /** Every creature knocked out in the battle, from the v2 result. */
  knockedOut: readonly string[];
  /** The squad's defender ids. */
  defenderIds: readonly string[];
  phase: HeartPhase;
}

/**
 * Damage one strike deals to the boss's shared HP: base + per defender knocked
 * out + the win bonus, scaled by the phase multiplier (phase 3 x1.5). A lost
 * battle still chips the boss, so every strike counts.
 */
export function worldBossDamage(input: WorldBossDamageInput): number {
  const down = input.defenderIds.filter((id) => input.knockedOut.includes(id)).length;
  const raw =
    WORLD_BOSS.baseDamage +
    WORLD_BOSS.perDefender * down +
    (input.winner === "attacker" ? WORLD_BOSS.winBonus : 0);
  const scaled = Math.floor((raw * WORLD_BOSS.phaseDamageBp[input.phase]) / 10_000);
  return Math.max(1, scaled);
}
