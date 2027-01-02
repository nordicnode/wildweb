import questsJson from "../../data/quests.json";
import { BIOMES } from "./constants";
import type { CreatureSpeciesId } from "./creature-species";
import type { RarityTier } from "./encounter";

import { biomeForageMaterials, isKnownMaterialId } from "./materials";
import { ALL_QUEST_SYSTEMS, metricSystems, STARTER_QUEST_SYSTEMS } from "./onboarding";

import { createRng, type Rng } from "./rng";
import { TYPE_CHART, TYPE_IDS, type TypeId } from "./type-chart";
import type { BiomeId } from "./types";
import { ABUNDANCE, abundanceLevel, type PulseAbundance } from "./world/abundance";
import type { PhaseId } from "./world/clock";
import { WEATHER_TABLES } from "./world/weather";
import { WORLD_BIOMES } from "./worldmap";

// Daily and weekly quests (living world L4, ADR-0100).
//
// Quests are a pure function of (period seed, player id): the daily set comes
// from the World Pulse day seed (drawn by Postgres at the day's first tick, so
// nobody knows tomorrow's quests), the weekly set from the week seed the server
// records from the first day seed it sees in a week. Templates live in
// data/quests.json and are validated here.
//
// Progress is a set of counters keyed by tag ("catch.phase.night"). Every quest
// is server-trusted: it counts tags the Worker records after an action it has
// already verified (catches, scouts, guards, cleanses, tends) plus readings
// Postgres derives from its own tables (dex entries, challenge wins, guard hold
// time). There are no browsing quests: a quest is never "visit N sites".

export type QuestPeriod = "daily" | "weekly";
export type QuestTrust = "server";
export type QuestMode = "count" | "distinct" | "gauge";
export type QuestParamKind = "biome" | "type" | "weather";
export type QuestFamily =
  | "explore"
  | "scout"
  | "catch"
  | "collect"
  | "cleanse"
  | "guard"
  | "care"
  | "battle"
  | "forage"
  | "trade"
  | "breed";

export const QUEST_FAMILIES: readonly QuestFamily[] = [
  "explore",
  "scout",
  "catch",
  "collect",
  "cleanse",
  "guard",
  "care",
  "battle",
  "forage",
  "trade",
  "breed",
];

/** A material a quest pays on claim (ADR-0255); granted once with the claim. */
export interface QuestMaterialReward {
  id: string;
  count: number;
}

export interface QuestReward {
  shells: number;
  energy: number;
  /** XP granted to the player's partner on claim (through grantXp, at most 200). */
  xp: number;
  /** Training points for the partner on claim (ADR-0141): weekly quests pay 2, dailies 0. */
  tp: number;
  egg: boolean;
  /** Material paid with the claim (ADR-0255); absent or null on quests that pay none. */
  material?: QuestMaterialReward | null;
  /**
   * Technique scroll paid on claim (ADR-0705): "type" draws one matching the
   * partner's types, "any" draws from all 80; absent or null pays none. The
   * Worker names the concrete scroll id at claim time, seeded by the quest.
   */
  scroll?: "type" | "any" | null;
}

export interface QuestTemplate {
  id: string;
  period: QuestPeriod;
  family: QuestFamily;
  trust: QuestTrust;
  metric: string;
  mode: QuestMode;
  goal: readonly [number, number];
  title: string;
  hint: string;
  reward: QuestReward;
  weight: number;
  param?: QuestParamKind;
  /** Only offered while this real-world event condition is active (E1, ADR-0122). */
  event?: string;
  /** Game systems the quest needs (QUEST_SYSTEM_BITS, onboarding O4, ADR-0128), from its metric. */
  systems: number;
}

export interface Quest {
  /** `d<day>-<slot>` or `w<week>-<slot>`: unique per player per period. */
  id: string;
  period: QuestPeriod;
  /** UTC day index (daily) or quest week index (weekly). */
  periodIndex: number;
  slot: number;
  templateId: string;
  family: QuestFamily;
  trust: QuestTrust;
  /** The resolved counter tag (or tag prefix for distinct). */
  metric: string;
  mode: QuestMode;
  goal: number;
  title: string;
  hint: string;
  reward: QuestReward & {
    eggSpecies: CreatureSpeciesId | null;
    /** Material the claim pays (ADR-0255); null or absent when none. */
    material?: QuestMaterialReward | null;
  };
  /** The filled parameter, when the template has one (a biome, a type or `biome.weather`). */
  param: string | null;
  /** True when this slot was rerolled today. */
  rerolled: boolean;
}

export const QUEST = {
  dailySlots: 3,
  weeklySlots: 3,
  /** Rerolls per player per UTC day (one daily slot, before it is claimed). */
  rerollsPerDay: 1,
  /** A streak day is a UTC day with all three daily quests claimed. */
  streakDays: 7,
  /** Extra reward on every 7th streak day. */
  streakBonus: { shells: 100, energy: 0, xp: 150, tp: 0, egg: true } satisfies QuestReward,
  /** Training points a weekly quest pays on claim (ADR-0141); dailies pay none. */
  weeklyTp: 2,
  /** Most of one material a single claim may pay (ADR-0255). */
  materialRewardCap: 3,
  /** Upper bounds on a server-verified reward (all XP stays under the 200 per-award clamp). */
  serverRewardCap: {
    daily: { shells: 40, energy: 3, xp: 60, tp: 0 },
    weekly: { shells: 100, energy: 4, xp: 150, tp: 3 },
  },
  /** Days of activity counters the server keeps (a week plus slack). */
  activityRetentionDays: 14,
  /** Tags one action may add; counters are capped so a counter row stays small. */
  maxTagsPerNote: 16,
  counterCap: 1000,
} as const;

export const DAY_MS = 24 * 60 * 60 * 1000;

/** UTC day index: the same day as the World Pulse's `state.day.index`. */
export function questDay(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS);
}

/** Quest week index; weeks start on Monday 00:00 UTC (day 0, 1970-01-01, was a Thursday). */
export function questWeek(day: number): number {
  return Math.floor((day + 3) / 7);
}

export function weekStartDay(week: number): number {
  return week * 7 - 3;
}

/** When today's daily quests are replaced (next UTC midnight, aligned with the pulse day). */
export function dailyResetAt(nowMs: number): number {
  return (questDay(nowMs) + 1) * DAY_MS;
}

/** When this week's quests are replaced (next Monday 00:00 UTC). */
export function weeklyResetAt(nowMs: number): number {
  return weekStartDay(questWeek(questDay(nowMs)) + 1) * DAY_MS;
}

// ---------------------------------------------------------------------------
// Templates

const FAMILY_SET = new Set<string>(QUEST_FAMILIES);
const METRIC_RE = /^[a-z0-9._-]+(\{(biome|type|weather)\})?[a-z0-9._-]*$/;
const PLACEHOLDER_RE = /\{(biome|type|weather)\}/;
const EVENT_CONDITION_RE = /^[a-z0-9-]{2,24}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseTemplate(raw: unknown, period: QuestPeriod, where: string): QuestTemplate {
  const fail = (why: string): never => {
    throw new Error(`data/quests.json ${where}: ${why}`);
  };
  if (!isRecord(raw)) {
    return fail("not an object");
  }
  const id = raw.id;
  if (typeof id !== "string" || !/^[a-z0-9-]{2,40}$/.test(id)) {
    return fail("bad id");
  }
  const family = raw.family;
  if (typeof family !== "string" || !FAMILY_SET.has(family)) {
    return fail(`${id}: unknown family`);
  }
  const trust = raw.trust;
  if (trust !== "server") {
    return fail(`${id}: trust must be server`);
  }
  const mode = raw.mode;
  if (mode !== "count" && mode !== "distinct" && mode !== "gauge") {
    return fail(`${id}: bad mode`);
  }
  const metric = raw.metric;
  if (typeof metric !== "string" || !METRIC_RE.test(metric)) {
    return fail(`${id}: bad metric`);
  }
  const param = raw.param;
  if (param !== undefined && param !== "biome" && param !== "type" && param !== "weather") {
    return fail(`${id}: bad param`);
  }
  const placeholder = PLACEHOLDER_RE.exec(metric)?.[1];
  if (placeholder !== param) {
    return fail(`${id}: metric placeholder and param disagree`);
  }
  if (mode === "distinct" && !metric.endsWith(".")) {
    return fail(`${id}: a distinct metric is a tag prefix ending in "."`);
  }
  if (mode === "gauge" && metric !== "hold.hours") {
    return fail(`${id}: the only gauge is hold.hours`);
  }
  if (metric.startsWith("visit.")) {
    return fail(`${id}: quests never read visit.* browsing counters`);
  }
  const goal = raw.goal;
  if (
    !Array.isArray(goal) ||
    goal.length !== 2 ||
    !isCount(goal[0]) ||
    !isCount(goal[1]) ||
    goal[0] < 1 ||
    goal[1] < goal[0]
  ) {
    return fail(`${id}: goal must be [min, max] with 1 <= min <= max`);
  }
  if (mode === "distinct" && goal[1] > WORLD_BIOMES.length && metric.includes("biome")) {
    return fail(`${id}: there are only ${WORLD_BIOMES.length} biomes`);
  }
  const title = raw.title;
  const hint = raw.hint;
  if (typeof title !== "string" || title.length < 3 || title.length > 60) {
    return fail(`${id}: title must be 3-60 characters`);
  }
  if (typeof hint !== "string" || hint.length < 3 || hint.length > 140) {
    return fail(`${id}: hint must be 3-140 characters`);
  }
  const reward = raw.reward;
  const rewardTp = isRecord(reward) && reward.tp !== undefined ? reward.tp : 0;
  if (
    !isRecord(reward) ||
    !isCount(reward.shells) ||
    !isCount(reward.energy) ||
    !isCount(reward.xp) ||
    !isCount(rewardTp) ||
    typeof reward.egg !== "boolean"
  ) {
    return fail(`${id}: bad reward`);
  }
  let material: QuestMaterialReward | null = null;
  if (reward.material !== undefined && reward.material !== null) {
    const rawMaterial = reward.material;
    if (!isRecord(rawMaterial) || typeof rawMaterial.id !== "string") {
      return fail(`${id}: reward.material must be { id, count }`);
    }
    const biomeMaterial = rawMaterial.id === "biome" && param === "biome";
    const rawCount = rawMaterial.count;
    if (
      (!isKnownMaterialId(rawMaterial.id) && !biomeMaterial) ||
      typeof rawCount !== "number" ||
      !Number.isSafeInteger(rawCount) ||
      rawCount < 1 ||
      rawCount > QUEST.materialRewardCap
    ) {
      return fail(
        `${id}: reward.material must be { id, count } with a known material and 1..${QUEST.materialRewardCap}`,
      );
    }
    material = { id: rawMaterial.id, count: rawCount };
  }
  let scroll: "type" | "any" | null = null;
  if (reward.scroll !== undefined && reward.scroll !== null) {
    if (reward.scroll !== "type" && reward.scroll !== "any") {
      return fail(`${id}: reward.scroll must be "type" or "any"`);
    }
    scroll = reward.scroll;
  }
  const cap = QUEST.serverRewardCap[period];
  if (
    reward.shells > cap.shells ||
    reward.energy > cap.energy ||
    reward.xp > cap.xp ||
    rewardTp > cap.tp
  ) {
    return fail(`${id}: reward over the ${period} cap`);
  }
  const weight = raw.weight;
  if (typeof weight !== "number" || !(weight > 0) || weight > 10) {
    return fail(`${id}: weight must be in (0, 10]`);
  }
  const event = raw.event;
  if (event !== undefined && (typeof event !== "string" || !EVENT_CONDITION_RE.test(event))) {
    return fail(`${id}: bad event condition`);
  }
  const systems = metricSystems(metric);
  if (systems === null) {
    return fail(`${id}: metric needs a system in shared/src/onboarding.ts metricSystems`);
  }
  const template: QuestTemplate = {
    id,
    period,
    family: family as QuestFamily,
    trust,
    metric,
    mode,
    goal: [goal[0], goal[1]],
    title,
    hint,
    reward: {
      shells: reward.shells,
      energy: reward.energy,
      xp: reward.xp,
      tp: rewardTp,
      egg: reward.egg,
      material,
      scroll,
    },
    weight,
    systems,
  };
  if (param !== undefined) {
    template.param = param;
  }
  if (event !== undefined) {
    template.event = event;
  }
  return template;
}

/**
 * The templates a player with only `systems` unlocked can get (onboarding O4,
 * ADR-0128). ALL_QUEST_SYSTEMS is no limit: the pool comes back unchanged.
 * Otherwise a template must need only unlocked systems and must have no
 * biome, type or weather parameter, so every starter quest can be done on
 * whatever site the player is on.
 */
export function limitedPool(
  pool: readonly QuestTemplate[],
  systems: number,
): readonly QuestTemplate[] {
  if ((systems & ALL_QUEST_SYSTEMS) === ALL_QUEST_SYSTEMS) {
    return pool;
  }
  return pool.filter((t) => (t.systems & ~systems) === 0 && t.param === undefined);
}

export interface QuestPool {
  daily: readonly QuestTemplate[];
  weekly: readonly QuestTemplate[];
  /** Event-conditioned templates (E1, ADR-0122); offered only while their event is active. */
  event: readonly QuestTemplate[];
}

/** Validates the template file; throws naming the first problem. */
export function parseQuestPool(raw: unknown): QuestPool {
  if (!isRecord(raw) || raw.version !== 1) {
    throw new Error("data/quests.json: version must be 1");
  }
  const out: Record<QuestPeriod, QuestTemplate[]> = { daily: [], weekly: [] };
  const eventTemplates: QuestTemplate[] = [];
  const ids = new Set<string>();
  for (const period of ["daily", "weekly"] as const) {
    const list = raw[period];
    if (!Array.isArray(list)) {
      throw new Error(`data/quests.json: ${period} must be a list`);
    }
    list.forEach((entry, i) => {
      const template = parseTemplate(entry, period, `${period}[${i}]`);
      if (ids.has(template.id)) {
        throw new Error(`data/quests.json: duplicate id ${template.id}`);
      }
      ids.add(template.id);
      out[period].push(template);
    });
    const families = new Set(out[period].map((t) => t.family));
    if (families.size < QUEST.dailySlots + QUEST.rerollsPerDay) {
      throw new Error(`data/quests.json: ${period} needs quests in at least 4 families`);
    }
    // A brand-new player's set (and the daily reroll) must fill from the
    // First Trail's systems alone (onboarding O4, ADR-0128).
    const starterFamilies = new Set(
      limitedPool(out[period], STARTER_QUEST_SYSTEMS).map((t) => t.family),
    );
    const needed = period === "daily" ? QUEST.dailySlots + QUEST.rerollsPerDay : QUEST.weeklySlots;
    if (starterFamilies.size < needed) {
      throw new Error(
        `data/quests.json: ${period} needs starter quests (catch, dex, scout, guard; no biome, type or weather) in at least ${needed} families`,
      );
    }
  }
  const eventList = raw.event;
  if (eventList !== undefined) {
    if (!Array.isArray(eventList)) {
      throw new Error("data/quests.json: event must be a list");
    }
    eventList.forEach((entry, i) => {
      if (!isRecord(entry) || (entry.period !== "daily" && entry.period !== "weekly")) {
        throw new Error(`data/quests.json event[${i}]: period must be daily or weekly`);
      }
      const template = parseTemplate(entry, entry.period, `event[${i}]`);
      if (template.event === undefined) {
        throw new Error(`data/quests.json event[${i}]: missing event condition`);
      }
      if (ids.has(template.id)) {
        throw new Error(`data/quests.json: duplicate id ${template.id}`);
      }
      ids.add(template.id);
      eventTemplates.push(template);
    });
  }
  return { ...out, event: eventTemplates };
}

export const QUEST_POOL: QuestPool = parseQuestPool(questsJson);

export function questTemplate(id: string): QuestTemplate | undefined {
  return (
    QUEST_POOL.daily.find((t) => t.id === id) ??
    QUEST_POOL.weekly.find((t) => t.id === id) ??
    QUEST_POOL.event.find((t) => t.id === id)
  );
}

// ---------------------------------------------------------------------------
// Generation

/** Common (non-signature) weathers of each biome, as `biome.weather` params. */
export const QUEST_WEATHERS: readonly string[] = WORLD_BIOMES.flatMap((biome) =>
  WEATHER_TABLES[biome].filter((w) => !w.signature).map((w) => `${biome}.${w.id}`),
);

function weatherDef(param: string): { biome: BiomeId; name: string } | null {
  const [biome, id] = param.split(".") as [BiomeId, string];
  const def = WEATHER_TABLES[biome]?.find((w) => w.id === id);
  return def ? { biome, name: def.name } : null;
}

function pickWeighted<T extends { weight: number }>(rng: Rng, items: readonly T[]): T | null {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  if (items.length === 0 || total <= 0) {
    return null;
  }
  let roll = rng.nextFloat() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll < 0) {
      return item;
    }
  }
  return items[items.length - 1] ?? null;
}

function pickOne<T>(rng: Rng, items: readonly T[]): T {
  return items[rng.nextInt(0, items.length)] as T;
}

const SINGULARS: Record<string, string> = {
  biomes: "biome",
  challenges: "challenge",
  creatures: "creature",
  dens: "den",
  guards: "guard",
  hours: "hour",
  types: "type",
};

/**
 * Fill a quest title/hint/metric template. At a goal of one the copy reads
 * naturally (#245): "{n} times" becomes "once" and a plural noun after {n}
 * singularises, so no quest ever says "Forage 1 times" or "Catch 1 creatures".
 * Metrics never carry those words, so they fill exactly as before.
 */
function fill(text: string, values: Record<string, string>): string {
  let out = text;
  if (values.n === "1") {
    out = out
      .replace(/\{n\} times\b/g, "once")
      .replace(
        /\{n\} (biomes|challenges|creatures|dens|guards|hours|types)\b/g,
        (_match, noun: string) => `1 ${SINGULARS[noun] ?? noun}`,
      );
  }
  return out.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

/** The material a template pays: a fixed id, or the biome's first forage material. */
function resolveMaterial(template: QuestTemplate, biome: BiomeId): QuestMaterialReward | null {
  const reward = template.reward.material;
  if (!reward) {
    return null;
  }
  if (reward.id !== "biome") {
    return reward;
  }
  const id = biomeForageMaterials(biome)[0]?.id;
  return id ? { id, count: reward.count } : null;
}

/**
 * The biomes a catch quest may point at, given the pulse's abundance
 * (cohesion 5.5, ADR-0598). A biome reads by its common creature — the one a
 * "catch N in the Swamp" quest mostly catches, and the one over-catching
 * marks Scarce. Abundant biomes win outright; with none Abundant, Scarce
 * biomes are left out; when every biome is Scarce (or none is either) there
 * is no steering and the pick is exactly what it was before.
 */
function catchBiomes(abundance: PulseAbundance): readonly BiomeId[] | null {
  const level = (biome: BiomeId) =>
    abundanceLevel(abundance[biome]?.[BIOMES[biome].nativeSpecies] ?? ABUNDANCE.base);
  const abundant = WORLD_BIOMES.filter((biome) => level(biome) === "abundant");
  if (abundant.length > 0) {
    return abundant;
  }
  const notScarce = WORLD_BIOMES.filter((biome) => level(biome) !== "scarce");
  return notScarce.length > 0 && notScarce.length < WORLD_BIOMES.length ? notScarce : null;
}

function instantiate(
  template: QuestTemplate,
  rng: Rng,
  period: QuestPeriod,
  periodIndex: number,
  slot: number,
  rerolled: boolean,
  abundance?: PulseAbundance,
): Quest {
  const goal = rng.nextInt(template.goal[0], template.goal[1] + 1);
  let param: string | null = null;
  let eggBiome: BiomeId = pickOne(rng, WORLD_BIOMES);
  const values: Record<string, string> = { n: String(goal) };
  // Only catch quests read abundance: scouting or guarding a Scarce biome
  // harms nothing, and those quests keep their old picks.
  const steer = template.family === "catch" && abundance ? catchBiomes(abundance) : null;
  if (template.param === "biome") {
    const biome = pickOne(rng, steer ?? WORLD_BIOMES);
    param = biome;
    eggBiome = biome;
    values.biome = biome;
    values.biomeName = BIOMES[biome].name;
  } else if (template.param === "type") {
    const types = steer
      ? TYPE_IDS.filter((type) => steer.includes(TYPE_CHART.types[type].biome))
      : TYPE_IDS;
    const type = pickOne(rng, types.length > 0 ? types : TYPE_IDS) as TypeId;
    const info = TYPE_CHART.types[type];
    param = type;
    eggBiome = info.biome;
    values.type = type;
    values.typeName = info.name;
    values.typeBiomeName = BIOMES[info.biome].name;
  } else if (template.param === "weather") {
    const weathers = steer
      ? QUEST_WEATHERS.filter((weather) => steer.includes(weather.split(".")[0] as BiomeId))
      : QUEST_WEATHERS;
    const weather = pickOne(rng, weathers.length > 0 ? weathers : QUEST_WEATHERS);
    const def = weatherDef(weather) as { biome: BiomeId; name: string };
    param = weather;
    eggBiome = def.biome;
    values.weather = weather;
    values.weatherName = def.name;
    values.biomeName = BIOMES[def.biome].name;
  }
  const prefix = period === "daily" ? "d" : "w";
  return {
    id: `${prefix}${periodIndex}-${slot}`,
    period,
    periodIndex,
    slot,
    templateId: template.id,
    family: template.family,
    trust: template.trust,
    metric: fill(template.metric, values),
    mode: template.mode,
    goal,
    title: fill(template.title, values),
    hint: fill(template.hint, values),
    reward: {
      ...template.reward,
      eggSpecies: template.reward.egg
        ? (BIOMES[eggBiome].nativeSpecies as CreatureSpeciesId)
        : null,
      material: resolveMaterial(template, eggBiome),
    },
    param,
    rerolled,
  };
}

/** Chooses a template whose family is not used yet. */
function chooseTemplate(
  rng: Rng,
  pool: readonly QuestTemplate[],
  usedFamilies: ReadonlySet<QuestFamily>,
  excludeIds: ReadonlySet<string> = new Set(),
  activeEvents: ReadonlySet<string> = new Set(),
): QuestTemplate {
  const candidates = pool.filter(
    (t) =>
      !usedFamilies.has(t.family) &&
      !excludeIds.has(t.id) &&
      (t.event === undefined || activeEvents.has(t.event)),
  );
  const pick = pickWeighted(rng, candidates);
  if (!pick) {
    throw new Error("quest pool cannot fill a set");
  }
  return pick;
}

export function questSeed(
  period: QuestPeriod,
  seed: string,
  playerId: string,
  reroll: number | null,
): string {
  return `quests:v1:${period}:${seed}:${playerId}${reroll === null ? "" : `:reroll:${reroll}`}`;
}

export interface GenerateQuestsInput {
  period: QuestPeriod;
  /** The pulse day seed (daily) or the recorded week seed (weekly). */
  seed: string;
  playerId: string;
  /** UTC day index (daily) or quest week index (weekly). */
  periodIndex: number;
  /** The daily slot rerolled today, if any (weekly sets cannot be rerolled). */
  rerolledSlot?: number | null;
  /** Event condition tags active today (E1, ADR-0122); event templates need theirs. */
  activeEvents?: readonly string[];
  /**
   * Quest systems the player has unlocked (onboarding O4, ADR-0128).
   * Omitted or ALL_QUEST_SYSTEMS: no limit, and the set is exactly what it was
   * before O4.
   */
  systems?: number;
  /**
   * The pulse's species abundance (ADR-0598): catch quests point at Abundant
   * biomes and never at Scarce ones while another biome will do. The server
   * passes the day-start pulse's table, so a day's set never swaps under the
   * player as abundance moves hour to hour. Omitted: the old picks.
   */
  abundance?: PulseAbundance | undefined;
  pool?: QuestPool;
}

/**
 * The player's quests for one period: three quests from three different
 * families (no duplicate quest types in a set). A rerolled slot is drawn again
 * from its own seed, from families the other two slots do not use and never
 * the template it replaced.
 */
export function generateQuests(input: GenerateQuestsInput): Quest[] {
  const fullPool = input.pool ?? QUEST_POOL;
  const activeEvents = new Set(input.activeEvents ?? []);
  const eventPool = fullPool.event.filter(
    (t) => t.period === input.period && t.event !== undefined && activeEvents.has(t.event),
  );
  const pool = limitedPool(
    [...fullPool[input.period], ...eventPool],
    input.systems ?? ALL_QUEST_SYSTEMS,
  );
  const slots = input.period === "daily" ? QUEST.dailySlots : QUEST.weeklySlots;
  const rng = createRng(questSeed(input.period, input.seed, input.playerId, null));
  const used = new Set<QuestFamily>();
  const quests: Quest[] = [];
  for (let slot = 0; slot < slots; slot++) {
    const template = chooseTemplate(rng, pool, used, new Set(), activeEvents);
    used.add(template.family);
    quests.push(
      instantiate(template, rng, input.period, input.periodIndex, slot, false, input.abundance),
    );
  }
  const rerolled = input.period === "daily" ? (input.rerolledSlot ?? null) : null;
  if (rerolled !== null && rerolled >= 0 && rerolled < slots) {
    const old = quests[rerolled] as Quest;
    const others = quests.filter((q) => q.slot !== rerolled);
    const reRng = createRng(questSeed(input.period, input.seed, input.playerId, rerolled));
    const template = chooseTemplate(
      reRng,
      pool,
      new Set([...others.map((q) => q.family), old.family]),
      new Set([old.templateId]),
      activeEvents,
    );
    quests[rerolled] = instantiate(
      template,
      reRng,
      input.period,
      input.periodIndex,
      rerolled,
      true,
      input.abundance,
    );
  }
  return quests;
}

// ---------------------------------------------------------------------------
// Counters and progress

export type QuestCounters = Readonly<Record<string, number>>;

/** Progress toward the goal (0..goal) from a set of counters. */
export function questProgress(
  quest: Pick<Quest, "metric" | "mode" | "goal">,
  counters: QuestCounters,
): number {
  let value = 0;
  if (quest.mode === "distinct") {
    for (const [tag, count] of Object.entries(counters)) {
      if (tag.startsWith(quest.metric) && tag.length > quest.metric.length && count > 0) {
        value += 1;
      }
    }
  } else {
    const raw = counters[quest.metric];
    value = typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
  }
  return Math.min(quest.goal, value);
}

export function isQuestComplete(
  quest: Pick<Quest, "metric" | "mode" | "goal">,
  counters: QuestCounters,
): boolean {
  return questProgress(quest, counters) >= quest.goal;
}

/** Sums several days of counters (a week). */
export function mergeCounters(rows: readonly QuestCounters[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    for (const [tag, count] of Object.entries(row)) {
      if (typeof count === "number" && Number.isFinite(count)) {
        out[tag] = (out[tag] ?? 0) + count;
      }
    }
  }
  return out;
}

/** A server-verified action, as the Worker saw it after the database accepted it. */
export type QuestEvent =
  | {
      kind: "catch";
      caught: boolean;
      biome: BiomeId;
      wilds: boolean;
      phase: PhaseId;
      /** The biome's weather id for the slot (null without a pulse). */
      weather: string | null;
      types: readonly TypeId[];
      rarity: RarityTier;
      shiny: boolean;
      blighted: boolean;
      /** Real-world event condition tags active for this catch (E1, ADR-0122). */
      events?: readonly string[];
    }
  | { kind: "scout" | "guard"; biome: BiomeId; wilds: boolean }
  | { kind: "cleanse"; biome: BiomeId | null; heart: boolean }
  | { kind: "tend" }
  | { kind: "forage"; material: string; biome?: BiomeId }
  | { kind: "trade"; tradeKind: string }
  | { kind: "breed" };

const TAG_RE = /^[a-z0-9._-]{1,64}$/;

export function isQuestTag(tag: unknown): tag is string {
  return typeof tag === "string" && TAG_RE.test(tag);
}

/** The counter tags one verified action adds (each by one). */
export function questTags(event: QuestEvent): string[] {
  const tags: string[] = [];
  switch (event.kind) {
    case "catch": {
      if (event.rarity === "rare") {
        tags.push("spot.rare");
      }
      if (event.shiny) {
        tags.push("spot.shiny");
      }
      if (!event.caught) {
        break;
      }
      tags.push("catch", `catch.biome.${event.biome}`, `catch.phase.${event.phase}`);
      tags.push(event.wilds ? "catch.wilds" : "catch.curated");
      if (event.phase === "dawn" || event.phase === "dusk") {
        tags.push("catch.phase.twilight");
      }
      if (event.weather) {
        tags.push(`catch.weather.${event.biome}.${event.weather}`);
      }
      for (const type of event.types) {
        tags.push(`catch.type.${type}`);
      }
      tags.push(`catch.rarity.${event.rarity}`);
      if (event.rarity !== "common") {
        tags.push("catch.uncommon");
      }
      if (event.rarity === "rare") {
        tags.push("catch.rare");
      }
      if (event.blighted) {
        tags.push("catch.blighted");
      }
      if (event.shiny) {
        tags.push("catch.shiny");
      }
      for (const tag of event.events ?? []) {
        if (/^[a-z0-9-]{2,32}$/.test(tag)) {
          tags.push(`catch.event.${tag}`);
        }
      }
      break;
    }
    case "scout":
    case "guard":
      tags.push(event.kind, `${event.kind}.biome.${event.biome}`);
      if (event.wilds) {
        tags.push(`${event.kind}.wilds`);
      }
      break;
    case "cleanse":
      tags.push("cleanse");
      if (event.biome) {
        tags.push(`cleanse.biome.${event.biome}`);
      }
      if (event.heart) {
        tags.push("cleanse.heart");
      }
      break;
    case "tend":
      tags.push("tend");
      break;
    case "forage":
      tags.push("forage");
      if (/^[a-z0-9-]{2,32}$/.test(event.material)) {
        tags.push(`forage.material.${event.material}`);
      }
      if (event.biome) {
        tags.push(`forage.biome.${event.biome}`);
      }
      break;
    case "trade":
      tags.push("trade");
      if (/^[a-z0-9-]{2,24}$/.test(event.tradeKind)) {
        tags.push(`trade.${event.tradeKind}`);
      }
      break;
    case "breed":
      tags.push("breed");
      break;
  }
  return [...new Set(tags)].filter(isQuestTag).slice(0, QUEST.maxTagsPerNote);
}

// ---------------------------------------------------------------------------
// Streaks

export interface QuestStreak {
  current: number;
  best: number;
  /** UTC day of the last completed streak day, or null. */
  lastDay: number | null;
}

/** The streak after `day` is completed (mirrors quest_claim in migration 0017). */
export function advanceStreak(
  prev: QuestStreak | null,
  day: number,
): QuestStreak & { bonus: boolean } {
  if (prev && prev.lastDay === day) {
    return { ...prev, bonus: false };
  }
  const current = prev && prev.lastDay === day - 1 ? prev.current + 1 : 1;
  return {
    current,
    best: Math.max(prev?.best ?? 0, current),
    lastDay: day,
    bonus: current % QUEST.streakDays === 0,
  };
}

export interface StreakView {
  /** The live streak: 0 when the last streak day was before yesterday. */
  current: number;
  best: number;
  doneToday: boolean;
  /** Streak days until the next bonus, counting today if it is not done yet. */
  toBonus: number;
}

export function streakView(streak: QuestStreak | null, today: number): StreakView {
  const live =
    streak && streak.lastDay !== null && streak.lastDay >= today - 1 ? streak.current : 0;
  const doneToday = streak?.lastDay === today;
  const next = live % QUEST.streakDays;
  return {
    current: live,
    best: streak?.best ?? 0,
    doneToday,
    toBonus: QUEST.streakDays - next,
  };
}
