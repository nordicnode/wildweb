import itemsJson from "../../../../data/items.json";
import traitsJson from "../../../../data/traits.json";
import { TYPE_IDS, type TypeId } from "../../type-chart";
import { PHASE_IDS, type PhaseId } from "../../world/clock";
import {
  BATTLE_STAT_KEYS,
  BATTLE_WEATHER_IDS,
  type BattleStatKey,
  type BattleWeatherId,
  PRIORITY_TIERS,
  type PriorityTier,
  STATUS_IDS,
  type StatusId,
} from "./techniques";

// Battle traits, quirks and held items (ADR-0116, creature-depth 6 / 8 / 12.1).
// data/traits.json holds 24 named Traits + 12 type Adepts and 10 Quirks;
// data/items.json holds 31 held items. Everything is an effect descriptor:
// this module validates the JSON once at load and exposes typed definitions,
// while the engine implements the fixed behaviour of each effect kind.

export const TRAIT_IDS = [
  "warden",
  "raider",
  "pack-leader",
  "spiked-hide",
  "thick-shell",
  "arcane-bark",
  "static-coat",
  "gills",
  "hot-blooded",
  "antifreeze",
  "lightweight",
  "opportunist",
  "avenger",
  "benefactor",
  "resilient",
  "receptive",
  "adaptive",
  "scavenger",
  "second-skin",
  "conserver",
  "sturdy-frame",
  "tactician",
  "hoarder",
  "glowing-core",
  "mire-adept",
  "storm-adept",
  "gilt-adept",
  "ember-adept",
  "crystal-adept",
  "circuit-adept",
  "tide-adept",
  "mind-adept",
  "verdant-adept",
  "feral-adept",
  "gale-adept",
  "frost-adept",
] as const;
export type TraitId = (typeof TRAIT_IDS)[number];

export const QUIRK_IDS = [
  "nocturnal",
  "diurnal",
  "stormborn",
  "stubborn",
  "gentle",
  "hardy-gut",
  "keen-eye",
  "light-sleeper",
  "thrifty",
  "cleansed",
] as const;
export type QuirkId = (typeof QUIRK_IDS)[number];

export const ITEM_IDS = [
  "mire-totem",
  "storm-totem",
  "gilt-totem",
  "ember-totem",
  "crystal-totem",
  "circuit-totem",
  "tide-totem",
  "mind-totem",
  "verdant-totem",
  "feral-totem",
  "gale-totem",
  "frost-totem",
  "stamina-gourd",
  "swift-feather",
  "iron-bark",
  "silk-veil",
  "cleansing-charm",
  "last-leaf",
  "shell-bell",
  "storm-stone",
  "heat-stone",
  "rain-stone",
  "snow-stone",
  "mirror-shard",
  "wardens-banner",
  "siege-horn",
  "berry-pouch",
  "training-weights",
  "lucky-clover",
  "stillstone",
  "bond-ribbon",
] as const;
export type ItemId = (typeof ITEM_IDS)[number];

export interface StageDelta {
  stat: BattleStatKey;
  delta: number;
}

export type PassiveEffect =
  | {
      kind: "start-stages";
      when: "defending" | "attacking";
      stages: StageDelta[];
      group?: string;
    }
  | {
      kind: "start-stage-higher";
      when: "defending" | "attacking";
      stats: BattleStatKey[];
      delta: number;
    }
  | { kind: "start-status"; status: StatusId; turns: number }
  | {
      kind: "aura";
      name: string;
      scope: "partner" | "allies";
      type?: TypeId;
      stat?: BattleStatKey;
      pct: number;
    }
  | { kind: "thorns"; trigger: "physical"; divisor: number }
  | { kind: "thorns-status"; trigger: "physical"; status: StatusId; chance: number }
  | { kind: "damage-taken"; class?: "physical" | "special"; type?: TypeId; pct: number }
  | { kind: "status-immunity"; statuses: StatusId[] }
  | { kind: "weather-stage"; weather: BattleWeatherId; stat: BattleStatKey; delta: number }
  | { kind: "phase-stage"; phase: PhaseId; stat: BattleStatKey; delta: number }
  | { kind: "hit-by-type-stage"; type: TypeId; stat: BattleStatKey; delta: number }
  | {
      kind: "damage-dealt";
      condition: "target-has-negative-status";
      pct: number;
    }
  | { kind: "partner-ko-stages"; stages: StageDelta[] }
  | { kind: "partner-hit-heal"; pct: number }
  | {
      kind: "status-duration";
      statusKind?: "negative" | "positive";
      status?: StatusId;
      delta?: number;
      set?: number;
      min?: number;
    }
  | { kind: "adaptive-type" }
  | { kind: "foe-ko-heal"; divisor: number }
  | { kind: "ignore-first-negative" }
  | { kind: "ignore-first-stage-drop" }
  | { kind: "reflect-first-stage-drop" }
  | { kind: "cost-zero-max"; max: number }
  | { kind: "survive-ko"; fromFullHp: true }
  | { kind: "order-slots"; bonus: number }
  | { kind: "item-boost"; pct: number }
  | { kind: "type-boost"; type: TypeId; pct: number }
  | { kind: "crit-chance"; oneIn: number }
  | { kind: "healing-done"; pct: number }
  | { kind: "status-tick-mod"; status: StatusId; pct: number }
  | { kind: "first-technique-free" }
  | { kind: "stat-mod"; stat: BattleStatKey; pct: number }
  | { kind: "max-stamina"; pct: number }
  | { kind: "weather-turns"; weather: BattleWeatherId; turns: number }
  | { kind: "heal-from-damage"; divisor: number }
  | { kind: "cleanse-first-negative" }
  | { kind: "berry-pouch"; thresholdPct: number; healPct: number }
  | { kind: "priority-override"; from: PriorityTier; rank: number }
  | {
      kind: "progression";
      xpPct?: number;
      tpPct?: number;
      bondPct?: number;
      blocksEvolution?: boolean;
    };

export interface TraitDefinition {
  id: TraitId;
  name: string;
  group: "named" | "adept";
  effects: PassiveEffect[];
  description: string;
}

export interface QuirkDefinition {
  id: QuirkId;
  name: string;
  effects: PassiveEffect[];
  description: string;
}

export interface ItemDefinition {
  id: ItemId;
  name: string;
  effects: PassiveEffect[];
  description: string;
}

export class PassivesDataError extends Error {
  override name = "PassivesDataError";
}

const TYPE_SET: ReadonlySet<string> = new Set(TYPE_IDS);
const STATUS_SET: ReadonlySet<string> = new Set(STATUS_IDS);
const STAT_SET: ReadonlySet<string> = new Set(BATTLE_STAT_KEYS);
const WEATHER_SET: ReadonlySet<string> = new Set(BATTLE_WEATHER_IDS);
const PHASE_SET: ReadonlySet<string> = new Set(PHASE_IDS);
const PRIORITY_SET: ReadonlySet<string> = new Set(PRIORITY_TIERS);
const TRAIT_SET: ReadonlySet<string> = new Set(TRAIT_IDS);
const QUIRK_SET: ReadonlySet<string> = new Set(QUIRK_IDS);
const ITEM_SET: ReadonlySet<string> = new Set(ITEM_IDS);

function fail(message: string): never {
  throw new PassivesDataError(`passives data: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function integerIn(value: unknown, min: number, max: number, where: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    fail(`${where} must be an integer ${min}-${max}, got ${String(value)}`);
  }
  return value;
}

function nonEmptyString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    fail(`${where} must be a non-empty string`);
  }
  return value;
}

function slugString(value: unknown, where: string): string {
  if (typeof value !== "string" || !/^[a-z][a-z0-9-]{1,31}$/.test(value)) {
    fail(`${where} must be a lowercase slug, got ${String(value)}`);
  }
  return value;
}

function statKey(value: unknown, where: string): BattleStatKey {
  if (typeof value !== "string" || !STAT_SET.has(value)) {
    fail(`${where} is not a battle stat: ${String(value)}`);
  }
  return value as BattleStatKey;
}

function typeId(value: unknown, where: string): TypeId {
  if (typeof value !== "string" || !TYPE_SET.has(value)) {
    fail(`${where} is not a type id: ${String(value)}`);
  }
  return value as TypeId;
}

function statusId(value: unknown, where: string): StatusId {
  if (typeof value !== "string" || !STATUS_SET.has(value)) {
    fail(`${where} is not a status id: ${String(value)}`);
  }
  return value as StatusId;
}

function weatherId(value: unknown, where: string): BattleWeatherId {
  if (typeof value !== "string" || !WEATHER_SET.has(value) || value === "clear") {
    fail(`${where} is not a battle weather id: ${String(value)}`);
  }
  return value as BattleWeatherId;
}

function whenValue(value: unknown, where: string): "defending" | "attacking" {
  if (value !== "defending" && value !== "attacking") {
    fail(`${where} must be defending or attacking`);
  }
  return value;
}

function stageList(value: unknown, where: string): StageDelta[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) {
    fail(`${where} must list 1-5 stages`);
  }
  const seen = new Set<string>();
  return value.map((entry, i) => {
    if (!isRecord(entry)) {
      fail(`${where}[${i}] must be an object`);
    }
    const stat = statKey(entry.stat, `${where}[${i}].stat`);
    if (seen.has(stat)) {
      fail(`${where} repeats ${stat}`);
    }
    seen.add(stat);
    const delta = integerIn(entry.delta, -4, 4, `${where}[${i}].delta`);
    if (delta === 0) {
      fail(`${where}[${i}].delta must not be 0`);
    }
    return { stat, delta };
  });
}

function parseEffect(raw: unknown, where: string): PassiveEffect {
  if (!isRecord(raw)) {
    fail(`${where} must be an object`);
  }
  switch (raw.kind) {
    case "start-stages": {
      const effect: Extract<PassiveEffect, { kind: "start-stages" }> = {
        kind: "start-stages",
        when: whenValue(raw.when, `${where}.when`),
        stages: stageList(raw.stages, `${where}.stages`),
      };
      if (raw.group !== undefined) {
        effect.group = slugString(raw.group, `${where}.group`);
      }
      return effect;
    }
    case "start-stage-higher": {
      if (!Array.isArray(raw.stats) || raw.stats.length < 1 || raw.stats.length > 5) {
        fail(`${where}.stats must list 1-5 battle stats`);
      }
      const stats = raw.stats.map((stat, i) => statKey(stat, `${where}.stats[${i}]`));
      if (new Set(stats).size !== stats.length) {
        fail(`${where}.stats repeats a stat`);
      }
      const delta = integerIn(raw.delta, -4, 4, `${where}.delta`);
      if (delta === 0) {
        fail(`${where}.delta must not be 0`);
      }
      return {
        kind: "start-stage-higher",
        when: whenValue(raw.when, `${where}.when`),
        stats,
        delta,
      };
    }
    case "start-status":
      return {
        kind: "start-status",
        status: statusId(raw.status, `${where}.status`),
        turns: integerIn(raw.turns, 1, 10, `${where}.turns`),
      };
    case "aura": {
      const effect: Extract<PassiveEffect, { kind: "aura" }> = {
        kind: "aura",
        name: slugString(raw.name, `${where}.name`),
        scope:
          raw.scope === "partner" || raw.scope === "allies"
            ? raw.scope
            : fail(`${where}.scope must be partner or allies`),
        pct: integerIn(raw.pct, 1, 100, `${where}.pct`),
      };
      if (raw.type !== undefined) {
        effect.type = typeId(raw.type, `${where}.type`);
      }
      if (raw.stat !== undefined) {
        effect.stat = statKey(raw.stat, `${where}.stat`);
      }
      if (effect.type === undefined && effect.stat === undefined) {
        fail(`${where} needs a type or a stat`);
      }
      return effect;
    }
    case "thorns":
      if (raw.trigger !== "physical") {
        fail(`${where}.trigger must be physical`);
      }
      return {
        kind: "thorns",
        trigger: "physical",
        divisor: integerIn(raw.divisor, 2, 32, `${where}.divisor`),
      };
    case "thorns-status":
      if (raw.trigger !== "physical") {
        fail(`${where}.trigger must be physical`);
      }
      return {
        kind: "thorns-status",
        trigger: "physical",
        status: statusId(raw.status, `${where}.status`),
        chance: integerIn(raw.chance, 1, 100, `${where}.chance`),
      };
    case "damage-taken": {
      const effect: Extract<PassiveEffect, { kind: "damage-taken" }> = {
        kind: "damage-taken",
        pct: integerIn(raw.pct, -100, 200, `${where}.pct`),
      };
      if (effect.pct === 0) {
        fail(`${where}.pct must not be 0`);
      }
      if (raw.class !== undefined) {
        if (raw.class !== "physical" && raw.class !== "special") {
          fail(`${where}.class must be physical or special`);
        }
        effect.class = raw.class;
      }
      if (raw.type !== undefined) {
        effect.type = typeId(raw.type, `${where}.type`);
      }
      if (effect.class === undefined && effect.type === undefined) {
        fail(`${where} needs class or type`);
      }
      return effect;
    }
    case "status-immunity": {
      if (!Array.isArray(raw.statuses) || raw.statuses.length < 1) {
        fail(`${where}.statuses must list status ids`);
      }
      const statuses = raw.statuses.map((status, i) => statusId(status, `${where}.statuses[${i}]`));
      if (new Set(statuses).size !== statuses.length) {
        fail(`${where}.statuses repeats a status`);
      }
      return { kind: "status-immunity", statuses };
    }
    case "weather-stage": {
      const delta = integerIn(raw.delta, -4, 4, `${where}.delta`);
      if (delta === 0) {
        fail(`${where}.delta must not be 0`);
      }
      return {
        kind: "weather-stage",
        weather: weatherId(raw.weather, `${where}.weather`),
        stat: statKey(raw.stat, `${where}.stat`),
        delta,
      };
    }
    case "phase-stage": {
      if (typeof raw.phase !== "string" || !PHASE_SET.has(raw.phase)) {
        fail(`${where}.phase is not a phase id: ${String(raw.phase)}`);
      }
      const delta = integerIn(raw.delta, -4, 4, `${where}.delta`);
      if (delta === 0) {
        fail(`${where}.delta must not be 0`);
      }
      return {
        kind: "phase-stage",
        phase: raw.phase as PhaseId,
        stat: statKey(raw.stat, `${where}.stat`),
        delta,
      };
    }
    case "hit-by-type-stage": {
      const delta = integerIn(raw.delta, -4, 4, `${where}.delta`);
      if (delta === 0) {
        fail(`${where}.delta must not be 0`);
      }
      return {
        kind: "hit-by-type-stage",
        type: typeId(raw.type, `${where}.type`),
        stat: statKey(raw.stat, `${where}.stat`),
        delta,
      };
    }
    case "damage-dealt": {
      if (raw.condition !== "target-has-negative-status") {
        fail(`${where}.condition must be target-has-negative-status`);
      }
      return {
        kind: "damage-dealt",
        condition: "target-has-negative-status",
        pct: integerIn(raw.pct, 1, 200, `${where}.pct`),
      };
    }
    case "partner-ko-stages":
      return { kind: "partner-ko-stages", stages: stageList(raw.stages, `${where}.stages`) };
    case "partner-hit-heal":
      return { kind: "partner-hit-heal", pct: integerIn(raw.pct, 1, 100, `${where}.pct`) };
    case "status-duration": {
      const effect: Extract<PassiveEffect, { kind: "status-duration" }> = {
        kind: "status-duration",
      };
      if (raw.statusKind !== undefined) {
        if (raw.statusKind !== "negative" && raw.statusKind !== "positive") {
          fail(`${where}.statusKind must be negative or positive`);
        }
        effect.statusKind = raw.statusKind;
      }
      if (raw.status !== undefined) {
        effect.status = statusId(raw.status, `${where}.status`);
      }
      if (effect.statusKind === undefined && effect.status === undefined) {
        fail(`${where} needs statusKind or status`);
      }
      if (raw.delta !== undefined) {
        const delta = integerIn(raw.delta, -4, 4, `${where}.delta`);
        if (delta === 0) {
          fail(`${where}.delta must not be 0`);
        }
        effect.delta = delta;
      }
      if (raw.set !== undefined) {
        effect.set = integerIn(raw.set, 1, 10, `${where}.set`);
      }
      if ((effect.delta === undefined) === (effect.set === undefined)) {
        fail(`${where} needs exactly one of delta or set`);
      }
      if (raw.min !== undefined) {
        effect.min = integerIn(raw.min, 1, 10, `${where}.min`);
      }
      return effect;
    }
    case "adaptive-type":
      return { kind: "adaptive-type" };
    case "foe-ko-heal":
      return { kind: "foe-ko-heal", divisor: integerIn(raw.divisor, 2, 32, `${where}.divisor`) };
    case "ignore-first-negative":
      return { kind: "ignore-first-negative" };
    case "ignore-first-stage-drop":
      return { kind: "ignore-first-stage-drop" };
    case "reflect-first-stage-drop":
      return { kind: "reflect-first-stage-drop" };
    case "cost-zero-max":
      return { kind: "cost-zero-max", max: integerIn(raw.max, 0, 20, `${where}.max`) };
    case "survive-ko":
      if (raw.fromFullHp !== true) {
        fail(`${where}.fromFullHp must be true`);
      }
      return { kind: "survive-ko", fromFullHp: true };
    case "order-slots":
      return { kind: "order-slots", bonus: integerIn(raw.bonus, 1, 3, `${where}.bonus`) };
    case "item-boost":
      return { kind: "item-boost", pct: integerIn(raw.pct, 1, 200, `${where}.pct`) };
    case "type-boost":
      return {
        kind: "type-boost",
        type: typeId(raw.type, `${where}.type`),
        pct: integerIn(raw.pct, 1, 100, `${where}.pct`),
      };
    case "crit-chance":
      return { kind: "crit-chance", oneIn: integerIn(raw.oneIn, 2, 100, `${where}.oneIn`) };
    case "healing-done":
      return { kind: "healing-done", pct: integerIn(raw.pct, 1, 100, `${where}.pct`) };
    case "status-tick-mod": {
      const pct = integerIn(raw.pct, -100, 100, `${where}.pct`);
      if (pct === 0) {
        fail(`${where}.pct must not be 0`);
      }
      return { kind: "status-tick-mod", status: statusId(raw.status, `${where}.status`), pct };
    }
    case "first-technique-free":
      return { kind: "first-technique-free" };
    case "stat-mod": {
      const pct = integerIn(raw.pct, -100, 100, `${where}.pct`);
      if (pct === 0) {
        fail(`${where}.pct must not be 0`);
      }
      return { kind: "stat-mod", stat: statKey(raw.stat, `${where}.stat`), pct };
    }
    case "max-stamina":
      return { kind: "max-stamina", pct: integerIn(raw.pct, 1, 100, `${where}.pct`) };
    case "weather-turns":
      return {
        kind: "weather-turns",
        weather: weatherId(raw.weather, `${where}.weather`),
        turns: integerIn(raw.turns, 1, 20, `${where}.turns`),
      };
    case "heal-from-damage":
      return {
        kind: "heal-from-damage",
        divisor: integerIn(raw.divisor, 2, 32, `${where}.divisor`),
      };
    case "cleanse-first-negative":
      return { kind: "cleanse-first-negative" };
    case "berry-pouch":
      return {
        kind: "berry-pouch",
        thresholdPct: integerIn(raw.thresholdPct, 1, 100, `${where}.thresholdPct`),
        healPct: integerIn(raw.healPct, 1, 100, `${where}.healPct`),
      };
    case "priority-override": {
      if (typeof raw.from !== "string" || !PRIORITY_SET.has(raw.from)) {
        fail(`${where}.from is not a priority tier: ${String(raw.from)}`);
      }
      return {
        kind: "priority-override",
        from: raw.from as PriorityTier,
        rank: integerIn(raw.rank, 0, 10, `${where}.rank`),
      };
    }
    case "progression": {
      const effect: Extract<PassiveEffect, { kind: "progression" }> = { kind: "progression" };
      let hasField = false;
      for (const key of ["xpPct", "tpPct", "bondPct"] as const) {
        if (raw[key] !== undefined) {
          effect[key] = integerIn(raw[key], 0, 500, `${where}.${key}`);
          hasField = true;
        }
      }
      if (raw.blocksEvolution !== undefined) {
        if (typeof raw.blocksEvolution !== "boolean") {
          fail(`${where}.blocksEvolution must be a boolean`);
        }
        effect.blocksEvolution = raw.blocksEvolution;
        hasField = true;
      }
      if (!hasField) {
        fail(`${where} needs xpPct, tpPct, bondPct or blocksEvolution`);
      }
      return effect;
    }
    default:
      fail(`${where}.kind is unknown: ${String(raw.kind)}`);
  }
}

function effectList(raw: unknown, where: string): PassiveEffect[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 8) {
    fail(`${where} must list 1-8 effects`);
  }
  return raw.map((entry, i) => parseEffect(entry, `${where}[${i}]`));
}

function parseTraitsRaw(raw: unknown): {
  traits: readonly TraitDefinition[];
  quirks: readonly QuirkDefinition[];
} {
  if (!isRecord(raw)) {
    fail("traits root must be an object");
  }
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 1) {
    fail("traits version must be a positive integer");
  }
  if (!Array.isArray(raw.traits)) {
    fail("traits must be an array");
  }
  if (!Array.isArray(raw.quirks)) {
    fail("quirks must be an array");
  }
  const seenTraits = new Set<string>();
  const traits: TraitDefinition[] = [];
  for (const [i, entry] of raw.traits.entries()) {
    const where = `traits[${i}]`;
    if (!isRecord(entry)) {
      fail(`${where} must be an object`);
    }
    if (typeof entry.id !== "string" || !TRAIT_SET.has(entry.id)) {
      fail(`${where}.id is unknown: ${String(entry.id)}`);
    }
    if (seenTraits.has(entry.id)) {
      fail(`${where}.id ${entry.id} is duplicated`);
    }
    if (entry.group !== "named" && entry.group !== "adept") {
      fail(`${where}.group must be named or adept`);
    }
    const name = nonEmptyString(entry.name, `${where}.name`);
    const description = nonEmptyString(entry.description, `${where}.description`);
    const effects = effectList(entry.effects, `${where}.effects`);
    seenTraits.add(entry.id);
    traits.push({
      id: entry.id as TraitId,
      name,
      group: entry.group,
      effects,
      description,
    });
  }
  for (const id of TRAIT_IDS) {
    if (!seenTraits.has(id)) {
      fail(`trait ${id} is missing`);
    }
  }
  const seenQuirks = new Set<string>();
  const quirks: QuirkDefinition[] = [];
  for (const [i, entry] of raw.quirks.entries()) {
    const where = `quirks[${i}]`;
    if (!isRecord(entry)) {
      fail(`${where} must be an object`);
    }
    if (typeof entry.id !== "string" || !QUIRK_SET.has(entry.id)) {
      fail(`${where}.id is unknown: ${String(entry.id)}`);
    }
    if (seenQuirks.has(entry.id)) {
      fail(`${where}.id ${entry.id} is duplicated`);
    }
    const name = nonEmptyString(entry.name, `${where}.name`);
    const description = nonEmptyString(entry.description, `${where}.description`);
    const effects = effectList(entry.effects, `${where}.effects`);
    seenQuirks.add(entry.id);
    quirks.push({ id: entry.id as QuirkId, name, effects, description });
  }
  for (const id of QUIRK_IDS) {
    if (!seenQuirks.has(id)) {
      fail(`quirk ${id} is missing`);
    }
  }
  return { traits, quirks };
}

function parseItemsRaw(raw: unknown): readonly ItemDefinition[] {
  if (!isRecord(raw)) {
    fail("items root must be an object");
  }
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 1) {
    fail("items version must be a positive integer");
  }
  if (!Array.isArray(raw.items)) {
    fail("items must be an array");
  }
  const seen = new Set<string>();
  const items: ItemDefinition[] = [];
  for (const [i, entry] of raw.items.entries()) {
    const where = `items[${i}]`;
    if (!isRecord(entry)) {
      fail(`${where} must be an object`);
    }
    if (typeof entry.id !== "string" || !ITEM_SET.has(entry.id)) {
      fail(`${where}.id is unknown: ${String(entry.id)}`);
    }
    if (seen.has(entry.id)) {
      fail(`${where}.id ${entry.id} is duplicated`);
    }
    const name = nonEmptyString(entry.name, `${where}.name`);
    const description = nonEmptyString(entry.description, `${where}.description`);
    const effects = effectList(entry.effects, `${where}.effects`);
    seen.add(entry.id);
    items.push({ id: entry.id as ItemId, name, effects, description });
  }
  for (const id of ITEM_IDS) {
    if (!seen.has(id)) {
      fail(`item ${id} is missing`);
    }
  }
  return items;
}

/** Validates raw traits/quirks JSON (data/traits.json shape). */
export function parseTraits(raw: unknown): {
  traits: readonly TraitDefinition[];
  quirks: readonly QuirkDefinition[];
} {
  return parseTraitsRaw(raw);
}

/** Validates raw items JSON (data/items.json shape). */
export function parseItems(raw: unknown): readonly ItemDefinition[] {
  return parseItemsRaw(raw);
}

const PARSED_TRAITS = parseTraitsRaw(traitsJson);
export const TRAITS: readonly TraitDefinition[] = PARSED_TRAITS.traits;
export const QUIRKS: readonly QuirkDefinition[] = PARSED_TRAITS.quirks;
export const ITEMS: readonly ItemDefinition[] = parseItemsRaw(itemsJson);

const TRAIT_BY_ID: ReadonlyMap<string, TraitDefinition> = new Map(
  TRAITS.map((trait) => [trait.id, trait] as const),
);
const QUIRK_BY_ID: ReadonlyMap<string, QuirkDefinition> = new Map(
  QUIRKS.map((quirk) => [quirk.id, quirk] as const),
);
const ITEM_BY_ID: ReadonlyMap<string, ItemDefinition> = new Map(
  ITEMS.map((item) => [item.id, item] as const),
);

export const TRAIT_MAP: ReadonlyMap<string, TraitDefinition> = TRAIT_BY_ID;
export const QUIRK_MAP: ReadonlyMap<string, QuirkDefinition> = QUIRK_BY_ID;
export const ITEM_MAP: ReadonlyMap<string, ItemDefinition> = ITEM_BY_ID;

export function getTrait(id: string): TraitDefinition | undefined {
  return TRAIT_BY_ID.get(id);
}

export function getQuirk(id: string): QuirkDefinition | undefined {
  return QUIRK_BY_ID.get(id);
}

export function getItem(id: string): ItemDefinition | undefined {
  return ITEM_BY_ID.get(id);
}

export function isTraitId(value: unknown): value is TraitId {
  return typeof value === "string" && TRAIT_BY_ID.has(value);
}

export function isQuirkId(value: unknown): value is QuirkId {
  return typeof value === "string" && QUIRK_BY_ID.has(value);
}

export function isItemId(value: unknown): value is ItemId {
  return typeof value === "string" && ITEM_BY_ID.has(value);
}
