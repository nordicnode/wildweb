import { BIOMES } from "./constants";
import type { CreatureSpeciesId } from "./creature-species";
import { type Genes, wildTraining } from "./creature-stats";
import { SPAWN_TABLES } from "./encounter";
import type { HeartDefender } from "./heart-strike";
import { createRng } from "./rng";
import {
  TITAN,
  type TitanLootTier,
  type TitanPhase,
  type TitanPreviousOutcome,
  titanContribution,
  titanHpMax,
  titanLootTier,
} from "./titan";
import type { BiomeId } from "./types";
import { BLIGHT_WEEK_HOURS } from "./world/blight";
import { HOUR_MS, worldHour } from "./world/clock";
import { WORLD_BIOMES } from "./worldmap";

// World boss v1, the Titan Hunt core (ADR-0573; ported from the unmerged
// feat/world-boss ADR-0283 and aligned with docs/design/titans.md act 2).
// One boss rises in a biome for the last three days of every Blight week (the v1
// hunt window; the Wed-Sat Capital calendar is a later slice). Its identity
// is a pure function of the week, so every Worker, the extension and
// Postgres agree without anyone rolling dice. A strike is a short battle on
// the v2 engine; its damage feeds one shared HP pool through the Titan
// rules (shared/src/titan.ts: turnout-scaled HP, phases, the Bulwark
// shield, the daily cap),
// and when the boss falls each striker is paid once, on their own actions
// (personal loot tiers, never damage, no top-striker bonus), in the
// economies that already exist (Blightshards, Shells, an egg at T3, a full
// energy bar) — no new currency. Nothing here knows a site, domain or URL
// (ADR-0043).

export const WORLD_BOSS = {
  /**
   * World hour of the Blight week when the boss arrives: the last three
   * days of seven, like the act-2 Hunt (Wed-Sat). Three days is also what
   * makes the T3 tier reachable under the 6-a-day cap (10 actions).
   */
  openHour: 96,
  /** Hours the boss stays open before it sinks back into the Blight. */
  windowHours: 72,
  /**
   * The shared HP pool is turnout-scaled (titanHpMax, titans.md 3.4), never
   * fixed: these are only the sane bounds SQL also clamps to, so a tiny
   * turnout still gets a boss worth striking and a huge one cannot mint an
   * unkillable pool from a caller bug.
   */
  minHp: 500,
  hpCap: 2_000_000,
  /** Energy per strike bout (titans.md 3.3). */
  energyCost: TITAN.strikeEnergyCost,
  /** Minimum gap between strikes per player, the same as a Cleanse. */
  intervalMs: 3_000,
  /** Titan actions per UTC day per player, same for every account (3.3). */
  dailyCap: TITAN.dailyActionCap,
  /** A lost battle still chips the boss: base damage. */
  baseDamage: 8,
  /** Each defender knocked out adds this much damage. */
  perDefender: 5,
  /** A won battle adds this much damage on top. */
  winBonus: 5,
  /**
   * First-hunt median bout damage estimate for titanHpMax, from the damage
   * formula above: a lost bout that downs one defender (base + perDefender).
   * Once a hunt has run, the server feeds last week's real median instead.
   */
  medianBoutDamage: 13,
  /** Defenders in the boss's squad by Titan phase (the v2 side fields at most three). */
  defenderCount: { awakening: 3, bulwark: 3, frenzy: 3, defeated: 3 } as Readonly<
    Record<TitanPhase, number>
  >,
  /** Defender level by Titan phase (before the squad's small deterministic spread). */
  defenderLevel: { awakening: 30, bulwark: 34, frenzy: 38, defeated: 38 } as Readonly<
    Record<TitanPhase, number>
  >,
  /** Most creatures one squad can bring. */
  maxSquad: 3,
  /**
   * The chest per loot tier (T1/T2/T3), paid once per striker when the boss
   * falls, in existing economies only; the T3 row is the hard per-player cap
   * for one boss, however much damage was dealt. ADR-0704: Blightshards are
   * a cleanse trickle (1 per cleanse, BLIGHT_SHARDS.perCleanse) whose only
   * sink is the purifier (1 shard a craft), so the chest pays 6/12/20 shards
   * — not the old 40/80/120, which minted 120 purifiers a week — and moves
   * the value into Shells (40/65/90) and a guaranteed egg at T3 (the
   * titans.md 3.5 pity guarantee, made deterministic for the v1 chest).
   * ADR-0705: the T3 chest also pays one technique scroll ("any").
   */
  rewards: [
    { blightshards: 6, shells: 40, egg: false, scroll: null },
    { blightshards: 12, shells: 65, egg: false, scroll: null },
    { blightshards: 20, shells: 90, egg: true, scroll: "any" },
  ],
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
 * Worker opened. `maxHp` is the turnout-sized pool (worldBossHpMax) once the
 * server has sized it; 0 means unsized — turnout unknown, do not spawn.
 */
export function worldBossFor(week: number, maxHp = 0): WorldBossRecord {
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
    maxHp: Number.isFinite(maxHp) ? Math.max(0, Math.floor(maxHp)) : 0,
    ...window,
    opensAt: window.opensAtHour * HOUR_MS,
    closesAt: window.closesAtHour * HOUR_MS,
  };
}

/**
 * The shared HP pool for this week's turnout (titans.md 3.4, ADR-0572):
 * `titanHpMax` — active players in the last 7 days x 4 attempts x median
 * bout damage x 0.65, +15% after an early kill, -15% after a survival or a
 * Calm start — clamped to WORLD_BOSS.minHp..hpCap. Returns 0 when turnout
 * is unknown (no active players), and the server must not spawn then. A
 * missing median (the first hunt) falls back to the shared estimate from
 * the damage formula; after that the server passes last week's real median.
 */
export function worldBossHpMax(input: {
  activePlayers7d: number;
  medianBoutDamage?: number | null;
  previousOutcome?: TitanPreviousOutcome | null;
  calm?: boolean;
}): number {
  const median =
    input.medianBoutDamage != null &&
    Number.isFinite(input.medianBoutDamage) &&
    input.medianBoutDamage > 0
      ? input.medianBoutDamage
      : WORLD_BOSS.medianBoutDamage;
  const hp = titanHpMax({
    activePlayers7d: input.activePlayers7d,
    medianBoutDamage: median,
    previousOutcome: input.previousOutcome ?? null,
    ...(input.calm ? { calm: true } : {}),
  });
  if (hp === 0) {
    return 0;
  }
  return Math.min(WORLD_BOSS.hpCap, Math.max(WORLD_BOSS.minHp, hp));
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
  if (!(boss.maxHp > 0)) {
    return `${boss.name} is gathering strength in the ${biome}.`;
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

/** What one striker is paid when the boss falls, by their own loot tier. */
export interface WorldBossReward {
  blightshards: number;
  shells: number;
  /** A guaranteed egg of the boss's species (T3 only, ADR-0704). */
  egg: boolean;
  /** Scroll draw the chest pays (ADR-0705): only the T3 chest, "any". */
  scroll: "any" | null;
}

export function worldBossRewards(tier: TitanLootTier = 1): WorldBossReward {
  const scale = Math.max(0, Math.min(3, Math.floor(tier)));
  if (scale === 0) {
    return { blightshards: 0, shells: 0, egg: false, scroll: null };
  }
  const chest = WORLD_BOSS.rewards[scale - 1] as WorldBossReward;
  return {
    blightshards: chest.blightshards,
    shells: chest.shells,
    egg: chest.egg,
    scroll: chest.scroll,
  };
}

/**
 * One player's reward for this boss (titans.md 3.5): the tier counts their
 * actions, never their damage, and accounts under 3 days old earn T1 only.
 * The amount is capped at the T3 chest however many actions they took.
 */
export function worldBossRewardFor(input: { actions: number; accountAgeDays: number }): {
  tier: TitanLootTier;
} & WorldBossReward {
  const tier = titanLootTier(input);
  return { tier, ...worldBossRewards(tier) };
}

/** Plain-words reward line for the toast after the boss falls. */
export function worldBossRewardLine(rewards: {
  blightshards: number;
  shells: number;
  /** Guaranteed egg at T3 (ADR-0704). */
  egg?: boolean;
  /** "any" on the T3 preview, the paid scroll id on a claim, null/absent otherwise. */
  scroll?: string | null;
  /** 20 when the shelf already held every scroll (ADR-0705). */
  scrollShells?: number;
}): string {
  const parts = [`${rewards.blightshards} Blightshards`, `${rewards.shells} Shells`];
  if (rewards.egg) {
    parts.push("an egg");
  }
  if (rewards.scroll) {
    parts.push("a technique scroll");
  } else if ((rewards.scrollShells ?? 0) > 0) {
    parts.push(`${rewards.scrollShells} Shells instead of a scroll`);
  }
  const list =
    parts.length > 2
      ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`
      : parts.join(" and ");
  return `You earned ${list}.`;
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
  phase: TitanPhase;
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
  phase: TitanPhase;
}

/**
 * Damage one strike deals to the boss's shared HP: base + per defender
 * knocked out + the win bonus, then the Titan contribution rules (3.4) —
 * a quarter through the Bulwark shield until a Ward meter exists to fill
 * it (support roles are a later slice), nothing once defeated. A lost
 * battle still chips the boss, so every strike counts. Reach is full:
 * the server never asks where the player is browsing (ADR-0043), so the
 * Far Echo modifier is not applied in v1.
 */
export function worldBossDamage(input: WorldBossDamageInput): number {
  const down = input.defenderIds.filter((id) => input.knockedOut.includes(id)).length;
  const raw =
    WORLD_BOSS.baseDamage +
    WORLD_BOSS.perDefender * down +
    (input.winner === "attacker" ? WORLD_BOSS.winBonus : 0);
  return titanContribution({ rawDamage: raw, phase: input.phase, reach: "biome" });
}
