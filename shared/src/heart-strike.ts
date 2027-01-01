import { BIOMES } from "./constants";
import type { CreatureSpeciesId } from "./creature-species";
import { type Genes, wildTraining } from "./creature-stats";
import { SPAWN_TABLES } from "./encounter";
import { BLIGHT_SHARDS } from "./materials";
import { createRng } from "./rng";
import type { BiomeId } from "./types";
import { BLIGHT } from "./world/blight";

// Blight Heart strikes (ADR-0215, cohesion audit #14). A strike is a short
// server-authoritative battle on the v2 engine: the player's squad fights a
// Heart's defender squad and the damage feeds the Heart's shared HP. The Heart
// fights in three phases by HP; the last phase hits harder, so the whole week
// builds toward a finish. Everything here is pure: the Worker runs the battle
// with these numbers, Postgres applies them, and the extension previews them.

export const HEART_PHASE_IDS = [1, 2, 3] as const;
export type HeartPhase = (typeof HEART_PHASE_IDS)[number];

export const HEART_PHASES: Readonly<Record<HeartPhase, { name: string; line: string }>> = {
  1: { name: "Waking", line: "The Heart is waking. Its guards are few." },
  2: { name: "Raging", line: "The Heart is raging. Its guard is at full strength." },
  3: { name: "Last stand", line: "The Heart is cornered. Every strike lands harder now." },
};

export const HEART_STRIKE = {
  /** Energy per strike, the same as a Cleanse (ADR-0037). */
  energyCost: BLIGHT.cleanseCost,
  /** Minimum gap between strikes per player, the same as a Cleanse. */
  intervalMs: BLIGHT.cleanseIntervalMs,
  /** Strikes per UTC day per player, the same as a Cleanse. */
  dailyCap: BLIGHT.dailyCleanseCap,
  /** A lost battle still chips the Heart: base damage. */
  baseDamage: 6,
  /** Each defender knocked out adds this much damage. */
  perDefender: 4,
  /** A won battle adds this much damage on top. */
  winBonus: 4,
  /** Damage in basis points by the Heart's phase when the strike lands (phase 3: x1.5). */
  phaseDamageBp: { 1: 10_000, 2: 10_000, 3: 15_000 } as Readonly<Record<HeartPhase, number>>,
  /** Defenders in the Heart's squad by phase. */
  defenderCount: { 1: 2, 2: 3, 3: 3 } as Readonly<Record<HeartPhase, number>>,
  /** Defender level by phase (before the squad's small deterministic spread). */
  defenderLevel: { 1: 28, 2: 32, 3: 36 } as Readonly<Record<HeartPhase, number>>,
  /** Blightshards paid to every striker when the Heart breaks; paid once (crew 3's table, ADR-0145). */
  blightshards: BLIGHT_SHARDS.perHeartStrike,
  /** Most creatures one squad can bring. */
  maxSquad: 3,
} as const;

/** The Heart's phase from its shared HP: Waking above 2/3, Raging above 1/3, else Last stand. */
export function heartPhase(hp: number, maxHp: number): HeartPhase {
  if (!(maxHp > 0)) {
    return 3;
  }
  const safeHp = Math.max(0, hp);
  if (safeHp * 3 > maxHp * 2) {
    return 1;
  }
  if (safeHp * 3 > maxHp) {
    return 2;
  }
  return 3;
}

export function heartPhaseName(phase: HeartPhase): string {
  return HEART_PHASES[phase].name;
}

/** The seed the Heart's defender squad and battle are built from (stable for the week). */
export function heartStrikeSeed(heartId: number, week: number): string {
  return `heart:${heartId}:${week}`;
}

/** Combatant id of a Heart's defender; never a player's creature id. */
export function heartDefenderId(heartId: number, index: number): string {
  return `heart:${heartId}:${index}`;
}

export interface HeartDefender {
  id: string;
  speciesId: CreatureSpeciesId;
  level: number;
  genes: Genes;
  temperament: string;
}

/**
 * The Heart's defender squad for a phase: the biome's native species first,
 * then an uncommon pick, then a rare one, so a later phase faces a wider
 * squad. Deterministic for (heart, week, phase): the same battle replays the
 * same creatures.
 */
export function heartDefenders(input: {
  heartId: number;
  week: number;
  biome: BiomeId;
  phase: HeartPhase;
}): HeartDefender[] {
  const table = SPAWN_TABLES[input.biome];
  const count = HEART_STRIKE.defenderCount[input.phase];
  const rng = createRng(`heart-defenders:v1:${input.heartId}:${input.week}:${input.phase}`);
  const out: HeartDefender[] = [];
  for (let index = 0; index < count; index++) {
    const band = index === 0 ? table.common : index === 1 ? table.uncommon : table.rare;
    const speciesId = band[rng.nextInt(0, band.length)] as CreatureSpeciesId;
    const training = wildTraining(`heart:${input.heartId}:${input.week}:${index}`, "rare");
    const level = HEART_STRIKE.defenderLevel[input.phase] + rng.nextInt(0, 4) - 1;
    out.push({
      id: heartDefenderId(input.heartId, index),
      speciesId,
      level: Math.max(1, Math.min(50, level)),
      genes: training.genes,
      temperament: training.temperament,
    });
  }
  return out;
}

export interface HeartStrikeDamageInput {
  winner: "attacker" | "defender";
  /** Every creature knocked out in the battle, from the v2 result. */
  knockedOut: readonly string[];
  /** The squad's defender ids. */
  defenderIds: readonly string[];
  phase: HeartPhase;
}

/**
 * Damage one strike deals to the shared HP: base + per defender knocked out +
 * the win bonus, scaled by the phase multiplier (phase 3 x1.5). A lost battle
 * still chips the Heart, so every strike counts.
 */
export function heartStrikeDamage(input: HeartStrikeDamageInput): number {
  const down = input.defenderIds.filter((id) => input.knockedOut.includes(id)).length;
  const raw =
    HEART_STRIKE.baseDamage +
    HEART_STRIKE.perDefender * down +
    (input.winner === "attacker" ? HEART_STRIKE.winBonus : 0);
  const scaled = Math.floor((raw * HEART_STRIKE.phaseDamageBp[input.phase]) / 10_000);
  return Math.max(1, scaled);
}

/**
 * The story ordinal of a fallen Heart (#245): words for the first three, then
 * the numeric suffix English actually uses (4th, 11th-13th, 21st, 22nd, 23rd,
 * 101st, 111th). Mirrored in extension/src/heart-strike.ts, which keeps its
 * own copy so the side-panel bundle does not pay for the shared raid rules.
 */
export function heartOrdinal(n: number): string {
  if (n === 1) return "first";
  if (n === 2) return "second";
  if (n === 3) return "third";
  const lastTwo = n % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

/**
 * The season story beat of a broken Heart: so many Hearts have fallen this
 * season that the chapter number tells the player where the story stands.
 */
export function heartStoryBeat(chapter: number): string {
  const n = Math.max(1, Math.floor(Number.isFinite(chapter) ? chapter : 1));
  return `Season story, chapter ${n}: the ${heartOrdinal(n)} Blight Heart falls.`;
}

/** Plain-words line for the region naming ceremony when a Heart breaks. */
export function heartCeremonyText(input: {
  biome: BiomeId | string;
  region?: string | null;
  clanName?: string | null;
  chapter?: number | null;
}): string {
  const biome =
    typeof input.biome === "string" && Object.hasOwn(BIOMES, input.biome)
      ? BIOMES[input.biome as BiomeId].name
      : "wilds";
  const beat =
    typeof input.chapter === "number" && Number.isFinite(input.chapter) && input.chapter > 0
      ? ` ${heartStoryBeat(input.chapter)}`
      : "";
  if (input.region && input.clanName) {
    return `The ${input.clanName} clan named the freed ${biome} land ${input.region}.${beat}`;
  }
  return `The Blight Heart in the ${biome} broke.${beat}`;
}
