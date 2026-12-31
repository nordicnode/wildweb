import statusesJson from "../../../../data/statuses.json";
import { TYPE_IDS, type TypeId } from "../../type-chart";
import {
  BATTLE_STAT_KEYS,
  BATTLE_WEATHER_IDS,
  type BattleStatKey,
  type BattleWeatherId,
  STATUS_IDS,
  type StatusId,
} from "./techniques";

// Battle statuses (ADR-0115, creature-depth 7.7 / 12.1). data/statuses.json
// holds all 21 status ids (the twelve signature statuses plus Frozen and the
// battle-only ones); this module validates the JSON once at load and exposes
// typed definitions. The engine implements the fixed behaviour of each status
// id while durations, tick divisors, stat modifiers, immunities and weather
// interactions come from the data.

export type StatusKind = "negative" | "positive";

export const STATUS_FLAGS = [
  "actsLast",
  "cannotAct",
  "canRest",
  "wakesOnDamage",
  "restOnly",
  "healingHalved",
  "randomStageDrop",
  "staminaCostUp",
  "staminaCostDown",
  "disableSynergy",
  "disableItem",
  "blockStatRise",
  "forbidPriority",
  "forbidWithdraw",
  "forbidEvading",
  "evadeNext",
  "blockNegativeStatus",
  "nextCrit",
  "blockAsleep",
  "freezeProgress",
] as const;
export type StatusFlag = (typeof STATUS_FLAGS)[number];

export interface StatusStatMod {
  stat: BattleStatKey;
  /** Percent change: -25 lowers the stat by 25%. */
  pct: number;
}

export interface StatusDamageTakenMod {
  class?: "physical" | "special";
  type?: TypeId;
  /** Percent change: +15 takes 15% more damage. */
  pct: number;
}

export interface StatusTick {
  kind: "damage" | "heal";
  /** Fraction of max HP: 10 = one tenth, 16 = one sixteenth. */
  divisor: number;
}

export interface StatusTickStage {
  stat: BattleStatKey;
  delta: number;
}

export interface StatusDefinition {
  id: StatusId;
  name: string;
  kind: StatusKind;
  /** Default turns; 0 with untilUsed means it lasts until it triggers. */
  duration: number;
  /** Cap on turns after weather/trait bonuses (crowd control caps at 2). */
  maxDuration?: number;
  untilUsed?: boolean;
  immuneTypes: TypeId[];
  immuneQuirks?: string[];
  statMods?: StatusStatMod[];
  damageTakenMods?: StatusDamageTakenMod[];
  tick?: StatusTick;
  tickStage?: StatusTickStage;
  flags: StatusFlag[];
  curedByWeather?: BattleWeatherId[];
  blockedByWeather?: BattleWeatherId[];
  extendedByWeather?: BattleWeatherId[];
  blockedByStatus?: StatusId[];
  /** Statuses removed from the target when this one is applied (Soaked cures Scorched). */
  cures?: StatusId[];
}

export class StatusDataError extends Error {
  override name = "StatusDataError";
}

const TYPE_SET: ReadonlySet<string> = new Set(TYPE_IDS);
const STATUS_SET: ReadonlySet<string> = new Set(STATUS_IDS);
const FLAG_SET: ReadonlySet<string> = new Set(STATUS_FLAGS);
const STAT_SET: ReadonlySet<string> = new Set(BATTLE_STAT_KEYS);
const WEATHER_SET: ReadonlySet<string> = new Set(BATTLE_WEATHER_IDS);

function fail(message: string): never {
  throw new StatusDataError(`data/statuses.json: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStatusIdValue(value: unknown): value is StatusId {
  return typeof value === "string" && STATUS_SET.has(value);
}

function integerIn(value: unknown, min: number, max: number, where: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    fail(`${where} must be an integer ${min}-${max}, got ${String(value)}`);
  }
  return value;
}

function typeList(value: unknown, where: string): TypeId[] {
  if (!Array.isArray(value)) {
    fail(`${where} must be an array`);
  }
  return value.map((entry, i) => {
    if (typeof entry !== "string" || !TYPE_SET.has(entry)) {
      fail(`${where}[${i}] is not a type id: ${String(entry)}`);
    }
    return entry as TypeId;
  });
}

function statusList(value: unknown, where: string): StatusId[] {
  if (!Array.isArray(value)) {
    fail(`${where} must be an array`);
  }
  return value.map((entry, i) => {
    if (!isStatusIdValue(entry)) {
      fail(`${where}[${i}] is not a status id: ${String(entry)}`);
    }
    return entry;
  });
}

function weatherList(value: unknown, where: string): BattleWeatherId[] {
  if (!Array.isArray(value)) {
    fail(`${where} must be an array`);
  }
  return value.map((entry, i) => {
    if (typeof entry !== "string" || !WEATHER_SET.has(entry)) {
      fail(`${where}[${i}] is not a battle weather id: ${String(entry)}`);
    }
    return entry as BattleWeatherId;
  });
}

function parseStatus(raw: unknown, where: string): StatusDefinition {
  if (!isRecord(raw)) {
    fail(`${where} must be an object`);
  }
  if (!isStatusIdValue(raw.id)) {
    fail(`${where}.id is unknown: ${String(raw.id)}`);
  }
  if (typeof raw.name !== "string" || raw.name.trim() === "") {
    fail(`${where}.name must be a non-empty string`);
  }
  if (raw.kind !== "negative" && raw.kind !== "positive") {
    fail(`${where}.kind must be negative or positive`);
  }
  const duration = integerIn(raw.duration, 0, 10, `${where}.duration`);
  const untilUsed = raw.untilUsed === true;
  if (untilUsed && duration !== 0) {
    fail(`${where} has untilUsed and must have duration 0`);
  }
  if (!untilUsed && duration < 1) {
    fail(`${where}.duration must be at least 1 unless untilUsed`);
  }
  const definition: StatusDefinition = {
    id: raw.id,
    name: raw.name,
    kind: raw.kind,
    duration,
    immuneTypes: typeList(raw.immuneTypes ?? [], `${where}.immuneTypes`),
    flags: [],
  };
  if (untilUsed) {
    definition.untilUsed = true;
  }
  if (raw.maxDuration !== undefined) {
    const maxDuration = integerIn(raw.maxDuration, 1, 10, `${where}.maxDuration`);
    if (maxDuration > duration) {
      fail(`${where}.maxDuration must not exceed duration`);
    }
    definition.maxDuration = maxDuration;
  }
  if (raw.immuneQuirks !== undefined) {
    if (!Array.isArray(raw.immuneQuirks) || raw.immuneQuirks.some((q) => typeof q !== "string")) {
      fail(`${where}.immuneQuirks must be a list of strings`);
    }
    definition.immuneQuirks = [...(raw.immuneQuirks as string[])];
  }
  if (raw.statMods !== undefined) {
    if (!Array.isArray(raw.statMods)) {
      fail(`${where}.statMods must be an array`);
    }
    definition.statMods = raw.statMods.map((mod, i) => {
      const m = mod as Record<string, unknown>;
      if (!isRecord(m) || typeof m.stat !== "string" || !STAT_SET.has(m.stat)) {
        fail(`${where}.statMods[${i}].stat is not a battle stat`);
      }
      const pct = integerIn(m.pct, -100, 100, `${where}.statMods[${i}].pct`);
      if (pct === 0) {
        fail(`${where}.statMods[${i}].pct must not be 0`);
      }
      return { stat: m.stat as BattleStatKey, pct };
    });
  }
  if (raw.damageTakenMods !== undefined) {
    if (!Array.isArray(raw.damageTakenMods)) {
      fail(`${where}.damageTakenMods must be an array`);
    }
    definition.damageTakenMods = raw.damageTakenMods.map((mod, i) => {
      const m = mod as Record<string, unknown>;
      if (!isRecord(m)) {
        fail(`${where}.damageTakenMods[${i}] must be an object`);
      }
      const out: StatusDamageTakenMod = {
        pct: integerIn(m.pct, -100, 200, `${where}.damageTakenMods[${i}].pct`),
      };
      if (m.class !== undefined) {
        if (m.class !== "physical" && m.class !== "special") {
          fail(`${where}.damageTakenMods[${i}].class must be physical or special`);
        }
        out.class = m.class;
      }
      if (m.type !== undefined) {
        if (typeof m.type !== "string" || !TYPE_SET.has(m.type)) {
          fail(`${where}.damageTakenMods[${i}].type is not a type id`);
        }
        out.type = m.type as TypeId;
      }
      if (out.class === undefined && out.type === undefined) {
        fail(`${where}.damageTakenMods[${i}] needs class or type`);
      }
      return out;
    });
  }
  if (raw.tick !== undefined) {
    const tick = raw.tick as Record<string, unknown>;
    if (!isRecord(tick) || (tick.kind !== "damage" && tick.kind !== "heal")) {
      fail(`${where}.tick.kind must be damage or heal`);
    }
    definition.tick = {
      kind: tick.kind,
      divisor: integerIn(tick.divisor, 2, 32, `${where}.tick.divisor`),
    };
  }
  if (raw.tickStage !== undefined) {
    const tickStage = raw.tickStage as Record<string, unknown>;
    if (
      !isRecord(tickStage) ||
      typeof tickStage.stat !== "string" ||
      !STAT_SET.has(tickStage.stat)
    ) {
      fail(`${where}.tickStage.stat is not a battle stat`);
    }
    const delta = integerIn(tickStage.delta, -4, 4, `${where}.tickStage.delta`);
    if (delta === 0) {
      fail(`${where}.tickStage.delta must not be 0`);
    }
    definition.tickStage = { stat: tickStage.stat as BattleStatKey, delta };
  }
  if (raw.flags !== undefined) {
    if (!Array.isArray(raw.flags)) {
      fail(`${where}.flags must be an array`);
    }
    definition.flags = raw.flags.map((flag, i) => {
      if (typeof flag !== "string" || !FLAG_SET.has(flag)) {
        fail(`${where}.flags[${i}] is unknown: ${String(flag)}`);
      }
      return flag as StatusFlag;
    });
  }
  if (raw.curedByWeather !== undefined) {
    definition.curedByWeather = weatherList(raw.curedByWeather, `${where}.curedByWeather`);
  }
  if (raw.blockedByWeather !== undefined) {
    definition.blockedByWeather = weatherList(raw.blockedByWeather, `${where}.blockedByWeather`);
  }
  if (raw.extendedByWeather !== undefined) {
    definition.extendedByWeather = weatherList(raw.extendedByWeather, `${where}.extendedByWeather`);
  }
  if (raw.blockedByStatus !== undefined) {
    definition.blockedByStatus = statusList(raw.blockedByStatus, `${where}.blockedByStatus`);
  }
  if (raw.cures !== undefined) {
    definition.cures = statusList(raw.cures, `${where}.cures`);
  }
  return definition;
}

/** Validates raw status JSON and returns definitions in data order. */
export function parseStatuses(raw: unknown): readonly StatusDefinition[] {
  if (!isRecord(raw)) {
    fail("root must be an object");
  }
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 1) {
    fail("version must be a positive integer");
  }
  if (!Array.isArray(raw.statuses)) {
    fail("statuses must be an array");
  }
  const seen = new Set<string>();
  const out: StatusDefinition[] = [];
  for (const [i, entry] of raw.statuses.entries()) {
    const status = parseStatus(entry, `statuses[${i}]`);
    if (seen.has(status.id)) {
      fail(`statuses[${i}].id ${status.id} is duplicated`);
    }
    seen.add(status.id);
    out.push(status);
  }
  for (const id of STATUS_IDS) {
    if (!seen.has(id)) {
      fail(`status ${id} is missing`);
    }
  }
  for (const status of out) {
    for (const other of status.blockedByStatus ?? []) {
      if (other === status.id) {
        fail(`status ${status.id} lists itself in blockedByStatus`);
      }
    }
    for (const other of status.cures ?? []) {
      if (other === status.id) {
        fail(`status ${status.id} lists itself in cures`);
      }
    }
  }
  return out;
}

/** The bundled, validated statuses. Throws at import if data/statuses.json is invalid. */
export const STATUSES: readonly StatusDefinition[] = parseStatuses(statusesJson);

const BY_ID: ReadonlyMap<string, StatusDefinition> = new Map(
  STATUSES.map((status) => [status.id, status] as const),
);

export function getStatus(id: string): StatusDefinition | undefined {
  return BY_ID.get(id);
}

export function isStatusId(value: unknown): value is StatusId {
  return typeof value === "string" && BY_ID.has(value);
}

/** The bundled status map (also used by custom test content bundles). */
export const STATUS_MAP: ReadonlyMap<string, StatusDefinition> = BY_ID;
