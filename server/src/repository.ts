import type {
  ActivityEventKind,
  ActivityEventRecord,
  BattleSide,
  BiomeControlState,
  BiomeId,
  ChronicleKind,
  CreatureGenome,
  CreatureProgressFields,
  CreatureSpeciesId,
  CreatureStatus,
  DenTier,
  MapCloseTile,
  MapCuratedOwnersFile,
  MapVillagePage,
  MapWorldFile,
  Orders,
  ProgressAward,
  ProgressUpdate,
  SeasonState,
  StatBlock,
  StoredBattleInput,
  StoredBattleInputV2,
  TrailRecord,
  TrainingPoints,
  TrainRefusal,
  TribeId,
  VillageFavour,
  WorldEventRecord,
  WorldPulse,
} from "@wildweb/shared";
import type { BlightRepository } from "./blight";
import type { BondRepository } from "./bond";
import type { BustleRepository } from "./bustle";
import type { ClanRepository } from "./clans";
import type { CraftRepository } from "./crafting";
import type { EvolutionRepository } from "./evolution";
import type { HeartStrikeRepository } from "./heart-strike";
import type { MaterialsRepository } from "./materials";
import type { QuestRepository } from "./quests";
import type { TendRepository } from "./tend";
import type { TrailRepository } from "./trail";
import type { VillageRepository } from "./villages";

export interface ProfileRecord {
  id: string;
  displayName: string;
  tribeId: TribeId | null;
  tribePickedAt: string | null;
  energy: number;
  energyUpdatedAt: string;
  hatchedAt: string | null;
  createdAt: string;
  smallestTribeBonus: boolean;
  /** Soft currency from quests (ADR-0100); absent before migration 0017. */
  shells?: number;
  /** Season Renown this season (ADR-0161); absent before migration 0053. */
  renown?: number;
  /** Lifetime prestige stars from season rewards (ADR-0161). */
  prestige?: number;
  /** Material counts by id (ADR-0155, migration 0050); absent before 0050. */
  materials?: Record<string, number>;
  /** Cosmetic title slug bought at the Trader (ADR-0151); null or absent means none. */
  title?: string | null;
  /** Reusable technique scrolls owned by the player (ADR-0195, migration 0068). */
  scrolls?: string[];
  /** Tutorial progress (onboarding O4, ADR-0128); absent before migration 0061. */
  trail?: TrailRecord;
  /**
   * The account's first wild catch (ADR-0127, migration 0060); null while the
   * guaranteed first wild creature is still owed, absent before 0060.
   */
  firstCatchAt?: string | null;
}

export interface CreatureRecord {
  id: string;
  ownerId: string;
  speciesId: CreatureSpeciesId;
  stats: StatBlock;
  care: number;
  careDay: string | null;
  status: CreatureStatus;
  koUntil: string | null;
  createdAt: string;
  /**
   * Procedural genome (ADR-0033/0038): set on wild catches since migration
   * 0012, validated with the shared validator on read; null or absent for
   * founder creatures, which keep their hand-made look.
   */
  genome?: CreatureGenome | null;
  /** Tends used on the current KO (ADR-0036); absent before migration 0010. */
  koTends?: number;
  lastTendedAt?: string | null;
  /**
   * Creature depth D2 (ADR-0040, migration 0014): genes as 7 hex digits,
   * temperament id, lifetime XP (level is derived), assigned and unspent
   * training points. Absent before 0014; stats are computed on read in shared/.
   */
  genes?: string;
  temperament?: string;
  xp?: number;
  tp?: TrainingPoints;
  tpUnspent?: number;
  /** When the creature last bred (ADR-0103); absent before migration 0019. */
  bredAt?: string | null;
  /** Blight purification (ADR-0108): blighted until cleansed; care days 0..7. */
  blighted?: boolean;
  cleansed?: boolean;
  blightCareDays?: number;
  /** Equipped technique ids (ADR-0113, migration 0024); effective loadout on read. */
  loadout?: string[];
  /** Held item id from data/items.json (ADR-0116, migration 0025); null or absent means none. */
  heldItem?: string | null;
  /** Saved orders (ADR-0117, migration 0026); empty rules falls back to suggested orders. */
  orders?: Orders;
  /** True for the player's starter creature (never released, ADR-0167). */
  isStarter?: boolean;
  /** Technique ids taught by scrolls (ADR-0195, migration 0068); learnset and part moves derive on read. */
  knownTechniques?: string[];
  /** Bond 0-100 (ADR-0175, migration 0058); absent before 0058. */
  bond?: number;
  /** Highest bond tier reached 0-4; bond never decays below its floor (ADR-0175). */
  bondTier?: number;
  /** Player-given name, unlocks at bond 30 (ADR-0175); null or absent means none. */
  nickname?: string | null;
  /** Evolution (ADR-0176): 0 base form, 1 evolved; absent before 0139. */
  stage?: number;
  /** The branch key the creature evolved down, e.g. `weather:storm` (ADR-0176). */
  evolution?: string | null;
  /** The prior form kept on record when it evolved (ADR-0176). */
  evolvedFrom?: Record<string, unknown> | null;
  evolvedAt?: string | null;
}

export type PickTribeResult =
  | { outcome: "picked"; profile: ProfileRecord }
  | { outcome: "already_picked" }
  | { outcome: "profile_missing" }
  | { outcome: "invalid_tribe" };

export type HatchResult =
  | { outcome: "hatched"; creature: CreatureRecord }
  | { outcome: "already_hatched" }
  | { outcome: "profile_missing" };

export type TribeCounts = Record<TribeId, number>;

export interface DenRecord {
  domain: string;
  biome: BiomeId;
  ownerTribe: TribeId | null;
  strength: number;
  updatedAt: string;
  /** When the den last changed hands through a challenge (ADR-0031). */
  flippedAt?: string | null;
  /** How many times the den has been taken by a challenge (ADR-0155). */
  flipCount?: number;
  /** This week's tribe favour at the village (ADR-0546), when read with the den. */
  favour?: VillageFavour | null;
}

// Eggs (ADR-0102).

/** One unhatched egg as GET /me lists it. */
export interface EggRecord {
  id: string;
  speciesId: CreatureSpeciesId;
  /** ISO time the egg can hatch (found_at + 24 h). */
  hatchAt: string;
  /** True when the egg carries a genome or training (a bred egg, ADR-0103). */
  bred: boolean;
}

export interface HatchEggInput {
  userId: string;
  eggId: string;
  now: number;
  /** The shared ENCOUNTER.rosterCap, the same cap attempt_catch enforces. */
  rosterCap: number;
}

export type HatchEggResult =
  | { outcome: "hatched"; creature: CreatureRecord }
  | { outcome: "not_ready"; hatchAt: string | null }
  | { outcome: "egg_not_found" | "already_hatched" | "roster_full" | "profile_missing" };

// Breeding (ADR-0103).

export interface BreedEggRecord {
  id: string;
  speciesId: CreatureSpeciesId;
  hatchAt: string;
}

export interface BreedCreaturesInput {
  userId: string;
  parentA: string;
  parentB: string;
  requestId: string;
  genome: CreatureGenome;
  /** Encoded genes (7 hex digits) and temperament of the child (inheritTraining). */
  training: { genes: string; temperament: string };
  now: number;
  dailyCap: number;
  cooldownHours: number;
}

export type BreedCreaturesResult =
  | { outcome: "bred" | "already_bred"; egg: BreedEggRecord }
  | { outcome: "parent_cooldown"; retryAt: string }
  | {
      outcome:
        | "profile_missing"
        | "invalid"
        | "same_parent"
        | "creature_not_found"
        | "parent_ko"
        | "daily_cap";
    };

export interface DenGuardRecord {
  denDomain: string;
  creatureId: string;
  playerId: string;
  speciesId: CreatureSpeciesId;
  guardStat: number;
  postedAt: string;
}

export interface DenSnapshotEntry {
  domain: string;
  ownerTribe: TribeId;
  /** Effective-strength tier 0-3 at the snapshot time (ADR-0104). */
  tier: DenTier;
  /** The den's fixed biome (ADR-0135), used to place stable wild keys on the map. */
  biome: BiomeId;
}

export interface DenSnapshotResult {
  dens: DenSnapshotEntry[];
  /** All live owned dens, including those left out by the explicit cap (ADR-0121). */
  total: number;
  limit: number;
  capped: boolean;
}

export type ScoutDenResult =
  | {
      outcome: "scouted";
      den: DenRecord;
      guards: DenGuardRecord[];
      egg: { speciesId: CreatureSpeciesId } | null;
      energy: number;
      energyUpdatedAt: string;
      /** This week's favour at the village after the +1 Scout credit (ADR-0546). */
      favour: VillageFavour | null;
    }
  | { outcome: "insufficient_energy"; energy: number; energyUpdatedAt: string }
  | { outcome: "profile_missing" };

export type GuardDenResult =
  | {
      outcome: "guarded" | "refreshed";
      den: DenRecord;
      guard: DenGuardRecord;
      energy: number;
      energyUpdatedAt: string;
    }
  | { outcome: "insufficient_energy"; energy: number; energyUpdatedAt: string }
  /** ADR-0036: another tribe holds this den; it must be challenged, not guarded. */
  | { outcome: "enemy_den"; ownerTribe: TribeId }
  | {
      outcome:
        | "profile_missing"
        | "tribe_required"
        | "creature_not_found"
        | "creature_ko"
        | "creature_posted"
        | "post_cap";
    };

export interface DecayResult {
  expiredGuards: number;
  densUpdated: number;
  densCleared: number;
  /** Wild dens with no owner and no guards, deleted so the table only holds live dens (ADR-0027). */
  densPruned: number;
}

export interface ScoutDenInput {
  userId: string;
  domain: string;
  biome: BiomeId;
  cost: number;
  now: number;
  eggSpeciesId: CreatureSpeciesId | null;
}

export interface GuardDenInput {
  userId: string;
  creatureId: string;
  domain: string;
  biome: BiomeId;
  cost: number;
  now: number;
}

export interface GuardedDenRecord {
  domain: string;
  biome: BiomeId;
  ownerTribe: TribeId;
  tier: DenTier;
}

export interface MapUnpositionedDen {
  domain: string;
  biome: BiomeId;
}

export interface MapBackfillRow {
  domain: string;
  cell: number;
  mapBits: number;
}

export interface MapRepository {
  mapWorld(): Promise<MapWorldFile>;
  mapCloseTile(tx: number, ty: number): Promise<MapCloseTile | null>;
  mapVillage(cell: number, ward: number): Promise<MapVillagePage | null>;
  mapCuratedOwners(now: number): Promise<MapCuratedOwnersFile>;
  /** Dens whose cell has not been positioned yet (cron backfill, batches of 1,000). */
  listUnpositionedDens(limit: number): Promise<MapUnpositionedDen[]>;
  mapBackfill(
    rows: readonly MapBackfillRow[],
    now: number,
  ): Promise<{ updated: number; cells: number }>;
  mapReconcile(now: number): Promise<{ cells: number }>;
  /** Dens the player currently guards (GET /me personal promotion, ADR-0132). */
  listGuardedDens(userId: string, now: number): Promise<GuardedDenRecord[]>;
}

/** Weekly biome control (ADR-0160, migration 0052). */
export interface TribeControlRepository {
  /** Current week's control and tribal standings (biome_control_state). */
  biomeControl(now: number): Promise<BiomeControlState>;
}

/** Seasons v1 (ADR-0161, migration 0053). */
export interface SeasonRepository {
  /** Archives finished seasons and opens the next with the land-rush reset. */
  seasonApplyTick(now: number): Promise<{ season: number; started: boolean; archived: number[] }>;
  /** Adds Renown for one action, capped per UTC day; returns what was added. */
  seasonAddRenown(userId: string, amount: number, now: number): Promise<number>;
  /** Public season clock, territory scores, top 10 and archive. */
  seasonState(now: number): Promise<SeasonState>;
  /** Titles the player earned in past seasons, newest first (GET /me). */
  listTitles(userId: string): Promise<string[]>;
}

/** Real-world event storage (E1, ADR-0122, migration 0043). */
export interface WorldEventsRepository {
  /** Replaces one source's event rows atomically; returns how many rows were written. */
  worldEventsReplaceSource(
    source: string,
    events: readonly WorldEventRecord[],
    now: number,
  ): Promise<number>;
}

/** Living villages C12: tribe favour per village (ADR-0546, migration 0137). */
export interface VillageFavourRepository {
  /** This week's favour at the den, lazily reset when stored in an older week. */
  villageFavour(denKey: string, now: number): Promise<VillageFavour>;
}

export interface GameRepository
  extends EncounterRepository,
    ReleaseRepository,
    ChallengeRepository,
    ProgressRepository,
    WorldRepository,
    WorldEventsRepository,
    TendRepository,
    MaterialsRepository,
    VillageRepository,
    CraftRepository,
    BondRepository,
    EvolutionRepository,
    BlightRepository,
    QuestRepository,
    TrailRepository,
    ClanRepository,
    BustleRepository,
    MapRepository,
    InventoryRepository,
    TribeControlRepository,
    ActivityRepository,
    ChronicleRepository,
    TraderRepository,
    VillageFavourRepository,
    MarketRepository,
    SeasonRepository,
    TitleRepository,
    HeartStrikeRepository,
    EventPackageRepository {
  getProfile(userId: string): Promise<ProfileRecord | null>;
  listCreatures(userId: string): Promise<CreatureRecord[]>;
  createProfileIfMissing(userId: string, displayName: string): Promise<ProfileRecord>;
  pickTribe(userId: string, tribeId: TribeId): Promise<PickTribeResult>;
  getTribeCounts(): Promise<TribeCounts>;
  hatchStarter(
    userId: string,
    speciesId: CreatureSpeciesId,
    stats: StatBlock,
    care: number,
  ): Promise<HatchResult>;
  scoutDen(input: ScoutDenInput): Promise<ScoutDenResult>;
  guardDen(input: GuardDenInput): Promise<GuardDenResult>;
  /** Unhatched eggs in the order they were found (ADR-0102). */
  listEggs(userId: string): Promise<EggRecord[]>;
  hatchEgg(input: HatchEggInput): Promise<HatchEggResult>;
  /** One creature of the player's, or null when missing or not theirs. */
  getCreature(userId: string, creatureId: string): Promise<CreatureRecord | null>;
  breedCreatures(input: BreedCreaturesInput): Promise<BreedCreaturesResult>;
  listDenSnapshot(now: number): Promise<DenSnapshotResult>;
  /** Biome stored on a den row, or null for an unknown key (ADR-0135). */
  denBiome(domain: string): Promise<BiomeId | null>;
  decayDens(now: number): Promise<DecayResult>;
  /**
   * Hourly, before decayDens: moves the guard posts of every den that sits in a
   * Blighted cell of the current pulse back by half an hour, so guards fade 1.5x
   * faster there (ADR-0110). Returns the number of guard posts aged.
   */
  ageBlightedGuards(now: number): Promise<number>;
  /**
   * Counts one verified wild-site action for a player on a UTC day (YYYY-MM-DD)
   * and returns the day's count including it (ADR-0043). Only a number is kept:
   * no site, den key or time.
   */
  countWildAction(userId: string, day: string): Promise<number>;
  /**
   * Adds Shells to a player's balance (den held, ADR-0155) and answers the new
   * balance, or null when the profile is missing or the amount is not positive.
   */
  grantShells(userId: string, amount: number, now: number): Promise<number | null>;
}

// Release to the wild (cohesion audit #8, ADR-0167).

export interface ReleaseCreatureInput {
  userId: string;
  creatureId: string;
  /** The biome the player is in (resolved from the site they named). */
  biome: BiomeId;
  now: number;
  /** RELEASE.dailyCap from shared. */
  dailyCap: number;
  /** Shells the Worker computed (base + variant bonus). */
  shells: number;
  /** Abundance thousandths added to the species in the biome (RELEASE.abundanceGain). */
  gain: number;
}

export type ReleaseCreatureResult =
  | {
      outcome: "released";
      speciesId: CreatureSpeciesId;
      biome: BiomeId;
      shellsAwarded: number;
      shells: number;
      abundanceBefore: number | null;
      abundanceAfter: number | null;
    }
  | { outcome: "release_cap"; retryAt: string }
  | {
      outcome:
        | "profile_missing"
        | "creature_not_found"
        | "starter_protected"
        | "creature_posted"
        | "last_of_species"
        | "invalid";
    };

// Wild encounters (M3-3, ADR-0030).

export type RarityTierRecord = "common" | "uncommon" | "rare";

export interface AttemptCatchInput {
  userId: string;
  denKey: string;
  /** Start of the UTC hour slot the spawn belongs to, in ms. */
  slotStart: number;
  speciesId: CreatureSpeciesId;
  rarity: RarityTierRecord;
  /** The spawn's genome, recomputed and validated by the Worker (ADR-0038); never from the client. */
  genome: CreatureGenome | null;
  /** Decided by the Worker from its secret seed. */
  caught: boolean;
  stats: StatBlock;
  /** Genes, temperament and starting XP rolled from the wild genome seed (ADR-0040). */
  training?: { genes: string; temperament: string; xp: number } | null;
  /** True when the Worker's spawn was Blighted (ADR-0108); sets blighted_at on the catch. */
  blighted?: boolean;
  /**
   * The Worker's spawn is the player's guaranteed first wild creature (ADR-0127).
   * The database re-checks that it is still owed (`first_wild_claimed` if not)
   * and records a catch whatever `caught` says.
   */
  firstWild?: boolean;
  cost: number;
  now: number;
  dailyCap: number;
  rosterCap: number;
}

export type AttemptCatchResult =
  | {
      outcome: "caught" | "escaped";
      creature: CreatureRecord | null;
      energy: number;
      energyUpdatedAt: string;
    }
  | { outcome: "insufficient_energy"; energy: number; energyUpdatedAt: string }
  | {
      outcome:
        | "profile_missing"
        | "already_attempted"
        | "daily_cap"
        | "roster_full"
        | "first_wild_claimed";
    };

export interface DexRecord {
  speciesId: CreatureSpeciesId;
  timesSeen: number;
  timesCaught: number;
  firstSeenAt: string | null;
  firstCaughtAt: string | null;
  /** Creatures of this species the player owns now (starter included). */
  owned: number;
  /** Dex tier facts (ADR-0165): a variant caught or hatched, caught at night, weathers caught in, bred. */
  variant: boolean;
  night: boolean;
  weathers: string[];
  bred: boolean;
}

/** One real dex event for a species (ADR-0165); every flag only turns on. */
export interface NoteDexTierInput {
  userId: string;
  speciesId: CreatureSpeciesId;
  variant?: boolean;
  night?: boolean;
  /** Weather id the species was caught in. */
  weather?: string | null;
  bred?: boolean;
  now: number;
}

export interface EncounterRepository {
  attemptCatch(input: AttemptCatchInput): Promise<AttemptCatchResult>;
  /** Recorded dex rows merged with owned species; species never met are absent. */
  listDex(userId: string): Promise<DexRecord[]>;
  /** Records one dex tier event (catch, hatch, breed); worker-computed values only. */
  noteDexTier(input: NoteDexTierInput): Promise<void>;
}

/** Release to the wild (ADR-0167): the one explicit choice that removes a duplicate creature. */
export interface ReleaseRepository {
  releaseCreature(input: ReleaseCreatureInput): Promise<ReleaseCreatureResult>;
}

// Challenges (M4-1, ADR-0031).

export interface ChallengeAttacker {
  creatureId: string;
  speciesId: CreatureSpeciesId;
  /** The stored 4-stat row (pre-D2); new battles use the D2 bridge from `progress`. */
  stats: StatBlock;
  /** D2 fields (ADR-0040) the Worker turns into v1 battle stats via the shared bridge. */
  progress?: CreatureProgressFields;
  /** Its genome: parts unlock techniques, so the battle loadout knows them (ADR-0195). */
  genome?: CreatureGenome | null;
  /** Scroll-taught technique ids (ADR-0195). */
  knownTechniques?: string[];
  /** Equipped loadout ids (ADR-0118): v2 battles use loadoutFor, known-only, when absent. */
  loadout?: string[];
  /** Held item id (ADR-0118); null/absent means none. */
  heldItem?: string | null;
  /** Saved orders (ADR-0118); effectiveOrders falls back to the suggested preset. */
  orders?: Orders;
  /** Bond 0-100 (ADR-0175); unlocks the extra order slot at 60. Absent before 0058. */
  bond?: number;
}

export interface ChallengeDefender extends ChallengeAttacker {
  playerId: string;
  postedAt: string;
  /** The guard owner's account creation time (newcomer protection, ADR-0118). */
  ownerCreatedAt?: string;
}

export interface BattleRecord {
  id: string;
  attackerId: string;
  attackerTribe: TribeId;
  defenderTribe: TribeId;
  denDomain: string;
  winner: BattleSide;
  flipped: boolean;
  requestId: string;
  seed: string;
  input: StoredBattleInput | StoredBattleInputV2;
  knockedOut: string[];
  createdAt: string;
  /** Engine that fought the battle (ADR-0113, migration 0024): 1 = v1, 2 = v2. */
  version?: number;
  /** Content bundle version for v2 replays (ADR-0118, migration 0027). */
  dataVersion?: string | null;
}

export type ChallengeRefusal =
  | {
      outcome:
        | "profile_missing"
        | "tribe_required"
        | "den_unowned"
        | "own_den"
        | "creature_not_found"
        | "creature_posted"
        | "post_cap";
    }
  | { outcome: "creature_ko"; creatureId: string; koUntil: string }
  | { outcome: "den_cooldown" | "throttled"; retryAt: string };

export interface ChallengeRules {
  maxAttackers: number;
  cooldownMs: number;
  minIntervalMs: number;
}

export interface PrepareChallengeInput {
  userId: string;
  domain: string;
  creatureIds: string[];
  requestId: string;
  now: number;
  rules: ChallengeRules;
}

export type PrepareChallengeResult =
  | {
      outcome: "ready";
      den: DenRecord;
      attackerTribe: TribeId;
      /** Attacker account creation time (newcomer protection, ADR-0118). */
      accountCreatedAt?: string;
      attackers: ChallengeAttacker[];
      defenders: ChallengeDefender[];
    }
  | { outcome: "duplicate"; battle: BattleRecord }
  | ChallengeRefusal;

export interface ApplyChallengeInput extends PrepareChallengeInput {
  expectedOwner: TribeId;
  expectedGuards: Array<{ creatureId: string; postedAt: string }>;
  winner: BattleSide;
  knockedOut: string[];
  seed: string;
  input: StoredBattleInput | StoredBattleInputV2;
  cost: number;
  koUntil: number;
}

export type ApplyChallengeResult =
  | {
      outcome: "resolved";
      battle: BattleRecord;
      den: DenRecord;
      energy: number;
      energyUpdatedAt: string;
      /** Creature that stayed home on a first loss (ADR-0142); empty otherwise. */
      stayedHome?: string[];
    }
  | { outcome: "duplicate"; battle: BattleRecord }
  | { outcome: "stale" }
  | { outcome: "invalid_result" }
  | { outcome: "insufficient_energy"; energy: number; energyUpdatedAt: string }
  | ChallengeRefusal;

/** Challenge writes (ADR-0031): validate, then apply a battle the Worker ran, in Postgres. */
export interface ChallengeRepository {
  prepareChallenge(input: PrepareChallengeInput): Promise<PrepareChallengeResult>;
  applyChallenge(input: ApplyChallengeInput): Promise<ApplyChallengeResult>;
  /** Latest stored battle for a den key, or null when none is kept (ADR-0105). */
  latestDenBattle(denKey: string): Promise<BattleRecord | null>;
}

// World Pulse (L1, ADR-0034).

export interface WorldRepository {
  /**
   * Writes the pulse for the UTC hour of `now` if it is missing and returns it.
   * Idempotent per hour. Null only if a newer pulse already exists.
   */
  worldTick(now: number): Promise<WorldPulse | null>;
  /** The stored pulse for UTC hour index `hour`, or null (never creates one). */
  getPulse(hour: number): Promise<WorldPulse | null>;
  /** The newest trade state written at or after `sinceHour` (ADR-0525), or null. */
  tradeStateLatest?(sinceHour: number): Promise<{ hour: number; state: string } | null>;
}

// Creature progress (creature depth D2, ADR-0040).

export interface TrainCreatureInput {
  userId: string;
  creatureId: string;
  stat: string;
  points: number;
}

export type TrainCreatureResult =
  | { outcome: "trained"; creature: CreatureRecord }
  | { outcome: "creature_not_found" | TrainRefusal };

export interface SetLoadoutInput {
  userId: string;
  creatureId: string;
  /** 1-4 different technique ids, already checked against data/techniques.json. */
  loadout: string[];
}

export type SetLoadoutResult =
  | { outcome: "updated"; creature: CreatureRecord }
  | { outcome: "creature_not_found" | "invalid_loadout" };

export interface SetItemInput {
  userId: string;
  creatureId: string;
  /** Held item id from data/items.json, or null to clear; already checked by the Worker. */
  item: string | null;
}

export type SetItemResult =
  | { outcome: "updated"; creature: CreatureRecord }
  | { outcome: "creature_not_found" | "invalid_item" | "item_not_owned" };

// Item ownership (audit #1, ADR-0150).

export interface InventoryItemRecord {
  itemId: string;
  quantity: number;
}

export interface InventoryRepository {
  /** Owned held items with their quantities (ADR-0150). */
  listInventory(userId: string): Promise<InventoryItemRecord[]>;
  /** Adds quantity of an item to a player's inventory (the Trader and rewards). */
  grantItem(userId: string, itemId: string, quantity?: number): Promise<InventoryItemRecord>;
}

// The Trader (audit #1, ADR-0151).

export type TradeKind = "item" | "tonic" | "warmth" | "rename" | "title";

export interface TradeBuyInput {
  userId: string;
  requestId: string;
  sku: string;
  kind: TradeKind;
  /** Shells charged, decided by the Worker from the shared catalogue. */
  price: number;
  itemId?: string | null;
  creatureId?: string | null;
  eggId?: string | null;
  text?: string | null;
  /** Tonic training points or warmth hours (0 for other kinds). */
  amount: number;
  now: number;
}

export type TradeBuyResult =
  | {
      outcome: "purchased" | "replayed";
      shells: number;
      price: number;
      itemId?: string;
      quantity?: number;
      creatureId?: string;
      tpUnspent?: number;
      eggId?: string;
      hatchAt?: string;
      displayName?: string;
      title?: string;
    }
  | { outcome: "insufficient_shells"; shells: number; price: number }
  | {
      outcome:
        | "profile_missing"
        | "creature_not_found"
        | "egg_not_found"
        | "egg_ready"
        | "egg_hatched"
        | "tp_full"
        | "tp_overflow"
        | "inventory_full"
        | "trainer_name_taken"
        | "invalid_trainer_name"
        | "invalid_trade"
        | "invalid_request";
    };

export interface TraderRepository {
  /** One idempotent Trader purchase under row locks (ADR-0151). */
  tradeBuy(input: TradeBuyInput): Promise<TradeBuyResult>;
}

// The hub market (living villages trade S3, ADR-0534).

export interface MarketTradeLine {
  material: string;
  side: "buy" | "sell";
  qty: number;
  /** Unit price in Shells, computed by the Worker from the stored trade state. */
  unit: number;
  /** Supply tally scope the line feeds: 100 + market biome * 8 + family. */
  scope: number;
}

export interface MarketTradeInput {
  userId: string;
  requestId: string;
  /** Hub index 0-23 in the shared trade graph. */
  hub: number;
  /** True when the player stands on that hub's own landmark (doubles hub prosperity). */
  hubAt: boolean;
  /** UTC hour index the tallies are recorded under. */
  hour: number;
  /** The state hour the prices came from. */
  stateHour: number;
  lines: MarketTradeLine[];
  buyLimit: number;
  sellCap: number;
  now: number;
}

export type MarketTradeResult =
  | {
      outcome: "traded" | "replayed";
      hub: number;
      stateHour: number;
      shells: number;
      spent: number;
      earned: number;
      bought: number;
      sold: number;
      soldToday: number;
      sellCap: number;
    }
  | { outcome: "sell_cap"; cap: number; sold: number; requested: number; shells: number }
  | {
      outcome: "buy_limit";
      material: string;
      limit: number;
      bought: number;
      requested: number;
      shells: number;
    }
  | {
      outcome: "insufficient_materials";
      material: string;
      have: number;
      want: number;
      shells: number;
    }
  | {
      outcome: "inventory_full";
      material: string;
      have: number;
      requested: number;
      shells: number;
    }
  | { outcome: "insufficient_shells"; shells: number; cost: number; earned: number }
  | { outcome: "profile_missing" | "invalid" | "invalid_request" };

export interface MarketRepository {
  /** One idempotent market batch (buys and sells at a hub) under the profile lock (ADR-0534). */
  marketTrade(input: MarketTradeInput): Promise<MarketTradeResult>;
}

// Titles and milestones (ADR-0260).

export interface TitleRecord {
  titleId: string;
  earnedAt: string;
}

export interface TitleRepository {
  /** Records newly earned title ids (first time wins); returns the ids it added. */
  notePlayerTitles(userId: string, titleIds: readonly string[], now: number): Promise<string[]>;
  /** The player's earned milestone titles, oldest first. */
  listPlayerTitles(userId: string): Promise<TitleRecord[]>;
  /** Dens the player has taken from another tribe (battles won as attacker). */
  countDenWins(userId: string): Promise<number>;
  /** Trader title slugs the player has bought (ADR-0151). */
  listOwnedTitles(userId: string): Promise<string[]>;
  /** Equip a title slug on the profile, or clear it with null. */
  setProfileTitle(userId: string, slug: string | null): Promise<ProfileRecord | null>;
}

export interface SetOrdersInput {
  userId: string;
  creatureId: string;
  /** Validated orders document (conditions, targets, techniques and slots checked by the Worker). */
  orders: Orders;
}

export type SetOrdersResult =
  | { outcome: "updated"; creature: CreatureRecord }
  | { outcome: "creature_not_found" | "invalid_orders" };

export interface TeachScrollInput {
  userId: string;
  creatureId: string;
  scrollId: string;
  /** Technique the scroll teaches, already checked against data/scrolls.json. */
  technique: string;
}

export type TeachScrollResult =
  | { outcome: "taught" | "already_known"; creature: CreatureRecord }
  | { outcome: "creature_not_found" | "missing_scroll" | "invalid_technique" };

export interface ProgressRepository {
  /**
   * Applies XP/TP awards (built with shared `progressAward`) for play the Worker
   * already applied, and answers each updated creature's progress (awards to
   * unknown creatures are skipped, so the list can be shorter). Best effort:
   * callers log a failure and carry on. New sources use `grantXp` (progress.ts).
   */
  awardProgress(userId: string, awards: readonly ProgressAward[]): Promise<ProgressUpdate[]>;
  trainCreature(input: TrainCreatureInput): Promise<TrainCreatureResult>;
  /** Equip a creature's loadout (ADR-0113); allowed in any state, like training. */
  setCreatureLoadout(input: SetLoadoutInput): Promise<SetLoadoutResult>;
  /**
   * Equip or clear a creature's held item (ADR-0116); allowed in any state,
   * like training. Only an item the player owns can be equipped (ADR-0150).
   */
  setCreatureItem(input: SetItemInput): Promise<SetItemResult>;
  /** Replace a creature's orders (ADR-0117); allowed in any state, like training. */
  setCreatureOrders(input: SetOrdersInput): Promise<SetOrdersResult>;
  /** Teach an owned reusable scroll's technique to a creature (ADR-0195). */
  teachCreatureScroll(input: TeachScrollInput): Promise<TeachScrollResult>;
}

// Activity feed (ADR-0156).

export interface ActivityEventInput {
  /** null records a world-wide event everyone can read. */
  playerId: string | null;
  kind: ActivityEventKind;
  tribe: TribeId | null;
  data: Record<string, unknown>;
  now: number;
}

// Event packages (audit #15, ADR-0190).

export interface EventMaterialRecord {
  materialId: string;
  quantity: number;
}

export interface EventRewardGrantInput {
  userId: string;
  /** Idempotency key: "<eventId>:<itemId>:<index>". */
  grantKey: string;
  eventId: string;
  itemId: string;
  quantity: number;
  now: number;
}

export type EventRewardGrantResult =
  | {
      outcome: "granted" | "already_granted";
      itemId: string;
      quantity: number;
      /** Material balance after the grant. */
      balance: number;
      /** True when the materials purse was full and the grant overflowed. */
      capped: boolean;
    }
  | { outcome: "profile_missing" | "invalid_reward" };

export interface EventPackageRepository {
  /** One-time event material under the profile lock (ADR-0190). */
  grantEventReward(input: EventRewardGrantInput): Promise<EventRewardGrantResult>;
  /** Event materials the player holds, by id. */
  listEventMaterials(userId: string): Promise<EventMaterialRecord[]>;
}

export interface ActivityRepository {
  /** The player's own events plus world events, newest first. */
  activityFeed(
    userId: string,
    options?: { limit?: number; sinceId?: number },
  ): Promise<ActivityEventRecord[]>;
  /** Records one event (den held/taken, Heart broke, seasons/control) and answers its id. */
  activityEventAdd(input: ActivityEventInput): Promise<number>;
}

/** One row to append to the world Chronicle (ADR-0185); plain words only. */
export interface ChronicleInput {
  kind: ChronicleKind;
  text: string;
  biome: BiomeId | null;
  tribe: TribeId | null;
  now: number;
}

export interface ChronicleEntryRecord {
  id: number;
  kind: ChronicleKind;
  text: string;
  biome: BiomeId | null;
  tribe: TribeId | null;
  createdAt: number;
}

export interface ChronicleRepository {
  chronicleAdd(input: ChronicleInput): Promise<number>;
  chroniclePage(options?: { before?: number; limit?: number }): Promise<ChronicleEntryRecord[]>;
}
