import ordersJson from "../../../../data/orders.json";
import { TYPE_IDS } from "../../type-chart";
import { STATUS_MAP } from "./statuses";
import {
  BATTLE_WEATHER_IDS,
  isTechniqueId,
  STATUS_IDS,
  TECHNIQUE_MAP,
  TERRAIN_IDS,
  type Technique,
} from "./techniques";

// Orders (gambits) catalogue and parser (creature-depth 10.2, D5/B3, ADR-0117).
// Saved orders are an ordered list of rules checked top-down each turn; the
// engine evaluator lives in engine.ts. Presets in data/orders.json use @ tokens
// resolved from the creature's loadout here, so saved orders always hold
// concrete technique ids.

export type OrderOverexert = "never" | "if-ko";

export type OrderConditionValue = boolean | number | string;

/** One single-key condition object, e.g. { "self.hp.below": 25 }. */
export type OrderCondition = Readonly<Record<string, OrderConditionValue>>;

export type OrderTargetId =
  | "foe.lowestHp"
  | "foe.weakestToThisTechnique"
  | "foe.highestOffense"
  | "foe.thatHitMeLast"
  | "partner"
  | "self";

export interface OrderRule {
  if?: readonly OrderCondition[];
  do: string;
  target?: OrderTargetId;
  overexert?: OrderOverexert;
}

export interface Orders {
  rules: readonly OrderRule[];
  overexert?: OrderOverexert;
}

export type OrderConditionKind =
  "number" | "integer" | "boolean" | "technique" | "type" | "status" | "weather" | "terrain";

export interface OrderConditionDefinition {
  id: string;
  group: "self" | "partner" | "foe" | "field";
  kind: OrderConditionKind;
  values?: readonly number[];
  min?: number;
  max?: number;
  allowNone?: boolean;
  label: string;
}

export interface OrderTargetDefinition {
  id: OrderTargetId;
  label: string;
}

export interface OrderPreset {
  id: string;
  name: string;
  description: string;
  overexert?: OrderOverexert;
  rules: readonly OrderRule[];
}

export interface OrdersData {
  version: number;
  slots: {
    base: number;
    levelUnlocks: readonly number[];
    bondUnlock: number;
    tacticianBonus: number;
    max: number;
  };
  conditions: readonly OrderConditionDefinition[];
  targets: readonly OrderTargetDefinition[];
  specialActions: readonly string[];
  presets: readonly OrderPreset[];
}

export class OrdersDataError extends Error {
  override name = "OrdersDataError";
}

const CONDITION_GROUPS = ["self", "partner", "foe", "field"] as const;
const CONDITION_KINDS: readonly OrderConditionKind[] = [
  "number",
  "integer",
  "boolean",
  "technique",
  "type",
  "status",
  "weather",
  "terrain",
];
const PRESET_TOKENS = ["@strongest-hit", "@best-heal", "@best-support", "@best-status"] as const;
const SPECIAL_ACTIONS = ["rest", "withdraw"] as const;
const OVEREXERT_POLICIES: readonly OrderOverexert[] = ["never", "if-ko"];
const TYPE_SET: ReadonlySet<string> = new Set(TYPE_IDS);
const STATUS_SET: ReadonlySet<string> = new Set(STATUS_IDS);
const WEATHER_SET: ReadonlySet<string> = new Set(BATTLE_WEATHER_IDS);
const TERRAIN_SET: ReadonlySet<string> = new Set(TERRAIN_IDS);
const RULE_KEYS = new Set(["if", "do", "target", "overexert"]);
const ORDER_KEYS = new Set(["rules", "overexert"]);
const MAX_ORDERS_BYTES = 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function dataFail(message: string): never {
  throw new OrdersDataError(`data/orders.json: ${message}`);
}

function isOverexert(value: unknown): value is OrderOverexert {
  return typeof value === "string" && (OVEREXERT_POLICIES as readonly string[]).includes(value);
}

function checkCondition(
  raw: unknown,
  defs: ReadonlyMap<string, OrderConditionDefinition>,
): { ok: true; condition: OrderCondition } | { ok: false; error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: "a condition must be an object" };
  }
  const keys = Object.keys(raw);
  if (keys.length !== 1) {
    return { ok: false, error: "a condition must have exactly one key" };
  }
  const key = keys[0] as string;
  const def = defs.get(key);
  if (!def) {
    return { ok: false, error: `unknown condition ${key}` };
  }
  const value = raw[key];
  switch (def.kind) {
    case "boolean":
      if (typeof value !== "boolean") {
        return { ok: false, error: `${key} needs true or false` };
      }
      break;
    case "number":
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        !(def.values ?? []).includes(value)
      ) {
        return { ok: false, error: `${key} needs one of ${(def.values ?? []).join(", ")}` };
      }
      break;
    case "integer":
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        (def.min !== undefined && value < def.min) ||
        (def.max !== undefined && value > def.max)
      ) {
        return {
          ok: false,
          error: `${key} needs an integer ${def.min ?? 1}-${def.max ?? 999}`,
        };
      }
      break;
    case "technique":
      if (typeof value !== "string" || !isTechniqueId(value)) {
        return { ok: false, error: `${key} needs a known technique id` };
      }
      break;
    case "type":
      if (typeof value !== "string" || !TYPE_SET.has(value)) {
        return { ok: false, error: `${key} needs a known type id` };
      }
      break;
    case "status":
      if (typeof value !== "string" || !STATUS_SET.has(value)) {
        return { ok: false, error: `${key} needs a known status id` };
      }
      break;
    case "weather":
      if (typeof value !== "string" || !WEATHER_SET.has(value)) {
        return { ok: false, error: `${key} needs a known weather id` };
      }
      break;
    case "terrain":
      if (
        typeof value !== "string" ||
        (!TERRAIN_SET.has(value) && !(def.allowNone === true && value === "none"))
      ) {
        return { ok: false, error: `${key} needs a known terrain id` };
      }
      break;
  }
  return { ok: true, condition: { [key]: value } };
}

/** Validates data/orders.json (slots, condition/target catalogue, presets). */
export function parseOrdersData(raw: unknown): OrdersData {
  if (!isRecord(raw)) {
    dataFail("root must be an object");
  }
  const version = raw.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    dataFail("version must be a positive integer");
  }
  const slotsRaw = raw.slots;
  if (!isRecord(slotsRaw)) {
    dataFail("slots must be an object");
  }
  const base = slotsRaw.base;
  const bondUnlock = slotsRaw.bondUnlock;
  const tacticianBonus = slotsRaw.tacticianBonus;
  const max = slotsRaw.max;
  for (const [name, value] of [
    ["base", base],
    ["bondUnlock", bondUnlock],
    ["tacticianBonus", tacticianBonus],
    ["max", max],
  ] as const) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      dataFail(`slots.${name} must be a non-negative integer`);
    }
  }
  if ((base as number) < 1) {
    dataFail("slots.base must be at least 1");
  }
  if (!Array.isArray(slotsRaw.levelUnlocks)) {
    dataFail("slots.levelUnlocks must be a list");
  }
  const levelUnlocks: number[] = [];
  for (const entry of slotsRaw.levelUnlocks) {
    if (typeof entry !== "number" || !Number.isInteger(entry) || entry < 1 || entry > 50) {
      dataFail("slots.levelUnlocks must be levels 1-50");
    }
    if (levelUnlocks.length > 0 && entry <= (levelUnlocks[levelUnlocks.length - 1] as number)) {
      dataFail("slots.levelUnlocks must be increasing");
    }
    levelUnlocks.push(entry);
  }
  const expectedMax = (base as number) + levelUnlocks.length + 1 + (tacticianBonus as number);
  if (max !== expectedMax) {
    dataFail(`slots.max must be ${expectedMax}`);
  }

  if (!Array.isArray(raw.conditions) || raw.conditions.length === 0) {
    dataFail("conditions must be a non-empty list");
  }
  const conditions: OrderConditionDefinition[] = [];
  const conditionMap = new Map<string, OrderConditionDefinition>();
  for (const entry of raw.conditions) {
    if (!isRecord(entry)) {
      dataFail("each condition must be an object");
    }
    const id = entry.id;
    if (typeof id !== "string" || id.length === 0) {
      dataFail("condition id must be a non-empty string");
    }
    if (conditionMap.has(id)) {
      dataFail(`duplicate condition ${id}`);
    }
    if (
      typeof entry.group !== "string" ||
      !(CONDITION_GROUPS as readonly string[]).includes(entry.group)
    ) {
      dataFail(`${id}.group is unknown`);
    }
    if (
      typeof entry.kind !== "string" ||
      !(CONDITION_KINDS as readonly string[]).includes(entry.kind)
    ) {
      dataFail(`${id}.kind is unknown`);
    }
    if (typeof entry.label !== "string" || entry.label.length === 0) {
      dataFail(`${id}.label must be a non-empty string`);
    }
    const def: OrderConditionDefinition = {
      id,
      group: entry.group as OrderConditionDefinition["group"],
      kind: entry.kind as OrderConditionKind,
      label: entry.label,
    };
    if (def.kind === "number") {
      if (!Array.isArray(entry.values) || entry.values.length === 0) {
        dataFail(`${id}.values must be a non-empty list`);
      }
      const values: number[] = [];
      for (const value of entry.values) {
        if (
          typeof value !== "number" ||
          !Number.isInteger(value) ||
          value < 1 ||
          value > 999 ||
          values.includes(value)
        ) {
          dataFail(`${id}.values must be distinct integers 1-999`);
        }
        values.push(value);
      }
      def.values = values;
    } else if (def.kind === "integer") {
      const min = entry.min;
      const maxValue = entry.max;
      if (
        typeof min !== "number" ||
        !Number.isInteger(min) ||
        typeof maxValue !== "number" ||
        !Number.isInteger(maxValue) ||
        min < 1 ||
        maxValue < min
      ) {
        dataFail(`${id} needs integer min/max`);
      }
      def.min = min;
      def.max = maxValue;
    }
    if (entry.allowNone !== undefined) {
      if (typeof entry.allowNone !== "boolean" || def.kind !== "terrain") {
        dataFail(`${id}.allowNone only applies to terrain conditions`);
      }
      def.allowNone = entry.allowNone;
    }
    conditions.push(def);
    conditionMap.set(id, def);
  }

  if (!Array.isArray(raw.targets) || raw.targets.length === 0) {
    dataFail("targets must be a non-empty list");
  }
  const targets: OrderTargetDefinition[] = [];
  const targetMap = new Map<string, OrderTargetDefinition>();
  for (const entry of raw.targets) {
    if (!isRecord(entry)) {
      dataFail("each target must be an object");
    }
    const id = entry.id;
    if (typeof id !== "string" || id.length === 0) {
      dataFail("target id must be a non-empty string");
    }
    if (targetMap.has(id)) {
      dataFail(`duplicate target ${id}`);
    }
    if (typeof entry.label !== "string" || entry.label.length === 0) {
      dataFail(`${id}.label must be a non-empty string`);
    }
    const target: OrderTargetDefinition = { id: id as OrderTargetId, label: entry.label };
    targets.push(target);
    targetMap.set(id, target);
  }

  if (!Array.isArray(raw.specialActions) || raw.specialActions.length === 0) {
    dataFail("specialActions must be a non-empty list");
  }
  const specialActions: string[] = [];
  for (const entry of raw.specialActions) {
    if (
      typeof entry !== "string" ||
      !(SPECIAL_ACTIONS as readonly string[]).includes(entry) ||
      specialActions.includes(entry)
    ) {
      dataFail(`unknown or duplicate special action ${String(entry)}`);
    }
    specialActions.push(entry);
  }

  if (!Array.isArray(raw.presets) || raw.presets.length === 0) {
    dataFail("presets must be a non-empty list");
  }
  const presets: OrderPreset[] = [];
  const presetIds = new Set<string>();
  for (const entry of raw.presets) {
    if (!isRecord(entry)) {
      dataFail("each preset must be an object");
    }
    const id = entry.id;
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]*$/.test(id)) {
      dataFail("preset id must be a lowercase slug");
    }
    if (presetIds.has(id)) {
      dataFail(`duplicate preset ${id}`);
    }
    presetIds.add(id);
    if (typeof entry.name !== "string" || entry.name.length === 0) {
      dataFail(`${id}.name must be a non-empty string`);
    }
    if (typeof entry.description !== "string" || entry.description.length === 0) {
      dataFail(`${id}.description must be a non-empty string`);
    }
    const preset: OrderPreset = {
      id,
      name: entry.name,
      description: entry.description,
      rules: [],
    };
    if (entry.overexert !== undefined) {
      if (!isOverexert(entry.overexert)) {
        dataFail(`${id}.overexert must be never or if-ko`);
      }
      preset.overexert = entry.overexert;
    }
    if (!Array.isArray(entry.rules) || entry.rules.length > (max as number)) {
      dataFail(`${id}.rules must be a list of at most ${max} rules`);
    }
    const rules: OrderRule[] = [];
    for (const ruleRaw of entry.rules) {
      if (!isRecord(ruleRaw)) {
        dataFail(`${id}: each rule must be an object`);
      }
      for (const key of Object.keys(ruleRaw)) {
        if (!RULE_KEYS.has(key)) {
          dataFail(`${id}: unknown rule field ${key}`);
        }
      }
      const action = ruleRaw.do;
      if (typeof action !== "string" || action.length === 0) {
        dataFail(`${id}: rule.do must be a string`);
      }
      const isToken = (PRESET_TOKENS as readonly string[]).includes(action);
      if (!isToken && !specialActions.includes(action) && !isTechniqueId(action)) {
        dataFail(`${id}: unknown action ${action}`);
      }
      const rule: OrderRule = { do: action };
      if (ruleRaw.if !== undefined) {
        if (!Array.isArray(ruleRaw.if)) {
          dataFail(`${id}: rule.if must be a list`);
        }
        const conditions: OrderCondition[] = [];
        for (const conditionRaw of ruleRaw.if) {
          const checked = checkCondition(conditionRaw, conditionMap);
          if (!checked.ok) {
            dataFail(`${id}: ${checked.error}`);
          }
          conditions.push(checked.condition);
        }
        if (conditions.length > 0) {
          rule.if = conditions;
        }
      }
      if (ruleRaw.target !== undefined) {
        if (typeof ruleRaw.target !== "string" || !targetMap.has(ruleRaw.target)) {
          dataFail(`${id}: unknown target ${String(ruleRaw.target)}`);
        }
        rule.target = ruleRaw.target as OrderTargetId;
      }
      if (ruleRaw.overexert !== undefined) {
        if (!isOverexert(ruleRaw.overexert)) {
          dataFail(`${id}: rule.overexert must be never or if-ko`);
        }
        rule.overexert = ruleRaw.overexert;
      }
      rules.push(rule);
    }
    preset.rules = rules;
    presets.push(preset);
  }

  return {
    version,
    slots: {
      base: base as number,
      levelUnlocks,
      bondUnlock: bondUnlock as number,
      tacticianBonus: tacticianBonus as number,
      max: max as number,
    },
    conditions,
    targets,
    specialActions,
    presets,
  };
}

export const ORDERS_DATA: OrdersData = parseOrdersData(ordersJson);
export const ORDER_PRESETS: readonly OrderPreset[] = ORDERS_DATA.presets;

export type OrdersParse = { ok: true; orders: Orders } | { ok: false; error: string };

export interface ParseOrdersOptions {
  maxRules?: number;
  catalogue?: OrdersData;
}

/** Validates saved orders sent by a player or stored on a creature. */
export function parseOrders(raw: unknown, options: ParseOrdersOptions = {}): OrdersParse {
  const catalogue = options.catalogue ?? ORDERS_DATA;
  const maxRules = Math.max(0, Math.floor(options.maxRules ?? catalogue.slots.max));
  if (!isRecord(raw)) {
    return { ok: false, error: "Orders must be an object with a rules list." };
  }
  for (const key of Object.keys(raw)) {
    if (!ORDER_KEYS.has(key)) {
      return { ok: false, error: `Orders has an unknown field: ${key}.` };
    }
  }
  if (!Array.isArray(raw.rules)) {
    return { ok: false, error: "Orders must include a rules list." };
  }
  if (raw.rules.length > maxRules) {
    return {
      ok: false,
      error: `Orders can hold at most ${maxRules} rule${maxRules === 1 ? "" : "s"}.`,
    };
  }
  if (JSON.stringify(raw).length > MAX_ORDERS_BYTES) {
    return { ok: false, error: "Orders must be at most 1 KB." };
  }
  const orders: { rules: OrderRule[]; overexert?: OrderOverexert } = { rules: [] };
  if (raw.overexert !== undefined) {
    if (!isOverexert(raw.overexert)) {
      return { ok: false, error: 'Orders overexert must be "never" or "if-ko".' };
    }
    orders.overexert = raw.overexert;
  }
  const conditionMap = new Map(catalogue.conditions.map((def) => [def.id, def]));
  const targetIds = new Set(catalogue.targets.map((target) => target.id));
  for (let index = 0; index < raw.rules.length; index++) {
    const ruleRaw = raw.rules[index];
    const where = `Rule ${index + 1}`;
    if (!isRecord(ruleRaw)) {
      return { ok: false, error: `${where}: must be an object.` };
    }
    for (const key of Object.keys(ruleRaw)) {
      if (!RULE_KEYS.has(key)) {
        return { ok: false, error: `${where}: unknown field ${key}.` };
      }
    }
    const action = ruleRaw.do;
    if (typeof action !== "string" || action.length === 0) {
      return { ok: false, error: `${where}: do must be an action.` };
    }
    if (action.startsWith("@")) {
      return {
        ok: false,
        error: `${where}: preset token ${action} is not allowed; pick a concrete technique.`,
      };
    }
    if (!catalogue.specialActions.includes(action) && !isTechniqueId(action)) {
      return { ok: false, error: `${where}: unknown action ${action}.` };
    }
    const rule: {
      if?: OrderCondition[];
      do: string;
      target?: OrderTargetId;
      overexert?: OrderOverexert;
    } = {
      do: action,
    };
    if (ruleRaw.if !== undefined) {
      if (!Array.isArray(ruleRaw.if)) {
        return { ok: false, error: `${where}: if must be a list of conditions.` };
      }
      const conditions: OrderCondition[] = [];
      for (const conditionRaw of ruleRaw.if) {
        const checked = checkCondition(conditionRaw, conditionMap);
        if (!checked.ok) {
          return { ok: false, error: `${where}: ${checked.error}.` };
        }
        conditions.push(checked.condition);
      }
      if (conditions.length > 0) {
        rule.if = conditions;
      }
    }
    if (ruleRaw.target !== undefined) {
      if (typeof ruleRaw.target !== "string" || !targetIds.has(ruleRaw.target as OrderTargetId)) {
        return { ok: false, error: `${where}: unknown target ${String(ruleRaw.target)}.` };
      }
      rule.target = ruleRaw.target as OrderTargetId;
    }
    if (ruleRaw.overexert !== undefined) {
      if (!isOverexert(ruleRaw.overexert)) {
        return { ok: false, error: `${where}: overexert must be "never" or "if-ko".` };
      }
      rule.overexert = ruleRaw.overexert;
    }
    orders.rules.push(rule);
  }
  return { ok: true, orders };
}

export interface OrderSlotOptions {
  level: number;
  bond?: number;
  trait?: string;
}

/** Rule slots for a creature: 2 base, +1 at each level unlock, +1 at Bond 60, +1 for Tactician. */
export function maxOrderSlots(
  options: OrderSlotOptions,
  catalogue: OrdersData = ORDERS_DATA,
): number {
  const level = Number.isFinite(options.level) ? Math.max(1, Math.floor(options.level)) : 1;
  let slots = catalogue.slots.base;
  for (const unlock of catalogue.slots.levelUnlocks) {
    if (level >= unlock) {
      slots += 1;
    }
  }
  if ((options.bond ?? 0) >= catalogue.slots.bondUnlock) {
    slots += 1;
  }
  if (options.trait === "tactician") {
    slots += catalogue.slots.tacticianBonus;
  }
  return Math.min(catalogue.slots.max, slots);
}

export const orderSlots = maxOrderSlots;

function loadoutTechs(loadout: readonly string[]): Technique[] {
  const techs: Technique[] = [];
  for (const id of loadout) {
    const tech = TECHNIQUE_MAP.get(id);
    if (tech && !techs.includes(tech)) {
      techs.push(tech);
    }
  }
  return techs;
}

function pickStrongestHit(techs: readonly Technique[]): string | null {
  const damaging = techs.filter((tech) => tech.class !== "status" && tech.power > 0);
  if (damaging.length === 0) {
    return null;
  }
  const best = [...damaging].sort(
    (a, b) => b.power - a.power || a.stamina - b.stamina || techs.indexOf(a) - techs.indexOf(b),
  )[0];
  return best?.id ?? null;
}

function pickBestHeal(techs: readonly Technique[]): string | null {
  let best: Technique | null = null;
  let bestPct = 0;
  for (const tech of techs) {
    let pct = 0;
    for (const effect of tech.effects) {
      if (effect.kind === "heal") {
        pct = Math.max(pct, effect.pct);
      }
    }
    if (
      pct > 0 &&
      (pct > bestPct ||
        (pct === bestPct &&
          best !== null &&
          (tech.stamina < best.stamina ||
            (tech.stamina === best.stamina && techs.indexOf(tech) < techs.indexOf(best)))))
    ) {
      best = tech;
      bestPct = pct;
    }
  }
  return best?.id ?? null;
}

function statusActionScore(tech: Technique): number {
  if (tech.class !== "status") {
    return 0;
  }
  let score = 0;
  for (const effect of tech.effects) {
    if (effect.kind === "status") {
      const def = STATUS_MAP.get(effect.status);
      if (def?.kind === "negative") {
        score += 100;
      }
    } else if (effect.kind === "stage" && effect.delta < 0) {
      score += 60;
    } else if (effect.kind === "taunt") {
      score += 40;
    }
  }
  return score;
}

function pickBestStatus(techs: readonly Technique[]): string | null {
  let best: Technique | null = null;
  let bestScore = 0;
  for (const tech of techs) {
    const score = statusActionScore(tech);
    if (
      score > 0 &&
      (score > bestScore ||
        (score === bestScore &&
          best !== null &&
          (tech.stamina < best.stamina ||
            (tech.stamina === best.stamina && techs.indexOf(tech) < techs.indexOf(best)))))
    ) {
      best = tech;
      bestScore = score;
    }
  }
  return best?.id ?? null;
}

function supportActionScore(tech: Technique): number {
  if (tech.class !== "status") {
    return 0;
  }
  let score = 0;
  for (const effect of tech.effects) {
    switch (effect.kind) {
      case "cover":
        score += 90;
        break;
      case "buff":
        score += 80;
        break;
      case "veil":
        score += 70;
        break;
      case "brace":
        score += 60;
        break;
      case "stage":
        if (effect.delta > 0) {
          score += 50;
        }
        break;
      case "status": {
        const def = STATUS_MAP.get(effect.status);
        if (def?.kind === "positive") {
          score += 45;
        }
        break;
      }
      case "weather":
      case "terrain":
        score += 40;
        break;
      case "cleanse":
        score += 35;
        break;
      case "restore-stamina":
        score += 30;
        break;
      case "hazard":
        score += 25;
        break;
      case "taunt":
        score += 20;
        break;
      case "reset-field":
        score += 15;
        break;
      default:
        break;
    }
  }
  return score;
}

function pickBestSupport(techs: readonly Technique[]): string | null {
  let best: Technique | null = null;
  let bestScore = 0;
  for (const tech of techs) {
    const score = supportActionScore(tech);
    if (
      score > 0 &&
      (score > bestScore ||
        (score === bestScore &&
          best !== null &&
          (tech.stamina < best.stamina ||
            (tech.stamina === best.stamina && techs.indexOf(tech) < techs.indexOf(best)))))
    ) {
      best = tech;
      bestScore = score;
    }
  }
  return best?.id ?? null;
}

function resolvePresetAction(token: string, techs: readonly Technique[]): string | null {
  switch (token) {
    case "@strongest-hit":
      return pickStrongestHit(techs);
    case "@best-heal":
      return pickBestHeal(techs);
    case "@best-status":
      return pickBestStatus(techs);
    case "@best-support":
      return pickBestSupport(techs);
    default:
      return null;
  }
}

function hasGuardianKit(techs: readonly Technique[]): boolean {
  for (const tech of techs) {
    if (supportActionScore(tech) > 0 || pickBestHeal([tech]) !== null) {
      return true;
    }
  }
  return false;
}

function hasTricksterKit(techs: readonly Technique[]): boolean {
  return techs.some((tech) => statusActionScore(tech) > 0);
}

/** Role heuristic used until archetype roles land in B5: support -> guardian, status -> trickster, else brawler. */
export function autoPresetId(loadout: readonly string[]): string {
  const techs = loadoutTechs(loadout);
  if (hasGuardianKit(techs)) {
    return "guardian";
  }
  if (hasTricksterKit(techs)) {
    return "trickster";
  }
  return "brawler";
}

export interface OrdersResolveOptions {
  maxRules?: number;
  catalogue?: OrdersData;
}

/** Resolves a preset's @ tokens from the loadout into concrete saved orders. */
export function ordersForPreset(
  presetId: string,
  loadout: readonly string[],
  options: OrdersResolveOptions = {},
): Orders {
  const catalogue = options.catalogue ?? ORDERS_DATA;
  const preset = catalogue.presets.find((entry) => entry.id === presetId);
  if (!preset) {
    return { rules: [] };
  }
  const techs = loadoutTechs(loadout);
  const rules: OrderRule[] = [];
  for (const template of preset.rules) {
    let action = template.do;
    if (action.startsWith("@")) {
      const resolved = resolvePresetAction(action, techs);
      if (resolved === null) {
        continue;
      }
      action = resolved;
    }
    const rule: OrderRule = { do: action };
    if (template.if && template.if.length > 0) {
      rule.if = template.if.map((condition) => ({ ...condition }));
    }
    if (template.target !== undefined) {
      rule.target = template.target;
    }
    if (template.overexert !== undefined) {
      rule.overexert = template.overexert;
    }
    rules.push(rule);
  }
  const maxRules = Math.max(0, Math.floor(options.maxRules ?? catalogue.slots.max));
  const orders: Orders = { rules: rules.slice(0, maxRules) };
  if (preset.overexert !== undefined) {
    orders.overexert = preset.overexert;
  }
  return orders;
}

/** Suggest orders from the loadout: pick a role preset and resolve its rules. */
export function suggestOrders(
  loadout: readonly string[],
  options: OrdersResolveOptions = {},
): Orders {
  return ordersForPreset(autoPresetId(loadout), loadout, options);
}

/** Saved orders when they have rules; empty or invalid stored orders fall back to suggested orders. */
export function effectiveOrders(
  stored: unknown,
  loadout: readonly string[],
  options: OrdersResolveOptions = {},
): Orders {
  const catalogue = options.catalogue ?? ORDERS_DATA;
  const maxRules = options.maxRules ?? catalogue.slots.max;
  const parsed = parseOrders(stored, { catalogue, maxRules });
  if (parsed.ok && parsed.orders.rules.length > 0) {
    return parsed.orders;
  }
  return suggestOrders(loadout, { catalogue, maxRules });
}
