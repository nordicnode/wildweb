import { ACTION_COSTS, ENERGY } from "../constants";
import { CREATURE_STATS, levelForXp, XP_AWARDS } from "../creature-stats";
import { type DenTier, denStrengthAt, denTierAt, fixtureStrengthAt } from "../den";
import { ENCOUNTER } from "../encounter";
import { BLIGHT_SHARDS, DEN_BIOME_MATERIAL, DEN_HELD_AWARD, DEN_YIELD, FORAGE } from "../materials";
import { QUEST, QUEST_POOL, type QuestTemplate } from "../quests";
import { recipesOfKind } from "../recipes";
import { createRng, type Rng } from "../rng";
import { RENOWN_AWARDS, SEASON_RULES } from "../seasons";
import { TRADER, type TraderGood, traderGoods, traderPrice } from "../trader";
import { VILLAGE_EVENTS } from "../village-events";
import { VILLAGE_REQUEST_CAPS } from "../village-requests";
import { BLIGHT } from "../world/blight";
import { worldBossRewards } from "../world-boss";

// Seeded economy simulator (ADR-0230). It drives the real constants — energy
// regen, action costs, quest pool, den yield tiers, Trader prices, training
// point awards — through a deterministic day loop for three player lifestyles
// and reports the ledger: what is earned, what is spent, what piles up.
//
// Nothing here is called from shipped game code; tests and
// `scripts/sim-report.ts` use it to catch a runaway source (income a player
// cannot spend) or a runaway sink (a price no player can reach) when the
// economy changes.

export const SIM_DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MINUTES = 24 * 60;
const ENERGY_REGEN_MINUTES = ENERGY.regenMs / MINUTE_MS;
const GUARD_FADE_MINUTES = 72 * 60;

export type ArchetypeId = "casual" | "regular" | "grinder";

export interface SimArchetype {
  id: ArchetypeId;
  /** Check-ins per UTC day. Energy regens every 20 min and caps at 12. */
  sessionsPerDay: number;
  /** Chance a daily quest slot is finished and claimed. */
  dailyClaimRate: number;
  /** Chance a weekly quest slot is finished and claimed. */
  weeklyClaimRate: number;
  /** Dens guarded at once. */
  dens: number;
  /** Guard stat of the creature posted on each den (a Guard stat, not level). */
  guardStat: number;
  /** Guards posted per den. */
  guardsPerDen: number;
  /** Hours between refreshing one guard post (fades linearly over 72 h). */
  guardRefreshHours: number;
  /** Challenges per day (3 energy each; rounded to a whole count per day). */
  challengesPerDay: number;
  /** Cleanses per day (2 energy each). */
  cleansesPerDay: number;
  /** Catch attempts per day (1 energy each). */
  catchesPerDay: number;
  /** Forages per day (free; one material each; the server caps 20 a day). */
  foragesPerDay: number;
  /** Share of days the player is at a Bazaar landmark (10% off at the Trader). */
  bazaarShare: number;
  /** Buys what the trader sells in priority order whenever the purse allows. */
  buys: boolean;
  /** Weekly clan-goal tier claimed (0 none, 1..3: 30/60/100 Shells). */
  clanTier: 0 | 1 | 2 | 3;
  /** Expected failed challenges against the player's dens per day. */
  denHeldPerDay: number;
  /** Village request claims per day (capped at 5, 1 per village; ADR-0537). */
  villageRequestsPerDay: number;
  /** Shells donated to villages per day (capped at 50; ADR-0538). */
  villageDonationsPerDay: number;
  /** Weekly world-boss loot tier claimed (0 none, 1..3; ADR-0704 chest). */
  worldBossTier: 0 | 1 | 2 | 3;
  /** Purifiers crafted per day (the only Blightshard sink, 1 shard each). */
  purifiersPerDay: number;
  /** Den upgrade fixture level kept on each den (ADR-0577); 0 = none. */
  denUpgradeLevel: 0 | 1 | 2 | 3;
}

export const SIM_ARCHETYPES: Readonly<Record<ArchetypeId, SimArchetype>> = {
  casual: {
    id: "casual",
    sessionsPerDay: 2,
    dailyClaimRate: 0.45,
    weeklyClaimRate: 0.5,
    dens: 1,
    guardStat: 5,
    guardsPerDen: 1,
    guardRefreshHours: 24,
    challengesPerDay: 0.5,
    cleansesPerDay: 0.5,
    catchesPerDay: 2,
    foragesPerDay: 2,
    bazaarShare: 0.1,
    buys: true,
    clanTier: 0,
    denHeldPerDay: 0.2,
    villageRequestsPerDay: 1,
    villageDonationsPerDay: 0,
    worldBossTier: 1,
    purifiersPerDay: 0,
    denUpgradeLevel: 0,
  },
  regular: {
    id: "regular",
    sessionsPerDay: 3,
    dailyClaimRate: 0.85,
    weeklyClaimRate: 0.8,
    dens: 2,
    guardStat: 6,
    guardsPerDen: 2,
    guardRefreshHours: 24,
    challengesPerDay: 1.5,
    cleansesPerDay: 1,
    catchesPerDay: 4,
    foragesPerDay: 5,
    bazaarShare: 0.2,
    buys: true,
    clanTier: 2,
    denHeldPerDay: 0.5,
    villageRequestsPerDay: 2,
    villageDonationsPerDay: 10,
    worldBossTier: 2,
    purifiersPerDay: 0.25,
    denUpgradeLevel: 0,
  },
  grinder: {
    id: "grinder",
    sessionsPerDay: 6,
    dailyClaimRate: 1,
    weeklyClaimRate: 1,
    dens: 3,
    guardStat: 8,
    guardsPerDen: 3,
    guardRefreshHours: 24,
    challengesPerDay: 4,
    cleansesPerDay: 3,
    catchesPerDay: 6,
    foragesPerDay: 10,
    bazaarShare: 0.3,
    buys: true,
    clanTier: 3,
    denHeldPerDay: 1,
    villageRequestsPerDay: 5,
    villageDonationsPerDay: 50,
    worldBossTier: 3,
    purifiersPerDay: 1,
    denUpgradeLevel: 0,
  },
};

export type ShellSource =
  | "questDaily"
  | "questWeekly"
  | "streak"
  | "denYield"
  | "denHeld"
  | "clanGoal"
  | "villageRequest"
  | "worldBoss";

export const SHELL_SOURCES: readonly ShellSource[] = [
  "questDaily",
  "questWeekly",
  "streak",
  "denYield",
  "denHeld",
  "clanGoal",
  "villageRequest",
  "worldBoss",
];

export interface EconomyDay {
  day: number;
  /** At least one action was taken. */
  active: boolean;
  energySpent: number;
  energyEnd: number;
  actions: {
    scout: number;
    catch: number;
    challenge: number;
    guard: number;
    cleanse: number;
    forage: number;
  };
  shellsEarned: number;
  shellsBySource: Record<ShellSource, number>;
  shellsSpent: number;
  materialsGained: number;
  denYieldShells: number;
  denYieldMaterial: number;
  denTiers: number[];
  tpGained: number;
  renownGained: number;
  levelUps: number;
  shellsEnd: number;
  questsClaimed: number;
  /** Whether the player's village held a market day this day (C10). */
  marketDay: boolean;
  blightshardsGained: number;
  blightshardsSpent: number;
  blightshardsEnd: number;
}

/** A candidate extra Shells sink, run beside the real Trader (ADR-0296). */
export interface SinkProposal {
  id: string;
  /** Shells per purchase. */
  price: number;
  /** Purchases available; omit or Infinity for a repeatable sink. */
  capacity?: number;
}

export interface EconomySimOptions {
  seed?: string;
  days?: number;
  archetype?: ArchetypeId;
  /** Overrides on the archetype (e.g. `{ foragesPerDay: 0 }`). */
  overrides?: Partial<SimArchetype>;
  /** Extra sinks bought after the Trader policy, in order (proposal runs only). */
  sinkProposals?: readonly SinkProposal[];
  /** Renown multiplier in basis points (tribe underdog 12,500, final 72 h 15,000). */
  renownMultiplierBp?: number;
  /**
   * Village events (C10, ADR-0543): 1 in 7 villages holds a market day each UTC
   * day and takes the Trader's 10% discount there. Default true; pass false to
   * replay the pre-event economy for a before/after ledger.
   */
  villageEvents?: boolean;
}

export interface EconomySummary {
  seed: string;
  days: number;
  archetype: ArchetypeId;
  activeDays: number;
  energy: { available: number; spent: number; usedPct: number; perActiveDay: number };
  shells: {
    earned: number;
    spent: number;
    end: number;
    earnedPerActiveDay: number;
    spentPerActiveDay: number;
    bySource: Record<ShellSource, number>;
    /** Largest single-day income in the run (catches a spike source). */
    maxDayEarned: number;
  };
  materials: { gained: number; perActiveDay: number; byMaterial: Record<string, number> };
  /** Blightshards (ADR-0704): cleanse + weekly hunt in, purifier crafts out. */
  blightshards: {
    gained: number;
    spent: number;
    end: number;
    bySource: { cleanse: number; worldBoss: number };
  };
  tp: {
    earned: number;
    fromBattles: number;
    fromLevelUps: number;
    fromQuests: number;
    fromTonics: number;
    wastedAtCap: number;
    /** Day the partner reached the 120 TP cap, or null. */
    filledOnDay: number | null;
  };
  denYield: { shells: number; material: number; dens: number; averageTier: number };
  /** Den upgrade fixtures crafted in the run (ADR-0577). */
  denUpgrades: { level: number; crafted: number; materialsSpent: number };
  renown: { total: number; perActiveDay: number; maxDay: number; cappedDays: number };
  village: { requestShells: number; materialSpent: number; donations: number };
  trader: {
    spent: number;
    /** Shells spent on sink proposals, kept apart so proposal ledgers compare cleanly. */
    proposalSpent: number;
    purchases: Record<string, number>;
    ownedItems: number;
  };
  /** Days the player's village held a market day (C10, ADR-0543). */
  marketDays: number;
  /** Day after which every one-off good is owned and TP is full, or null. */
  sinkSaturationDay: number | null;
  ledger: EconomyDay[];
}

interface GuardSlot {
  guardStat: number;
  postedAtMin: number;
  refreshEveryMin: number;
  nextRefreshMin: number;
}

function weightedPick(rng: Rng, templates: readonly QuestTemplate[]): QuestTemplate {
  const total = templates.reduce((sum, t) => sum + t.weight, 0);
  let roll = rng.nextFloat() * total;
  for (const t of templates) {
    roll -= t.weight;
    if (roll <= 0) {
      return t;
    }
  }
  return templates[templates.length - 1] as QuestTemplate;
}

function expectedWhole(value: number, rng: Rng): number {
  const whole = Math.floor(value);
  return whole + (rng.nextFloat() < value - whole ? 1 : 0);
}

function emptyBySource(): Record<ShellSource, number> {
  return {
    questDaily: 0,
    questWeekly: 0,
    streak: 0,
    denYield: 0,
    denHeld: 0,
    clanGoal: 0,
    villageRequest: 0,
    worldBoss: 0,
  };
}

/** Runs the day loop for one simulated player. Same seed + options, same ledger. */
export function simulateEconomy(options: EconomySimOptions = {}): EconomySummary {
  const seed = options.seed ?? "sim:economy:v1";
  const days = Math.max(1, Math.floor(options.days ?? 28));
  const archetypeId = options.archetype ?? "regular";
  const archetype: SimArchetype = { ...SIM_ARCHETYPES[archetypeId], ...options.overrides };
  const rng = createRng(seed);
  const villageRng = createRng(`sim:village:v1:${seed}`);
  const purifierRng = createRng(`sim:purifier:v1:${seed}`);
  const cap = ENERGY.cap;
  const forageCap = FORAGE.dailyCap;
  const biomeIds = Object.keys(DEN_BIOME_MATERIAL) as (keyof typeof DEN_BIOME_MATERIAL)[];

  const dens: GuardSlot[][] = [];
  for (let d = 0; d < archetype.dens; d++) {
    const slots: GuardSlot[] = [];
    for (let s = 0; s < archetype.guardsPerDen; s++) {
      const refreshEveryMin = archetype.guardRefreshHours * 60;
      const offset = Math.floor((s * refreshEveryMin) / archetype.guardsPerDen);
      slots.push({
        guardStat: archetype.guardStat,
        postedAtMin: -refreshEveryMin + offset,
        refreshEveryMin,
        nextRefreshMin: offset,
      });
    }
    dens.push(slots);
  }

  const proposals = options.sinkProposals ?? [];
  const goods = traderGoods();
  const itemGoods = goods.filter((g) => g.kind === "item").sort((a, b) => a.price - b.price);
  const titleGoods = goods.filter((g) => g.kind === "title").sort((a, b) => a.price - b.price);
  const renameGood = goods.find((g) => g.kind === "rename");
  const tonicGood = goods.find((g) => g.kind === "tonic");

  let energy: number = cap;
  let energyAtMin = 0;
  let energyGained = 0;
  let shells = 0;
  let partnerXp = 0;
  let partnerLevel = 1;
  let tpAwarded = 0;
  let tpBattles = 0;
  let tpLevelUps = 0;
  let tpQuests = 0;
  let tpTonics = 0;
  let tpWasted = 0;
  let tpFilledOnDay: number | null = null;
  let materials = 0;
  const materialsByType: Record<string, number> = {};
  let streak = 0;
  let ownedItems = 0;
  const ownedTitles = new Set<string>();
  let renamed = false;
  let sinkSaturationDay: number | null = null;
  let traderSpent = 0;
  let proposalSpent = 0;
  const purchases: Record<string, number> = {};
  const bySource = emptyBySource();

  let totalEarned = 0;
  let totalSpent = 0;
  let maxDayEarned = 0;
  let totalEnergySpent = 0;
  let totalTp = 0;
  let denShells = 0;
  let denMaterial = 0;
  let renownTotal = 0;
  let villageRequestShells = 0;
  let villageMaterialSpent = 0;
  let villageDonations = 0;
  let blightshards = 0;
  let blightshardsFromCleanse = 0;
  let blightshardsFromBoss = 0;
  let blightshardsSpent = 0;
  let renownMaxDay = 0;
  let renownCappedDays = 0;
  let denTierSum = 0;
  const fixturePlacedAtMs: Array<number | null> = dens.map(() => null);
  let fixturesCrafted = 0;
  let fixtureMaterialsSpent = 0;
  const fixtureRecipe = recipesOfKind("fixture").find(
    (recipe) => recipe.kind === "fixture" && recipe.effect.level === archetype.denUpgradeLevel,
  );
  const fixtureCost = fixtureRecipe?.inputs.reduce((sum, input) => sum + input.count, 0) ?? 0;
  let denTierDays = 0;
  let activeDays = 0;
  let marketDays = 0;

  const ledger: EconomyDay[] = [];
  let currentDay = 0;

  const awardTp = (tp: number, from: "battle" | "level" | "quest" | "tonic"): void => {
    const room = Math.max(0, CREATURE_STATS.tpTotal - tpAwarded);
    const applied = Math.min(room, tp);
    tpWasted += tp - applied;
    tpAwarded += applied;
    totalTp += tp;
    if (from === "battle") tpBattles += applied;
    else if (from === "level") tpLevelUps += applied;
    else if (from === "quest") tpQuests += applied;
    else tpTonics += applied;
    if (tpFilledOnDay === null && tpAwarded >= CREATURE_STATS.tpTotal) {
      tpFilledOnDay = currentDay + 1;
    }
  };

  const awardXp = (xp: number): number => {
    if (xp <= 0) {
      return 0;
    }
    partnerXp += xp;
    const level = levelForXp(partnerXp);
    if (level <= partnerLevel) {
      return 0;
    }
    const raised = level - partnerLevel;
    partnerLevel = level;
    awardTp(raised * CREATURE_STATS.tpPerLevel, "level");
    return raised;
  };

  const advanceEnergy = (nowMin: number): void => {
    const elapsed = Math.max(0, nowMin - energyAtMin);
    const gained = Math.floor(elapsed / ENERGY_REGEN_MINUTES);
    const next = Math.min(cap, energy + gained);
    energyGained += next - energy;
    energy = next;
    energyAtMin = nowMin;
  };

  for (let day = 0; day < days; day++) {
    currentDay = day;
    const record: EconomyDay = {
      day,
      active: false,
      energySpent: 0,
      energyEnd: 0,
      actions: { scout: 0, catch: 0, challenge: 0, guard: 0, cleanse: 0, forage: 0 },
      shellsEarned: 0,
      shellsBySource: emptyBySource(),
      shellsSpent: 0,
      materialsGained: 0,
      denYieldShells: 0,
      denYieldMaterial: 0,
      denTiers: [],
      tpGained: 0,
      renownGained: 0,
      levelUps: 0,
      shellsEnd: 0,
      questsClaimed: 0,
      marketDay: false,
      blightshardsGained: 0,
      blightshardsSpent: 0,
      blightshardsEnd: 0,
    };
    const tpBefore = tpAwarded;
    let renownRaw = 0;
    let challengesLeft = expectedWhole(archetype.challengesPerDay, rng);
    let cleansesLeft = expectedWhole(archetype.cleansesPerDay, rng);
    let catchesLeft = expectedWhole(archetype.catchesPerDay, rng);
    let foragesLeft = Math.min(archetype.foragesPerDay, forageCap);
    const atBazaar = rng.nextFloat() < archetype.bazaarShare;
    // A market day is 1 in 7 villages each UTC day (C10, ADR-0543). Drawn from
    // its own seed so the rest of the simulated day is unchanged.
    const marketDay =
      options.villageEvents !== false &&
      createRng(`${seed}:village-event:${day}`).nextFloat() < 1 / VILLAGE_EVENTS.marketDayEvery;
    if (marketDay) {
      marketDays += 1;
      record.marketDay = true;
    }
    const traderDiscount = atBazaar || marketDay;

    const spend = (cost: number): boolean => {
      if (energy < cost) {
        return false;
      }
      energy -= cost;
      record.energySpent += cost;
      return true;
    };

    const addShells = (source: ShellSource, amount: number): void => {
      shells += amount;
      record.shellsBySource[source] += amount;
    };

    const sessions = Math.max(1, Math.round(archetype.sessionsPerDay));
    for (let s = 0; s < sessions; s++) {
      const nowMin = day * DAY_MINUTES + Math.floor((s * DAY_MINUTES) / sessions);
      advanceEnergy(nowMin);
      for (const slots of dens) {
        for (const slot of slots) {
          if (nowMin >= slot.nextRefreshMin && spend(ACTION_COSTS.guard)) {
            slot.postedAtMin = nowMin;
            slot.nextRefreshMin = nowMin + slot.refreshEveryMin;
            record.actions.guard += 1;
            renownRaw += RENOWN_AWARDS.guard;
            record.levelUps += awardXp(XP_AWARDS.guardRefreshed.xp);
          }
        }
      }
      for (let i = 0; i < challengesLeft; i++) {
        if (!spend(ACTION_COSTS.challenge)) {
          break;
        }
        challengesLeft -= 1;
        record.actions.challenge += 1;
        const won = rng.nextFloat() < 0.45;
        renownRaw += won ? RENOWN_AWARDS.challengeWin : RENOWN_AWARDS.challengeLoss;
        record.levelUps += awardXp(won ? XP_AWARDS.battleWin.xp : XP_AWARDS.battleLoss.xp);
        awardTp(XP_AWARDS.battleLoss.tp, "battle");
      }
      for (let i = 0; i < cleansesLeft; i++) {
        if (!spend(BLIGHT.cleanseCost)) {
          break;
        }
        cleansesLeft -= 1;
        record.actions.cleanse += 1;
        blightshards += BLIGHT_SHARDS.perCleanse;
        blightshardsFromCleanse += BLIGHT_SHARDS.perCleanse;
        record.blightshardsGained += BLIGHT_SHARDS.perCleanse;
        renownRaw += RENOWN_AWARDS.cleanse;
        record.levelUps += awardXp(XP_AWARDS.scout.xp);
      }
      while (
        catchesLeft > 0 &&
        record.actions.catch < ENCOUNTER.dailyAttemptCap &&
        spend(ENCOUNTER.catchCost)
      ) {
        catchesLeft -= 1;
        record.actions.catch += 1;
        const caught = rng.nextFloat() < 0.66;
        renownRaw += caught ? RENOWN_AWARDS.catch : RENOWN_AWARDS.catchEscaped;
        record.levelUps += awardXp(caught ? XP_AWARDS.catchCaught.xp : XP_AWARDS.catchEscaped.xp);
      }
      if (foragesLeft > 0) {
        const biome = biomeIds[rng.nextInt(0, biomeIds.length)] as keyof typeof DEN_BIOME_MATERIAL;
        const mat = DEN_BIOME_MATERIAL[biome];
        const amount = foragesLeft * FORAGE.yieldPerForage;
        materials += amount;
        materialsByType[mat] = (materialsByType[mat] ?? 0) + amount;
        record.materialsGained += amount;
        record.actions.forage += foragesLeft;
        foragesLeft = 0;
      }
      while (spend(ACTION_COSTS.scout)) {
        record.actions.scout += 1;
        renownRaw += RENOWN_AWARDS.scout;
        record.levelUps += awardXp(XP_AWARDS.scout.xp);
      }
    }

    record.active =
      record.actions.scout +
        record.actions.catch +
        record.actions.challenge +
        record.actions.guard +
        record.actions.cleanse +
        record.actions.forage >
      0;
    if (record.active) {
      activeDays += 1;
    }

    // Den yield: den_yield_tick runs once per UTC day.
    const endMs = (day * DAY_MINUTES + DAY_MINUTES - 1) * MINUTE_MS;
    for (const [denIndex, slots] of dens.entries()) {
      const posts = slots.map((slot) => ({
        guardStat: slot.guardStat,
        postedAt: slot.postedAtMin * MINUTE_MS,
      }));
      const live = posts.some((p) => endMs - p.postedAt < GUARD_FADE_MINUTES * MINUTE_MS);
      if (!live) {
        continue;
      }
      // Den upgrade fixture (ADR-0577): recrafted when it fades out, paid
      // from the materials pool; one per den, strength capped by level.
      if (archetype.denUpgradeLevel > 0 && fixtureCost > 0) {
        const placedAt = fixturePlacedAtMs[denIndex] ?? null;
        if (
          (placedAt === null || endMs - placedAt >= 72 * 60 * MINUTE_MS) &&
          materials >= fixtureCost
        ) {
          materials -= fixtureCost;
          fixtureMaterialsSpent += fixtureCost;
          fixturesCrafted += 1;
          fixturePlacedAtMs[denIndex] = endMs;
        }
      }
      const fixturePlacedAt = fixturePlacedAtMs[denIndex] ?? null;
      const strength =
        denStrengthAt(posts, endMs) +
        (fixturePlacedAt === null
          ? 0
          : fixtureStrengthAt(archetype.denUpgradeLevel, fixturePlacedAt, endMs));
      const tier: DenTier = denTierAt(strength);
      const pay = DEN_YIELD[tier];
      const biome = biomeIds[rng.nextInt(0, biomeIds.length)] as keyof typeof DEN_BIOME_MATERIAL;
      const mat = DEN_BIOME_MATERIAL[biome];
      shells += pay.shells;
      record.shellsBySource.denYield += pay.shells;
      record.denYieldShells += pay.shells;
      denShells += pay.shells;
      materials += pay.material;
      materialsByType[mat] = (materialsByType[mat] ?? 0) + pay.material;
      record.materialsGained += pay.material;
      record.denYieldMaterial += pay.material;
      denMaterial += pay.material;
      record.denTiers.push(tier);
      denTierSum += tier;
      denTierDays += 1;
    }

    // Quest claims: daily slots at day end, weekly slots at week end.
    let claimedDailies = 0;
    for (let slot = 0; slot < QUEST.dailySlots; slot++) {
      if (rng.nextFloat() >= archetype.dailyClaimRate) {
        continue;
      }
      const template = weightedPick(rng, QUEST_POOL.daily);
      claimedDailies += 1;
      record.questsClaimed += 1;
      addShells("questDaily", template.reward.shells);
      renownRaw += RENOWN_AWARDS.quest;
      record.levelUps += awardXp(template.reward.xp);
      if (template.reward.energy > 0) {
        const before = energy;
        energy = Math.min(cap, energy + template.reward.energy);
        energyGained += energy - before;
      }
    }
    if (claimedDailies === QUEST.dailySlots) {
      streak += 1;
      if (streak % QUEST.streakDays === 0) {
        addShells("streak", QUEST.streakBonus.shells);
        record.levelUps += awardXp(QUEST.streakBonus.xp);
      }
    } else {
      streak = 0;
    }
    if (day % 7 === 6) {
      for (let slot = 0; slot < QUEST.weeklySlots; slot++) {
        if (rng.nextFloat() >= archetype.weeklyClaimRate) {
          continue;
        }
        const template = weightedPick(rng, QUEST_POOL.weekly);
        addShells("questWeekly", template.reward.shells);
        renownRaw += RENOWN_AWARDS.quest;
        record.levelUps += awardXp(template.reward.xp);
        awardTp(template.reward.tp, "quest");
      }
      if (archetype.clanTier > 0) {
        addShells("clanGoal", archetype.clanTier === 1 ? 30 : archetype.clanTier === 2 ? 60 : 100);
      }
    }
    // Weekly world-boss chest (ADR-0704): Shells + Blightshards at the
    // archetype tier, once a week when the boss falls in its last-three-days
    // hunt (modelled the day before week-end claims, so the spike
    // does not stack on weekly quest + clan goal day). Strike energy is
    // not modelled here; the chest is the economy flow being bounded.
    if (day % 7 === 5 && archetype.worldBossTier > 0) {
      const chest = worldBossRewards(archetype.worldBossTier);
      addShells("worldBoss", chest.shells);
      blightshards += chest.blightshards;
      blightshardsFromBoss += chest.blightshards;
      record.blightshardsGained += chest.blightshards;
    }
    // Purifier crafts: the only Blightshard sink (1 shard each, ADR-0146),
    // never spending shards the player does not hold.
    // Whole crafts need no roll, so an integer rate never shifts the rng
    // stream the rest of the ledger is seeded from.
    const purifierRate = archetype.purifiersPerDay;
    const purifiers = Math.min(
      blightshards,
      Math.floor(purifierRate) +
        (purifierRate % 1 > 0 && purifierRng.nextFloat() < purifierRate % 1 ? 1 : 0),
    );
    if (purifiers > 0) {
      blightshards -= purifiers;
      blightshardsSpent += purifiers;
      record.blightshardsSpent += purifiers;
    }
    const held = expectedWhole(archetype.denHeldPerDay, rng);
    if (held > 0) {
      addShells("denHeld", held * DEN_HELD_AWARD.shells);
      record.levelUps += awardXp(held * DEN_HELD_AWARD.xp);
    }

    // Village requests (ADR-0537): up to 5 paid claims a day, 1 per village.
    // Family weights and Shells bands are data/village-requests.json's:
    // delivery 4/9 (12-18, consumes 2 materials), show 3/9 (10-14),
    // catch 2/9 (12-16); all below Trader value.
    const claims = Math.min(
      VILLAGE_REQUEST_CAPS.perDay,
      expectedWhole(archetype.villageRequestsPerDay, villageRng),
    );
    for (let i = 0; i < claims; i++) {
      const roll = villageRng.nextFloat();
      const delivery = roll < 4 / 9;
      if (delivery) {
        if (materials < 2) {
          continue;
        }
        materials -= 2;
        villageMaterialSpent += 2;
      }
      const reward = delivery
        ? villageRng.nextInt(12, 19)
        : roll < 7 / 9
          ? villageRng.nextInt(10, 15)
          : villageRng.nextInt(12, 17);
      addShells("villageRequest", reward);
      villageRequestShells += reward;
    }
    const donationTarget = Math.min(
      VILLAGE_REQUEST_CAPS.donationShellsPerDay,
      expectedWhole(archetype.villageDonationsPerDay, villageRng),
    );
    const donation = Math.min(donationTarget, Math.max(0, shells));
    if (donation > 0) {
      shells -= donation;
      record.shellsSpent += donation;
      villageDonations += donation;
    }

    // Trader: buy tonics until TP is full, then every held item, title and rename.
    if (archetype.buys) {
      let bought = true;
      while (bought) {
        bought = false;
        if (tonicGood && tpAwarded < CREATURE_STATS.tpTotal) {
          const price = traderPrice(tonicGood, traderDiscount);
          if (shells >= price) {
            shells -= price;
            traderSpent += price;
            record.shellsSpent += price;
            purchases[tonicGood.sku] = (purchases[tonicGood.sku] ?? 0) + 1;
            awardTp(TRADER.tonicTp, "tonic");
            bought = true;
            continue;
          }
        }
        const nextItem = itemGoods[ownedItems];
        if (nextItem) {
          const price = traderPrice(nextItem, traderDiscount);
          if (shells >= price) {
            shells -= price;
            traderSpent += price;
            record.shellsSpent += price;
            purchases[nextItem.sku] = (purchases[nextItem.sku] ?? 0) + 1;
            ownedItems += 1;
            bought = true;
            continue;
          }
        }
        const nextTitle = titleGoods.find((g) => !ownedTitles.has(g.sku));
        if (nextTitle) {
          const price = traderPrice(nextTitle, traderDiscount);
          if (shells >= price) {
            shells -= price;
            traderSpent += price;
            record.shellsSpent += price;
            purchases[nextTitle.sku] = (purchases[nextTitle.sku] ?? 0) + 1;
            ownedTitles.add(nextTitle.sku);
            bought = true;
            continue;
          }
        }
        if (!renamed && renameGood) {
          const price = traderPrice(renameGood, traderDiscount);
          if (shells >= price) {
            shells -= price;
            traderSpent += price;
            record.shellsSpent += price;
            purchases[renameGood.sku] = (purchases[renameGood.sku] ?? 0) + 1;
            renamed = true;
            bought = true;
          }
        }
      }
    }
    if (archetype.buys) {
      for (const proposal of proposals) {
        const capacity = proposal.capacity ?? Number.POSITIVE_INFINITY;
        let count = purchases[proposal.id] ?? 0;
        while (count < capacity && shells >= proposal.price) {
          shells -= proposal.price;
          proposalSpent += proposal.price;
          record.shellsSpent += proposal.price;
          count += 1;
          purchases[proposal.id] = count;
        }
      }
    }
    const proposalsExhausted = proposals.every(
      (proposal) =>
        proposal.capacity !== undefined &&
        proposal.capacity !== Number.POSITIVE_INFINITY &&
        (purchases[proposal.id] ?? 0) >= proposal.capacity,
    );
    const hasEndlessProposal = proposals.some(
      (proposal) =>
        proposal.capacity === undefined || proposal.capacity === Number.POSITIVE_INFINITY,
    );
    if (
      sinkSaturationDay === null &&
      ownedItems >= itemGoods.length &&
      ownedTitles.size >= titleGoods.length &&
      renamed &&
      tpAwarded >= CREATURE_STATS.tpTotal &&
      !hasEndlessProposal &&
      proposalsExhausted
    ) {
      sinkSaturationDay = day + 1;
    }

    const renownCap = SEASON_RULES.dailyCap;
    const renownMultiplier = options.renownMultiplierBp ?? 10_000;
    const renownGained = Math.min(renownCap, Math.floor((renownRaw * renownMultiplier) / 10_000));
    record.renownGained = renownGained;
    renownTotal += renownGained;
    renownMaxDay = Math.max(renownMaxDay, renownGained);
    if (renownGained >= renownCap) {
      renownCappedDays += 1;
    }
    record.shellsEarned = SHELL_SOURCES.reduce((sum, key) => sum + record.shellsBySource[key], 0);
    for (const key of SHELL_SOURCES) {
      bySource[key] += record.shellsBySource[key];
    }
    totalEarned += record.shellsEarned;
    totalSpent += record.shellsSpent;
    maxDayEarned = Math.max(maxDayEarned, record.shellsEarned);
    totalEnergySpent += record.energySpent;
    record.tpGained = tpAwarded - tpBefore;
    record.energyEnd = energy;
    record.shellsEnd = shells;
    record.blightshardsEnd = blightshards;
    ledger.push(record);
  }

  const energyAvailable = cap + energyGained;
  return {
    seed,
    days,
    archetype: archetypeId,
    activeDays,
    energy: {
      available: energyAvailable,
      spent: totalEnergySpent,
      usedPct: energyAvailable > 0 ? totalEnergySpent / energyAvailable : 0,
      perActiveDay: activeDays > 0 ? totalEnergySpent / activeDays : 0,
    },
    shells: {
      earned: totalEarned,
      spent: totalSpent,
      end: shells,
      earnedPerActiveDay: activeDays > 0 ? totalEarned / activeDays : 0,
      spentPerActiveDay: activeDays > 0 ? totalSpent / activeDays : 0,
      bySource,
      maxDayEarned,
    },
    materials: {
      gained: materials,
      perActiveDay: activeDays > 0 ? materials / activeDays : 0,
      byMaterial: materialsByType,
    },
    blightshards: {
      gained: blightshardsFromCleanse + blightshardsFromBoss,
      spent: blightshardsSpent,
      end: blightshards,
      bySource: { cleanse: blightshardsFromCleanse, worldBoss: blightshardsFromBoss },
    },
    tp: {
      earned: totalTp,
      fromBattles: tpBattles,
      fromLevelUps: tpLevelUps,
      fromQuests: tpQuests,
      fromTonics: tpTonics,
      wastedAtCap: tpWasted,
      filledOnDay: tpFilledOnDay,
    },
    denYield: {
      shells: denShells,
      material: denMaterial,
      dens: archetype.dens,
      averageTier: denTierDays > 0 ? denTierSum / denTierDays : 0,
    },
    denUpgrades: {
      level: archetype.denUpgradeLevel,
      crafted: fixturesCrafted,
      materialsSpent: fixtureMaterialsSpent,
    },
    renown: {
      total: renownTotal,
      perActiveDay: activeDays > 0 ? renownTotal / activeDays : 0,
      maxDay: renownMaxDay,
      cappedDays: renownCappedDays,
    },
    village: {
      requestShells: villageRequestShells,
      materialSpent: villageMaterialSpent,
      donations: villageDonations,
    },
    trader: { spent: traderSpent, proposalSpent, purchases, ownedItems },
    marketDays,
    sinkSaturationDay,
    ledger,
  };
}

/** Every good the Trader sells, used by tests to bound the sink's total capacity. */
export function traderCatalogue(): TraderGood[] {
  return traderGoods();
}
