import type { BattleSide } from "../../battle";
import { createRng, type Rng } from "../../rng";
import { STAT7_KEYS, type Stats7 } from "../../species-stats-rules";
import { type AttackTypeId, BP, effectivenessBp, TYPE_IDS, type TypeId } from "../../type-chart";
import { PHASE_IDS } from "../../world/clock";
import { BATTLE_CONTENT, type BattleContent } from "./content";
import {
  type AmbientWeather,
  ambientWeatherFor,
  type BattleFieldV2,
  BIOME_TERRAIN,
  TERRAIN_EFFECTS,
  terrainDamageBp,
  weatherDamageBp,
} from "./field";
import {
  applyDamageModifiers,
  BATTLE_V2,
  baseDamage,
  clampStage,
  HIT_FLAGS,
  initiativeWits,
  LIGHTWEIGHT_QUICK_RANK,
  overexertHpPerPoint,
  PRIORITY_RANK,
  restAmount,
  stageBp,
  staminaRegen,
} from "./rules";
import type { StatusDefinition, StatusFlag } from "./statuses";
import {
  BATTLE_CONTENT_VERSION,
  BATTLE_STAT_KEYS,
  type BattleStatKey,
  type BattleWeatherId,
  type EffectTarget,
  type HazardId,
  POWER_CONDITIONS,
  type PowerCondition,
  type PriorityTier,
  type StatusId,
  type Technique,
  type TechniqueEffect,
  type TerrainId,
  type VeilId,
} from "./techniques";

// Battle engine v2 (ADR-0113/0115, creature-depth 4.7 / 5 / 7 / 12.3).
// One pure, deterministic function: same input, seed and content give the same
// result on the Worker, in the extension and in tests. Integer maths only; one
// seeded RNG stream `battle:v2:<seed>` drawn in a fixed order (turn-start
// initiative tie-breaks, AI choice tie-breaks, then per action: accuracy, crit,
// roll, and effect chances when below 100%). B1 built the D3 core; B2a (this
// step) adds stat stages, timed buffs, statuses, weather, terrain, veils,
// hazards, cleanses, the rest of the 80 techniques and the default AI that
// values them. Traits, quirks, items and auras arrive in B2b; synergy, doubles,
// Dusk and the rule flag in B4; orders in B3.

export const BATTLE_MODES = ["den", "spar", "duel", "ranked", "titan"] as const;
export type BattleModeV2 = (typeof BATTLE_MODES)[number];

export interface CombatantV2 {
  id: string;
  ownerId?: string;
  archetypeId?: string;
  speciesId?: string;
  /** One or two types; validated against the type chart. */
  types: readonly TypeId[];
  level: number;
  /** Final seven stats (computeStats); Vigor is HP and Stamina is the stamina pool. */
  stats: Stats7;
  /** Loadout of 1-4 technique ids (0 allowed: the creature can only Rest). */
  techniques: readonly string[];
  trait?: string;
  quirk?: string;
  item?: string;
  /** Orders (B3); ignored by the B1/B2 default AI. */
  orders?: unknown;
  postStrength?: number;
  bond?: number;
}

export interface SideInputV2 {
  creatures: readonly CombatantV2[];
  /** Ids on the field, 1 to 2. Creatures not listed are the reserve, in input order. */
  active: readonly string[];
  reserve?: readonly string[];
  defending: boolean;
}

export interface BattleInputV2 {
  version: 2;
  dataVersion?: string;
  mode: BattleModeV2;
  seed: string;
  field: BattleFieldV2;
  /** [attacker, defender]. */
  sides: readonly [SideInputV2, SideInputV2];
}

/**
 * Compact replay log tuples (design 12.3), in resolution order. Indices point
 * into `BattleLogV2.combatants` (attackers then defenders, input order); `tech`
 * indexes the actor's loadout. Every HP-changing event carries the HP after.
 */
export type BattleEventV2 =
  | [turn: number, kind: "round"]
  | [turn: number, kind: "tech", actor: number, tech: number, target: number]
  | [turn: number, kind: "rest", actor: number, staAfter: number, hpAfter: number]
  | [
      turn: number,
      kind: "hit",
      actor: number,
      target: number,
      tech: number,
      damage: number,
      hpAfter: number,
      flags: number,
    ]
  | [turn: number, kind: "miss", actor: number, target: number, tech: number]
  | [
      turn: number,
      kind: "block",
      actor: number,
      target: number,
      tech: number,
      reason: "brace" | "evading",
    ]
  | [turn: number, kind: "sta", actor: number, staAfter: number, hpAfter: number]
  | [turn: number, kind: "heal", actor: number, amount: number, hpAfter: number]
  | [turn: number, kind: "tick", actor: number, status: StatusId, delta: number, hpAfter: number]
  | [turn: number, kind: "status", actor: number, status: StatusId, turns: number, hpAfter: number]
  | [
      turn: number,
      kind: "stage",
      actor: number,
      stat: BattleStatKey,
      delta: number,
      stageAfter: number,
      hpAfter: number,
    ]
  | [turn: number, kind: "buff", actor: number, name: string, pct: number, turns: number]
  | [turn: number, kind: "weather", weather: BattleWeatherId | "clear", turns: number]
  | [turn: number, kind: "terrain", terrain: TerrainId | "none", turns: number]
  | [turn: number, kind: "veil", side: number, veil: VeilId, turns: number]
  | [turn: number, kind: "hazard", side: number, hazard: HazardId, active: number]
  | [
      turn: number,
      kind: "hazard-hit",
      actor: number,
      hazard: HazardId,
      damage: number,
      hpAfter: number,
    ]
  | [turn: number, kind: "taunt", actor: number, turns: number, hpAfter: number]
  | [turn: number, kind: "brace", actor: number]
  | [turn: number, kind: "cover", actor: number, target: number, tech: number]
  | [turn: number, kind: "recoil", actor: number, damage: number, hpAfter: number]
  | [turn: number, kind: "reset"]
  | [turn: number, kind: "ko", actor: number]
  | [turn: number, kind: "enter", actor: number, hpAfter: number, staAfter: number]
  | [turn: number, kind: "end", winner: BattleSide];

export interface BattleResultV2 {
  version: 2;
  winner: BattleSide;
  turns: number;
  /** Every creature reduced to 0 HP, on either side, in KO order. */
  knockedOut: string[];
  events: BattleEventV2[];
}

export interface BattleLogCombatantV2 {
  id: string;
  side: BattleSide;
  speciesId: string;
  level: number;
  types: TypeId[];
  maxHp: number;
  maxStamina: number;
  techniques: string[];
  trait?: string;
  item?: string;
}

export interface BattleLogV2 {
  v: 2;
  winner: BattleSide;
  turns: number;
  combatants: BattleLogCombatantV2[];
  events: BattleEventV2[];
}

interface StatusInstance {
  id: StatusId;
  turns: number;
  /** Turn the status was applied; tick effects start on the following turn. */
  appliedTurn: number;
  /** Last turn the status is active; Infinity for until-used statuses. */
  expiresTurn: number;
}

interface BuffInstance {
  name: string;
  pct: number;
  expiresTurn: number;
  stat?: BattleStatKey;
  type?: TypeId;
  consumeOnUse: boolean;
}

interface FighterState {
  idx: number;
  side: 0 | 1;
  id: string;
  speciesId: string;
  level: number;
  types: TypeId[];
  stats: Stats7;
  techIds: readonly string[];
  techs: readonly Technique[];
  maxHp: number;
  hp: number;
  maxStamina: number;
  stamina: number;
  stages: Record<BattleStatKey, number>;
  statuses: StatusInstance[];
  buffs: BuffInstance[];
  tauntTurns: number;
  tauntAppliedTurn: number;
  brace: boolean;
  cover: boolean;
  /** Tech index -> first turn it can be used again (turn + cooldown + 1). */
  cooldowns: Map<number, number>;
  active: boolean;
  ko: boolean;
  tie: number;
  hitThisTurn: boolean;
  trait?: string;
  quirk?: string;
  item?: string;
}

interface VeilState {
  name: VeilId;
  turns: number;
  expiresTurn: number;
}

interface HazardState {
  name: HazardId;
}

interface SideState {
  veils: VeilState[];
  hazards: HazardState[];
}

interface WeatherState {
  id: BattleWeatherId;
  boostType?: TypeId;
  turns: number;
  ambient: boolean;
}

interface TerrainState {
  id: TerrainId;
  turns: number;
  homeground: boolean;
}

interface FieldState {
  weather: WeatherState | null;
  terrain: TerrainState | null;
  ambient: AmbientWeather;
  homeTerrain: TerrainId;
}

interface BattleState {
  field: FieldState;
  sides: [SideState, SideState];
}

type Action =
  | { kind: "rest"; actor: number; priority: PriorityTier; tie: number }
  | {
      kind: "tech";
      actor: number;
      techIdx: number;
      targetIdx: number;
      priority: PriorityTier;
      tie: number;
    };

function fail(message: string): never {
  throw new RangeError(`battle v2: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const TYPE_SET: ReadonlySet<string> = new Set(TYPE_IDS);
const PHASE_SET: ReadonlySet<string> = new Set(PHASE_IDS);

function parseCombatant(
  raw: unknown,
  side: 0 | 1,
  idx: number,
  content: BattleContent,
): FighterState {
  const where = `sides[${side}].creatures[${idx}]`;
  if (!isRecord(raw)) {
    fail(`${where} must be an object`);
  }
  const id = raw.id;
  if (typeof id !== "string" || id.length === 0) {
    fail(`${where}.id must be a non-empty string`);
  }
  const speciesId =
    typeof raw.speciesId === "string" && raw.speciesId.length > 0
      ? raw.speciesId
      : typeof raw.archetypeId === "string" && raw.archetypeId.length > 0
        ? raw.archetypeId
        : id;
  if (!Array.isArray(raw.types) || raw.types.length < 1 || raw.types.length > 2) {
    fail(`${where}.types must list one or two types`);
  }
  const types: TypeId[] = [];
  for (const entry of raw.types) {
    if (typeof entry !== "string" || !TYPE_SET.has(entry)) {
      fail(`${where}.types has an unknown type: ${String(entry)}`);
    }
    if (types.includes(entry as TypeId)) {
      fail(`${where}.types repeats a type`);
    }
    types.push(entry as TypeId);
  }
  if (
    typeof raw.level !== "number" ||
    !Number.isInteger(raw.level) ||
    raw.level < 1 ||
    raw.level > 50
  ) {
    fail(`${where}.level must be an integer 1-50`);
  }
  const statsRaw = raw.stats;
  if (!isRecord(statsRaw)) {
    fail(`${where}.stats must be an object`);
  }
  const stats = {} as Stats7;
  for (const key of STAT7_KEYS) {
    const value = statsRaw[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      fail(`${where}.stats.${key} must be a non-negative integer`);
    }
    stats[key] = value;
  }
  if (!Array.isArray(raw.techniques) || raw.techniques.length > 4) {
    fail(`${where}.techniques must list 0 to 4 technique ids`);
  }
  const techIds: string[] = [];
  const techs: Technique[] = [];
  for (const entry of raw.techniques) {
    if (typeof entry !== "string") {
      fail(`${where}.techniques must be technique ids`);
    }
    if (techIds.includes(entry)) {
      fail(`${where}.techniques repeats ${entry}`);
    }
    const tech = content.techniques.get(entry);
    if (!tech) {
      fail(`${where}.techniques has unknown technique ${entry}`);
    }
    techIds.push(entry);
    techs.push(tech);
  }
  const maxHp = Math.max(1, stats.vigor);
  const maxStamina = Math.max(1, stats.stamina);
  const fighter: FighterState = {
    idx,
    side,
    id,
    speciesId,
    level: raw.level,
    types,
    stats,
    techIds,
    techs,
    maxHp,
    hp: maxHp,
    maxStamina,
    stamina: maxStamina,
    stages: { bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
    statuses: [],
    buffs: [],
    tauntTurns: 0,
    tauntAppliedTurn: 0,
    brace: false,
    cover: false,
    cooldowns: new Map(),
    active: false,
    ko: false,
    tie: 0,
    hitThisTurn: false,
  };
  if (typeof raw.trait === "string") fighter.trait = raw.trait;
  if (typeof raw.quirk === "string") fighter.quirk = raw.quirk;
  if (typeof raw.item === "string") fighter.item = raw.item;
  return fighter;
}

function parseInput(
  input: BattleInputV2,
  content: BattleContent,
): { fighters: FighterState[]; slotCounts: [number, number] } {
  if (!isRecord(input)) {
    fail("input must be an object");
  }
  if (input.version !== 2) {
    fail("input.version must be 2");
  }
  if (typeof input.seed !== "string" || input.seed.length < 1 || input.seed.length > 128) {
    fail("input.seed must be a string of 1-128 characters");
  }
  if (typeof input.mode !== "string" || !(BATTLE_MODES as readonly string[]).includes(input.mode)) {
    fail("input.mode is unknown");
  }
  const field = input.field;
  if (!isRecord(field)) {
    fail("input.field must be an object");
  }
  if (typeof field.biome !== "string" || field.biome.length === 0) {
    fail("input.field.biome must be a biome id");
  }
  if (typeof field.weather !== "string" || field.weather.length === 0) {
    fail("input.field.weather must be a weather id");
  }
  if (typeof field.phase !== "string" || !PHASE_SET.has(field.phase)) {
    fail("input.field.phase must be dawn, day, dusk or night");
  }
  if (!Array.isArray(input.sides) || input.sides.length !== 2) {
    fail("input.sides must hold two sides");
  }
  const fighters: FighterState[] = [];
  const slotCounts: [number, number] = [0, 0];
  const ids = new Set<string>();
  for (const side of [0, 1] as const) {
    const sideRaw = input.sides[side];
    if (!isRecord(sideRaw)) {
      fail(`sides[${side}] must be an object`);
    }
    if (!Array.isArray(sideRaw.creatures)) {
      fail(`sides[${side}].creatures must be an array`);
    }
    if (!Array.isArray(sideRaw.active)) {
      fail(`sides[${side}].active must be an array of creature ids`);
    }
    const start = fighters.length;
    const sideFighters = sideRaw.creatures.map((raw, i) =>
      parseCombatant(raw, side, start + i, content),
    );
    for (const fighter of sideFighters) {
      if (ids.has(fighter.id)) {
        fail(`creature id ${fighter.id} is repeated`);
      }
      ids.add(fighter.id);
    }
    if (sideFighters.length === 0) {
      if (sideRaw.active.length > 0) {
        fail(`sides[${side}].active lists a creature that is not on that side`);
      }
      slotCounts[side] = 0;
    } else {
      const active = sideRaw.active;
      if (active.length < 1 || active.length > BATTLE_V2.maxActive) {
        fail(`sides[${side}].active must list 1 to ${BATTLE_V2.maxActive} creature ids`);
      }
      if (new Set(active).size !== active.length) {
        fail(`sides[${side}].active repeats a creature id`);
      }
      for (const id of active) {
        const fighter = sideFighters.find((f) => f.id === id);
        if (!fighter) {
          fail(`sides[${side}].active has ${String(id)}, not on that side`);
        }
        fighter.active = true;
      }
      slotCounts[side] = active.length;
    }
    fighters.push(...sideFighters);
  }
  return { fighters, slotCounts };
}

// --------------------------------------------------------------- statuses

function statusDef(fighter: FighterState, content: BattleContent): StatusDefinition[] {
  const defs: StatusDefinition[] = [];
  for (const instance of fighter.statuses) {
    const def = content.statuses.get(instance.id);
    if (def) {
      defs.push(def);
    }
  }
  return defs;
}

function hasStatus(fighter: FighterState, id: StatusId): boolean {
  return fighter.statuses.some((status) => status.id === id);
}

function hasStatusFlag(fighter: FighterState, flag: StatusFlag, content: BattleContent): boolean {
  return fighter.statuses.some((status) => content.statuses.get(status.id)?.flags.includes(flag));
}

function isNegativeStatus(id: StatusId, content: BattleContent): boolean {
  return content.statuses.get(id)?.kind === "negative";
}

function weatherBlocksStatus(def: StatusDefinition, state: BattleState): boolean {
  const weatherId = state.field.weather?.id;
  return weatherId !== undefined && (def.blockedByWeather ?? []).includes(weatherId);
}

function statusBlockedReason(
  target: FighterState,
  def: StatusDefinition,
  state: BattleState,
  content: BattleContent,
): boolean {
  if (def.immuneTypes.some((type) => target.types.includes(type))) {
    return true;
  }
  if (def.kind === "negative") {
    if (hasStatusFlag(target, "blockNegativeStatus", content)) {
      return true;
    }
    if (state.sides[target.side].veils.some((veil) => veil.name === "firewall")) {
      return true;
    }
    if (
      def.id === TERRAIN_EFFECTS.gildedFloorBlockedStatus &&
      state.field.terrain?.id === "gilded-floor"
    ) {
      return true;
    }
    if (
      def.id === TERRAIN_EFFECTS.windsweptStatusImmunity.status &&
      state.field.terrain?.id === "windswept" &&
      target.types.includes(TERRAIN_EFFECTS.windsweptStatusImmunity.type)
    ) {
      return true;
    }
  }
  if ((def.blockedByStatus ?? []).some((other) => hasStatus(target, other))) {
    return true;
  }
  if (weatherBlocksStatus(def, state)) {
    return true;
  }
  return false;
}

function canApplyStatus(
  target: FighterState,
  statusId: StatusId,
  state: BattleState,
  content: BattleContent,
): boolean {
  if (target.ko || hasStatus(target, statusId)) {
    return false;
  }
  const def = content.statuses.get(statusId);
  if (!def) {
    return false;
  }
  return !statusBlockedReason(target, def, state, content);
}

function statusWouldApply(
  target: FighterState,
  statusId: StatusId,
  state: BattleState,
  content: BattleContent,
): boolean {
  if (target.ko) {
    return false;
  }
  if (!content.statuses.has(statusId)) {
    return false;
  }
  if (statusId === "chilled") {
    if (hasStatus(target, "frozen")) {
      return false;
    }
    if (
      hasStatus(target, "chilled") ||
      hasStatus(target, "soaked") ||
      state.field.weather?.id === "snow"
    ) {
      return canApplyStatus(target, "frozen", state, content);
    }
  }
  return canApplyStatus(target, statusId, state, content);
}

function removeStatus(
  target: FighterState,
  statusId: StatusId,
  turn: number,
  events: BattleEventV2[],
): boolean {
  const index = target.statuses.findIndex((status) => status.id === statusId);
  if (index < 0) {
    return false;
  }
  target.statuses.splice(index, 1);
  events.push([turn, "status", target.idx, statusId, 0, target.hp]);
  return true;
}

function statusTurnsFor(
  def: StatusDefinition,
  requestedTurns: number | undefined,
  state: BattleState,
): number {
  if (def.untilUsed) {
    return 0;
  }
  let turns = requestedTurns ?? def.duration;
  const weatherId = state.field.weather?.id;
  if (weatherId !== undefined && (def.extendedByWeather ?? []).includes(weatherId)) {
    turns += 1;
  }
  if (def.maxDuration !== undefined) {
    turns = Math.min(turns, def.maxDuration);
  }
  if (def.flags.includes("cannotAct")) {
    turns = Math.min(turns, BATTLE_V2.crowdControlMaxTurns);
  }
  return Math.max(1, turns);
}

function applyStatus(
  target: FighterState,
  statusId: StatusId,
  turns: number | undefined,
  turn: number,
  state: BattleState,
  content: BattleContent,
  events: BattleEventV2[],
): boolean {
  const def = content.statuses.get(statusId);
  if (!def) {
    return false;
  }
  if (statusId === "chilled") {
    if (hasStatus(target, "frozen")) {
      return false;
    }
    const wantsFreeze =
      hasStatus(target, "chilled") ||
      hasStatus(target, "soaked") ||
      state.field.weather?.id === "snow";
    if (wantsFreeze && canApplyStatus(target, "frozen", state, content)) {
      if (hasStatus(target, "chilled")) {
        removeStatus(target, "chilled", turn, events);
      }
      return applyStatus(target, "frozen", 2, turn, state, content, events);
    }
  }
  if (!canApplyStatus(target, statusId, state, content)) {
    return false;
  }
  for (const cured of def.cures ?? []) {
    if (hasStatus(target, cured)) {
      removeStatus(target, cured, turn, events);
    }
  }
  const cap =
    def.kind === "negative" ? BATTLE_V2.maxNegativeStatuses : BATTLE_V2.maxPositiveStatuses;
  const sameKind = target.statuses.filter(
    (status) => isNegativeStatus(status.id, content) === (def.kind === "negative"),
  );
  if (sameKind.length >= cap) {
    const oldest = sameKind[0];
    if (oldest) {
      removeStatus(target, oldest.id, turn, events);
    }
  }
  const resolvedTurns = statusTurnsFor(def, turns, state);
  target.statuses.push({
    id: statusId,
    turns: resolvedTurns,
    appliedTurn: turn,
    expiresTurn: def.untilUsed ? Number.POSITIVE_INFINITY : turn + resolvedTurns,
  });
  events.push([turn, "status", target.idx, statusId, resolvedTurns, target.hp]);
  return true;
}

function cureStatusesByWeather(
  fighter: FighterState,
  weatherId: BattleWeatherId,
  turn: number,
  content: BattleContent,
  events: BattleEventV2[],
): void {
  if (fighter.ko) {
    return;
  }
  for (const instance of [...fighter.statuses]) {
    const def = content.statuses.get(instance.id);
    if (def?.curedByWeather?.includes(weatherId)) {
      removeStatus(fighter, instance.id, turn, events);
    }
  }
}

function clearNegativeStatuses(
  target: FighterState,
  count: number | "all",
  turn: number,
  content: BattleContent,
  events: BattleEventV2[],
): number {
  let removed = 0;
  for (const instance of [...target.statuses]) {
    if (count !== "all" && removed >= count) {
      break;
    }
    if (isNegativeStatus(instance.id, content)) {
      if (removeStatus(target, instance.id, turn, events)) {
        removed += 1;
      }
    }
  }
  return removed;
}

// ----------------------------------------------------------- stats/stages

function applyStage(
  target: FighterState,
  stat: BattleStatKey,
  delta: number,
  turn: number,
  content: BattleContent,
  events: BattleEventV2[],
): number {
  if (delta === 0 || target.ko) {
    return 0;
  }
  if (
    delta > 0 &&
    (stat === "guard" || stat === "ward") &&
    hasStatusFlag(target, "blockStatRise", content)
  ) {
    return 0;
  }
  const before = target.stages[stat];
  const after = clampStage(before + delta);
  if (after === before) {
    return 0;
  }
  target.stages[stat] = after;
  events.push([turn, "stage", target.idx, stat, after - before, after, target.hp]);
  return after - before;
}

function buffProductBp(
  fighter: FighterState,
  kind: { stat?: BattleStatKey; type?: AttackTypeId },
): number {
  let product = BP;
  for (const buff of fighter.buffs) {
    if (kind.stat !== undefined && buff.stat === kind.stat && buff.type === undefined) {
      product = Math.floor((product * (BP + buff.pct * 100)) / BP);
    }
    if (kind.type !== undefined && buff.type === kind.type) {
      product = Math.floor((product * (BP + buff.pct * 100)) / BP);
    }
  }
  return Math.max(BATTLE_V2.buffCapLowBp, Math.min(BATTLE_V2.buffCapHighBp, product));
}

function hasVeil(side: SideState, name: VeilId): boolean {
  return side.veils.some((veil) => veil.name === name);
}

function effectiveStat(
  fighter: FighterState,
  stat: BattleStatKey,
  stageMode: "normal" | "attacker-crit" | "defender-crit",
  state: BattleState,
  content: BattleContent,
): number {
  let stage = fighter.stages[stat];
  if (stageMode === "attacker-crit") {
    stage = Math.max(0, stage);
  } else if (stageMode === "defender-crit") {
    stage = Math.min(0, stage);
  }
  let value = Math.floor((fighter.stats[stat] * stageBp(stage)) / BP);
  let buffs = buffProductBp(fighter, { stat });
  if (stat === "wits" && hasVeil(state.sides[fighter.side], "tailwind")) {
    buffs = Math.floor((buffs * BATTLE_V2.tailwindBp) / BP);
    buffs = Math.max(BATTLE_V2.buffCapLowBp, Math.min(BATTLE_V2.buffCapHighBp, buffs));
  }
  value = Math.floor((value * buffs) / BP);
  for (const def of statusDef(fighter, content)) {
    for (const mod of def.statMods ?? []) {
      if (mod.stat === stat) {
        value = Math.floor((value * (BP + mod.pct * 100)) / BP);
      }
    }
  }
  if (stat === "guard" && state.field.weather?.id === "snow" && fighter.types.includes("frost")) {
    value = Math.floor((value * BATTLE_V2.snowFrostGuardBp) / BP);
  }
  return Math.max(0, value);
}

function techniqueCost(fighter: FighterState, tech: Technique, content: BattleContent): number {
  let cost = tech.stamina;
  const up = hasStatusFlag(fighter, "staminaCostUp", content);
  const down = hasStatusFlag(fighter, "staminaCostDown", content);
  if (up && !down) {
    cost = Math.ceil((cost * 3) / 2);
  } else if (down && !up) {
    cost = Math.floor(cost / 2);
  }
  return cost;
}

function weatherIdOf(state: BattleState): BattleWeatherId | null {
  return state.field.weather?.id ?? null;
}

function effectivePriority(
  actor: FighterState,
  techPriority: PriorityTier,
  state: BattleState,
): PriorityTier {
  if (techPriority === "quick" && weatherIdOf(state) === "gusts" && actor.types.includes("gale")) {
    return "swift";
  }
  return techPriority;
}

function priorityRankOf(priority: PriorityTier): number {
  return PRIORITY_RANK[priority];
}

function initiativeOf(
  actor: FighterState,
  priority: PriorityTier,
  state: BattleState,
  content: BattleContent,
): number {
  const wits = effectiveStat(actor, "wits", "normal", state, content);
  return initiativeWits(wits, priority);
}

// --------------------------------------------------------------- damage

function isStab(tech: Technique, types: readonly TypeId[]): boolean {
  if (tech.type === "plain" || tech.type === "blight") {
    return false;
  }
  return types.includes(tech.type);
}

function hasEffectKind<K extends TechniqueEffect["kind"]>(
  tech: Technique,
  kind: K,
): Extract<TechniqueEffect, { kind: K }> | undefined {
  return tech.effects.find((effect) => effect.kind === kind) as
    | Extract<TechniqueEffect, { kind: K }>
    | undefined;
}

function powerConditionMet(
  condition: PowerCondition,
  actor: FighterState,
  target: FighterState,
  content: BattleContent,
  turnHits: Map<number, Set<number>>,
): boolean {
  switch (condition) {
    case "target-has-negative-status":
      return target.statuses.some((status) => isNegativeStatus(status.id, content));
    case "user-hit-this-turn":
      return actor.hitThisTurn;
    case "ally-hit-target-this-turn": {
      const hitters = turnHits.get(target.idx);
      if (!hitters) {
        return false;
      }
      for (const hitter of hitters) {
        if (hitter !== actor.idx) {
          return true;
        }
      }
      return false;
    }
  }
}

function effectivePower(
  actor: FighterState,
  target: FighterState,
  tech: Technique,
  content: BattleContent,
  turnHits: Map<number, Set<number>>,
): number {
  let power = tech.power;
  for (const effect of tech.effects) {
    if (effect.kind === "conditional-power") {
      if (powerConditionMet(effect.if, actor, target, content, turnHits)) {
        power = Math.floor((power * (100 + effect.pct)) / 100);
      }
    }
  }
  return power;
}

function statusDamageTakenBp(
  target: FighterState,
  tech: Technique,
  content: BattleContent,
): number {
  let bp = BP;
  for (const def of statusDef(target, content)) {
    for (const mod of def.damageTakenMods ?? []) {
      const matches = mod.class !== undefined ? mod.class === tech.class : mod.type === tech.type;
      if (matches) {
        bp = Math.floor((bp * (BP + mod.pct * 100)) / BP);
      }
    }
  }
  return bp;
}

interface DamageOptions {
  crit: boolean;
  rollBp: number;
  spreadBp: number;
}

interface DamageResult {
  damage: number;
  flags: number;
  typeBp: number;
}

function computeDamage(
  actor: FighterState,
  target: FighterState,
  tech: Technique,
  options: DamageOptions,
  state: BattleState,
  content: BattleContent,
  turnHits: Map<number, Set<number>>,
): DamageResult {
  const physical = tech.class === "physical";
  const attackStat: BattleStatKey = physical ? "bite" : "spark";
  const defenseStat: BattleStatKey = physical ? "guard" : "ward";
  const attack = effectiveStat(
    actor,
    attackStat,
    options.crit ? "attacker-crit" : "normal",
    state,
    content,
  );
  const defense = effectiveStat(
    target,
    defenseStat,
    options.crit ? "defender-crit" : "normal",
    state,
    content,
  );
  const power = effectivePower(actor, target, tech, content, turnHits);
  const base = baseDamage(actor.level, power, attack, defense);
  const stab = isStab(tech, actor.types);
  const typeBp = effectivenessBp(tech.type, target.types);
  const weather = state.field.weather;
  const weatherBp = weather
    ? weatherDamageBp(
        weather.id,
        weather.boostType,
        tech.type,
        weather.ambient ? "ambient" : "technique",
      )
    : BP;
  const terrain = state.field.terrain;
  const terrainBp = terrain ? terrainDamageBp(terrain.id, tech.type, terrain.homeground) : BP;
  const veilBp =
    physical && hasVeil(state.sides[target.side], "facet-wall") ? BATTLE_V2.facetWallBp : BP;
  const statusBp = statusDamageTakenBp(target, tech, content);
  const timedBuffBp = buffProductBp(actor, { type: tech.type });
  const damage = applyDamageModifiers(base, [
    stab ? BATTLE_V2.stabBp : BP,
    typeBp,
    options.spreadBp,
    options.crit ? BATTLE_V2.critDamageBp : BP,
    weatherBp,
    terrainBp,
    statusBp,
    veilBp,
    BP, // traits and quirks (B2b)
    BP, // items (B2b)
    timedBuffBp,
    options.rollBp,
  ]);
  let flags = 0;
  if (stab) flags |= HIT_FLAGS.stab;
  if (options.crit) flags |= HIT_FLAGS.crit;
  if (typeBp > BP) flags |= HIT_FLAGS.superEffective;
  if (typeBp < BP) flags |= HIT_FLAGS.resisted;
  if (options.spreadBp < BP) flags |= HIT_FLAGS.spread;
  return { damage, flags, typeBp };
}

function accuracyBpFor(actor: FighterState, tech: Technique, state: BattleState): number {
  if (weatherIdOf(state) === "thunderhead" && tech.type === "storm") {
    return BP;
  }
  let bp = tech.accuracy * 100;
  if (weatherIdOf(state) === "haze" && tech.type !== "mind") {
    bp = Math.floor((bp * 9_000) / BP);
  }
  if (state.field.terrain?.id === "glowcave") {
    bp = Math.floor((bp * TERRAIN_EFFECTS.glowcaveAccuracyBp) / BP);
  }
  return Math.min(BP, Math.max(0, bp));
}

function critChanceBpFor(tech: Technique): number {
  return hasEffectKind(tech, "high-crit") ? BATTLE_V2.highCritBp : BATTLE_V2.critBp;
}

// ------------------------------------------------------- targets/effects

function aliveActive(fighters: readonly FighterState[], side: 0 | 1): FighterState[] {
  return fighters.filter((f) => f.side === side && f.active && !f.ko);
}

function livingAllies(fighters: readonly FighterState[], actor: FighterState): FighterState[] {
  return fighters.filter((f) => f.side === actor.side && f.active && !f.ko);
}

function livingFoes(fighters: readonly FighterState[], actor: FighterState): FighterState[] {
  return aliveActive(fighters, actor.side === 0 ? 1 : 0);
}

function chooseAllyTarget(
  actor: FighterState,
  fighters: readonly FighterState[],
  preferredIdx?: number,
): FighterState {
  const allies = livingAllies(fighters, actor);
  if (preferredIdx !== undefined) {
    const preferred = allies.find((ally) => ally.idx === preferredIdx);
    if (preferred) {
      return preferred;
    }
  }
  if (allies.length <= 1) {
    return actor;
  }
  return [...allies].sort(
    (a, b) => a.hp / a.maxHp - b.hp / b.maxHp || a.idx - b.idx,
  )[0] as FighterState;
}

function redirectCover(
  target: FighterState,
  fighters: readonly FighterState[],
  turn: number,
  techIdx: number,
  events: BattleEventV2[],
): FighterState {
  const coverer = fighters.find(
    (f) => f.side === target.side && f.active && !f.ko && f.idx !== target.idx && f.cover,
  );
  if (coverer) {
    events.push([turn, "cover", coverer.idx, target.idx, techIdx]);
    return coverer;
  }
  return target;
}

function resolveTargets(
  actor: FighterState,
  tech: Technique,
  chosenIdx: number,
  fighters: readonly FighterState[],
  turn: number,
  techIdx: number,
  events: BattleEventV2[],
): FighterState[] {
  const foes = livingFoes(fighters, actor);
  if (tech.target === "SELF") {
    return [actor];
  }
  if (tech.target === "ALLY") {
    return [chooseAllyTarget(actor, fighters, chosenIdx >= 0 ? chosenIdx : undefined)];
  }
  if (tech.target === "SIDE" || tech.target === "FSIDE" || tech.target === "FLD") {
    return [];
  }
  if (tech.target === "2F") {
    return foes;
  }
  let chosen = foes.find((f) => f.idx === chosenIdx) ?? foes[0];
  if (!chosen) {
    return [];
  }
  if (tech.class !== "status") {
    chosen = redirectCover(chosen, fighters, turn, techIdx, events);
  }
  return [chosen];
}

function effectTargets(
  effectTarget: EffectTarget | undefined,
  actor: FighterState,
  techniqueTargets: readonly FighterState[],
  fighters: readonly FighterState[],
): FighterState[] {
  if (effectTarget === "self") {
    return [actor];
  }
  if (effectTarget === "allies") {
    return livingAllies(fighters, actor);
  }
  if (effectTarget === "foes") {
    return livingFoes(fighters, actor);
  }
  return [...techniqueTargets];
}

// ----------------------------------------------------------- heal/damage

function healFighter(
  target: FighterState,
  amount: number,
  turn: number,
  content: BattleContent,
  events: BattleEventV2[],
  eventKind: "heal" | "tick",
  statusId?: StatusId,
): number {
  if (target.ko || amount <= 0) {
    return 0;
  }
  let value = amount;
  if (hasStatusFlag(target, "healingHalved", content)) {
    value = Math.max(1, Math.floor(value / 2));
  }
  const before = target.hp;
  target.hp = Math.min(target.maxHp, target.hp + value);
  const healed = target.hp - before;
  if (healed > 0) {
    if (eventKind === "tick" && statusId) {
      events.push([turn, "tick", target.idx, statusId, healed, target.hp]);
    } else {
      events.push([turn, "heal", target.idx, healed, target.hp]);
    }
  }
  return healed;
}

function markKnockedOut(
  target: FighterState,
  turn: number,
  knockedOut: string[],
  events: BattleEventV2[],
): void {
  if (target.ko) {
    return;
  }
  target.hp = 0;
  target.ko = true;
  target.brace = false;
  target.cover = false;
  knockedOut.push(target.id);
  events.push([turn, "ko", target.idx]);
}

function wakeFromSleep(
  target: FighterState,
  turn: number,
  state: BattleState,
  content: BattleContent,
  events: BattleEventV2[],
): void {
  if (hasStatus(target, "asleep")) {
    removeStatus(target, "asleep", turn, events);
    applyStatus(target, "alert", undefined, turn, state, content, events);
  }
}

// ------------------------------------------------------------ AI scoring

function stageValue(
  actor: FighterState,
  target: FighterState,
  effect: Extract<TechniqueEffect, { kind: "stage" }>,
  state: BattleState,
  content: BattleContent,
): number {
  const before = target.stages[effect.stat];
  const delta = effect.delta;
  if (
    delta > 0 &&
    (effect.stat === "guard" || effect.stat === "ward") &&
    hasStatusFlag(target, "blockStatRise", content)
  ) {
    return 0;
  }
  const after = clampStage(before + delta);
  const applied = after - before;
  if (applied === 0) {
    return 0;
  }
  const ally = target.side === actor.side;
  const beneficial = ally ? applied > 0 : applied < 0;
  const magnitude = Math.abs(applied) * BATTLE_V2.aiStageValue;
  return beneficial ? magnitude : -Math.floor(magnitude / 2);
}

function effectScore(
  actor: FighterState,
  tech: Technique,
  effect: TechniqueEffect,
  techniqueTargets: readonly FighterState[],
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
): number {
  switch (effect.kind) {
    case "status": {
      const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
      const def = content.statuses.get(effect.status);
      if (!def) {
        return 0;
      }
      let value = 0;
      for (const target of targets) {
        if (!statusWouldApply(target, effect.status, state, content)) {
          continue;
        }
        if (effect.ifTargetHasStatus && !hasStatus(target, effect.ifTargetHasStatus)) {
          continue;
        }
        const ally = target.side === actor.side;
        if (def.kind === "positive" && def.tick?.kind === "heal" && target.hp === target.maxHp) {
          continue;
        }
        const beneficial = def.kind === "positive" ? ally : !ally;
        const turns =
          effect.turns ??
          (def.untilUsed
            ? 2
            : Math.min(
                def.maxDuration ?? 99,
                (def.duration ?? 1) +
                  (def.extendedByWeather?.includes(weatherIdOf(state) as BattleWeatherId) ? 1 : 0),
              ));
        const raw = BATTLE_V2.aiStatusValue + turns * BATTLE_V2.aiStatusTurnValue;
        value += beneficial ? raw : -raw;
      }
      const chance = effect.chance ?? 100;
      return Math.floor((value * chance) / 100);
    }
    case "stage": {
      const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
      let value = 0;
      for (const target of targets) {
        value += stageValue(actor, target, effect, state, content);
      }
      return value;
    }
    case "weather":
      return state.field.weather?.id === effect.set ? 0 : BATTLE_V2.aiFieldValue;
    case "terrain":
      return state.field.terrain?.id === effect.set ? 0 : BATTLE_V2.aiFieldValue;
    case "veil":
      return hasVeil(state.sides[actor.side], effect.name) ? 0 : BATTLE_V2.aiFieldValue;
    case "hazard":
      return state.sides[actor.side === 0 ? 1 : 0].hazards.some((h) => h.name === effect.name)
        ? 0
        : BATTLE_V2.aiFieldValue;
    case "heal": {
      const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
      let value = 0;
      for (const target of targets) {
        const missing = target.maxHp - target.hp;
        if (missing <= 0) {
          continue;
        }
        const amount = Math.min(
          missing,
          Math.max(1, Math.floor((target.maxHp * effect.pct) / 100)),
        );
        value += Math.floor((amount * 1000) / target.maxHp);
      }
      return value;
    }
    case "cleanse": {
      const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
      let value = 0;
      for (const target of targets) {
        const negatives = target.statuses.filter((status) =>
          isNegativeStatus(status.id, content),
        ).length;
        if (negatives === 0) {
          continue;
        }
        const removed = effect.all ? negatives : Math.min(negatives, effect.count ?? 1);
        value += removed * BATTLE_V2.aiCleanseValue;
      }
      return value;
    }
    case "buff": {
      const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
      let value = 0;
      for (const target of targets) {
        if (target.buffs.some((buff) => buff.name === effect.name)) {
          continue;
        }
        value += BATTLE_V2.aiBuffValue;
      }
      return value;
    }
    case "steal-stage": {
      const targets = effectTargets("target", actor, techniqueTargets, fighters);
      let value = 0;
      for (const target of targets) {
        if (BATTLE_STAT_KEYS.some((stat) => target.stages[stat] > 0)) {
          value += BATTLE_V2.aiStageValue * 2;
        }
      }
      return value;
    }
    case "brace":
      return actor.brace ? 0 : BATTLE_V2.aiBraceValue;
    case "cover":
      return actor.cover ? 0 : BATTLE_V2.aiCoverValue;
    case "taunt": {
      const targets = effectTargets("target", actor, techniqueTargets, fighters);
      let value = 0;
      for (const target of targets) {
        if (target.tauntTurns === 0) {
          value += BATTLE_V2.aiTauntValue;
        }
      }
      return value;
    }
    case "reset-field": {
      const hasStages = fighters.some((f) => BATTLE_STAT_KEYS.some((stat) => f.stages[stat] !== 0));
      const hasField =
        (state.field.weather !== null && !state.field.weather.ambient) ||
        (state.field.terrain !== null && !state.field.terrain.homeground) ||
        state.sides[0].veils.length > 0 ||
        state.sides[1].veils.length > 0 ||
        state.sides[0].hazards.length > 0 ||
        state.sides[1].hazards.length > 0;
      return hasStages || hasField ? BATTLE_V2.aiResetValue : 0;
    }
    case "restore-stamina": {
      const missing = actor.maxStamina - actor.stamina;
      if (missing <= 0) {
        return 0;
      }
      const restored = Math.min(
        missing,
        Math.max(1, Math.floor((actor.maxStamina * effect.pct) / 100)),
      );
      return Math.floor((restored * 1000) / actor.maxStamina) * BATTLE_V2.aiRestoreStaminaPerMille;
    }
    case "break": {
      const targets = effectTargets("target", actor, techniqueTargets, fighters);
      let value = 0;
      for (const target of targets) {
        if (effect.removes.includes("brace") && target.brace) {
          value += BATTLE_V2.aiBraceValue;
        }
        if (effect.removes.includes("evading") && hasStatus(target, "evading")) {
          value += BATTLE_V2.aiCoverValue;
        }
      }
      return value;
    }
    case "drain":
    case "high-crit":
    case "recoil":
    case "multi-hit":
    case "conditional-power":
      return 0;
  }
}

function effectListScore(
  actor: FighterState,
  tech: Technique,
  effects: readonly TechniqueEffect[],
  techniqueTargets: readonly FighterState[],
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
): number {
  let value = 0;
  for (const effect of effects) {
    value += effectScore(actor, tech, effect, techniqueTargets, fighters, state, content);
  }
  return value;
}

function chooseAction(
  actor: FighterState,
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
  rng: Rng,
  turn: number,
  turnHits: Map<number, Set<number>>,
): Action {
  const tie = actor.tie;
  if (hasStatusFlag(actor, "cannotAct", content) || hasStatusFlag(actor, "restOnly", content)) {
    return { kind: "rest", actor: actor.idx, priority: "normal", tie };
  }
  const taunted = actor.tauntTurns > 0;
  const candidates: Array<{ action: Action; score: number }> = [];
  const missingStamina = actor.maxStamina - actor.stamina;
  candidates.push({
    action: { kind: "rest", actor: actor.idx, priority: "normal", tie },
    score: Math.floor(
      (missingStamina * BATTLE_V2.aiRestMissingFactor) / Math.max(1, actor.maxStamina),
    ),
  });
  const foes = livingFoes(fighters, actor);
  for (let techIdx = 0; techIdx < actor.techs.length; techIdx++) {
    const tech = actor.techs[techIdx] as Technique;
    if (turn < (actor.cooldowns.get(techIdx) ?? 0)) {
      continue;
    }
    if (taunted && tech.class === "status") {
      continue;
    }
    if (
      hasStatusFlag(actor, "forbidPriority", content) &&
      (tech.priority === "quick" || tech.priority === "swift")
    ) {
      continue;
    }
    const cost = techniqueCost(actor, tech, content);
    const affordable = actor.stamina >= cost;
    const priority = effectivePriority(actor, tech.priority, state);
    if (tech.class === "status") {
      if (!affordable) {
        continue;
      }
      const scoreStatus = (targetIdx: number, techniqueTargets: FighterState[]): number => {
        const value = effectListScore(
          actor,
          tech,
          tech.effects,
          techniqueTargets,
          fighters,
          state,
          content,
        );
        return value - cost * BATTLE_V2.aiStaminaPenalty;
      };
      if (tech.target === "1F") {
        for (const foe of foes) {
          const score = scoreStatus(foe.idx, [foe]);
          if (score > 0) {
            candidates.push({
              action: {
                kind: "tech",
                actor: actor.idx,
                techIdx,
                targetIdx: foe.idx,
                priority,
                tie,
              },
              score,
            });
          }
        }
      } else if (tech.target === "2F") {
        const score = scoreStatus(-1, foes);
        if (score > 0 && foes.length > 0) {
          candidates.push({
            action: {
              kind: "tech",
              actor: actor.idx,
              techIdx,
              targetIdx: -1,
              priority,
              tie,
            },
            score,
          });
        }
      } else if (tech.target === "ALLY") {
        for (const ally of livingAllies(fighters, actor)) {
          const score = scoreStatus(ally.idx, [ally]);
          if (score > 0) {
            candidates.push({
              action: {
                kind: "tech",
                actor: actor.idx,
                techIdx,
                targetIdx: ally.idx,
                priority,
                tie,
              },
              score,
            });
          }
        }
      } else if (tech.target === "SELF") {
        const score = scoreStatus(actor.idx, [actor]);
        if (score > 0) {
          candidates.push({
            action: {
              kind: "tech",
              actor: actor.idx,
              techIdx,
              targetIdx: actor.idx,
              priority,
              tie,
            },
            score,
          });
        }
      } else {
        const score = scoreStatus(-1, []);
        if (score > 0) {
          candidates.push({
            action: {
              kind: "tech",
              actor: actor.idx,
              techIdx,
              targetIdx: -1,
              priority,
              tie,
            },
            score,
          });
        }
      }
      continue;
    }
    if (foes.length === 0) {
      continue;
    }
    const spreadBp = tech.target === "2F" && foes.length >= 2 ? BATTLE_V2.spreadBp : BP;
    const multiHit = hasEffectKind(tech, "multi-hit")?.hits ?? 1;
    const targetGroups: Array<FighterState[] | null> =
      tech.target === "2F" ? [null] : foes.map((f) => [f]);
    for (const group of targetGroups) {
      const hits = group === null ? foes : group;
      let score = 0;
      let securesKo = false;
      for (const hit of hits) {
        const expectedPerHit = computeDamage(
          actor,
          hit,
          tech,
          { crit: false, rollBp: BATTLE_V2.aiRollBp, spreadBp },
          state,
          content,
          turnHits,
        ).damage;
        const minPerHit = computeDamage(
          actor,
          hit,
          tech,
          { crit: false, rollBp: BATTLE_V2.rollMinBp, spreadBp },
          state,
          content,
          turnHits,
        ).damage;
        const expected = expectedPerHit * multiHit;
        const minimum = minPerHit * multiHit;
        score += Math.max(1, Math.min(1000, Math.floor((expected * 1000) / hit.maxHp)));
        if (expected >= hit.hp) {
          score += BATTLE_V2.aiKoBonus;
        }
        if (minimum >= hit.hp) {
          securesKo = true;
        }
        const rider = effectListScore(actor, tech, tech.effects, [hit], fighters, state, content);
        score += rider;
        const drain = hasEffectKind(tech, "drain");
        if (drain) {
          const healed = Math.floor((expected * drain.pct) / 100);
          score += Math.min(1000, Math.floor((healed * 1000) / actor.maxHp));
        }
        const recoil = hasEffectKind(tech, "recoil");
        if (recoil) {
          const lost = Math.max(1, Math.floor(expected / recoil.divisor));
          score -= Math.min(1000, Math.floor((lost * 1000) / actor.maxHp));
        }
      }
      if (!affordable) {
        if (!securesKo) {
          continue;
        }
        const hpCost = (cost - actor.stamina) * overexertHpPerPoint(actor.level);
        if (actor.hp - hpCost < 1) {
          continue;
        }
        score -= hpCost * BATTLE_V2.aiHpCostPenalty;
      }
      score -= cost * BATTLE_V2.aiStaminaPenalty;
      if (score <= 0) {
        continue;
      }
      candidates.push({
        action: {
          kind: "tech",
          actor: actor.idx,
          techIdx,
          targetIdx: group === null ? -1 : (group[0] as FighterState).idx,
          priority,
          tie,
        },
        score,
      });
    }
  }
  let best = Number.NEGATIVE_INFINITY;
  for (const candidate of candidates) {
    if (candidate.score > best) {
      best = candidate.score;
    }
  }
  const tied = candidates.filter((candidate) => candidate.score === best);
  if (tied.length === 1) {
    return (tied[0] as { action: Action; score: number }).action;
  }
  const pick = tied[rng.nextInt(0, tied.length)] as { action: Action; score: number };
  return pick.action;
}

// ----------------------------------------------------------- resolution

function resolveRest(actor: FighterState, turn: number, events: BattleEventV2[]): void {
  actor.stamina = Math.min(actor.maxStamina, actor.stamina + restAmount(actor.maxStamina));
  if (hasStatus(actor, "winded")) {
    removeStatus(actor, "winded", turn, events);
  }
  events.push([turn, "rest", actor.idx, actor.stamina, actor.hp]);
}

function setWeather(
  weatherId: BattleWeatherId,
  turns: number,
  ambient: boolean,
  boostType: TypeId | undefined,
  turn: number,
  state: BattleState,
  fighters: readonly FighterState[],
  content: BattleContent,
  events: BattleEventV2[],
): void {
  const weather: WeatherState = {
    id: weatherId,
    turns: ambient ? 0 : turns,
    ambient,
  };
  if (boostType !== undefined) {
    weather.boostType = boostType;
  }
  state.field.weather = weatherId === "clear" ? null : weather;
  events.push([turn, "weather", weatherId, ambient ? 0 : turns]);
  if (weatherId !== "clear") {
    for (const fighter of fighters) {
      cureStatusesByWeather(fighter, weatherId, turn, content, events);
    }
  }
}

function setTerrain(
  terrainId: TerrainId,
  turns: number,
  homeground: boolean,
  turn: number,
  state: BattleState,
  events: BattleEventV2[],
): void {
  state.field.terrain = { id: terrainId, turns: homeground ? 0 : turns, homeground };
  events.push([turn, "terrain", terrainId, homeground ? 0 : turns]);
}

function addVeil(
  sideIdx: 0 | 1,
  veilId: VeilId,
  turns: number,
  turn: number,
  state: BattleState,
  events: BattleEventV2[],
): void {
  const side = state.sides[sideIdx];
  const existing = side.veils.find((veil) => veil.name === veilId);
  if (existing) {
    existing.turns = turns;
    existing.expiresTurn = turn + turns - 1;
  } else {
    if (side.veils.length >= BATTLE_V2.maxVeilsPerSide) {
      const removed = side.veils.shift();
      if (removed) {
        events.push([turn, "veil", sideIdx, removed.name, 0]);
      }
    }
    side.veils.push({ name: veilId, turns, expiresTurn: turn + turns - 1 });
  }
  events.push([turn, "veil", sideIdx, veilId, turns]);
}

function addHazard(
  sideIdx: 0 | 1,
  hazardId: HazardId,
  turn: number,
  state: BattleState,
  events: BattleEventV2[],
): void {
  const side = state.sides[sideIdx];
  if (side.hazards.some((hazard) => hazard.name === hazardId)) {
    return;
  }
  if (side.hazards.length >= BATTLE_V2.maxHazardsPerSide) {
    const removed = side.hazards.shift();
    if (removed) {
      events.push([turn, "hazard", sideIdx, removed.name, 0]);
    }
  }
  side.hazards.push({ name: hazardId });
  events.push([turn, "hazard", sideIdx, hazardId, 1]);
}

function applyMirefieldEntry(
  target: FighterState,
  turn: number,
  state: BattleState,
  content: BattleContent,
  events: BattleEventV2[],
): void {
  if (
    state.field.terrain?.id === "mirefield" &&
    !target.types.includes(TERRAIN_EFFECTS.mirefieldEntryImmunityType)
  ) {
    applyStage(
      target,
      TERRAIN_EFFECTS.mirefieldEntryStage.stat,
      TERRAIN_EFFECTS.mirefieldEntryStage.delta,
      turn,
      content,
      events,
    );
  }
}

function applyBuffEffect(
  target: FighterState,
  effect: Extract<TechniqueEffect, { kind: "buff" }>,
  turn: number,
  events: BattleEventV2[],
): void {
  const expiresTurn = turn + effect.turns;
  const existing = target.buffs.find((buff) => buff.name === effect.name);
  if (existing) {
    existing.expiresTurn = expiresTurn;
    existing.pct = effect.pct;
    existing.consumeOnUse = effect.consumeOnUse === true;
    if (effect.stat !== undefined) existing.stat = effect.stat;
    else delete existing.stat;
    if (effect.type !== undefined) existing.type = effect.type;
    else delete existing.type;
  } else {
    const buff: BuffInstance = {
      name: effect.name,
      pct: effect.pct,
      expiresTurn,
      consumeOnUse: effect.consumeOnUse === true,
    };
    if (effect.stat !== undefined) buff.stat = effect.stat;
    if (effect.type !== undefined) buff.type = effect.type;
    target.buffs.push(buff);
  }
  events.push([turn, "buff", target.idx, effect.name, effect.pct, effect.turns]);
}

function applyResetField(
  turn: number,
  fighters: readonly FighterState[],
  state: BattleState,
  events: BattleEventV2[],
): void {
  for (const fighter of fighters) {
    fighter.stages = { bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 };
  }
  state.field.weather = null;
  state.field.terrain = null;
  events.push([turn, "weather", "clear", 0]);
  events.push([turn, "terrain", "none", 0]);
  for (const sideIdx of [0, 1] as const) {
    const side = state.sides[sideIdx];
    for (const veil of side.veils) {
      events.push([turn, "veil", sideIdx, veil.name, 0]);
    }
    side.veils = [];
    for (const hazard of side.hazards) {
      events.push([turn, "hazard", sideIdx, hazard.name, 0]);
    }
    side.hazards = [];
  }
  events.push([turn, "reset"]);
}

function effectChance(effect: TechniqueEffect, tech: Technique, state: BattleState): number {
  if (effect.kind !== "status") {
    return 100;
  }
  let chance = effect.chance ?? 100;
  if (
    weatherIdOf(state) === "thunderhead" &&
    tech.type === "storm" &&
    effect.status === "shocked"
  ) {
    chance = Math.min(100, chance * 2);
  }
  return chance;
}

function rollEffectChances(
  effects: readonly TechniqueEffect[],
  tech: Technique,
  state: BattleState,
  rng: Rng,
): Map<TechniqueEffect, boolean> {
  const outcomes = new Map<TechniqueEffect, boolean>();
  for (const effect of effects) {
    const chance = effectChance(effect, tech, state);
    outcomes.set(effect, chance >= 100 ? true : rng.nextInt(0, 100) < chance);
  }
  return outcomes;
}

function consumeOnUseBuffs(
  actor: FighterState,
  type: AttackTypeId,
  turn: number,
  events: BattleEventV2[],
): void {
  for (const buff of [...actor.buffs]) {
    if (buff.consumeOnUse && buff.type === type) {
      actor.buffs = actor.buffs.filter((entry) => entry !== buff);
      events.push([turn, "buff", actor.idx, buff.name, 0, 0]);
    }
  }
}

function applyEffects(
  actor: FighterState,
  tech: Technique,
  effects: readonly TechniqueEffect[],
  techniqueTargets: readonly FighterState[],
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
  chances: ReadonlyMap<TechniqueEffect, boolean>,
  turn: number,
  events: BattleEventV2[],
  knockedOut: string[],
  totalDamage: number,
): void {
  const foeSide: 0 | 1 = actor.side === 0 ? 1 : 0;
  for (const effect of effects) {
    switch (effect.kind) {
      case "status": {
        if (!(chances.get(effect) ?? true)) {
          break;
        }
        const targets = effectTargets(effect.target, actor, techniqueTargets, fighters).filter(
          (target) =>
            effect.ifTargetHasStatus === undefined || hasStatus(target, effect.ifTargetHasStatus),
        );
        for (const target of targets) {
          applyStatus(target, effect.status, effect.turns, turn, state, content, events);
        }
        break;
      }
      case "stage": {
        const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
        for (const target of targets) {
          applyStage(target, effect.stat, effect.delta, turn, content, events);
        }
        break;
      }
      case "terrain":
        setTerrain(effect.set, effect.turns, false, turn, state, events);
        break;
      case "weather":
        setWeather(
          effect.set,
          effect.turns,
          false,
          undefined,
          turn,
          state,
          fighters,
          content,
          events,
        );
        break;
      case "buff": {
        const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
        for (const target of targets) {
          applyBuffEffect(target, effect, turn, events);
        }
        break;
      }
      case "veil":
        addVeil(
          tech.target === "FSIDE" ? foeSide : actor.side,
          effect.name,
          effect.turns,
          turn,
          state,
          events,
        );
        break;
      case "hazard":
        addHazard(foeSide, effect.name, turn, state, events);
        break;
      case "heal": {
        const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
        for (const target of targets) {
          const amount = Math.max(1, Math.floor((target.maxHp * effect.pct) / 100));
          healFighter(target, amount, turn, content, events, "heal");
        }
        break;
      }
      case "cleanse": {
        const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
        for (const target of targets) {
          clearNegativeStatuses(
            target,
            effect.all ? "all" : (effect.count ?? 1),
            turn,
            content,
            events,
          );
        }
        break;
      }
      case "steal-stage": {
        const targets = effectTargets("target", actor, techniqueTargets, fighters);
        for (const target of targets) {
          let bestStat: BattleStatKey | null = null;
          let bestStage = 0;
          for (const stat of BATTLE_STAT_KEYS) {
            if (target.stages[stat] > bestStage) {
              bestStage = target.stages[stat];
              bestStat = stat;
            }
          }
          if (bestStat !== null && bestStage > 0) {
            applyStage(target, bestStat, -1, turn, content, events);
            applyStage(actor, bestStat, 1, turn, content, events);
          }
        }
        break;
      }
      case "brace":
        actor.brace = true;
        events.push([turn, "brace", actor.idx]);
        break;
      case "cover":
        actor.cover = true;
        events.push([turn, "cover", actor.idx, -1, -1]);
        break;
      case "taunt": {
        const targets = effectTargets("target", actor, techniqueTargets, fighters);
        for (const target of targets) {
          target.tauntTurns = effect.turns;
          target.tauntAppliedTurn = turn;
          events.push([turn, "taunt", target.idx, target.tauntTurns, target.hp]);
        }
        break;
      }
      case "reset-field":
        applyResetField(turn, fighters, state, events);
        break;
      case "restore-stamina": {
        const amount = Math.max(1, Math.floor((actor.maxStamina * effect.pct) / 100));
        const before = actor.stamina;
        actor.stamina = Math.min(actor.maxStamina, actor.stamina + amount);
        if (actor.stamina !== before) {
          events.push([turn, "sta", actor.idx, actor.stamina, actor.hp]);
        }
        break;
      }
      case "drain": {
        if (totalDamage > 0) {
          const amount = Math.max(1, Math.floor((totalDamage * effect.pct) / 100));
          healFighter(actor, amount, turn, content, events, "heal");
        }
        break;
      }
      case "recoil": {
        if (totalDamage > 0 && !actor.ko) {
          const amount = Math.max(1, Math.floor(totalDamage / effect.divisor));
          actor.hp = Math.max(0, actor.hp - amount);
          events.push([turn, "recoil", actor.idx, amount, actor.hp]);
          if (actor.hp === 0) {
            markKnockedOut(actor, turn, knockedOut, events);
          }
        }
        break;
      }
      case "high-crit":
      case "multi-hit":
      case "conditional-power":
      case "break":
        break;
    }
  }
}

function resolveTechnique(
  action: Extract<Action, { kind: "tech" }>,
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
  rng: Rng,
  turn: number,
  events: BattleEventV2[],
  knockedOut: string[],
  turnHits: Map<number, Set<number>>,
): void {
  const actor = fighters[action.actor] as FighterState;
  const tech = actor.techs[action.techIdx] as Technique;
  const cost = techniqueCost(actor, tech, content);
  const affordable = actor.stamina >= cost;
  let overexert = false;
  let hpCost = 0;
  if (!affordable) {
    hpCost = (cost - actor.stamina) * overexertHpPerPoint(actor.level);
    if (actor.hp - hpCost < 1) {
      resolveRest(actor, turn, events);
      return;
    }
    overexert = true;
  }
  const targets = resolveTargets(
    actor,
    tech,
    action.targetIdx,
    fighters,
    turn,
    action.techIdx,
    events,
  );
  if (targets.length === 0 && (tech.target === "1F" || tech.target === "2F")) {
    return;
  }
  events.push([turn, "tech", actor.idx, action.techIdx, targets[0]?.idx ?? -1]);
  if (overexert) {
    actor.stamina = 0;
    actor.hp -= hpCost;
    events.push([turn, "sta", actor.idx, 0, actor.hp]);
    applyStatus(actor, "winded", undefined, turn, state, content, events);
  } else if (cost > 0) {
    actor.stamina -= cost;
    events.push([turn, "sta", actor.idx, actor.stamina, actor.hp]);
  }
  if (tech.cooldown > 0) {
    actor.cooldowns.set(action.techIdx, turn + tech.cooldown + 1);
  }
  if (tech.class === "status") {
    const chances = rollEffectChances(tech.effects, tech, state, rng);
    applyEffects(
      actor,
      tech,
      tech.effects,
      targets,
      fighters,
      state,
      content,
      chances,
      turn,
      events,
      knockedOut,
      0,
    );
    return;
  }
  const forcedCrit = hasStatus(actor, "focused");
  const accBp = accuracyBpFor(actor, tech, state);
  if (rng.nextInt(0, BP) >= accBp) {
    for (const target of targets) {
      events.push([turn, "miss", actor.idx, target.idx, action.techIdx]);
    }
    if (forcedCrit) {
      removeStatus(actor, "focused", turn, events);
    }
    consumeOnUseBuffs(actor, tech.type, turn, events);
    return;
  }
  const critRoll = rng.nextInt(0, BP);
  const crit = forcedCrit || critRoll < critChanceBpFor(tech);
  const rollBp =
    BATTLE_V2.rollMinBp + rng.nextInt(0, BATTLE_V2.rollMaxBp - BATTLE_V2.rollMinBp + 1);
  const chances = rollEffectChances(tech.effects, tech, state, rng);
  const spreadBp = tech.target === "2F" && targets.length >= 2 ? BATTLE_V2.spreadBp : BP;
  const multiHit = hasEffectKind(tech, "multi-hit")?.hits ?? 1;
  const breakEffect = hasEffectKind(tech, "break");
  let totalDamage = 0;
  for (const target of targets) {
    if (target.ko) {
      continue;
    }
    if (breakEffect) {
      if (breakEffect.removes.includes("evading") && hasStatus(target, "evading")) {
        removeStatus(target, "evading", turn, events);
      }
      if (breakEffect.removes.includes("brace") && target.brace) {
        target.brace = false;
      }
    }
    if (target.brace) {
      events.push([turn, "block", actor.idx, target.idx, action.techIdx, "brace"]);
      continue;
    }
    if (hasStatus(target, "evading")) {
      removeStatus(target, "evading", turn, events);
      events.push([turn, "block", actor.idx, target.idx, action.techIdx, "evading"]);
      continue;
    }
    let targetDamage = 0;
    for (let hitIndex = 0; hitIndex < multiHit; hitIndex++) {
      const { damage, flags, typeBp } = computeDamage(
        actor,
        target,
        tech,
        { crit, rollBp, spreadBp },
        state,
        content,
        turnHits,
      );
      target.hp = Math.max(0, target.hp - damage);
      targetDamage += damage;
      totalDamage += damage;
      events.push([turn, "hit", actor.idx, target.idx, action.techIdx, damage, target.hp, flags]);
      if (typeBp >= BATTLE_V2.chemistryMinBp) {
        const before = actor.stamina;
        actor.stamina = Math.min(actor.maxStamina, actor.stamina + BATTLE_V2.chemistryRefund);
        if (actor.stamina !== before) {
          events.push([turn, "sta", actor.idx, actor.stamina, actor.hp]);
        }
      }
      target.hitThisTurn = true;
      const hitters = turnHits.get(target.idx) ?? new Set<number>();
      hitters.add(actor.idx);
      turnHits.set(target.idx, hitters);
      if (target.hp === 0) {
        markKnockedOut(target, turn, knockedOut, events);
        break;
      }
      wakeFromSleep(target, turn, state, content, events);
    }
    if (targetDamage > 0 && !target.ko) {
      const hitEffects = tech.effects.filter(
        (effect) => effect.kind !== "drain" && effect.kind !== "recoil",
      );
      applyEffects(
        actor,
        tech,
        hitEffects,
        [target],
        fighters,
        state,
        content,
        chances,
        turn,
        events,
        knockedOut,
        targetDamage,
      );
    }
  }
  const actionEffects = tech.effects.filter(
    (effect) => effect.kind === "drain" || effect.kind === "recoil",
  );
  if (actionEffects.length > 0 && totalDamage > 0) {
    applyEffects(
      actor,
      tech,
      actionEffects,
      targets,
      fighters,
      state,
      content,
      chances,
      turn,
      events,
      knockedOut,
      totalDamage,
    );
  }
  if (forcedCrit) {
    removeStatus(actor, "focused", turn, events);
  }
  consumeOnUseBuffs(actor, tech.type, turn, events);
}

// ------------------------------------------------------------ turn loop

function endOfTurn(
  turn: number,
  fighters: FighterState[],
  state: BattleState,
  content: BattleContent,
  rng: Rng,
  events: BattleEventV2[],
  knockedOut: string[],
): void {
  for (const fighter of fighters) {
    if (fighter.ko) {
      continue;
    }
    for (const instance of [...fighter.statuses]) {
      if (fighter.ko) {
        break;
      }
      const def = content.statuses.get(instance.id);
      if (!def) {
        continue;
      }
      if (turn > instance.appliedTurn) {
        if (def.tick) {
          const amount = Math.max(1, Math.floor(fighter.maxHp / def.tick.divisor));
          if (def.tick.kind === "damage") {
            fighter.hp = Math.max(0, fighter.hp - amount);
            events.push([turn, "tick", fighter.idx, instance.id, -amount, fighter.hp]);
            if (fighter.hp === 0) {
              markKnockedOut(fighter, turn, knockedOut, events);
              break;
            }
          } else {
            healFighter(fighter, amount, turn, content, events, "tick", instance.id);
          }
        }
        if (def.tickStage) {
          applyStage(fighter, def.tickStage.stat, def.tickStage.delta, turn, content, events);
        }
        if (def.flags.includes("randomStageDrop")) {
          const stat = BATTLE_STAT_KEYS[rng.nextInt(0, BATTLE_STAT_KEYS.length)] as BattleStatKey;
          applyStage(fighter, stat, -1, turn, content, events);
        }
      }
      if (turn >= instance.expiresTurn) {
        removeStatus(fighter, instance.id, turn, events);
      }
    }
  }
  const terrain = state.field.terrain;
  if (terrain) {
    for (const fighter of fighters) {
      if (fighter.ko) {
        continue;
      }
      if (terrain.id === "overgrowth") {
        const amount = Math.max(
          1,
          Math.floor(fighter.maxHp / TERRAIN_EFFECTS.overgrowthHealDivisor),
        );
        healFighter(fighter, amount, turn, content, events, "heal");
      } else if (terrain.id === "tidepool" && hasStatus(fighter, "soaked")) {
        const amount = Math.max(1, Math.floor(fighter.maxHp / TERRAIN_EFFECTS.tidepoolHealDivisor));
        healFighter(fighter, amount, turn, content, events, "heal");
      }
    }
  }
  for (const fighter of fighters) {
    if (fighter.ko) {
      continue;
    }
    for (const buff of [...fighter.buffs]) {
      if (turn >= buff.expiresTurn) {
        fighter.buffs = fighter.buffs.filter((entry) => entry !== buff);
        events.push([turn, "buff", fighter.idx, buff.name, 0, 0]);
      }
    }
    fighter.brace = false;
    fighter.cover = false;
    if (fighter.tauntTurns > 0 && turn > fighter.tauntAppliedTurn) {
      fighter.tauntTurns -= 1;
    }
    fighter.hitThisTurn = false;
  }
  for (const sideIdx of [0, 1] as const) {
    const side = state.sides[sideIdx];
    for (const veil of [...side.veils]) {
      if (turn >= veil.expiresTurn) {
        side.veils = side.veils.filter((entry) => entry !== veil);
        events.push([turn, "veil", sideIdx, veil.name, 0]);
      }
    }
  }
  const weather = state.field.weather;
  if (weather && !weather.ambient) {
    weather.turns -= 1;
    if (weather.turns <= 0) {
      const ambient = state.field.ambient;
      if (ambient.id !== "clear") {
        setWeather(ambient.id, 0, true, ambient.boostType, turn, state, fighters, content, events);
      } else {
        state.field.weather = null;
        events.push([turn, "weather", "clear", 0]);
      }
    }
  }
  const activeTerrain = state.field.terrain;
  if (activeTerrain && !activeTerrain.homeground) {
    activeTerrain.turns -= 1;
    if (activeTerrain.turns <= 0) {
      setTerrain(state.field.homeTerrain, 0, true, turn, state, events);
    }
  }
  for (const fighter of fighters) {
    if (fighter.ko || fighter.stamina >= fighter.maxStamina) {
      continue;
    }
    const before = fighter.stamina;
    fighter.stamina = Math.min(
      fighter.maxStamina,
      fighter.stamina + staminaRegen(fighter.maxStamina),
    );
    if (fighter.stamina !== before) {
      events.push([turn, "sta", fighter.idx, fighter.stamina, fighter.hp]);
    }
  }
}

function enterField(
  fighter: FighterState,
  turn: number,
  state: BattleState,
  content: BattleContent,
  events: BattleEventV2[],
  knockedOut: string[],
): void {
  fighter.active = true;
  events.push([turn, "enter", fighter.idx, fighter.hp, fighter.stamina]);
  const hazards = state.sides[fighter.side].hazards;
  if (hazards.some((hazard) => hazard.name === "shardfield") && !fighter.ko) {
    const damage = Math.max(1, Math.floor(fighter.maxHp / 8));
    fighter.hp = Math.max(0, fighter.hp - damage);
    events.push([turn, "hazard-hit", fighter.idx, "shardfield", damage, fighter.hp]);
    if (fighter.hp === 0) {
      markKnockedOut(fighter, turn, knockedOut, events);
      return;
    }
  }
  applyMirefieldEntry(fighter, turn, state, content, events);
}

/** Simulates one battle v2 with the bundled content (or a test content bundle). */
export function simulateBattleV2(
  input: BattleInputV2,
  content: BattleContent = BATTLE_CONTENT,
): BattleResultV2 {
  const { fighters, slotCounts } = parseInput(input, content);
  const rng = createRng(`battle:v2:${input.seed}`);
  const events: BattleEventV2[] = [];
  const knockedOut: string[] = [];
  const ambient = ambientWeatherFor(input.field.weather);
  const homeTerrain = BIOME_TERRAIN[input.field.homeground ?? input.field.biome];
  const state: BattleState = {
    field: {
      weather:
        ambient.id === "clear"
          ? null
          : {
              id: ambient.id,
              turns: 0,
              ambient: true,
              ...(ambient.boostType ? { boostType: ambient.boostType } : {}),
            },
      terrain: { id: homeTerrain, turns: 0, homeground: true },
      ambient,
      homeTerrain,
    },
    sides: [
      { veils: [], hazards: [] },
      { veils: [], hazards: [] },
    ],
  };
  const finish = (winner: BattleSide, turns: number): BattleResultV2 => {
    events.push([turns, "end", winner]);
    return { version: 2, winner, turns, knockedOut, events };
  };
  const sideAlive = (side: 0 | 1) => fighters.some((f) => f.side === side && !f.ko);
  if (!sideAlive(1)) {
    return finish("attacker", 0);
  }
  if (!sideAlive(0)) {
    return finish("defender", 0);
  }
  if (state.field.weather) {
    events.push([0, "weather", state.field.weather.id, 0]);
  }
  events.push([0, "terrain", homeTerrain, 0]);
  for (const fighter of fighters) {
    if (fighter.active && !fighter.ko) {
      applyMirefieldEntry(fighter, 0, state, content, events);
    }
  }
  let turn = 0;
  let winner: BattleSide | null = null;
  while (turn < BATTLE_V2.maxTurns) {
    turn += 1;
    events.push([turn, "round"]);
    for (const fighter of fighters) {
      fighter.hitThisTurn = false;
    }
    const turnHits = new Map<number, Set<number>>();
    for (const fighter of fighters) {
      if (fighter.active && !fighter.ko) {
        fighter.tie = rng.nextFloat();
      }
    }
    const actions: Action[] = [];
    for (const fighter of fighters) {
      if (fighter.active && !fighter.ko) {
        actions.push(chooseAction(fighter, fighters, state, content, rng, turn, turnHits));
      }
    }
    const actionInfo = actions.map((action) => {
      const actor = fighters[action.actor] as FighterState;
      const priority = action.priority;
      let rank = priorityRankOf(priority);
      if (priority === "quick" && actor.trait === "lightweight") {
        rank = LIGHTWEIGHT_QUICK_RANK;
      }
      const shocked = hasStatus(actor, "shocked");
      return {
        action,
        rank,
        shocked,
        initiative: initiativeOf(actor, priority, state, content),
      };
    });
    actionInfo.sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(a.shocked) - Number(b.shocked) ||
        b.initiative - a.initiative ||
        a.action.tie - b.action.tie ||
        a.action.actor - b.action.actor,
    );
    for (const info of actionInfo) {
      const action = info.action;
      const actor = fighters[action.actor] as FighterState;
      if (actor.ko || !actor.active) {
        continue;
      }
      if (action.kind === "rest") {
        resolveRest(actor, turn, events);
      } else {
        const chosen = actor.techs[action.techIdx] as Technique;
        if (actor.tauntTurns > 0 && chosen.class === "status") {
          continue;
        }
        resolveTechnique(action, fighters, state, content, rng, turn, events, knockedOut, turnHits);
      }
      if (aliveActive(fighters, 0).length === 0 || aliveActive(fighters, 1).length === 0) {
        break;
      }
    }
    endOfTurn(turn, fighters, state, content, rng, events, knockedOut);
    for (const side of [0, 1] as const) {
      let alive = fighters.filter((f) => f.side === side && f.active && !f.ko);
      while (alive.length < slotCounts[side]) {
        const next = fighters.find((f) => f.side === side && !f.active && !f.ko);
        if (!next) {
          break;
        }
        enterField(next, turn, state, content, events, knockedOut);
        alive = fighters.filter((f) => f.side === side && f.active && !f.ko);
      }
    }
    if (!sideAlive(1)) {
      winner = "attacker";
      break;
    }
    if (!sideAlive(0)) {
      winner = "defender";
      break;
    }
  }
  return finish(winner ?? "defender", turn);
}

/** Replay log metadata + events for a simulated v2 battle (mirrors v1 `toBattleLog`). */
export function toBattleLogV2(input: BattleInputV2, result: BattleResultV2): BattleLogV2 {
  const combatants: BattleLogCombatantV2[] = [];
  for (const side of [0, 1] as const) {
    const sideKey: BattleSide = side === 0 ? "attacker" : "defender";
    for (const creature of input.sides[side].creatures) {
      const combatant: BattleLogCombatantV2 = {
        id: creature.id,
        side: sideKey,
        speciesId: creature.speciesId ?? creature.archetypeId ?? creature.id,
        level: creature.level,
        types: [...creature.types],
        maxHp: Math.max(1, creature.stats.vigor),
        maxStamina: Math.max(1, creature.stats.stamina),
        techniques: [...creature.techniques],
      };
      if (creature.trait !== undefined) {
        combatant.trait = creature.trait;
      }
      if (creature.item !== undefined) {
        combatant.item = creature.item;
      }
      combatants.push(combatant);
    }
  }
  return {
    v: 2,
    winner: result.winner,
    turns: result.turns,
    combatants,
    events: result.events,
  };
}

/** The content version a battle input was built with (default when omitted). */
export function battleDataVersion(input: BattleInputV2): string {
  return input.dataVersion ?? BATTLE_CONTENT_VERSION;
}

/** Exported for tests: the power conditions the engine understands. */
export const ENGINE_POWER_CONDITIONS: readonly PowerCondition[] = POWER_CONDITIONS;
