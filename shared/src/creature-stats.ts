import temperamentsJson from "../../data/temperaments.json";
import { koStateAt } from "./challenge";
import type { RarityTier } from "./encounter";
import { createRng } from "./rng";
import { speciesBaseStats7 } from "./species-stats";
import { BASE_STAT_RULES, STAT7_KEYS, type Stat7Key, type Stats7 } from "./species-stats-rules";
import type { CreatureStatus } from "./types";

// Creature depth D2 (ADR-0040): genes, temperaments, training points, levels
// and the final seven-stat formula. Pure integer maths (a floor at every step,
// design 4.7), so the Worker, the extension and tests always agree. Stats are
// derived on read from what the creature row stores (genes, temperament, tp,
// xp) and its species' base spread; they are never stored, so a balance patch
// needs no data migration.

export const CREATURE_STATS = {
  geneMin: 0,
  geneMax: 15,
  /** Training points: per-stat and total caps (design 4.4). */
  tpPerStat: 40,
  tpTotal: 120,
  /** Training points every level-up pays (ADR-0141): 2 per level, alongside 1 per battle. */
  tpPerLevel: 2,
  levelMin: 1,
  levelMax: 50,
  /** Highest value any non-HP stat can reach (base 120, gene 15, 40 TP, +10%, L50 = 165). */
  statCap: 170,
  /** Highest Vigor (HP) value (base 120, gene 15, 40 TP, L50 = 205). */
  hpCap: 210,
  /** Highest Stamina value (base 120, gene 15, 40 TP, L50 = 52). */
  staminaCap: 60,
  /** Chance per bred egg that one gene re-rolls (design 4.3). */
  mutationRate: 0.02,
  /** Chance a bred egg takes a parent's temperament (else it is rolled). */
  temperamentInheritRate: 0.5,
} as const;

// ---------------------------------------------------------------- genes

export type Genes = Stats7;

/** Genes are stored as 7 lowercase hex digits in STAT7_KEYS order ("8a3f0c2"). */
export const GENES_PATTERN = /^[0-9a-f]{7}$/;

export function encodeGenes(genes: Genes): string {
  return STAT7_KEYS.map((key) => {
    const g = genes[key];
    if (!Number.isInteger(g) || g < CREATURE_STATS.geneMin || g > CREATURE_STATS.geneMax) {
      throw new RangeError(`gene ${key} must be an integer 0-15, got ${g}`);
    }
    return g.toString(16);
  }).join("");
}

/** Parses stored genes; null for anything that is not exactly 7 hex digits. */
export function decodeGenes(text: unknown): Genes | null {
  if (typeof text !== "string" || !GENES_PATTERN.test(text)) {
    return null;
  }
  const genes = {} as Genes;
  STAT7_KEYS.forEach((key, i) => {
    genes[key] = Number.parseInt(text[i] as string, 16);
  });
  return genes;
}

export type GeneGrade = { letter: "D" | "C" | "B" | "A" | "S"; name: string };

/** Letter grade of a gene (design 4.3: Dull 0-3, Fair 4-7, Good 8-11, Bright 12-14, Perfect 15). */
export function geneGrade(gene: number): GeneGrade {
  if (gene >= 15) return { letter: "S", name: "Perfect" };
  if (gene >= 12) return { letter: "A", name: "Bright" };
  if (gene >= 8) return { letter: "B", name: "Good" };
  if (gene >= 4) return { letter: "C", name: "Fair" };
  return { letter: "D", name: "Dull" };
}

// ---------------------------------------------------------- temperaments

export interface Temperament {
  id: string;
  name: string;
  /** Stat raised by 10%, or null (Steady). */
  up: Exclude<Stat7Key, "vigor"> | null;
  /** Stat lowered by 10%, or null (Steady). */
  down: Exclude<Stat7Key, "vigor"> | null;
}

export class TemperamentError extends Error {}

/** Validates data/temperaments.json: 13 entries, unique ids, distinct non-Vigor up/down pairs. */
export function parseTemperaments(raw: unknown): readonly Temperament[] {
  const list = (raw as { temperaments?: unknown })?.temperaments;
  if (!Array.isArray(list) || list.length !== 13) {
    throw new TemperamentError("temperaments.json: needs exactly 13 temperaments");
  }
  const seenIds = new Set<string>();
  const seenPairs = new Set<string>();
  let neutral = 0;
  const out: Temperament[] = [];
  for (const item of list as Array<Partial<Temperament>>) {
    const { id, name, up, down } = item;
    if (typeof id !== "string" || !/^[a-z]+$/.test(id) || seenIds.has(id)) {
      throw new TemperamentError(`temperaments.json: bad or duplicate id ${String(id)}`);
    }
    if (typeof name !== "string" || name.length === 0) {
      throw new TemperamentError(`temperaments.json: ${id} needs a name`);
    }
    if (up === null && down === null) {
      neutral += 1;
    } else {
      const ok = (s: unknown) =>
        typeof s === "string" && s !== "vigor" && (STAT7_KEYS as readonly string[]).includes(s);
      if (!ok(up) || !ok(down) || up === down) {
        throw new TemperamentError(`temperaments.json: ${id} needs two distinct non-Vigor stats`);
      }
      const pair = `${up}>${down}`;
      if (seenPairs.has(pair)) {
        throw new TemperamentError(`temperaments.json: ${id} repeats ${pair}`);
      }
      seenPairs.add(pair);
    }
    seenIds.add(id);
    out.push({ id, name, up: up ?? null, down: down ?? null } as Temperament);
  }
  if (neutral !== 1) {
    throw new TemperamentError("temperaments.json: exactly one neutral temperament");
  }
  return out;
}

export const TEMPERAMENTS: readonly Temperament[] = parseTemperaments(temperamentsJson);
export const TEMPERAMENT_IDS: readonly string[] = TEMPERAMENTS.map((t) => t.id);
const TEMPERAMENT_BY_ID = new Map(TEMPERAMENTS.map((t) => [t.id, t]));
export const NEUTRAL_TEMPERAMENT = (TEMPERAMENTS.find((t) => t.up === null) as Temperament).id;

export function isTemperamentId(value: unknown): value is string {
  return typeof value === "string" && TEMPERAMENT_BY_ID.has(value);
}

export function getTemperament(id: string): Temperament {
  return TEMPERAMENT_BY_ID.get(id) ?? (TEMPERAMENT_BY_ID.get(NEUTRAL_TEMPERAMENT) as Temperament);
}

// ------------------------------------------------------- training points

export type TrainingPoints = Stats7;

export function emptyTraining(): TrainingPoints {
  return { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 };
}

/** Reads stored training points; unknown keys are dropped, bad values read as 0, each capped. */
export function normaliseTraining(raw: unknown): TrainingPoints {
  const tp = emptyTraining();
  if (typeof raw !== "object" || raw === null) {
    return tp;
  }
  for (const key of STAT7_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "number" && Number.isInteger(value) && value > 0) {
      tp[key] = Math.min(CREATURE_STATS.tpPerStat, value);
    }
  }
  return tp;
}

export function trainingTotal(tp: TrainingPoints): number {
  return STAT7_KEYS.reduce((sum, key) => sum + tp[key], 0);
}

export type TrainRefusal =
  "invalid_stat" | "invalid_points" | "no_points" | "stat_cap" | "total_cap";

/** Server-side check of a TP assignment (mirrored by the train_creature SQL function). */
export function checkTraining(
  tp: TrainingPoints,
  unspent: number,
  stat: unknown,
  points: unknown,
): TrainRefusal | null {
  if (typeof stat !== "string" || !(STAT7_KEYS as readonly string[]).includes(stat)) {
    return "invalid_stat";
  }
  if (
    typeof points !== "number" ||
    !Number.isInteger(points) ||
    points < 1 ||
    points > CREATURE_STATS.tpPerStat
  ) {
    return "invalid_points";
  }
  if (points > unspent) return "no_points";
  if (tp[stat as Stat7Key] + points > CREATURE_STATS.tpPerStat) return "stat_cap";
  if (trainingTotal(tp) + points > CREATURE_STATS.tpTotal) return "total_cap";
  return null;
}

// --------------------------------------------------------------- levels

/**
 * XP to go from `level` to `level + 1`: round(6 * L^1.5), doubled from 40 to 49
 * (the soft cap: 40 to 50 takes about as long as 1 to 40). ADR-0040 scales the
 * design's 12 * L^1.6 curve down to what energy-limited play earns.
 */
export function xpToNext(level: number): number {
  if (
    !Number.isInteger(level) ||
    level < CREATURE_STATS.levelMin ||
    level >= CREATURE_STATS.levelMax
  ) {
    return 0;
  }
  const base = Math.round(6 * level ** 1.5);
  return level >= 40 ? base * 2 : base;
}

const XP_TABLE: readonly number[] = (() => {
  // XP_TABLE[L] = total XP needed to reach level L (XP_TABLE[1] = 0).
  const table = [0, 0];
  for (let level = 1; level < CREATURE_STATS.levelMax; level++) {
    table.push((table[level] as number) + xpToNext(level));
  }
  return table;
})();

/** Total XP at which a creature reaches `level` (clamped to 1-50). */
export function xpForLevel(level: number): number {
  const l = Math.min(CREATURE_STATS.levelMax, Math.max(CREATURE_STATS.levelMin, Math.floor(level)));
  return XP_TABLE[l] as number;
}

/** Lifetime XP that reaches level 50; stored XP is capped here. */
export const XP_MAX = xpForLevel(CREATURE_STATS.levelMax);

export function levelForXp(xp: number): number {
  const total = Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0;
  let level = CREATURE_STATS.levelMin;
  while (level < CREATURE_STATS.levelMax && total >= (XP_TABLE[level + 1] as number)) {
    level += 1;
  }
  return level;
}

export interface LevelProgress {
  level: number;
  /** XP earned inside the current level. */
  into: number;
  /** XP the current level needs in total (0 at level 50). */
  needed: number;
}

export function levelProgress(xp: number): LevelProgress {
  const total = Math.min(XP_MAX, Math.max(0, Math.floor(Number.isFinite(xp) ? xp : 0)));
  const level = levelForXp(total);
  return { level, into: total - xpForLevel(level), needed: xpToNext(level) };
}

/**
 * XP and TP each action grants (ADR-0040). Every source already costs energy or
 * needs a battle, so energy caps how fast anyone levels. Scouting and catching
 * feed the player's partner (their starter); guarding feeds the guard; battles
 * feed everyone who fought.
 */
export const XP_AWARDS = {
  scout: { xp: 10, tp: 0 },
  catchCaught: { xp: 25, tp: 0 },
  catchEscaped: { xp: 10, tp: 0 },
  guardPosted: { xp: 15, tp: 0 },
  guardRefreshed: { xp: 5, tp: 0 },
  battleWin: { xp: 40, tp: 1 },
  /** Losing still pays 60% (design 4.6): KO is never a total waste. */
  battleLoss: { xp: 24, tp: 1 },
  /** A den's guards held it against a challenge (ADR-0155). */
  denHeld: { xp: 12, tp: 0 },
  /** Largest single award the database accepts (award_progress). */
  maxXp: 200,
  maxTp: 3,
} as const;

/** Where XP comes from. Quests (migration 0015) and later systems add sources here. */
export type XpSource =
  | "scout"
  | "catchCaught"
  | "catchEscaped"
  | "guardPosted"
  | "guardRefreshed"
  | "battleWin"
  | "battleLoss"
  | "denHeld"
  | "quest"
  | "care"
  /** Camp XP: the share every healthy teammate earns when the partner earns XP (ADR-0140). */
  | "camp";

/** Default XP/TP per source; sources without a default (quest, care, camp) need an explicit amount. */
export function defaultGrant(source: XpSource): { xp: number; tp: number } {
  switch (source) {
    case "scout":
    case "catchCaught":
    case "catchEscaped":
    case "guardPosted":
    case "guardRefreshed":
    case "battleWin":
    case "battleLoss":
    case "denHeld":
      return { ...XP_AWARDS[source] };
    default:
      return { xp: 0, tp: 0 };
  }
}

// ---------------------------------------------------- whole-team camp XP

/**
 * Whole-team progression (cohesion audit #3, ADR-0140). The partner keeps 100%
 * of scout, catch and quest XP; every other healthy team member earns this
 * share of the same award as "camp XP". 40% is the audit's number: enough that
 * a second and third creature grow alongside the partner (battle v2 fights
 * with a squad of three) without making the partner optional.
 */
export const CAMP_XP_SHARE = 0.4;

/** Camp XP for a partner award of `partnerXp`: 40% of it, a whole number, never below 0. */
export function campXpFor(partnerXp: number): number {
  if (!Number.isFinite(partnerXp) || partnerXp <= 0) {
    return 0;
  }
  return Math.round(partnerXp * CAMP_XP_SHARE);
}

/** One team member as far as camp XP cares: who they are, whether they are healthy. */
export interface CampMember {
  id: string;
  status: string;
  koUntil?: string | null;
  /** Used to find the partner (first: the oldest creature is the starter). */
  createdAt?: string;
}

/** True when a team member is not knocked out at `nowMs` (a recovered KO counts as healthy). */
export function isHealthyAt(
  member: Pick<CampMember, "status" | "koUntil">,
  nowMs: number,
): boolean {
  return koStateAt(member.status as CreatureStatus, member.koUntil ?? null, nowMs).status !== "ko";
}

export interface CampAwardsInput {
  /** The player's creatures (any order). */
  roster: readonly CampMember[];
  /** The partner who earned the full award: never paid camp XP on top. */
  partnerId: string;
  /** The partner's clamped award (100%); camp XP is 40% of it. */
  partnerXp: number;
  /** Creatures left out of camp XP (a creature caught by this very action). */
  excludeIds?: readonly string[] | undefined;
  nowMs: number;
}

/**
 * Camp XP awards for a partner XP event (ADR-0140): every healthy team member
 * except the partner earns 40% of the partner's award ("camp" source, no TP).
 * KO'd members earn nothing until they recover. The partner's own award is
 * granted separately (`{ partner: true }`), so nobody is ever paid twice.
 */
export function campAwards(input: CampAwardsInput): ProgressAward[] {
  const share = campXpFor(input.partnerXp);
  if (share === 0) {
    return [];
  }
  const excluded = new Set([input.partnerId, ...(input.excludeIds ?? [])]);
  const awards: ProgressAward[] = [];
  for (const member of input.roster) {
    if (excluded.has(member.id) || !isHealthyAt(member, input.nowMs)) {
      continue;
    }
    awards.push(progressAward({ creatureId: member.id }, "camp", { xp: share, tp: 0 }));
  }
  return awards;
}

/** Who an award goes to: a named creature, or the player's partner (starter, else oldest). */
export type AwardTarget = { creatureId: string } | { partner: true };

/** One award, as the Worker sends it to the award_progress RPC. */
export interface ProgressAward {
  target: AwardTarget;
  source: XpSource;
  xp: number;
  tp: number;
}

function clampInt(value: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(0, Math.floor(value))) : 0;
}

/**
 * Builds an award for `source`, using its default XP/TP unless `amount`
 * overrides them, clamped to what award_progress accepts (0-200 XP, 0-3 TP).
 * New reward sources (quests, bounties) normally call the Worker's
 * `grantXp(repository, userId, creature, source, amount)` (server/src/progress.ts),
 * which builds the award here and applies it through award_progress.
 */
export function progressAward(
  target: AwardTarget,
  source: XpSource,
  amount?: { xp?: number; tp?: number },
): ProgressAward {
  const base = defaultGrant(source);
  return {
    target,
    source,
    xp: clampInt(amount?.xp ?? base.xp, XP_AWARDS.maxXp),
    tp: clampInt(amount?.tp ?? base.tp, XP_AWARDS.maxTp),
  };
}

/** A creature's progress after award_progress applied an award (the RPC's answer). */
export interface ProgressUpdate {
  creatureId: string;
  /** Lifetime XP after the award. */
  xp: number;
  tpUnspent: number;
  /** Level derived from `xp`. */
  level: number;
}

export interface XpGrantResult {
  xp: number;
  tpUnspent: number;
  level: number;
  previousLevel: number;
  levelsGained: number;
  /** XP and TP actually added after the caps. */
  addedXp: number;
  addedTp: number;
}

/**
 * Pure preview of granting XP (and TP) to a creature, with exactly the clamps
 * award_progress applies in Postgres: at most 200 XP and 3 TP per grant, 2 TP
 * (CREATURE_STATS.tpPerLevel) for every level gained, XP capped at level 50, TP
 * capped so assigned + unspent stays within 120. Use it to show "+40 XP, level
 * up!" or to test a reward table; the stored values only change through the
 * award_progress RPC.
 */
export function grantXp(
  creature: CreatureProgressFields,
  source: XpSource,
  amount?: number | { xp?: number; tp?: number },
): XpGrantResult {
  const award = progressAward(
    { partner: true },
    source,
    typeof amount === "number" ? { xp: amount } : amount,
  );
  const before = readProgress(creature);
  const xp = Math.min(XP_MAX, before.xp + award.xp);
  const level = levelForXp(xp);
  // Every level-up pays training points too (ADR-0141), mirroring award_progress.
  const levelTp = CREATURE_STATS.tpPerLevel * Math.max(0, level - before.level);
  const room = Math.max(0, CREATURE_STATS.tpTotal - trainingTotal(before.tp));
  const tpUnspent = Math.min(room, before.tpUnspent + award.tp + levelTp);
  return {
    xp,
    tpUnspent,
    level,
    previousLevel: before.level,
    levelsGained: level - before.level,
    addedXp: xp - before.xp,
    addedTp: Math.max(0, tpUnspent - before.tpUnspent),
  };
}

// -------------------------------------------------------- stat formula

export interface StatProfile {
  speciesId: string;
  genes: Genes;
  temperament: string;
  tp: TrainingPoints;
  level: number;
  /**
   * The genome's size gene (ADR-0038, 0-3; founders are 2). Optional: absent
   * reads as 2, no lean. See `sizeLean`.
   */
  size?: number | null;
  /** Evolution stage (ADR-0176): 0 base form, 1 evolved (+10% on every stat). */
  stage?: number | null;
}

/** Base points moved from Wits to Vigor per size step above 2 (and back below it). */
export const SIZE_LEAN_STEP = 3;

/**
 * The genome's body size leans the species' base spread (ADR-0040): a bigger
 * creature is sturdier and slower-witted, a smaller one the reverse. Zero-sum
 * on the base (Vigor +3 / Wits -3 per step from the founder size 2), so size
 * changes a creature's shape, never its total. Size 0: Vigor -6, Wits +6;
 * size 3: Vigor +3, Wits -3.
 */
export function sizeLean(size: number | null | undefined): number {
  return isSizeGene(size) ? (size - 2) * SIZE_LEAN_STEP : 0;
}

function isSizeGene(size: unknown): size is number {
  return typeof size === "number" && Number.isInteger(size) && size >= 0 && size <= 3;
}

/** A species' base spread with the size lean applied, each stat kept within 20-120. */
export function leanedBase(base: Stats7, size: number | null | undefined): Stats7 {
  const lean = sizeLean(size);
  if (lean === 0) {
    return base;
  }
  return {
    ...base,
    vigor: Math.min(BASE_STAT_RULES.max, Math.max(BASE_STAT_RULES.min, base.vigor + lean)),
    wits: Math.min(BASE_STAT_RULES.max, Math.max(BASE_STAT_RULES.min, base.wits - lean)),
  };
}

function clampLevel(level: number): number {
  if (!Number.isFinite(level)) return CREATURE_STATS.levelMin;
  return Math.min(CREATURE_STATS.levelMax, Math.max(CREATURE_STATS.levelMin, Math.floor(level)));
}

function clampGene(g: number): number {
  if (!Number.isFinite(g)) return 0;
  return Math.min(CREATURE_STATS.geneMax, Math.max(CREATURE_STATS.geneMin, Math.floor(g)));
}

/**
 * Final stats (design 4.7), all integer:
 *   Vigor   = floor((2B + 2G + floor(TP/2)) * L / 100) + L + 10
 *   Stamina = 10 + floor((B + 2G + floor(TP/2)) * L / 200)
 *   Other   = floor((floor((2B + 2G + floor(TP/2)) * L / 100) + 5) * T), T = 1.1 / 1.0 / 0.9
 * Temperament is applied as floor(x * 11 / 10) or floor(x * 9 / 10). Every
 * value is clamped under its cap. B is the species base after the genome's
 * size lean (`leanedBase`). `computeStats` returns null for an unknown species.
 */
export function computeStatsFrom(
  speciesBase: Stats7,
  profile: Omit<StatProfile, "speciesId">,
): Stats7 {
  const base = leanedBase(speciesBase, profile.size);
  const level = clampLevel(profile.level);
  const temperament = getTemperament(profile.temperament);
  const evolved = (profile.stage ?? 0) >= 1;
  const out = {} as Stats7;
  for (const key of STAT7_KEYS) {
    const b = base[key];
    const g = clampGene(profile.genes[key]);
    const t = Math.floor(Math.min(CREATURE_STATS.tpPerStat, Math.max(0, profile.tp[key] || 0)) / 2);
    let value: number;
    if (key === "vigor") {
      value = Math.floor(((2 * b + 2 * g + t) * level) / 100) + level + 10;
      if (evolved) value = Math.floor((value * 11) / 10);
      value = Math.min(CREATURE_STATS.hpCap, value);
    } else if (key === "stamina") {
      value = 10 + Math.floor(((b + 2 * g + t) * level) / 200);
      value = Math.min(CREATURE_STATS.staminaCap, value);
    } else {
      value = Math.floor(((2 * b + 2 * g + t) * level) / 100) + 5;
      if (temperament.up === key) value = Math.floor((value * 11) / 10);
      if (temperament.down === key) value = Math.floor((value * 9) / 10);
      if (evolved) value = Math.floor((value * 11) / 10);
      value = Math.min(CREATURE_STATS.statCap, value);
    }
    out[key] = value;
  }
  // Stamina also takes the temperament (Hardy, Tireless, Nimble).
  let stamina = out.stamina;
  if (temperament.up === "stamina") stamina = Math.floor((stamina * 11) / 10);
  if (temperament.down === "stamina") stamina = Math.floor((stamina * 9) / 10);
  if (evolved) stamina = Math.floor((stamina * 11) / 10);
  out.stamina = Math.min(CREATURE_STATS.staminaCap, stamina);
  return out;
}

export function computeStats(profile: StatProfile): Stats7 | null {
  const base = speciesBaseStats7(profile.speciesId);
  return base ? computeStatsFrom(base, profile) : null;
}

// ------------------------------------------------- birth: wild and bred

export interface Training {
  genes: Genes;
  temperament: string;
}

export interface WildTraining extends Training {
  level: number;
  xp: number;
}

/** Starting level range of a wild catch by rarity band (inclusive). */
export const WILD_LEVELS: Readonly<Record<RarityTier, readonly [number, number]>> = {
  common: [1, 5],
  uncommon: [3, 8],
  rare: [6, 12],
};

function rollGenes(seed: string, rolls: number): Genes {
  const rng = createRng(seed);
  const genes = {} as Genes;
  for (const key of STAT7_KEYS) {
    let best = 0;
    for (let i = 0; i < rolls; i++) {
      best = Math.max(best, rng.nextInt(0, CREATURE_STATS.geneMax + 1));
    }
    genes[key] = best;
  }
  return genes;
}

/**
 * Genes, temperament and level of a wild creature (design 4.3), a pure function
 * of the wild genome seed (`wildGenomeSeed`: pulse, den, slot) and its rarity,
 * so every player who meets the same animal meets the same genes. Rare spawns
 * roll each gene twice and keep the higher.
 */
export function wildTraining(wildSeed: string, rarity: RarityTier): WildTraining {
  const genes = rollGenes(`genes:v1:${wildSeed}`, rarity === "rare" ? 2 : 1);
  const rng = createRng(`training:v1:${wildSeed}`);
  const temperament = TEMPERAMENT_IDS[rng.nextInt(0, TEMPERAMENT_IDS.length)] as string;
  const [lo, hi] = WILD_LEVELS[rarity];
  const level = rng.nextInt(lo, hi + 1);
  return { genes, temperament, level, xp: xpForLevel(level) };
}

/**
 * Genes and temperament of a bred egg (design 4.3 / 4.5), to be called next to
 * ADR-0033's `breed(a, b, seed)` with the same server seed: each gene comes from
 * a random parent; with a 2% chance one random gene re-rolls uniformly (it can
 * go up or down); the temperament is a random parent's 50% of the time, else
 * rolled. Deterministic for a seed, so the server can check it.
 */
export function inheritTraining(
  a: Training,
  b: Training,
  seed: string,
): Training & { mutated: Stat7Key | null } {
  const rng = createRng(`inherit:v1:${seed}`);
  const genes = {} as Genes;
  for (const key of STAT7_KEYS) {
    genes[key] = clampGene(rng.nextFloat() < 0.5 ? a.genes[key] : b.genes[key]);
  }
  let mutated: Stat7Key | null = null;
  if (rng.nextFloat() < CREATURE_STATS.mutationRate) {
    mutated = STAT7_KEYS[rng.nextInt(0, STAT7_KEYS.length)] as Stat7Key;
    genes[mutated] = rng.nextInt(0, CREATURE_STATS.geneMax + 1);
  }
  let temperament: string;
  if (rng.nextFloat() < CREATURE_STATS.temperamentInheritRate) {
    temperament = rng.nextFloat() < 0.5 ? a.temperament : b.temperament;
  } else {
    temperament = TEMPERAMENT_IDS[rng.nextInt(0, TEMPERAMENT_IDS.length)] as string;
  }
  return { genes, temperament: getTemperament(temperament).id, mutated };
}

// ---------------------------------------------------------- read model

/** What a creature row stores for D2 (migration 0014), as the API returns it. */
export interface CreatureProgressFields {
  genes?: string | null;
  temperament?: string | null;
  xp?: number | null;
  tp?: unknown;
  tpUnspent?: number | null;
  /** The genome's size gene (genome.size), when the caller has the genome. */
  size?: number | null;
  /** Evolution stage (ADR-0176): 0 or 1; absent reads as 0. */
  stage?: number | null;
}

export interface CreatureProgress {
  genes: Genes;
  temperament: string;
  tp: TrainingPoints;
  tpUnspent: number;
  xp: number;
  level: number;
  /** The genome's size gene, or null when unknown (no lean). */
  size: number | null;
  /** Evolution stage (ADR-0176): 0 base form, 1 evolved. */
  stage: number;
}

/** Genes every stat 8 (the middle "Good" grade): used when a row has none yet. */
export const AVERAGE_GENES: Genes = {
  vigor: 8,
  stamina: 8,
  bite: 8,
  guard: 8,
  spark: 8,
  ward: 8,
  wits: 8,
};

/**
 * Reads a creature's D2 fields leniently: rows from before migration 0014 (or a
 * malformed value) read as average genes, Steady, no TP, level 1.
 */
export function readProgress(fields: CreatureProgressFields): CreatureProgress {
  const xp = Math.min(XP_MAX, Math.max(0, Math.floor(Number(fields.xp) || 0)));
  const unspent = Math.floor(Number(fields.tpUnspent) || 0);
  return {
    genes: decodeGenes(fields.genes) ?? { ...AVERAGE_GENES },
    temperament: isTemperamentId(fields.temperament) ? fields.temperament : NEUTRAL_TEMPERAMENT,
    tp: normaliseTraining(fields.tp),
    tpUnspent: Math.min(CREATURE_STATS.tpTotal, Math.max(0, unspent)),
    xp,
    level: levelForXp(xp),
    size: isSizeGene(fields.size) ? fields.size : null,
    stage: fields.stage === 1 ? 1 : 0,
  };
}
