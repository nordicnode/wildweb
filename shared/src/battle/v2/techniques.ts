import techniquesJson from "../../../../data/techniques.json";
import { type AttackTypeId, TYPE_IDS, type TypeId } from "../../type-chart";

// Battle engine v2 content: techniques (ADR-0113/0114, creature-depth 5.5 /
// 12.1). All 80 launch techniques live in data/techniques.json; effects are
// descriptors, not code: the engine has a fixed vocabulary of effect kinds and
// the data combines them. This module validates the bundled JSON once at load
// (throwing on the first problem) and exposes typed lookups.

export type TechniqueClass = "physical" | "special" | "status";
export type PriorityTier = "swift" | "quick" | "normal" | "slow";
export type TargetKind = "1F" | "2F" | "SELF" | "ALLY" | "SIDE" | "FSIDE" | "FLD";
/** Battle stats that stages, buffs and statuses can touch (not Vigor or Stamina). */
export type BattleStatKey = "bite" | "guard" | "spark" | "ward" | "wits";

export const PRIORITY_TIERS: readonly PriorityTier[] = ["swift", "quick", "normal", "slow"];
export const TARGET_KINDS: readonly TargetKind[] = [
  "1F",
  "2F",
  "SELF",
  "ALLY",
  "SIDE",
  "FSIDE",
  "FLD",
];
export const TECHNIQUE_CLASSES: readonly TechniqueClass[] = ["physical", "special", "status"];
export const BATTLE_STAT_KEYS: readonly BattleStatKey[] = [
  "bite",
  "guard",
  "spark",
  "ward",
  "wits",
];

/** Battle weathers a technique can set (design 7.5). Ambient weather maps to one of these. */
export const BATTLE_WEATHER_IDS = [
  "drizzle",
  "thunderhead",
  "swelter",
  "snow",
  "gusts",
  "haze",
  "shimmer",
  "clear",
] as const;
export type BattleWeatherId = (typeof BATTLE_WEATHER_IDS)[number];

/** Terrain a technique can set (design 7.6). */
export const TERRAIN_IDS = [
  "mirefield",
  "gilded-floor",
  "glowcave",
  "tidepool",
  "overgrowth",
  "windswept",
] as const;
export type TerrainId = (typeof TERRAIN_IDS)[number];

/** Veils and hazards a technique can place (design 7.4). */
export const VEIL_IDS = ["facet-wall", "firewall", "tailwind"] as const;
export type VeilId = (typeof VEIL_IDS)[number];
export const HAZARD_IDS = ["shardfield"] as const;
export type HazardId = (typeof HAZARD_IDS)[number];

/** Every status id in design 7.7 (the twelve signature statuses match ADR-0035). */
export const STATUS_IDS = [
  "poisoned",
  "shocked",
  "tarnished",
  "scorched",
  "fractured",
  "glitched",
  "soaked",
  "asleep",
  "snared",
  "rattled",
  "buffeted",
  "chilled",
  "frozen",
  "winded",
  "blighted",
  "regenerating",
  "invigorated",
  "evading",
  "warded",
  "focused",
  "alert",
] as const;
export type StatusId = (typeof STATUS_IDS)[number];

/** Where an effect lands: the technique's target (default), the user, its allies or its foes. */
export type EffectTarget = "target" | "self" | "allies" | "foes";

/** Conditions for a conditional power boost (Psyche Crush, Avalanche, Pack Hunt). */
export type PowerCondition =
  "target-has-negative-status" | "user-hit-this-turn" | "ally-hit-target-this-turn";

export const POWER_CONDITIONS: readonly PowerCondition[] = [
  "target-has-negative-status",
  "user-hit-this-turn",
  "ally-hit-target-this-turn",
];

export type TechniqueEffect =
  | {
      kind: "status";
      status: StatusId;
      /** Percent chance 1-100; omitted means always. */
      chance?: number;
      /** Turns override; omitted uses the status default from statuses.json. */
      turns?: number;
      /** Only applies when the target already has this status (e.g. Chain Lightning). */
      ifTargetHasStatus?: StatusId;
      target?: EffectTarget;
    }
  | { kind: "stage"; stat: BattleStatKey; delta: number; target?: EffectTarget }
  | { kind: "terrain"; set: TerrainId; turns: number }
  | { kind: "weather"; set: BattleWeatherId; turns: number }
  | {
      kind: "buff";
      name: string;
      pct: number;
      turns: number;
      type?: TypeId;
      stat?: BattleStatKey;
      consumeOnUse?: boolean;
      target?: EffectTarget;
    }
  | { kind: "drain"; pct: number }
  | { kind: "high-crit" }
  | { kind: "recoil"; divisor: number }
  | { kind: "steal-stage" }
  | { kind: "veil"; name: VeilId; turns: number }
  | { kind: "hazard"; name: HazardId }
  | { kind: "heal"; pct: number; target?: EffectTarget }
  | { kind: "cleanse"; count?: number; all?: boolean; target?: EffectTarget }
  | { kind: "multi-hit"; hits: number }
  | { kind: "conditional-power"; pct: number; if: PowerCondition }
  | { kind: "break"; removes: readonly ("brace" | "evading")[] }
  | { kind: "brace" }
  | { kind: "cover" }
  | { kind: "taunt"; turns: number }
  | { kind: "reset-field" }
  | { kind: "restore-stamina"; pct: number };

/** Synergy bonus when the partner on the field has `partnerType` (design 5.3, applied from B4). */
export interface TechniqueSynergy {
  partnerType: TypeId;
  /** Replaces the base power when active (e.g. Chain Lightning 55 -> 75). */
  power?: number;
  /** Percent power boost when active (e.g. Forge Strike +20%). */
  powerPct?: number;
  /** Extra condition for the power bonus (Pack Hunt). */
  condition?: PowerCondition;
  /** Heal percentage of damage dealt when active (e.g. Leech Mire 50 -> 75). */
  healPct?: number;
  /** Extra effects when active. */
  effects?: readonly TechniqueEffect[];
  /** Replace the base effects when active (Brine Spray: Chilled instead of Soaked). */
  replaceEffects?: readonly TechniqueEffect[];
  /** Named engine flags when active (e.g. "ignore-guard-stages"). */
  flags?: readonly string[];
}

export interface Technique {
  id: string;
  name: string;
  type: AttackTypeId;
  class: TechniqueClass;
  /** 0 for status techniques. */
  power: number;
  stamina: number;
  priority: PriorityTier;
  target: TargetKind;
  /** Turns before reuse; 0 means no cooldown. */
  cooldown: number;
  /** Percent 1-100. */
  accuracy: number;
  effects: readonly TechniqueEffect[];
  synergy: TechniqueSynergy | null;
}

export class TechniqueDataError extends Error {
  override name = "TechniqueDataError";
}

const ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const STATUS_SET: ReadonlySet<string> = new Set(STATUS_IDS);
const TYPE_SET: ReadonlySet<string> = new Set(TYPE_IDS);
const EFFECT_TARGETS: readonly EffectTarget[] = ["target", "self", "allies", "foes"];
const BREAK_REMOVES = ["brace", "evading"] as const;

/** Launch technique ids in design order (design 5.5; 1-40 in B1, 1-80 from B2). */
export const LAUNCH_TECHNIQUE_ORDER: readonly string[] = [
  "sludge-spit",
  "mudslap",
  "bog-surge",
  "miasma",
  "mirefield",
  "leech-mire",
  "zap",
  "static-claw",
  "thunderclap",
  "charge-up",
  "chain-lightning",
  "storm-call",
  "coin-toss",
  "gilded-edge",
  "golden-ram",
  "haggle",
  "gilded-guard",
  "ransom",
  "ember-flick",
  "flame-rush",
  "blaze-wave",
  "kindle",
  "heatwave",
  "forge-strike",
  "shard-shot",
  "prism-beam",
  "crystal-lance",
  "facet-wall",
  "shardfield",
  "resonance",
  "ping",
  "overclock",
  "data-burst",
  "firewall",
  "bug-out",
  "patch",
  "splash-jet",
  "undertow",
  "tsunami",
  "drizzle-call",
  "tidal-mend",
  "brine-spray",
  "mind-prod",
  "lull",
  "psyche-crush",
  "insight",
  "meditate",
  "chorus",
  "vine-lash",
  "thorn-barrage",
  "canopy-crash",
  "overgrowth",
  "snare-roots",
  "spore-cloud",
  "swipe",
  "pounce",
  "maul",
  "howl",
  "menace",
  "pack-hunt",
  "gust",
  "wing-slice",
  "cyclone",
  "tailwind",
  "updraft",
  "gale-shear",
  "frost-nip",
  "ice-fang",
  "avalanche",
  "snowfall",
  "hoarfrost-armor",
  "glacier-breath",
  "tackle",
  "feint-strike",
  "brace",
  "cover",
  "taunt",
  "purify",
  "still-air",
  "second-wind",
];

function fail(message: string): never {
  throw new TechniqueDataError(`data/techniques.json: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTypeId(value: unknown): value is TypeId {
  return typeof value === "string" && TYPE_SET.has(value);
}

function isAttackType(value: unknown): value is AttackTypeId {
  return isTypeId(value) || value === "plain" || value === "blight";
}

function isStatusId(value: unknown): value is StatusId {
  return typeof value === "string" && STATUS_SET.has(value);
}

function oneOf<T extends string>(value: unknown, list: readonly T[]): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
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

function parseEffectTarget(raw: unknown, where: string): EffectTarget | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!oneOf(raw, EFFECT_TARGETS)) {
    fail(`${where}.target must be one of ${EFFECT_TARGETS.join(", ")}`);
  }
  return raw;
}

function parseEffect(raw: unknown, where: string): TechniqueEffect {
  if (!isRecord(raw)) {
    fail(`${where} must be an object`);
  }
  const kind = raw.kind;
  switch (kind) {
    case "status": {
      if (!isStatusId(raw.status)) {
        fail(`${where}.status is unknown: ${String(raw.status)}`);
      }
      const effect: Extract<TechniqueEffect, { kind: "status" }> = {
        kind: "status",
        status: raw.status,
      };
      if (raw.chance !== undefined) {
        effect.chance = integerIn(raw.chance, 1, 100, `${where}.chance`);
      }
      if (raw.turns !== undefined) {
        effect.turns = integerIn(raw.turns, 0, 10, `${where}.turns`);
      }
      if (raw.ifTargetHasStatus !== undefined) {
        if (!isStatusId(raw.ifTargetHasStatus)) {
          fail(`${where}.ifTargetHasStatus is unknown: ${String(raw.ifTargetHasStatus)}`);
        }
        effect.ifTargetHasStatus = raw.ifTargetHasStatus;
      }
      const target = parseEffectTarget(raw.target, where);
      if (target) effect.target = target;
      return effect;
    }
    case "stage": {
      if (!oneOf(raw.stat, BATTLE_STAT_KEYS)) {
        fail(`${where}.stat must be one of ${BATTLE_STAT_KEYS.join(", ")}`);
      }
      const delta = integerIn(raw.delta, -4, 4, `${where}.delta`);
      if (delta === 0) {
        fail(`${where}.delta must not be 0`);
      }
      const effect: Extract<TechniqueEffect, { kind: "stage" }> = {
        kind: "stage",
        stat: raw.stat,
        delta,
      };
      const target = parseEffectTarget(raw.target, where);
      if (target) effect.target = target;
      return effect;
    }
    case "terrain": {
      if (!oneOf(raw.set, TERRAIN_IDS)) {
        fail(`${where}.set is unknown terrain: ${String(raw.set)}`);
      }
      return {
        kind: "terrain",
        set: raw.set,
        turns: integerIn(raw.turns, 1, 10, `${where}.turns`),
      };
    }
    case "weather": {
      if (!oneOf(raw.set, BATTLE_WEATHER_IDS)) {
        fail(`${where}.set is unknown weather: ${String(raw.set)}`);
      }
      return {
        kind: "weather",
        set: raw.set,
        turns: integerIn(raw.turns, 1, 10, `${where}.turns`),
      };
    }
    case "buff": {
      const name = nonEmptyString(raw.name, `${where}.name`);
      const effect: Extract<TechniqueEffect, { kind: "buff" }> = {
        kind: "buff",
        name,
        pct: integerIn(raw.pct, 1, 200, `${where}.pct`),
        turns: integerIn(raw.turns, 1, 10, `${where}.turns`),
      };
      if (raw.type !== undefined) {
        if (!isTypeId(raw.type)) {
          fail(`${where}.type must be a creature type id`);
        }
        effect.type = raw.type;
      }
      if (raw.stat !== undefined) {
        if (!oneOf(raw.stat, BATTLE_STAT_KEYS)) {
          fail(`${where}.stat must be one of ${BATTLE_STAT_KEYS.join(", ")}`);
        }
        effect.stat = raw.stat;
      }
      if (raw.consumeOnUse !== undefined) {
        if (typeof raw.consumeOnUse !== "boolean") {
          fail(`${where}.consumeOnUse must be a boolean`);
        }
        effect.consumeOnUse = raw.consumeOnUse;
      }
      const target = parseEffectTarget(raw.target, where);
      if (target) effect.target = target;
      return effect;
    }
    case "drain":
      return { kind: "drain", pct: integerIn(raw.pct, 1, 100, `${where}.pct`) };
    case "high-crit":
      return { kind: "high-crit" };
    case "recoil":
      return { kind: "recoil", divisor: integerIn(raw.divisor, 2, 16, `${where}.divisor`) };
    case "steal-stage":
      return { kind: "steal-stage" };
    case "veil": {
      if (!oneOf(raw.name, VEIL_IDS)) {
        fail(`${where}.name is unknown veil: ${String(raw.name)}`);
      }
      return {
        kind: "veil",
        name: raw.name,
        turns: integerIn(raw.turns, 1, 10, `${where}.turns`),
      };
    }
    case "hazard": {
      if (!oneOf(raw.name, HAZARD_IDS)) {
        fail(`${where}.name is unknown hazard: ${String(raw.name)}`);
      }
      return { kind: "hazard", name: raw.name };
    }
    case "heal": {
      const effect: Extract<TechniqueEffect, { kind: "heal" }> = {
        kind: "heal",
        pct: integerIn(raw.pct, 1, 100, `${where}.pct`),
      };
      const target = parseEffectTarget(raw.target, where);
      if (target) effect.target = target;
      return effect;
    }
    case "cleanse": {
      const all = raw.all === true;
      const count =
        raw.count === undefined ? undefined : integerIn(raw.count, 1, 4, `${where}.count`);
      if (!all && count === undefined) {
        fail(`${where} needs count or all`);
      }
      const effect: Extract<TechniqueEffect, { kind: "cleanse" }> = { kind: "cleanse" };
      if (all) {
        effect.all = true;
      } else if (count !== undefined) {
        effect.count = count;
      }
      const target = parseEffectTarget(raw.target, where);
      if (target) effect.target = target;
      return effect;
    }
    case "multi-hit":
      return { kind: "multi-hit", hits: integerIn(raw.hits, 2, 5, `${where}.hits`) };
    case "conditional-power": {
      if (!oneOf(raw.if, POWER_CONDITIONS)) {
        fail(`${where}.if must be one of ${POWER_CONDITIONS.join(", ")}`);
      }
      return {
        kind: "conditional-power",
        pct: integerIn(raw.pct, 1, 200, `${where}.pct`),
        if: raw.if,
      };
    }
    case "break": {
      if (!Array.isArray(raw.removes) || raw.removes.length === 0) {
        fail(`${where}.removes must be a non-empty array`);
      }
      const removes: Array<"brace" | "evading"> = [];
      for (const entry of raw.removes) {
        if (!oneOf(entry, BREAK_REMOVES)) {
          fail(`${where}.removes has unknown entry ${String(entry)}`);
        }
        if (!removes.includes(entry)) {
          removes.push(entry);
        }
      }
      return { kind: "break", removes };
    }
    case "brace":
      return { kind: "brace" };
    case "cover":
      return { kind: "cover" };
    case "taunt":
      return { kind: "taunt", turns: integerIn(raw.turns, 1, 4, `${where}.turns`) };
    case "reset-field":
      return { kind: "reset-field" };
    case "restore-stamina":
      return { kind: "restore-stamina", pct: integerIn(raw.pct, 1, 100, `${where}.pct`) };
    default:
      fail(`${where}.kind is unknown: ${String(kind)}`);
  }
}

function parseEffects(raw: unknown, where: string): TechniqueEffect[] {
  if (!Array.isArray(raw)) {
    fail(`${where} must be an array`);
  }
  return raw.map((entry, i) => parseEffect(entry, `${where}[${i}]`));
}

function parseSynergy(raw: unknown, where: string): TechniqueSynergy | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (!isRecord(raw)) {
    fail(`${where} must be an object or null`);
  }
  if (!isTypeId(raw.partnerType)) {
    fail(`${where}.partnerType must be a creature type id`);
  }
  const synergy: TechniqueSynergy = { partnerType: raw.partnerType };
  if (raw.power !== undefined) {
    synergy.power = integerIn(raw.power, 1, 200, `${where}.power`);
  }
  if (raw.powerPct !== undefined) {
    synergy.powerPct = integerIn(raw.powerPct, 1, 200, `${where}.powerPct`);
  }
  if (raw.condition !== undefined) {
    if (!oneOf(raw.condition, POWER_CONDITIONS)) {
      fail(`${where}.condition must be one of ${POWER_CONDITIONS.join(", ")}`);
    }
    synergy.condition = raw.condition;
  }
  if (raw.healPct !== undefined) {
    synergy.healPct = integerIn(raw.healPct, 1, 100, `${where}.healPct`);
  }
  if (raw.effects !== undefined) {
    synergy.effects = parseEffects(raw.effects, `${where}.effects`);
  }
  if (raw.replaceEffects !== undefined) {
    synergy.replaceEffects = parseEffects(raw.replaceEffects, `${where}.replaceEffects`);
  }
  if (raw.flags !== undefined) {
    if (!Array.isArray(raw.flags) || raw.flags.some((flag) => typeof flag !== "string")) {
      fail(`${where}.flags must be a list of strings`);
    }
    synergy.flags = [...(raw.flags as string[])];
  }
  if (
    synergy.power === undefined &&
    synergy.powerPct === undefined &&
    synergy.healPct === undefined &&
    (synergy.effects === undefined || synergy.effects.length === 0) &&
    (synergy.replaceEffects === undefined || synergy.replaceEffects.length === 0) &&
    (synergy.flags === undefined || synergy.flags.length === 0)
  ) {
    fail(`${where} needs at least one bonus`);
  }
  return synergy;
}

/** Validates raw technique JSON and returns typed techniques in data order. */
export function parseTechniques(raw: unknown): readonly Technique[] {
  if (!isRecord(raw)) {
    fail("root must be an object");
  }
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 1) {
    fail("version must be a positive integer");
  }
  if (!Array.isArray(raw.techniques)) {
    fail("techniques must be an array");
  }
  const seen = new Set<string>();
  const out: Technique[] = [];
  for (const [i, entry] of raw.techniques.entries()) {
    const where = `techniques[${i}]`;
    if (!isRecord(entry)) {
      fail(`${where} must be an object`);
    }
    const id = entry.id;
    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      fail(`${where}.id must match ${ID_PATTERN}`);
    }
    if (seen.has(id)) {
      fail(`${where}.id ${id} is duplicated`);
    }
    seen.add(id);
    const name = nonEmptyString(entry.name, `${where}.name`);
    if (!isAttackType(entry.type)) {
      fail(`${where}.type is unknown: ${String(entry.type)}`);
    }
    if (!oneOf(entry.class, TECHNIQUE_CLASSES)) {
      fail(`${where}.class must be one of ${TECHNIQUE_CLASSES.join(", ")}`);
    }
    const power = integerIn(entry.power, 0, 200, `${where}.power`);
    if (entry.class === "status" && power !== 0) {
      fail(`${where} is a status technique and must have power 0`);
    }
    if (entry.class !== "status" && power < 1) {
      fail(`${where} is a damaging technique and needs power >= 1`);
    }
    const stamina = integerIn(entry.stamina, 0, 50, `${where}.stamina`);
    if (!oneOf(entry.priority, PRIORITY_TIERS)) {
      fail(`${where}.priority must be one of ${PRIORITY_TIERS.join(", ")}`);
    }
    if (!oneOf(entry.target, TARGET_KINDS)) {
      fail(`${where}.target must be one of ${TARGET_KINDS.join(", ")}`);
    }
    if (entry.class !== "status" && entry.target !== "1F" && entry.target !== "2F") {
      fail(`${where} is damaging and must target 1F or 2F`);
    }
    const cooldown = integerIn(entry.cooldown, 0, 10, `${where}.cooldown`);
    const accuracy =
      entry.accuracy === undefined ? 100 : integerIn(entry.accuracy, 1, 100, `${where}.accuracy`);
    const effects = parseEffects(entry.effects ?? [], `${where}.effects`);
    const synergy = parseSynergy(entry.synergy ?? null, `${where}.synergy`);
    if (entry.priority === "swift" && entry.class !== "status" && power > 30) {
      fail(`${where} is a Swift damaging technique and must stay at 30 power or less`);
    }
    out.push({
      id,
      name,
      type: entry.type,
      class: entry.class,
      power,
      stamina,
      priority: entry.priority,
      target: entry.target,
      cooldown,
      accuracy,
      effects,
      synergy,
    });
  }
  return out;
}

/** The bundled, validated techniques. Throws at import if data/techniques.json is invalid. */
export const TECHNIQUES: readonly Technique[] = parseTechniques(techniquesJson);

/** Technique ids in design order (the 80 launch techniques). */
export const TECHNIQUE_IDS: readonly string[] = TECHNIQUES.map((t) => t.id);

const BY_ID = new Map(TECHNIQUES.map((t) => [t.id, t]));

export function getTechnique(id: string): Technique | undefined {
  return BY_ID.get(id);
}

export function isTechniqueId(value: unknown): boolean {
  return typeof value === "string" && BY_ID.has(value);
}

/** Content version string recorded with a battle input (design 12.3). */
export const BATTLE_CONTENT_VERSION = `battle-v2:techniques-${TECHNIQUES.length}`;

/** The technique map of the bundled content (also used by custom test bundles). */
export const TECHNIQUE_MAP: ReadonlyMap<string, Technique> = BY_ID;
