import {
  type ActivityEventKind,
  type ActivityEventRecord,
  type BattleSide,
  type BiomeId,
  BLIGHT,
  BLIGHT_WEEK_HOURS,
  type BustleHistoryEntry,
  type BustleTrendSource,
  blightGuardShiftMs,
  type ChronicleKind,
  type ClanBracketId,
  type ClanGoalKind,
  type CreatureSpeciesId,
  type CreatureStatus,
  DEN_SNAPSHOT_LIMIT,
  denCell,
  effectiveLoadout,
  type HeartPhase,
  HOUR_MS,
  isBiomeId,
  isCreatureGenome,
  isDenBlighted,
  isDenTier,
  levelForXp,
  mapBits,
  normaliseBond,
  normaliseTraining,
  type ProgressAward,
  parseBiomeControlState,
  parseMapCloseTile,
  parseMapCuratedOwners,
  parseMapVillagePage,
  parseMapWorldFile,
  parseOrders,
  parsePulse,
  parseSeasonState,
  parseVillageFavour,
  type QuestPeriod,
  type QuestStreak,
  type StatBlock,
  type StoredBattleInput,
  type StoredBattleInputV2,
  TRIBE_IDS,
  type TrailRecord,
  type TribeId,
  type VillageFavour,
  WORLD_BIOMES,
  type WorldEventRecord,
  type WorldPulse,
} from "@wildweb/shared";
import type {
  BlightClanCredit,
  BlightHeartStatus,
  BlightStatusRecord,
  CleanseResult,
  HeartRecord,
  NamedRegion,
} from "./blight";
import type { SetNicknameResult } from "./bond";
import type {
  BustleApplyBatchInput,
  BustleApplyBatchResult,
  BustleHistoryRecord,
  BustleNextBatchResult,
  BustlePublishInput,
  BustlePublishResult,
  BustleRegionRowRecord,
  BustleRegionsRecord,
  BustleSitesRecord,
  BustleStoreFetchInput,
  BustleStoreFetchResult,
} from "./bustle";
import type {
  ClanForPlayerRecord,
  ClanGoalClaimInput,
  ClanGoalClaimResult,
  ClanGoalRecord,
  ClanListEntryRecord,
  ClanListInput,
  ClanListResult,
  ClanPlayerViewRecord,
  ClanRankRecord,
  ClanRosterInput,
  ClanRosterResult,
  ClanSummaryInput,
  ClanSummaryResult,
  ClanWarbandClaimInput,
  ClanWarbandClaimResult,
  ClanWarbandGoalRecord,
  CreateClanInput,
  CreateClanResult,
  JoinClanInput,
  JoinClanResult,
  LandmarkRecord,
  LeaveClanInput,
  LeaveClanResult,
  ManageClanInput,
  ManageClanResult,
  NoteClanInput,
  NoteClanResult,
} from "./clans";
import type { ServerEnv } from "./config";
import type { ActiveLureRecord, CraftEffect, CraftResult } from "./crafting";
import type { EvolveCreatureResult } from "./evolution";
import type { GiftResult } from "./gifting";
import type {
  ApplyHeartStrikeInput,
  ApplyHeartStrikeResult,
  HeartForStrike,
  HeartStrikeOutcome,
  HeartStrikeStoredRecord,
} from "./heart-strike";
import type { ForageResult, GrantMaterialResult, InventoryRecord } from "./materials";
import type { ClaimQuestResult, QuestStateRecord, RerollQuestResult } from "./quests";
import type {
  ActivityEventInput,
  ApplyChallengeInput,
  ApplyChallengeResult,
  AttemptCatchResult,
  BattleRecord,
  BreedCreaturesInput,
  BreedCreaturesResult,
  BreedEggRecord,
  ChallengeRefusal,
  ChronicleEntryRecord,
  ChronicleInput,
  CreatureRecord,
  DecayResult,
  DenGuardRecord,
  DenRecord,
  DenSnapshotResult,
  DexRecord,
  EggRecord,
  EventMaterialRecord,
  EventRewardGrantResult,
  GameRepository,
  GuardDenResult,
  GuardedDenRecord,
  HatchEggInput,
  HatchEggResult,
  HatchResult,
  InventoryItemRecord,
  MapBackfillRow,
  MapUnpositionedDen,
  PickTribeResult,
  PrepareChallengeInput,
  PrepareChallengeResult,
  ProfileRecord,
  ReleaseCreatureInput,
  ReleaseCreatureResult,
  ScoutDenResult,
  TitleRecord,
  TradeBuyResult,
  TribeCounts,
} from "./repository";
import { supabaseServiceHeaders } from "./supabase-rpc";
import type { TendCreatureResult } from "./tend";
import type { SaveTrailResult } from "./trail";
import type { VillageClaimResult, VillageDonateResult } from "./villages";
import type {
  ApplyWorldBossStrikeInput,
  ApplyWorldBossStrikeResult,
  WorldBossEnsureInput,
  WorldBossRecordState,
  WorldBossStrikeOutcome,
  WorldBossStrikeStoredRecord,
  WorldBossTurnout,
} from "./world-boss";

interface DbProfile {
  id: string;
  display_name: string;
  tribe_id: TribeId | null;
  tribe_picked_at: string | null;
  energy: number;
  energy_updated_at: string;
  hatched_at: string | null;
  created_at: string;
  smallest_tribe_bonus: boolean;
  renown?: number | null;
  prestige?: number | null;
  shells?: number;
  materials?: unknown;
  title?: string | null;
  scrolls?: unknown;
  trail_done?: number;
  trail_steps?: number;
  trail_skipped_at?: string | null;
  trail_show_everything?: boolean;
  first_catch_at?: string | null;
  free_rename_used?: boolean;
}

interface DbTrail {
  done?: number;
  steps?: number;
  skipped_at?: string | null;
  show_everything?: boolean;
}

/** The trail record from a trail_save / quest_state answer (migration 0061). */
function mapTrail(row: DbTrail | null | undefined): TrailRecord {
  return {
    done: Number(row?.done ?? 0),
    steps: Number(row?.steps ?? 0),
    skippedAt: isoOrNull(row?.skipped_at),
    showEverything: row?.show_everything === true,
  };
}

/** Postgres writes "2027-01-03T12:00:00+00:00" in jsonb; the API answers ISO with Z. */
function isoOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function optionalMask(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

interface DbCreature {
  id: string;
  owner_id: string;
  species_id: CreatureSpeciesId;
  stats: StatBlock;
  care: number;
  care_day: string | null;
  status: CreatureStatus;
  ko_until: string | null;
  created_at: string;
  ko_tends?: number;
  last_tended_at?: string | null;
  genome?: unknown;
  genes?: string;
  temperament?: string;
  xp?: number;
  tp?: unknown;
  tp_unspent?: number;
  bred_at?: string | null;
  blighted_at?: string | null;
  cleansed_at?: string | null;
  blight_care_days?: number | null;
  loadout?: unknown;
  held_item?: string | null;
  orders?: unknown;
  is_starter?: boolean;
  known_techniques?: unknown;
  bond?: number;
  bond_tier?: number;
  nickname?: string | null;
  stage?: number;
  evolution?: string | null;
  evolved_from?: Record<string, unknown> | null;
  evolved_at?: string | null;
}

interface DbEgg {
  id: string;
  species_id: CreatureSpeciesId;
  hatch_at: string;
  genome?: unknown;
  training?: unknown;
  hatched_at?: string | null;
}

interface DbTribeCount {
  tribe_id: TribeId;
  member_count: number;
}

interface DbDen {
  domain: string;
  biome: BiomeId;
  owner_tribe: TribeId | null;
  strength: number | string;
  updated_at: string;
  flipped_at?: string | null;
  flip_count?: number;
  /** The favour JSON object the scout wrapper sets, or the raw smallint[3]. */
  favour?: unknown;
}

interface DbBattle {
  id: string;
  attacker_id: string;
  attacker_tribe: TribeId;
  defender_tribe: TribeId;
  den_domain: string;
  winner: BattleSide;
  flipped: boolean;
  request_id: string;
  seed: string;
  input: StoredBattleInput | StoredBattleInputV2;
  knocked_out: string[] | null;
  created_at: string;
  version?: number;
  data_version?: string | null;
}

interface DbChallengeCreature {
  creature_id: string;
  species_id: CreatureSpeciesId;
  stats: StatBlock;
  player_id?: string;
  posted_at?: string;
  owner_created_at?: string;
}

interface DbChallengeResult {
  outcome: string;
  battle?: DbBattle;
  den?: DbDen;
  attacker_tribe?: TribeId;
  profile_created_at?: string;
  attackers?: DbChallengeCreature[];
  guards?: DbChallengeCreature[];
  creature_id?: string;
  ko_until?: string;
  retry_at?: string;
  energy?: number;
  energy_updated_at?: string;
  stayed_home?: string | null;
}

function mapBattle(row: DbBattle): BattleRecord {
  return {
    id: row.id,
    attackerId: row.attacker_id,
    attackerTribe: row.attacker_tribe,
    defenderTribe: row.defender_tribe,
    denDomain: row.den_domain,
    winner: row.winner,
    flipped: row.flipped,
    requestId: row.request_id,
    seed: row.seed,
    input: row.input,
    knockedOut: row.knocked_out ?? [],
    createdAt: row.created_at,
    version: Number(row.version) === 2 ? 2 : 1,
    dataVersion: row.data_version ?? null,
  };
}

/** Maps the refusal outcomes shared by challenge_prepare and challenge_apply. */
function mapChallengeRefusal(result: DbChallengeResult, now: number): ChallengeRefusal {
  switch (result.outcome) {
    case "tribe_required":
    case "den_unowned":
    case "own_den":
    case "creature_not_found":
    case "creature_posted":
    case "post_cap":
      return { outcome: result.outcome };
    case "creature_ko":
      return {
        outcome: "creature_ko",
        creatureId: result.creature_id ?? "",
        koUntil: result.ko_until ?? iso(now),
      };
    case "den_cooldown":
    case "throttled":
      return { outcome: result.outcome, retryAt: result.retry_at ?? iso(now) };
    default:
      return { outcome: "profile_missing" };
  }
}

function challengeRuleParams(input: PrepareChallengeInput): Record<string, number> {
  return {
    p_max_attackers: input.rules.maxAttackers,
    p_cooldown_s: Math.round(input.rules.cooldownMs / 1000),
    p_min_interval_s: Math.round(input.rules.minIntervalMs / 1000),
  };
}

interface DbDenGuard {
  creature_id: string;
  player_id: string;
  den_domain?: string;
  species_id: CreatureSpeciesId;
  guard_stat: number | string;
  posted_at: string;
}

function mapDen(row: DbDen): DenRecord {
  const den: DenRecord = {
    domain: row.domain,
    biome: row.biome,
    ownerTribe: row.owner_tribe,
    strength: Number(row.strength),
    updatedAt: row.updated_at,
  };
  if (row.flipped_at !== undefined) {
    den.flippedAt = row.flipped_at;
  }
  if (row.flip_count !== undefined) {
    den.flipCount = Number(row.flip_count);
  }
  const favour = parseVillageFavour(row.favour);
  if (favour !== null) {
    den.favour = favour;
  }
  return den;
}

function mapGuard(row: DbDenGuard, denDomain: string): DenGuardRecord {
  return {
    denDomain: row.den_domain ?? denDomain,
    creatureId: row.creature_id,
    playerId: row.player_id,
    speciesId: row.species_id,
    guardStat: Number(row.guard_stat),
    postedAt: row.posted_at,
  };
}

interface DbHeart {
  id: number;
  cell: number;
  biome: BiomeId;
  hp: number;
  max_hp: number;
  defeated_at: string | null;
}

function mapHeart(row: DbHeart): HeartRecord {
  return {
    id: Number(row.id),
    cell: Number(row.cell),
    biome: row.biome,
    hp: Number(row.hp),
    maxHp: Number(row.max_hp),
    defeatedAt: row.defeated_at ?? null,
  };
}

interface DbClanGoal {
  week?: number;
  kind?: string;
  progress?: number;
  target?: number;
  tiers_claimed?: number[];
}

interface DbClanWarbandGoal {
  week?: number;
  warband?: number;
  kind?: string;
  progress?: number;
  target?: number;
  claimed?: boolean;
}

interface DbClanForPlayer {
  clan?: {
    id: string;
    tribe_id: TribeId;
    name: string;
    banner_seed: string;
    created_at: string;
    member_count: number;
    active_members: number;
    rank?: string;
    warband?: number;
    joined_at?: string;
    week_points?: number;
    total_points?: number;
    goal?: DbClanGoal;
    warband_goal?: DbClanWarbandGoal;
  } | null;
  cooldown_until?: string | null;
}

interface DbClanSummary {
  outcome: string;
  clan?: {
    id: string;
    tribe_id: TribeId;
    name: string;
    banner_seed: string;
    created_at: string;
    member_count: number;
    active_members: number;
  };
  rank?: { bracket: string; rank: number; rate_bp: number; progress: number };
  goal?: DbClanGoal;
  contributors?: Array<{
    player_id: string;
    display_name: string;
    rank: string;
    warband: number;
    week_points: number;
    is_me: boolean;
  }>;
  named_regions?: Array<{
    name: string;
    cell: number;
    biome: string;
    heart_id: number | null;
    week: number;
    created_at: string;
  }>;
  me?: { rank: string; warband: number; joined_at: string; week_points: number } | null;
}

interface DbClanRoster {
  outcome: string;
  page?: number;
  page_size?: number;
  total?: number;
  members?: Array<{
    player_id: string;
    display_name: string;
    rank: string;
    warband: number;
    joined_at: string;
    week_points: number;
    active: boolean;
  }>;
}

interface DbClanList {
  outcome: string;
  page?: number;
  page_size?: number;
  total?: number;
  clans?: Array<{
    id: string;
    tribe_id: TribeId;
    name: string;
    banner_seed: string;
    created_at: string;
    member_count: number;
    active_members: number;
    bracket: string;
    rank: number;
    rate_bp: number;
    goal?: DbClanGoal;
  }>;
}

interface DbClanCredit {
  clan_id: string;
  clan_name: string;
  damage: number;
  contributors: number;
  active_members: number;
  member_count: number;
  bracket: string;
  bracket_rank: number;
  rank: number;
  rate_bp: number;
}

interface DbNamedRegion {
  name: string;
  cell: number;
  biome: BiomeId;
  clan_id?: string | null;
  clan_name: string;
  heart_id?: number | null;
  week: number;
  created_at?: string;
}

interface DbLandmark {
  name: string;
  cell: number;
  biome: string;
  clan_id: string | null;
  clan_name: string;
  heart_id: number | null;
  week: number;
  created_at: string;
}

function mapClanGoal(raw: DbClanGoal | undefined): ClanGoalRecord {
  return {
    week: Number(raw?.week ?? 0),
    kind: (raw?.kind ?? "cleanse") as ClanGoalKind,
    progress: Number(raw?.progress ?? 0),
    target: Number(raw?.target ?? 1),
    tiersClaimed: Array.isArray(raw?.tiers_claimed)
      ? raw.tiers_claimed.map(Number).filter(Number.isFinite)
      : [],
  };
}

function mapClanWarbandGoal(
  raw: DbClanWarbandGoal | undefined,
  warband: number,
): ClanWarbandGoalRecord {
  return {
    week: Number(raw?.week ?? 0),
    warband: Number(raw?.warband ?? warband),
    kind: (raw?.kind ?? "catch") as ClanGoalKind,
    progress: Number(raw?.progress ?? 0),
    target: Number(raw?.target ?? 1),
    claimed: raw?.claimed === true,
  };
}

function mapClanForPlayer(row: DbClanForPlayer): ClanPlayerViewRecord {
  const c = row.clan;
  if (!c) {
    return { clan: null, cooldownUntil: row.cooldown_until ?? null };
  }
  const clan: ClanForPlayerRecord = {
    id: c.id,
    tribeId: c.tribe_id,
    name: c.name,
    bannerSeed: c.banner_seed,
    createdAt: c.created_at,
    memberCount: Number(c.member_count),
    activeMembers: Number(c.active_members),
    rank: (c.rank ?? "member") as ClanRankRecord,
    warband: Number(c.warband ?? 1),
    joinedAt: c.joined_at ?? c.created_at,
    weekPoints: Number(c.week_points ?? 0),
    totalPoints: Number(c.total_points ?? 0),
    goal: mapClanGoal(c.goal),
    warbandGoal: mapClanWarbandGoal(c.warband_goal, Number(c.warband ?? 1)),
  };
  return { clan, cooldownUntil: row.cooldown_until ?? null };
}

function mapClanCredit(row: DbClanCredit): BlightClanCredit {
  return {
    clanId: row.clan_id,
    clanName: row.clan_name,
    damage: Number(row.damage),
    contributors: Number(row.contributors),
    activeMembers: Number(row.active_members),
    memberCount: Number(row.member_count),
    bracket: row.bracket,
    bracketRank: Number(row.bracket_rank),
    rank: Number(row.rank),
    rateBp: Number(row.rate_bp),
  };
}

interface DbWorldBoss {
  week: number;
  biome: string;
  species_id: string;
  name: string;
  hp: number;
  max_hp: number;
  opens_at: string;
  closes_at: string;
  defeated_at: string | null;
}

function mapWorldBoss(row: DbWorldBoss): WorldBossRecordState {
  return {
    week: Number(row.week),
    biome: row.biome as BiomeId,
    speciesId: row.species_id,
    name: row.name,
    hp: Number(row.hp),
    maxHp: Number(row.max_hp),
    opensAt: row.opens_at,
    closesAt: row.closes_at,
    defeatedAt: row.defeated_at ?? null,
  };
}

function mapWorldBossStrikeOutcome(raw: {
  week: number;
  biome: string;
  species_id: string;
  name: string;
  hp: number;
  max_hp: number;
  damage: number;
  hp_before: number;
  defeated: boolean;
  defeated_at?: string | null;
  rewarded?: number;
  your_damage?: number;
  your_actions?: number;
  tier?: number;
  reward?: {
    blightshards: number;
    shells: number;
    egg?: boolean;
    scroll?: string | null;
    scroll_shells?: number;
  } | null;
  energy: number;
  energy_updated_at: string;
}): WorldBossStrikeOutcome {
  const tier = Number(raw.tier ?? 0);
  return {
    outcome: "struck",
    week: Number(raw.week),
    biome: raw.biome as BiomeId,
    speciesId: raw.species_id,
    name: raw.name,
    damage: Number(raw.damage),
    hpBefore: Number(raw.hp_before),
    hp: Number(raw.hp),
    maxHp: Number(raw.max_hp),
    defeated: raw.defeated === true,
    defeatedAt: raw.defeated_at ?? null,
    rewarded: Number(raw.rewarded ?? 0),
    yourDamage: Number(raw.your_damage ?? 0),
    yourActions: Number(raw.your_actions ?? 0),
    tier: (tier >= 0 && tier <= 3 ? tier : 0) as WorldBossStrikeOutcome["tier"],
    reward: raw.reward
      ? {
          blightshards: Number(raw.reward.blightshards ?? 0),
          shells: Number(raw.reward.shells ?? 0),
          egg: raw.reward.egg === true,
          scroll: raw.reward.scroll ?? null,
          scrollShells: Number(raw.reward.scroll_shells ?? 0),
        }
      : null,
    energy: Number(raw.energy),
    energyUpdatedAt: String(raw.energy_updated_at),
  };
}

function mapStrikeOutcome(raw: {
  heart: DbHeart;
  damage: number;
  hp_before: number;
  phase_before: number;
  phase_after: number;
  broke: boolean;
  rewarded?: number;
  chapter?: number;
  clan_credit?: DbClanCredit[];
  named_region?: DbNamedRegion | null;
  energy: number;
  energy_updated_at: string;
}): HeartStrikeOutcome {
  return {
    outcome: "struck",
    heart: mapHeart(raw.heart),
    damage: Number(raw.damage),
    hpBefore: Number(raw.hp_before),
    phaseBefore: Number(raw.phase_before) as HeartPhase,
    phaseAfter: Number(raw.phase_after) as HeartPhase,
    broke: raw.broke === true,
    rewarded: Number(raw.rewarded ?? 0),
    chapter: Number(raw.chapter ?? 0),
    clanCredit: (raw.clan_credit ?? []).map(mapClanCredit),
    namedRegion: mapNamedRegion(raw.named_region),
    energy: Number(raw.energy),
    energyUpdatedAt: String(raw.energy_updated_at),
  };
}

function mapNamedRegion(row: DbNamedRegion | DbLandmark | null | undefined): NamedRegion | null {
  if (!row) {
    return null;
  }
  const region: NamedRegion = {
    name: row.name,
    cell: Number(row.cell),
    biome: row.biome as BiomeId,
    clanId: row.clan_id ?? null,
    clanName: row.clan_name,
    heartId: row.heart_id === null || row.heart_id === undefined ? null : Number(row.heart_id),
    week: Number(row.week),
  };
  if (row.created_at !== undefined) {
    region.createdAt = row.created_at;
  }
  return region;
}

function mapBustleBiome(value: unknown): BiomeId | null {
  return typeof value === "string" && (WORLD_BIOMES as readonly string[]).includes(value)
    ? (value as BiomeId)
    : null;
}

function mapBustleNumberRecord(value: unknown): Partial<Record<BiomeId, number>> {
  const out: Partial<Record<BiomeId, number>> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return out;
  }
  for (const biome of WORLD_BIOMES) {
    const n = Number((value as Record<string, unknown>)[biome]);
    if (Number.isFinite(n) && n >= 0) {
      out[biome] = n;
    }
  }
  return out;
}

function mapBustleRadarRecord(value: unknown): Partial<Record<BiomeId, BustleTrendSource>> {
  const out: Partial<Record<BiomeId, BustleTrendSource>> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return out;
  }
  for (const biome of WORLD_BIOMES) {
    const item = (value as Record<string, unknown>)[biome];
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const z = Number((item as Record<string, unknown>).z);
    const weight = Number((item as Record<string, unknown>).weight);
    if (Number.isFinite(z) && Number.isFinite(weight) && weight > 0) {
      out[biome] = { z, weight };
    }
  }
  return out;
}

function mapBustleHistory(value: unknown): BustleHistoryEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: BustleHistoryEntry[] = [];
  for (const row of value) {
    if (typeof row !== "object" || row === null) {
      continue;
    }
    const record = row as Record<string, unknown>;
    const day = Number(record.day);
    const biome = mapBustleBiome(record.biome);
    const views = Number(record.views);
    const byte = Number(record.bustle_byte ?? record.bustleByte);
    if (
      Number.isSafeInteger(day) &&
      biome !== null &&
      Number.isFinite(views) &&
      Number.isFinite(byte)
    ) {
      out.push({
        day,
        biome,
        views: Math.max(0, Math.floor(views)),
        bustleByte: Math.min(255, Math.max(0, Math.round(byte))),
      });
    }
  }
  return out;
}

function iso(now: number): string {
  return new Date(now).toISOString();
}

interface DbLure {
  den_key: string;
  biome: string;
  tiers: unknown;
  expires_at: string;
}

function mapLure(row: DbLure): ActiveLureRecord {
  const tiers: Record<string, number> = {};
  if (typeof row.tiers === "object" && row.tiers !== null && !Array.isArray(row.tiers)) {
    for (const [tier, weight] of Object.entries(row.tiers as Record<string, unknown>)) {
      if (typeof weight === "number" && Number.isFinite(weight)) {
        tiers[tier] = weight;
      }
    }
  }
  return { denKey: row.den_key, biome: row.biome, tiers, expiresAt: row.expires_at };
}

/** Builds the crafted effect from the RPC's flat jsonb answer (ADR-0146). */
function mapCraftEffect(result: {
  kind?: string;
  den_key?: string;
  tiers?: unknown;
  expires_at?: string;
  strength?: number;
  creature_id?: string;
  blight_care_days?: number;
  egg_id?: string;
  hatch_at?: string;
}): CraftEffect | null {
  switch (result.kind) {
    case "lure": {
      const tiers: Record<string, number> = {};
      if (
        typeof result.tiers === "object" &&
        result.tiers !== null &&
        !Array.isArray(result.tiers)
      ) {
        for (const [tier, weight] of Object.entries(result.tiers as Record<string, unknown>)) {
          if (typeof weight === "number" && Number.isFinite(weight)) {
            tiers[tier] = weight;
          }
        }
      }
      return result.den_key && result.expires_at
        ? { kind: "lure", denKey: result.den_key, tiers, expiresAt: result.expires_at }
        : null;
    }
    case "fixture":
      return result.den_key && result.expires_at
        ? {
            kind: "fixture",
            denKey: result.den_key,
            strength: Number(result.strength ?? 0),
            expiresAt: result.expires_at,
          }
        : null;
    case "purifier":
      return result.creature_id
        ? {
            kind: "purifier",
            creatureId: result.creature_id,
            blightCareDays: Number(result.blight_care_days ?? 0),
          }
        : null;
    case "incubator":
      return result.egg_id && result.hatch_at
        ? { kind: "incubator", eggId: result.egg_id, hatchAt: result.hatch_at }
        : null;
    default:
      return null;
  }
}

function mapProfile(row: DbProfile): ProfileRecord {
  return {
    id: row.id,
    displayName: row.display_name,
    tribeId: row.tribe_id,
    tribePickedAt: row.tribe_picked_at,
    energy: row.energy,
    energyUpdatedAt: row.energy_updated_at,
    hatchedAt: row.hatched_at,
    createdAt: row.created_at,
    smallestTribeBonus: row.smallest_tribe_bonus,
    ...(row.renown !== undefined ? { renown: Number(row.renown ?? 0) } : {}),
    ...(row.prestige !== undefined ? { prestige: Number(row.prestige ?? 0) } : {}),
    ...(row.shells !== undefined ? { shells: Number(row.shells) } : {}),
    ...(row.materials !== undefined ? { materials: mapMaterials(row.materials) } : {}),
    ...(row.title !== undefined ? { title: row.title } : {}),
    ...(Array.isArray(row.scrolls)
      ? { scrolls: row.scrolls.filter((entry): entry is string => typeof entry === "string") }
      : {}),
    ...(row.trail_done !== undefined
      ? {
          trail: mapTrail({
            done: row.trail_done,
            steps: row.trail_steps ?? 0,
            skipped_at: row.trail_skipped_at ?? null,
            show_everything: row.trail_show_everything ?? false,
          }),
        }
      : {}),
    ...(row.first_catch_at !== undefined ? { firstCatchAt: row.first_catch_at } : {}),
    ...(row.free_rename_used !== undefined ? { freeRenameAvailable: !row.free_rename_used } : {}),
  };
}

const ACTIVITY_KINDS_LOCAL = new Set<ActivityEventKind>([
  "den_held",
  "den_taken",
  "den_yield",
  "heart_broken",
  "control_changed",
  "event_start",
]);

export function parseChronicleRows(raw: unknown): ChronicleEntryRecord[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: ChronicleEntryRecord[] = [];
  for (const row of raw) {
    if (typeof row !== "object" || row === null) continue;
    const r = row as Record<string, unknown>;
    const id = Number(r.id);
    const createdAt = Number(r.createdAt);
    if (!Number.isFinite(id) || !Number.isFinite(createdAt)) continue;
    if (typeof r.kind !== "string" || typeof r.text !== "string") continue;
    if (!(CHRONICLE_KINDS_LOCAL as readonly string[]).includes(r.kind)) continue;
    const biome = typeof r.biome === "string" && isBiomeId(r.biome) ? r.biome : null;
    const tribe =
      typeof r.tribe === "string" && (TRIBE_IDS as readonly string[]).includes(r.tribe)
        ? (r.tribe as TribeId)
        : null;
    out.push({
      id,
      kind: r.kind as ChronicleKind,
      text: r.text.slice(0, 240),
      biome,
      tribe,
      createdAt,
    });
  }
  return out;
}

const CHRONICLE_KINDS_LOCAL: readonly ChronicleKind[] = [
  "heart_broken",
  "region_named",
  "den_flip",
  "herd",
  "first",
  "record",
];

export function parseActivityEvents(raw: unknown): ActivityEventRecord[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: ActivityEventRecord[] = [];
  for (const row of raw) {
    if (typeof row !== "object" || row === null) continue;
    const r = row as Record<string, unknown>;
    const id = Number(r.id);
    const kind = r.kind;
    const createdAt = Number(r.createdAt);
    const tribe = r.tribe;
    const data = r.data;
    if (
      !Number.isFinite(id) ||
      typeof kind !== "string" ||
      !ACTIVITY_KINDS_LOCAL.has(kind as ActivityEventKind)
    ) {
      continue;
    }
    if (!Number.isFinite(createdAt)) continue;
    if (
      tribe !== null &&
      tribe !== undefined &&
      !(TRIBE_IDS as readonly string[]).includes(String(tribe))
    ) {
      continue;
    }
    out.push({
      id,
      kind: kind as ActivityEventKind,
      tribe: (tribe ?? null) as TribeId | null,
      data:
        typeof data === "object" && data !== null && !Array.isArray(data)
          ? (data as Record<string, unknown>)
          : {},
      createdAt,
    });
  }
  return out;
}

function mapMaterials(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return out;
  }
  for (const [id, count] of Object.entries(value as Record<string, unknown>)) {
    const n = Number(count);
    if (Number.isFinite(n) && n > 0) {
      out[id] = Math.floor(n);
    }
  }
  return out;
}

interface DbQuestReward {
  shells?: number;
  energy?: number;
  xp?: number;
  tp?: number;
  egg_species?: string | null;
  material?: { id?: unknown; count?: unknown } | null;
  scroll?: string | null;
  scroll_shells?: number;
}

interface DbStreak {
  current: number;
  best: number;
  last_day: number | null;
}

function mapQuestReward(row: DbQuestReward | null | undefined) {
  const rawMaterial = row?.material;
  const material =
    rawMaterial && typeof rawMaterial.id === "string" && typeof rawMaterial.count === "number"
      ? { id: rawMaterial.id, count: rawMaterial.count }
      : null;
  return {
    shells: Number(row?.shells ?? 0),
    energy: Number(row?.energy ?? 0),
    xp: Number(row?.xp ?? 0),
    tp: Number(row?.tp ?? 0),
    eggSpecies: row?.egg_species ?? null,
    material,
    scroll: row?.scroll ?? null,
    scrollShells: Number(row?.scroll_shells ?? 0),
  };
}

function mapStreak(row: DbStreak | null | undefined): QuestStreak | null {
  return row
    ? {
        current: Number(row.current),
        best: Number(row.best),
        lastDay: row.last_day === null ? null : Number(row.last_day),
      }
    : null;
}

function mapCounters(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof value === "object" && value !== null) {
    for (const [tag, count] of Object.entries(value as Record<string, unknown>)) {
      const n = Number(count);
      if (Number.isFinite(n)) {
        out[tag] = n;
      }
    }
  }
  return out;
}

function mapCreature(row: DbCreature): CreatureRecord {
  const parsedOrders = row.orders !== undefined ? parseOrders(row.orders) : null;
  return {
    id: row.id,
    ownerId: row.owner_id,
    speciesId: row.species_id,
    stats: row.stats,
    care: row.care,
    careDay: row.care_day,
    status: row.status,
    koUntil: row.ko_until,
    createdAt: row.created_at,
    // Only a genome that passes the shared validator is served; anything else
    // (impossible behind the 0012 check plus the Worker's validation) reads as founder.
    ...(row.genome !== undefined
      ? { genome: row.genome !== null && isCreatureGenome(row.genome) ? row.genome : null }
      : {}),
    ...(row.ko_tends !== undefined ? { koTends: Number(row.ko_tends) } : {}),
    ...(row.last_tended_at !== undefined ? { lastTendedAt: row.last_tended_at } : {}),
    ...(typeof row.genes === "string" ? { genes: row.genes } : {}),
    ...(typeof row.temperament === "string" ? { temperament: row.temperament } : {}),
    ...(row.xp !== undefined ? { xp: Number(row.xp) } : {}),
    ...(row.tp !== undefined ? { tp: normaliseTraining(row.tp) } : {}),
    ...(row.tp_unspent !== undefined ? { tpUnspent: Number(row.tp_unspent) } : {}),
    ...(row.bred_at !== undefined ? { bredAt: row.bred_at } : {}),
    ...(row.blighted_at !== undefined || row.cleansed_at !== undefined
      ? {
          blighted: row.blighted_at != null && row.cleansed_at == null,
          cleansed: row.cleansed_at != null,
        }
      : {}),
    ...(row.blight_care_days !== undefined
      ? { blightCareDays: Number(row.blight_care_days ?? 0) }
      : {}),
    ...(Array.isArray(row.loadout)
      ? { loadout: effectiveLoadout(row.loadout, row.species_id) }
      : {}),
    ...(row.held_item !== undefined ? { heldItem: row.held_item } : {}),
    ...(parsedOrders?.ok ? { orders: parsedOrders.orders } : {}),
    ...(row.is_starter !== undefined ? { isStarter: row.is_starter === true } : {}),
    ...(Array.isArray(row.known_techniques)
      ? {
          knownTechniques: row.known_techniques.filter(
            (entry): entry is string => typeof entry === "string",
          ),
        }
      : {}),
    ...(row.bond !== undefined ? { bond: normaliseBond(row.bond) } : {}),
    ...(row.bond_tier !== undefined ? { bondTier: Number(row.bond_tier) } : {}),
    ...(row.nickname !== undefined ? { nickname: row.nickname } : {}),
    ...(row.stage !== undefined ? { stage: Number(row.stage) } : {}),
    ...(row.evolution !== undefined ? { evolution: row.evolution } : {}),
    ...(row.evolved_from !== undefined ? { evolvedFrom: row.evolved_from } : {}),
    ...(row.evolved_at !== undefined ? { evolvedAt: row.evolved_at } : {}),
  };
}

interface DbProgressRow {
  id: string;
  genes?: string;
  temperament?: string;
  xp?: number;
  tp?: unknown;
  tp_unspent?: number;
  /** genome->size, for the size lean (ADR-0040); null for a creature without a genome. */
  size?: unknown;
  /** Genome and scroll-taught techniques: what the battle loadout may hold (ADR-0195). */
  genome?: unknown;
  known_techniques?: unknown;
  /** Loadout, held item and saved orders for v2 challenge combatants (ADR-0118). */
  loadout?: unknown;
  held_item?: string | null;
  orders?: unknown;
  /** Bond 0-100 (ADR-0175). */
  bond?: number;
  /** Evolution stage 0/1 (ADR-0176). */
  stage?: number;
}

function awardBody(award: ProgressAward): Record<string, unknown> {
  return "partner" in award.target
    ? { partner: true, xp: award.xp, tp: award.tp }
    : { creature_id: award.target.creatureId, xp: award.xp, tp: award.tp };
}

type RequiredSupabaseEnv = Pick<ServerEnv, "SUPABASE_URL" | "SUPABASE_SERVICE_ROLE_KEY">;

export function createSupabaseRepository(
  env: RequiredSupabaseEnv,
  fetchImpl: typeof fetch = fetch,
): GameRepository {
  const baseUrl = env.SUPABASE_URL?.trim().replace(/\/$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!baseUrl || !serviceKey) {
    throw new Error("Supabase repository requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  }

  const headers = supabaseServiceHeaders(serviceKey);

  const selectRows = async <T>(path: string): Promise<T[]> => {
    const response = await fetchImpl(`${baseUrl}/rest/v1/${path}`, { headers });
    if (!response.ok) {
      throw new Error(`Supabase query failed with status ${response.status}`);
    }
    return (await response.json()) as T[];
  };

  const rpc = async <T>(name: string, body: Record<string, unknown>): Promise<T> => {
    const response = await fetchImpl(`${baseUrl}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`Supabase RPC ${name} failed with status ${response.status}`);
    }
    return (await response.json()) as T;
  };

  return {
    async getProfile(userId) {
      const rows = await selectRows<DbProfile>(
        `profiles?id=eq.${encodeURIComponent(userId)}&limit=1`,
      );
      return rows[0] ? mapProfile(rows[0]) : null;
    },

    async getDisplayNames(userIds) {
      const ids = [...new Set(userIds)].filter(Boolean);
      if (ids.length === 0) return new Map();
      const rows = await selectRows<{ id: string; display_name: string }>(
        `profiles?id=in.(${ids.map(encodeURIComponent).join(",")})&select=id,display_name`,
      );
      return new Map(rows.map((row) => [row.id, row.display_name]));
    },

    async listCreatures(userId) {
      const rows = await selectRows<DbCreature>(
        `creatures?owner_id=eq.${encodeURIComponent(userId)}&order=created_at.asc`,
      );
      return rows.map(mapCreature);
    },

    async listEggs(userId): Promise<EggRecord[]> {
      const rows = await selectRows<DbEgg>(
        `eggs?owner_id=eq.${encodeURIComponent(userId)}&hatched_at=is.null&order=found_at.asc`,
      );
      return rows.map((row) => ({
        id: row.id,
        speciesId: row.species_id,
        hatchAt: row.hatch_at,
        bred: row.genome != null || row.training != null,
      }));
    },

    async getCreature(userId, creatureId): Promise<CreatureRecord | null> {
      const rows = await selectRows<DbCreature>(
        `creatures?id=eq.${encodeURIComponent(creatureId)}&owner_id=eq.${encodeURIComponent(userId)}&limit=1`,
      );
      return rows[0] ? mapCreature(rows[0]) : null;
    },

    async breedCreatures(input: BreedCreaturesInput): Promise<BreedCreaturesResult> {
      const result = await rpc<{
        outcome: string;
        egg?: { id: string; species_id: CreatureSpeciesId; hatch_at: string };
        retry_at?: string;
      }>("breed_creatures", {
        p_user_id: input.userId,
        p_parent_a: input.parentA,
        p_parent_b: input.parentB,
        p_request_id: input.requestId,
        p_genome: input.genome,
        p_training: input.training,
        p_now: iso(input.now),
        p_daily_cap: input.dailyCap,
        p_cooldown_hours: input.cooldownHours,
      });
      const mapEgg = (egg: NonNullable<typeof result.egg>): BreedEggRecord => ({
        id: egg.id,
        speciesId: egg.species_id,
        hatchAt: egg.hatch_at,
      });
      if ((result.outcome === "bred" || result.outcome === "already_bred") && result.egg) {
        return { outcome: result.outcome, egg: mapEgg(result.egg) };
      }
      if (result.outcome === "parent_cooldown") {
        return { outcome: "parent_cooldown", retryAt: result.retry_at ?? iso(input.now) };
      }
      switch (result.outcome) {
        case "profile_missing":
        case "invalid":
        case "same_parent":
        case "creature_not_found":
        case "parent_ko":
        case "daily_cap":
          return { outcome: result.outcome };
        default:
          return { outcome: "invalid" };
      }
    },

    async hatchEgg(input: HatchEggInput): Promise<HatchEggResult> {
      const result = await rpc<{
        outcome: string;
        creature?: DbCreature;
        hatch_at?: string | null;
      }>("hatch_egg", {
        p_user_id: input.userId,
        p_egg_id: input.eggId,
        p_now: iso(input.now),
        p_roster_cap: input.rosterCap,
      });
      if (result.outcome === "hatched" && result.creature) {
        return { outcome: "hatched", creature: mapCreature(result.creature) };
      }
      switch (result.outcome) {
        case "not_ready":
          return { outcome: "not_ready", hatchAt: result.hatch_at ?? null };
        case "egg_not_found":
        case "already_hatched":
        case "roster_full":
        case "profile_missing":
          return { outcome: result.outcome };
        default:
          return { outcome: "egg_not_found" };
      }
    },

    async createProfileIfMissing(userId, displayName) {
      const result = await rpc<{ profile: DbProfile }>("signup_profile", {
        p_user_id: userId,
        p_display_name: displayName,
      });
      return mapProfile(result.profile);
    },

    async freeRename(userId, displayName) {
      const result = await rpc<{ outcome: string; profile?: DbProfile }>("free_rename", {
        p_user_id: userId,
        p_name: displayName,
      });
      if (result.outcome === "renamed" && result.profile) {
        return { outcome: "renamed", profile: mapProfile(result.profile) };
      }
      switch (result.outcome) {
        case "profile_missing":
        case "free_rename_used":
        case "trainer_name_taken":
        case "invalid_trainer_name":
          return { outcome: result.outcome };
        default:
          return { outcome: "invalid_trainer_name" };
      }
    },

    async pickTribe(userId, tribeId) {
      const result = await rpc<{ outcome: string; profile?: DbProfile }>("pick_tribe", {
        p_user_id: userId,
        p_tribe_id: tribeId,
      });
      if (result.outcome === "picked" && result.profile) {
        return { outcome: "picked", profile: mapProfile(result.profile) };
      }
      if (result.outcome === "already_picked") {
        return { outcome: "already_picked" };
      }
      if (result.outcome === "profile_missing") {
        return { outcome: "profile_missing" };
      }
      return { outcome: "invalid_tribe" };
    },

    async getTribeCounts() {
      const rows = await rpc<DbTribeCount[]>("tribe_member_counts", {});
      const counts = Object.fromEntries(TRIBE_IDS.map((id) => [id, 0])) as TribeCounts;
      for (const row of rows) {
        if (row.tribe_id in counts) {
          counts[row.tribe_id] = Number(row.member_count);
        }
      }
      return counts;
    },

    async hatchStarter(userId, speciesId, stats, care) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>("hatch_starter", {
        p_user_id: userId,
        p_species_id: speciesId,
        p_stats: stats,
        p_care: care,
      });
      if (result.outcome === "hatched" && result.creature) {
        return { outcome: "hatched", creature: mapCreature(result.creature) } satisfies HatchResult;
      }
      if (result.outcome === "profile_missing") {
        return { outcome: "profile_missing" };
      }
      return { outcome: "already_hatched" };
    },

    async countWildAction(userId, day): Promise<number> {
      const count = await rpc<unknown>("wild_action_hit", { p_user_id: userId, p_day: day });
      const value = Number(count);
      if (!Number.isFinite(value)) {
        throw new Error("wild_action_hit returned no count");
      }
      return value;
    },

    async grantShells(userId, amount, now): Promise<number | null> {
      if (!Number.isFinite(amount) || amount <= 0) {
        return null;
      }
      const result = await rpc<{ outcome?: string; shells?: number }>("grant_shells", {
        p_user_id: userId,
        p_amount: Math.floor(amount),
        p_now: iso(now),
      });
      if (result.outcome === "granted") {
        return Number(result.shells ?? 0);
      }
      return null;
    },

    async activityFeed(
      userId,
      options: { limit?: number; sinceId?: number } = {},
    ): Promise<ActivityEventRecord[]> {
      const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 30)));
      const sinceId = Math.max(0, Math.floor(options.sinceId ?? 0));
      const raw = await rpc<unknown>("activity_feed", {
        p_player_id: userId,
        p_limit: limit,
        p_since_id: sinceId,
      });
      return parseActivityEvents(raw);
    },

    async activityEventAdd(input: ActivityEventInput): Promise<number> {
      const id = await rpc<number | string>("activity_event_add", {
        p_player_id: input.playerId,
        p_kind: input.kind,
        p_tribe: input.tribe,
        p_data: input.data,
        p_created_at: iso(input.now),
      });
      return Number(id);
    },

    async chronicleAdd(input: ChronicleInput): Promise<number> {
      const id = await rpc<number | string>("chronicle_add", {
        p_kind: input.kind,
        p_text: input.text,
        p_biome: input.biome,
        p_tribe: input.tribe,
        p_created_at: iso(input.now),
      });
      return Number(id);
    },

    async chroniclePage(
      options: { before?: number; limit?: number } = {},
    ): Promise<ChronicleEntryRecord[]> {
      const before = Math.max(0, Math.floor(options.before ?? 0));
      const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 20)));
      const raw = await rpc<unknown>("chronicle_page", { p_before: before, p_limit: limit });
      return parseChronicleRows(raw);
    },

    async scoutDen(input): Promise<ScoutDenResult> {
      const result = await rpc<{
        outcome: string;
        den?: DbDen;
        guards?: DbDenGuard[];
        egg?: { species_id: CreatureSpeciesId } | null;
        energy?: number;
        energy_updated_at?: string;
      }>("scout_den", {
        p_user_id: input.userId,
        p_domain: input.domain,
        p_biome: input.biome,
        p_cost: input.cost,
        p_now: iso(input.now),
        p_egg_species_id: input.eggSpeciesId,
        p_cell: denCell(input.domain, input.biome),
        p_map_bits: mapBits(input.domain),
      });
      if (result.outcome === "scouted" && result.den) {
        const den = mapDen(result.den);
        return {
          outcome: "scouted",
          den,
          guards: (result.guards ?? []).map((guard) => mapGuard(guard, input.domain)),
          egg: result.egg ? { speciesId: result.egg.species_id } : null,
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
          favour: den.favour ?? null,
        };
      }
      if (result.outcome === "insufficient_energy") {
        return {
          outcome: "insufficient_energy",
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
        };
      }
      return { outcome: "profile_missing" };
    },

    async guardDen(input): Promise<GuardDenResult> {
      const result = await rpc<{
        outcome: string;
        den?: DbDen;
        guard?: DbDenGuard;
        guards?: DbDenGuard[];
        energy?: number;
        energy_updated_at?: string;
        owner_tribe?: TribeId;
      }>("guard_den", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_domain: input.domain,
        p_biome: input.biome,
        p_cost: input.cost,
        p_now: iso(input.now),
        p_cell: denCell(input.domain, input.biome),
        p_map_bits: mapBits(input.domain),
      });
      if (
        (result.outcome === "guarded" || result.outcome === "refreshed") &&
        result.den &&
        result.guard
      ) {
        const guard = mapGuard(result.guard, input.domain);
        return {
          outcome: result.outcome,
          den: mapDen(result.den),
          guard,
          // Pre-0158 RPCs omit guards; fall back to the post just made.
          guards: result.guards
            ? result.guards.map((entry) => mapGuard(entry, input.domain))
            : [guard],
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
        };
      }
      if (result.outcome === "insufficient_energy") {
        return {
          outcome: "insufficient_energy",
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
        };
      }
      if (result.outcome === "enemy_den" && result.owner_tribe) {
        return { outcome: "enemy_den", ownerTribe: result.owner_tribe };
      }
      switch (result.outcome) {
        case "tribe_required":
          return { outcome: "tribe_required" };
        case "creature_not_found":
          return { outcome: "creature_not_found" };
        case "creature_ko":
          return { outcome: "creature_ko" };
        case "creature_posted":
          return { outcome: "creature_posted" };
        case "post_cap":
          return { outcome: "post_cap" };
        default:
          return { outcome: "profile_missing" };
      }
    },

    async listDenSnapshot(now): Promise<DenSnapshotResult> {
      const result = await rpc<{
        total?: number | string;
        limit?: number | string;
        capped?: boolean;
        dens?: Array<{
          domain: string;
          owner_tribe: TribeId;
          tier?: number | string;
          biome?: string;
        }>;
      }>("den_snapshot_capped", { p_now: iso(now), p_limit: DEN_SNAPSHOT_LIMIT });
      const rows = Array.isArray(result?.dens) ? result.dens : [];
      const rawLimit = Number(result?.limit);
      const limit = Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(DEN_SNAPSHOT_LIMIT, Math.floor(rawLimit)))
        : DEN_SNAPSHOT_LIMIT;
      const dens = rows
        .flatMap((row) => {
          if (!isBiomeId(row.biome)) {
            return [];
          }
          const tier = Number(row.tier);
          return [
            {
              domain: row.domain,
              ownerTribe: row.owner_tribe,
              tier: isDenTier(tier) ? tier : 0,
              biome: row.biome,
            },
          ];
        })
        .slice(0, limit);
      const rawTotal = Number(result?.total);
      const total = Number.isFinite(rawTotal)
        ? Math.max(dens.length, Math.floor(rawTotal))
        : dens.length;
      return { dens, total, limit, capped: result?.capped === true || total > dens.length };
    },

    async denBiome(domain): Promise<BiomeId | null> {
      const biome = await rpc<string | null>("den_biome", { p_domain: domain });
      return isBiomeId(biome) ? biome : null;
    },

    async mapWorld() {
      const raw = await rpc<unknown>("map_world", {});
      const parsed = parseMapWorldFile(raw);
      if (!parsed) {
        throw new Error("map_world returned invalid data");
      }
      return parsed;
    },

    async mapCloseTile(tx, ty) {
      const raw = await rpc<unknown>("map_close_tile", { p_tx: tx, p_ty: ty });
      if (raw === null || raw === undefined) {
        return null;
      }
      const parsed = parseMapCloseTile(raw);
      if (!parsed) {
        throw new Error("map_close_tile returned invalid data");
      }
      return parsed;
    },

    async mapVillage(cell, ward) {
      const raw = await rpc<unknown>("map_village", { p_cell: cell, p_ward: ward });
      if (raw === null || raw === undefined) {
        return null;
      }
      const parsed = parseMapVillagePage(raw);
      if (!parsed) {
        throw new Error("map_village returned invalid data");
      }
      return parsed;
    },

    async mapCuratedOwners(now) {
      const raw = await rpc<unknown>("map_curated_owners", { p_now: iso(now) });
      const parsed = parseMapCuratedOwners(raw);
      if (!parsed) {
        throw new Error("map_curated_owners returned invalid data");
      }
      return parsed;
    },

    async listUnpositionedDens(limit): Promise<MapUnpositionedDen[]> {
      const raw = await rpc<unknown>("map_unpositioned_dens", { p_limit: limit });
      if (!Array.isArray(raw)) {
        return [];
      }
      const rows: MapUnpositionedDen[] = [];
      for (const row of raw) {
        if (
          Array.isArray(row) &&
          typeof row[0] === "string" &&
          row[0].length > 0 &&
          isBiomeId(row[1])
        ) {
          rows.push({ domain: row[0], biome: row[1] });
        }
      }
      return rows;
    },

    async mapBackfill(rows: readonly MapBackfillRow[], now) {
      const result = await rpc<{ updated?: number; cells?: number }>("map_backfill_dens", {
        p_rows: rows.map((row) => ({
          domain: row.domain,
          cell: row.cell,
          map_bits: row.mapBits,
        })),
        p_now: iso(now),
      });
      return {
        updated: Math.max(0, Number(result?.updated) || 0),
        cells: Math.max(0, Number(result?.cells) || 0),
      };
    },

    async mapReconcile(now) {
      const result = await rpc<{ cells?: number }>("map_reconcile", { p_now: iso(now) });
      return { cells: Math.max(0, Number(result?.cells) || 0) };
    },

    async listGuardedDens(userId, now): Promise<GuardedDenRecord[]> {
      const raw = await rpc<unknown>("player_guarded_dens", {
        p_user_id: userId,
        p_now: iso(now),
      });
      if (!Array.isArray(raw)) {
        return [];
      }
      const rows: GuardedDenRecord[] = [];
      for (const row of raw) {
        if (typeof row !== "object" || row === null) {
          continue;
        }
        const entry = row as Record<string, unknown>;
        const tribe = entry.owner_tribe;
        const tier = Number(entry.tier);
        if (
          typeof entry.domain === "string" &&
          entry.domain.length > 0 &&
          isBiomeId(entry.biome) &&
          typeof tribe === "string" &&
          (TRIBE_IDS as readonly string[]).includes(tribe) &&
          isDenTier(tier)
        ) {
          rows.push({
            domain: entry.domain,
            biome: entry.biome,
            ownerTribe: tribe as TribeId,
            tier,
          });
        }
      }
      return rows;
    },

    async prepareChallenge(input): Promise<PrepareChallengeResult> {
      const result = await rpc<DbChallengeResult>("challenge_prepare", {
        p_user_id: input.userId,
        p_den_domain: input.domain,
        p_creature_ids: input.creatureIds,
        p_request_id: input.requestId,
        p_now: iso(input.now),
        ...challengeRuleParams(input),
      });
      if (result.outcome === "duplicate" && result.battle) {
        return { outcome: "duplicate", battle: mapBattle(result.battle) };
      }
      if (result.outcome === "ok" && result.den && result.attacker_tribe) {
        // D2 fields for every combatant (ADR-0040) in one read: the Worker
        // turns them into v1 battle stats with the shared bridge.
        const ids = [
          ...(result.attackers ?? []).map((row) => row.creature_id),
          ...(result.guards ?? []).map((row) => row.creature_id),
        ];
        const progressRows =
          ids.length > 0
            ? await selectRows<DbProgressRow>(
                `creatures?id=in.(${ids.map(encodeURIComponent).join(",")})&select=id,genes,temperament,xp,tp,tp_unspent,size:genome->size,genome,known_techniques,loadout,held_item,orders,bond,stage`,
              )
            : [];
        const progress = new Map(
          progressRows.map((row) => {
            const parsedOrders = row.orders !== undefined ? parseOrders(row.orders) : null;
            return [
              row.id,
              {
                progress: {
                  genes: row.genes ?? null,
                  temperament: row.temperament ?? null,
                  xp: row.xp ?? null,
                  tp: row.tp,
                  tpUnspent: row.tp_unspent ?? null,
                  size: typeof row.size === "number" ? row.size : null,
                  stage: row.stage !== undefined ? Number(row.stage) : 0,
                },
                ...(Array.isArray(row.loadout)
                  ? { loadout: row.loadout.filter((id): id is string => typeof id === "string") }
                  : {}),
                ...(row.genome !== undefined
                  ? {
                      genome:
                        row.genome !== null && isCreatureGenome(row.genome) ? row.genome : null,
                    }
                  : {}),
                ...(Array.isArray(row.known_techniques)
                  ? {
                      knownTechniques: row.known_techniques.filter(
                        (id): id is string => typeof id === "string",
                      ),
                    }
                  : {}),
                ...(row.held_item !== undefined ? { heldItem: row.held_item } : {}),
                ...(parsedOrders?.ok ? { orders: parsedOrders.orders } : {}),
                ...(row.bond !== undefined ? { bond: Number(row.bond) } : {}),
              },
            ] as const;
          }),
        );
        const withProgress = (id: string) => {
          const p = progress.get(id);
          return p ? p : {};
        };
        return {
          outcome: "ready",
          den: mapDen(result.den),
          attackerTribe: result.attacker_tribe,
          ...(result.profile_created_at !== undefined
            ? { accountCreatedAt: result.profile_created_at }
            : {}),
          attackers: (result.attackers ?? []).map((row) => ({
            creatureId: row.creature_id,
            speciesId: row.species_id,
            stats: row.stats,
            ...withProgress(row.creature_id),
          })),
          defenders: (result.guards ?? []).map((row) => ({
            creatureId: row.creature_id,
            speciesId: row.species_id,
            stats: row.stats,
            ...withProgress(row.creature_id),
            playerId: row.player_id ?? "",
            postedAt: row.posted_at ?? iso(input.now),
            ...(row.owner_created_at !== undefined ? { ownerCreatedAt: row.owner_created_at } : {}),
          })),
        };
      }
      return mapChallengeRefusal(result, input.now);
    },

    async applyChallenge(input: ApplyChallengeInput): Promise<ApplyChallengeResult> {
      const result = await rpc<DbChallengeResult>("challenge_apply", {
        p_user_id: input.userId,
        p_den_domain: input.domain,
        p_creature_ids: input.creatureIds,
        p_request_id: input.requestId,
        p_now: iso(input.now),
        p_expected_owner: input.expectedOwner,
        p_expected_guards: input.expectedGuards.map((guard) => ({
          creature_id: guard.creatureId,
          posted_at: guard.postedAt,
        })),
        p_winner: input.winner,
        p_knocked_out: input.knockedOut,
        p_seed: input.seed,
        p_input: input.input,
        p_cost: input.cost,
        p_ko_until: iso(input.koUntil),
        ...challengeRuleParams(input),
      });
      if (result.outcome === "resolved" && result.battle && result.den) {
        return {
          outcome: "resolved",
          battle: mapBattle(result.battle),
          den: mapDen(result.den),
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
          stayedHome: result.stayed_home ? [result.stayed_home] : [],
        };
      }
      if (result.outcome === "duplicate" && result.battle) {
        return { outcome: "duplicate", battle: mapBattle(result.battle) };
      }
      if (result.outcome === "stale") {
        return { outcome: "stale" };
      }
      if (result.outcome === "invalid_result") {
        return { outcome: "invalid_result" };
      }
      if (result.outcome === "insufficient_energy") {
        return {
          outcome: "insufficient_energy",
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
        };
      }
      return mapChallengeRefusal(result, input.now);
    },

    async latestDenBattle(denKey) {
      const rows = await selectRows<DbBattle>(
        `battles?den_domain=eq.${encodeURIComponent(denKey)}&select=id,attacker_id,attacker_tribe,defender_tribe,den_domain,winner,flipped,request_id,seed,input,knocked_out,created_at,version,data_version&order=created_at.desc&limit=1`,
      );
      return rows[0] ? mapBattle(rows[0]) : null;
    },

    async decayDens(now): Promise<DecayResult> {
      const result = await rpc<{
        expired_guards: number;
        dens_updated: number;
        dens_cleared: number;
        dens_pruned?: number;
      }>("decay_dens", { p_now: iso(now) });
      return {
        expiredGuards: Number(result.expired_guards),
        densUpdated: Number(result.dens_updated),
        densCleared: Number(result.dens_cleared),
        densPruned: Number(result.dens_pruned ?? 0),
      };
    },

    async ageBlightedGuards(now): Promise<number> {
      const pulse = parsePulse(
        await rpc<unknown>("world_pulse_at", { p_hour: iso(Math.floor(now / HOUR_MS) * HOUR_MS) }),
      );
      if (!pulse?.state.blight) {
        return 0;
      }
      const guards = await rpc<Array<{ den_key?: unknown; biome?: unknown }> | null>(
        "den_guard_biomes",
        {},
      );
      const blighted = (guards ?? [])
        .filter(
          (row): row is { den_key: string; biome: BiomeId } =>
            typeof row.den_key === "string" && isBiomeId(row.biome),
        )
        .filter((row) => isDenBlighted(pulse, row.den_key, row.biome))
        .map((row) => row.den_key);
      if (blighted.length === 0) {
        return 0;
      }
      const aged = await rpc<number>("age_den_guards", {
        p_den_keys: blighted,
        p_shift_s: Math.round(blightGuardShiftMs(HOUR_MS) / 1000),
      });
      return Number(aged) || 0;
    },

    async tendCreature(input): Promise<TendCreatureResult> {
      const result = await rpc<{
        outcome: string;
        creature?: DbCreature;
        tends_left?: number;
        retry_at?: string;
      }>("tend_creature", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_now: iso(input.now),
        p_cut_s: Math.round(input.cutMs / 1000),
        p_max_tends: input.maxTends,
        p_interval_s: Math.round(input.intervalMs / 1000),
        p_care_days: input.careDays,
      });
      switch (result.outcome) {
        case "tended":
          if (!result.creature) {
            break;
          }
          return {
            outcome: "tended",
            creature: mapCreature(result.creature),
            tendsLeft: Number(result.tends_left ?? 0),
          };
        case "tend_cooldown":
          return { outcome: "tend_cooldown", retryAt: result.retry_at ?? iso(input.now) };
        case "creature_not_found":
        case "not_ko":
        case "tend_cap":
          return { outcome: result.outcome };
      }
      return { outcome: "profile_missing" };
    },

    async awardBond(userId, awards, now) {
      if (awards.length === 0) {
        return [];
      }
      const result = await rpc<{
        outcome: string;
        creatures?: Array<{
          creature_id: string;
          bond: number;
          bond_tier: number;
          added: number;
        }>;
      }>("award_bond", {
        p_user_id: userId,
        p_awards: awards.map((award) =>
          "partner" in award
            ? { partner: true, amount: award.amount }
            : { creature_id: award.creatureId, amount: award.amount },
        ),
        p_now: iso(now),
      });
      if (result.outcome !== "ok" || !Array.isArray(result.creatures)) {
        return [];
      }
      return result.creatures.map((row) => ({
        creatureId: row.creature_id,
        bond: Number(row.bond),
        bondTier: Number(row.bond_tier),
        added: Number(row.added),
      }));
    },

    async setCreatureNickname(input): Promise<SetNicknameResult> {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>(
        "set_creature_nickname",
        {
          p_user_id: input.userId,
          p_creature_id: input.creatureId,
          p_nickname: input.nickname,
        },
      );
      if (result.outcome === "updated" && result.creature) {
        return { outcome: "updated", creature: mapCreature(result.creature) };
      }
      if (result.outcome === "bond_low") {
        return { outcome: "bond_low" };
      }
      if (result.outcome === "invalid_nickname") {
        return { outcome: "invalid_nickname" };
      }
      return { outcome: "creature_not_found" };
    },

    async evolveCreature(input): Promise<EvolveCreatureResult> {
      const result = await rpc<{ outcome: string; branch?: string | null; creature?: DbCreature }>(
        "evolve_creature",
        {
          p_user_id: input.userId,
          p_creature_id: input.creatureId,
          p_branch: input.branch,
          p_min_xp: input.minXp,
          p_min_bond: input.minBond,
          p_signature: input.signature,
          p_now: iso(input.now),
        },
      );
      if (result.outcome === "evolved" && result.creature) {
        return { outcome: "evolved", creature: mapCreature(result.creature) };
      }
      if (result.outcome === "already_evolved" && result.creature) {
        return {
          outcome: "already_evolved",
          branch: result.branch ?? result.creature.evolution ?? null,
          creature: mapCreature(result.creature),
        };
      }
      if (result.outcome === "too_early" || result.outcome === "bond_low") {
        return { outcome: result.outcome };
      }
      if (result.outcome === "invalid_branch") {
        return { outcome: "invalid_branch" };
      }
      return { outcome: "creature_not_found" };
    },

    async recentDenActionBiomes(userId, sinceMs): Promise<BiomeId[]> {
      const rows = await rpc<unknown>("player_recent_den_biomes", {
        p_user_id: userId,
        p_since: iso(sinceMs),
      });
      if (!Array.isArray(rows)) {
        return [];
      }
      return rows.filter((row): row is BiomeId => isBiomeId(row));
    },

    async awardProgress(userId, awards) {
      if (awards.length === 0) {
        return [];
      }
      const result = await rpc<{
        outcome: string;
        creatures?: Array<{ creature_id: string; xp: number; tp_unspent: number }>;
      }>("award_progress", {
        p_user_id: userId,
        p_awards: awards.map(awardBody),
      });
      if (result.outcome !== "ok") {
        throw new Error(`award_progress: ${result.outcome}`);
      }
      return (result.creatures ?? []).map((row) => ({
        creatureId: row.creature_id,
        xp: Number(row.xp),
        tpUnspent: Number(row.tp_unspent),
        level: levelForXp(Number(row.xp)),
      }));
    },

    async trainCreature(input) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>("train_creature", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_stat: input.stat,
        p_points: input.points,
      });
      switch (result.outcome) {
        case "trained":
          return result.creature
            ? { outcome: "trained", creature: mapCreature(result.creature) }
            : { outcome: "creature_not_found" };
        case "invalid_stat":
        case "invalid_points":
        case "no_points":
        case "stat_cap":
        case "total_cap":
          return { outcome: result.outcome };
        default:
          return { outcome: "creature_not_found" };
      }
    },

    async setCreatureLoadout(input) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>("set_creature_loadout", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_loadout: input.loadout,
      });
      if (result.outcome === "updated" && result.creature) {
        return { outcome: "updated", creature: mapCreature(result.creature) };
      }
      if (result.outcome === "invalid_loadout") {
        return { outcome: "invalid_loadout" };
      }
      return { outcome: "creature_not_found" };
    },

    async setCreatureItem(input) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>("set_creature_item", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_held_item: input.item,
      });
      if (result.outcome === "updated" && result.creature) {
        return { outcome: "updated", creature: mapCreature(result.creature) };
      }
      if (result.outcome === "invalid_item") {
        return { outcome: "invalid_item" };
      }
      if (result.outcome === "item_not_owned") {
        return { outcome: "item_not_owned" };
      }
      return { outcome: "creature_not_found" };
    },

    async listInventory(userId): Promise<InventoryItemRecord[]> {
      const rows = await selectRows<{ item_id: string; quantity: number }>(
        `player_items?user_id=eq.${encodeURIComponent(userId)}&select=item_id,quantity&order=item_id.asc`,
      );
      return rows.map((row) => ({ itemId: row.item_id, quantity: Number(row.quantity) }));
    },

    async grantItem(userId, itemId, quantity = 1): Promise<InventoryItemRecord> {
      const result = await rpc<{ outcome: string; quantity?: number }>("grant_item", {
        p_user_id: userId,
        p_item_id: itemId,
        p_quantity: quantity,
      });
      if (result.outcome !== "granted") {
        return { itemId, quantity: 0 };
      }
      return { itemId, quantity: Number(result.quantity ?? quantity) };
    },

    async grantEventReward(input): Promise<EventRewardGrantResult> {
      const result = await rpc<{
        outcome: string;
        item_id?: string;
        quantity?: number;
        balance?: number;
        capped?: boolean;
      }>("grant_event_reward", {
        p_user_id: input.userId,
        p_grant_key: input.grantKey,
        p_event_id: input.eventId,
        p_kind: "material",
        p_item_id: input.itemId,
        p_quantity: input.quantity,
        p_now: iso(input.now),
      });
      if (result.outcome === "granted" || result.outcome === "already_granted") {
        return {
          outcome: result.outcome,
          itemId: result.item_id ?? input.itemId,
          quantity: Number(result.quantity ?? input.quantity),
          balance: Number(result.balance ?? 0),
          capped: result.capped === true,
        };
      }
      if (result.outcome === "profile_missing") {
        return { outcome: "profile_missing" };
      }
      return { outcome: "invalid_reward" };
    },

    async listEventMaterials(userId): Promise<EventMaterialRecord[]> {
      // Event materials live in the one materials purse (profiles.materials, ADR-0155).
      const rows = await selectRows<{ materials: unknown }>(
        `profiles?id=eq.${encodeURIComponent(userId)}&select=materials`,
      );
      const materials = mapMaterials(rows[0]?.materials);
      return Object.entries(materials)
        .map(([materialId, quantity]) => ({ materialId, quantity }))
        .sort((a, b) => a.materialId.localeCompare(b.materialId));
    },

    async tradeBuy(input): Promise<TradeBuyResult> {
      const result = await rpc<Record<string, unknown>>("trade_buy", {
        p_user_id: input.userId,
        p_request_id: input.requestId,
        p_sku: input.sku,
        p_kind: input.kind,
        p_price: input.price,
        p_item_id: input.itemId ?? null,
        p_creature_id: input.creatureId ?? null,
        p_egg_id: input.eggId ?? null,
        p_text: input.text ?? null,
        p_amount: input.amount,
        p_now: iso(input.now),
      });
      const outcome = String(result.outcome ?? "");
      if (outcome === "purchased" || outcome === "replayed") {
        return {
          outcome,
          shells: Number(result.shells ?? 0),
          price: Number(result.price ?? input.price),
          ...(typeof result.item_id === "string" ? { itemId: result.item_id } : {}),
          ...(typeof result.quantity === "number" ? { quantity: result.quantity } : {}),
          ...(typeof result.creature_id === "string" ? { creatureId: result.creature_id } : {}),
          ...(typeof result.tp_unspent === "number" ? { tpUnspent: result.tp_unspent } : {}),
          ...(typeof result.egg_id === "string" ? { eggId: result.egg_id } : {}),
          ...(typeof result.hatch_at === "string" ? { hatchAt: result.hatch_at } : {}),
          ...(typeof result.display_name === "string" ? { displayName: result.display_name } : {}),
          ...(typeof result.title === "string" ? { title: result.title } : {}),
        };
      }
      if (outcome === "insufficient_shells") {
        return {
          outcome: "insufficient_shells",
          shells: Number(result.shells ?? 0),
          price: Number(result.price ?? input.price),
        };
      }
      if (
        outcome === "profile_missing" ||
        outcome === "creature_not_found" ||
        outcome === "egg_not_found" ||
        outcome === "egg_ready" ||
        outcome === "egg_hatched" ||
        outcome === "tp_full" ||
        outcome === "tp_overflow" ||
        outcome === "inventory_full" ||
        outcome === "trainer_name_taken" ||
        outcome === "invalid_trainer_name" ||
        outcome === "invalid_request"
      ) {
        return { outcome };
      }
      return { outcome: "invalid_trade" };
    },

    async teachCreatureScroll(input) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>(
        "teach_creature_scroll",
        {
          p_user_id: input.userId,
          p_creature_id: input.creatureId,
          p_scroll_id: input.scrollId,
          p_technique: input.technique,
        },
      );
      if ((result.outcome === "taught" || result.outcome === "already_known") && result.creature) {
        return { outcome: result.outcome, creature: mapCreature(result.creature) };
      }
      switch (result.outcome) {
        case "missing_scroll":
        case "invalid_technique":
          return { outcome: result.outcome };
        default:
          return { outcome: "creature_not_found" };
      }
    },

    async setCreatureOrders(input) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>("set_creature_orders", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_orders: input.orders,
      });
      if (result.outcome === "updated" && result.creature) {
        return { outcome: "updated", creature: mapCreature(result.creature) };
      }
      if (result.outcome === "invalid_orders") {
        return { outcome: "invalid_orders" };
      }
      return { outcome: "creature_not_found" };
    },

    async attemptCatch(input): Promise<AttemptCatchResult> {
      const result = await rpc<{
        outcome: string;
        creature?: DbCreature | null;
        energy?: number;
        energy_updated_at?: string;
      }>("attempt_catch", {
        p_user_id: input.userId,
        p_den_key: input.denKey,
        p_slot_start: iso(input.slotStart),
        p_species_id: input.speciesId,
        p_rarity: input.rarity,
        p_caught: input.caught,
        p_stats: input.stats,
        p_cost: input.cost,
        p_now: iso(input.now),
        p_daily_cap: input.dailyCap,
        p_roster_cap: input.rosterCap,
        p_genome: input.genome,
        p_training: input.training ?? null,
        p_blighted: input.blighted === true,
        // Sent only when set, so a database before 0060 keeps taking every other catch.
        ...(input.firstWild === true ? { p_first_wild: true } : {}),
      });
      switch (result.outcome) {
        case "caught":
        case "escaped":
          return {
            outcome: result.outcome,
            creature: result.creature ? mapCreature(result.creature) : null,
            energy: Number(result.energy),
            energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
          };
        case "insufficient_energy":
          return {
            outcome: "insufficient_energy",
            energy: Number(result.energy),
            energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
          };
        case "already_attempted":
        case "daily_cap":
        case "roster_full":
        case "first_wild_claimed":
          return { outcome: result.outcome };
        default:
          return { outcome: "profile_missing" };
      }
    },

    async cleanse(input): Promise<CleanseResult> {
      const result = await rpc<{
        outcome: string;
        cell?: number;
        points?: number | null;
        heart?: DbHeart | null;
        damage?: number;
        rewarded?: number;
        clan_credit?: DbClanCredit[];
        named_region?: DbNamedRegion | null;
        energy?: number;
        energy_updated_at?: string;
        retry_at?: string;
      }>("blight_cleanse", {
        p_user_id: input.userId,
        p_cell: input.cell,
        p_heart_id: input.heartId,
        p_cost: input.cost,
        p_now: iso(input.now),
        p_interval_ms: input.intervalMs,
        p_daily_cap: input.dailyCap,
        p_clear_points: input.clearPoints,
        p_heart_damage: input.heartDamage,
        p_reward_species: input.rewardSpecies,
        p_den: input.denKey ?? null,
      });
      switch (result.outcome) {
        case "cleansed":
        case "struck":
          return {
            outcome: result.outcome,
            cell: Number(result.cell),
            points:
              result.points === null || result.points === undefined ? null : Number(result.points),
            heart: result.heart ? mapHeart(result.heart) : null,
            damage: Number(result.damage ?? 0),
            rewarded: Number(result.rewarded ?? 0),
            clanCredit: (result.clan_credit ?? []).map(mapClanCredit),
            namedRegion: mapNamedRegion(result.named_region),
            energy: Number(result.energy),
            energyUpdatedAt: String(result.energy_updated_at),
          };
        case "insufficient_energy":
          return {
            outcome: "insufficient_energy",
            energy: Number(result.energy),
            energyUpdatedAt: String(result.energy_updated_at),
          };
        case "throttled":
          return { outcome: "throttled", retryAt: result.retry_at ?? iso(input.now) };
        case "cell_cleansing":
          return { outcome: "cell_cleansing", points: Number(result.points ?? 0) };
        case "profile_missing":
        case "daily_cap":
        case "heart_cell":
        case "heart_gone":
        case "not_blighted":
          return { outcome: result.outcome };
      }
      throw new Error(`blight_cleanse returned ${result.outcome}`);
    },

    async villageFavour(denKey: string, now: number): Promise<VillageFavour> {
      const raw = await rpc<unknown>("village_favour_state", {
        p_den: denKey,
        p_now: iso(now),
      });
      return (
        parseVillageFavour(raw) ?? {
          week: 0,
          leader: null,
          leaderPoints: 0,
          total: 0,
        }
      );
    },

    async heartForStrike(heartId, now): Promise<HeartForStrike | null> {
      const week = Math.floor(now / 3_600_000 / BLIGHT_WEEK_HOURS);
      const rows = await selectRows<DbHeart & { week: number }>(
        `blight_hearts?id=eq.${encodeURIComponent(String(heartId))}&week=eq.${week}&select=id,cell,biome,hp,max_hp,defeated_at,week&limit=1`,
      );
      const row = rows[0];
      return row ? { ...mapHeart(row), week: Number(row.week) } : null;
    },

    async applyHeartStrike(input: ApplyHeartStrikeInput): Promise<ApplyHeartStrikeResult> {
      type StrikeRaw = Parameters<typeof mapStrikeOutcome>[0];
      const result = await rpc<
        {
          outcome: string;
          stored?: {
            heart_id: number;
            seed: string;
            input: StoredBattleInputV2;
            result: StrikeRaw;
          };
          retry_at?: string;
          energy?: number;
          energy_updated_at?: string;
        } & Partial<StrikeRaw>
      >("heart_strike_apply", {
        p_user_id: input.userId,
        p_heart_id: input.heartId,
        p_request_id: input.requestId,
        p_damage: input.damage,
        p_seed: input.seed,
        p_input: input.input,
        p_cost: input.cost,
        p_now: iso(input.now),
        p_interval_ms: input.intervalMs,
        p_daily_cap: input.dailyCap,
        p_blightshards: input.blightshards,
        p_reward_species: input.rewardSpecies,
      });
      switch (result.outcome) {
        case "struck":
          return mapStrikeOutcome(result as StrikeRaw);
        case "duplicate": {
          const stored = result.stored as {
            heart_id: number;
            seed: string;
            input: StoredBattleInputV2;
            result: StrikeRaw;
          };
          const record: HeartStrikeStoredRecord = {
            heartId: Number(stored.heart_id),
            seed: stored.seed,
            input: stored.input,
            result: mapStrikeOutcome(stored.result),
          };
          return { outcome: "duplicate", stored: record };
        }
        case "insufficient_energy":
          return {
            outcome: "insufficient_energy",
            energy: Number(result.energy),
            energyUpdatedAt: String(result.energy_updated_at),
          };
        case "throttled":
          return { outcome: "throttled", retryAt: result.retry_at ?? iso(input.now) };
        case "profile_missing":
        case "daily_cap":
        case "heart_gone":
          return { outcome: result.outcome };
      }
      throw new Error(`heart_strike_apply returned ${result.outcome}`);
    },

    async worldBossForWeek(week: number): Promise<WorldBossRecordState | null> {
      const rows = await selectRows<DbWorldBoss>(
        `world_bosses?week=eq.${encodeURIComponent(String(week))}&select=week,biome,species_id,name,hp,max_hp,opens_at,closes_at,defeated_at&limit=1`,
      );
      const row = rows[0];
      return row ? mapWorldBoss(row) : null;
    },

    async worldBossEnsure(input: WorldBossEnsureInput): Promise<WorldBossRecordState> {
      const result = await rpc<DbWorldBoss>("world_boss_ensure", {
        p_week: input.week,
        p_biome: input.biome,
        p_species_id: input.speciesId,
        p_name: input.name,
        p_max_hp: input.maxHp,
        p_opens_at: iso(Date.parse(input.opensAt)),
        p_closes_at: iso(Date.parse(input.closesAt)),
        p_now: iso(input.now),
      });
      return mapWorldBoss(result);
    },

    async worldBossTurnout(week: number, now: number): Promise<WorldBossTurnout> {
      const result = await rpc<{
        active_players_7d: number;
        median_bout_damage: number | null;
        previous_outcome: WorldBossTurnout["previousOutcome"];
      }>("world_boss_turnout", { p_week: week, p_now: iso(now) });
      return {
        activePlayers7d: Number(result.active_players_7d ?? 0),
        medianBoutDamage:
          result.median_bout_damage === null || result.median_bout_damage === undefined
            ? null
            : Number(result.median_bout_damage),
        previousOutcome: result.previous_outcome ?? null,
      };
    },

    async worldBossStrikeFor(
      userId: string,
      requestId: string,
    ): Promise<WorldBossStrikeStoredRecord | null> {
      const rows = await selectRows<{
        week: number;
        seed: string;
        input: StoredBattleInputV2;
        result: Parameters<typeof mapWorldBossStrikeOutcome>[0];
      }>(
        `world_boss_strikes?player_id=eq.${encodeURIComponent(userId)}&request_id=eq.${encodeURIComponent(requestId)}&select=week,seed,input,result&limit=1`,
      );
      const row = rows[0];
      if (!row?.result || typeof row.result !== "object" || !("outcome" in row.result)) {
        return null;
      }
      return {
        week: Number(row.week),
        seed: row.seed,
        input: row.input,
        result: mapWorldBossStrikeOutcome(row.result),
      };
    },

    async applyWorldBossStrike(
      input: ApplyWorldBossStrikeInput,
    ): Promise<ApplyWorldBossStrikeResult> {
      type StrikeRaw = Parameters<typeof mapWorldBossStrikeOutcome>[0];
      const result = await rpc<
        {
          outcome: string;
          stored?: {
            week: number;
            seed: string;
            input: StoredBattleInputV2;
            result: StrikeRaw;
          };
          retry_at?: string;
          energy?: number;
          energy_updated_at?: string;
        } & Partial<StrikeRaw>
      >("world_boss_strike_apply", {
        p_user_id: input.userId,
        p_week: input.week,
        p_request_id: input.requestId,
        p_damage: input.damage,
        p_seed: input.seed,
        p_input: input.input,
        p_cost: input.cost,
        p_now: iso(input.now),
        p_interval_ms: input.intervalMs,
        p_daily_cap: input.dailyCap,
        p_knocked_out: input.knockedOutCreatureIds,
        p_ko_until: iso(input.koUntil),
        p_rewards: input.rewards,
        p_squad: input.squadCreatureIds,
      });
      switch (result.outcome) {
        case "struck":
          return mapWorldBossStrikeOutcome(result as StrikeRaw);
        case "duplicate": {
          const stored = result.stored as {
            week: number;
            seed: string;
            input: StoredBattleInputV2;
            result: StrikeRaw;
          };
          const record: WorldBossStrikeStoredRecord = {
            week: Number(stored.week),
            seed: stored.seed,
            input: stored.input,
            result: mapWorldBossStrikeOutcome(stored.result),
          };
          return { outcome: "duplicate", stored: record };
        }
        case "insufficient_energy":
          return {
            outcome: "insufficient_energy",
            energy: Number(result.energy),
            energyUpdatedAt: String(result.energy_updated_at),
          };
        case "throttled":
          return { outcome: "throttled", retryAt: result.retry_at ?? iso(input.now) };
        case "profile_missing":
        case "daily_cap":
        case "creature_not_found":
        case "creature_posted":
        case "creature_ko":
        case "boss_missing":
        case "boss_closed":
        case "boss_gone":
          return { outcome: result.outcome };
      }
      throw new Error(`world_boss_strike_apply returned ${result.outcome}`);
    },

    async blightStatus(userId, now): Promise<BlightStatusRecord> {
      const result = await rpc<{
        week: number;
        hearts: Array<
          DbHeart & {
            contributors: number;
            my_damage: number;
            rewarded: boolean;
            clans?: DbClanCredit[];
            landmark?: DbNamedRegion | null;
          }
        >;
        me: { cleanses: number; cell_points: number; heart_damage: number; today: number };
      }>("blight_status", { p_user_id: userId, p_now: iso(now) });
      return {
        week: Number(result.week),
        hearts: (result.hearts ?? []).map(
          (row): BlightHeartStatus => ({
            ...mapHeart(row),
            contributors: Number(row.contributors),
            myDamage: Number(row.my_damage),
            rewarded: Boolean(row.rewarded),
            clans: (row.clans ?? []).map(mapClanCredit),
            landmark: mapNamedRegion(row.landmark),
          }),
        ),
        me: {
          cleanses: Number(result.me?.cleanses ?? 0),
          cellPoints: Number(result.me?.cell_points ?? 0),
          heartDamage: Number(result.me?.heart_damage ?? 0),
          today: Number(result.me?.today ?? 0),
        },
      };
    },

    async clanForPlayer(userId, now): Promise<ClanPlayerViewRecord> {
      const result = await rpc<DbClanForPlayer>("clan_for_player", {
        p_user_id: userId,
        p_now: iso(now),
      });
      return mapClanForPlayer(result);
    },

    async createClan(input: CreateClanInput): Promise<CreateClanResult> {
      const result = await rpc<DbClanForPlayer & { outcome: string }>("create_clan", {
        p_user_id: input.userId,
        p_name: input.name,
        p_now: iso(input.now),
      });
      switch (result.outcome) {
        case "created":
          return { outcome: "created", player: mapClanForPlayer(result) };
        case "profile_missing":
        case "tribe_required":
        case "account_too_new":
        case "already_in_clan":
        case "invalid_name":
        case "name_taken":
          return { outcome: result.outcome };
        default:
          throw new Error(`create_clan returned ${result.outcome}`);
      }
    },

    async joinClan(input: JoinClanInput): Promise<JoinClanResult> {
      const result = await rpc<DbClanForPlayer & { outcome: string; retry_at?: string }>(
        "join_clan",
        {
          p_user_id: input.userId,
          p_clan_id: input.clanId,
          p_now: iso(input.now),
        },
      );
      switch (result.outcome) {
        case "joined":
          return { outcome: "joined", player: mapClanForPlayer(result) };
        case "leave_cooldown":
          return { outcome: "leave_cooldown", retryAt: result.retry_at ?? iso(input.now) };
        case "profile_missing":
        case "tribe_required":
        case "account_too_new":
        case "already_in_clan":
        case "clan_not_found":
        case "wrong_tribe":
        case "clan_full":
          return { outcome: result.outcome };
        default:
          throw new Error(`join_clan returned ${result.outcome}`);
      }
    },

    async leaveClan(input: LeaveClanInput): Promise<LeaveClanResult> {
      const result = await rpc<{
        outcome: string;
        disbanded?: boolean;
        clan_id?: string;
        successor_id?: string | null;
        cooldown_until?: string;
      }>("leave_clan", { p_user_id: input.userId, p_now: iso(input.now) });
      switch (result.outcome) {
        case "left":
          return {
            outcome: "left",
            disbanded: Boolean(result.disbanded),
            clanId: result.clan_id ?? "",
            successorId: result.successor_id ?? null,
            cooldownUntil: result.cooldown_until ?? iso(input.now),
          };
        case "profile_missing":
        case "not_in_clan":
          return { outcome: result.outcome };
        default:
          throw new Error(`leave_clan returned ${result.outcome}`);
      }
    },

    async manageClanMember(input: ManageClanInput): Promise<ManageClanResult> {
      const result = await rpc<{
        outcome: string;
        player_id?: string;
        rank?: string;
        warband?: number;
      }>("clan_manage_member", {
        p_user_id: input.userId,
        p_target_id: input.targetId,
        p_rank: input.rank,
        p_warband: input.warband,
        p_now: iso(input.now),
      });
      switch (result.outcome) {
        case "updated":
          return {
            outcome: "updated",
            playerId: result.player_id ?? input.targetId,
            rank: (result.rank ?? "member") as ClanRankRecord,
            warband: Number(result.warband ?? 1),
          };
        case "not_in_clan":
        case "member_not_found":
        case "bad_request":
        case "forbidden":
        case "invalid_rank":
        case "leader_locked":
        case "warband_full":
        case "officer_cap":
        case "captain_taken":
          return { outcome: result.outcome };
        default:
          throw new Error(`clan_manage_member returned ${result.outcome}`);
      }
    },

    async noteClanActivity(input: NoteClanInput): Promise<NoteClanResult> {
      const result = await rpc<{
        outcome: string;
        amount?: number;
        progress?: number;
        target?: number;
        day_points?: number;
        goal_kind?: string;
      }>("note_clan_activity", {
        p_user_id: input.userId,
        p_kind: input.kind,
        p_amount: input.amount,
        p_now: iso(input.now),
      });
      switch (result.outcome) {
        case "counted":
          return {
            outcome: "counted",
            amount: Number(result.amount ?? 0),
            progress: Number(result.progress ?? 0),
            target: Number(result.target ?? 1),
            dayPoints: Number(result.day_points ?? 0),
          };
        case "not_goal":
          return { outcome: "not_goal", goalKind: (result.goal_kind ?? "cleanse") as ClanGoalKind };
        case "daily_cap":
          return { outcome: "daily_cap", dayPoints: Number(result.day_points ?? 20) };
        case "too_new":
        case "no_clan":
        case "invalid_kind":
          return { outcome: result.outcome };
        default:
          throw new Error(`note_clan_activity returned ${result.outcome}`);
      }
    },

    async claimClanGoal(input: ClanGoalClaimInput): Promise<ClanGoalClaimResult> {
      const result = await rpc<{
        outcome: string;
        tier?: number;
        shells?: number;
        material?: string;
        material_count?: number;
        egg_species?: string | null;
        total_shells?: number;
        progress?: number;
        threshold?: number;
        week?: number;
      }>("clan_goal_claim", {
        p_user_id: input.userId,
        p_tier: input.tier,
        p_week: input.week,
        p_now: iso(input.now),
      });
      switch (result.outcome) {
        case "claimed":
        case "already_claimed":
          return {
            outcome: result.outcome,
            tier: Number(result.tier ?? input.tier),
            shells: Number(result.shells ?? 0),
            material: result.material ?? "",
            materialCount: Number(result.material_count ?? 0),
            eggSpecies: result.egg_species ?? null,
            totalShells: Number(result.total_shells ?? 0),
          };
        case "incomplete":
          return {
            outcome: "incomplete",
            tier: Number(result.tier ?? input.tier),
            progress: Number(result.progress ?? 0),
            threshold: Number(result.threshold ?? 0),
          };
        case "wrong_week":
          return { outcome: "wrong_week", week: Number(result.week ?? input.week) };
        case "profile_missing":
        case "not_in_clan":
        case "invalid_tier":
        case "too_new":
          return { outcome: result.outcome };
        default:
          throw new Error(`clan_goal_claim returned ${result.outcome}`);
      }
    },

    async claimClanWarbandGoal(input: ClanWarbandClaimInput): Promise<ClanWarbandClaimResult> {
      const result = await rpc<{
        outcome: string;
        warband?: number;
        shells?: number;
        material?: string;
        material_count?: number;
        total_shells?: number;
        progress?: number;
        target?: number;
        week?: number;
      }>("clan_warband_claim", {
        p_user_id: input.userId,
        p_week: input.week,
        p_now: iso(input.now),
      });
      switch (result.outcome) {
        case "claimed":
        case "already_claimed":
          return {
            outcome: result.outcome,
            warband: Number(result.warband ?? 1),
            shells: Number(result.shells ?? 0),
            material: result.material ?? "",
            materialCount: Number(result.material_count ?? 0),
            totalShells: Number(result.total_shells ?? 0),
          };
        case "incomplete":
          return {
            outcome: "incomplete",
            warband: Number(result.warband ?? 1),
            progress: Number(result.progress ?? 0),
            target: Number(result.target ?? 1),
          };
        case "wrong_week":
          return { outcome: "wrong_week", week: Number(result.week ?? input.week) };
        case "profile_missing":
        case "not_in_clan":
        case "too_new":
          return { outcome: result.outcome };
        default:
          throw new Error(`clan_warband_claim returned ${result.outcome}`);
      }
    },

    async clanSummary(input: ClanSummaryInput): Promise<ClanSummaryResult> {
      const result = await rpc<DbClanSummary>("clan_summary", {
        p_user_id: input.userId,
        p_clan_id: input.clanId,
        p_now: iso(input.now),
      });
      if (result.outcome === "profile_missing") {
        return { outcome: "profile_missing" };
      }
      if (result.outcome !== "ok" || !result.clan || !result.rank || !result.goal) {
        return { outcome: "clan_not_found" };
      }
      return {
        outcome: "ok",
        summary: {
          clan: {
            id: result.clan.id,
            tribeId: result.clan.tribe_id,
            name: result.clan.name,
            bannerSeed: result.clan.banner_seed,
            createdAt: result.clan.created_at,
            memberCount: Number(result.clan.member_count),
            activeMembers: Number(result.clan.active_members),
          },
          rank: {
            bracket: result.rank.bracket as ClanBracketId,
            rank: Number(result.rank.rank),
            rateBp: Number(result.rank.rate_bp),
            progress: Number(result.rank.progress),
          },
          goal: mapClanGoal(result.goal),
          contributors: (result.contributors ?? []).map((row) => ({
            playerId: row.player_id,
            displayName: row.display_name,
            rank: row.rank as ClanRankRecord,
            warband: Number(row.warband),
            weekPoints: Number(row.week_points),
            isMe: Boolean(row.is_me),
          })),
          namedRegions: (result.named_regions ?? []).map((row) => ({
            name: row.name,
            cell: Number(row.cell),
            biome: row.biome,
            heartId:
              row.heart_id === null || row.heart_id === undefined ? null : Number(row.heart_id),
            week: Number(row.week),
            createdAt: row.created_at,
          })),
          me: result.me
            ? {
                rank: result.me.rank as ClanRankRecord,
                warband: Number(result.me.warband),
                joinedAt: result.me.joined_at,
                weekPoints: Number(result.me.week_points),
              }
            : null,
        },
      };
    },

    async clanRoster(input: ClanRosterInput): Promise<ClanRosterResult> {
      const result = await rpc<DbClanRoster>("clan_roster", {
        p_user_id: input.userId,
        p_clan_id: input.clanId,
        p_page: input.page,
        p_query: input.query,
        p_now: iso(input.now),
      });
      switch (result.outcome) {
        case "ok":
          return {
            outcome: "ok",
            page: Number(result.page ?? input.page),
            pageSize: Number(result.page_size ?? 25),
            total: Number(result.total ?? 0),
            members: (result.members ?? []).map((row) => ({
              playerId: row.player_id,
              displayName: row.display_name,
              rank: row.rank as ClanRankRecord,
              warband: Number(row.warband),
              joinedAt: row.joined_at,
              weekPoints: Number(row.week_points),
              active: Boolean(row.active),
            })),
          };
        case "profile_missing":
        case "clan_not_found":
        case "not_member":
          return { outcome: result.outcome };
        default:
          throw new Error(`clan_roster returned ${result.outcome}`);
      }
    },

    async clanList(input: ClanListInput): Promise<ClanListResult> {
      const result = await rpc<DbClanList>("clan_list", {
        p_user_id: input.userId,
        p_query: input.query,
        p_page: input.page,
        p_now: iso(input.now),
      });
      switch (result.outcome) {
        case "ok": {
          const clans: ClanListEntryRecord[] = (result.clans ?? []).map((row) => ({
            id: row.id,
            tribeId: row.tribe_id,
            name: row.name,
            bannerSeed: row.banner_seed,
            createdAt: row.created_at,
            memberCount: Number(row.member_count),
            activeMembers: Number(row.active_members),
            bracket: row.bracket as ClanBracketId,
            rank: Number(row.rank),
            rateBp: Number(row.rate_bp),
            goal: mapClanGoal(row.goal),
          }));
          return {
            outcome: "ok",
            page: Number(result.page ?? input.page),
            pageSize: Number(result.page_size ?? 20),
            total: Number(result.total ?? 0),
            clans,
          };
        }
        case "profile_missing":
        case "tribe_required":
          return { outcome: result.outcome };
        default:
          throw new Error(`clan_list returned ${result.outcome}`);
      }
    },

    async listLandmarks(): Promise<LandmarkRecord[]> {
      const rows = await selectRows<DbLandmark>(
        "landmark_names?select=name,cell,biome,clan_id,clan_name,heart_id,week,created_at&order=created_at.desc,id.desc&limit=200",
      );
      return rows.map((row) => ({
        name: row.name,
        cell: Number(row.cell),
        biome: row.biome,
        clanId: row.clan_id,
        clanName: row.clan_name,
        heartId: row.heart_id === null ? null : Number(row.heart_id),
        week: Number(row.week),
        createdAt: row.created_at,
      }));
    },

    async noteQuestActivity(userId, day, tags, now): Promise<void> {
      await rpc<unknown>("quest_note", {
        p_user_id: userId,
        p_day: day,
        p_tags: tags,
        p_now: iso(now),
      });
    },

    async questState(input): Promise<QuestStateRecord | null> {
      const result = await rpc<{
        outcome: string;
        week_seed?: string | null;
        shells?: number;
        reroll_slot?: number | null;
        day_counters?: unknown;
        week_counters?: unknown;
        claims?: Array<{
          period_kind: QuestPeriod;
          period: number;
          slot: number;
          template_id: string;
          reward: DbQuestReward;
          claimed_at: string;
        }>;
        streak?: DbStreak | null;
        hatched_at?: string | null;
        trail?: DbTrail;
        daily_systems?: number | null;
        weekly_systems?: number | null;
      }>("quest_state", {
        p_user_id: input.userId,
        p_day: input.day,
        p_week: input.week,
        p_week_start_day: input.weekStartDay,
        p_week_seed: input.weekSeed,
        p_now: iso(input.now),
      });
      if (result.outcome !== "ok") {
        return null;
      }
      return {
        // Migration 0061 adds these; an older database answers without them.
        ...(result.trail !== undefined
          ? {
              onboarding: {
                hatchedAt: result.hatched_at ?? null,
                trail: mapTrail(result.trail),
                dailySystems: optionalMask(result.daily_systems),
                weeklySystems: optionalMask(result.weekly_systems),
              },
            }
          : {}),
        weekSeed: result.week_seed ?? null,
        shells: Number(result.shells ?? 0),
        rerollSlot:
          result.reroll_slot === null || result.reroll_slot === undefined
            ? null
            : Number(result.reroll_slot),
        dayCounters: mapCounters(result.day_counters),
        weekCounters: mapCounters(result.week_counters),
        claims: (result.claims ?? []).map((row) => ({
          periodKind: row.period_kind,
          period: Number(row.period),
          slot: Number(row.slot),
          templateId: row.template_id,
          reward: mapQuestReward(row.reward),
          claimedAt: row.claimed_at,
        })),
        streak: mapStreak(result.streak),
      };
    },

    async pinQuestSystems(input) {
      const result = await rpc<{
        outcome: string;
        daily_systems?: number | null;
        weekly_systems?: number | null;
      }>("quest_pin_systems", {
        p_user_id: input.userId,
        p_day: input.day,
        p_week: input.week,
        p_daily: input.daily,
        p_weekly: input.weekly,
        p_now: iso(input.now),
      });
      if (result.outcome !== "pinned") {
        return null;
      }
      return {
        daily: optionalMask(result.daily_systems),
        weekly: optionalMask(result.weekly_systems),
      };
    },

    async saveTrail(input): Promise<SaveTrailResult> {
      const result = await rpc<{ outcome: string; trail?: DbTrail }>("trail_save", {
        p_user_id: input.userId,
        p_done: input.done,
        p_steps: input.steps,
        p_skipped: input.skipped,
        p_show_everything: input.showEverything,
        p_now: iso(input.now),
      });
      switch (result.outcome) {
        case "saved":
          return { outcome: "saved", trail: mapTrail(result.trail) };
        case "invalid":
          return { outcome: "invalid" };
        default:
          return { outcome: "profile_missing" };
      }
    },

    async rerollQuest(userId, day, slot, now): Promise<RerollQuestResult> {
      const result = await rpc<{ outcome: string }>("quest_reroll", {
        p_user_id: userId,
        p_day: day,
        p_slot: slot,
        p_now: iso(now),
      });
      switch (result.outcome) {
        case "rerolled":
        case "already_rerolled":
        case "claimed":
          return result.outcome;
        default:
          return "profile_missing";
      }
    },

    async claimQuest(input): Promise<ClaimQuestResult> {
      const result = await rpc<{
        outcome: string;
        reward?: DbQuestReward;
        bonus?: { days: number; shells: number; egg_species: string | null } | null;
        shells?: number;
        energy?: number;
        energy_updated_at?: string;
        streak?: DbStreak | null;
      }>("quest_claim", {
        p_user_id: input.userId,
        p_period_kind: input.periodKind,
        p_period: input.period,
        p_slot: input.slot,
        p_template_id: input.templateId,
        p_shells: input.shells,
        p_energy: input.energy,
        p_xp: input.xp,
        p_tp: input.tp,
        p_egg_species: input.eggSpecies,
        p_material: input.material ?? null,
        p_material_count: input.materialCount ?? 0,
        p_scroll_id: input.scrollId ?? null,
        p_scroll_shells: input.scrollShells ?? 0,
        p_day: input.day,
        p_now: iso(input.now),
        p_bonus_shells: input.bonusShells,
        p_bonus_egg_species: input.bonusEggSpecies,
      });
      switch (result.outcome) {
        case "claimed":
        case "already_claimed":
          return {
            outcome: result.outcome,
            reward: mapQuestReward(result.reward),
            bonus: result.bonus
              ? {
                  days: Number(result.bonus.days),
                  shells: Number(result.bonus.shells),
                  eggSpecies: result.bonus.egg_species ?? null,
                }
              : null,
            shells: Number(result.shells ?? 0),
            energy: Number(result.energy ?? 0),
            energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
            streak: mapStreak(result.streak),
          };
        case "invalid":
          return { outcome: "invalid" };
        default:
          return { outcome: "profile_missing" };
      }
    },

    async bustleStoreFetch(input: BustleStoreFetchInput): Promise<BustleStoreFetchResult> {
      const result = await rpc<{ outcome: string; day?: number; total?: number; reason?: string }>(
        "bustle_store_fetch",
        {
          p_day: input.day,
          p_list_id: input.listId,
          p_raw: input.raw,
          p_views: input.views,
          p_radar: input.radar,
          p_now: iso(input.now),
        },
      );
      if (result.outcome === "stored") {
        return {
          outcome: "stored",
          day: Number(result.day ?? input.day),
          total: Number(result.total ?? 0),
        };
      }
      return { outcome: "invalid", reason: String(result.reason ?? result.outcome) };
    },

    async bustleNextBatch(limit: number): Promise<BustleNextBatchResult> {
      const result = await rpc<{
        outcome: string;
        day?: number;
        offset?: number;
        total?: number;
        rows?: Array<{ rank?: number; domain?: string }>;
      }>("bustle_next_batch", { p_limit: limit });
      if (result.outcome === "batch") {
        const rows = (result.rows ?? []).map((row) => ({
          rank: Number(row.rank),
          domain: String(row.domain ?? ""),
        }));
        return {
          outcome: "batch",
          day: Number(result.day ?? 0),
          offset: Number(result.offset ?? 0),
          total: Number(result.total ?? 0),
          rows,
        };
      }
      if (result.outcome === "finalize") {
        return {
          outcome: "finalize",
          day: Number(result.day ?? 0),
          offset: Number(result.offset ?? 0),
          total: Number(result.total ?? 0),
          rows: [],
        };
      }
      return { outcome: "none" };
    },

    async bustleApplyBatch(input: BustleApplyBatchInput): Promise<BustleApplyBatchResult> {
      const result = await rpc<{
        outcome: string;
        day?: number;
        processed?: number;
        total?: number;
        done?: boolean;
      }>("bustle_apply_batch", {
        p_day: input.day,
        p_offset: input.offset,
        p_rows: input.rows,
        p_now: iso(input.now),
      });
      if (result.outcome === "not_found") {
        return { outcome: "not_found" };
      }
      return {
        outcome: result.outcome === "done" ? "done" : "applied",
        day: Number(result.day ?? input.day),
        processed: Number(result.processed ?? 0),
        total: Number(result.total ?? 0),
        done: Boolean(result.done),
      };
    },

    async bustleRegionBases(day: number): Promise<Partial<Record<BiomeId, number>>> {
      const result = await rpc<unknown>("bustle_region_bases", { p_day: day });
      return mapBustleNumberRecord(result);
    },

    async bustleHistory(day: number): Promise<BustleHistoryRecord> {
      const result = await rpc<{
        outcome?: string;
        views?: unknown;
        radar?: unknown;
        history?: unknown;
      }>("bustle_history", { p_day: day });
      return {
        views: mapBustleNumberRecord(result.views),
        radar: mapBustleRadarRecord(result.radar),
        history: mapBustleHistory(result.history),
      };
    },

    async bustlePublishDay(input: BustlePublishInput): Promise<BustlePublishResult> {
      const result = await rpc<{
        outcome: string;
        day?: number;
        etag?: string;
        sites?: number;
        bytes?: number;
      }>("bustle_publish_day", {
        p_day: input.day,
        p_regions: input.regions.map((region) => ({
          biome: region.biome,
          base_score: region.baseScore,
          trend: region.trend,
          bustle_byte: region.bustleByte,
          festival: region.festival,
          quiet: region.quiet,
        })),
        p_now: iso(input.now),
      });
      if (result.outcome !== "published") {
        return { outcome: "not_found" };
      }
      return {
        outcome: "published",
        day: Number(result.day ?? input.day),
        etag: String(result.etag ?? ""),
        sites: Number(result.sites ?? 0),
        bytes: Number(result.bytes ?? 0),
      };
    },

    async bustleRegions(): Promise<BustleRegionsRecord | null> {
      const result = await rpc<{
        outcome?: string;
        day?: number;
        rows?: Array<{ biome?: string; bustle_byte?: number; festival?: boolean; quiet?: boolean }>;
      }>("bustle_regions", {});
      if (result.outcome !== "ok" || !Array.isArray(result.rows)) {
        return null;
      }
      const rows: BustleRegionRowRecord[] = [];
      for (const row of result.rows) {
        const biome = mapBustleBiome(row.biome);
        if (biome === null) {
          continue;
        }
        rows.push({
          biome,
          bustleByte: Math.min(255, Math.max(0, Math.round(Number(row.bustle_byte ?? 0)))),
          festival: Boolean(row.festival),
          quiet: Boolean(row.quiet),
        });
      }
      return { day: Number(result.day ?? 0), rows };
    },

    async bustleSites(): Promise<BustleSitesRecord | null> {
      const result = await rpc<{
        outcome?: string;
        day?: number;
        etag?: string;
        body?: string;
      }>("bustle_sites", {});
      if (result.outcome !== "ok" || typeof result.body !== "string") {
        return null;
      }
      return {
        day: Number(result.day ?? 0),
        etag: String(result.etag ?? ""),
        body: result.body,
      };
    },

    async worldTick(now): Promise<WorldPulse | null> {
      return parsePulse(await rpc<unknown>("world_tick", { p_now: iso(now) }));
    },

    async getPulse(hour): Promise<WorldPulse | null> {
      return parsePulse(await rpc<unknown>("world_pulse_at", { p_hour: iso(hour * HOUR_MS) }));
    },

    async listTitles(userId: string) {
      const raw = await rpc<unknown>("trainer_titles_list", { p_user_id: userId });
      return Array.isArray(raw) ? raw.filter((t): t is string => typeof t === "string") : [];
    },

    async seasonState(now: number) {
      const raw = await rpc<unknown>("season_state", { p_now: iso(now) });
      const parsed = parseSeasonState(raw);
      if (!parsed) {
        throw new Error("season_state returned invalid data");
      }
      return parsed;
    },

    async seasonApplyTick(now: number) {
      const raw = await rpc<{ season?: number; started?: boolean; archived?: number[] }>(
        "season_apply_tick",
        { p_now: iso(now) },
      );
      return {
        season: Number(raw?.season) || 0,
        started: raw?.started === true,
        archived: Array.isArray(raw?.archived)
          ? raw.archived.map(Number).filter(Number.isFinite)
          : [],
      };
    },

    async seasonAddRenown(userId: string, amount: number, now: number) {
      const granted = await rpc<number>("season_add_renown", {
        p_user_id: userId,
        p_amount: amount,
        p_now: iso(now),
      });
      return Number(granted) || 0;
    },

    async biomeControl(now: number) {
      const raw = await rpc<unknown>("biome_control_state", { p_now: iso(now) });
      const parsed = parseBiomeControlState(raw);
      if (!parsed) {
        throw new Error("biome_control_state returned invalid data");
      }
      return parsed;
    },

    async worldEventsReplaceSource(
      source: string,
      events: readonly WorldEventRecord[],
      now: number,
    ): Promise<number> {
      const result = await rpc<number>("world_events_replace_source", {
        p_source: source,
        p_events: events,
        p_now: iso(now),
      });
      return Number(result) || 0;
    },

    async listDex(userId): Promise<DexRecord[]> {
      const rows = await rpc<
        Array<{
          species_id: CreatureSpeciesId;
          times_seen: number;
          times_caught: number;
          first_seen_at: string | null;
          first_caught_at: string | null;
          owned: number;
          variant?: boolean;
          night?: boolean;
          weathers?: string[] | null;
          bred?: boolean;
        }>
      >("player_dex_list", { p_user_id: userId });
      return rows.map((row) => ({
        speciesId: row.species_id,
        timesSeen: Number(row.times_seen),
        timesCaught: Number(row.times_caught),
        firstSeenAt: row.first_seen_at,
        firstCaughtAt: row.first_caught_at,
        owned: Number(row.owned),
        variant: row.variant === true,
        night: row.night === true,
        weathers: Array.isArray(row.weathers) ? row.weathers : [],
        bred: row.bred === true,
      }));
    },

    async forageMaterial(input): Promise<ForageResult> {
      const result = await rpc<{
        outcome: string;
        material?: string;
        count?: number;
        forages_today?: number;
      }>("forage_material", {
        p_user_id: input.userId,
        p_den_key: input.denKey,
        p_material: input.material,
        p_day: input.day,
        p_daily_cap: input.dailyCap,
        p_now: iso(input.now),
      });
      if (result.outcome === "foraged") {
        return {
          outcome: "foraged",
          material: result.material ?? input.material,
          count: Number(result.count ?? 0),
          foragesToday: Number(result.forages_today ?? 0),
        };
      }
      return {
        outcome: result.outcome as "already_foraged" | "daily_cap" | "invalid" | "profile_missing",
      };
    },

    async grantMaterial(userId, material, count, now): Promise<GrantMaterialResult> {
      const result = await rpc<{ outcome: string; count?: number }>("grant_material", {
        p_user_id: userId,
        p_material: material,
        p_count: count,
        p_now: iso(now),
      });
      if (result.outcome === "granted") {
        return { outcome: "granted", material, count: Number(result.count ?? 0) };
      }
      return { outcome: result.outcome === "profile_missing" ? "profile_missing" : "invalid" };
    },

    async giftMaterial(input): Promise<GiftResult> {
      const result = await rpc<{ outcome: string; balance?: number }>("gift_material", {
        p_user_id: input.userId,
        p_recipient_id: input.recipientId,
        p_material: input.material,
        p_count: input.count,
        p_day: input.day,
        p_daily_cap: input.dailyCap,
        p_max_count: input.maxCount,
        p_min_account_age_days: input.minAccountAgeDays,
        p_now: iso(input.now),
      });
      if (result.outcome === "gifted") {
        return {
          outcome: "gifted",
          material: input.material,
          count: input.count,
          balance: Number(result.balance ?? 0),
        };
      }
      return { outcome: result.outcome as Exclude<GiftResult["outcome"], "gifted"> };
    },

    async villageClaim(input): Promise<VillageClaimResult> {
      const result = await rpc<{
        outcome: string;
        shells?: number;
        reward_shells?: number;
        village_helps?: number;
        claims_today?: number;
        material?: string;
        have?: number;
        need?: number;
      }>("village_claim", {
        p_user_id: input.userId,
        p_utc_day: input.day,
        p_bucket16: input.bucket16,
        p_kind: input.kind,
        p_shells: input.shells,
        p_material: input.material,
        p_material_count: input.materialCount,
        p_bonus_material: input.bonusMaterial,
        p_species_id: input.speciesId,
        p_creature_id: input.creatureId,
        p_now: iso(input.now),
      });
      switch (result.outcome) {
        case "claimed":
          return {
            outcome: "claimed",
            shells: Number(result.shells ?? 0),
            rewardShells: Number(result.reward_shells ?? 0),
            villageHelps: Number(result.village_helps ?? 0),
            claimsToday: Number(result.claims_today ?? 0),
          };
        case "materials_missing":
          return {
            outcome: "materials_missing",
            material: result.material ?? "",
            have: Number(result.have ?? 0),
            need: Number(result.need ?? 0),
          };
        case "already_helped":
        case "daily_limit":
        case "invalid":
        case "profile_missing":
        case "condition_not_met":
          return { outcome: result.outcome };
        default:
          return { outcome: "invalid" };
      }
    },

    async villageDonate(input): Promise<VillageDonateResult> {
      const result = await rpc<{
        outcome: string;
        spent_shells?: number;
        donated_today?: number;
        remaining?: number;
        shells?: number;
        pending_credited?: boolean;
      }>("village_donate", {
        p_user_id: input.userId,
        p_utc_day: input.day,
        p_bucket16: input.bucket16,
        p_shells: input.shells,
        p_now: iso(input.now),
        p_village_key: input.villageKey,
      });
      switch (result.outcome) {
        case "donated":
          return {
            outcome: "donated",
            spentShells: Number(result.spent_shells ?? 0),
            donatedToday: Number(result.donated_today ?? 0),
            remaining: Number(result.remaining ?? 0),
            shells: Number(result.shells ?? 0),
            pendingCredited: result.pending_credited === true,
          };
        case "daily_cap":
          return {
            outcome: "daily_cap",
            donatedToday: Number(result.donated_today ?? 0),
            remaining: Number(result.remaining ?? 0),
          };
        case "insufficient_shells":
          return {
            outcome: "insufficient_shells",
            shells: Number(result.shells ?? 0),
            remaining: Number(result.remaining ?? 0),
          };
        case "profile_missing":
        case "invalid":
          return { outcome: result.outcome };
        default:
          return { outcome: "invalid" };
      }
    },

    async notePlayerTitles(userId, titleIds, now): Promise<string[]> {
      const added = await rpc<string[] | null>("note_trainer_titles", {
        p_user_id: userId,
        p_title_ids: [...titleIds],
        p_now: iso(now),
      });
      return Array.isArray(added) ? added.map(String) : [];
    },
    async listPlayerTitles(userId): Promise<TitleRecord[]> {
      const rows = await rpc<Array<{ title_id: string; earned_at: string }> | null>(
        "trainer_titles_list",
        { p_user_id: userId },
      );
      return (rows ?? []).map((row) => ({ titleId: row.title_id, earnedAt: row.earned_at }));
    },
    async countDenWins(userId): Promise<number> {
      const rows = await selectRows<{ id: string }>(
        `battles?attacker_id=eq.${encodeURIComponent(userId)}&winner=eq.attacker&select=id`,
      );
      return rows.length;
    },
    async listOwnedTitles(userId): Promise<string[]> {
      const rows = await selectRows<{ sku: string }>(
        `trades?user_id=eq.${encodeURIComponent(userId)}&sku=like.title:*&select=sku`,
      );
      const slugs = new Set<string>();
      for (const row of rows) {
        const slug = row.sku.startsWith("title:") ? row.sku.slice("title:".length) : "";
        if (slug) {
          slugs.add(slug);
        }
      }
      return [...slugs].sort();
    },
    async setProfileTitle(userId, slug): Promise<ProfileRecord | null> {
      const response = await fetchImpl(
        `${baseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`,
        {
          method: "PATCH",
          headers: {
            ...headers,
            "Content-Type": "application/json",
            Prefer: "return=representation",
          },
          body: JSON.stringify({ title: slug }),
        },
      );
      if (!response.ok) {
        throw new Error(`Supabase update failed with status ${response.status}`);
      }
      const rows = (await response.json()) as DbProfile[];
      return rows[0] ? mapProfile(rows[0]) : null;
    },
    async listMaterials(userId): Promise<InventoryRecord[]> {
      const rows = await selectRows<{ materials: Record<string, number> | null }>(
        `profiles?id=eq.${encodeURIComponent(userId)}&select=materials&limit=1`,
      );
      return materialRows(rows[0]?.materials ?? null);
    },

    async craftRecipe(input): Promise<CraftResult> {
      const result = await rpc<{
        outcome: string;
        kind?: string;
        den_key?: string;
        tiers?: unknown;
        expires_at?: string;
        strength?: number;
        creature_id?: string;
        blight_care_days?: number;
        egg_id?: string;
        hatch_at?: string;
        missing?: Array<{ material: string; short: number }>;
      }>("craft_recipe", {
        p_user_id: input.userId,
        p_recipe: input.recipe,
        p_kind: input.kind,
        p_inputs: input.inputs.map((entry) => ({ material: entry.material, count: entry.count })),
        p_target: input.target,
        p_now: iso(input.now),
        p_care_days: BLIGHT.careDays,
      });
      switch (result.outcome) {
        case "crafted": {
          const effect = mapCraftEffect(result);
          if (!effect) {
            throw new Error(`craft_recipe returned an unreadable ${result.kind} effect`);
          }
          const inventory = await selectRows<{ materials: Record<string, number> | null }>(
            `profiles?id=eq.${encodeURIComponent(input.userId)}&select=materials&limit=1`,
          );
          return {
            outcome: "crafted",
            effect,
            inventory: materialRows(inventory[0]?.materials ?? null),
          };
        }
        case "insufficient_materials":
          return {
            outcome: "insufficient_materials",
            missing: (result.missing ?? []).map((entry) => ({
              material: entry.material,
              count: Number(entry.short),
            })),
          };
        case "den_not_owned":
        case "not_blighted":
        case "lure_active":
        case "egg_already_warmed":
        case "invalid":
        case "profile_missing":
        case "creature_not_found":
        case "egg_not_found":
          return { outcome: result.outcome };
        default:
          throw new Error(`craft_recipe returned ${result.outcome}`);
      }
    },

    async getLure(denKey, now): Promise<ActiveLureRecord | null> {
      const rows = await selectRows<DbLure>(
        `site_lures?den_key=eq.${encodeURIComponent(denKey)}&expires_at=gt.${iso(now)}&limit=1`,
      );
      return rows[0] ? mapLure(rows[0]) : null;
    },

    async listLures(now): Promise<ActiveLureRecord[]> {
      const rows = await selectRows<DbLure>(
        `site_lures?expires_at=gt.${iso(now)}&order=expires_at.desc&limit=50`,
      );
      return rows.map(mapLure);
    },
    async noteDexTier(input): Promise<void> {
      await rpc<unknown>("note_dex_tier", {
        p_user_id: input.userId,
        p_species_id: input.speciesId,
        p_variant: input.variant === true,
        p_night: input.night === true,
        p_weather: input.weather ?? null,
        p_bred: input.bred === true,
        p_now: iso(input.now),
      });
    },

    async releaseCreature(input: ReleaseCreatureInput): Promise<ReleaseCreatureResult> {
      const result = await rpc<{
        outcome: string;
        species_id?: CreatureSpeciesId;
        biome?: BiomeId;
        shells_awarded?: number;
        shells?: number;
        abundance_before?: number | null;
        abundance_after?: number | null;
        retry_at?: string;
      }>("release_creature", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_biome: input.biome,
        p_now: iso(input.now),
        p_daily_cap: input.dailyCap,
        p_shells: input.shells,
        p_gain: input.gain,
      });
      if (result.outcome === "released" && result.species_id && result.biome) {
        return {
          outcome: "released",
          speciesId: result.species_id,
          biome: result.biome,
          shellsAwarded: Number(result.shells_awarded ?? 0),
          shells: Number(result.shells ?? 0),
          abundanceBefore:
            result.abundance_before === null || result.abundance_before === undefined
              ? null
              : Number(result.abundance_before),
          abundanceAfter:
            result.abundance_after === null || result.abundance_after === undefined
              ? null
              : Number(result.abundance_after),
        };
      }
      if (result.outcome === "release_cap") {
        return { outcome: "release_cap", retryAt: result.retry_at ?? iso(input.now) };
      }
      switch (result.outcome) {
        case "profile_missing":
        case "creature_not_found":
        case "starter_protected":
        case "creature_posted":
        case "last_of_species":
        case "invalid":
          return { outcome: result.outcome };
        default:
          return { outcome: "invalid" };
      }
    },
  };
}

/** The materials wallet (profiles.materials, shared with the den yield) as a sorted list. */
function materialRows(materials: Record<string, number> | null): InventoryRecord[] {
  if (!materials) {
    return [];
  }
  return Object.entries(materials)
    .filter(([, count]) => Number(count) > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([material, count]) => ({ material, count: Number(count) }));
}

export type { PickTribeResult };
