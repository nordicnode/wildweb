import clanNamesJson from "../../data/clan-names.json";
import { BIOMES } from "./constants";
import type { CreatureSpeciesId } from "./creature-species";
import { DEN_BIOME_MATERIAL, type MaterialId } from "./materials";
import type { BiomeId, TribeId } from "./types";
import { WORLD_BIOMES } from "./worldmap";

// Clans v0 (ADR-0119): co-op groups inside one tribe. Everything here is pure
// and shared by the Worker, Postgres parity tests and the extension. Clans scale
// to thousands of members: warbands of ~12, ranks with hard caps, size brackets,
// per-active-member scoring and log-scaled weekly goals.

export const CLAN = {
  /** Abuse guard, not a design cap. */
  maxMembers: 5000,
  warbandSize: 12,
  /** One officer per this many members (at least one). */
  officerPerMembers: 50,
  leaderInactiveDays: 14,
  minAccountAgeDays: 3,
  leaveCooldownHours: 24,
  contributionDelayHours: 24,
  /** Per-member daily cap on weekly goal contributions. */
  dailyContributionCap: 20,
  /** A member is active if seen in the last this many days. */
  activeWindowDays: 7,
  rosterPageSize: 25,
  rosterMaxPage: 200,
  listPageSize: 20,
  listMaxPage: 200,
  topContributors: 5,
  namedRegions: 10,
  maxLandmarks: 200,
  /** Weekly goal reward tiers (Shells + the week's material, with an egg at the top tier). */
  goalTiers: [
    { tier: 1, sharePct: 25, shells: 30, material: 2, egg: false },
    { tier: 2, sharePct: 60, shells: 60, material: 4, egg: false },
    { tier: 3, sharePct: 100, shells: 100, material: 6, egg: true },
  ],
  /** A warband's weekly goal (ADR-0180): one reward per member when it is met. */
  warbandReward: { shells: 25, material: 3 },
} as const;

export type ClanRank = "leader" | "officer" | "captain" | "member";
export const CLAN_RANKS: readonly ClanRank[] = ["leader", "officer", "captain", "member"];

export type ClanBracketId = "small" | "medium" | "large" | "huge";

export interface ClanSizeBracket {
  id: ClanBracketId;
  label: string;
  min: number;
  max: number;
}

export const CLAN_SIZE_BRACKETS: readonly ClanSizeBracket[] = [
  { id: "small", label: "Small (1-30)", min: 1, max: 30 },
  { id: "medium", label: "Medium (31-100)", min: 31, max: 100 },
  { id: "large", label: "Large (101-500)", min: 101, max: 500 },
  { id: "huge", label: "Huge (501+)", min: 501, max: CLAN.maxMembers },
];

/** The size bracket for a member count (clamped to the soft cap). */
export function clanSizeBracket(memberCount: number): ClanSizeBracket {
  const n = Math.max(1, Math.min(CLAN.maxMembers, Math.floor(memberCount)));
  for (const bracket of CLAN_SIZE_BRACKETS) {
    if (n >= bracket.min && n <= bracket.max) {
      return bracket;
    }
  }
  return CLAN_SIZE_BRACKETS[CLAN_SIZE_BRACKETS.length - 1] as ClanSizeBracket;
}

/** Officers allowed at a member count: one per 50, at least one. */
export function clanOfficerCap(memberCount: number): number {
  return Math.max(1, Math.floor(Math.max(0, memberCount) / CLAN.officerPerMembers));
}

// ---------------------------------------------------------------------------
// Curated names

interface WordLists {
  prefixes: readonly string[];
  suffixes: readonly string[];
}

interface ClanNameData {
  clan: WordLists;
  region: WordLists;
}

const WORD_RE = /^[A-Z][a-z]{2,15}$/;

function parseWordList(raw: unknown, where: string): WordLists {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`data/clan-names.json ${where}: not an object`);
  }
  const record = raw as Record<string, unknown>;
  const read = (key: string): string[] => {
    const value = record[key];
    if (!Array.isArray(value) || value.length === 0) {
      throw new Error(`data/clan-names.json ${where}.${key}: not a non-empty list`);
    }
    const words: string[] = [];
    for (const word of value) {
      if (typeof word !== "string" || !WORD_RE.test(word)) {
        throw new Error(`data/clan-names.json ${where}.${key}: invalid word ${String(word)}`);
      }
      if (words.includes(word)) {
        throw new Error(`data/clan-names.json ${where}.${key}: duplicate word ${word}`);
      }
      words.push(word);
    }
    return words;
  };
  return { prefixes: read("prefixes"), suffixes: read("suffixes") };
}

function parseClanNames(raw: unknown): ClanNameData {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("data/clan-names.json: not an object");
  }
  const record = raw as Record<string, unknown>;
  if (record.version !== 1) {
    throw new Error("data/clan-names.json: version must be 1");
  }
  return {
    clan: parseWordList(record.clan, "clan"),
    region: parseWordList(record.region, "region"),
  };
}

export const CLAN_NAMES: ClanNameData = parseClanNames(clanNamesJson);

export const CLAN_NAME_PREFIXES: readonly string[] = CLAN_NAMES.clan.prefixes;
export const CLAN_NAME_SUFFIXES: readonly string[] = CLAN_NAMES.clan.suffixes;
export const REGION_NAME_PREFIXES: readonly string[] = CLAN_NAMES.region.prefixes;
export const REGION_NAME_SUFFIXES: readonly string[] = CLAN_NAMES.region.suffixes;

/** True when `name` is exactly "CuratedPrefix CuratedSuffix". */
export function isCuratedClanName(name: unknown): name is string {
  if (typeof name !== "string") {
    return false;
  }
  const parts = name.split(" ");
  return (
    parts.length === 2 &&
    CLAN_NAME_PREFIXES.includes(parts[0] as string) &&
    CLAN_NAME_SUFFIXES.includes(parts[1] as string)
  );
}

/** Deterministic 32-bit FNV-1a, unsigned. */
export function clanNameHash(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function clanNameFromSeed(seed: string): string {
  const hash = clanNameHash(seed);
  const prefix = CLAN_NAME_PREFIXES[hash % CLAN_NAME_PREFIXES.length] as string;
  const suffix = CLAN_NAME_SUFFIXES[(hash >>> 16) % CLAN_NAME_SUFFIXES.length] as string;
  return `${prefix} ${suffix}`;
}

/** Distinct curated names for a picker, deterministic from `seed`. */
export function clanNameChoices(seed: string, count = 8): string[] {
  const total = CLAN_NAME_PREFIXES.length * CLAN_NAME_SUFFIXES.length;
  const want = Math.max(1, Math.min(total, Math.floor(count)));
  const out: string[] = [];
  let offset = clanNameHash(seed) % total;
  const step = 1 + (clanNameHash(`${seed}:step`) % (total - 1 || 1));
  for (let i = 0; i < want; i++) {
    const index = (offset + i * step) % total;
    const name = `${CLAN_NAME_PREFIXES[index % CLAN_NAME_PREFIXES.length]} ${
      CLAN_NAME_SUFFIXES[Math.floor(index / CLAN_NAME_PREFIXES.length)]
    }`;
    if (!out.includes(name)) {
      out.push(name);
    }
    if (out.length >= want) {
      break;
    }
    offset = (offset + 1) % total;
  }
  return out;
}

function uuidWord(id: string): number {
  const hex = id.replace(/-/g, "").slice(0, 8).toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(hex)) {
    return 0;
  }
  return Number.parseInt(hex, 16) >>> 0;
}

/**
 * Permanent region name for a cleansed Blight Heart cell, derived from curated
 * words only. Mirrors `public.clan_region_name` in migration 0028.
 */
export function regionNameFor(input: { heartId: number; cell: number; clanId: string }): string {
  const word = uuidWord(input.clanId);
  const heart = Math.max(0, Math.floor(input.heartId));
  const cell = Math.max(0, Math.floor(input.cell));
  const prefixIndex = (heart + cell + word) % REGION_NAME_PREFIXES.length;
  const suffixIndex = (heart * 7 + cell * 3 + (word % 997)) % REGION_NAME_SUFFIXES.length;
  return `${REGION_NAME_PREFIXES[prefixIndex]} ${REGION_NAME_SUFFIXES[suffixIndex]}`;
}

// ---------------------------------------------------------------------------
// Weekly goal

export type ClanGoalKind = "cleanse" | "heart" | "catch" | "scout" | "guard" | "tend" | "yield";

export interface ClanGoalDef {
  kind: ClanGoalKind;
  title: string;
  baseTarget: number;
}

export const CLAN_WEEKLY_GOALS: readonly ClanGoalDef[] = [
  { kind: "cleanse", title: "Cleanse Blighted land", baseTarget: 30 },
  { kind: "heart", title: "Strike Blight Hearts", baseTarget: 20 },
  { kind: "catch", title: "Catch wild creatures", baseTarget: 25 },
  { kind: "scout", title: "Scout dens", baseTarget: 30 },
  { kind: "guard", title: "Guard dens", baseTarget: 20 },
  { kind: "tend", title: "Tend resting creatures", baseTarget: 15 },
  { kind: "yield", title: "Bring in den yields", baseTarget: 12 },
];

export const CLAN_GOAL_KINDS: readonly ClanGoalKind[] = CLAN_WEEKLY_GOALS.map((g) => g.kind);

// Warband goals (ADR-0180): a warband of up to 12 has its own smaller weekly
// goal, seeded from the week and the warband number so squads chase different
// targets. It pays Shells and the week's material to every member who claims.
export const CLAN_WARBAND_GOALS: readonly ClanGoalDef[] = [
  { kind: "catch", title: "Catch wild creatures", baseTarget: 12 },
  { kind: "scout", title: "Scout dens", baseTarget: 12 },
  { kind: "guard", title: "Guard dens", baseTarget: 10 },
  { kind: "tend", title: "Tend resting creatures", baseTarget: 8 },
  { kind: "cleanse", title: "Cleanse Blighted land", baseTarget: 12 },
  { kind: "heart", title: "Strike Blight Hearts", baseTarget: 8 },
  { kind: "yield", title: "Bring in den yields", baseTarget: 6 },
];

export const CLAN_WARBAND_GOAL_KINDS: readonly ClanGoalKind[] = CLAN_WARBAND_GOALS.map(
  (g) => g.kind,
);

/** The warband's seeded weekly goal (same for every clan; varies by warband). */
export function clanWarbandGoal(week: number, warband: number): ClanGoalDef {
  const n = CLAN_WARBAND_GOALS.length;
  const w = Math.max(1, Math.floor(Number.isFinite(warband) ? warband : 1));
  const index = (((Math.floor(week) * 3 + w) % n) + n) % n;
  return CLAN_WARBAND_GOALS[index] as ClanGoalDef;
}

/** The one seeded weekly goal for `week` (same for every clan). */
export function clanWeeklyGoal(week: number): ClanGoalDef {
  const n = CLAN_WEEKLY_GOALS.length;
  const index = ((Math.floor(week) % n) + n) % n;
  return CLAN_WEEKLY_GOALS[index] as ClanGoalDef;
}

/** Log-scaled target: base x (floor(log2(active)) + 1); active 1-2 = base, 4-7 = 3x. */
export function clanGoalTarget(base: number, activeMembers: number): number {
  const active = Math.max(1, Math.floor(activeMembers));
  return Math.max(1, Math.floor(base)) * (Math.floor(Math.log2(active)) + 1);
}

export function clanGoalRateBp(progress: number, activeMembers: number): number {
  const active = Math.max(1, Math.floor(activeMembers));
  return Math.floor((Math.max(0, Math.floor(progress)) * 10000) / active);
}

export function clanGoalThreshold(target: number, sharePct: number): number {
  return Math.max(1, Math.ceil((Math.max(1, target) * sharePct) / 100));
}

export interface ClanGoalTierDef {
  tier: number;
  sharePct: number;
  shells: number;
  material: number;
  egg: boolean;
}

export function clanGoalTiers(): readonly ClanGoalTierDef[] {
  return CLAN.goalTiers;
}

/** The week's rotating biome, which sets both the egg and the material reward. */
export function clanGoalBiome(week: number): BiomeId {
  const n = WORLD_BIOMES.length;
  return WORLD_BIOMES[((Math.floor(week) % n) + n) % n] as BiomeId;
}

/** Native species of the week's rotating biome: the tier-3 egg. */
export function clanGoalEggSpecies(week: number): CreatureSpeciesId {
  return BIOMES[clanGoalBiome(week)].nativeSpecies as CreatureSpeciesId;
}

/** The week's material reward (the rotating biome's primary material). */
export function clanGoalMaterial(week: number): MaterialId {
  return DEN_BIOME_MATERIAL[clanGoalBiome(week)];
}

export interface ClanGoalTierView {
  tier: number;
  threshold: number;
  shells: number;
  material: number;
  materialId: MaterialId;
  egg: boolean;
  eggSpecies: CreatureSpeciesId | null;
  claimed: boolean;
  claimable: boolean;
}

export interface ClanGoalView {
  week: number;
  kind: ClanGoalKind;
  title: string;
  baseTarget: number;
  target: number;
  progress: number;
  rateBp: number;
  tiers: ClanGoalTierView[];
}

/** Full goal view for a clan at a week, from stored progress/target and claimed tiers. */
export function clanGoalView(input: {
  week: number;
  progress: number;
  target?: number;
  activeMembers: number;
  claimedTiers?: readonly number[];
}): ClanGoalView {
  const def = clanWeeklyGoal(input.week);
  const target =
    input.target && input.target > 0
      ? input.target
      : clanGoalTarget(def.baseTarget, input.activeMembers);
  const progress = Math.max(0, Math.floor(input.progress));
  const claimed = new Set(input.claimedTiers ?? []);
  const eggSpecies = clanGoalEggSpecies(input.week);
  const materialId = clanGoalMaterial(input.week);
  return {
    week: input.week,
    kind: def.kind,
    title: def.title,
    baseTarget: def.baseTarget,
    target,
    progress,
    rateBp: clanGoalRateBp(progress, input.activeMembers),
    tiers: CLAN.goalTiers.map((tier) => {
      const threshold = clanGoalThreshold(target, tier.sharePct);
      const isClaimed = claimed.has(tier.tier);
      return {
        tier: tier.tier,
        threshold,
        shells: tier.shells,
        material: tier.material,
        materialId,
        egg: tier.egg,
        eggSpecies: tier.egg ? eggSpecies : null,
        claimed: isClaimed,
        claimable: !isClaimed && progress >= threshold,
      };
    }),
  };
}

export interface ClanWarbandGoalView {
  week: number;
  warband: number;
  kind: ClanGoalKind;
  title: string;
  baseTarget: number;
  target: number;
  progress: number;
  shells: number;
  material: number;
  materialId: MaterialId;
  claimed: boolean;
  claimable: boolean;
}

/** A warband's weekly goal view (ADR-0180): small target, one reward per member. */
export function clanWarbandGoalView(input: {
  week: number;
  warband: number;
  progress: number;
  target?: number;
  activeMembers: number;
  claimed?: boolean;
}): ClanWarbandGoalView {
  const def = clanWarbandGoal(input.week, input.warband);
  const target =
    input.target && input.target > 0
      ? input.target
      : clanGoalTarget(def.baseTarget, input.activeMembers);
  const progress = Math.max(0, Math.floor(input.progress));
  const claimed = input.claimed === true;
  return {
    week: Math.floor(input.week),
    warband: Math.max(1, Math.floor(input.warband)),
    kind: def.kind,
    title: def.title,
    baseTarget: def.baseTarget,
    target,
    progress,
    shells: CLAN.warbandReward.shells,
    material: CLAN.warbandReward.material,
    materialId: clanGoalMaterial(input.week),
    claimed,
    claimable: !claimed && progress >= target,
  };
}

/** Short label for a rank. */
export function clanRankLabel(rank: ClanRank | string): string {
  switch (rank) {
    case "leader":
      return "Leader";
    case "officer":
      return "Officer";
    case "captain":
      return "Warband captain";
    case "member":
      return "Member";
    default:
      return String(rank);
  }
}

/** Which tribe's clans a player may see; clan ids are never cross-tribe. */
export function clanTribeMatches(a: TribeId | null, b: TribeId | null): boolean {
  return a !== null && a === b;
}
