import {
  type ActivityEventRecord,
  advanceStreak,
  type BiomeControlState,
  type BiomeId,
  BLIGHT,
  BLIGHT_WEEK_HOURS,
  BUSTLE,
  blightedCount,
  blightGuardShiftMs,
  bondTierOf,
  CLAN,
  CLAN_RANKS,
  type ClanBracketId,
  CREATURE_STATS,
  type CreatureGenome,
  type CreatureProgressFields,
  type CreatureSpeciesId,
  cellBiome,
  checkTraining,
  clanGoalEggSpecies,
  clanGoalMaterial,
  clanGoalTarget,
  clanGoalThreshold,
  clanSizeBracket,
  clanWarbandGoal,
  clanWeeklyGoal,
  cleanTrainerName,
  controlWeekStart as controlWeek,
  DEN_SNAPSHOT_LIMIT,
  decodeBlightGrid,
  denCell,
  denStrengthAt,
  denTierAt,
  EMPTY_TRAIL_RECORD,
  ENERGY,
  encodeBlightGrid,
  energyAt,
  HOUR_MS,
  heartPhase,
  isBiomeId,
  isCuratedClanName,
  isDenBlighted,
  isGuardExpired,
  koStateAt,
  levelForXp,
  MAP_CONTESTED_WINDOW_MS,
  MAP_FLAG_BLIGHT,
  MAP_FLAG_CONTESTED,
  MAP_FLAG_FLIPPED,
  MAP_FLIPPED_WINDOW_MS,
  MAP_HOURS_HELD_CAP,
  MAX_POSTED_CREATURES,
  type MapCloseCellWire,
  type MapCloseDenWire,
  type MapCloseTile,
  type MapCuratedOwnersFile,
  type MapVillagePage,
  type MapWorldCellWire,
  type MapWorldFile,
  mapBits,
  mapKeyPrefix,
  mapScore,
  maxOrderSlots,
  mergeTrailRecord,
  normaliseTraining,
  type ProgressAward,
  type ProgressUpdate,
  parseLoadout,
  parseOrders,
  pickScrollReward,
  placeHearts,
  type QuestStreak,
  questDay,
  questWeek,
  regionNameFor,
  SCOUT_EGG,
  SEASON_ANCHOR_MS,
  SEASON_RULES,
  type SeasonState,
  type SettlementClass,
  STARTER_ITEM_ID,
  type StatBlock,
  seasonAt,
  settlementClassFor,
  spendEnergy,
  stepBlight,
  TRAIL_DONE_MAX,
  TRAIL_STEPS_MAX,
  TRIBE_IDS,
  TRIBES,
  type TribeId,
  trainingTotal,
  VILLAGE_FAVOUR,
  type VillageFavour,
  villageWeek,
  WARDEN,
  WORLD_BIOMES,
  WORLD_BOSS,
  type WorldEventRecord,
  type WorldPulse,
  wardenOrder,
  weatherBlock,
  worldHour,
} from "@wildweb/shared";
import type {
  BlightClanCredit,
  BlightHeartStatus,
  BlightStatusRecord,
  CleanseInput,
  CleanseResult,
  HeartRecord,
  NamedRegion,
} from "../src/blight";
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
} from "../src/bustle";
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
} from "../src/clans";
import type {
  ApplyHeartStrikeInput,
  ApplyHeartStrikeResult,
  HeartForStrike,
  HeartStrikeOutcome,
  HeartStrikeStoredRecord,
} from "../src/heart-strike";
import type {
  ClaimQuestInput,
  ClaimQuestResult,
  PinQuestSystemsInput,
  QuestClaimRecord,
  QuestStateInput,
  QuestStateRecord,
  RerollQuestResult,
} from "../src/quests";
import type {
  ApplyChallengeInput,
  ApplyChallengeResult,
  AttemptCatchInput,
  AttemptCatchResult,
  BattleRecord,
  BreedCreaturesInput,
  BreedCreaturesResult,
  ChallengeDefender,
  ChallengeRefusal,
  ChronicleEntryRecord,
  CreatureRecord,
  DecayResult,
  DenGuardRecord,
  DenRecord,
  DenSnapshotResult,
  DexRecord,
  EggRecord,
  EventMaterialRecord,
  EventRewardGrantInput,
  EventRewardGrantResult,
  FreeRenameResult,
  GameRepository,
  GuardDenInput,
  GuardDenResult,
  GuardedDenRecord,
  HatchEggInput,
  HatchEggResult,
  HatchResult,
  InventoryItemRecord,
  MapBackfillRow,
  MapUnpositionedDen,
  NoteDexTierInput,
  PickTribeResult,
  PrepareChallengeInput,
  PrepareChallengeResult,
  ProfileRecord,
  ReleaseCreatureInput,
  ReleaseCreatureResult,
  ScoutDenInput,
  ScoutDenResult,
  SetItemInput,
  SetItemResult,
  SetLoadoutInput,
  SetLoadoutResult,
  SetOrdersInput,
  SetOrdersResult,
  TeachScrollInput,
  TeachScrollResult,
  TitleRecord,
  TradeBuyInput,
  TradeBuyResult,
  TrainCreatureInput,
  TrainCreatureResult,
  TribeCounts,
} from "../src/repository";
import type { SaveTrailInput, SaveTrailResult } from "../src/trail";
import type {
  VillageClaimInput,
  VillageClaimResult,
  VillageDonateInput,
  VillageDonateResult,
} from "../src/villages";

/** The D2 fields of a creature record, as challenge_prepare's extra read returns them. */
export function progressOf(c: CreatureRecord): CreatureProgressFields | undefined {
  return c.genes === undefined
    ? undefined
    : {
        genes: c.genes,
        temperament: c.temperament ?? null,
        xp: c.xp ?? 0,
        tp: c.tp ?? {},
        tpUnspent: c.tpUnspent ?? 0,
        size: typeof c.genome?.size === "number" ? c.genome.size : null,
        stage: c.stage ?? 0,
      };
}

import type { BondAward, BondChange } from "../src/bond";
import type { ActiveLureRecord, CraftEffect, CraftInput, CraftResult } from "../src/crafting";
import type { EvolveCreatureInput, EvolveCreatureResult } from "../src/evolution";
import type { GiftInput, GiftResult } from "../src/gifting";
import type {
  ForageInput,
  ForageResult,
  GrantMaterialResult,
  InventoryRecord,
} from "../src/materials";
import type { TendCreatureInput, TendCreatureResult } from "../src/tend";
import type {
  ApplyWorldBossStrikeInput,
  ApplyWorldBossStrikeResult,
  WorldBossEnsureInput,
  WorldBossRecordState,
  WorldBossStrikeOutcome,
  WorldBossStrikeStoredRecord,
  WorldBossTurnout,
} from "../src/world-boss";

export const TEST_EXTENSION_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

function withProgress(c: CreatureRecord): { progress?: CreatureProgressFields } {
  const progress = progressOf(c);
  return progress ? { progress } : {};
}

function withChallengeFields(c: CreatureRecord) {
  return {
    ...withProgress(c),
    ...(c.genome ? { genome: c.genome } : {}),
    ...(c.knownTechniques ? { knownTechniques: [...c.knownTechniques] } : {}),
    ...(Array.isArray(c.loadout) ? { loadout: [...c.loadout] } : {}),
    ...(c.heldItem !== undefined ? { heldItem: c.heldItem } : {}),
    ...(c.orders !== undefined ? { orders: c.orders } : {}),
  };
}

export interface MemoryClan {
  id: string;
  tribeId: TribeId;
  name: string;
  bannerSeed: string;
  createdBy: string;
  createdAt: number;
  memberCount: number;
  activeMembers: number;
  cachedAt: number;
}

export interface MemoryClanMember {
  playerId: string;
  clanId: string;
  rank: ClanRankRecord;
  warband: number;
  joinedAt: number;
  lastActiveAt: number;
  week: number;
  weekPoints: number;
  totalPoints: number;
  dayIndex: number;
  dayPoints: number;
}

export interface MemoryClanWeek {
  clanId: string;
  week: number;
  progress: number;
  target: number;
  createdAt: number;
}

export interface MemoryLandmark extends LandmarkRecord {
  id: number;
}

interface MemoryBustleRun {
  day: number;
  listId: string;
  raw: string;
  total: number;
  processed: number;
  views: Partial<Record<BiomeId, number>>;
  radar: Partial<Record<BiomeId, { z: number; weight: number }>>;
  status: "processing" | "done" | "failed";
}

function parseBustleCsv(raw: string): Array<{ rank: number; domain: string }> {
  const out: Array<{ rank: number; domain: string }> = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/^[ \r\t]+|[ \r\t]+$/g, "").toLowerCase();
    const match = /^([0-9]{1,7}),([a-z0-9][a-z0-9.-]{0,252})$/.exec(line);
    if (!match) continue;
    const rank = Number(match[1]);
    if (!Number.isSafeInteger(rank) || rank < 1 || rank > 1_000_000) continue;
    out.push({ rank, domain: match[2] as string });
    if (out.length >= BUSTLE.topDomains) break;
  }
  return out;
}

function simpleBustleHash(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

interface MemoryMapCell {
  cell: number;
  total: number;
  counts: [number, number, number];
  topClan: string | null;
  topClanCount: number;
  cls: SettlementClass;
  flags: number;
  ver: number;
  sig: string;
}

interface MemoryMapEntry {
  domain: string;
  cell: number;
  mapBits: number;
  active: boolean;
  tier: number;
  clan: string | null;
  flags: number;
  score: number;
  ownerTribe: TribeId | null;
  biome: BiomeId;
  strength: number;
}

export class MemoryGameRepository implements GameRepository {
  readonly profiles = new Map<string, ProfileRecord>();
  /** Materials (ADR-0145): held counts and the once-a-day-per-site forages. */
  readonly materialInventory = new Map<string, Map<string, number>>();
  readonly materialForages = new Map<string, Set<string>>();
  readonly materialGifts: Array<{ senderId: string; day: string }> = [];
  /** Village claims and donations (ADR-0537/0538): bucket16 rows, no den key. */
  readonly villageClaims: Array<{
    playerId: string;
    day: string;
    bucket16: string;
    claimedAt: number;
  }> = [];
  readonly villageDonations: Array<{
    playerId: string;
    day: string;
    bucket16: string;
    shells: number;
    donatedAt: number;
  }> = [];
  readonly villageHelps = new Map<string, number>();
  /** C7 villages.pending_d credited by donations (chartered keys only). */
  readonly villagePendingD = new Map<string, number>();
  /** Crafting (ADR-0146): site lures and den fixtures. */
  readonly lures = new Map<
    string,
    { ownerId: string; biome: string; tiers: Record<string, number>; expiresAt: number }
  >();
  readonly fixtures = new Map<
    string,
    {
      ownerId: string;
      tribeId: string;
      kind: string;
      strength: number;
      placedAt: number;
      expiresAt: number;
    }
  >();
  readonly activityEvents: ActivityEventRecord[] = [];
  private activityId = 0;
  readonly chronicle: ChronicleEntryRecord[] = [];
  private chronicleId = 0;
  readonly creatures: CreatureRecord[] = [];
  readonly clans = new Map<string, MemoryClan>();
  readonly clanMembers = new Map<string, MemoryClanMember>();
  readonly clanWeeks = new Map<string, MemoryClanWeek>();
  readonly clanWarbandWeeks = new Map<string, MemoryClanWeek & { warband: number }>();
  readonly clanWarbandClaims: Array<{
    clanId: string;
    warband: number;
    playerId: string;
    week: number;
    claimedAt: number;
  }> = [];
  readonly clanClaims: Array<{
    clanId: string;
    playerId: string;
    week: number;
    tier: number;
    claimedAt: number;
  }> = [];
  readonly landmarks: MemoryLandmark[] = [];
  readonly clanLeftAt = new Map<string, number>();
  readonly bustleRuns = new Map<number, MemoryBustleRun>();
  readonly bustleDomains = new Map<
    number,
    Map<string, { rank: number; biome: BiomeId | null; tier: number }>
  >();
  readonly bustleRegionDays = new Map<number, BustleRegionRowRecord[]>();
  private readonly bustleRegionDayViews = new Map<string, number>();
  bustlePublication: BustleSitesRecord | null = null;
  private nextLandmarkId = 1;
  readonly dens = new Map<string, DenRecord>();
  /** Living villages C12: stored week and favour points per tribe per den key. */
  private readonly denFavour = new Map<
    string,
    { week: number; points: [number, number, number] }
  >();
  readonly denGuards: DenGuardRecord[] = [];
  /** Owned held items per player (ADR-0150): item id -> quantity. */
  readonly inventory = new Map<string, Map<string, number>>();
  /** Stored Trader purchases by "user:requestId" (ADR-0151). */
  readonly trades = new Map<string, TradeBuyResult>();
  /** Titles and milestones (ADR-0260): earned title id -> earned_at, per player. */
  readonly titles = new Map<string, Map<string, string>>();
  /** Event grant keys already paid, per player (ADR-0190). */
  readonly eventGrants = new Map<string, Set<string>>();
  readonly eggs: Array<{
    id: string;
    ownerId: string;
    speciesId: string;
    domain: string;
    foundAt: number;
    hatchAt: string;
    genome?: unknown;
    training?: { genes?: string; temperament?: string; xp?: number } | null;
    hatchedAt: string | null;
    /** Set once a Warm Nest has warmed the egg (ADR-0146 review). */
    warmNestAt?: string | null;
    requestId?: string | null;
  }> = [];
  readonly battles: BattleRecord[] = [];
  private readonly mapPositioned = new Set<string>();
  private readonly mapHeldSince = new Map<string, number>();
  private memoryMapCells = new Map<number, MemoryMapCell>();
  private memoryMapDens = new Map<string, MemoryMapEntry>();
  /** Last UTC day (YYYY-MM-DD) each Blighted creature was tended for care (ADR-0108). */
  private readonly blightCareDay = new Map<string, string>();
  /** Test hook: runs between prepare and apply (e.g. to make the den change). */
  beforeApply: (() => void) | null = null;

  readonly encounterAttempts: Array<{
    playerId: string;
    denKey: string;
    slotStart: number;
    speciesId: CreatureSpeciesId;
    rarity: string;
    caught: boolean;
    attemptedAt: number;
  }> = [];
  readonly dex = new Map<
    string,
    { timesSeen: number; timesCaught: number; firstSeenAt: string; firstCaughtAt: string | null }
  >();
  /** Dex tier facts by `player:species` (0055, ADR-0165). */
  readonly dexTiers = new Map<
    string,
    { variant: boolean; night: boolean; weathers: string[]; bred: boolean }
  >();
  /** Release-to-the-wild rows (0054, ADR-0167). */
  readonly creatureReleases: Array<{
    playerId: string;
    creatureId: string;
    speciesId: CreatureSpeciesId;
    biome: BiomeId;
    shells: number;
    releasedAt: number;
  }> = [];

  /** Stored pulses by UTC hour index, like public.world_pulses (0009). */
  readonly pulses = new Map<number, WorldPulse>();
  /** Real-world events by id, like public.world_events (0043). */
  readonly worldEvents = new Map<string, WorldEventRecord>();
  worldEventsReplaceCalls = 0;
  worldTickCalls = 0;
  getPulseCalls = 0;

  async worldEventsReplaceSource(
    source: string,
    events: readonly WorldEventRecord[],
    _now: number,
  ): Promise<number> {
    this.worldEventsReplaceCalls += 1;
    for (const [id, event] of this.worldEvents) {
      if (event.source === source) {
        this.worldEvents.delete(id);
      }
    }
    for (const event of events) {
      this.worldEvents.set(event.id, structuredClone(event));
    }
    return events.length;
  }

  constructor(private readonly now: () => number = Date.now) {}

  /** Mirrors world_tick(): idempotent per hour, never backfills, carries block/day seeds. */
  async worldTick(now: number): Promise<WorldPulse | null> {
    this.worldTickCalls += 1;
    const hour = worldHour(now);
    const existing = this.pulses.get(hour);
    if (existing) {
      return existing;
    }
    const hours = [...this.pulses.keys()];
    if (hours.some((h) => h > hour)) {
      return null;
    }
    const prevHour = hours.length > 0 ? Math.max(...hours) : null;
    const prev = prevHour === null ? null : (this.pulses.get(prevHour) ?? null);
    const seed = (hour + 1).toString(16).padStart(32, "0");
    const block = weatherBlock(hour);
    const day = Math.floor(hour / 24);
    const pulse: WorldPulse = {
      hour,
      seed,
      state: {
        v: 1,
        weather:
          prev && prev.state.weather.block === block
            ? prev.state.weather
            : { block, seed, prev: prev?.state.weather.seed ?? seed },
        day: prev && prev.state.day.index === day ? prev.state.day : { index: day, seed },
        activity: { attempts: 0, catches: 0 },
      },
    };
    pulse.state.blight = this.blightTick(hour, seed, prev);
    const at = hour * HOUR_MS;
    const activeEvents = [...this.worldEvents.values()]
      .filter((event) => event.startsAt <= at && event.endsAt > at)
      .sort((a, b) => a.startsAt - b.startsAt || a.id.localeCompare(b.id));
    if (activeEvents.length > 0) {
      pulse.state.events = activeEvents;
    }
    const dayRows = this.bustleRegionDays.get(day) ?? [];
    const festivals = WORLD_BIOMES.filter((biome) =>
      dayRows.some((row) => row.biome === biome && row.festival),
    );
    if (festivals.length > 0) {
      pulse.state.festivals = festivals;
    }
    this.clanTick(now);
    this.pulses.set(hour, pulse);
    for (const h of this.pulses.keys()) {
      if (h <= hour - 48) {
        this.pulses.delete(h);
      }
    }
    return pulse;
  }

  // Blight (0011): a simplified mirror of blight_tick / blight_cleanse / blight_status.
  readonly hearts: Array<HeartRecord & { week: number; cleared: boolean }> = [];
  readonly cellPoints = new Map<number, number>();
  readonly heartContributions = new Map<
    string,
    { damage: number; strikes: number; rewarded: boolean; clanId?: string | null }
  >();
  readonly blightContributions = new Map<
    string,
    {
      cleanses: number;
      cellPoints: number;
      heartDamage: number;
      day: number;
      dayCount: number;
      lastAt: number;
    }
  >();
  private nextHeartId = 1;
  /** Stored Heart strikes by "user:requestId" (ADR-0215, idempotent requests). */
  readonly heartStrikes = new Map<string, HeartStrikeStoredRecord>();
  /** World bosses by week (ADR-0573): one shared HP pool per week. */
  readonly worldBosses = new Map<number, WorldBossRecordState>();
  /** Stored world-boss strikes by "user:requestId", plus the ledger rows. */
  readonly worldBossStrikes = new Map<string, WorldBossStrikeStoredRecord>();
  readonly worldBossLedger: Array<{
    playerId: string;
    week: number;
    damage: number;
    at: number;
  }> = [];
  /** Test override for turnout sizing (large turnout, adjustments, unknown). */
  worldBossTurnoutOverride: WorldBossTurnout | null = null;

  private blightTick(hour: number, seed: string, prev: WorldPulse | null) {
    const week = Math.floor(hour / BLIGHT_WEEK_HOURS);
    const live = this.hearts.filter((h) => h.week === week && h.defeatedAt === null);
    const broken = this.hearts.filter((h) => h.defeatedAt !== null && !h.cleared);
    const grid = stepBlight({
      prev: prev?.state.blight ? decodeBlightGrid(prev.state.blight.grid) : null,
      seedHex: seed,
      hour,
      cleansed: [...this.cellPoints].filter(([, p]) => p >= 3).map(([c]) => c),
      heartCells: live.map((h) => h.cell),
      brokenHeartCells: broken.map((h) => h.cell),
    });
    for (const h of broken) h.cleared = true;
    if (!this.hearts.some((h) => h.week === week)) {
      for (const cell of placeHearts(grid, seed)) {
        this.hearts.push({
          id: this.nextHeartId++,
          week,
          cell,
          biome: cellBiome(cell) as BiomeId,
          hp: 300,
          maxHp: 300,
          defeatedAt: null,
          cleared: false,
        });
      }
    }
    for (const [cell, points] of this.cellPoints) {
      if (points >= 3 || !grid[cell]) this.cellPoints.delete(cell);
    }
    return {
      grid: encodeBlightGrid(grid),
      cells: blightedCount(grid),
      week,
      hearts: this.hearts
        .filter((h) => h.week === week)
        .map((h) => ({ id: h.id, cell: h.cell, hp: h.hp, maxHp: h.maxHp })),
    };
  }

  async cleanse(input: CleanseInput): Promise<CleanseResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) return { outcome: "profile_missing" };
    const week = Math.floor(input.now / 3_600_000 / BLIGHT_WEEK_HOURS);
    const day = Math.floor(input.now / 86_400_000);
    const key = `${input.userId}:${week}`;
    const contrib = this.blightContributions.get(key);
    if (contrib && contrib.lastAt > input.now - input.intervalMs) {
      return {
        outcome: "throttled",
        retryAt: new Date(contrib.lastAt + input.intervalMs).toISOString(),
      };
    }
    if (contrib && contrib.day === day && contrib.dayCount >= input.dailyCap) {
      return { outcome: "daily_cap" };
    }
    let heart: (HeartRecord & { week: number }) | undefined;
    if (input.heartId === null) {
      const cell = input.cell as number;
      if (cellBiome(cell) === null) return { outcome: "not_blighted" };
      if (this.hearts.some((h) => h.cell === cell && h.week === week && h.defeatedAt === null)) {
        return { outcome: "heart_cell" };
      }
      const points = this.cellPoints.get(cell) ?? 0;
      if (points >= input.clearPoints) return { outcome: "cell_cleansing", points };
    } else {
      heart = this.hearts.find((h) => h.id === input.heartId);
      if (!heart || heart.week !== week || heart.defeatedAt !== null)
        return { outcome: "heart_gone" };
    }
    const spend = this.applySpend(profile, input.cost, input.now);
    if (!spend.ok) {
      return {
        outcome: "insufficient_energy",
        energy: spend.energy,
        energyUpdatedAt: spend.energyUpdatedAt,
      };
    }
    let points: number | null = null;
    let damage = 0;
    let rewarded = 0;
    let clanCredit: BlightClanCredit[] = [];
    let namedRegion: NamedRegion | null = null;
    if (heart === undefined) {
      points = (this.cellPoints.get(input.cell as number) ?? 0) + 1;
      this.cellPoints.set(input.cell as number, points);
    } else {
      damage = Math.min(input.heartDamage, heart.hp);
      heart.hp -= damage;
      if (heart.hp === 0) heart.defeatedAt = new Date(input.now).toISOString();
      const hk = `${heart.id}:${input.userId}`;
      const hc = this.heartContributions.get(hk) ?? { damage: 0, strikes: 0, rewarded: false };
      const member = this.clanMembers.get(input.userId);
      const strikeClan =
        member && member.joinedAt <= input.now - 24 * 3_600_000 ? member.clanId : null;
      hc.damage += damage;
      hc.strikes += 1;
      hc.clanId = hc.clanId ?? strikeClan;
      this.heartContributions.set(hk, hc);
    }
    const next = contrib ?? {
      cleanses: 0,
      cellPoints: 0,
      heartDamage: 0,
      day,
      dayCount: 0,
      lastAt: 0,
    };
    next.cleanses += 1;
    next.cellPoints += heart === undefined ? 1 : 0;
    next.heartDamage += damage;
    next.dayCount = next.day === day ? next.dayCount + 1 : 1;
    next.day = day;
    next.lastAt = input.now;
    this.blightContributions.set(key, next);
    if (heart && heart.defeatedAt !== null) {
      for (const [hk, hc] of this.heartContributions) {
        const [id, player] = hk.split(":");
        if (Number(id) !== heart.id || hc.rewarded) continue;
        hc.rewarded = true;
        rewarded++;
        this.addEgg(
          player as string,
          input.rewardSpecies[heart.biome],
          `blight:heart:${heart.id}`,
          input.now,
        );
        const p = this.profiles.get(player as string);
        if (p) {
          p.energy = 12;
          p.energyUpdatedAt = new Date(input.now).toISOString();
        }
      }
      clanCredit = this.clanCreditForHeart(heart.id);
      if (clanCredit.length > 0) {
        const top = clanCredit[0] as BlightClanCredit;
        if (!this.landmarks.some((l) => l.cell === heart.cell)) {
          const clan = this.clans.get(top.clanId);
          this.landmarks.push({
            id: this.nextLandmarkId++,
            name: regionNameFor({ heartId: heart.id, cell: heart.cell, clanId: top.clanId }),
            cell: heart.cell,
            biome: heart.biome,
            clanId: top.clanId,
            clanName: clan?.name ?? top.clanName,
            heartId: heart.id,
            week,
            createdAt: new Date(input.now).toISOString(),
          });
        }
      }
      namedRegion = this.landmarkAtCell(heart.cell);
    }
    if (heart === undefined && input.denKey) {
      this.creditFavour(input.denKey, profile.tribeId, VILLAGE_FAVOUR.points.cleanse, input.now);
    }
    return {
      outcome: heart === undefined ? "cleansed" : "struck",
      cell: heart === undefined ? (input.cell as number) : heart.cell,
      points,
      heart: heart
        ? {
            id: heart.id,
            cell: heart.cell,
            biome: heart.biome,
            hp: heart.hp,
            maxHp: heart.maxHp,
            defeatedAt: heart.defeatedAt,
          }
        : null,
      damage,
      rewarded,
      clanCredit,
      namedRegion,
      energy: profile.energy,
      energyUpdatedAt: profile.energyUpdatedAt,
    };
  }

  async heartForStrike(heartId: number, now: number): Promise<HeartForStrike | null> {
    const week = Math.floor(now / 3_600_000 / BLIGHT_WEEK_HOURS);
    const heart = this.hearts.find((h) => h.id === heartId && h.week === week);
    if (!heart) return null;
    return {
      id: heart.id,
      cell: heart.cell,
      biome: heart.biome,
      hp: heart.hp,
      maxHp: heart.maxHp,
      defeatedAt: heart.defeatedAt,
      week: heart.week,
    };
  }

  async applyHeartStrike(input: ApplyHeartStrikeInput): Promise<ApplyHeartStrikeResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) return { outcome: "profile_missing" };
    const key = `${input.userId}:${input.requestId}`;
    const existing = this.heartStrikes.get(key);
    if (existing) return { outcome: "duplicate", stored: existing };
    const week = Math.floor(input.now / 3_600_000 / BLIGHT_WEEK_HOURS);
    const day = Math.floor(input.now / 86_400_000);
    const heart = this.hearts.find((h) => h.id === input.heartId);
    if (!heart || heart.week !== week || heart.defeatedAt !== null) {
      return { outcome: "heart_gone" };
    }
    const ckey = `${input.userId}:${week}`;
    const contrib = this.blightContributions.get(ckey);
    if (contrib && contrib.lastAt > input.now - input.intervalMs) {
      return {
        outcome: "throttled",
        retryAt: new Date(contrib.lastAt + input.intervalMs).toISOString(),
      };
    }
    if (contrib && contrib.day === day && contrib.dayCount >= input.dailyCap) {
      return { outcome: "daily_cap" };
    }
    const spend = this.applySpend(profile, input.cost, input.now);
    if (!spend.ok) {
      return {
        outcome: "insufficient_energy",
        energy: spend.energy,
        energyUpdatedAt: spend.energyUpdatedAt,
      };
    }
    const hpBefore = heart.hp;
    const phaseBefore = heartPhase(hpBefore, heart.maxHp);
    const damage = Math.min(Math.max(0, Math.floor(input.damage)), heart.hp);
    heart.hp -= damage;
    if (heart.hp === 0) heart.defeatedAt = new Date(input.now).toISOString();
    const phaseAfter = heartPhase(heart.hp, heart.maxHp);
    const hk = `${heart.id}:${input.userId}`;
    const hc = this.heartContributions.get(hk) ?? { damage: 0, strikes: 0, rewarded: false };
    const member = this.clanMembers.get(input.userId);
    const strikeClan =
      member && member.joinedAt <= input.now - 24 * 3_600_000 ? member.clanId : null;
    hc.damage += damage;
    hc.strikes += 1;
    hc.clanId = hc.clanId ?? strikeClan;
    this.heartContributions.set(hk, hc);
    const next = contrib ?? {
      cleanses: 0,
      cellPoints: 0,
      heartDamage: 0,
      day,
      dayCount: 0,
      lastAt: 0,
    };
    next.cleanses += 1;
    next.heartDamage += damage;
    next.dayCount = next.day === day ? next.dayCount + 1 : 1;
    next.day = day;
    next.lastAt = input.now;
    this.blightContributions.set(ckey, next);
    let rewarded = 0;
    let clanCredit: BlightClanCredit[] = [];
    let namedRegion: NamedRegion | null = null;
    if (heart.defeatedAt !== null) {
      for (const [entryKey, entry] of this.heartContributions) {
        const [id, player] = entryKey.split(":");
        if (Number(id) !== heart.id || entry.rewarded) continue;
        entry.rewarded = true;
        rewarded++;
        this.addEgg(
          player as string,
          input.rewardSpecies[heart.biome] as string,
          `blight:heart:${heart.id}`,
          input.now,
        );
        const p = this.profiles.get(player as string);
        if (p) {
          p.energy = 12;
          p.energyUpdatedAt = new Date(input.now).toISOString();
          if (input.blightshards > 0) {
            const materials = { ...(p.materials ?? {}) };
            materials.blightshard = Math.min(
              1000,
              (materials.blightshard ?? 0) + input.blightshards,
            );
            p.materials = materials;
          }
        }
      }
      clanCredit = this.clanCreditForHeart(heart.id);
      if (clanCredit.length > 0) {
        const top = clanCredit[0] as BlightClanCredit;
        if (!this.landmarks.some((l) => l.cell === heart.cell)) {
          const clan = this.clans.get(top.clanId);
          this.landmarks.push({
            id: this.nextLandmarkId++,
            name: regionNameFor({ heartId: heart.id, cell: heart.cell, clanId: top.clanId }),
            cell: heart.cell,
            biome: heart.biome,
            clanId: top.clanId,
            clanName: clan?.name ?? top.clanName,
            heartId: heart.id,
            week,
            createdAt: new Date(input.now).toISOString(),
          });
        }
      }
      namedRegion = this.landmarkAtCell(heart.cell);
    }
    const seasonStart = Math.floor(week / 4) * 4;
    const chapter = this.hearts.filter(
      (h) => h.defeatedAt !== null && h.week >= seasonStart && h.week <= week,
    ).length;
    const latest = this.profiles.get(input.userId) as ProfileRecord;
    const result: HeartStrikeOutcome = {
      outcome: "struck",
      heart: {
        id: heart.id,
        cell: heart.cell,
        biome: heart.biome,
        hp: heart.hp,
        maxHp: heart.maxHp,
        defeatedAt: heart.defeatedAt,
      },
      damage,
      hpBefore,
      phaseBefore,
      phaseAfter,
      broke: heart.defeatedAt !== null,
      rewarded,
      chapter,
      clanCredit,
      namedRegion,
      energy: latest.energy,
      energyUpdatedAt: latest.energyUpdatedAt,
    };
    this.heartStrikes.set(key, {
      heartId: input.heartId,
      seed: input.seed,
      input: input.input,
      result,
    });
    return result;
  }

  async worldBossForWeek(week: number): Promise<WorldBossRecordState | null> {
    const boss = this.worldBosses.get(week);
    return boss ? { ...boss } : null;
  }

  async worldBossEnsure(input: WorldBossEnsureInput): Promise<WorldBossRecordState> {
    const existing = this.worldBosses.get(input.week);
    if (existing) return { ...existing };
    // Mirror of world_boss_ensure (0143): SQL clamps the pool 500..2,000,000.
    const maxHp = Math.min(WORLD_BOSS.hpCap, Math.max(WORLD_BOSS.minHp, input.maxHp));
    const boss: WorldBossRecordState = {
      week: input.week,
      biome: input.biome as BiomeId,
      speciesId: input.speciesId,
      name: input.name,
      hp: maxHp,
      maxHp,
      opensAt: input.opensAt,
      closesAt: input.closesAt,
      defeatedAt: null,
    };
    this.worldBosses.set(input.week, boss);
    return { ...boss };
  }

  async worldBossTurnout(week: number, now: number): Promise<WorldBossTurnout> {
    if (this.worldBossTurnoutOverride) return { ...this.worldBossTurnoutOverride };
    // Mirror of world_boss_turnout (0143): 7-day actives spent energy,
    // last week's median strike damage and outcome.
    const activePlayers7d = [...this.profiles.values()].filter(
      (profile) => Date.parse(profile.energyUpdatedAt) > now - 7 * 86_400_000,
    ).length;
    const damages = this.worldBossLedger
      .filter((row) => row.week === week - 1)
      .map((row) => row.damage)
      .sort((a, b) => a - b);
    const medianBoutDamage =
      damages.length === 0
        ? null
        : damages.length % 2 === 1
          ? (damages[Math.floor(damages.length / 2)] as number)
          : ((damages[damages.length / 2 - 1] as number) +
              (damages[damages.length / 2] as number)) /
            2;
    const prev = this.worldBosses.get(week - 1);
    const previousOutcome: WorldBossTurnout["previousOutcome"] = !prev
      ? null
      : prev.defeatedAt !== null
        ? Date.parse(prev.defeatedAt) <= Date.parse(prev.opensAt) + 86_400_000
          ? "early-kill"
          : "kill"
        : Date.parse(prev.closesAt) <= now
          ? "survived"
          : null;
    return { activePlayers7d, medianBoutDamage, previousOutcome };
  }

  async worldBossStrikeFor(
    userId: string,
    requestId: string,
  ): Promise<WorldBossStrikeStoredRecord | null> {
    return this.worldBossStrikes.get(`${userId}:${requestId}`) ?? null;
  }

  async applyWorldBossStrike(
    input: ApplyWorldBossStrikeInput,
  ): Promise<ApplyWorldBossStrikeResult> {
    // Mirror of world_boss_strike_apply (0143 + 0153 chest): shared HP, daily cap,
    // KO-only recovery, personal tier rewards capped at the T3 chest.
    const profile = this.profiles.get(input.userId);
    if (!profile) return { outcome: "profile_missing" };
    const key = `${input.userId}:${input.requestId}`;
    const existing = this.worldBossStrikes.get(key);
    if (existing) return { outcome: "duplicate", stored: existing };
    const boss = this.worldBosses.get(input.week);
    if (!boss) return { outcome: "boss_missing" };
    if (input.now < Date.parse(boss.opensAt)) return { outcome: "boss_closed" };
    if (input.now >= Date.parse(boss.closesAt) || boss.defeatedAt !== null) {
      return { outcome: "boss_gone" };
    }
    const mine = this.worldBossLedger.filter(
      (row) => row.playerId === input.userId && row.week === input.week,
    );
    const last = mine.reduce((max, row) => Math.max(max, row.at), 0);
    if (last > 0 && last > input.now - input.intervalMs) {
      return {
        outcome: "throttled",
        retryAt: new Date(last + input.intervalMs).toISOString(),
      };
    }
    const day = Math.floor(input.now / 86_400_000);
    const today = mine.filter((row) => Math.floor(row.at / 86_400_000) === day).length;
    if (today >= Math.min(Math.max(input.dailyCap, 1), 6)) {
      return { outcome: "daily_cap" };
    }
    // Squad lock mirror (ADR-0707): refuse posted/KO before spending.
    const squad = this.creatures.filter(
      (creature) =>
        creature.ownerId === input.userId && input.squadCreatureIds.includes(creature.id),
    );
    if (squad.length !== new Set(input.squadCreatureIds).size) {
      return { outcome: "creature_not_found" };
    }
    if (squad.some((creature) => creature.status === "posted")) {
      return { outcome: "creature_posted" };
    }
    if (
      squad.some(
        (creature) =>
          creature.status === "ko" &&
          creature.koUntil !== null &&
          creature.koUntil !== undefined &&
          Date.parse(creature.koUntil) > input.now,
      )
    ) {
      return { outcome: "creature_ko" };
    }
    const spend = this.applySpend(profile, input.cost, input.now);
    if (!spend.ok) {
      return {
        outcome: "insufficient_energy",
        energy: spend.energy,
        energyUpdatedAt: spend.energyUpdatedAt,
      };
    }
    const hpBefore = boss.hp;
    const damage = Math.min(Math.max(0, Math.floor(input.damage)), boss.hp);
    boss.hp -= damage;
    if (boss.hp === 0) boss.defeatedAt = new Date(input.now).toISOString();
    this.worldBossLedger.push({
      playerId: input.userId,
      week: input.week,
      damage,
      at: input.now,
    });
    for (const creature of this.creatures) {
      if (
        creature.ownerId === input.userId &&
        input.knockedOutCreatureIds.includes(creature.id) &&
        creature.status === "home"
      ) {
        creature.status = "ko";
        creature.koUntil = new Date(input.koUntil).toISOString();
      }
    }
    const tierFor = (playerId: string): 0 | 1 | 2 | 3 => {
      const actions = this.worldBossLedger.filter(
        (row) => row.playerId === playerId && row.week === input.week,
      ).length;
      if (actions === 0) return 0;
      const p = this.profiles.get(playerId);
      const ageMs = p ? input.now - Date.parse(p.createdAt) : Number.POSITIVE_INFINITY;
      if (ageMs < input.rewards.newAccountDays * 86_400_000) return 1;
      if (actions >= input.rewards.tier3Actions) return 3;
      if (actions >= input.rewards.tier2Actions) return 2;
      return 1;
    };
    let rewarded = 0;
    let yourScroll: string | null = null;
    let yourScrollShells = 0;
    if (boss.defeatedAt !== null) {
      const players = [
        ...new Set(
          this.worldBossLedger.filter((row) => row.week === input.week).map((row) => row.playerId),
        ),
      ];
      for (const playerId of players) {
        const p = this.profiles.get(playerId);
        const tier = tierFor(playerId);
        if (!p || tier === 0) continue;
        rewarded++;
        const chest = input.rewards.tiers[tier - 1] ?? { blightshards: 0, shells: 0, egg: false };
        p.shells = (p.shells ?? 0) + Math.min(Math.max(chest.shells, 0), 90);
        // --- scroll sources (ADR-0705) --- T3 chest: one scroll, re-rolling
        // owned ids, or 20 Shells when the shelf holds all 80.
        if (tier === 3 && chest.scroll === "any") {
          const pick = pickScrollReward({
            seed: `titan:${input.week}:${playerId}`,
            kind: "any",
            owned: p.scrolls ?? [],
          });
          if (pick.scrollId) {
            p.scrolls = [...(p.scrolls ?? []), pick.scrollId];
            if (playerId === input.userId) yourScroll = pick.scrollId;
          } else {
            p.shells += pick.shells;
            if (playerId === input.userId) yourScrollShells = pick.shells;
          }
        }
        const materials = { ...(p.materials ?? {}) };
        // No materials cap on this payout: a full bag must not eat it.
        materials.blightshard =
          (materials.blightshard ?? 0) + Math.min(Math.max(chest.blightshards, 0), 20);
        p.materials = materials;
        p.energy = 12;
        p.energyUpdatedAt = new Date(input.now).toISOString();
        // T3 egg only (0153), whatever the payload says about T1/T2.
        if (tier === 3 && chest.egg) {
          this.eggs.push({
            id: crypto.randomUUID(),
            ownerId: playerId,
            speciesId: boss.speciesId,
            domain: `world-boss:${input.week}`,
            foundAt: input.now,
            hatchAt: new Date(input.now + 24 * 3_600_000).toISOString(),
            hatchedAt: null,
          });
        }
      }
    }
    const yourRows = this.worldBossLedger.filter(
      (row) => row.playerId === input.userId && row.week === input.week,
    );
    const tier = tierFor(input.userId);
    const chest =
      boss.defeatedAt !== null && tier > 0
        ? (input.rewards.tiers[tier - 1] ?? { blightshards: 0, shells: 0, egg: false })
        : null;
    const result: WorldBossStrikeOutcome = {
      outcome: "struck",
      week: boss.week,
      biome: boss.biome,
      speciesId: boss.speciesId,
      name: boss.name,
      damage,
      hpBefore,
      hp: boss.hp,
      maxHp: boss.maxHp,
      defeated: boss.defeatedAt !== null,
      defeatedAt: boss.defeatedAt,
      rewarded,
      yourDamage: yourRows.reduce((sum, row) => sum + row.damage, 0),
      yourActions: yourRows.length,
      tier,
      reward: chest
        ? {
            blightshards: Math.min(Math.max(chest.blightshards, 0), 20),
            shells: Math.min(Math.max(chest.shells, 0), 90),
            egg: tier === 3 && chest.egg,
            scroll: yourScroll,
            scrollShells: yourScrollShells,
          }
        : null,
      energy: profile.energy,
      energyUpdatedAt: profile.energyUpdatedAt,
    };
    this.worldBossStrikes.set(key, {
      week: input.week,
      seed: input.seed,
      input: input.input,
      result,
    });
    return result;
  }

  async blightStatus(userId: string, now: number): Promise<BlightStatusRecord> {
    const week = Math.floor(now / 3_600_000 / BLIGHT_WEEK_HOURS);
    const day = Math.floor(now / 86_400_000);
    const c = this.blightContributions.get(`${userId}:${week}`);
    return {
      week,
      hearts: this.hearts
        .filter((h) => h.week === week)
        .map((h): BlightHeartStatus => {
          const mine = this.heartContributions.get(`${h.id}:${userId}`);
          return {
            id: h.id,
            cell: h.cell,
            biome: h.biome,
            hp: h.hp,
            maxHp: h.maxHp,
            defeatedAt: h.defeatedAt,
            contributors: [...this.heartContributions.keys()].filter((k) =>
              k.startsWith(`${h.id}:`),
            ).length,
            myDamage: mine?.damage ?? 0,
            rewarded: mine?.rewarded ?? false,
            clans: this.clanCreditForHeart(h.id),
            landmark: this.landmarkAtCell(h.cell),
          };
        }),
      me: {
        cleanses: c?.cleanses ?? 0,
        cellPoints: c?.cellPoints ?? 0,
        heartDamage: c?.heartDamage ?? 0,
        today: c && c.day === day ? c.dayCount : 0,
      },
    };
  }

  async bustleStoreFetch(input: BustleStoreFetchInput): Promise<BustleStoreFetchResult> {
    if (!Number.isSafeInteger(input.day) || input.day < 0) {
      return { outcome: "invalid", reason: "bad_day" };
    }
    if (input.listId.length < 1 || input.listId.length > 64) {
      return { outcome: "invalid", reason: "bad_list" };
    }
    const rawBytes = new TextEncoder().encode(input.raw).length;
    if (rawBytes < 1 || rawBytes > 262144) {
      return { outcome: "invalid", reason: "bad_raw" };
    }
    const lines = parseBustleCsv(input.raw);
    if (lines.length === 0) {
      return { outcome: "invalid", reason: "no_lines" };
    }
    this.bustleRuns.set(input.day, {
      day: input.day,
      listId: input.listId,
      raw: input.raw,
      total: lines.length,
      processed: 0,
      views: { ...input.views },
      radar: { ...input.radar },
      status: "processing",
    });
    this.bustleDomains.delete(input.day);
    this.bustleRegionDays.delete(input.day);
    return { outcome: "stored", day: input.day, total: lines.length };
  }

  async bustleNextBatch(limit: number): Promise<BustleNextBatchResult> {
    const clamped = Math.max(1, Math.min(1000, Math.floor(limit) || 420));
    const runs = [...this.bustleRuns.values()]
      .filter((run) => run.status === "processing")
      .sort((a, b) => a.day - b.day);
    const pending = runs.find((run) => run.processed < run.total);
    if (pending) {
      const lines = parseBustleCsv(pending.raw);
      return {
        outcome: "batch",
        day: pending.day,
        offset: pending.processed,
        total: pending.total,
        rows: lines.slice(pending.processed, pending.processed + clamped),
      };
    }
    const complete = runs.find((run) => run.processed >= run.total);
    if (complete) {
      return {
        outcome: "finalize",
        day: complete.day,
        offset: complete.processed,
        total: complete.total,
        rows: [],
      };
    }
    return { outcome: "none" };
  }

  async bustleApplyBatch(input: BustleApplyBatchInput): Promise<BustleApplyBatchResult> {
    const run = this.bustleRuns.get(input.day);
    if (!run) {
      return { outcome: "not_found" };
    }
    if (run.status === "done") {
      return {
        outcome: "done",
        day: input.day,
        processed: run.processed,
        total: run.total,
        done: true,
      };
    }
    const domains = this.bustleDomains.get(input.day) ?? new Map();
    this.bustleDomains.set(input.day, domains);
    for (const row of input.rows) {
      if (
        !/^[a-z0-9][a-z0-9.-]{0,252}$/.test(row.domain) ||
        !Number.isSafeInteger(row.rank) ||
        row.rank < 1 ||
        row.rank > 1_000_000 ||
        !Number.isSafeInteger(row.tier) ||
        row.tier < 0 ||
        row.tier > 7
      ) {
        continue;
      }
      if (!domains.has(row.domain)) {
        domains.set(row.domain, { rank: row.rank, biome: row.biome, tier: row.tier });
      }
    }
    run.processed = Math.min(
      run.total,
      Math.max(run.processed, Math.max(0, input.offset) + input.rows.length),
    );
    return {
      outcome: "applied",
      day: input.day,
      processed: run.processed,
      total: run.total,
      done: run.processed >= run.total,
    };
  }

  async bustleRegionBases(day: number): Promise<Partial<Record<BiomeId, number>>> {
    const out: Partial<Record<BiomeId, number>> = {};
    for (const row of this.bustleDomains.get(day)?.values() ?? []) {
      if (row.biome !== null) {
        out[row.biome] = (out[row.biome] ?? 0) + 1 / row.rank;
      }
    }
    return out;
  }

  async bustleHistory(day: number): Promise<BustleHistoryRecord> {
    const run = this.bustleRuns.get(day);
    const history: BustleHistoryRecord["history"] = [];
    for (const [historyDay, rows] of [...this.bustleRegionDays.entries()].sort(
      (a, b) => a[0] - b[0],
    )) {
      if (historyDay >= day || historyDay < day - 35) continue;
      for (const row of [...rows].sort((a, b) => a.biome.localeCompare(b.biome))) {
        const entry = this.bustleRegionDayViews.get(`${historyDay}:${row.biome}`) ?? 0;
        history.push({
          day: historyDay,
          biome: row.biome,
          views: entry,
          bustleByte: row.bustleByte,
        });
      }
    }
    return {
      views: { ...(run?.views ?? {}) },
      radar: { ...(run?.radar ?? {}) },
      history,
    };
  }

  async bustlePublishDay(input: BustlePublishInput): Promise<BustlePublishResult> {
    const run = this.bustleRuns.get(input.day);
    if (!run) {
      return { outcome: "not_found" };
    }
    const rows: BustleRegionRowRecord[] = input.regions.map((region) => ({
      biome: region.biome,
      bustleByte: Math.min(255, Math.max(0, Math.round(region.bustleByte))),
      festival: region.festival,
      quiet: region.quiet,
    }));
    this.bustleRegionDays.set(input.day, rows);
    for (const region of input.regions) {
      this.bustleRegionDayViews.set(
        `${input.day}:${region.biome}`,
        Math.max(0, Math.floor(region.views)),
      );
    }
    const domains = [...(this.bustleDomains.get(input.day)?.entries() ?? [])].sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
    );
    const body =
      domains.length === 0
        ? ""
        : `${domains.map(([domain, row]) => `${domain} ${row.tier}`).join("\n")}\n`;
    const etag = `"bustle-${input.day}-${simpleBustleHash(body)}"`;
    this.bustlePublication = { day: input.day, etag, body };
    run.status = "done";
    for (const day of [...this.bustleRegionDays.keys()]) {
      if (day < input.day - 35) this.bustleRegionDays.delete(day);
    }
    for (const day of [...this.bustleRuns.keys()]) {
      if (day < input.day - 1) this.bustleRuns.delete(day);
    }
    return {
      outcome: "published",
      day: input.day,
      etag,
      sites: domains.length,
      bytes: new TextEncoder().encode(body).length,
    };
  }

  async bustleRegions(): Promise<BustleRegionsRecord | null> {
    const days = [...this.bustleRegionDays.keys()].sort((a, b) => a - b);
    const day = days.at(-1);
    if (day === undefined) {
      return null;
    }
    return { day, rows: (this.bustleRegionDays.get(day) ?? []).map((row) => ({ ...row })) };
  }

  async bustleSites(): Promise<BustleSitesRecord | null> {
    return this.bustlePublication ? { ...this.bustlePublication } : null;
  }

  async getPulse(hour: number): Promise<WorldPulse | null> {
    this.getPulseCalls += 1;
    return this.pulses.get(hour) ?? null;
  }

  private timestamp(): string {
    return new Date(this.now()).toISOString();
  }

  private counts(): TribeCounts {
    const counts = Object.fromEntries(TRIBE_IDS.map((id) => [id, 0])) as TribeCounts;
    for (const profile of this.profiles.values()) {
      if (profile.tribeId) {
        counts[profile.tribeId] += 1;
      }
    }
    return counts;
  }

  async getProfile(userId: string): Promise<ProfileRecord | null> {
    return this.profiles.get(userId) ?? null;
  }

  async getDisplayNames(userIds: readonly string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const id of userIds) {
      const profile = this.profiles.get(id);
      if (profile) names.set(id, profile.displayName);
    }
    return names;
  }

  async listCreatures(userId: string): Promise<CreatureRecord[]> {
    return this.creatures
      .filter((creature) => creature.ownerId === userId)
      .map((creature) => ({
        blighted: false,
        cleansed: false,
        blightCareDays: 0,
        ...creature,
      }));
  }

  async createProfileIfMissing(userId: string, displayName: string): Promise<ProfileRecord> {
    const existing = this.profiles.get(userId);
    if (existing) {
      return existing;
    }
    const created = this.timestamp();
    // Mirror migration 0152 signup_profile: never store a second copy of a
    // taken name; suffix " 2", " 3", ... until it is free (case-insensitive).
    let name = displayName.trim() || "Trainer";
    const taken = new Set(
      [...this.profiles.values()].map((other) => other.displayName.toLowerCase()),
    );
    if (taken.has(name.toLowerCase())) {
      let n = 2;
      while (taken.has(`${name} ${n}`.toLowerCase())) {
        n++;
      }
      name = `${name} ${n}`;
    }
    const profile: ProfileRecord = {
      id: userId,
      displayName: name,
      freeRenameAvailable: true,
      tribeId: null,
      tribePickedAt: null,
      energy: 12,
      energyUpdatedAt: created,
      hatchedAt: null,
      createdAt: created,
      smallestTribeBonus: false,
      shells: 0,
      title: null,
      trail: { ...EMPTY_TRAIL_RECORD },
      firstCatchAt: null,
    };
    this.profiles.set(userId, profile);
    this.inventory.set(userId, new Map([[STARTER_ITEM_ID, 1]]));
    return profile;
  }

  async freeRename(userId: string, displayName: string): Promise<FreeRenameResult> {
    const profile = this.profiles.get(userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (profile.freeRenameAvailable === false) {
      return { outcome: "free_rename_used" };
    }
    const name = cleanTrainerName(displayName);
    if (name === null) {
      return { outcome: "invalid_trainer_name" };
    }
    for (const [id, other] of this.profiles) {
      if (id !== userId && other.displayName.toLowerCase() === name.toLowerCase()) {
        return { outcome: "trainer_name_taken" };
      }
    }
    profile.displayName = name;
    profile.freeRenameAvailable = false;
    return { outcome: "renamed", profile };
  }

  async pickTribe(userId: string, tribeId: TribeId): Promise<PickTribeResult> {
    if (!Object.hasOwn(TRIBES, tribeId)) {
      return { outcome: "invalid_tribe" };
    }
    const profile = this.profiles.get(userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (profile.tribeId !== null) {
      return { outcome: "already_picked" };
    }
    const counts = this.counts();
    let smallest: TribeId = "mossborn";
    for (const id of TRIBE_IDS) {
      if (counts[id] < counts[smallest]) {
        smallest = id;
      }
    }
    profile.tribeId = tribeId;
    profile.tribePickedAt = this.timestamp();
    profile.smallestTribeBonus = smallest === tribeId;
    return { outcome: "picked", profile };
  }

  async getTribeCounts(): Promise<TribeCounts> {
    return this.counts();
  }

  async hatchStarter(
    userId: string,
    speciesId: CreatureRecord["speciesId"],
    stats: StatBlock,
    care: number,
  ): Promise<HatchResult> {
    const profile = this.profiles.get(userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (profile.hatchedAt !== null) {
      return { outcome: "already_hatched" };
    }
    const created = this.timestamp();
    profile.hatchedAt = created;
    const creature: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId: userId,
      speciesId,
      stats,
      care,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: created,
      isStarter: true,
    };
    this.creatures.push(creature);
    return { outcome: "hatched", creature };
  }

  /** Adds an egg the way the triggers would (0018): hatch_at = found_at + 24 h. */
  private addEgg(
    ownerId: string,
    speciesId: string,
    domain: string,
    foundAt: number,
    extra: {
      hatchAt?: string;
      genome?: unknown;
      training?: { genes?: string; temperament?: string; xp?: number } | null;
      requestId?: string | null;
    } = {},
  ) {
    const egg = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId,
      domain,
      foundAt,
      hatchAt: extra.hatchAt ?? new Date(foundAt + 24 * 3_600_000).toISOString(),
      genome: extra.genome ?? null,
      training: extra.training ?? null,
      hatchedAt: null,
      requestId: extra.requestId ?? null,
    };
    this.eggs.push(egg);
    return egg;
  }

  async getCreature(userId: string, creatureId: string): Promise<CreatureRecord | null> {
    return this.creatures.find((c) => c.id === creatureId && c.ownerId === userId) ?? null;
  }

  async breedCreatures(input: BreedCreaturesInput): Promise<BreedCreaturesResult> {
    if (!this.profiles.has(input.userId)) {
      return { outcome: "profile_missing" };
    }
    const existing = this.eggs.find(
      (e) => e.ownerId === input.userId && e.requestId === input.requestId,
    );
    if (existing) {
      return {
        outcome: "already_bred",
        egg: {
          id: existing.id,
          speciesId: existing.speciesId as CreatureSpeciesId,
          hatchAt: existing.hatchAt,
        },
      };
    }
    if (input.parentA === input.parentB) {
      return { outcome: "same_parent" };
    }
    const a = this.creatures.find((c) => c.id === input.parentA && c.ownerId === input.userId);
    const b = this.creatures.find((c) => c.id === input.parentB && c.ownerId === input.userId);
    if (!a || !b) {
      return { outcome: "creature_not_found" };
    }
    for (const parent of [a, b]) {
      if (
        parent.status === "ko" &&
        parent.koUntil !== null &&
        Date.parse(parent.koUntil) > input.now
      ) {
        return { outcome: "parent_ko" };
      }
    }
    const cooldownMs = input.cooldownHours * 3_600_000;
    const cooling = [a, b].filter(
      (p) => p.bredAt != null && Date.parse(p.bredAt) > input.now - cooldownMs,
    );
    if (cooling.length > 0) {
      const retry = Math.min(...cooling.map((p) => Date.parse(p.bredAt as string) + cooldownMs));
      return { outcome: "parent_cooldown", retryAt: new Date(retry).toISOString() };
    }
    const dayStart = Math.floor(input.now / 86_400_000) * 86_400_000;
    const bredToday = this.eggs.filter(
      (e) => e.ownerId === input.userId && e.requestId != null && e.foundAt >= dayStart,
    ).length;
    if (bredToday >= input.dailyCap) {
      return { outcome: "daily_cap" };
    }
    const egg = this.addEgg(input.userId, input.genome.body, "breed", input.now, {
      hatchAt: new Date(input.now + 24 * 3_600_000).toISOString(),
      genome: input.genome,
      training: input.training,
      requestId: input.requestId,
    });
    const bredAt = new Date(input.now).toISOString();
    a.bredAt = bredAt;
    b.bredAt = bredAt;
    return {
      outcome: "bred",
      egg: {
        id: egg.id,
        speciesId: egg.speciesId as CreatureSpeciesId,
        hatchAt: egg.hatchAt,
      },
    };
  }

  async listEggs(userId: string): Promise<EggRecord[]> {
    return this.eggs
      .filter((egg) => egg.ownerId === userId && egg.hatchedAt === null)
      .sort((a, b) => a.foundAt - b.foundAt)
      .map((egg) => ({
        id: egg.id,
        speciesId: egg.speciesId as CreatureSpeciesId,
        hatchAt: egg.hatchAt,
        bred: egg.genome != null || egg.training != null,
      }));
  }

  async hatchEgg(input: HatchEggInput): Promise<HatchEggResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    const egg = this.eggs.find((e) => e.id === input.eggId && e.ownerId === input.userId);
    if (!egg) {
      return { outcome: "egg_not_found" };
    }
    if (egg.hatchedAt !== null) {
      return { outcome: "already_hatched" };
    }
    if (Date.parse(egg.hatchAt) > input.now) {
      return { outcome: "not_ready", hatchAt: egg.hatchAt };
    }
    if (this.creatures.filter((c) => c.ownerId === input.userId).length >= input.rosterCap) {
      return { outcome: "roster_full" };
    }
    const created = this.timestamp();
    const creature: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId: input.userId,
      speciesId: egg.speciesId as CreatureSpeciesId,
      stats: { vigor: 5, bite: 5, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: created,
      ...(egg.genome != null ? { genome: egg.genome as CreatureGenome } : {}),
      ...(egg.training?.genes ? { genes: egg.training.genes } : {}),
      ...(egg.training?.temperament ? { temperament: egg.training.temperament } : {}),
      xp: egg.training?.xp ?? 0,
    };
    this.creatures.push(creature);
    egg.hatchedAt = created;
    return { outcome: "hatched", creature };
  }

  private creatureById(id: string): CreatureRecord | undefined {
    return this.creatures.find((creature) => creature.id === id);
  }

  private expireGuards(now: number, playerId: string | null, denDomain: string | null): number {
    let expired = 0;
    for (let i = this.denGuards.length - 1; i >= 0; i--) {
      const guard = this.denGuards[i] as DenGuardRecord;
      if (playerId !== null && guard.playerId !== playerId) {
        continue;
      }
      if (denDomain !== null && guard.denDomain !== denDomain) {
        continue;
      }
      if (!isGuardExpired(Date.parse(guard.postedAt), now)) {
        continue;
      }
      this.denGuards.splice(i, 1);
      expired += 1;
      const creature = this.creatureById(guard.creatureId);
      if (creature && creature.status === "posted") {
        creature.status = "home";
      }
    }
    return expired;
  }

  private effectiveStrength(domain: string, now: number): number {
    const posts = this.denGuards
      .filter(
        (guard) => guard.denDomain === domain && !isGuardExpired(Date.parse(guard.postedAt), now),
      )
      .map((guard) => ({
        guardStat: this.creatureById(guard.creatureId)?.stats.guard ?? guard.guardStat,
        postedAt: Date.parse(guard.postedAt),
      }));
    return denStrengthAt(posts, now);
  }

  private applySpend(
    profile: ProfileRecord,
    cost: number,
    now: number,
  ): { ok: boolean; energy: number; energyUpdatedAt: string } {
    const { byTribe, total } = this.tribeStrengths(now);
    const mine = byTribe.find((row) => row.tribe === profile.tribeId)?.strength ?? 0;
    const underdog = profile.tribeId !== null && total > 0 && mine / total < 0.25;
    const cap = underdog ? ENERGY.cap + 1 : ENERGY.cap;
    const result = spendEnergy(profile.energy, Date.parse(profile.energyUpdatedAt), now, cost, cap);
    profile.energy = result.energy;
    profile.energyUpdatedAt = new Date(result.updatedAt).toISOString();
    return { ok: result.ok, energy: result.energy, energyUpdatedAt: profile.energyUpdatedAt };
  }

  private hasGuards(domain: string): boolean {
    return this.denGuards.some((guard) => guard.denDomain === domain);
  }

  private activeGuards(domain: string, now: number): DenGuardRecord[] {
    return this.denGuards
      .filter(
        (guard) => guard.denDomain === domain && !isGuardExpired(Date.parse(guard.postedAt), now),
      )
      .sort(
        (a, b) => a.postedAt.localeCompare(b.postedAt) || a.creatureId.localeCompare(b.creatureId),
      )
      .map((guard) => ({ ...guard }));
  }

  private currentFavour(denKey: string, now: number): [number, number, number] {
    const stored = this.denFavour.get(denKey);
    if (!stored || stored.week !== villageWeek(now)) {
      return [0, 0, 0];
    }
    return [stored.points[0], stored.points[1], stored.points[2]];
  }

  private favourOf(denKey: string, now: number): VillageFavour {
    const points = this.currentFavour(denKey, now);
    const week = villageWeek(now);
    const top = Math.max(points[0] ?? 0, points[1] ?? 0, points[2] ?? 0);
    const atTop = [0, 1, 2].filter((i) => points[i] === top).length;
    const leader =
      top >= VILLAGE_FAVOUR.threshold && atTop === 1 ? TRIBE_IDS[points.indexOf(top)] : null;
    return {
      week,
      leader: leader ?? null,
      leaderPoints: leader ? top : 0,
      total: (points[0] ?? 0) + (points[1] ?? 0) + (points[2] ?? 0),
    };
  }

  private creditFavour(denKey: string, tribe: TribeId | null, points: number, now: number): void {
    if (!tribe || points <= 0) return;
    const slot = TRIBE_IDS.indexOf(tribe);
    if (slot < 0) return;
    const cur = this.currentFavour(denKey, now);
    cur[slot] = Math.min(VILLAGE_FAVOUR.weeklyCap, (cur[slot] ?? 0) + points);
    this.denFavour.set(denKey, { week: villageWeek(now), points: cur });
  }

  async villageFavour(denKey: string, now: number): Promise<VillageFavour> {
    return this.favourOf(denKey, now);
  }

  async scoutDen(input: ScoutDenInput): Promise<ScoutDenResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    const spend = this.applySpend(profile, input.cost, input.now);
    if (!spend.ok) {
      return {
        outcome: "insufficient_energy",
        energy: spend.energy,
        energyUpdatedAt: spend.energyUpdatedAt,
      };
    }

    let den = this.dens.get(input.domain);
    if (!den) {
      den = {
        domain: input.domain,
        biome: input.biome,
        ownerTribe: null,
        strength: 0,
        flipCount: 0,
        updatedAt: new Date(input.now).toISOString(),
      };
      this.dens.set(input.domain, den);
    }

    let egg: { speciesId: CreatureSpeciesId } | null = null;
    if (input.eggSpeciesId) {
      const dayStart = Math.floor(input.now / 86_400_000) * 86_400_000;
      const foundToday = this.eggs.filter(
        (entry) => entry.ownerId === input.userId && entry.foundAt >= dayStart,
      ).length;
      if (foundToday < SCOUT_EGG.dailyCapPerPlayer) {
        this.addEgg(
          input.userId,
          input.eggSpeciesId,
          // Mirrors the 0040 eggs_strip_wild_key trigger: a wild egg keeps its biome only.
          input.domain.startsWith("wilds:") ? `wilds:${den.biome}` : input.domain,
          input.now,
        );
        egg = { speciesId: input.eggSpeciesId };
      }
    }

    den.strength = this.effectiveStrength(input.domain, input.now);
    den.updatedAt = new Date(input.now).toISOString();
    this.mapPositioned.add(input.domain);
    this.creditFavour(input.domain, profile.tribeId, VILLAGE_FAVOUR.points.scout, input.now);
    const favour = this.favourOf(input.domain, input.now);
    den.favour = favour;

    return {
      outcome: "scouted",
      den: { ...den },
      guards: this.activeGuards(input.domain, input.now),
      egg,
      energy: spend.energy,
      energyUpdatedAt: spend.energyUpdatedAt,
      favour,
    };
  }

  async guardDen(input: GuardDenInput): Promise<GuardDenResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (profile.tribeId === null) {
      return { outcome: "tribe_required" };
    }

    this.expireGuards(input.now, input.userId, null);
    this.expireGuards(input.now, null, input.domain);

    const creature = this.creatureById(input.creatureId);
    if (!creature || creature.ownerId !== input.userId) {
      return { outcome: "creature_not_found" };
    }
    // ADR-0036 (migration 0010): another tribe's den must be challenged, not guarded.
    const heldBy = this.dens.get(input.domain)?.ownerTribe ?? null;
    if (heldBy !== null && heldBy !== profile.tribeId) {
      return { outcome: "enemy_den", ownerTribe: heldBy };
    }
    if (
      creature.status === "ko" &&
      (creature.koUntil === null || Date.parse(creature.koUntil) > input.now)
    ) {
      return { outcome: "creature_ko" };
    }

    let existingGuard: DenGuardRecord | undefined;
    let refresh = false;
    if (creature.status === "posted") {
      existingGuard = this.denGuards.find((guard) => guard.creatureId === creature.id);
      if (
        !existingGuard ||
        existingGuard.denDomain !== input.domain ||
        existingGuard.playerId !== input.userId
      ) {
        return { outcome: "creature_posted" };
      }
      refresh = true;
    } else if (
      this.denGuards.filter((guard) => guard.playerId === input.userId).length >=
      MAX_POSTED_CREATURES
    ) {
      return { outcome: "post_cap" };
    }

    const spend = this.applySpend(profile, input.cost, input.now);
    if (!spend.ok) {
      return {
        outcome: "insufficient_energy",
        energy: spend.energy,
        energyUpdatedAt: spend.energyUpdatedAt,
      };
    }

    let den = this.dens.get(input.domain);
    if (!den) {
      den = {
        domain: input.domain,
        biome: input.biome,
        ownerTribe: profile.tribeId,
        strength: 0,
        flipCount: 0,
        updatedAt: new Date(input.now).toISOString(),
      };
      this.dens.set(input.domain, den);
      this.mapHeldSince.set(input.domain, input.now);
    } else if (den.ownerTribe === null) {
      den.ownerTribe = profile.tribeId;
      this.mapHeldSince.set(input.domain, input.now);
    }

    const postedAt = new Date(input.now).toISOString();
    let guard: DenGuardRecord;
    if (refresh && existingGuard) {
      existingGuard.postedAt = postedAt;
      guard = existingGuard;
    } else {
      guard = {
        denDomain: input.domain,
        creatureId: creature.id,
        playerId: input.userId,
        speciesId: creature.speciesId,
        guardStat: creature.stats.guard,
        postedAt,
      };
      this.denGuards.push(guard);
      creature.status = "posted";
      creature.koUntil = null;
    }

    den.strength = this.effectiveStrength(input.domain, input.now);
    den.updatedAt = postedAt;
    this.mapPositioned.add(input.domain);
    this.recomputeMemoryMap(input.now);

    return {
      outcome: refresh ? "refreshed" : "guarded",
      den: { ...den },
      guard: { ...guard },
      guards: this.activeGuards(input.domain, input.now),
      energy: spend.energy,
      energyUpdatedAt: spend.energyUpdatedAt,
    };
  }

  /** Mirrors 0047 craft_recipe: consume the inputs, then apply the effect. */
  async craftRecipe(input: CraftInput): Promise<CraftResult> {
    if (!this.profiles.has(input.userId)) {
      return { outcome: "profile_missing" };
    }
    const held = this.materialInventory.get(input.userId) ?? new Map<string, number>();
    const missing = input.inputs
      .filter((entry) => (held.get(entry.material) ?? 0) < entry.count)
      .map((entry) => ({
        material: entry.material,
        count: entry.count - (held.get(entry.material) ?? 0),
      }));
    const now = input.now;
    const target = input.target;
    let effect: CraftEffect | null = null;

    if (input.kind === "lure") {
      const denKey = target.denKey;
      const minutes = target.minutes ?? 0;
      if (!denKey || minutes < 1 || minutes > 240 || !target.tiers) {
        return { outcome: "invalid" };
      }
      const running = this.lures.get(denKey);
      if (running && running.expiresAt > now) {
        const sum = (tiers: Record<string, number>) =>
          Object.values(tiers).reduce((total, value) => total + value, 0);
        if (sum(running.tiers) > sum(target.tiers)) {
          return { outcome: "lure_active" };
        }
      }
    } else if (input.kind === "fixture") {
      const denKey = target.denKey;
      const profile = this.profiles.get(input.userId);
      const den = denKey ? this.dens.get(denKey) : undefined;
      if (
        !denKey ||
        !profile?.tribeId ||
        !target.tribe ||
        target.tribe !== profile.tribeId ||
        !target.strength ||
        !target.hours
      ) {
        return { outcome: "invalid" };
      }
      if (!den || den.ownerTribe !== target.tribe) {
        return { outcome: "den_not_owned" };
      }
    } else if (input.kind === "purifier") {
      const creature = this.creatures.find(
        (entry) => entry.id === target.creatureId && entry.ownerId === input.userId,
      );
      if (!creature) {
        return { outcome: "creature_not_found" };
      }
      if (creature.blighted !== true || creature.cleansed === true) {
        return { outcome: "not_blighted" };
      }
    } else {
      const egg = this.eggs.find(
        (entry) =>
          entry.id === target.eggId && entry.ownerId === input.userId && entry.hatchedAt === null,
      );
      if (!egg) {
        return { outcome: "egg_not_found" };
      }
      if (egg.warmNestAt) {
        return { outcome: "egg_already_warmed" };
      }
    }
    if (missing.length > 0) {
      return { outcome: "insufficient_materials", missing };
    }
    for (const entry of input.inputs) {
      held.set(entry.material, (held.get(entry.material) ?? 0) - entry.count);
    }
    this.materialInventory.set(input.userId, held);

    if (input.kind === "lure") {
      const denKey = target.denKey as string;
      const minutes = target.minutes as number;
      const existing = this.lures.get(denKey);
      const from = existing && existing.expiresAt > now ? existing.expiresAt : now;
      const expiresAt = from + minutes * 60_000;
      const tiers = target.tiers as Record<string, number>;
      this.lures.set(denKey, {
        ownerId: input.userId,
        biome: target.biome ?? "unknown",
        tiers,
        expiresAt,
      });
      effect = {
        kind: "lure",
        denKey,
        tiers,
        expiresAt: new Date(expiresAt).toISOString(),
      };
    } else if (input.kind === "fixture") {
      const denKey = target.denKey as string;
      const hours = target.hours as number;
      const expiresAt = now + hours * 3_600_000;
      this.fixtures.set(denKey, {
        ownerId: input.userId,
        tribeId: target.tribe as string,
        kind: input.recipe,
        strength: target.strength as number,
        placedAt: now,
        expiresAt,
      });
      effect = {
        kind: "fixture",
        denKey,
        strength: target.strength as number,
        expiresAt: new Date(expiresAt).toISOString(),
      };
    } else if (input.kind === "purifier") {
      const creature = this.creatures.find((entry) => entry.id === target.creatureId);
      const careDays = target.careDays ?? 0;
      if (creature) {
        creature.blightCareDays = Math.min(
          BLIGHT.careDays,
          (creature.blightCareDays ?? 0) + careDays,
        );
        if (creature.blightCareDays >= BLIGHT.careDays) {
          creature.cleansed = true;
        }
      }
      effect = {
        kind: "purifier",
        creatureId: target.creatureId as string,
        blightCareDays: creature?.blightCareDays ?? 0,
      };
    } else {
      const egg = this.eggs.find((entry) => entry.id === target.eggId);
      const hours = target.hours ?? 0;
      const next = egg ? Math.max(now, Date.parse(egg.hatchAt) - hours * 3_600_000) : now;
      if (egg) {
        egg.hatchAt = new Date(next).toISOString();
        egg.warmNestAt = new Date(now).toISOString();
      }
      effect = {
        kind: "incubator",
        eggId: target.eggId as string,
        hatchAt: new Date(next).toISOString(),
      };
    }
    return {
      outcome: "crafted",
      effect,
      inventory: [...held.entries()]
        .filter(([, count]) => count > 0)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([material, count]) => ({ material, count })),
    };
  }

  async getLure(denKey: string, now: number): Promise<ActiveLureRecord | null> {
    const lure = this.lures.get(denKey);
    if (!lure || lure.expiresAt <= now) {
      return null;
    }
    return {
      denKey,
      biome: lure.biome,
      tiers: lure.tiers,
      expiresAt: new Date(lure.expiresAt).toISOString(),
    };
  }

  async listLures(now: number): Promise<ActiveLureRecord[]> {
    return [...this.lures.entries()]
      .filter(([, lure]) => lure.expiresAt > now)
      .sort(([, a], [, b]) => b.expiresAt - a.expiresAt)
      .slice(0, 50)
      .map(([denKey, lure]) => ({
        denKey,
        biome: lure.biome,
        tiers: lure.tiers,
        expiresAt: new Date(lure.expiresAt).toISOString(),
      }));
  }

  /** Mirrors 0046 forage_material: one per den key per UTC day, capped per day. */
  async forageMaterial(input: ForageInput): Promise<ForageResult> {
    if (!this.profiles.has(input.userId)) {
      return { outcome: "profile_missing" };
    }
    if (
      input.dailyCap < 1 ||
      input.denKey.length === 0 ||
      !/^[a-z][a-z0-9-]*$/.test(input.material)
    ) {
      return { outcome: "invalid" };
    }
    const dayKey = `${input.day}:${input.denKey}`;
    const seen = this.materialForages.get(input.userId) ?? new Set<string>();
    this.materialForages.set(input.userId, seen);
    if (seen.has(dayKey)) {
      return { outcome: "already_foraged" };
    }
    const today = [...seen].filter((key) => key.startsWith(`${input.day}:`)).length;
    if (today >= input.dailyCap) {
      return { outcome: "daily_cap" };
    }
    seen.add(dayKey);
    const held = this.materialInventory.get(input.userId) ?? new Map<string, number>();
    this.materialInventory.set(input.userId, held);
    const count = (held.get(input.material) ?? 0) + 1;
    held.set(input.material, count);
    return { outcome: "foraged", material: input.material, count, foragesToday: today + 1 };
  }

  async grantMaterial(
    userId: string,
    material: string,
    count: number,
    _now: number,
  ): Promise<GrantMaterialResult> {
    if (count < 1 || count > 100 || !/^[a-z][a-z0-9-]*$/.test(material)) {
      return { outcome: "invalid" };
    }
    if (!this.profiles.has(userId)) {
      return { outcome: "profile_missing" };
    }
    const held = this.materialInventory.get(userId) ?? new Map<string, number>();
    this.materialInventory.set(userId, held);
    const next = (held.get(material) ?? 0) + count;
    held.set(material, next);
    return { outcome: "granted", material, count: next };
  }

  async listMaterials(userId: string): Promise<InventoryRecord[]> {
    const held = this.materialInventory.get(userId);
    if (!held) {
      return [];
    }
    return [...held.entries()]
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([material, count]) => ({ material, count }));
  }

  /** Mirrors 0140 gift_material: clanmate, age, daily ledger, atomic move. */
  async giftMaterial(input: GiftInput): Promise<GiftResult> {
    const sender = this.profiles.get(input.userId);
    if (!sender) return { outcome: "profile_missing" };
    const recipient = this.profiles.get(input.recipientId);
    if (!recipient) return { outcome: "recipient_missing" };
    if (input.recipientId === input.userId) return { outcome: "self_gift" };
    if (input.count < 1) return { outcome: "invalid" };
    if (input.count > input.maxCount) return { outcome: "too_big" };
    const senderClan = this.clanMembers.get(input.userId)?.clanId;
    if (!senderClan || senderClan !== this.clanMembers.get(input.recipientId)?.clanId) {
      return { outcome: "not_clanmate" };
    }
    const minCreated = input.now - input.minAccountAgeDays * 86_400_000;
    if (Date.parse(sender.createdAt) > minCreated || Date.parse(recipient.createdAt) > minCreated) {
      return { outcome: "account_too_new" };
    }
    const today = this.materialGifts.filter(
      (g) => g.senderId === input.userId && g.day === input.day,
    ).length;
    if (today >= input.dailyCap) return { outcome: "daily_cap" };
    const held = this.materialInventory.get(input.userId) ?? new Map<string, number>();
    this.materialInventory.set(input.userId, held);
    const balance = held.get(input.material) ?? 0;
    if (balance < input.count) return { outcome: "insufficient" };
    const theirs = this.materialInventory.get(input.recipientId) ?? new Map<string, number>();
    this.materialInventory.set(input.recipientId, theirs);
    if ((theirs.get(input.material) ?? 0) + input.count > 1000) {
      return { outcome: "recipient_full" };
    }
    held.set(input.material, balance - input.count);
    theirs.set(input.material, (theirs.get(input.material) ?? 0) + input.count);
    this.materialGifts.push({ senderId: input.userId, day: input.day });
    return {
      outcome: "gifted",
      material: input.material,
      count: input.count,
      balance: balance - input.count,
    };
  }

  /** Mirrors 0132 village_claim: caps, material spend and payout in one call. */
  async villageClaim(input: VillageClaimInput): Promise<VillageClaimResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (
      !/^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4}$/.test(input.bucket16) ||
      !["delivery", "show", "catch"].includes(input.kind)
    ) {
      return { outcome: "invalid" };
    }
    if (
      this.villageClaims.some(
        (row) =>
          row.playerId === input.userId && row.day === input.day && row.bucket16 === input.bucket16,
      )
    ) {
      return { outcome: "already_helped" };
    }
    const today = this.villageClaims.filter(
      (row) => row.playerId === input.userId && row.day === input.day,
    ).length;
    if (today >= 5) {
      return { outcome: "daily_limit" };
    }
    const held = this.materialInventory.get(input.userId);
    if (input.kind === "delivery") {
      if (!input.material || input.materialCount < 1 || input.materialCount > 10) {
        return { outcome: "invalid" };
      }
      const have = held?.get(input.material) ?? 0;
      if (have < input.materialCount) {
        return {
          outcome: "materials_missing",
          material: input.material,
          have,
          need: input.materialCount,
        };
      }
    } else if (input.kind === "show") {
      if (!input.speciesId || !input.creatureId) {
        return { outcome: "invalid" };
      }
      const creature = this.creatures.find(
        (c) =>
          c.id === input.creatureId &&
          c.ownerId === input.userId &&
          c.speciesId === input.speciesId,
      );
      if (!creature) {
        return { outcome: "condition_not_met" };
      }
    } else {
      if (!input.speciesId) {
        return { outcome: "invalid" };
      }
      const dayStart = Date.parse(`${input.day}T00:00:00Z`);
      const dayEnd = dayStart + 86_400_000;
      const caught = this.encounterAttempts.some(
        (a) =>
          a.playerId === input.userId &&
          a.denKey === input.bucket16 &&
          a.speciesId === input.speciesId &&
          a.caught &&
          a.attemptedAt >= dayStart &&
          a.attemptedAt < dayEnd,
      );
      if (!caught) {
        return { outcome: "condition_not_met" };
      }
    }
    if (input.kind === "delivery" && input.material) {
      const have = held?.get(input.material) ?? 0;
      held?.set(input.material, have - input.materialCount);
      if (input.bonusMaterial) {
        const pot = this.materialInventory.get(input.userId) ?? new Map<string, number>();
        this.materialInventory.set(input.userId, pot);
        pot.set(input.bonusMaterial, Math.min(1000, (pot.get(input.bonusMaterial) ?? 0) + 1));
      }
    }
    this.villageClaims.push({
      playerId: input.userId,
      day: input.day,
      bucket16: input.bucket16,
      claimedAt: input.now,
    });
    const rewardShells = Math.min(18, Math.max(10, input.shells));
    profile.shells = (profile.shells ?? 0) + rewardShells;
    const helps = (this.villageHelps.get(input.userId) ?? 0) + 1;
    this.villageHelps.set(input.userId, helps);
    return {
      outcome: "claimed",
      shells: profile.shells,
      rewardShells,
      villageHelps: helps,
      claimsToday: today + 1,
    };
  }

  /** Mirrors 0133 village_donate: 50 Shells per player per UTC day. */
  async villageDonate(input: VillageDonateInput): Promise<VillageDonateResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (
      !/^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4}$/.test(input.bucket16) ||
      !Number.isInteger(input.shells) ||
      input.shells < 1 ||
      input.shells > 50
    ) {
      return { outcome: "invalid" };
    }
    const used = this.villageDonations
      .filter((row) => row.playerId === input.userId && row.day === input.day)
      .reduce((sum, row) => sum + row.shells, 0);
    if (used >= 50) {
      return { outcome: "daily_cap", donatedToday: used, remaining: 0 };
    }
    const take = Math.min(input.shells, 50 - used);
    if ((profile.shells ?? 0) < take) {
      return { outcome: "insufficient_shells", shells: profile.shells ?? 0, remaining: 50 - used };
    }
    this.villageDonations.push({
      playerId: input.userId,
      day: input.day,
      bucket16: input.bucket16,
      shells: take,
      donatedAt: input.now,
    });
    profile.shells = (profile.shells ?? 0) - take;
    let pendingCredited = false;
    if (input.villageKey !== null && !input.villageKey.startsWith("wilds:")) {
      this.villagePendingD.set(
        input.villageKey,
        (this.villagePendingD.get(input.villageKey) ?? 0) + take,
      );
      pendingCredited = true;
    }
    return {
      outcome: "donated",
      spentShells: take,
      donatedToday: used + take,
      remaining: 50 - (used + take),
      shells: profile.shells,
      pendingCredited,
    };
  }

  /** Mirrors 0021 tend_creature: KO tending plus Blight care, same order, same outcomes. */
  async tendCreature(input: TendCreatureInput): Promise<TendCreatureResult> {
    if (!this.profiles.has(input.userId)) {
      return { outcome: "profile_missing" };
    }
    const creature = this.creatureById(input.creatureId);
    if (!creature || creature.ownerId !== input.userId) {
      return { outcome: "creature_not_found" };
    }
    const until = creature.koUntil === null ? Number.NaN : Date.parse(creature.koUntil);
    const ko = creature.status === "ko" && Number.isFinite(until) && until > input.now;
    const blighted = creature.blighted === true && creature.cleansed !== true;
    if (!ko && !blighted) {
      return { outcome: "not_ko" };
    }
    const today = new Date(input.now).toISOString().slice(0, 10);
    const careDay = this.blightCareDay.get(creature.id) ?? null;
    if (ko) {
      const used = creature.koTends ?? 0;
      if (used >= input.maxTends) {
        return { outcome: "tend_cap" };
      }
      const last = creature.lastTendedAt ? Date.parse(creature.lastTendedAt) : Number.NaN;
      if (Number.isFinite(last) && last > input.now - input.intervalMs) {
        return {
          outcome: "tend_cooldown",
          retryAt: new Date(last + input.intervalMs).toISOString(),
        };
      }
      const next = Math.max(input.now, until - input.cutMs);
      creature.koTends = used + 1;
      creature.lastTendedAt = new Date(input.now).toISOString();
      if (next <= input.now) {
        creature.status = "home";
        creature.koUntil = null;
      } else {
        creature.koUntil = new Date(next).toISOString();
      }
    } else if (blighted && careDay !== null && careDay >= today) {
      const nextDay = Date.parse(`${today}T00:00:00.000Z`) + 86_400_000;
      return { outcome: "tend_cooldown", retryAt: new Date(nextDay).toISOString() };
    }
    if (blighted && (careDay === null || careDay < today)) {
      const days = Math.min((creature.blightCareDays ?? 0) + 1, input.careDays);
      creature.blightCareDays = days;
      this.blightCareDay.set(creature.id, today);
      if (days >= input.careDays) {
        creature.blighted = false;
        creature.cleansed = true;
      }
    }
    return {
      outcome: "tended",
      creature: { ...creature },
      tendsLeft: Math.max(0, input.maxTends - (creature.koTends ?? 0)),
    };
  }

  /** Every award_bond call, in order (tests read it). */
  readonly bondAwards: Array<{ userId: string; awards: BondAward[]; now: number }> = [];
  /** Test hook: make award_bond fail. */
  failBond = false;
  private bondDayState = new Map<string, { day: number; gain: number }>();

  /** Mirrors award_bond (0058): partner = the first creature; same clamps. */
  async awardBond(
    userId: string,
    awards: readonly BondAward[],
    now: number,
  ): Promise<BondChange[]> {
    if (this.failBond) {
      throw new Error("award_bond failed");
    }
    this.bondAwards.push({ userId, awards: structuredClone([...awards]), now });
    const day = Math.floor(now / 86_400_000);
    const changes: BondChange[] = [];
    for (const award of awards) {
      const target =
        "partner" in award
          ? (this.creatures.find((c) => c.ownerId === userId) ?? null)
          : (this.creatureById(award.creatureId) ?? null);
      if (!target || target.ownerId !== userId) continue;
      const amount = Math.min(5, Math.max(0, Math.floor(award.amount)));
      const state = this.bondDayState.get(target.id);
      const gain = state && state.day === day ? state.gain : 0;
      const bond = target.bond ?? 0;
      const added = Math.min(amount, Math.max(0, 12 - gain), Math.max(0, 100 - bond));
      if (added <= 0) continue;
      target.bond = bond + added;
      target.bondTier = Math.max(target.bondTier ?? 0, bondTierOf(target.bond));
      this.bondDayState.set(target.id, { day, gain: gain + added });
      changes.push({ creatureId: target.id, bond: target.bond, bondTier: target.bondTier, added });
    }
    return changes;
  }

  async setCreatureNickname(input: {
    userId: string;
    creatureId: string;
    nickname: string | null;
  }): Promise<
    | { outcome: "updated"; creature: CreatureRecord }
    | { outcome: "creature_not_found" | "bond_low" | "invalid_nickname" }
  > {
    const creature = this.creatureById(input.creatureId);
    if (!creature || creature.ownerId !== input.userId) {
      return { outcome: "creature_not_found" };
    }
    const name = input.nickname === null ? null : input.nickname.trim() || null;
    if (name !== null && name.length > 16) {
      return { outcome: "invalid_nickname" };
    }
    if (name !== null && (creature.bond ?? 0) < 30) {
      return { outcome: "bond_low" };
    }
    creature.nickname = name;
    return { outcome: "updated", creature: { ...creature } };
  }

  /** Mirrors evolve_creature (0139): one-way stage, level and bond re-checked. */
  async evolveCreature(input: EvolveCreatureInput): Promise<EvolveCreatureResult> {
    const creature = this.creatures.find(
      (c) => c.id === input.creatureId && c.ownerId === input.userId,
    );
    if (!creature) {
      return { outcome: "creature_not_found" };
    }
    if ((creature.stage ?? 0) >= 1) {
      return {
        outcome: "already_evolved",
        branch: creature.evolution ?? null,
        creature: { ...creature },
      };
    }
    if ((creature.xp ?? 0) < input.minXp) {
      return { outcome: "too_early" };
    }
    if ((creature.bond ?? 0) < input.minBond) {
      return { outcome: "bond_low" };
    }
    const loadout = creature.loadout ?? [];
    if (
      input.signature !== "" &&
      loadout.length >= 1 &&
      loadout.length < 4 &&
      !loadout.includes(input.signature)
    ) {
      creature.loadout = [...loadout, input.signature];
    }
    creature.stage = 1;
    creature.evolution = input.branch;
    creature.evolvedFrom = { stage: 0, species_id: creature.speciesId };
    creature.evolvedAt = new Date(input.now).toISOString();
    return { outcome: "evolved", creature: { ...creature } };
  }

  /** Mirrors player_recent_den_biomes (0139): catch, guard and challenge records. */
  async recentDenActionBiomes(userId: string, sinceMs: number): Promise<BiomeId[]> {
    const biomes = new Set<BiomeId>();
    const add = (denKey: string) => {
      // Den row first; catch rows name wilds:<biome>:<bucket> (ADR-0043) and
      // legacy battle keys wilds:<biome>:<hash>, both naming the biome.
      const named = /^wilds:([a-z]+):[0-9a-f]{4,64}$/.exec(denKey)?.[1];
      const biome = this.dens.get(denKey)?.biome ?? named;
      if (biome && isBiomeId(biome)) {
        biomes.add(biome);
      }
    };
    for (const attempt of this.encounterAttempts) {
      if (attempt.playerId === userId && attempt.attemptedAt >= sinceMs) {
        add(attempt.denKey);
      }
    }
    for (const guard of this.denGuards) {
      if (guard.playerId === userId && Date.parse(guard.postedAt) >= sinceMs) {
        add(guard.denDomain);
      }
    }
    for (const battle of this.battles) {
      if (battle.attackerId === userId && Date.parse(battle.createdAt) >= sinceMs) {
        add(battle.denDomain);
      }
    }
    return [...biomes];
  }

  /** Every award_progress call, in order (tests read it). */
  readonly awards: Array<{ userId: string; awards: ProgressAward[] }> = [];
  /** Test hook: make award_progress fail. */
  failAwards = false;

  /** Mirrors award_progress (0014): partner = the player's first creature; same clamps. */
  async awardProgress(userId: string, awards: readonly ProgressAward[]): Promise<ProgressUpdate[]> {
    if (this.failAwards) {
      throw new Error("award_progress failed");
    }
    this.awards.push({ userId, awards: awards.map((a) => structuredClone(a)) });
    const updates: ProgressUpdate[] = [];
    for (const award of awards) {
      const target =
        "partner" in award.target
          ? // The memory store has no starter flag: the first creature is the starter.
            (this.creatures.find((c) => c.ownerId === userId) ?? null)
          : (this.creatureById(award.target.creatureId) ?? null);
      if (!target) continue;
      const tp = normaliseTraining(target.tp);
      const beforeLevel = levelForXp(target.xp ?? 0);
      target.xp = Math.min(59206, (target.xp ?? 0) + Math.min(200, Math.max(0, award.xp)));
      // Every level-up pays training points (ADR-0141), mirroring award_progress.
      const levelTp = CREATURE_STATS.tpPerLevel * Math.max(0, levelForXp(target.xp) - beforeLevel);
      target.tpUnspent = Math.min(
        CREATURE_STATS.tpTotal - trainingTotal(tp),
        (target.tpUnspent ?? 0) + Math.min(3, Math.max(0, award.tp)) + levelTp,
      );
      updates.push({
        creatureId: target.id,
        xp: target.xp,
        tpUnspent: target.tpUnspent,
        level: levelForXp(target.xp),
      });
    }
    return updates;
  }

  async trainCreature(input: TrainCreatureInput): Promise<TrainCreatureResult> {
    const creature = this.creatures.find(
      (c) => c.id === input.creatureId && c.ownerId === input.userId,
    );
    if (!creature) {
      return { outcome: "creature_not_found" };
    }
    const tp = normaliseTraining(creature.tp);
    const refusal = checkTraining(tp, creature.tpUnspent ?? 0, input.stat, input.points);
    if (refusal) {
      return { outcome: refusal };
    }
    tp[input.stat as keyof typeof tp] += input.points;
    creature.tp = tp;
    creature.tpUnspent = (creature.tpUnspent ?? 0) - input.points;
    return { outcome: "trained", creature: { ...creature, tp: { ...tp } } };
  }

  async setCreatureLoadout(input: SetLoadoutInput): Promise<SetLoadoutResult> {
    const parsed = parseLoadout(input.loadout);
    if (!parsed.ok) {
      return { outcome: "invalid_loadout" };
    }
    const creature = this.creatures.find(
      (c) => c.id === input.creatureId && c.ownerId === input.userId,
    );
    if (!creature) {
      return { outcome: "creature_not_found" };
    }
    creature.loadout = [...parsed.loadout];
    return { outcome: "updated", creature: { ...creature, loadout: [...parsed.loadout] } };
  }

  async setCreatureItem(input: SetItemInput): Promise<SetItemResult> {
    if (input.item !== null && !/^[a-z][a-z0-9-]{1,31}$/.test(input.item)) {
      return { outcome: "invalid_item" };
    }
    const creature = this.creatures.find(
      (c) => c.id === input.creatureId && c.ownerId === input.userId,
    );
    if (!creature) {
      return { outcome: "creature_not_found" };
    }
    if (input.item !== null && (this.inventory.get(input.userId)?.get(input.item) ?? 0) <= 0) {
      return { outcome: "item_not_owned" };
    }
    creature.heldItem = input.item;
    return { outcome: "updated", creature: { ...creature, heldItem: input.item } };
  }

  async notePlayerTitles(
    userId: string,
    titleIds: readonly string[],
    now: number,
  ): Promise<string[]> {
    if (!this.profiles.has(userId)) {
      return [];
    }
    const owned = this.titles.get(userId) ?? new Map<string, string>();
    const added: string[] = [];
    for (const id of titleIds) {
      if (!/^[a-z0-9-]{2,40}$/.test(id) || owned.has(id)) {
        continue;
      }
      owned.set(id, new Date(now).toISOString());
      added.push(id);
    }
    this.titles.set(userId, owned);
    return added;
  }

  async listPlayerTitles(userId: string): Promise<TitleRecord[]> {
    const owned = this.titles.get(userId) ?? new Map<string, string>();
    return [...owned.entries()]
      .map(([titleId, earnedAt]) => ({ titleId, earnedAt }))
      .sort((a, b) => a.earnedAt.localeCompare(b.earnedAt) || a.titleId.localeCompare(b.titleId));
  }

  async countDenWins(userId: string): Promise<number> {
    return this.battles.filter((b) => b.attackerId === userId && b.winner === "attacker").length;
  }

  async listOwnedTitles(userId: string): Promise<string[]> {
    const slugs = new Set<string>();
    for (const [key, result] of this.trades) {
      if (!key.startsWith(`${userId}:`)) {
        continue;
      }
      const title = (result as { title?: string }).title;
      if (title) {
        slugs.add(title);
      }
    }
    return [...slugs].sort();
  }

  async setProfileTitle(userId: string, slug: string | null): Promise<ProfileRecord | null> {
    const profile = this.profiles.get(userId);
    if (!profile) {
      return null;
    }
    profile.title = slug;
    return profile;
  }

  async grantEventReward(input: EventRewardGrantInput): Promise<EventRewardGrantResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    const grants = this.eventGrants.get(input.userId) ?? new Set<string>();
    const owned = profile.materials ?? {};
    if (grants.has(input.grantKey)) {
      return {
        outcome: "already_granted",
        itemId: input.itemId,
        quantity: input.quantity,
        balance: owned[input.itemId] ?? 0,
        capped: false,
      };
    }
    grants.add(input.grantKey);
    this.eventGrants.set(input.userId, grants);
    // Event materials live in the one materials purse (profiles.materials, ADR-0155).
    const before = owned[input.itemId] ?? 0;
    const next = Math.min(1000, before + input.quantity);
    profile.materials = { ...owned, [input.itemId]: next };
    return {
      outcome: "granted",
      itemId: input.itemId,
      quantity: input.quantity,
      balance: next,
      capped: before + input.quantity > 1000,
    };
  }

  async listEventMaterials(userId: string): Promise<EventMaterialRecord[]> {
    const materials = this.profiles.get(userId)?.materials ?? {};
    return Object.entries(materials)
      .filter(([, quantity]) => quantity > 0)
      .map(([materialId, quantity]) => ({ materialId, quantity }))
      .sort((a, b) => a.materialId.localeCompare(b.materialId));
  }

  async tradeBuy(input: TradeBuyInput): Promise<TradeBuyResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    const shells = profile.shells ?? 0;
    const existing = this.trades.get(`${input.userId}:${input.requestId}`);
    if (existing) {
      return { ...existing, outcome: "replayed", shells } as TradeBuyResult;
    }
    if (shells < input.price) {
      return { outcome: "insufficient_shells", shells, price: input.price };
    }
    let result: TradeBuyResult;
    switch (input.kind) {
      case "item": {
        const itemId = input.itemId ?? "";
        if (!/^[a-z][a-z0-9-]{1,31}$/.test(itemId)) {
          return { outcome: "invalid_trade" };
        }
        const owned = this.inventory.get(input.userId) ?? new Map<string, number>();
        if ((owned.get(itemId) ?? 0) >= 99) {
          return { outcome: "inventory_full" };
        }
        const quantity = Math.min(99, (owned.get(itemId) ?? 0) + 1);
        owned.set(itemId, quantity);
        this.inventory.set(input.userId, owned);
        result = { outcome: "purchased", shells: 0, price: input.price, itemId, quantity };
        break;
      }
      case "tonic": {
        const creature = this.creatures.find(
          (c) => c.id === input.creatureId && c.ownerId === input.userId,
        );
        if (!creature) {
          return { outcome: "creature_not_found" };
        }
        const used = Object.values(creature.tp ?? {}).reduce((sum, n) => sum + (n ?? 0), 0);
        const unspent = creature.tpUnspent ?? 0;
        if (used + unspent >= 120) {
          return { outcome: "tp_full" };
        }
        if (used + unspent + input.amount > 120) {
          return { outcome: "tp_overflow" };
        }
        const next = unspent + input.amount;
        creature.tpUnspent = next;
        result = {
          outcome: "purchased",
          shells: 0,
          price: input.price,
          creatureId: creature.id,
          tpUnspent: next,
        };
        break;
      }
      case "warmth": {
        const egg = this.eggs.find((e) => e.id === input.eggId && e.ownerId === input.userId);
        if (!egg) {
          return { outcome: "egg_not_found" };
        }
        if (egg.hatchedAt !== null) {
          return { outcome: "egg_hatched" };
        }
        const hatchMs = Date.parse(egg.hatchAt);
        if (hatchMs <= input.now) {
          return { outcome: "egg_ready" };
        }
        const next = Math.max(input.now, hatchMs - input.amount * 3600_000);
        egg.hatchAt = new Date(next).toISOString();
        result = {
          outcome: "purchased",
          shells: 0,
          price: input.price,
          eggId: egg.id,
          hatchAt: egg.hatchAt,
        };
        break;
      }
      case "rename": {
        const name = input.text ?? "";
        if (name.length < 1 || name.length > 20) {
          return { outcome: "invalid_trainer_name" };
        }
        for (const [id, other] of this.profiles) {
          if (id !== input.userId && other.displayName.toLowerCase() === name.toLowerCase()) {
            return { outcome: "trainer_name_taken" };
          }
        }
        profile.displayName = name;
        result = { outcome: "purchased", shells: 0, price: input.price, displayName: name };
        break;
      }
      case "title": {
        const title = input.text ?? "";
        if (!/^[a-z][a-z0-9-]{1,31}$/.test(title)) {
          return { outcome: "invalid_trade" };
        }
        profile.title = title;
        result = { outcome: "purchased", shells: 0, price: input.price, title };
        break;
      }
      default:
        return { outcome: "invalid_trade" };
    }
    profile.shells = shells - input.price;
    result.shells = profile.shells;
    this.trades.set(`${input.userId}:${input.requestId}`, result);
    return result;
  }

  async listInventory(userId: string): Promise<InventoryItemRecord[]> {
    return [...(this.inventory.get(userId)?.entries() ?? [])]
      .filter(([, quantity]) => quantity > 0)
      .map(([itemId, quantity]) => ({ itemId, quantity }))
      .sort((a, b) => a.itemId.localeCompare(b.itemId));
  }

  async grantItem(userId: string, itemId: string, quantity = 1): Promise<InventoryItemRecord> {
    if (!this.profiles.has(userId)) {
      return { itemId, quantity: 0 };
    }
    const owned = this.inventory.get(userId) ?? new Map<string, number>();
    const next = Math.min(99, (owned.get(itemId) ?? 0) + quantity);
    owned.set(itemId, next);
    this.inventory.set(userId, owned);
    return { itemId, quantity: next };
  }

  async setCreatureOrders(input: SetOrdersInput): Promise<SetOrdersResult> {
    const creature = this.creatures.find(
      (c) => c.id === input.creatureId && c.ownerId === input.userId,
    );
    if (!creature) {
      return { outcome: "creature_not_found" };
    }
    const maxRules = maxOrderSlots({
      level: levelForXp(creature.xp ?? 0),
      bond: creature.bond ?? 0,
    });
    const parsed = parseOrders(input.orders, { maxRules });
    if (!parsed.ok) {
      return { outcome: "invalid_orders" };
    }
    creature.orders = parsed.orders;
    return { outcome: "updated", creature: { ...creature, orders: parsed.orders } };
  }

  async teachCreatureScroll(input: TeachScrollInput): Promise<TeachScrollResult> {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(input.technique)) {
      return { outcome: "invalid_technique" };
    }
    const profile = this.profiles.get(input.userId);
    if (!profile || !(profile.scrolls ?? []).includes(input.scrollId)) {
      return { outcome: "missing_scroll" };
    }
    const creature = this.creatures.find(
      (c) => c.id === input.creatureId && c.ownerId === input.userId,
    );
    if (!creature) {
      return { outcome: "creature_not_found" };
    }
    const taught = creature.knownTechniques ?? [];
    if (taught.includes(input.technique)) {
      return { outcome: "already_known", creature: { ...creature, knownTechniques: [...taught] } };
    }
    creature.knownTechniques = [...taught, input.technique];
    return {
      outcome: "taught",
      creature: { ...creature, knownTechniques: [...creature.knownTechniques] },
    };
  }

  /** Mirrors 0006/0012 attempt_catch: same checks, same order, same outcomes. */ /** Mirrors 0006/0012/0060 attempt_catch: same checks, same order, same outcomes. */
  async attemptCatch(input: AttemptCatchInput): Promise<AttemptCatchResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    // 0060: the guaranteed first wild creature is re-checked under the profile lock.
    const everCaught = [...this.dex.entries()].some(
      ([key, row]) => key.startsWith(`${input.userId}:`) && row.timesCaught > 0,
    );
    if (
      input.firstWild === true &&
      (profile.hatchedAt === null || (profile.firstCatchAt ?? null) !== null || everCaught)
    ) {
      return { outcome: "first_wild_claimed" };
    }
    const caught = input.caught || input.firstWild === true;
    if (
      this.encounterAttempts.some(
        (a) =>
          a.playerId === input.userId &&
          a.denKey === input.denKey &&
          a.slotStart === input.slotStart,
      )
    ) {
      return { outcome: "already_attempted" };
    }
    const dayStart = Math.floor(input.now / 86_400_000) * 86_400_000;
    const today = this.encounterAttempts.filter(
      (a) => a.playerId === input.userId && a.attemptedAt >= dayStart,
    ).length;
    if (today >= input.dailyCap) {
      return { outcome: "daily_cap" };
    }
    if (this.creatures.filter((c) => c.ownerId === input.userId).length >= input.rosterCap) {
      return { outcome: "roster_full" };
    }
    const spend = this.applySpend(profile, input.cost, input.now);
    if (!spend.ok) {
      return {
        outcome: "insufficient_energy",
        energy: spend.energy,
        energyUpdatedAt: spend.energyUpdatedAt,
      };
    }
    let creature: CreatureRecord | null = null;
    if (caught) {
      // Mirrors the 0012 creatures_genome_shape check.
      if (input.genome && input.genome.body !== input.speciesId) {
        throw new Error("creatures_genome_shape");
      }
      creature = {
        id: crypto.randomUUID(),
        ownerId: input.userId,
        speciesId: input.speciesId,
        stats: { ...input.stats },
        care: 0,
        careDay: null,
        status: "home",
        koUntil: null,
        createdAt: new Date(input.now).toISOString(),
        blighted: input.blighted === true,
        cleansed: false,
        blightCareDays: 0,
        genome: input.genome ? structuredClone(input.genome) : null,
        ...(input.training
          ? {
              genes: input.training.genes,
              temperament: input.training.temperament,
              xp: input.training.xp,
              tp: normaliseTraining({}),
              tpUnspent: 0,
            }
          : {}),
      };
      this.creatures.push(creature);
      if (profile.firstCatchAt === null) {
        profile.firstCatchAt = new Date(input.now).toISOString();
      }
    }
    this.encounterAttempts.push({
      playerId: input.userId,
      denKey: input.denKey,
      slotStart: input.slotStart,
      speciesId: input.speciesId,
      rarity: input.rarity,
      caught,
      attemptedAt: input.now,
    });
    const key = `${input.userId}:${input.speciesId}`;
    const at = new Date(input.now).toISOString();
    const dex = this.dex.get(key) ?? {
      timesSeen: 0,
      timesCaught: 0,
      firstSeenAt: at,
      firstCaughtAt: null as string | null,
    };
    dex.timesSeen += 1;
    if (caught) {
      dex.timesCaught += 1;
      dex.firstCaughtAt ??= at;
    }
    this.dex.set(key, dex);
    return {
      outcome: caught ? "caught" : "escaped",
      creature,
      energy: spend.energy,
      energyUpdatedAt: spend.energyUpdatedAt,
    };
  }

  // Onboarding progress (0061): a mirror of trail_save and quest_pin_systems.
  readonly questUnlocks = new Map<string, number>();
  pinQuestCalls = 0;
  /** Test hook: make quest_pin_systems fail (the listing must still answer). */
  failQuestPins = false;
  /** Test hook: answer quest_state as a database before 0061 would (no onboarding fields). */
  questStateBefore0061 = false;

  async saveTrail(input: SaveTrailInput): Promise<SaveTrailResult> {
    if (
      !Number.isInteger(input.done) ||
      input.done < 0 ||
      input.done > TRAIL_DONE_MAX ||
      !Number.isInteger(input.steps) ||
      input.steps < 0 ||
      input.steps > TRAIL_STEPS_MAX
    ) {
      return { outcome: "invalid" };
    }
    const profile = this.profiles.get(input.userId);
    if (!profile) return { outcome: "profile_missing" };
    profile.trail = mergeTrailRecord(
      profile.trail ?? EMPTY_TRAIL_RECORD,
      {
        done: input.done,
        steps: input.steps,
        ...(input.skipped ? { skipped: true as const } : {}),
        ...(input.showEverything === null ? {} : { showEverything: input.showEverything }),
      },
      new Date(input.now).toISOString(),
    );
    return { outcome: "saved", trail: { ...profile.trail } };
  }

  async pinQuestSystems(
    input: PinQuestSystemsInput,
  ): Promise<{ daily: number | null; weekly: number | null } | null> {
    this.pinQuestCalls += 1;
    if (this.failQuestPins) throw new Error("quest_pin_systems failed");
    if (!this.profiles.has(input.userId)) return null;
    const dayKey = `${input.userId}:daily:${input.day}`;
    const weekKey = `${input.userId}:weekly:${input.week}`;
    if (input.daily !== null && !this.questUnlocks.has(dayKey)) {
      this.questUnlocks.set(dayKey, input.daily);
    }
    if (input.weekly !== null && !this.questUnlocks.has(weekKey)) {
      this.questUnlocks.set(weekKey, input.weekly);
    }
    return {
      daily: this.questUnlocks.get(dayKey) ?? null,
      weekly: this.questUnlocks.get(weekKey) ?? null,
    };
  }

  // Quests (0017): a mirror of quest_note / quest_state / quest_reroll / quest_claim.
  readonly questActivity = new Map<string, Record<string, number>>();
  readonly questWeeks = new Map<number, string>();
  readonly questRerolls = new Map<string, number>();
  readonly questClaims: Array<QuestClaimRecord & { playerId: string }> = [];
  readonly questStreaks = new Map<string, QuestStreak>();
  questNotes = 0;
  /** Test hook: make quest_note fail (the action must still succeed). */
  failQuestNotes = false;

  async noteQuestActivity(
    userId: string,
    day: number,
    tags: readonly string[],
    _now: number,
  ): Promise<void> {
    if (this.failQuestNotes) {
      throw new Error("quest_note failed");
    }
    if (!this.profiles.has(userId)) return;
    this.questNotes += 1;
    const key = `${userId}:${day}`;
    const counters = this.questActivity.get(key) ?? {};
    for (const tag of tags.slice(0, 16)) {
      if (/^[a-z0-9._-]{1,64}$/.test(tag)) counters[tag] = Math.min(1000, (counters[tag] ?? 0) + 1);
    }
    this.questActivity.set(key, counters);
  }

  private questReadings(userId: string, from: number, now: number): Record<string, number> {
    const profile = this.profiles.get(userId);
    let dexNew = 0;
    for (const [key, row] of this.dex) {
      if (
        key.startsWith(`${userId}:`) &&
        row.firstCaughtAt &&
        Date.parse(row.firstCaughtAt) >= from
      ) {
        dexNew += 1;
      }
    }
    const mine = this.battles.filter(
      (b) => b.attackerId === userId && b.winner === "attacker" && Date.parse(b.createdAt) >= from,
    );
    let hold = 0;
    for (const g of this.denGuards) {
      const den = this.dens.get(g.denDomain);
      if (g.playerId === userId && profile?.tribeId && den?.ownerTribe === profile.tribeId) {
        hold = Math.max(hold, Math.floor((now - Date.parse(g.postedAt)) / 3_600_000));
      }
    }
    return {
      "dex.new": dexNew,
      win: mine.length,
      flip: mine.filter((b) => b.flipped).length,
      "hold.hours": hold,
    };
  }

  async questState(input: QuestStateInput): Promise<QuestStateRecord | null> {
    const profile = this.profiles.get(input.userId);
    if (!profile) return null;
    if (!this.questWeeks.has(input.week)) this.questWeeks.set(input.week, input.weekSeed);
    const day = this.questActivity.get(`${input.userId}:${input.day}`) ?? {};
    const week: Record<string, number> = {};
    for (let d = input.weekStartDay; d <= input.day; d++) {
      for (const [tag, n] of Object.entries(this.questActivity.get(`${input.userId}:${d}`) ?? {})) {
        week[tag] = (week[tag] ?? 0) + n;
      }
    }
    return {
      ...(this.questStateBefore0061
        ? {}
        : {
            onboarding: {
              hatchedAt: profile.hatchedAt,
              trail: { ...(profile.trail ?? EMPTY_TRAIL_RECORD) },
              dailySystems: this.questUnlocks.get(`${input.userId}:daily:${input.day}`) ?? null,
              weeklySystems: this.questUnlocks.get(`${input.userId}:weekly:${input.week}`) ?? null,
            },
          }),
      weekSeed: this.questWeeks.get(input.week) ?? null,
      shells: profile.shells ?? 0,
      rerollSlot: this.questRerolls.get(`${input.userId}:${input.day}`) ?? null,
      dayCounters: {
        ...day,
        ...this.questReadings(input.userId, input.day * 86_400_000, input.now),
      },
      weekCounters: {
        ...week,
        ...this.questReadings(input.userId, input.weekStartDay * 86_400_000, input.now),
      },
      claims: this.questClaims
        .filter(
          (c) =>
            c.playerId === input.userId &&
            ((c.periodKind === "daily" && c.period === input.day) ||
              (c.periodKind === "weekly" && c.period === input.week)),
        )
        .map(({ playerId: _p, ...rest }) => rest),
      streak: this.questStreaks.get(input.userId) ?? null,
    };
  }

  async rerollQuest(
    userId: string,
    day: number,
    slot: number,
    now: number,
  ): Promise<RerollQuestResult> {
    void now;
    if (!this.profiles.has(userId)) return "profile_missing";
    const key = `${userId}:${day}`;
    if (this.questRerolls.has(key)) return "already_rerolled";
    if (
      this.questClaims.some(
        (c) =>
          c.playerId === userId && c.periodKind === "daily" && c.period === day && c.slot === slot,
      )
    ) {
      return "claimed";
    }
    this.questRerolls.set(key, slot);
    return "rerolled";
  }

  async claimQuest(input: ClaimQuestInput): Promise<ClaimQuestResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) return { outcome: "profile_missing" };
    if (input.shells < 0 || input.energy < 0 || input.xp < 0 || input.slot < 0 || input.slot >= 3) {
      return { outcome: "invalid" };
    }
    const existing = this.questClaims.find(
      (c) =>
        c.playerId === input.userId &&
        c.periodKind === input.periodKind &&
        c.period === input.period &&
        c.slot === input.slot,
    );
    const snapshot = (
      outcome: "claimed" | "already_claimed",
      reward: QuestClaimRecord["reward"],
      bonus: { days: number; shells: number; eggSpecies: string | null } | null,
    ): ClaimQuestResult => ({
      outcome,
      reward,
      bonus,
      shells: profile.shells ?? 0,
      energy: profile.energy,
      energyUpdatedAt: profile.energyUpdatedAt,
      streak: this.questStreaks.get(input.userId) ?? null,
    });
    if (existing) return snapshot("already_claimed", existing.reward, null);
    const material =
      input.material && (input.materialCount ?? 0) > 0
        ? { id: input.material, count: input.materialCount ?? 0 }
        : null;
    const reward = {
      shells: input.shells,
      energy: input.energy,
      xp: input.xp,
      tp: input.tp,
      eggSpecies: input.eggSpecies,
      material,
      scroll: input.scrollId ?? null,
      scrollShells: input.scrollShells ?? 0,
    };
    this.questClaims.push({
      playerId: input.userId,
      periodKind: input.periodKind,
      period: input.period,
      slot: input.slot,
      templateId: input.templateId,
      reward,
      claimedAt: new Date(input.now).toISOString(),
    });
    profile.shells = (profile.shells ?? 0) + input.shells + (input.scrollShells ?? 0);
    if (input.scrollId) {
      profile.scrolls = [...new Set([...(profile.scrolls ?? []), input.scrollId])];
    }
    if (material) {
      const held = this.materialInventory.get(input.userId) ?? new Map<string, number>();
      this.materialInventory.set(input.userId, held);
      held.set(material.id, (held.get(material.id) ?? 0) + material.count);
    }
    if (input.energy > 0) {
      const current = energyAt(profile.energy, Date.parse(profile.energyUpdatedAt), input.now);
      profile.energy = Math.min(ENERGY.cap, current + input.energy);
      profile.energyUpdatedAt = new Date(input.now).toISOString();
    }
    if (input.eggSpecies) {
      this.addEgg(
        input.userId,
        input.eggSpecies,
        `quest:${input.periodKind === "daily" ? "d" : "w"}${input.period}`,
        input.now,
      );
    }
    let bonus: { days: number; shells: number; eggSpecies: string | null } | null = null;
    if (input.periodKind === "daily" && input.period === input.day) {
      const done = this.questClaims.filter(
        (c) => c.playerId === input.userId && c.periodKind === "daily" && c.period === input.day,
      ).length;
      if (done >= 3) {
        const next = advanceStreak(this.questStreaks.get(input.userId) ?? null, input.day);
        this.questStreaks.set(input.userId, {
          current: next.current,
          best: next.best,
          lastDay: next.lastDay,
        });
        if (next.bonus) {
          profile.shells = (profile.shells ?? 0) + input.bonusShells;
          if (input.bonusEggSpecies) {
            this.addEgg(
              input.userId,
              input.bonusEggSpecies,
              `quest:streak:${input.day}`,
              input.now,
            );
          }
          bonus = {
            days: next.current,
            shells: input.bonusShells,
            eggSpecies: input.bonusEggSpecies,
          };
        }
      }
    }
    return snapshot("claimed", reward, bonus);
  }

  async noteDexTier(input: NoteDexTierInput): Promise<void> {
    if (!this.profiles.has(input.userId)) {
      return;
    }
    const key = `${input.userId}:${input.speciesId}`;
    const prev = this.dexTiers.get(key) ?? {
      variant: false,
      night: false,
      weathers: [],
      bred: false,
    };
    const weathers = new Set(prev.weathers);
    if (input.weather) {
      weathers.add(input.weather);
    }
    this.dexTiers.set(key, {
      variant: prev.variant || input.variant === true,
      night: prev.night || input.night === true,
      bred: prev.bred || input.bred === true,
      weathers: [...weathers].sort(),
    });
  }

  async releaseCreature(input: ReleaseCreatureInput): Promise<ReleaseCreatureResult> {
    if (!this.profiles.has(input.userId)) {
      return { outcome: "profile_missing" };
    }
    if (!isBiomeId(input.biome)) {
      return { outcome: "invalid" };
    }
    const index = this.creatures.findIndex(
      (c) => c.id === input.creatureId && c.ownerId === input.userId,
    );
    if (index < 0) {
      return { outcome: "creature_not_found" };
    }
    const creature = this.creatures[index] as CreatureRecord;
    if (creature.isStarter === true) {
      return { outcome: "starter_protected" };
    }
    if (this.denGuards.some((guard) => guard.creatureId === creature.id)) {
      return { outcome: "creature_posted" };
    }
    const same = this.creatures.filter(
      (c) => c.ownerId === input.userId && c.speciesId === creature.speciesId,
    ).length;
    if (same < 2) {
      return { outcome: "last_of_species" };
    }
    const dayStart = Math.floor(input.now / 86_400_000) * 86_400_000;
    const today = this.creatureReleases.filter(
      (row) => row.playerId === input.userId && row.releasedAt >= dayStart,
    ).length;
    if (today >= input.dailyCap) {
      return { outcome: "release_cap", retryAt: new Date(dayStart + 86_400_000).toISOString() };
    }
    // A creature owned for less than a day pays no Shells (ADR-0167 review).
    const paid = Date.parse(creature.createdAt) > input.now - 24 * 3_600_000 ? 0 : input.shells;
    const hourStart = Math.floor(input.now / 3_600_000) * 3_600_000;
    // One counted abundance raise per player per biome per pulse hour.
    const counts = !this.creatureReleases.some(
      (row) =>
        row.playerId === input.userId &&
        row.biome === input.biome &&
        row.releasedAt >= hourStart &&
        row.releasedAt < hourStart + 3_600_000,
    );
    this.creatures.splice(index, 1);
    this.creatureReleases.push({
      playerId: input.userId,
      creatureId: creature.id,
      speciesId: creature.speciesId,
      biome: input.biome,
      shells: paid,
      releasedAt: input.now,
    });
    const profile = this.profiles.get(input.userId) as ProfileRecord;
    profile.shells = (profile.shells ?? 0) + paid;

    let abundanceBefore: number | null = null;
    let abundanceAfter: number | null = null;
    const pulse = this.pulses.get(Math.floor(input.now / 3_600_000));
    if (pulse) {
      const abundance = pulse.state.abundance ?? {};
      const row = abundance[input.biome] ?? {};
      abundanceBefore = row[creature.speciesId] ?? 1000;
      const gain = counts ? input.gain : 0;
      abundanceAfter = Math.min(2000, Math.max(100, abundanceBefore + gain));
      pulse.state.abundance = {
        ...abundance,
        [input.biome]: { ...row, [creature.speciesId]: abundanceAfter },
      };
    }
    return {
      outcome: "released",
      speciesId: creature.speciesId,
      biome: input.biome,
      shellsAwarded: paid,
      shells: profile.shells,
      abundanceBefore,
      abundanceAfter,
    };
  }

  async listDex(userId: string): Promise<DexRecord[]> {
    const species = new Set<CreatureSpeciesId>();
    for (const key of this.dex.keys()) {
      if (key.startsWith(`${userId}:`)) {
        species.add(key.slice(userId.length + 1) as CreatureSpeciesId);
      }
    }
    const owned = this.creatures.filter((c) => c.ownerId === userId);
    for (const c of owned) {
      species.add(c.speciesId);
    }
    return [...species].sort().map((speciesId) => {
      const row = this.dex.get(`${userId}:${speciesId}`);
      const mine = owned.filter((c) => c.speciesId === speciesId);
      const firstOwned = mine[0]?.createdAt ?? null;
      const tiers = this.dexTiers.get(`${userId}:${speciesId}`);
      return {
        speciesId,
        timesSeen: row?.timesSeen ?? 0,
        timesCaught: row?.timesCaught ?? 0,
        firstSeenAt: row?.firstSeenAt ?? firstOwned,
        firstCaughtAt: row?.firstCaughtAt ?? firstOwned,
        owned: mine.length,
        variant: tiers?.variant ?? false,
        night: tiers?.night ?? false,
        weathers: tiers?.weathers ?? [],
        bred: tiers?.bred ?? false,
      };
    });
  }

  /** Stored weekly tallies (weekStart -> biome entries), like public.biome_control. */
  readonly biomeControlWeeks = new Map<
    string,
    Array<{ biome: BiomeId; tribe: TribeId; score: number; shareBp: number }>
  >();

  private tribeStrengths(now: number): {
    byBiome: Array<{ biome: BiomeId; tribe: TribeId; strength: number }>;
    byTribe: Array<{ tribe: TribeId; strength: number }>;
    total: number;
  } {
    const live = [...this.dens.values()].filter(
      (den) =>
        den.ownerTribe !== null &&
        this.denGuards.some(
          (guard) =>
            guard.denDomain === den.domain && !isGuardExpired(Date.parse(guard.postedAt), now),
        ),
    );
    const biomeMap = new Map<string, { biome: BiomeId; tribe: TribeId; strength: number }>();
    const tribeMap = new Map<TribeId, number>();
    let total = 0;
    for (const den of live) {
      const strength = this.effectiveStrength(den.domain, now);
      if (strength <= 0 || den.ownerTribe === null) {
        continue;
      }
      total += strength;
      const key = `${den.biome}:${den.ownerTribe}`;
      const current = biomeMap.get(key);
      if (current) {
        current.strength += strength;
      } else {
        biomeMap.set(key, { biome: den.biome, tribe: den.ownerTribe, strength });
      }
      tribeMap.set(den.ownerTribe, (tribeMap.get(den.ownerTribe) ?? 0) + strength);
    }
    return {
      byBiome: [...biomeMap.values()],
      byTribe: [...tribeMap.entries()].map(([tribe, strength]) => ({ tribe, strength })),
      total,
    };
  }

  /** Renown granted per UTC day (YYYY-MM-DD) for the memory season mirror. */
  readonly renownDays = new Map<string, number>();
  readonly seasonsOpened = new Set<number>();
  readonly seasonArchives: Array<{
    number: number;
    winnerTribe: TribeId | null;
    tribes: Array<{ tribe: TribeId; score: number; shareBp: number }>;
    endedAt: string;
  }> = [];
  readonly seasonTitles = new Map<string, string[]>();

  async listTitles(userId: string): Promise<string[]> {
    return this.seasonTitles.get(userId) ?? [];
  }

  async seasonApplyTick(
    now: number,
  ): Promise<{ season: number; started: boolean; archived: number[] }> {
    const clock = seasonAt(now);
    const archived: number[] = [];
    for (const number of this.seasonsOpened) {
      if (number < clock.number && !this.seasonArchives.some((a) => a.number === number)) {
        const control = await this.biomeControl(now);
        const tribes = control.tribes.map((t) => ({
          tribe: t.tribe,
          score: t.score,
          shareBp: t.shareBp,
        }));
        const winnerTribe = tribes[0]?.tribe ?? null;
        this.seasonArchives.push({
          number,
          winnerTribe,
          tribes,
          endedAt: new Date(SEASON_ANCHOR_MS + number * SEASON_RULES.ms).toISOString(),
        });
        const ranked = [...this.profiles.values()]
          .filter((profile) => (profile.renown ?? 0) > 0)
          .sort((a, b) => (b.renown ?? 0) - (a.renown ?? 0) || a.id.localeCompare(b.id));
        for (const profile of ranked) {
          const titles = this.seasonTitles.get(profile.id) ?? [];
          titles.push(`Season ${number} Explorer`);
          if (winnerTribe !== null && profile.tribeId === winnerTribe) {
            titles.push(`Season ${number} Victor`);
            profile.prestige = (profile.prestige ?? 0) + 1;
          }
          if (ranked.slice(0, 10).includes(profile)) {
            titles.push(`Season ${number} Champion`);
            profile.prestige = (profile.prestige ?? 0) + 1;
          }
          this.seasonTitles.set(profile.id, titles);
        }
        archived.push(number);
      }
    }
    let started = false;
    if (!this.seasonsOpened.has(clock.number)) {
      if (this.seasonsOpened.size > 0) {
        for (const profile of this.profiles.values()) {
          profile.renown = 0;
        }
        for (const guard of this.denGuards.splice(0)) {
          const creature = this.creatureById(guard.creatureId);
          if (creature && creature.status === "posted") {
            creature.status = "home";
          }
        }
        for (const den of this.dens.values()) {
          den.ownerTribe = null;
          den.strength = 0;
        }
      }
      this.seasonsOpened.add(clock.number);
      started = true;
    }
    return { season: clock.number, started, archived };
  }

  async seasonAddRenown(userId: string, amount: number, now: number): Promise<number> {
    if (amount <= 0) {
      return 0;
    }
    const day = new Date(now).toISOString().slice(0, 10);
    const key = `${userId}:${day}`;
    const used = this.renownDays.get(key) ?? 0;
    const grant = Math.min(amount, Math.max(0, SEASON_RULES.dailyCap - used));
    if (grant <= 0) {
      return 0;
    }
    const profile = this.profiles.get(userId);
    if (!profile) {
      return 0;
    }
    profile.renown = (profile.renown ?? 0) + grant;
    this.renownDays.set(key, used + grant);
    return grant;
  }

  async seasonState(now: number): Promise<SeasonState> {
    const clock = seasonAt(now);
    const control = await this.biomeControl(now);
    const top = [...this.profiles.values()]
      .filter((profile) => (profile.renown ?? 0) > 0)
      .sort((a, b) => (b.renown ?? 0) - (a.renown ?? 0) || a.id.localeCompare(b.id))
      .slice(0, 10)
      .map((profile) => ({
        name: profile.displayName,
        renown: profile.renown ?? 0,
        tribe: profile.tribeId,
      }));
    return {
      number: clock.number,
      startsAt: new Date(clock.startsAt).toISOString(),
      endsAt: new Date(clock.endsAt).toISOString(),
      phase: clock.phase,
      renownDailyCap: SEASON_RULES.dailyCap,
      tribes: control.tribes.map((t) => ({
        tribe: t.tribe,
        score: t.score,
        shareBp: t.shareBp,
      })),
      top,
      archive: [...this.seasonArchives].reverse(),
    };
  }

  async biomeControl(now: number): Promise<BiomeControlState> {
    const weekStart = controlWeek(now);
    const stored = this.biomeControlWeeks.get(weekStart);
    const { byBiome, byTribe, total } = this.tribeStrengths(now);
    const biomes = stored
      ? [...stored]
      : [...byBiome]
          .sort((a, b) => b.strength - a.strength || a.tribe.localeCompare(b.tribe))
          .filter(
            (entry, index, all) => all.findIndex((other) => other.biome === entry.biome) === index,
          )
          .map((entry) => {
            const biomeTotal = byBiome
              .filter((row) => row.biome === entry.biome)
              .reduce((sum, row) => sum + row.strength, 0);
            return {
              biome: entry.biome,
              tribe: entry.tribe,
              score: Math.round(entry.strength),
              shareBp: biomeTotal > 0 ? Math.round((entry.strength / biomeTotal) * 10_000) : 0,
            };
          });
    return {
      weekStart,
      tallied: stored !== undefined,
      total: Math.round(total),
      biomes,
      tribes: byTribe.map(({ tribe, strength }) => ({
        tribe,
        score: Math.round(strength),
        shareBp: total > 0 ? Math.round((strength / total) * 10_000) : 0,
        underdog: total > 0 && strength / total < 0.25,
      })),
    };
  }

  async listDenSnapshot(now: number): Promise<DenSnapshotResult> {
    this.recomputeMemoryMap(now);
    const active = [...this.dens.values()]
      .map((den) => {
        const strength = this.effectiveStrength(den.domain, now);
        const tier = denTierAt(strength);
        const entry = this.memoryMapDens.get(den.domain);
        const heldSince = this.mapHeldSince.get(den.domain) ?? Date.parse(den.updatedAt ?? "");
        const hours = Number.isFinite(heldSince)
          ? Math.max(0, Math.min(MAP_HOURS_HELD_CAP, Math.floor((now - heldSince) / 3_600_000)))
          : 0;
        return {
          den,
          strength,
          tier,
          score:
            entry?.score ??
            mapScore({
              blightHeart: false,
              contested: false,
              flippedRecently: false,
              stronghold: false,
              tier: tier as 0 | 1 | 2 | 3,
              hoursHeld: hours,
            }),
          bits: entry?.mapBits ?? mapBits(den.domain),
        };
      })
      .filter(
        ({ den }) =>
          den.ownerTribe !== null &&
          this.denGuards.some(
            (guard) =>
              guard.denDomain === den.domain && !isGuardExpired(Date.parse(guard.postedAt), now),
          ),
      )
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.bits !== a.bits) return b.bits - a.bits;
        return a.den.domain < b.den.domain ? -1 : a.den.domain > b.den.domain ? 1 : 0;
      });
    const dens = active.slice(0, DEN_SNAPSHOT_LIMIT).map(({ den, tier }) => ({
      domain: den.domain,
      ownerTribe: den.ownerTribe as NonNullable<DenRecord["ownerTribe"]>,
      tier,
      biome: den.biome,
    }));
    return {
      dens,
      total: active.length,
      limit: DEN_SNAPSHOT_LIMIT,
      capped: active.length > dens.length,
    };
  }

  async denBiome(domain: string): Promise<BiomeId | null> {
    return this.dens.get(domain)?.biome ?? null;
  }

  private recomputeMemoryMap(now: number): void {
    const entries = new Map<
      string,
      {
        domain: string;
        cell: number;
        mapBits: number;
        active: boolean;
        tier: number;
        clan: string | null;
        flags: number;
        score: number;
        ownerTribe: TribeId | null;
        biome: BiomeId;
        strength: number;
      }
    >();
    const week = Math.floor(now / 3_600_000 / 168);
    for (const den of this.dens.values()) {
      if (!this.mapPositioned.has(den.domain)) {
        continue;
      }
      const cell = denCell(den.domain, den.biome);
      if (cell === null) {
        continue;
      }
      const guards = this.activeGuards(den.domain, now);
      const active = den.ownerTribe !== null && guards.length > 0;
      const strength = this.effectiveStrength(den.domain, now);
      const tier = denTierAt(strength);
      const clanCounts = new Map<string, number>();
      for (const guard of guards) {
        const clanId = this.clanMembers.get(guard.playerId)?.clanId;
        if (clanId) {
          clanCounts.set(clanId, (clanCounts.get(clanId) ?? 0) + 1);
        }
      }
      const clan =
        [...clanCounts.entries()].sort(
          (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
        )[0]?.[0] ?? null;
      let flags = 0;
      if (
        this.battles.some(
          (b) =>
            b.denDomain === den.domain && Date.parse(b.createdAt) > now - MAP_CONTESTED_WINDOW_MS,
        )
      ) {
        flags |= MAP_FLAG_CONTESTED;
      }
      if (
        this.battles.some(
          (b) =>
            b.denDomain === den.domain &&
            b.flipped &&
            Date.parse(b.createdAt) > now - MAP_FLIPPED_WINDOW_MS,
        )
      ) {
        flags |= MAP_FLAG_FLIPPED;
      }
      if (this.hearts.some((h) => h.week === week && h.cell === cell)) {
        flags |= MAP_FLAG_BLIGHT;
      }
      entries.set(den.domain, {
        domain: den.domain,
        cell,
        mapBits: mapBits(den.domain),
        active,
        tier,
        clan,
        flags,
        score: 0,
        ownerTribe: den.ownerTribe,
        biome: den.biome,
        strength,
      });
    }

    const cellClans = new Map<number, Map<string, number>>();
    for (const entry of entries.values()) {
      if (!entry.active || !entry.clan) continue;
      let counts = cellClans.get(entry.cell);
      if (!counts) {
        counts = new Map();
        cellClans.set(entry.cell, counts);
      }
      counts.set(entry.clan, (counts.get(entry.clan) ?? 0) + 1);
    }
    for (const entry of entries.values()) {
      if (!entry.active) {
        entry.score = 0;
        continue;
      }
      const heldSince =
        this.mapHeldSince.get(entry.domain) ??
        Date.parse(this.dens.get(entry.domain)?.updatedAt ?? "");
      const hours = Number.isFinite(heldSince)
        ? Math.max(0, Math.min(MAP_HOURS_HELD_CAP, Math.floor((now - heldSince) / 3_600_000)))
        : 0;
      const stronghold =
        entry.clan !== null && (cellClans.get(entry.cell)?.get(entry.clan) ?? 0) >= 3;
      entry.score = mapScore({
        blightHeart: (entry.flags & MAP_FLAG_BLIGHT) !== 0,
        contested: (entry.flags & MAP_FLAG_CONTESTED) !== 0,
        flippedRecently: (entry.flags & MAP_FLAG_FLIPPED) !== 0,
        stronghold,
        tier: entry.tier as 0 | 1 | 2 | 3,
        hoursHeld: hours,
      });
    }

    const nextCells = new Map<number, MemoryMapCell>();
    const grouped = new Map<number, MemoryMapEntry[]>();
    for (const entry of entries.values()) {
      const list = grouped.get(entry.cell) ?? [];
      if (entry.active) list.push(entry);
      grouped.set(entry.cell, list);
    }
    for (const cell of this.memoryMapCells.keys()) {
      if (!grouped.has(cell)) grouped.set(cell, []);
    }
    for (const [cell, list] of grouped) {
      const counts: [number, number, number] = [0, 0, 0];
      let flags = 0;
      const clans = new Map<string, number>();
      for (const entry of list) {
        const index = TRIBE_IDS.indexOf(entry.ownerTribe as TribeId);
        if (index >= 0 && index < 3) counts[index] = (counts[index] ?? 0) + 1;
        flags |= entry.flags;
        if (entry.clan) clans.set(entry.clan, (clans.get(entry.clan) ?? 0) + 1);
      }
      const top = [...clans.entries()].sort(
        (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
      )[0];
      const previous = this.memoryMapCells.get(cell);
      const cls = settlementClassFor(list.length, (previous?.cls ?? 0) as SettlementClass);
      const sig = JSON.stringify([
        ...list
          .map((e) => [e.domain, e.ownerTribe, e.tier, e.clan, e.flags, e.score, e.mapBits])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        list.length,
        counts,
        top ?? null,
        cls,
        flags,
      ]);
      const ver = previous && previous.sig === sig ? previous.ver : (previous?.ver ?? 0) + 1;
      nextCells.set(cell, {
        cell,
        total: list.length,
        counts,
        topClan: top?.[0] ?? null,
        topClanCount: top?.[1] ?? 0,
        cls,
        flags,
        ver,
        sig,
      });
    }
    this.memoryMapDens = entries;
    this.memoryMapCells = nextCells;
  }

  async mapWorld(): Promise<MapWorldFile> {
    this.recomputeMemoryMap(this.now());
    const cells = [...this.memoryMapCells.values()].sort((a, b) => a.cell - b.cell);
    const clans = [
      ...new Set(cells.flatMap((cell) => (cell.topClan ? [cell.topClan] : []))),
    ].sort();
    const wireCells: MapWorldCellWire[] = cells
      .filter((cell) => cell.total > 0)
      .map((cell) => [
        cell.cell,
        cell.total,
        cell.counts[0],
        cell.counts[1],
        cell.counts[2],
        cell.topClan === null ? null : clans.indexOf(cell.topClan),
        cell.topClanCount,
        cell.cls,
        cell.flags,
      ]);
    const tv = Array.from({ length: 160 }, (_, idx) => {
      const tx = idx % 16;
      const ty = Math.floor(idx / 16);
      let ver = 0;
      for (const cell of cells) {
        const col = cell.cell % 64;
        const row = Math.floor(cell.cell / 64);
        if (Math.floor(col / 4) === tx && Math.floor(row / 4) === ty) {
          ver += cell.ver;
        }
      }
      return ver;
    });
    return { v: 1, clans, c: wireCells, tv };
  }

  async mapCloseTile(tx: number, ty: number): Promise<MapCloseTile | null> {
    this.recomputeMemoryMap(this.now());
    if (tx < 0 || tx >= 16 || ty < 0 || ty >= 10) return null;
    const cells = [...this.memoryMapCells.values()]
      .filter((cell) => {
        const col = cell.cell % 64;
        const row = Math.floor(cell.cell / 64);
        return Math.floor(col / 4) === tx && Math.floor(row / 4) === ty;
      })
      .sort((a, b) => a.cell - b.cell);
    if (cells.length === 0) return null;
    const ver = cells.reduce((sum, cell) => sum + cell.ver, 0);
    const active = [...this.memoryMapDens.values()].filter(
      (entry) =>
        entry.active &&
        Math.floor((entry.cell % 64) / 4) === tx &&
        Math.floor(Math.floor(entry.cell / 64) / 4) === ty,
    );
    const clans = [...new Set(active.flatMap((e) => (e.clan ? [e.clan] : [])))].sort();
    const wire: MapCloseCellWire[] = cells
      .filter((cell) => cell.total > 0)
      .map((cell) => {
        const dens = active
          .filter((entry) => entry.cell === cell.cell)
          .sort(
            (a, b) =>
              b.score - a.score ||
              b.mapBits - a.mapBits ||
              (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0),
          );
        const top: MapCloseDenWire[] = dens
          .slice(0, 9)
          .map((entry) => [
            entry.domain,
            TRIBE_IDS.indexOf(entry.ownerTribe as TribeId),
            entry.tier,
            entry.clan === null ? null : clans.indexOf(entry.clan),
            entry.flags,
          ]);
        const roster =
          cell.total <= 200
            ? [...dens]
                .sort((a, b) => (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0))
                .map((entry): [string, number, number] => [
                  mapKeyPrefix(entry.domain),
                  TRIBE_IDS.indexOf(entry.ownerTribe as TribeId),
                  entry.tier,
                ])
            : null;
        return [
          cell.cell,
          cell.total,
          cell.counts[0],
          cell.counts[1],
          cell.counts[2],
          cell.topClan === null ? null : clans.indexOf(cell.topClan),
          cell.topClanCount,
          cell.cls,
          cell.flags,
          cell.ver,
          top,
          roster,
        ];
      });
    return { v: 1, tx, ty, ver, clans, c: wire };
  }

  async mapVillage(cell: number, ward: number): Promise<MapVillagePage | null> {
    this.recomputeMemoryMap(this.now());
    if (cell < 0 || cell >= 2560 || ward !== 0) return null;
    const row = this.memoryMapCells.get(cell);
    if (!row || row.total === 0) return null;
    const dens = [...this.memoryMapDens.values()]
      .filter((entry) => entry.active && entry.cell === cell)
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.mapBits - a.mapBits ||
          (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0),
      )
      .slice(0, 48);
    const clans = [...new Set(dens.flatMap((e) => (e.clan ? [e.clan] : [])))].sort();
    return {
      v: 1,
      cell,
      ward: 0,
      ver: row.ver,
      total: row.total,
      clans,
      d: dens.map((entry) => [
        entry.domain,
        TRIBE_IDS.indexOf(entry.ownerTribe as TribeId),
        entry.tier,
        entry.clan === null ? null : clans.indexOf(entry.clan),
        entry.flags,
      ]),
    };
  }

  async mapCuratedOwners(now: number): Promise<MapCuratedOwnersFile> {
    const dens = [...this.dens.values()]
      .filter((den) => !den.domain.startsWith("wilds:"))
      .sort((a, b) => (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0));
    return {
      v: 1,
      d: dens.map((den) => [
        den.domain,
        den.ownerTribe === null ? null : TRIBE_IDS.indexOf(den.ownerTribe),
        denTierAt(this.effectiveStrength(den.domain, now)),
      ]),
    };
  }

  async listUnpositionedDens(limit: number): Promise<MapUnpositionedDen[]> {
    return [...this.dens.values()]
      .filter((den) => !this.mapPositioned.has(den.domain))
      .sort((a, b) => (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0))
      .slice(0, Math.max(1, Math.min(1000, limit)))
      .map((den) => ({ domain: den.domain, biome: den.biome }));
  }

  async mapBackfill(
    rows: readonly MapBackfillRow[],
    now: number,
  ): Promise<{ updated: number; cells: number }> {
    let updated = 0;
    const cells = new Set<number>();
    for (const row of rows) {
      if (!this.dens.has(row.domain)) continue;
      if (!this.mapPositioned.has(row.domain)) {
        this.mapPositioned.add(row.domain);
        updated++;
      }
      cells.add(row.cell);
    }
    this.recomputeMemoryMap(now);
    return { updated, cells: cells.size };
  }

  async mapReconcile(now: number): Promise<{ cells: number }> {
    this.recomputeMemoryMap(now);
    return { cells: this.memoryMapCells.size };
  }

  async listGuardedDens(userId: string, now: number): Promise<GuardedDenRecord[]> {
    const domains = new Set(
      this.denGuards
        .filter(
          (guard) => guard.playerId === userId && !isGuardExpired(Date.parse(guard.postedAt), now),
        )
        .map((guard) => guard.denDomain),
    );
    const rows: GuardedDenRecord[] = [];
    for (const domain of domains) {
      const den = this.dens.get(domain);
      if (!den || den.ownerTribe === null) continue;
      rows.push({
        domain,
        biome: den.biome,
        ownerTribe: den.ownerTribe,
        tier: denTierAt(this.effectiveStrength(domain, now)),
      });
    }
    return rows.sort((a, b) => (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0));
  }

  // Mirrors 0007 challenge_check / challenge_prepare / challenge_apply.

  private existingBattle(userId: string, requestId: string): BattleRecord | undefined {
    return this.battles.find((b) => b.attackerId === userId && b.requestId === requestId);
  }

  private challengeCheck(input: PrepareChallengeInput):
    | ChallengeRefusal
    | {
        outcome: "ok";
        den: DenRecord;
        attackerTribe: TribeId;
        attackers: CreatureRecord[];
        defenders: ChallengeDefender[];
      } {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (profile.tribeId === null) {
      return { outcome: "tribe_required" };
    }
    const ids = input.creatureIds;
    if (
      ids.length < 1 ||
      ids.length > input.rules.maxAttackers ||
      new Set(ids).size !== ids.length
    ) {
      return { outcome: "creature_not_found" };
    }
    const den = this.dens.get(input.domain);
    if (!den || den.ownerTribe === null) {
      return { outcome: "den_unowned" };
    }
    if (den.ownerTribe === profile.tribeId) {
      return { outcome: "own_den" };
    }
    if (den.flippedAt) {
      const until = Date.parse(den.flippedAt) + input.rules.cooldownMs;
      if (until > input.now) {
        return { outcome: "den_cooldown", retryAt: new Date(until).toISOString() };
      }
    }
    const last = this.battles
      .filter((b) => b.attackerId === input.userId)
      .reduce((max, b) => Math.max(max, Date.parse(b.createdAt)), Number.NEGATIVE_INFINITY);
    if (last + input.rules.minIntervalMs > input.now) {
      return {
        outcome: "throttled",
        retryAt: new Date(last + input.rules.minIntervalMs).toISOString(),
      };
    }
    const attackers: CreatureRecord[] = [];
    for (const id of ids) {
      const creature = this.creatureById(id);
      if (!creature || creature.ownerId !== input.userId) {
        return { outcome: "creature_not_found" };
      }
      if (
        creature.status === "ko" &&
        creature.koUntil !== null &&
        Date.parse(creature.koUntil) > input.now
      ) {
        return { outcome: "creature_ko", creatureId: id, koUntil: creature.koUntil };
      }
      if (creature.status === "posted") {
        return { outcome: "creature_posted" };
      }
      attackers.push(creature);
    }
    const posts = this.denGuards.filter((g) => g.playerId === input.userId).length;
    if (posts + ids.length > MAX_POSTED_CREATURES) {
      return { outcome: "post_cap" };
    }
    const defenders = wardenOrder(
      this.activeGuards(input.domain, input.now)
        .filter((g) => this.profiles.get(g.playerId)?.tribeId === den.ownerTribe)
        .map((g) => {
          const creature = this.creatureById(g.creatureId) as CreatureRecord;
          const owner = this.profiles.get(g.playerId);
          return {
            creatureId: g.creatureId,
            speciesId: creature.speciesId,
            stats: { ...creature.stats },
            ...withChallengeFields(creature),
            playerId: g.playerId,
            postedAt: g.postedAt,
            ...(owner ? { ownerCreatedAt: owner.createdAt } : {}),
            level: levelForXp(creature.xp ?? 0),
          };
        }),
      input.now,
      WARDEN.maxDefenders,
    ).map(({ level: _level, ...defender }) => defender);
    return { outcome: "ok", den, attackerTribe: profile.tribeId, attackers, defenders };
  }

  async prepareChallenge(input: PrepareChallengeInput): Promise<PrepareChallengeResult> {
    const existing = this.existingBattle(input.userId, input.requestId);
    if (existing) {
      return { outcome: "duplicate", battle: existing };
    }
    this.expireGuards(input.now, input.userId, null);
    this.expireGuards(input.now, null, input.domain);
    const check = this.challengeCheck(input);
    if (check.outcome !== "ok") {
      return check;
    }
    const accountCreatedAt = this.profiles.get(input.userId)?.createdAt;
    return {
      outcome: "ready",
      den: { ...check.den },
      attackerTribe: check.attackerTribe,
      ...(accountCreatedAt !== undefined ? { accountCreatedAt } : {}),
      attackers: check.attackers.map((c) => ({
        creatureId: c.id,
        speciesId: c.speciesId,
        stats: { ...c.stats },
        ...withChallengeFields(c),
      })),
      defenders: check.defenders,
    };
  }

  async applyChallenge(input: ApplyChallengeInput): Promise<ApplyChallengeResult> {
    this.beforeApply?.();
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    const existing = this.existingBattle(input.userId, input.requestId);
    if (existing) {
      return { outcome: "duplicate", battle: existing };
    }
    this.expireGuards(input.now, input.userId, null);
    this.expireGuards(input.now, null, input.domain);
    const check = this.challengeCheck(input);
    if (check.outcome !== "ok") {
      return check;
    }
    const key = (list: Array<{ creatureId: string; postedAt: string }>) =>
      list.map((g) => `${g.creatureId}@${Date.parse(g.postedAt)}`).join(",");
    if (
      check.den.ownerTribe !== input.expectedOwner ||
      key(check.defenders) !== key(input.expectedGuards)
    ) {
      return { outcome: "stale" };
    }
    const ko = new Set(input.knockedOut);
    const guardIds = input.expectedGuards.map((g) => g.creatureId);
    let survivors = input.creatureIds.filter((id) => !ko.has(id));
    const everyone = new Set([...input.creatureIds, ...guardIds]);
    if (
      [...ko].some((id) => !everyone.has(id)) ||
      (input.winner === "attacker" &&
        (guardIds.some((id) => !ko.has(id)) || survivors.length === 0)) ||
      (input.winner === "defender" && (guardIds.length === 0 || guardIds.every((id) => ko.has(id))))
    ) {
      return { outcome: "invalid_result" };
    }
    // Fair knockouts (ADR-0142): a first loss never knocks out the whole
    // roster; one creature (the last in squad order) stays home instead.
    let stayedHome: string[] = [];
    if (input.winner === "defender") {
      const previous = [...this.battles]
        .filter((b) => b.attackerId === input.userId)
        .sort(
          (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id),
        )[0];
      if (previous?.winner !== "defender") {
        const healthyHome = this.creatures.some(
          (c) =>
            c.ownerId === input.userId &&
            !ko.has(c.id) &&
            koStateAt(c.status, c.koUntil, input.now).status !== "ko",
        );
        if (!healthyHome) {
          for (let i = input.creatureIds.length - 1; i >= 0; i--) {
            const id = input.creatureIds[i] as string;
            if (ko.has(id)) {
              ko.delete(id);
              stayedHome = [id];
              break;
            }
          }
        }
      }
    }
    survivors = input.creatureIds.filter((id) => !ko.has(id));
    const spend = this.applySpend(profile, input.cost, input.now);
    if (!spend.ok) {
      return {
        outcome: "insufficient_energy",
        energy: spend.energy,
        energyUpdatedAt: spend.energyUpdatedAt,
      };
    }
    const nowIso = new Date(input.now).toISOString();
    const koUntil = new Date(input.koUntil).toISOString();
    for (let i = this.denGuards.length - 1; i >= 0; i--) {
      const guard = this.denGuards[i] as DenGuardRecord;
      if (guard.denDomain === input.domain && ko.has(guard.creatureId)) {
        this.denGuards.splice(i, 1);
      }
    }
    for (const id of ko) {
      const creature = this.creatureById(id);
      if (creature) {
        creature.status = "ko";
        creature.koUntil = koUntil;
        // 0010 trigger: a new KO starts with a fresh tend allowance.
        creature.koTends = 0;
        creature.lastTendedAt = null;
      }
    }
    const den = check.den;
    const defenderTribe = den.ownerTribe as TribeId;
    let flipped = false;
    if (input.winner === "attacker") {
      const guardsLeft = this.activeGuards(input.domain, input.now).some(
        (g) => this.profiles.get(g.playerId)?.tribeId === defenderTribe,
      );
      flipped = !guardsLeft;
    }
    for (const id of survivors) {
      const creature = this.creatureById(id) as CreatureRecord;
      creature.koUntil = null;
      if (flipped) {
        creature.status = "posted";
        this.denGuards.push({
          denDomain: input.domain,
          creatureId: id,
          playerId: input.userId,
          speciesId: creature.speciesId,
          guardStat: creature.stats.guard,
          postedAt: nowIso,
        });
      } else {
        creature.status = "home";
      }
    }
    if (flipped) {
      den.ownerTribe = check.attackerTribe;
      den.flippedAt = nowIso;
      den.flipCount = (den.flipCount ?? 0) + 1;
      this.mapHeldSince.set(input.domain, input.now);
    }
    den.strength = this.effectiveStrength(input.domain, input.now);
    den.updatedAt = nowIso;
    const inputV = (input.input as { v?: number }).v;
    const dataVersion = (input.input as { dataVersion?: string }).dataVersion;
    const battle: BattleRecord = {
      id: crypto.randomUUID(),
      attackerId: input.userId,
      attackerTribe: check.attackerTribe,
      defenderTribe,
      denDomain: input.domain,
      winner: input.winner,
      flipped,
      requestId: input.requestId,
      seed: input.seed,
      input: input.input,
      knockedOut: [...ko],
      createdAt: nowIso,
      version: inputV === 2 ? 2 : 1,
      ...(dataVersion !== undefined ? { dataVersion } : {}),
    };
    this.battles.push(battle);
    this.recomputeMemoryMap(input.now);
    return {
      outcome: "resolved",
      battle,
      den: { ...den },
      energy: spend.energy,
      energyUpdatedAt: spend.energyUpdatedAt,
      stayedHome,
    };
  }

  async latestDenBattle(denKey: string): Promise<BattleRecord | null> {
    let latest: BattleRecord | null = null;
    for (const battle of this.battles) {
      if (battle.denDomain !== denKey) {
        continue;
      }
      if (!latest || Date.parse(battle.createdAt) >= Date.parse(latest.createdAt)) {
        latest = battle;
      }
    }
    return latest;
  }

  /** Per-player, per-UTC-day counts of verified wild actions (ADR-0043). */
  readonly wildActions = new Map<string, number>();

  async countWildAction(userId: string, day: string): Promise<number> {
    const key = `${userId}#${day}`;
    const next = (this.wildActions.get(key) ?? 0) + 1;
    this.wildActions.set(key, next);
    return next;
  }

  async activityFeed(
    userId: string,
    options: { limit?: number; sinceId?: number } = {},
  ): Promise<ActivityEventRecord[]> {
    const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 30)));
    const sinceId = Math.max(0, Math.floor(options.sinceId ?? 0));
    return this.activityEvents
      .filter((e) => e.id > sinceId)
      .filter(
        (e) =>
          (e as ActivityEventRecord & { playerId?: string | null }).playerId == null ||
          (e as ActivityEventRecord & { playerId?: string | null }).playerId === userId,
      )
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }

  async activityEventAdd(input: {
    playerId: string | null;
    kind: ActivityEventRecord["kind"];
    tribe: TribeId | null;
    data: Record<string, unknown>;
    now: number;
  }): Promise<number> {
    const id = ++this.activityId;
    this.activityEvents.push({
      id,
      kind: input.kind,
      tribe: input.tribe,
      data: input.data,
      createdAt: input.now,
      ...({ playerId: input.playerId } as object),
    } as ActivityEventRecord);
    return id;
  }

  async chronicleAdd(input: {
    kind: ChronicleEntryRecord["kind"];
    text: string;
    biome: BiomeId | null;
    tribe: TribeId | null;
    now: number;
  }): Promise<number> {
    const id = ++this.chronicleId;
    this.chronicle.push({
      id,
      kind: input.kind,
      text: input.text,
      biome: input.biome,
      tribe: input.tribe,
      createdAt: input.now,
    });
    return id;
  }

  async chroniclePage(
    options: { before?: number; limit?: number } = {},
  ): Promise<ChronicleEntryRecord[]> {
    const before = Math.max(0, Math.floor(options.before ?? 0));
    const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 20)));
    return this.chronicle
      .filter((e) => before <= 0 || e.id < before)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }

  async grantShells(userId: string, amount: number, _now: number): Promise<number | null> {
    const profile = this.profiles.get(userId);
    if (!profile || !Number.isFinite(amount) || amount <= 0) {
      return null;
    }
    profile.shells = (profile.shells ?? 0) + Math.min(Math.floor(amount), 100);
    return profile.shells;
  }

  /** Mirrors 0023 age_den_guards + the Worker's Blighted-den filter (ADR-0110). */
  async ageBlightedGuards(now: number): Promise<number> {
    const pulse = this.pulses.get(worldHour(now)) ?? null;
    if (!pulse?.state.blight) {
      return 0;
    }
    const shift = blightGuardShiftMs(3_600_000);
    let aged = 0;
    for (const guard of this.denGuards) {
      const biome = this.dens.get(guard.denDomain)?.biome ?? null;
      if (isDenBlighted(pulse, guard.denDomain, biome)) {
        guard.postedAt = new Date(Date.parse(guard.postedAt) - shift).toISOString();
        aged += 1;
      }
    }
    return aged;
  }

  // Clans (0028, ADR-0119): an in-memory mirror of the SQL functions.

  private clanWeekRow(clanId: string, week: number, now: number): MemoryClanWeek {
    const key = `${clanId}:${week}`;
    let row = this.clanWeeks.get(key);
    if (!row) {
      const clan = this.clans.get(clanId);
      const def = clanWeeklyGoal(week);
      row = {
        clanId,
        week,
        progress: 0,
        target: clanGoalTarget(def.baseTarget, Math.max(1, clan?.activeMembers ?? 1)),
        createdAt: now,
      };
      this.clanWeeks.set(key, row);
    }
    return row;
  }

  private clanWarbandActive(clanId: string, warband: number, now: number): number {
    return Math.max(
      1,
      this.clanMembersOf(clanId).filter(
        (m) => m.warband === warband && m.lastActiveAt >= now - 7 * 86_400_000,
      ).length,
    );
  }

  private clanWarbandWeekRow(
    clanId: string,
    warband: number,
    week: number,
    now: number,
  ): MemoryClanWeek & { warband: number } {
    const key = `${clanId}:${warband}:${week}`;
    let row = this.clanWarbandWeeks.get(key);
    if (!row) {
      const def = clanWarbandGoal(week, warband);
      row = {
        clanId,
        warband,
        week,
        progress: 0,
        target: clanGoalTarget(def.baseTarget, this.clanWarbandActive(clanId, warband, now)),
        createdAt: now,
      };
      this.clanWarbandWeeks.set(key, row);
    }
    return row;
  }

  private clanWarbandGoalRecord(
    clanId: string,
    playerId: string,
    warband: number,
    week: number,
    now: number,
  ) {
    const row = this.clanWarbandWeekRow(clanId, warband, week, now);
    return {
      week,
      warband,
      kind: clanWarbandGoal(week, warband).kind,
      progress: row.progress,
      target: row.target,
      claimed: this.clanWarbandClaims.some(
        (c) =>
          c.clanId === clanId &&
          c.warband === warband &&
          c.playerId === playerId &&
          c.week === week,
      ),
    };
  }

  private clanGoalRecord(clanId: string, week: number, now: number): ClanGoalRecord {
    const row = this.clanWeekRow(clanId, week, now);
    const def = clanWeeklyGoal(week);
    return { week, kind: def.kind, progress: row.progress, target: row.target, tiersClaimed: [] };
  }

  private clanMembersOf(clanId: string): MemoryClanMember[] {
    return [...this.clanMembers.values()].filter((m) => m.clanId === clanId);
  }

  private clanTouch(playerId: string, now: number): void {
    const member = this.clanMembers.get(playerId);
    if (member && member.lastActiveAt < now - 3_600_000) {
      member.lastActiveAt = now;
    }
  }

  private clanSuccessor(
    clanId: string,
    exclude: string | null,
    now: number,
  ): MemoryClanMember | null {
    const candidates = this.clanMembersOf(clanId).filter((m) => m.playerId !== exclude);
    if (candidates.length === 0) {
      return null;
    }
    const rankOrder: Record<ClanRankRecord, number> = {
      officer: 0,
      captain: 1,
      member: 2,
      leader: 3,
    };
    candidates.sort(
      (a, b) =>
        Number(b.lastActiveAt >= now - 7 * 86_400_000) -
          Number(a.lastActiveAt >= now - 7 * 86_400_000) ||
        rankOrder[a.rank] - rankOrder[b.rank] ||
        b.lastActiveAt - a.lastActiveAt ||
        a.joinedAt - b.joinedAt ||
        a.playerId.localeCompare(b.playerId),
    );
    return candidates[0] ?? null;
  }

  private clanPlayerView(playerId: string, now: number): ClanPlayerViewRecord {
    const member = this.clanMembers.get(playerId);
    const leftAt = this.clanLeftAt.get(playerId);
    const cooldownUntil =
      leftAt !== undefined && leftAt + 24 * 3_600_000 > now
        ? new Date(leftAt + 24 * 3_600_000).toISOString()
        : null;
    if (!member) {
      return { clan: null, cooldownUntil };
    }
    const clan = this.clans.get(member.clanId);
    if (!clan) {
      return { clan: null, cooldownUntil };
    }
    this.clanTouch(playerId, now);
    const week = questWeek(questDay(now));
    const goal = this.clanGoalRecord(clan.id, week, now);
    goal.tiersClaimed = this.clanClaims
      .filter((c) => c.clanId === clan.id && c.playerId === playerId && c.week === week)
      .map((c) => c.tier)
      .sort((a, b) => a - b);
    const record: ClanForPlayerRecord = {
      id: clan.id,
      tribeId: clan.tribeId,
      name: clan.name,
      bannerSeed: clan.bannerSeed,
      createdAt: new Date(clan.createdAt).toISOString(),
      memberCount: clan.memberCount,
      activeMembers: clan.activeMembers,
      rank: member.rank,
      warband: member.warband,
      joinedAt: new Date(member.joinedAt).toISOString(),
      weekPoints: member.week === week ? member.weekPoints : 0,
      totalPoints: member.totalPoints,
      goal,
      warbandGoal: this.clanWarbandGoalRecord(clan.id, playerId, member.warband, week, now),
    };
    return { clan: record, cooldownUntil };
  }

  async clanForPlayer(userId: string, now: number): Promise<ClanPlayerViewRecord> {
    return this.clanPlayerView(userId, now);
  }

  async createClan(input: CreateClanInput): Promise<CreateClanResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (!profile.tribeId) {
      return { outcome: "tribe_required" };
    }
    if (Date.parse(profile.createdAt) > input.now - CLAN.minAccountAgeDays * 86_400_000) {
      return { outcome: "account_too_new" };
    }
    if (this.clanMembers.has(input.userId)) {
      return { outcome: "already_in_clan" };
    }
    if (!isCuratedClanName(input.name)) {
      return { outcome: "invalid_name" };
    }
    if (
      [...this.clans.values()].some((c) => c.tribeId === profile.tribeId && c.name === input.name)
    ) {
      return { outcome: "name_taken" };
    }
    const id = crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const bannerSeed = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const week = questWeek(questDay(input.now));
    this.clans.set(id, {
      id,
      tribeId: profile.tribeId,
      name: input.name,
      bannerSeed,
      createdBy: input.userId,
      createdAt: input.now,
      memberCount: 1,
      activeMembers: 1,
      cachedAt: input.now,
    });
    this.clanMembers.set(input.userId, {
      playerId: input.userId,
      clanId: id,
      rank: "leader",
      warband: 1,
      joinedAt: input.now,
      lastActiveAt: input.now,
      week,
      weekPoints: 0,
      totalPoints: 0,
      dayIndex: Math.floor(input.now / 86_400_000),
      dayPoints: 0,
    });
    this.clanWeekRow(id, week, input.now);
    return { outcome: "created", player: this.clanPlayerView(input.userId, input.now) };
  }

  async joinClan(input: JoinClanInput): Promise<JoinClanResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (!profile.tribeId) {
      return { outcome: "tribe_required" };
    }
    if (Date.parse(profile.createdAt) > input.now - CLAN.minAccountAgeDays * 86_400_000) {
      return { outcome: "account_too_new" };
    }
    if (this.clanMembers.has(input.userId)) {
      return { outcome: "already_in_clan" };
    }
    const leftAt = this.clanLeftAt.get(input.userId);
    if (leftAt !== undefined && leftAt + 24 * 3_600_000 > input.now) {
      return {
        outcome: "leave_cooldown",
        retryAt: new Date(leftAt + 24 * 3_600_000).toISOString(),
      };
    }
    const clan = this.clans.get(input.clanId);
    if (!clan) {
      return { outcome: "clan_not_found" };
    }
    if (clan.tribeId !== profile.tribeId) {
      return { outcome: "wrong_tribe" };
    }
    if (clan.memberCount >= CLAN.maxMembers) {
      return { outcome: "clan_full" };
    }
    const members = this.clanMembersOf(clan.id);
    const maxWarband = members.reduce((max, m) => Math.max(max, m.warband), 0);
    let warband = maxWarband + 1;
    for (let n = 1; n <= maxWarband + 1; n++) {
      if (members.filter((m) => m.warband === n).length < CLAN.warbandSize) {
        warband = n;
        break;
      }
    }
    const existing = members.filter((m) => m.warband === warband).length;
    const week = questWeek(questDay(input.now));
    this.clanMembers.set(input.userId, {
      playerId: input.userId,
      clanId: clan.id,
      rank: existing === 0 ? "captain" : "member",
      warband,
      joinedAt: input.now,
      lastActiveAt: input.now,
      week,
      weekPoints: 0,
      totalPoints: 0,
      dayIndex: Math.floor(input.now / 86_400_000),
      dayPoints: 0,
    });
    clan.memberCount += 1;
    clan.activeMembers = Math.min(CLAN.maxMembers, clan.activeMembers + 1);
    clan.cachedAt = input.now;
    this.clanWeekRow(clan.id, week, input.now);
    return { outcome: "joined", player: this.clanPlayerView(input.userId, input.now) };
  }

  async leaveClan(input: LeaveClanInput): Promise<LeaveClanResult> {
    if (!this.profiles.has(input.userId)) {
      return { outcome: "profile_missing" };
    }
    const member = this.clanMembers.get(input.userId);
    if (!member) {
      return { outcome: "not_in_clan" };
    }
    const clan = this.clans.get(member.clanId);
    this.clanLeftAt.set(input.userId, input.now);
    this.clanMembers.delete(input.userId);
    let successorId: string | null = null;
    if (member.rank === "leader") {
      const successor = this.clanSuccessor(member.clanId, input.userId, input.now);
      if (successor) {
        successor.rank = "leader";
        successorId = successor.playerId;
      }
    }
    const remaining = this.clanMembersOf(member.clanId);
    if (!clan || remaining.length === 0) {
      if (clan) {
        this.clans.delete(clan.id);
        for (const key of [...this.clanWeeks.keys()]) {
          if (key.startsWith(`${clan.id}:`)) this.clanWeeks.delete(key);
        }
        for (const key of [...this.clanWarbandWeeks.keys()]) {
          if (key.startsWith(`${clan.id}:`)) this.clanWarbandWeeks.delete(key);
        }
        for (const landmark of this.landmarks) {
          if (landmark.clanId === clan.id) landmark.clanId = null;
        }
      }
      return {
        outcome: "left",
        disbanded: true,
        clanId: member.clanId,
        successorId: null,
        cooldownUntil: new Date(input.now + 24 * 3_600_000).toISOString(),
      };
    }
    clan.memberCount = Math.max(1, clan.memberCount - 1);
    clan.activeMembers = Math.max(0, clan.activeMembers - 1);
    return {
      outcome: "left",
      disbanded: false,
      clanId: clan.id,
      successorId,
      cooldownUntil: new Date(input.now + 24 * 3_600_000).toISOString(),
    };
  }

  async manageClanMember(input: ManageClanInput): Promise<ManageClanResult> {
    const actor = this.clanMembers.get(input.userId);
    if (!actor) {
      return { outcome: "not_in_clan" };
    }
    const target = this.clanMembers.get(input.targetId);
    if (!target || target.clanId !== actor.clanId) {
      return { outcome: "member_not_found" };
    }
    if (input.rank === null && input.warband === null) {
      return { outcome: "bad_request" };
    }
    if (input.rank !== null) {
      if (actor.rank !== "leader") return { outcome: "forbidden" };
      if (!(CLAN_RANKS as readonly string[]).includes(input.rank)) {
        return { outcome: "invalid_rank" };
      }
      if (target.rank === "leader") return { outcome: "leader_locked" };
    }
    if (input.warband !== null) {
      if (actor.rank !== "leader" && actor.rank !== "officer") return { outcome: "forbidden" };
      if (target.rank === "leader" && actor.rank !== "leader") return { outcome: "forbidden" };
      if (input.warband < 1 || input.warband > 1000) return { outcome: "bad_request" };
      if (
        input.warband !== target.warband &&
        this.clanMembersOf(actor.clanId).filter((m) => m.warband === input.warband).length >=
          CLAN.warbandSize
      ) {
        return { outcome: "warband_full" };
      }
    }
    const clan = this.clans.get(actor.clanId);
    const warband = input.warband ?? target.warband;
    let rank = (input.rank ?? target.rank) as ClanRankRecord;
    if (input.rank === "officer") {
      const cap = Math.max(1, Math.floor((clan?.memberCount ?? 1) / 50));
      const count = this.clanMembersOf(actor.clanId).filter(
        (m) => m.rank === "officer" && m.playerId !== target.playerId,
      ).length;
      if (count >= cap) return { outcome: "officer_cap" };
    }
    if (input.rank === "captain") {
      const taken = this.clanMembersOf(actor.clanId).some(
        (m) => m.warband === warband && m.rank === "captain" && m.playerId !== target.playerId,
      );
      if (taken) return { outcome: "captain_taken" };
    }
    if (
      input.warband !== null &&
      input.warband !== target.warband &&
      target.rank === "captain" &&
      this.clanMembersOf(actor.clanId).some(
        (m) => m.warband === warband && m.rank === "captain" && m.playerId !== target.playerId,
      )
    ) {
      rank = "member";
    }
    target.rank = rank;
    target.warband = warband;
    return { outcome: "updated", playerId: target.playerId, rank, warband };
  }

  async noteClanActivity(input: NoteClanInput): Promise<NoteClanResult> {
    if (!["cleanse", "heart", "catch", "scout", "guard", "tend", "yield"].includes(input.kind)) {
      return { outcome: "invalid_kind" };
    }
    const member = this.clanMembers.get(input.userId);
    if (!member) {
      return { outcome: "no_clan" };
    }
    if (member.lastActiveAt < input.now - 3_600_000) {
      member.lastActiveAt = input.now;
    }
    if (member.joinedAt > input.now - 24 * 3_600_000) {
      return { outcome: "too_new" };
    }
    const week = questWeek(questDay(input.now));
    const def = clanWeeklyGoal(week);
    const warbandDef = clanWarbandGoal(week, member.warband);
    const clanMatch = input.kind === def.kind;
    const warbandMatch = input.kind === warbandDef.kind;
    if (!clanMatch && !warbandMatch) {
      return { outcome: "not_goal", goalKind: def.kind };
    }
    const day = Math.floor(input.now / 86_400_000);
    let dayPoints = member.dayIndex === day ? member.dayPoints : 0;
    let weekPoints = member.week === week ? member.weekPoints : 0;
    if (dayPoints >= CLAN.dailyContributionCap) {
      return { outcome: "daily_cap", dayPoints };
    }
    const amount = Math.max(
      1,
      Math.min(100, Math.floor(input.amount), CLAN.dailyContributionCap - dayPoints),
    );
    dayPoints += amount;
    weekPoints += amount;
    member.week = week;
    member.weekPoints = weekPoints;
    member.totalPoints += amount;
    member.dayIndex = day;
    member.dayPoints = dayPoints;
    member.lastActiveAt = input.now;
    let progress = 0;
    let target = 0;
    if (clanMatch) {
      const row = this.clanWeekRow(member.clanId, week, input.now);
      row.progress += amount;
      progress = row.progress;
      target = row.target;
    }
    if (warbandMatch) {
      const wb = this.clanWarbandWeekRow(member.clanId, member.warband, week, input.now);
      wb.target = clanGoalTarget(
        warbandDef.baseTarget,
        this.clanWarbandActive(member.clanId, member.warband, input.now),
      );
      wb.progress += amount;
    }
    return {
      outcome: "counted",
      amount,
      progress,
      target,
      dayPoints,
    };
  }

  async claimClanGoal(input: ClanGoalClaimInput): Promise<ClanGoalClaimResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) return { outcome: "profile_missing" };
    const member = this.clanMembers.get(input.userId);
    if (!member) return { outcome: "not_in_clan" };
    if (!Number.isSafeInteger(input.tier) || input.tier < 1 || input.tier > 3) {
      return { outcome: "invalid_tier" };
    }
    const week = questWeek(questDay(input.now));
    if (input.week !== week) return { outcome: "wrong_week", week };
    if (member.joinedAt > input.now - 24 * 3_600_000) return { outcome: "too_new" };
    const row = this.clanWeekRow(member.clanId, week, input.now);
    const tierDef = CLAN.goalTiers.find((t) => t.tier === input.tier);
    const threshold = clanGoalThreshold(row.target, tierDef?.sharePct ?? 100);
    if (row.progress < threshold) {
      return { outcome: "incomplete", tier: input.tier, progress: row.progress, threshold };
    }
    const shells = tierDef?.shells ?? 0;
    const material = clanGoalMaterial(week);
    const materialCount = tierDef?.material ?? 0;
    const eggSpecies = input.tier === 3 ? clanGoalEggSpecies(week) : null;
    const existing = this.clanClaims.some(
      (c) =>
        c.clanId === member.clanId &&
        c.playerId === input.userId &&
        c.week === week &&
        c.tier === input.tier,
    );
    if (existing) {
      return {
        outcome: "already_claimed",
        tier: input.tier,
        shells,
        material,
        materialCount,
        eggSpecies,
        totalShells: profile.shells ?? 0,
      };
    }
    this.clanClaims.push({
      clanId: member.clanId,
      playerId: input.userId,
      week,
      tier: input.tier,
      claimedAt: input.now,
    });
    profile.shells = (profile.shells ?? 0) + shells;
    if (materialCount > 0) {
      profile.materials = {
        ...(profile.materials ?? {}),
        [material]: Math.min(1000, (profile.materials?.[material] ?? 0) + materialCount),
      };
    }
    if (eggSpecies) {
      this.addEgg(input.userId, eggSpecies, `clan:goal:${week}:${member.clanId}`, input.now);
    }
    return {
      outcome: "claimed",
      tier: input.tier,
      shells,
      material,
      materialCount,
      eggSpecies,
      totalShells: profile.shells,
    };
  }

  async claimClanWarbandGoal(input: ClanWarbandClaimInput): Promise<ClanWarbandClaimResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) return { outcome: "profile_missing" };
    const member = this.clanMembers.get(input.userId);
    if (!member) return { outcome: "not_in_clan" };
    const week = questWeek(questDay(input.now));
    if (input.week !== week) return { outcome: "wrong_week", week };
    if (member.joinedAt > input.now - 24 * 3_600_000) return { outcome: "too_new" };
    const row = this.clanWarbandWeekRow(member.clanId, member.warband, week, input.now);
    const def = clanWarbandGoal(week, member.warband);
    row.target = clanGoalTarget(
      def.baseTarget,
      this.clanWarbandActive(member.clanId, member.warband, input.now),
    );
    if (row.progress < row.target) {
      return {
        outcome: "incomplete",
        warband: member.warband,
        progress: row.progress,
        target: row.target,
      };
    }
    const reward = CLAN.warbandReward;
    const material = clanGoalMaterial(week);
    const existing = this.clanWarbandClaims.some(
      (c) =>
        c.clanId === member.clanId &&
        c.warband === member.warband &&
        c.playerId === input.userId &&
        c.week === week,
    );
    if (existing) {
      return {
        outcome: "already_claimed",
        warband: member.warband,
        shells: reward.shells,
        material,
        materialCount: reward.material,
        totalShells: profile.shells ?? 0,
      };
    }
    this.clanWarbandClaims.push({
      clanId: member.clanId,
      warband: member.warband,
      playerId: input.userId,
      week,
      claimedAt: input.now,
    });
    profile.shells = (profile.shells ?? 0) + reward.shells;
    profile.materials = {
      ...(profile.materials ?? {}),
      [material]: Math.min(1000, (profile.materials?.[material] ?? 0) + reward.material),
    };
    return {
      outcome: "claimed",
      warband: member.warband,
      shells: reward.shells,
      material,
      materialCount: reward.material,
      totalShells: profile.shells,
    };
  }

  async clanSummary(input: ClanSummaryInput): Promise<ClanSummaryResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) return { outcome: "profile_missing" };
    const clan = this.clans.get(input.clanId);
    if (!clan || !profile.tribeId || clan.tribeId !== profile.tribeId) {
      return { outcome: "clan_not_found" };
    }
    const viewer = this.clanMembers.get(input.userId);
    if (viewer && viewer.clanId === clan.id) {
      this.clanTouch(input.userId, input.now);
    }
    const week = questWeek(questDay(input.now));
    const bracket = clanSizeBracket(clan.memberCount).id as ClanBracketId;
    const peers = [...this.clans.values()]
      .filter((c) => c.tribeId === clan.tribeId && clanSizeBracket(c.memberCount).id === bracket)
      .map((c) => {
        const row = this.clanWeekRow(c.id, week, input.now);
        return {
          id: c.id,
          createdAt: c.createdAt,
          progress: row.progress,
          rateBp: Math.floor((row.progress * 10000) / Math.max(1, c.activeMembers)),
        };
      })
      .sort(
        (a, b) =>
          b.rateBp - a.rateBp ||
          b.progress - a.progress ||
          a.createdAt - b.createdAt ||
          a.id.localeCompare(b.id),
      );
    const myRank = peers.findIndex((p) => p.id === clan.id);
    const myRow = this.clanWeekRow(clan.id, week, input.now);
    const contributors = this.clanMembersOf(clan.id)
      .map((m) => ({
        playerId: m.playerId,
        displayName: this.profiles.get(m.playerId)?.displayName ?? "Trainer",
        rank: m.rank,
        warband: m.warband,
        weekPoints: m.week === week ? m.weekPoints : 0,
        isMe: m.playerId === input.userId,
        totalPoints: m.totalPoints,
        joinedAt: m.joinedAt,
      }))
      .sort(
        (a, b) =>
          b.weekPoints - a.weekPoints ||
          b.totalPoints - a.totalPoints ||
          a.joinedAt - b.joinedAt ||
          a.playerId.localeCompare(b.playerId),
      )
      .slice(0, CLAN.topContributors)
      .map(({ totalPoints: _t, joinedAt: _j, ...rest }) => rest);
    const namedRegions = this.landmarks
      .filter((l) => l.clanId === clan.id)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id)
      .slice(0, CLAN.namedRegions)
      .map((l) => ({
        name: l.name,
        cell: l.cell,
        biome: l.biome,
        heartId: l.heartId,
        week: l.week,
        createdAt: l.createdAt,
      }));
    return {
      outcome: "ok",
      summary: {
        clan: {
          id: clan.id,
          tribeId: clan.tribeId,
          name: clan.name,
          bannerSeed: clan.bannerSeed,
          createdAt: new Date(clan.createdAt).toISOString(),
          memberCount: clan.memberCount,
          activeMembers: clan.activeMembers,
        },
        rank: {
          bracket,
          rank: myRank >= 0 ? myRank + 1 : 1,
          rateBp: Math.floor((myRow.progress * 10000) / Math.max(1, clan.activeMembers)),
          progress: myRow.progress,
        },
        goal: {
          week,
          kind: clanWeeklyGoal(week).kind,
          progress: myRow.progress,
          target: myRow.target,
          tiersClaimed: this.clanClaims
            .filter((c) => c.clanId === clan.id && c.playerId === input.userId && c.week === week)
            .map((c) => c.tier)
            .sort((a, b) => a - b),
        },
        contributors,
        namedRegions,
        me:
          viewer && viewer.clanId === clan.id
            ? {
                rank: viewer.rank,
                warband: viewer.warband,
                joinedAt: new Date(viewer.joinedAt).toISOString(),
                weekPoints: viewer.week === week ? viewer.weekPoints : 0,
              }
            : null,
      },
    };
  }

  async clanRoster(input: ClanRosterInput): Promise<ClanRosterResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) return { outcome: "profile_missing" };
    const clan = this.clans.get(input.clanId);
    if (!clan || !profile.tribeId || clan.tribeId !== profile.tribeId) {
      return { outcome: "clan_not_found" };
    }
    const viewer = this.clanMembers.get(input.userId);
    if (!viewer || viewer.clanId !== clan.id) return { outcome: "not_member" };
    this.clanTouch(input.userId, input.now);
    const week = questWeek(questDay(input.now));
    const q = input.query.trim().toLowerCase().slice(0, 80);
    const rankOrder: Record<ClanRankRecord, number> = {
      leader: 0,
      officer: 1,
      captain: 2,
      member: 3,
    };
    const filtered = this.clanMembersOf(clan.id)
      .map((m) => ({
        m,
        displayName: this.profiles.get(m.playerId)?.displayName ?? "Trainer",
        weekPoints: m.week === week ? m.weekPoints : 0,
      }))
      .filter(({ displayName }) => q === "" || displayName.toLowerCase().includes(q))
      .sort(
        (a, b) =>
          rankOrder[a.m.rank] - rankOrder[b.m.rank] ||
          b.weekPoints - a.weekPoints ||
          a.m.joinedAt - b.m.joinedAt ||
          a.m.playerId.localeCompare(b.m.playerId),
      );
    const page = Math.max(1, Math.min(CLAN.rosterMaxPage, Math.floor(input.page)));
    return {
      outcome: "ok",
      page,
      pageSize: CLAN.rosterPageSize,
      total: filtered.length,
      members: filtered
        .slice((page - 1) * CLAN.rosterPageSize, page * CLAN.rosterPageSize)
        .map(({ m, displayName, weekPoints }) => ({
          playerId: m.playerId,
          displayName,
          rank: m.rank,
          warband: m.warband,
          joinedAt: new Date(m.joinedAt).toISOString(),
          weekPoints,
          active: m.lastActiveAt >= input.now - CLAN.activeWindowDays * 86_400_000,
        })),
    };
  }

  async clanList(input: ClanListInput): Promise<ClanListResult> {
    const profile = this.profiles.get(input.userId);
    if (!profile) return { outcome: "profile_missing" };
    if (!profile.tribeId) return { outcome: "tribe_required" };
    const week = questWeek(questDay(input.now));
    const base = [...this.clans.values()]
      .filter((c) => c.tribeId === profile.tribeId)
      .map((c) => {
        const row = this.clanWeekRow(c.id, week, input.now);
        return {
          c,
          progress: row.progress,
          target: row.target,
          bracket: clanSizeBracket(c.memberCount).id as ClanBracketId,
          rateBp: Math.floor((row.progress * 10000) / Math.max(1, c.activeMembers)),
        };
      });
    const ranked = new Map<string, number>();
    for (const bracket of ["small", "medium", "large", "huge"] as const) {
      base
        .filter((b) => b.bracket === bracket)
        .sort(
          (a, b) =>
            b.rateBp - a.rateBp ||
            b.progress - a.progress ||
            a.c.createdAt - b.c.createdAt ||
            a.c.id.localeCompare(b.c.id),
        )
        .forEach((b, i) => {
          ranked.set(b.c.id, i + 1);
        });
    }
    const q = input.query.trim().toLowerCase().slice(0, 80);
    const bracketOrder = { small: 1, medium: 2, large: 3, huge: 4 };
    const filtered = base
      .filter((b) => q === "" || b.c.name.toLowerCase().includes(q))
      .sort(
        (a, b) =>
          bracketOrder[a.bracket] - bracketOrder[b.bracket] ||
          (ranked.get(a.c.id) ?? 1) - (ranked.get(b.c.id) ?? 1) ||
          a.c.id.localeCompare(b.c.id),
      );
    const page = Math.max(1, Math.min(CLAN.listMaxPage, Math.floor(input.page)));
    const clans: ClanListEntryRecord[] = filtered
      .slice((page - 1) * CLAN.listPageSize, page * CLAN.listPageSize)
      .map(({ c, progress, target, bracket, rateBp }) => ({
        id: c.id,
        tribeId: c.tribeId,
        name: c.name,
        bannerSeed: c.bannerSeed,
        createdAt: new Date(c.createdAt).toISOString(),
        memberCount: c.memberCount,
        activeMembers: c.activeMembers,
        bracket,
        rank: ranked.get(c.id) ?? 1,
        rateBp,
        goal: {
          week,
          kind: clanWeeklyGoal(week).kind,
          progress,
          target,
          tiersClaimed: [],
        },
      }));
    return {
      outcome: "ok",
      page,
      pageSize: CLAN.listPageSize,
      total: filtered.length,
      clans,
    };
  }

  async listLandmarks(): Promise<LandmarkRecord[]> {
    return this.landmarks
      .slice()
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id)
      .slice(0, CLAN.maxLandmarks)
      .map(({ id: _id, ...rest }) => rest);
  }

  clanTick(now: number): void {
    const week = questWeek(questDay(now));
    for (const clan of [...this.clans.values()]) {
      const members = this.clanMembersOf(clan.id);
      if (members.length === 0) {
        this.clans.delete(clan.id);
        continue;
      }
      clan.memberCount = members.length;
      clan.activeMembers = members.filter(
        (m) => m.lastActiveAt >= now - CLAN.activeWindowDays * 86_400_000,
      ).length;
      clan.cachedAt = now;
      for (const member of members) {
        if (member.week !== week) {
          member.week = week;
          member.weekPoints = 0;
        }
      }
      const def = clanWeeklyGoal(week);
      const row = this.clanWeekRow(clan.id, week, now);
      row.target = clanGoalTarget(def.baseTarget, Math.max(1, clan.activeMembers));
      const leader = members.find((m) => m.rank === "leader");
      if (leader && leader.lastActiveAt < now - CLAN.leaderInactiveDays * 86_400_000) {
        const successor = this.clanSuccessor(clan.id, leader.playerId, now);
        if (successor) {
          leader.rank = "member";
          successor.rank = "leader";
        }
      }
    }
  }

  private clanCreditForHeart(heartId: number): BlightClanCredit[] {
    const byClan = new Map<string, { damage: number; players: Set<string> }>();
    for (const [key, hc] of this.heartContributions) {
      if (!key.startsWith(`${heartId}:`) || !hc.clanId) continue;
      const playerId = key.slice(key.indexOf(":") + 1);
      const entry = byClan.get(hc.clanId) ?? { damage: 0, players: new Set<string>() };
      entry.damage += hc.damage;
      entry.players.add(playerId);
      byClan.set(hc.clanId, entry);
    }
    const rows: BlightClanCredit[] = [];
    for (const [clanId, entry] of byClan) {
      const clan = this.clans.get(clanId);
      if (!clan) continue;
      rows.push({
        clanId,
        clanName: clan.name,
        damage: entry.damage,
        contributors: entry.players.size,
        activeMembers: clan.activeMembers,
        memberCount: clan.memberCount,
        bracket: clanSizeBracket(clan.memberCount).id,
        bracketRank: 0,
        rank: 0,
        rateBp: Math.floor((entry.damage * 10000) / Math.max(1, clan.activeMembers)),
      });
    }
    rows.sort(
      (a, b) =>
        b.rateBp - a.rateBp ||
        b.damage - a.damage ||
        a.clanName.localeCompare(b.clanName) ||
        a.clanId.localeCompare(b.clanId),
    );
    rows.forEach((row, i) => {
      row.rank = i + 1;
      row.bracketRank =
        rows
          .filter((other) => other.bracket === row.bracket)
          .findIndex((other) => other.clanId === row.clanId) + 1;
    });
    return rows;
  }

  private landmarkAtCell(cell: number): NamedRegion | null {
    const landmark = this.landmarks.find((l) => l.cell === cell);
    if (!landmark) return null;
    return {
      name: landmark.name,
      cell: landmark.cell,
      biome: landmark.biome as BiomeId,
      clanId: landmark.clanId,
      clanName: landmark.clanName,
      heartId: landmark.heartId,
      week: landmark.week,
      createdAt: landmark.createdAt,
    };
  }

  async decayDens(now: number): Promise<DecayResult> {
    const expiredGuards = this.expireGuards(now, null, null);
    let densCleared = 0;
    let densPruned = 0;
    const densUpdated = this.dens.size;
    for (const den of [...this.dens.values()]) {
      const strength = this.effectiveStrength(den.domain, now);
      if (strength <= 0) {
        if (den.ownerTribe !== null) {
          densCleared += 1;
        }
        den.ownerTribe = null;
        den.strength = 0;
        this.mapHeldSince.delete(den.domain);
      } else {
        den.strength = strength;
      }
      den.updatedAt = new Date(now).toISOString();
      // Mirrors 0005 decay_dens: wild dens hold no state once unowned and unguarded.
      if (
        den.domain.startsWith("wilds:") &&
        den.ownerTribe === null &&
        !this.hasGuards(den.domain)
      ) {
        this.dens.delete(den.domain);
        this.mapPositioned.delete(den.domain);
        this.mapHeldSince.delete(den.domain);
        densPruned += 1;
      }
    }
    this.recomputeMemoryMap(now);
    return { expiredGuards, densUpdated, densCleared, densPruned };
  }
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlEncodeText(text: string): string {
  return base64UrlEncode(new TextEncoder().encode(text));
}
