import type {
  ActivityEventRecord,
  BattleLog,
  BattleLogV2,
  BattleSide,
  BiomeId,
  ChronicleEntry,
  ClanBracketId,
  ClanGoalView,
  ClanRank,
  ClanWarbandGoalView,
  CreatureGenome,
  CreatureSpeciesId,
  CreatureStatus,
  DenTier,
  HeartPhase,
  Orders,
  Quest,
  QuestPeriod,
  Stat7Key,
  StatBlock,
  TribeId,
  VillageFavour,
  WorldPulse,
} from "@wildweb/shared";
import {
  type BiomeControlState,
  parseBiomeControlState,
  parseSeasonState,
  parseVillageFavour,
  type SeasonState,
} from "@wildweb/shared";
import type { AuthManager } from "./auth";

export interface Profile {
  id: string;
  displayName: string;
  tribeId: TribeId | null;
  tribePickedAt: string | null;
  energy: number;
  energyUpdatedAt: string;
  hatchedAt: string | null;
  createdAt: string;
  smallestTribeBonus: boolean;
  /** When the first wild catch happened (onboarding O3, ADR-0127); null while owed. */
  firstCatchAt?: string | null;
  /** Soft currency from quests, clan goals and dens (ADR-0100); absent from older servers. */
  shells?: number;
  /** Material counts by id (ADR-0155); absent from older servers. */
  materials?: Record<string, number>;
  /** Cosmetic title slug bought at the Trader (ADR-0151); absent from older servers. */
  title?: string | null;
  /** Season Renown this season and lifetime prestige stars (ADR-0161); absent from older servers. */
  renown?: number;
  prestige?: number;
}

export interface Creature {
  id: string;
  ownerId: string;
  speciesId: CreatureSpeciesId;
  stats: StatBlock;
  care: number;
  careDay: string | null;
  status: CreatureStatus;
  koUntil: string | null;
  createdAt: string;
  /** From GET /me: recovery time left, computed by the server at read time (ADR-0031). */
  koRemainingMs?: number;
  /**
   * Procedural look (ADR-0033). Optional and not sent by the server yet;
   * creatures without one keep their founder sprite.
   */
  genome?: CreatureGenome | null;
  /** Tends used on the current KO and when the last one was (ADR-0036). */
  koTends?: number;
  lastTendedAt?: string | null;
  /** Creature depth D2 (ADR-0040): genes (7 hex digits), temperament, XP, training points. */
  genes?: string;
  temperament?: string;
  xp?: number;
  tp?: Partial<Record<Stat7Key, number>>;
  tpUnspent?: number;
  /** When the creature last bred (ADR-0103); absent from older servers. */
  bredAt?: string | null;
  /** True for the player's starter creature (ADR-0167); absent from older servers. */
  isStarter?: boolean;
  sameSpeciesCount?: number;
  /** Blight purification (ADR-0108); absent from older servers. */
  blighted?: boolean;
  cleansed?: boolean;
  blightCareDays?: number;
  /** Equipped technique ids (ADR-0113); absent from older servers. */
  loadout?: string[];
  /** Held item id (ADR-0116); null or absent means none / older servers. */
  heldItem?: string | null;
  /** Effective orders (ADR-0117); absent from older servers. */
  orders?: Orders;
  /** Techniques this creature knows (ADR-0195); absent from older servers. */
  known?: string[];
  /** Technique ids taught by scrolls (ADR-0195); absent from older servers. */
  taught?: string[];
  /** Bond 0-100 and its highest tier (ADR-0175); absent from older servers. */
  bond?: number;
  bondTier?: number;
  /** Player-given name, unlocks at bond 30 (ADR-0175); absent from older servers. */
  nickname?: string | null;
  /** Evolution stage (ADR-0176): 0 base form, 1 evolved; absent from older servers. */
  stage?: number;
  /** The branch key the creature evolved down (ADR-0176), e.g. weather:storm. */
  evolution?: string | null;
}

/** One evolution path a creature can take (ADR-0176). */
export interface EvolutionBranchView {
  key: string;
  kind: "weather" | "phase" | "biome" | "item";
  value: string;
  name: string;
  minLevel: number;
  minBond: number;
  signature: string;
  condition: string;
}

/** The answer to POST /evolve (ADR-0176). */
export interface EvolveResult {
  outcome: "evolved" | "already_evolved";
  creature: Creature;
  branch: EvolutionBranchView;
}

/** One owned held item from GET /inventory (ADR-0150). */
export interface InventoryItem {
  id: string;
  name: string;
  description: string;
  quantity: number;
}

/** One forage on a site from POST /forage (ADR-0145): free, once per site a day. */
export interface CraftResult {
  outcome: "crafted";
  recipe: string;
  kind: string;
  name: string;
  effect: { kind: string; denKey?: string; level?: number; strength?: number; expiresAt?: string };
  inventory: Array<{ material: string; count: number }>;
}

export interface ForageResult {
  outcome: "foraged";
  material: string;
  name: string;
  biome: BiomeId;
  denKey: string;
  count: number;
  foragesToday: number;
  dailyCap: number;
}

export interface InventoryResponse {
  items: InventoryItem[];
  /** Every player owns this item from signup and keeps it. */
  starterItemId: string;
}

/** One Trader good as GET /trader lists it (ADR-0151). */
export interface TraderGoodView {
  sku: string;
  kind: "item" | "tonic" | "warmth" | "rename" | "title";
  group: "items" | "training" | "trainer";
  name: string;
  description: string;
  /** Price in Shells now (Bazaar discount applied). */
  price: number;
  /** Price in Shells before the Bazaar discount. */
  basePrice: number;
  itemId?: string;
  title?: string;
  /** For kind "title": the trainer already paid for this title (ADR-0541). */
  owned?: boolean;
}

export interface TraderResponse {
  shells: number;
  atBazaar: boolean;
  discountBp: number;
  tonicTp: number;
  warmthHours: number;
  renameMaxLength: number;
  goods: TraderGoodView[];
}

/** One title in the trainer's milestones ledger (ADR-0260). */
export interface TitleView {
  id: string;
  name: string;
  category: "levels" | "den" | "tribe" | "bond" | "season";
  hint: string;
  progress: number;
  goal: number;
  earned: boolean;
  earnedAt: string | null;
}

/** GET /me/titles (ADR-0260): the ledger, the plain-words line and what is equipped. */
export interface TitlesResponse {
  facts: {
    topLevel: number;
    densTaken: number;
    tribePicked: number;
    topBond: number;
    seasonsFinished: number;
  };
  titles: TitleView[];
  earned: number;
  total: number;
  next: TitleView | null;
  line: string;
  equipped: string | null;
  equippedName: string | null;
  /** Trader title slugs the trainer may equip (already bought). */
  owned: string[];
}

/** POST /me/titles/equip (ADR-0260). */
export interface EquipTitleResult {
  equipped: string | null;
  equippedName: string | null;
  line: string;
}

/** The Trader's answer to POST /trade. */
export interface TradeResult {
  outcome: "purchased" | "replayed";
  sku: string;
  kind: TraderGoodView["kind"];
  name: string;
  price: number;
  shells: number;
  item?: { id: string; quantity: number };
  creatureId?: string;
  tpUnspent?: number;
  eggId?: string;
  hatchAt?: string;
  displayName?: string;
  title?: string;
}

export interface TradeRequest {
  sku: string;
  requestId: string;
  creatureId?: string;
  eggId?: string;
  name?: string;
  at?: string;
}

/** `POST /breed` (ADR-0103): the egg laid by two parents. */
export interface BreedResult {
  egg: { id: string; speciesId: CreatureSpeciesId; hatchAt: string; bred: boolean };
  /** True when this requestId had already produced the egg (idempotent retry). */
  replayed: boolean;
}

export interface TendResult {
  creature: Creature;
  tendsLeft: number;
}

export interface Nudge {
  smallestTribe: TribeId;
  counts: Record<TribeId, number>;
  /** Den-strength standings before the pick (ADR-0160); absent from older servers. */
  standings?: Array<{ tribe: TribeId; underdog: boolean }>;
}

/** One unhatched egg from GET /me (ADR-0102). */
export interface Egg {
  id: string;
  speciesId: CreatureSpeciesId;
  /** ISO time the egg can hatch (found_at + 24 h). */
  hatchAt: string;
  /** True for a bred egg (genome or training stored on the egg, ADR-0103). */
  bred: boolean;
}

export interface MeResponse {
  userId: string;
  profile: Profile | null;
  creatures: Creature[];
  /** Unhatched eggs; absent from older servers. */
  eggs?: Egg[];
  /** Reusable technique scrolls the player owns (ADR-0195); absent from older servers. */
  scrolls?: string[];
  /** The player's clan (ADR-0119); null when none or from older servers. */
  clan?: ClanSummaryForMe | null;
  /** When the 24 h leave cooldown ends, if the player recently left a clan. */
  clanCooldownUntil?: string | null;
  /** Title plates earned in past seasons (ADR-0161), newest first. */
  titles?: string[];
  /** The guaranteed first wild creature is still owed (onboarding O3, ADR-0127). */
  firstWildReady?: boolean;
  /** Tribe counts before the pick, so the bonus shows first (O8); absent after. */
  tribeNudge?: Nudge | undefined;
  /** Dens the player currently guards (ADR-0132 personal map promotion). */
  guardedDens?: Array<{
    domain: string;
    biome: BiomeId;
    ownerTribe: TribeId;
    tier: DenTier;
  }>;
}

export interface ClanSummaryForMe {
  id: string;
  tribeId: TribeId;
  name: string;
  bannerSeed: string;
  createdAt: string;
  memberCount: number;
  activeMembers: number;
  bracket: ClanBracketId;
  rank: ClanRank;
  warband: number;
  joinedAt: string;
  weekPoints: number;
  totalPoints: number;
  goal: ClanGoalView;
  warbandGoal: ClanWarbandGoalView;
}

export interface ClanListEntry {
  id: string;
  tribeId: TribeId;
  name: string;
  bannerSeed: string;
  createdAt: string;
  memberCount: number;
  activeMembers: number;
  bracket: ClanBracketId;
  rank: number;
  rateBp: number;
  goal: ClanGoalView;
}

export interface ClanListResponse {
  page: number;
  pageSize: number;
  total: number;
  clans: ClanListEntry[];
}

export interface ClanTopContributor {
  playerId: string;
  displayName: string;
  rank: ClanRank;
  warband: number;
  weekPoints: number;
  isMe: boolean;
}

export interface ClanNamedRegion {
  name: string;
  cell: number;
  biome: BiomeId;
  heartId: number | null;
  week: number;
  createdAt: string;
}

export interface ClanSummaryResponse {
  clan: {
    id: string;
    tribeId: TribeId;
    name: string;
    bannerSeed: string;
    createdAt: string;
    memberCount: number;
    activeMembers: number;
    bracket: ClanBracketId;
    rankInBracket: number;
    rateBp: number;
  };
  goal: ClanGoalView;
  topContributors: ClanTopContributor[];
  namedRegions: ClanNamedRegion[];
  me: { rank: ClanRank; warband: number; joinedAt: string; weekPoints: number } | null;
}

export interface ClanRosterMember {
  playerId: string;
  displayName: string;
  rank: ClanRank;
  warband: number;
  joinedAt: string;
  weekPoints: number;
  active: boolean;
}

export interface ClanRosterResponse {
  page: number;
  pageSize: number;
  total: number;
  members: ClanRosterMember[];
}

export interface ClanPlayerResponse {
  outcome?: string;
  clan: ClanSummaryForMe | null;
  cooldownUntil: string | null;
}

export interface ClanGoalClaimResponse {
  outcome: "claimed" | "already_claimed";
  tier: number;
  reward: {
    shells: number;
    material: string;
    materialCount: number;
    eggSpecies: CreatureSpeciesId | null;
  };
  shells: number;
  eggSpecies: CreatureSpeciesId | null;
}

export interface ClanWarbandClaimResponse {
  outcome: "claimed" | "already_claimed";
  warband: number;
  reward: { shells: number; material: string; materialCount: number };
  shells: number;
}

export interface ClanManageResponse {
  outcome: "updated";
  playerId: string;
  rank: ClanRank;
  warband: number;
}

export interface BlightClanCredit {
  clanId: string;
  clanName: string;
  damage: number;
  contributors: number;
  activeMembers: number;
  memberCount: number;
  bracket: string;
  bracketRank: number;
  rank: number;
  rateBp: number;
}

export interface NamedRegion {
  name: string;
  cell: number;
  biome: BiomeId;
  clanId: string | null;
  clanName: string;
  heartId: number | null;
  week: number;
  createdAt?: string;
}

export interface LandmarkResponse {
  landmarks: Array<{
    name: string;
    cell: number;
    biome: BiomeId;
    clanId: string | null;
    clanName: string;
    heartId: number | null;
    week: number;
    createdAt: string;
  }>;
}

export interface DenGuard {
  creatureId: string;
  playerId: string;
  /** Guard owner's display name (ADR-0710); absent from older servers. */
  playerName?: string | null;
  speciesId: CreatureSpeciesId;
  postedAt: string;
}

export interface ScoutResult {
  /** The den key the server stores the den under (never a raw long-tail domain). */
  domain: string;
  /** Same as `domain`; for a wild site, the device caches it (ADR-0043). */
  denKey?: string;
  biome: BiomeId;
  ownerTribe: TribeId | null;
  strength: number;
  /** Den story (ADR-0710); absent from older servers. */
  flipCount?: number | null;
  flippedAt?: string | null;
  guards: DenGuard[];
  egg: { speciesId: CreatureSpeciesId } | null;
  energy: number;
  energyUpdatedAt: string;
  /** This week's tribe favour at the village after the Scout credit (ADR-0546). */
  favour?: VillageFavour | null;
}

export interface GuardResult {
  domain: string;
  denKey?: string;
  biome: BiomeId;
  ownerTribe: TribeId | null;
  strength: number;
  /** Den story (ADR-0710); absent from older servers. */
  flipCount?: number | null;
  flippedAt?: string | null;
  guard: DenGuard;
  /** Every active guard after the post (ADR-0713); absent from older servers. */
  guards?: DenGuard[];
  refreshed: boolean;
  energy: number;
  energyUpdatedAt: string;
}

export interface ChallengeResult {
  battleId: string;
  denKey: string;
  /** The den's fixed biome (ADR-0135); absent from older servers/replays. */
  biome?: BiomeId | null;
  winner: BattleSide;
  flipped: boolean;
  attackerTribe: TribeId;
  defenderTribe: TribeId;
  ownerTribe: TribeId;
  strength: number | null;
  /** How many times the den has changed hands (ADR-0155); absent from older servers. */
  flipCount?: number | null;
  knockedOut: string[];
  /** The creature that stayed home on a first loss (ADR-0142); absent from older servers. */
  stayedHome?: string[];
  koUntil: string | null;
  cooldownUntil: string | null;
  log: BattleLog | BattleLogV2;
  /** Three plain-words lines from the v2 log (ADR-0172); null for v1 or older servers. */
  summary?: string[] | null;
  /** Null when this is a replay of an attempt already applied. */
  energy: number | null;
  energyUpdatedAt: string | null;
  createdAt: string;
  replayed: boolean;
}

export interface DenSnapshotResponse {
  /** `tier` (0-3) is absent from older servers (ADR-0104); `biome` since ADR-0135. */
  dens: Array<{ domain: string; ownerTribe: TribeId; tier?: DenTier; biome?: BiomeId }>;
  /** Explicit cap metadata (ADR-0121); absent from older servers. */
  total?: number;
  limit?: number;
  capped?: boolean;
}

/** The latest stored battle on a den: public game data only, no player ids or names (ADR-0105). */
export interface DenBattleResult {
  denKey: string;
  winner: BattleSide;
  flipped: boolean;
  attackerTribe: TribeId;
  defenderTribe: TribeId;
  createdAt: string;
  log: BattleLog | BattleLogV2;
  /** Three plain-words lines from the v2 log (ADR-0172); null for v1 or older servers. */
  summary?: string[] | null;
}

/** `GET /world` (ADR-0034): the current World Pulse, public and cached until the hour ends. */
export interface WorldResponse {
  now: number;
  pulse: WorldPulse;
  nextPulseAt: number;
  /** Daily region bustle bytes + festival/quiet flags (ADR-0120); absent from older servers. */
  regions?: unknown;
}

/** A Blight Heart (ADR-0037). */
export interface BlightHeartView {
  id: number;
  cell: number;
  biome: BiomeId;
  hp: number;
  maxHp: number;
  defeatedAt: string | null;
}

/** `POST /cleanse`: a point on a Blighted cell or a strike on a heart. */
export interface CleanseResult {
  outcome: "cleansed" | "struck";
  cell: number;
  /** Points on the cell after this cleanse (cell cleanses only). */
  points: number | null;
  needed: number;
  /** When the next pulse clears a fully cleansed cell (ms). */
  clearsAt: number;
  heart: BlightHeartView | null;
  damage: number;
  rewarded: number;
  clanCredit?: BlightClanCredit[];
  namedRegion?: NamedRegion | null;
  reward: { eggSpeciesId: CreatureSpeciesId; energyRefill: boolean } | null;
  energy: number;
  energyUpdatedAt: string;
}

/** `POST /hearts/strike`: one strike battle on a Blight Heart (ADR-0215). */
export interface HeartStrikeRequest {
  heartId: number;
  creatureIds: string[];
  active?: string[];
  requestId: string;
}

/** `POST /hearts/strike` answer: the battle, its damage and the Heart after it. */
export interface HeartStrikeResult {
  outcome: "struck";
  heartId: number;
  biome: BiomeId;
  damage: number;
  hpBefore: number;
  heart: BlightHeartView;
  phaseBefore: HeartPhase;
  phaseAfter: HeartPhase;
  phaseChanged: boolean;
  broke: boolean;
  rewarded: number;
  /** Blightshards paid to you for the break, else 0. */
  blightshards: number;
  /** How many Hearts have broken this season (the story chapter). */
  chapter: number;
  clanCredit: BlightClanCredit[];
  namedRegion: NamedRegion | null;
  reward: { eggSpeciesId: CreatureSpeciesId; energyRefill: boolean } | null;
  winner: BattleSide;
  turns: number;
  knockedOut: string[];
  log: BattleLogV2;
  energy: number;
  energyUpdatedAt: string;
  replayed: boolean;
}

/** `POST /cleanse` target: a cell with the site the player is on (ADR-0043), or a heart id. */
export type CleanseTarget = { cell: number; site: string; biome?: BiomeId } | { heart: number };

/** `GET /blight`: this week's hearts with live HP and the player's part. */
export interface BlightStatusResponse {
  week: number;
  hearts: Array<
    BlightHeartView & {
      contributors: number;
      myDamage: number;
      rewarded: boolean;
      clans?: BlightClanCredit[];
      landmark?: NamedRegion | null;
    }
  >;
  me: { cleanses: number; cellPoints: number; heartDamage: number; today: number };
  coverage: { cells: number; land: number; pct: number } | null;
  rules: { cost: number; cellClearPoints: number; heartDamage: number; dailyCap: number };
}

export type CatchRarity = "common" | "uncommon" | "rare";

export interface CatchResult {
  outcome: "caught" | "escaped";
  /** The den key the server derived from the verified site (ADR-0043). */
  denKey?: string;
  /** The den's fixed biome (ADR-0135); absent from older servers. */
  biome?: BiomeId;
  speciesId: CreatureSpeciesId;
  rarity: CatchRarity;
  /** The spawn was the Blighted variant (lower catch odds; ADR-0037). */
  blighted?: boolean;
  slot: number;
  /** The genome the server recomputed for the spawn (ADR-0038); absent from older servers. */
  genome?: CreatureGenome;
  /** This catch was the guaranteed first wild creature (onboarding O3, ADR-0127). */
  firstWild?: boolean;
  creature: Creature | null;
  energy: number;
  energyUpdatedAt: string;
}

export interface DexResponse {
  species: Array<{
    speciesId: CreatureSpeciesId;
    seen: boolean;
    caught: boolean;
    timesSeen: number;
    timesCaught: number;
    owned: number;
    /** Dex tier facts (ADR-0165); absent from older servers. */
    variant?: boolean;
    night?: boolean;
    weathers?: string[];
    bred?: boolean;
    /** Where to find it now, in plain words (ADR-0166); absent from older servers. */
    where?: string;
    /** Short seen-not-caught hint (task #37); absent/empty otherwise. */
    hint?: string;
  }>;
  seen: number;
  caught: number;
  total: number;
  /** Biome-completion titles (ADR-0166); absent from older servers. */
  titles?: DexTitleView[];
}

export interface DexTitleView {
  biome: BiomeId;
  title: string;
  description: string;
  species: CreatureSpeciesId[];
  caught: CreatureSpeciesId[];
  total: number;
  earned: boolean;
}

/** One quest as `GET /quests` lists it (ADR-0100): the generated quest plus server progress. */
/** `POST /creatures/release` result (ADR-0167). */
export interface ReleaseResult {
  outcome: "released";
  speciesId: CreatureSpeciesId;
  biome: BiomeId;
  shellsAwarded: number;
  shells: number;
  abundanceBefore: number | null;
  abundanceAfter: number | null;
}

export interface QuestView extends Quest {
  progress: number;
  complete: boolean;
  claimed: boolean;
}

export interface QuestStreakView {
  current: number;
  best: number;
  doneToday: boolean;
  toBonus: number;
  lastDay: number | null;
}

/** `GET /quests`: today's daily and weekly sets, Shells, streak and rules. */
export interface QuestsResponse {
  day: number;
  week: number;
  now: number;
  resetsAt: number;
  weekResetsAt: number;
  daily: QuestView[];
  weekly: QuestView[];
  rerolledSlot: number | null;
  rerollAvailable: boolean;
  shells: number;
  streak: QuestStreakView;
  rules: { streakDays: number; streakBonusShells: number; streakBonusXp: number };
}

/** `POST /quests/claim`: the claimed quest, reward, optional streak bonus and partner XP. */
export interface QuestClaimResult {
  outcome: "claimed" | "already_claimed";
  alreadyClaimed: boolean;
  quest: QuestView;
  reward: {
    shells: number;
    energy: number;
    xp: number;
    tp: number;
    eggSpecies: CreatureSpeciesId | null;
    /** Material paid with the claim (ADR-0255); null or absent when none. */
    material?: { id: string; count: number } | null;
    /** Scroll id paid with the claim (ADR-0705); null when none/fallback. */
    scroll?: string | null;
    /** 20 when every candidate scroll was already owned (ADR-0705). */
    scrollShells?: number;
  };
  bonus: { days: number; shells: number; eggSpecies: CreatureSpeciesId | null } | null;
  progress: { creatureId: string; xp: number; tpUnspent: number; level: number } | null;
  shells: number;
  energy: number;
  energyUpdatedAt: string;
  streak: QuestStreakView;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** From the Retry-After header on a 429 (or a tend cooldown), when sent. */
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Status used for a request that never reached the server (offline, DNS, CORS). */
export const NETWORK_ERROR_STATUS = 0;

/**
 * True only when the server answered and refused before acting (ADR-0712).
 * A network failure, a timeout or a 5xx is ambiguous: the action may already
 * have spent Shells/energy server-side, so a retry must keep the same
 * idempotency `requestId` and let the server replay the first result instead
 * of charging again. Only a definite 4xx refusal ends an attempt.
 */
export function isDefiniteRefusal(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.code !== "network_error" &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408
  );
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : null;
}

export interface ApiClient {
  getMe(): Promise<MeResponse>;
  completeSignup(turnstileToken: string): Promise<{ profile: Profile }>;
  pickTribe(tribeId: TribeId): Promise<{ profile: Profile; nudge: Nudge }>;
  hatchStarter(): Promise<{ creature: Creature }>;
  /** Hatch one ready egg (free, ADR-0102). */
  hatchEgg(eggId: string): Promise<{ creature: Creature }>;
  /** Breed two of your creatures into an egg (free, 72 h cooldown, ADR-0103). */
  breed(parentA: string, parentB: string, requestId: string): Promise<BreedResult>;
  /**
   * `site` is the registrable domain of the site the player is on (ADR-0043): sent
   * only when the player acts, verified and turned into a den key by the server,
   * which neither logs nor stores it.
   */
  scout(site: string, biome?: BiomeId): Promise<ScoutResult>;
  /**
   * This week's tribe favour at a village for the den card (ADR-0546): a read
   * intent naming the site the same way Scout does (ADR-0043, dropped by the
   * server). Null when the server answer is missing or malformed.
   */
  getVillageFavour(site: string): Promise<VillageFavour | null>;
  guard(site: string, creatureId: string, biome?: BiomeId): Promise<GuardResult>;
  /** `requestId` makes a resubmit safe: the server replays the first result (ADR-0031). */
  challenge(
    site: string,
    creatureIds: string[],
    requestId: string,
    active?: string[],
    biome?: BiomeId,
  ): Promise<ChallengeResult>;
  getDenSnapshot(): Promise<DenSnapshotResponse>;
  /** Latest stored battle for a den key (signed in, ADR-0105). */
  getDenBattle(denKey: string): Promise<DenBattleResult>;
  /** Sends only the site, the slot and an optional biome hint (ADR-0030, ADR-0043, ADR-0135). */
  catchEncounter(site: string, slot: number, biome?: BiomeId): Promise<CatchResult>;
  /** Release one duplicate creature to the wild (ADR-0167). */
  releaseCreature(creatureId: string, site: string, biome?: BiomeId): Promise<ReleaseResult>;
  getDex(): Promise<DexResponse>;
  /** Public; carries no URL, no token and nothing about the player. */
  getWorld(): Promise<WorldResponse>;
  /** Public weekly biome control and tribal standings (ADR-0160). */
  getControl(): Promise<BiomeControlState>;
  /** Public season clock, territory scores, top 10 and archive (ADR-0161). */
  getSeason(): Promise<SeasonState>;
  /**
   * Fixed public URL for the compact sites tier table (ADR-0120): no query, no
   * hash, no domain and no auth. The client looks its own site up on device.
   */
  getBustleSites(): Promise<string>;
  /** Free, once an hour per KO'd creature: 30 minutes off its rest (ADR-0036). */
  tend(creatureId: string): Promise<TendResult>;
  /** 2 energy: a cell (with the current site) or a heart (ADR-0037). */
  cleanse(target: CleanseTarget): Promise<CleanseResult>;
  /** 2 energy: fight a Blight Heart's defenders; the damage feeds its shared HP (ADR-0215). */
  strikeHeart(input: HeartStrikeRequest): Promise<HeartStrikeResult>;
  getBlight(): Promise<BlightStatusResponse>;
  /** Spend training points on one stat (ADR-0040). */
  train(creatureId: string, stat: Stat7Key, points?: number): Promise<{ creature: Creature }>;
  /** Equip 1-4 technique ids on a creature (ADR-0113). */
  setLoadout(creatureId: string, loadout: string[]): Promise<{ creature: Creature }>;
  teachScroll(
    creatureId: string,
    scrollId: string,
  ): Promise<{ creature: Creature; taught: boolean }>;
  setItem(creatureId: string, item: string | null): Promise<{ creature: Creature }>;
  /** Owned held items (ADR-0150). */
  getInventory(): Promise<InventoryResponse>;
  /** Forage one material on a site (ADR-0145): free, once per site a day. */
  forage(site: string, biome?: BiomeId): Promise<ForageResult>;
  craft(recipe: string, site: string, biome?: BiomeId): Promise<CraftResult>;
  /** The Trader's goods and prices (ADR-0151); `at` is a curated Bazaar den key. */
  getTrader(at?: string | null): Promise<TraderResponse>;
  /** One Trader purchase; `requestId` makes a resubmit safe. */
  trade(input: TradeRequest): Promise<TradeResult>;
  /** The trainer's titles and milestones ledger (ADR-0260). */
  getTitles(): Promise<TitlesResponse>;
  /** Equip an earned title (or a bought Trader one), or clear it with null. */
  equipTitle(titleId: string | null): Promise<EquipTitleResult>;
  /** Save or clear a creature's orders (ADR-0117). */
  setOrders(creatureId: string, orders: Orders): Promise<{ creature: Creature }>;
  /** Give a creature a nickname, or clear it with null (ADR-0175; unlocks at bond 30). */
  setNickname(creatureId: string, nickname: string | null): Promise<{ creature: Creature }>;
  /**
   * Evolve a creature down one branch (ADR-0176). No biome is sent: the
   * server derives weather/phase from the species' home biome and a biome
   * branch from the player's recent den actions.
   */
  evolve(creatureId: string, branch: string): Promise<EvolveResult>;
  /** Daily and weekly quests with progress, Shells and streak (ADR-0100). */
  getQuests(): Promise<QuestsResponse>;
  /** The activity Log events for this player plus world events (ADR-0156). */
  getActivity(options?: {
    limit?: number;
    since?: number;
  }): Promise<{ events: ActivityEventRecord[] }>;
  /** One page of the Chronicle, newest first (ADR-0185). */
  getChronicle(options?: {
    before?: number;
    limit?: number;
  }): Promise<{ entries: ChronicleEntry[]; nextBefore: number | null }>;
  claimQuest(period: QuestPeriod, slot: number): Promise<QuestClaimResult>;
  rerollQuest(slot: number): Promise<QuestsResponse>;
  /** Clans v0 (ADR-0119). */
  getClans(q?: string, page?: number): Promise<ClanListResponse>;
  createClan(name?: string): Promise<ClanPlayerResponse>;
  joinClan(clanId: string): Promise<ClanPlayerResponse>;
  leaveClan(): Promise<{
    outcome: "left";
    disbanded: boolean;
    clanId: string;
    successorId: string | null;
    cooldownUntil: string;
  }>;
  getClan(clanId: string): Promise<ClanSummaryResponse>;
  getClanRoster(clanId: string, page?: number, q?: string): Promise<ClanRosterResponse>;
  claimClanGoal(tier: number): Promise<ClanGoalClaimResponse>;
  claimClanWarbandGoal(): Promise<ClanWarbandClaimResponse>;
  manageClanMember(
    playerId: string,
    change: { rank?: ClanRank; warband?: number },
  ): Promise<ClanManageResponse>;
  getLandmarks(): Promise<LandmarkResponse>;
}

type TokenSource = Pick<AuthManager, "ensureAccessToken" | "refresh">;

export function createApiClient(options: {
  apiUrl: string;
  auth: TokenSource;
  fetchImpl?: typeof fetch;
}): ApiClient {
  const baseUrl = options.apiUrl.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;

  const errorFromResponse = async (response: Response): Promise<ApiError> => {
    let code = "request_failed";
    let message = `Request failed with status ${response.status}`;
    try {
      const body = (await response.json()) as {
        error?: { code?: unknown; message?: unknown };
      };
      if (typeof body.error?.code === "string") {
        code = body.error.code;
      }
      if (typeof body.error?.message === "string") {
        message = body.error.message;
      }
    } catch {
      // Keep the fallback error text when the body is not JSON.
    }
    return new ApiError(
      response.status,
      code,
      message,
      parseRetryAfter(response.headers.get("Retry-After")),
    );
  };

  // A rejected fetch never reached the server; give it a code the panel can explain.
  const send = async (url: string, init: RequestInit): Promise<Response> => {
    try {
      return await fetchImpl(url, init);
    } catch {
      throw new ApiError(NETWORK_ERROR_STATUS, "network_error", "Could not reach the server");
    }
  };

  const request = async <T>(
    path: string,
    init: { method?: string; body?: unknown } = {},
    retried = false,
  ): Promise<T> => {
    const token = await options.auth.ensureAccessToken();
    if (!token) {
      throw new ApiError(401, "unauthorized", "Not signed in");
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const response = await send(`${baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    if (response.status === 401 && !retried) {
      const refreshed = await options.auth.refresh();
      if (refreshed) {
        return request<T>(path, init, true);
      }
    }
    if (!response.ok) {
      throw await errorFromResponse(response);
    }
    return (await response.json()) as T;
  };

  return {
    getMe: () => request<MeResponse>("/me"),
    completeSignup: (turnstileToken) =>
      request<{ profile: Profile }>("/auth/complete-signup", {
        method: "POST",
        body: { turnstileToken },
      }),
    pickTribe: (tribeId) =>
      request<{ profile: Profile; nudge: Nudge }>("/me/tribe", {
        method: "POST",
        body: { tribeId },
      }),
    hatchStarter: () => request<{ creature: Creature }>("/me/hatch", { method: "POST" }),
    hatchEgg: (eggId) =>
      request<{ creature: Creature }>("/eggs/hatch", { method: "POST", body: { eggId } }),
    breed: (parentA, parentB, requestId) =>
      request<BreedResult>("/breed", {
        method: "POST",
        body: { parentA, parentB, requestId },
      }),
    scout: (site, biome) =>
      request<ScoutResult>("/scout", {
        method: "POST",
        body: biome ? { site, biome } : { site },
      }),
    getVillageFavour: async (site) => {
      const body = await request<{ favour?: unknown }>("/village/favour", {
        method: "POST",
        body: { site },
      });
      return parseVillageFavour(body?.favour);
    },
    guard: (site, creatureId, biome) =>
      request<GuardResult>("/guard", {
        method: "POST",
        body: biome ? { site, creatureId, biome } : { site, creatureId },
      }),
    catchEncounter: (site, slot, biome) =>
      request<CatchResult>("/encounter/catch", {
        method: "POST",
        body: biome ? { site, slot, biome } : { site, slot },
      }),
    releaseCreature: (creatureId, site, biome) =>
      request<ReleaseResult>("/creatures/release", {
        method: "POST",
        body: biome ? { creatureId, site, biome } : { creatureId, site },
      }),
    getDex: () => request<DexResponse>("/me/dex"),
    tend: (creatureId) => request<TendResult>("/tend", { method: "POST", body: { creatureId } }),
    train: (creatureId, stat, points = 1) =>
      request<{ creature: Creature }>("/creatures/train", {
        method: "POST",
        body: { creatureId, stat, points },
      }),
    setLoadout: (creatureId, loadout) =>
      request<{ creature: Creature }>("/creatures/loadout", {
        method: "POST",
        body: { creatureId, loadout },
      }),
    teachScroll: (creatureId, scrollId) =>
      request<{ creature: Creature; taught: boolean }>("/creatures/teach", {
        method: "POST",
        body: { creatureId, scrollId },
      }),
    setItem: (creatureId, item) =>
      request<{ creature: Creature }>("/creatures/item", {
        method: "POST",
        body: { creatureId, item },
      }),
    getInventory: () => request<InventoryResponse>("/inventory"),
    forage: (site, biome) =>
      request<ForageResult>("/forage", {
        method: "POST",
        body: biome ? { site, biome } : { site },
      }),
    craft: (recipe, site, biome) =>
      request<CraftResult>("/craft", {
        method: "POST",
        body: biome ? { recipe, site, biome } : { recipe, site },
      }),
    getTrader: (at) =>
      request<TraderResponse>(at ? `/trader?at=${encodeURIComponent(at)}` : "/trader"),
    trade: (input) => request<TradeResult>("/trade", { method: "POST", body: input }),
    getTitles: () => request<TitlesResponse>("/me/titles"),
    equipTitle: (titleId) =>
      request<EquipTitleResult>("/me/titles/equip", { method: "POST", body: { titleId } }),
    setOrders: (creatureId, orders) =>
      request<{ creature: Creature }>("/creatures/orders", {
        method: "POST",
        body: { creatureId, orders },
      }),
    evolve: (creatureId, branch) =>
      request<EvolveResult>("/evolve", {
        method: "POST",
        body: { creatureId, branch },
      }),
    setNickname: (creatureId, nickname) =>
      request<{ creature: Creature }>("/creatures/nickname", {
        method: "POST",
        body: { creatureId, nickname },
      }),
    cleanse: (target) => request<CleanseResult>("/cleanse", { method: "POST", body: target }),
    strikeHeart: (input) =>
      request<HeartStrikeResult>("/hearts/strike", { method: "POST", body: input }),
    getBlight: () => request<BlightStatusResponse>("/blight"),
    getClans: (q = "", page = 1) =>
      request<ClanListResponse>(
        `/clans?q=${encodeURIComponent(q)}&page=${encodeURIComponent(String(page))}`,
      ),
    createClan: (name) =>
      request<ClanPlayerResponse>("/clans", {
        method: "POST",
        body: name === undefined ? {} : { name },
      }),
    joinClan: (clanId) =>
      request<ClanPlayerResponse>("/clans/join", { method: "POST", body: { clanId } }),
    leaveClan: () =>
      request<{
        outcome: "left";
        disbanded: boolean;
        clanId: string;
        successorId: string | null;
        cooldownUntil: string;
      }>("/clans/leave", { method: "POST" }),
    getClan: (clanId) => request<ClanSummaryResponse>(`/clans/${encodeURIComponent(clanId)}`),
    getClanRoster: (clanId, page = 1, q = "") =>
      request<ClanRosterResponse>(
        `/clans/${encodeURIComponent(clanId)}/roster?page=${encodeURIComponent(String(page))}&q=${encodeURIComponent(q)}`,
      ),
    claimClanGoal: (tier) =>
      request<ClanGoalClaimResponse>("/clans/goal/claim", { method: "POST", body: { tier } }),
    claimClanWarbandGoal: () =>
      request<ClanWarbandClaimResponse>("/clans/warband/claim", { method: "POST" }),
    manageClanMember: (playerId, change) =>
      request<ClanManageResponse>("/clans/members", {
        method: "POST",
        body: { playerId, ...change },
      }),
    getLandmarks: () => request<LandmarkResponse>("/landmarks"),
    getQuests: () => request<QuestsResponse>("/quests"),
    getChronicle: (options) => {
      const query = new URLSearchParams();
      if (options?.before !== undefined) query.set("before", String(options.before));
      if (options?.limit !== undefined) query.set("limit", String(options.limit));
      const suffix = query.toString();
      return request<{ entries: ChronicleEntry[]; nextBefore: number | null }>(
        `/chronicle${suffix ? `?${suffix}` : ""}`,
      );
    },
    getActivity: (options) => {
      const query = new URLSearchParams();
      if (options?.limit !== undefined) query.set("limit", String(options.limit));
      if (options?.since !== undefined) query.set("since", String(options.since));
      const suffix = query.toString();
      return request<{ events: ActivityEventRecord[] }>(`/activity${suffix ? `?${suffix}` : ""}`);
    },
    claimQuest: (period, slot) =>
      request<QuestClaimResult>("/quests/claim", { method: "POST", body: { period, slot } }),
    rerollQuest: (slot) =>
      request<QuestsResponse>("/quests/reroll", { method: "POST", body: { slot } }),
    challenge: (site, creatureIds, requestId, active, biome) =>
      request<ChallengeResult>("/challenge", {
        method: "POST",
        body: {
          site,
          creatureIds,
          requestId,
          ...(active ? { active } : {}),
          ...(biome ? { biome } : {}),
        },
      }),
    getDenBattle: (denKey) =>
      request<DenBattleResult>(`/dens/battle?denKey=${encodeURIComponent(denKey)}`),
    // Public and unauthenticated: the request carries no URL and no token.
    getDenSnapshot: async () => {
      const response = await send(`${baseUrl}/dens/snapshot`, { method: "GET" });
      if (!response.ok) {
        throw await errorFromResponse(response);
      }
      return (await response.json()) as DenSnapshotResponse;
    },
    getWorld: async () => {
      const response = await fetchImpl(`${baseUrl}/world`, { method: "GET" });
      if (!response.ok) {
        throw await errorFromResponse(response);
      }
      return (await response.json()) as WorldResponse;
    },
    getSeason: async () => {
      const response = await fetchImpl(`${baseUrl}/season`, { method: "GET" });
      if (!response.ok) {
        throw await errorFromResponse(response);
      }
      const parsed = parseSeasonState(await response.json());
      if (!parsed) {
        throw new ApiError(500, "bad_season_state", "Unexpected season answer");
      }
      return parsed;
    },
    getControl: async () => {
      const response = await fetchImpl(`${baseUrl}/tribes/control`, { method: "GET" });
      if (!response.ok) {
        throw await errorFromResponse(response);
      }
      const parsed = parseBiomeControlState(await response.json());
      if (!parsed) {
        throw new ApiError(500, "bad_control_state", "Unexpected control answer");
      }
      return parsed;
    },
    getBustleSites: async () => {
      const response = await fetchImpl(`${baseUrl}/sites`, {
        method: "GET",
        headers: { Accept: "text/plain" },
      });
      if (!response.ok) {
        throw await errorFromResponse(response);
      }
      return response.text();
    },
  };
}
