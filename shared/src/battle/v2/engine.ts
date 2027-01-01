import type { BattleSide } from "../../battle";
import { createRng, type Rng } from "../../rng";
import { STAT7_KEYS, type Stats7 } from "../../species-stats-rules";
import { type AttackTypeId, BP, effectivenessBp, TYPE_IDS, type TypeId } from "../../type-chart";
import { PHASE_IDS, type PhaseId } from "../../world/clock";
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
  maxOrderSlots,
  type OrderCondition,
  type OrderRule,
  type Orders,
  type OrderTargetId,
  parseOrders,
} from "./orders";
import type { PassiveEffect } from "./passives";
import {
  applyDamageModifiers,
  BATTLE_V2,
  baseDamage,
  clampStage,
  duskAdjustedDamage,
  duskDamageBp,
  HIT_FLAGS,
  initiativeWits,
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
  type TechniqueSynergy,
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
// values them. Traits, quirks, items and auras arrive in B2b; orders in B3;
// doubles synergy and Dusk damage in B4.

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
  /** Saved orders (B3, ADR-0117); omitted or empty rules falls back to the default AI. */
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
  /** Home advantage in a den in a biome this side's tribe controls (ADR-0160). */
  home?: boolean;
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
  | [turn: number, kind: "synergy", actor: number, partner: number, tech: number]
  | [turn: number, kind: "withdraw", actor: number]
  | [turn: number, kind: "brace", actor: number]
  | [turn: number, kind: "cover", actor: number, target: number, tech: number]
  | [turn: number, kind: "recoil", actor: number, damage: number, hpAfter: number]
  | [turn: number, kind: "reset"]
  | [turn: number, kind: "trait" | "quirk" | "item", actor: number, id: string, hpAfter: number]
  | [
      turn: number,
      kind: "passive-hit",
      actor: number,
      source: number,
      damage: number,
      hpAfter: number,
    ]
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
  quirk?: string;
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
  orders?: Orders;
  bond: number;
  /** Turn the fighter entered the field; 0 for the initial active creatures. */
  enteredTurn: number;
  /** Index of the fighter that last landed a hit on this one, or -1. */
  lastHitBy: number;
  /** Last turn (>= 1) this fighter gained a positive stat stage, or -1. */
  gainedStageTurn: number;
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
  /** Once-per-battle passive triggers (Sturdy Frame, Second Skin, ...). */
  triggered: Set<string>;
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
  defending: boolean;
  home: boolean;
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
  phase: PhaseId;
}

interface BattleState {
  field: FieldState;
  sides: [SideState, SideState];
  /** All fighters, attacker side then defender side, for auras and partner triggers. */
  fighters: FighterState[];
}

type Action =
  | { kind: "rest"; actor: number; priority: PriorityTier; tie: number }
  | { kind: "withdraw"; actor: number; priority: PriorityTier; tie: number }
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
  let bond = 0;
  if (raw.bond !== undefined && raw.bond !== null) {
    if (
      typeof raw.bond !== "number" ||
      !Number.isInteger(raw.bond) ||
      raw.bond < 0 ||
      raw.bond > 100
    ) {
      fail(`${where}.bond must be an integer 0-100`);
    }
    bond = raw.bond;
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
    bond,
    enteredTurn: 0,
    lastHitBy: -1,
    gainedStageTurn: -1,
    brace: false,
    cover: false,
    cooldowns: new Map(),
    active: false,
    ko: false,
    tie: 0,
    hitThisTurn: false,
    triggered: new Set(),
  };
  if (raw.trait !== undefined && raw.trait !== null) {
    if (typeof raw.trait !== "string" || !content.traits.has(raw.trait)) {
      fail(`${where}.trait is unknown: ${String(raw.trait)}`);
    }
    fighter.trait = raw.trait;
  }
  if (raw.quirk !== undefined && raw.quirk !== null) {
    if (typeof raw.quirk !== "string" || !content.quirks.has(raw.quirk)) {
      fail(`${where}.quirk is unknown: ${String(raw.quirk)}`);
    }
    fighter.quirk = raw.quirk;
  }
  if (raw.item !== undefined && raw.item !== null) {
    if (typeof raw.item !== "string" || !content.items.has(raw.item)) {
      fail(`${where}.item is unknown: ${String(raw.item)}`);
    }
    fighter.item = raw.item;
  }
  if (raw.orders !== undefined && raw.orders !== null) {
    const parsedOrders = parseOrders(raw.orders, {
      catalogue: content.orders,
      maxRules: content.orders.slots.max,
    });
    if (!parsedOrders.ok) {
      fail(`${where}.orders: ${parsedOrders.error}`);
    }
    fighter.orders = parsedOrders.orders;
  }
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

// --------------------------------------------------------------- passives

type PassiveSource = "trait" | "quirk" | "item";

interface SourcedEffect {
  source: PassiveSource;
  id: string;
  effect: PassiveEffect;
}

function traitEffects(fighter: FighterState, content: BattleContent): PassiveEffect[] {
  if (!fighter.trait) {
    return [];
  }
  return [...(content.traits.get(fighter.trait)?.effects ?? [])];
}

function quirkEffects(fighter: FighterState, content: BattleContent): PassiveEffect[] {
  if (!fighter.quirk) {
    return [];
  }
  return [...(content.quirks.get(fighter.quirk)?.effects ?? [])];
}

/** Held item effects, disabled while the holder has a disableItem status (Tarnished). */
function itemEffects(fighter: FighterState, content: BattleContent): PassiveEffect[] {
  if (!fighter.item || hasStatusFlag(fighter, "disableItem", content)) {
    return [];
  }
  return [...(content.items.get(fighter.item)?.effects ?? [])];
}

function sourcedPassives(fighter: FighterState, content: BattleContent): SourcedEffect[] {
  const out: SourcedEffect[] = [];
  if (fighter.trait) {
    for (const effect of traitEffects(fighter, content)) {
      out.push({ source: "trait", id: fighter.trait, effect });
    }
  }
  if (fighter.quirk) {
    for (const effect of quirkEffects(fighter, content)) {
      out.push({ source: "quirk", id: fighter.quirk, effect });
    }
  }
  if (fighter.item) {
    for (const effect of itemEffects(fighter, content)) {
      out.push({ source: "item", id: fighter.item, effect });
    }
  }
  return out;
}

function passivesOfKind<K extends PassiveEffect["kind"]>(
  fighter: FighterState,
  content: BattleContent,
  kind: K,
): Extract<PassiveEffect, { kind: K }>[] {
  const out: Extract<PassiveEffect, { kind: K }>[] = [];
  for (const { effect } of sourcedPassives(fighter, content)) {
    if (effect.kind === kind) {
      out.push(effect as Extract<PassiveEffect, { kind: K }>);
    }
  }
  return out;
}

function hasPassiveEffect(
  fighter: FighterState,
  content: BattleContent,
  kind: PassiveEffect["kind"],
): boolean {
  return sourcedPassives(fighter, content).some(({ effect }) => effect.kind === kind);
}

function hasPassiveStatusImmunity(
  fighter: FighterState,
  statusId: StatusId,
  content: BattleContent,
): boolean {
  return passivesOfKind(fighter, content, "status-immunity").some((effect) =>
    effect.statuses.includes(statusId),
  );
}

function logPassive(
  source: PassiveSource,
  fighter: FighterState,
  id: string,
  turn: number,
  events: BattleEventV2[],
): void {
  events.push([turn, source, fighter.idx, id, fighter.hp]);
}

/** Hoarder's held-item boost: x1.5 (15,000 bp) on item numeric effects, otherwise 10,000. */
function itemScaleBp(fighter: FighterState, content: BattleContent): number {
  let bp = BP;
  for (const effect of [...traitEffects(fighter, content), ...quirkEffects(fighter, content)]) {
    if (effect.kind === "item-boost") {
      bp = Math.floor((bp * (BP + effect.pct * 100)) / BP);
    }
  }
  return bp;
}

/** Converts an item percent (15 = +15%) to basis points, applying Hoarder. */
function itemPctBp(fighter: FighterState, pct: number, content: BattleContent): number {
  return Math.floor((pct * 100 * itemScaleBp(fighter, content)) / BP);
}

/** Converts an item turn count, applying Hoarder. */
function itemTurns(fighter: FighterState, turns: number, content: BattleContent): number {
  return Math.floor((turns * itemScaleBp(fighter, content)) / BP);
}

/** A 1/divisor item heal fraction in basis points (1/8 = 1250), applying Hoarder. */
function itemFractionBp(fighter: FighterState, divisor: number, content: BattleContent): number {
  return Math.floor((Math.floor(BP / divisor) * itemScaleBp(fighter, content)) / BP);
}

interface AuraBoost {
  name: string;
  source: PassiveSource;
  id: string;
  effect: Extract<PassiveEffect, { kind: "aura" }>;
  pctBp: number;
}

/**
 * Active auras affecting one fighter (design 7.3): auras radiate from living
 * active allies on its side, one per name with the strongest copy winning, at
 * most two aura sources per side; a partner aura skips its own source. Auras
 * end as soon as the source is KO'd or withdrawn (not active).
 */
function activeAurasFor(
  fighter: FighterState,
  state: BattleState,
  content: BattleContent,
): AuraBoost[] {
  const side = fighter.side;
  const sources = state.fighters
    .filter(
      (f) =>
        f.side === side &&
        f.active &&
        !f.ko &&
        sourcedPassives(f, content).some(({ effect }) => effect.kind === "aura"),
    )
    .sort((a, b) => a.idx - b.idx)
    .slice(0, BATTLE_V2.maxAurasPerSide);
  const byName = new Map<string, AuraBoost>();
  for (const src of sources) {
    for (const { source, id, effect } of sourcedPassives(src, content)) {
      if (effect.kind !== "aura") {
        continue;
      }
      if (effect.scope === "partner" && src.idx === fighter.idx) {
        continue;
      }
      const pctBp = source === "item" ? itemPctBp(src, effect.pct, content) : effect.pct * 100;
      const existing = byName.get(effect.name);
      if (!existing || pctBp > existing.pctBp) {
        byName.set(effect.name, { name: effect.name, source, id, effect, pctBp });
      }
    }
  }
  return [...byName.values()];
}

function auraTypeBp(
  fighter: FighterState,
  type: AttackTypeId,
  state: BattleState,
  content: BattleContent,
): number {
  let best = 0;
  for (const aura of activeAurasFor(fighter, state, content)) {
    if (aura.effect.type === type) {
      best = Math.max(best, aura.pctBp);
    }
  }
  return BP + best;
}

function auraStatBp(
  fighter: FighterState,
  stat: BattleStatKey,
  state: BattleState,
  content: BattleContent,
): number {
  let best = 0;
  for (const aura of activeAurasFor(fighter, state, content)) {
    if (aura.effect.stat === stat) {
      best = Math.max(best, aura.pctBp);
    }
  }
  return BP + best;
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
  if (target.quirk && (def.immuneQuirks ?? []).includes(target.quirk)) {
    return true;
  }
  if (hasPassiveStatusImmunity(target, def.id, content)) {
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
  target: FighterState,
  content: BattleContent,
): number {
  if (def.untilUsed) {
    return 0;
  }
  let turns = requestedTurns ?? def.duration;
  const weatherId = state.field.weather?.id;
  if (weatherId !== undefined && (def.extendedByWeather ?? []).includes(weatherId)) {
    turns += 1;
  }
  for (const { effect } of sourcedPassives(target, content)) {
    if (effect.kind !== "status-duration") {
      continue;
    }
    if (effect.status !== undefined && effect.status !== def.id) {
      continue;
    }
    if (effect.statusKind !== undefined && effect.statusKind !== def.kind) {
      continue;
    }
    if (effect.set !== undefined) {
      turns = effect.set;
    } else if (effect.delta !== undefined) {
      turns = Math.max(effect.min ?? 1, turns + effect.delta);
    }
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
  if (def.kind === "negative") {
    const sourced = sourcedPassives(target, content);
    const ignore = sourced.find(({ effect }) => effect.kind === "ignore-first-negative");
    if (ignore && !target.triggered.has("second-skin")) {
      target.triggered.add("second-skin");
      logPassive(ignore.source, target, ignore.id, turn, events);
      return false;
    }
    const charm = sourced.find(
      ({ source, effect }) =>
        effect.kind === "cleanse-first-negative" &&
        !target.triggered.has(`cleanse-first-negative:${source}`),
    );
    if (charm) {
      target.triggered.add(`cleanse-first-negative:${charm.source}`);
      logPassive(charm.source, target, charm.id, turn, events);
      return false;
    }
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
  const resolvedTurns = statusTurnsFor(def, turns, state, target, content);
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
  source?: FighterState,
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
  if (delta < 0) {
    const sourced = sourcedPassives(target, content);
    const stubborn = sourced.find(({ effect }) => effect.kind === "ignore-first-stage-drop");
    if (stubborn && !target.triggered.has("ignore-first-stage-drop")) {
      target.triggered.add("ignore-first-stage-drop");
      logPassive(stubborn.source, target, stubborn.id, turn, events);
      return 0;
    }
    if (source && source.idx !== target.idx && source.side !== target.side) {
      const mirror = sourced.find(
        ({ source: kind, effect }) =>
          effect.kind === "reflect-first-stage-drop" &&
          !target.triggered.has(`reflect-first-stage-drop:${kind}`),
      );
      if (mirror) {
        target.triggered.add(`reflect-first-stage-drop:${mirror.source}`);
        logPassive(mirror.source, target, mirror.id, turn, events);
        if (!source.ko) {
          applyStage(source, stat, delta, turn, content, events);
        }
        return 0;
      }
    }
  }
  target.stages[stat] = after;
  const applied = after - before;
  if (applied > 0 && turn >= 1) {
    target.gainedStageTurn = turn;
  }
  events.push([turn, "stage", target.idx, stat, applied, after, target.hp]);
  return applied;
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
  stageMode: "normal" | "attacker-crit" | "defender-crit" | "no-stage",
  state: BattleState,
  content: BattleContent,
): number {
  let stage = fighter.stages[stat];
  if (stageMode === "no-stage") {
    stage = 0;
  } else if (stageMode === "attacker-crit") {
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
  for (const { source, effect } of sourcedPassives(fighter, content)) {
    if (effect.kind === "stat-mod" && effect.stat === stat) {
      const bp = source === "item" ? itemPctBp(fighter, effect.pct, content) : effect.pct * 100;
      value = Math.floor((value * (BP + bp)) / BP);
    }
  }
  value = Math.floor((value * auraStatBp(fighter, stat, state, content)) / BP);
  if (stat === "guard" && state.field.weather?.id === "snow" && fighter.types.includes("frost")) {
    value = Math.floor((value * BATTLE_V2.snowFrostGuardBp) / BP);
  }
  return Math.max(0, value);
}

function techniqueCostWithoutThrifty(
  fighter: FighterState,
  tech: Technique,
  content: BattleContent,
): number {
  const sourced = sourcedPassives(fighter, content);
  if (sourced.some(({ effect }) => effect.kind === "cost-zero-max" && tech.stamina <= effect.max)) {
    return 0;
  }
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

function techniqueCost(fighter: FighterState, tech: Technique, content: BattleContent): number {
  const cost = techniqueCostWithoutThrifty(fighter, tech, content);
  if (
    cost > 0 &&
    sourcedPassives(fighter, content).some(
      ({ effect }) => effect.kind === "first-technique-free",
    ) &&
    !fighter.triggered.has("first-technique-free")
  ) {
    return 0;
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

/**
 * The living active partner that switches a technique's synergy on, or null.
 * Synergy needs the partner on the field with the named type and is turned off
 * while the actor is Glitched (design 5.3).
 */
function synergyPartner(
  actor: FighterState,
  tech: Technique,
  state: BattleState,
  content: BattleContent,
): FighterState | null {
  const synergy = tech.synergy;
  if (!synergy || hasStatus(actor, "glitched")) {
    return null;
  }
  const partner = activePartner(actor, state.fighters);
  if (!partner || !partner.types.includes(synergy.partnerType)) {
    return null;
  }
  return partner;
}

/** Whether the synergy power bonus applies against this target (Pack Hunt's extra condition). */
function synergyPowerApplies(
  actor: FighterState,
  target: FighterState,
  tech: Technique,
  partner: FighterState | null,
  content: BattleContent,
  turnHits: Map<number, Set<number>>,
): boolean {
  const synergy = tech.synergy;
  if (!synergy || !partner) {
    return false;
  }
  if (synergy.condition === undefined) {
    return true;
  }
  return powerConditionMet(synergy.condition, actor, target, content, turnHits);
}

/** Base technique effects, replaced or extended by an active synergy (design 5.3). */
function effectiveTechniqueEffects(
  tech: Technique,
  synergyActive: boolean,
): readonly TechniqueEffect[] {
  const synergy = tech.synergy;
  if (!synergyActive || !synergy) {
    return tech.effects;
  }
  let effects: TechniqueEffect[] =
    synergy.replaceEffects && synergy.replaceEffects.length > 0
      ? [...synergy.replaceEffects]
      : [...tech.effects];
  if (synergy.healPct !== undefined) {
    effects = effects.map((effect) =>
      effect.kind === "drain" ? { ...effect, pct: synergy.healPct as number } : effect,
    );
  }
  if (synergy.effects && synergy.effects.length > 0) {
    effects.push(...synergy.effects);
  }
  return effects;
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
  state: BattleState,
): number {
  const partner = synergyPartner(actor, tech, state, content);
  const synergy = tech.synergy;
  const synergyOn = synergyPowerApplies(actor, target, tech, partner, content, turnHits);
  let power = synergyOn && synergy?.power !== undefined ? synergy.power : tech.power;
  for (const effect of tech.effects) {
    if (effect.kind === "conditional-power") {
      if (powerConditionMet(effect.if, actor, target, content, turnHits)) {
        power = Math.floor((power * (100 + effect.pct)) / 100);
      }
    }
  }
  if (synergyOn && synergy?.powerPct !== undefined) {
    power = Math.floor((power * (100 + synergy.powerPct)) / 100);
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

/** Trait and quirk damage multiplier (actor's offensive passives, then target's defensive ones). */
function traitDamageBp(
  actor: FighterState,
  target: FighterState,
  tech: Technique,
  content: BattleContent,
): number {
  let bp = BP;
  for (const { source, effect } of sourcedPassives(actor, content)) {
    if (source === "item") {
      continue;
    }
    if (effect.kind === "type-boost" && effect.type === tech.type) {
      bp = Math.floor((bp * (BP + effect.pct * 100)) / BP);
    } else if (
      effect.kind === "damage-dealt" &&
      effect.condition === "target-has-negative-status" &&
      target.statuses.some((status) => isNegativeStatus(status.id, content))
    ) {
      bp = Math.floor((bp * (BP + effect.pct * 100)) / BP);
    }
  }
  for (const { source, effect } of sourcedPassives(target, content)) {
    if (source === "item" || effect.kind !== "damage-taken") {
      continue;
    }
    const matches =
      effect.class !== undefined ? effect.class === tech.class : effect.type === tech.type;
    if (matches) {
      bp = Math.floor((bp * (BP + effect.pct * 100)) / BP);
    }
  }
  return bp;
}

/** Held-item damage multiplier (actor's type totems, then target's Iron Bark/Silk Veil). */
function itemDamageBp(
  actor: FighterState,
  target: FighterState,
  tech: Technique,
  content: BattleContent,
): number {
  let bp = BP;
  for (const effect of itemEffects(actor, content)) {
    if (effect.kind === "type-boost" && effect.type === tech.type) {
      bp = Math.floor((bp * (BP + itemPctBp(actor, effect.pct, content))) / BP);
    }
  }
  for (const effect of itemEffects(target, content)) {
    if (effect.kind !== "damage-taken") {
      continue;
    }
    const matches =
      effect.class !== undefined ? effect.class === tech.class : effect.type === tech.type;
    if (matches) {
      bp = Math.floor((bp * (BP + itemPctBp(target, effect.pct, content))) / BP);
    }
  }
  return bp;
}

interface DamageOptions {
  crit: boolean;
  rollBp: number;
  spreadBp: number;
  turn: number;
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
  const partner = synergyPartner(actor, tech, state, content);
  const synergyOn = synergyPowerApplies(actor, target, tech, partner, content, turnHits);
  const ignoreGuardStages =
    synergyOn && (tech.synergy?.flags?.includes("ignore-guard-stages") ?? false);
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
    options.crit ? "defender-crit" : ignoreGuardStages && physical ? "no-stage" : "normal",
    state,
    content,
  );
  const power = effectivePower(actor, target, tech, content, turnHits, state);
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
  const auraBp = auraTypeBp(actor, tech.type, state, content);
  const veilBp =
    physical && hasVeil(state.sides[target.side], "facet-wall") ? BATTLE_V2.facetWallBp : BP;
  const statusBp = statusDamageTakenBp(target, tech, content);
  const traitBp = traitDamageBp(actor, target, tech, content);
  const itemBp = itemDamageBp(actor, target, tech, content);
  const timedBuffBp = buffProductBp(actor, { type: tech.type });
  const homeBp = state.sides[actor.side].home ? BATTLE_V2.homeDamageBp : BP;
  const preDuskDamage = applyDamageModifiers(base, [
    stab ? BATTLE_V2.stabBp : BP,
    typeBp,
    options.spreadBp,
    options.crit ? BATTLE_V2.critDamageBp : BP,
    weatherBp,
    terrainBp,
    auraBp,
    statusBp,
    veilBp,
    traitBp,
    itemBp,
    timedBuffBp,
    homeBp,
    options.rollBp,
  ]);
  const duskBp = duskDamageBp(options.turn);
  const damage = duskAdjustedDamage(preDuskDamage, target.hp, options.turn);
  let flags = 0;
  if (stab) flags |= HIT_FLAGS.stab;
  if (options.crit) flags |= HIT_FLAGS.crit;
  if (typeBp > BP) flags |= HIT_FLAGS.superEffective;
  if (typeBp < BP) flags |= HIT_FLAGS.resisted;
  if (options.spreadBp < BP) flags |= HIT_FLAGS.spread;
  if (synergyOn) flags |= HIT_FLAGS.synergy;
  if (duskBp !== BP) flags |= HIT_FLAGS.dusk;
  if (homeBp !== BP) flags |= HIT_FLAGS.home;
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

function critChanceBpFor(actor: FighterState, tech: Technique, content: BattleContent): number {
  if (hasEffectKind(tech, "high-crit")) {
    return BATTLE_V2.highCritBp;
  }
  let bp: number = BATTLE_V2.critBp;
  for (const effect of passivesOfKind(actor, content, "crit-chance")) {
    bp = Math.max(bp, Math.floor(BP / effect.oneIn));
  }
  return bp;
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
  healer?: FighterState,
): number {
  if (target.ko || amount <= 0) {
    return 0;
  }
  let value = amount;
  if (healer) {
    for (const { effect } of sourcedPassives(healer, content)) {
      if (effect.kind === "healing-done") {
        value = Math.floor((value * (100 + effect.pct)) / 100);
      }
    }
  }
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

/**
 * Applies raw damage after survival passives (Sturdy Frame, Last Leaf): from
 * full HP a knock-out hit leaves the target at 1 HP once per battle. Returns
 * the HP actually lost so callers log real damage; KO marking stays with the
 * caller so each damage event keeps its own log shape.
 */
function applyDamageTo(
  target: FighterState,
  amount: number,
  turn: number,
  content: BattleContent,
  events: BattleEventV2[],
): { damage: number; hpAfter: number } {
  if (target.ko) {
    return { damage: 0, hpAfter: target.hp };
  }
  let damage = Math.max(0, Math.floor(amount));
  if (damage <= 0) {
    return { damage: 0, hpAfter: target.hp };
  }
  const before = target.hp;
  if (damage >= before && before === target.maxHp) {
    for (const { source, id, effect } of sourcedPassives(target, content)) {
      if (effect.kind !== "survive-ko" || !effect.fromFullHp) {
        continue;
      }
      const key = `survive-ko:${source}:${id}`;
      if (target.triggered.has(key)) {
        continue;
      }
      target.triggered.add(key);
      damage = before - 1;
      target.hp = 1;
      logPassive(source, target, id, turn, events);
      return { damage, hpAfter: 1 };
    }
  }
  target.hp = Math.max(0, before - damage);
  return { damage, hpAfter: target.hp };
}

/** Berry Pouch: once per battle, when strictly below its threshold, heal a share of max HP. */
function triggerAfterDamage(
  target: FighterState,
  turn: number,
  content: BattleContent,
  events: BattleEventV2[],
): void {
  if (target.ko) {
    return;
  }
  for (const { source, id, effect } of sourcedPassives(target, content)) {
    if (effect.kind !== "berry-pouch") {
      continue;
    }
    const key = `berry-pouch:${source}:${id}`;
    if (target.triggered.has(key)) {
      continue;
    }
    if (target.hp * 100 >= target.maxHp * effect.thresholdPct) {
      continue;
    }
    target.triggered.add(key);
    const healBp =
      source === "item" ? itemPctBp(target, effect.healPct, content) : effect.healPct * 100;
    const amount = Math.max(1, Math.floor((target.maxHp * healBp) / BP));
    logPassive(source, target, id, turn, events);
    healFighter(target, amount, turn, content, events, "heal");
  }
}

/** Hot Blooded: +1 stage when hit by a technique of the listed type. */
function triggerHitByTypeStage(
  target: FighterState,
  tech: Technique,
  turn: number,
  content: BattleContent,
  events: BattleEventV2[],
): void {
  if (target.ko) {
    return;
  }
  for (const { source, id, effect } of sourcedPassives(target, content)) {
    if (effect.kind !== "hit-by-type-stage" || effect.type !== tech.type) {
      continue;
    }
    const applied = applyStage(target, effect.stat, effect.delta, turn, content, events);
    if (applied !== 0) {
      logPassive(source, target, id, turn, events);
    }
  }
}

/** Adaptive: once per battle, before the first new-type hit, take that type as secondary. */
function triggerAdaptive(
  target: FighterState,
  tech: Technique,
  turn: number,
  content: BattleContent,
  events: BattleEventV2[],
): void {
  if (target.ko || !TYPE_SET.has(tech.type) || target.types.includes(tech.type as TypeId)) {
    return;
  }
  const adaptive = sourcedPassives(target, content).find(
    ({ effect }) => effect.kind === "adaptive-type",
  );
  if (!adaptive || target.triggered.has("adaptive")) {
    return;
  }
  const incoming = tech.type as TypeId;
  if (target.types.length === 1) {
    target.types.push(incoming);
  } else {
    target.types[1] = incoming;
  }
  target.triggered.add("adaptive");
  logPassive(adaptive.source, target, adaptive.id, turn, events);
}

/** Benefactor: living active partner heals the hit partner for 6% of max HP. */
function triggerPartnerHitHeal(
  target: FighterState,
  fighters: readonly FighterState[],
  turn: number,
  content: BattleContent,
  events: BattleEventV2[],
): void {
  if (target.ko) {
    return;
  }
  for (const ally of fighters) {
    if (ally.side !== target.side || ally.idx === target.idx || ally.ko || !ally.active) {
      continue;
    }
    for (const { source, id, effect } of sourcedPassives(ally, content)) {
      if (effect.kind !== "partner-hit-heal") {
        continue;
      }
      const amount = Math.max(1, Math.floor((target.maxHp * effect.pct) / 100));
      const healed = healFighter(target, amount, turn, content, events, "heal", undefined, ally);
      if (healed > 0) {
        logPassive(source, ally, id, turn, events);
      }
    }
  }
}

/** Spiked Hide and Static Coat: once per physical action against the holder. */
function applyThorns(
  target: FighterState,
  actor: FighterState,
  state: BattleState,
  content: BattleContent,
  rng: Rng,
  turn: number,
  events: BattleEventV2[],
  knockedOut: string[],
): void {
  for (const { source, id, effect } of sourcedPassives(target, content)) {
    if (actor.ko) {
      break;
    }
    if (effect.kind === "thorns" && effect.trigger === "physical") {
      const amount = Math.max(1, Math.floor(actor.maxHp / effect.divisor));
      const result = applyDamageTo(actor, amount, turn, content, events);
      logPassive(source, target, id, turn, events);
      events.push([turn, "passive-hit", actor.idx, target.idx, result.damage, result.hpAfter]);
      if (result.hpAfter === 0) {
        markKnockedOut(actor, turn, knockedOut, events, content, state);
      } else {
        triggerAfterDamage(actor, turn, content, events);
      }
    } else if (effect.kind === "thorns-status" && effect.trigger === "physical") {
      if (effect.chance < 100 && rng.nextInt(0, 100) >= effect.chance) {
        continue;
      }
      logPassive(source, target, id, turn, events);
      applyStatus(actor, effect.status, undefined, turn, state, content, events);
    }
  }
}

/** Start-of-battle passives for one creature (active at turn 0, or entering from reserve). */
function applyStartPassives(
  fighter: FighterState,
  state: BattleState,
  content: BattleContent,
  turn: number,
  events: BattleEventV2[],
): void {
  if (fighter.ko) {
    return;
  }
  const defending = state.sides[fighter.side].defending;
  const matchesWhen = (when: "defending" | "attacking"): boolean =>
    (when === "defending") === defending;
  const sourced = sourcedPassives(fighter, content);

  const groups = new Map<string, SourcedEffect[]>();
  for (const entry of sourced) {
    const effect = entry.effect;
    if (effect.kind !== "start-stages" || !matchesWhen(effect.when)) {
      continue;
    }
    if (effect.group) {
      const list = groups.get(effect.group) ?? [];
      list.push(entry);
      groups.set(effect.group, list);
      continue;
    }
    let applied = false;
    for (const stage of effect.stages) {
      if (applyStage(fighter, stage.stat, stage.delta, turn, content, events) !== 0) {
        applied = true;
      }
    }
    if (applied) {
      logPassive(entry.source, fighter, entry.id, turn, events);
    }
  }
  for (const [group, list] of groups) {
    const key = `start-group:${group}`;
    if (fighter.triggered.has(key)) {
      continue;
    }
    let best = list[0] as SourcedEffect;
    let bestScore = -1;
    for (const entry of list) {
      const effect = entry.effect as Extract<PassiveEffect, { kind: "start-stages" }>;
      const score = effect.stages.reduce((sum, stage) => sum + Math.abs(stage.delta), 0);
      if (score > bestScore) {
        best = entry;
        bestScore = score;
      }
    }
    const bestEffect = best.effect as Extract<PassiveEffect, { kind: "start-stages" }>;
    let applied = false;
    for (const stage of bestEffect.stages) {
      if (applyStage(fighter, stage.stat, stage.delta, turn, content, events) !== 0) {
        applied = true;
      }
    }
    fighter.triggered.add(key);
    if (applied) {
      logPassive(best.source, fighter, best.id, turn, events);
    }
  }

  for (const { source, id, effect } of sourced) {
    if (effect.kind !== "start-stage-higher" || !matchesWhen(effect.when)) {
      continue;
    }
    const key = `start-higher:${source}:${id}`;
    if (fighter.triggered.has(key)) {
      continue;
    }
    let bestStat = effect.stats[0] as BattleStatKey;
    let bestValue = -1;
    for (const stat of effect.stats) {
      const value = fighter.stats[stat];
      if (value > bestValue) {
        bestStat = stat;
        bestValue = value;
      }
    }
    const applied = applyStage(fighter, bestStat, effect.delta, turn, content, events);
    fighter.triggered.add(key);
    if (applied !== 0) {
      logPassive(source, fighter, id, turn, events);
    }
  }

  for (const { source, id, effect } of sourced) {
    if (effect.kind !== "phase-stage" || state.field.phase !== effect.phase) {
      continue;
    }
    const key = `phase-stage:${effect.phase}:${effect.stat}`;
    if (fighter.triggered.has(key)) {
      continue;
    }
    const applied = applyStage(fighter, effect.stat, effect.delta, turn, content, events);
    fighter.triggered.add(key);
    if (applied !== 0) {
      logPassive(source, fighter, id, turn, events);
    }
  }

  applyWeatherStagePassives(fighter, state, content, turn, events);

  for (const { source, id, effect } of sourced) {
    if (effect.kind !== "start-status") {
      continue;
    }
    const key = `start-status:${effect.status}:${source}:${id}`;
    if (fighter.triggered.has(key)) {
      continue;
    }
    fighter.triggered.add(key);
    if (applyStatus(fighter, effect.status, effect.turns, turn, state, content, events)) {
      logPassive(source, fighter, id, turn, events);
    }
  }
}

function applyWeatherStagePassives(
  fighter: FighterState,
  state: BattleState,
  content: BattleContent,
  turn: number,
  events: BattleEventV2[],
): void {
  if (fighter.ko) {
    return;
  }
  const weather = state.field.weather?.id;
  if (!weather) {
    return;
  }
  for (const { source, id, effect } of sourcedPassives(fighter, content)) {
    if (effect.kind !== "weather-stage" || effect.weather !== weather) {
      continue;
    }
    const key = `weather-stage:${effect.weather}:${effect.stat}`;
    if (fighter.triggered.has(key)) {
      continue;
    }
    const applied = applyStage(fighter, effect.stat, effect.delta, turn, content, events);
    fighter.triggered.add(key);
    if (applied !== 0) {
      logPassive(source, fighter, id, turn, events);
    }
  }
}

function markKnockedOut(
  target: FighterState,
  turn: number,
  knockedOut: string[],
  events: BattleEventV2[],
  content: BattleContent,
  state: BattleState,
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
  for (const ally of state.fighters) {
    if (ally.side !== target.side || ally.idx === target.idx || ally.ko || !ally.active) {
      continue;
    }
    for (const { source, id, effect } of sourcedPassives(ally, content)) {
      if (effect.kind !== "partner-ko-stages") {
        continue;
      }
      const key = `partner-ko:${target.idx}:${source}:${id}`;
      if (ally.triggered.has(key)) {
        continue;
      }
      ally.triggered.add(key);
      let applied = false;
      for (const stage of effect.stages) {
        if (applyStage(ally, stage.stat, stage.delta, turn, content, events) !== 0) {
          applied = true;
        }
      }
      if (applied) {
        logPassive(source, ally, id, turn, events);
      }
    }
  }
  for (const foe of state.fighters) {
    if (foe.side === target.side || foe.ko || !foe.active) {
      continue;
    }
    for (const { source, id, effect } of sourcedPassives(foe, content)) {
      if (effect.kind !== "foe-ko-heal") {
        continue;
      }
      const amount = Math.max(1, Math.floor(foe.maxHp / effect.divisor));
      const healed = healFighter(foe, amount, turn, content, events, "heal", undefined, foe);
      if (healed > 0) {
        logPassive(source, foe, id, turn, events);
      }
    }
  }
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

function activePartner(
  actor: FighterState,
  fighters: readonly FighterState[],
): FighterState | null {
  return (
    fighters.find((f) => f.side === actor.side && f.active && !f.ko && f.idx !== actor.idx) ?? null
  );
}

function orderConditionHolds(
  condition: OrderCondition,
  actor: FighterState,
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
  turn: number,
): boolean {
  const key = Object.keys(condition)[0];
  if (!key) {
    return false;
  }
  const value = condition[key];
  const foes = livingFoes(fighters, actor);
  const partner = activePartner(actor, fighters);
  switch (key) {
    case "self.hp.below":
      return typeof value === "number" && actor.hp * 100 < actor.maxHp * value;
    case "self.stamina.below":
      return typeof value === "number" && actor.stamina < value;
    case "self.status.negative": {
      const actual = actor.statuses.some((status) => isNegativeStatus(status.id, content));
      return typeof value === "boolean" && actual === value;
    }
    case "self.status.noPositive": {
      const actual = !actor.statuses.some(
        (status) => content.statuses.get(status.id)?.kind === "positive",
      );
      return typeof value === "boolean" && actual === value;
    }
    case "self.firstTurn": {
      const actual = turn === actor.enteredTurn + 1;
      return typeof value === "boolean" && actual === value;
    }
    case "self.partnerKo": {
      const actual = fighters.some((f) => f.side === actor.side && f.idx !== actor.idx && f.ko);
      return typeof value === "boolean" && actual === value;
    }
    case "partner.hp.below":
      return (
        partner !== null && typeof value === "number" && partner.hp * 100 < partner.maxHp * value
      );
    case "partner.status.negative": {
      if (!partner || typeof value !== "boolean") {
        return false;
      }
      const actual = partner.statuses.some((status) => isNegativeStatus(status.id, content));
      return actual === value;
    }
    case "partner.isType":
      return (
        partner !== null && typeof value === "string" && partner.types.includes(value as TypeId)
      );
    case "partner.status.is":
      return partner !== null && typeof value === "string" && hasStatus(partner, value as StatusId);
    case "foe.weakTo": {
      if (typeof value !== "string") {
        return false;
      }
      const tech = content.techniques.get(value);
      if (!tech) {
        return false;
      }
      return foes.some((foe) => effectivenessBp(tech.type, foe.types) > BP);
    }
    case "foe.resistsMyTypes": {
      if (typeof value !== "boolean") {
        return false;
      }
      const actual = foes.some((foe) =>
        actor.types.some((type) => effectivenessBp(type, foe.types) < BP),
      );
      return actual === value;
    }
    case "foe.hp.below":
      return typeof value === "number" && foes.some((foe) => foe.hp * 100 < foe.maxHp * value);
    case "foe.status.is":
      return typeof value === "string" && foes.some((foe) => hasStatus(foe, value as StatusId));
    case "foe.status.none":
      if (typeof value !== "boolean") {
        return false;
      }
      return foes.some((foe) => foe.statuses.length === 0) === value;
    case "foe.isSettingUp":
      if (typeof value !== "boolean" || turn < 2) {
        return false;
      }
      return foes.some((foe) => foe.gainedStageTurn === turn - 1) === value;
    case "foe.isEvading":
      return typeof value === "boolean" && foes.some((foe) => hasStatus(foe, "evading")) === value;
    case "field.weather.is":
      return typeof value === "string" && (weatherIdOf(state) ?? "clear") === value;
    case "field.weather.not":
      return typeof value === "string" && (weatherIdOf(state) ?? "clear") !== value;
    case "field.terrain.is":
      return typeof value === "string" && (state.field.terrain?.id ?? "none") === value;
    case "field.turn.atLeast":
      return typeof value === "number" && turn >= value;
    case "field.dusk":
      return typeof value === "boolean" && turn >= BATTLE_V2.duskStartTurn === value;
    case "field.defending":
      return typeof value === "boolean" && state.sides[actor.side].defending === value;
    case "field.attacking":
      return typeof value === "boolean" && !state.sides[actor.side].defending === value;
    default:
      return false;
  }
}

function orderConditionsHold(
  rule: OrderRule,
  actor: FighterState,
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
  turn: number,
): boolean {
  if (!rule.if || rule.if.length === 0) {
    return true;
  }
  return rule.if.every((condition) =>
    orderConditionHolds(condition, actor, fighters, state, content, turn),
  );
}

function orderFoeTarget(
  target: OrderTargetId,
  actor: FighterState,
  fighters: readonly FighterState[],
  tech: Technique,
  state: BattleState,
  content: BattleContent,
): FighterState | null {
  const foes = livingFoes(fighters, actor);
  if (foes.length === 0) {
    return null;
  }
  switch (target) {
    case "foe.lowestHp":
      return [...foes].sort((a, b) => a.hp - b.hp || a.idx - b.idx)[0] ?? null;
    case "foe.weakestToThisTechnique":
      return (
        [...foes].sort(
          (a, b) =>
            effectivenessBp(tech.type, b.types) - effectivenessBp(tech.type, a.types) ||
            a.hp - b.hp ||
            a.idx - b.idx,
        )[0] ?? null
      );
    case "foe.highestOffense":
      return (
        [...foes].sort((a, b) => {
          const offenseA = Math.max(
            effectiveStat(a, "bite", "normal", state, content),
            effectiveStat(a, "spark", "normal", state, content),
          );
          const offenseB = Math.max(
            effectiveStat(b, "bite", "normal", state, content),
            effectiveStat(b, "spark", "normal", state, content),
          );
          return offenseB - offenseA || a.idx - b.idx;
        })[0] ?? null
      );
    case "foe.thatHitMeLast":
      return foes.find((foe) => foe.idx === actor.lastHitBy) ?? null;
    default:
      return null;
  }
}

interface OrderTargetSelection {
  targetIdx: number;
  techniqueTargets: FighterState[];
}

function resolveOrderTechniqueTarget(
  ruleTarget: OrderTargetId | undefined,
  actor: FighterState,
  tech: Technique,
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
): OrderTargetSelection | null {
  const foes = livingFoes(fighters, actor);
  const partner = activePartner(actor, fighters);
  if (tech.target === "SELF") {
    if (ruleTarget !== undefined && ruleTarget !== "self") {
      return null;
    }
    return { targetIdx: actor.idx, techniqueTargets: [actor] };
  }
  if (tech.target === "ALLY") {
    if (ruleTarget === "partner") {
      if (!partner) {
        return null;
      }
      return { targetIdx: partner.idx, techniqueTargets: [partner] };
    }
    if (ruleTarget === "self") {
      return { targetIdx: actor.idx, techniqueTargets: [actor] };
    }
    if (ruleTarget !== undefined) {
      return null;
    }
    const chosen = chooseAllyTarget(actor, fighters);
    return { targetIdx: chosen.idx, techniqueTargets: [chosen] };
  }
  if (tech.target === "SIDE" || tech.target === "FSIDE" || tech.target === "FLD") {
    return { targetIdx: -1, techniqueTargets: [] };
  }
  if (ruleTarget === "self" || ruleTarget === "partner") {
    return null;
  }
  if (foes.length === 0) {
    return null;
  }
  if (tech.target === "2F") {
    return { targetIdx: -1, techniqueTargets: [...foes] };
  }
  const selector: OrderTargetId =
    ruleTarget ?? (tech.class === "status" ? "foe.lowestHp" : "foe.weakestToThisTechnique");
  const chosen = orderFoeTarget(selector, actor, fighters, tech, state, content);
  if (!chosen) {
    return null;
  }
  return { targetIdx: chosen.idx, techniqueTargets: [chosen] };
}

function orderEffectRedundant(
  actor: FighterState,
  effect: TechniqueEffect,
  techniqueTargets: readonly FighterState[],
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
): boolean {
  switch (effect.kind) {
    case "status": {
      const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
      if (targets.length === 0) {
        return true;
      }
      const def = content.statuses.get(effect.status);
      return targets.every((target) => {
        if (effect.ifTargetHasStatus && !hasStatus(target, effect.ifTargetHasStatus)) {
          return true;
        }
        if (def?.kind === "positive" && def.tick?.kind === "heal" && target.hp === target.maxHp) {
          return true;
        }
        return !statusWouldApply(target, effect.status, state, content);
      });
    }
    case "stage": {
      const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
      if (targets.length === 0) {
        return true;
      }
      return targets.every((target) => {
        if (
          effect.delta > 0 &&
          (effect.stat === "guard" || effect.stat === "ward") &&
          hasStatusFlag(target, "blockStatRise", content)
        ) {
          return true;
        }
        return clampStage(target.stages[effect.stat] + effect.delta) === target.stages[effect.stat];
      });
    }
    case "weather":
      return state.field.weather?.id === effect.set;
    case "terrain":
      return state.field.terrain?.id === effect.set;
    case "veil":
      return hasVeil(state.sides[actor.side], effect.name);
    case "hazard":
      return state.sides[actor.side === 0 ? 1 : 0].hazards.some(
        (hazard) => hazard.name === effect.name,
      );
    case "heal": {
      const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
      return targets.length === 0 || targets.every((target) => target.hp >= target.maxHp);
    }
    case "cleanse": {
      const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
      return (
        targets.length === 0 ||
        targets.every(
          (target) => !target.statuses.some((status) => isNegativeStatus(status.id, content)),
        )
      );
    }
    case "buff": {
      const targets = effectTargets(effect.target, actor, techniqueTargets, fighters);
      return (
        targets.length === 0 ||
        targets.every((target) => target.buffs.some((buff) => buff.name === effect.name))
      );
    }
    case "steal-stage": {
      const targets = effectTargets("target", actor, techniqueTargets, fighters);
      return (
        targets.length === 0 ||
        targets.every((target) => !BATTLE_STAT_KEYS.some((stat) => target.stages[stat] > 0))
      );
    }
    case "brace":
      return actor.brace;
    case "cover":
      return actor.cover;
    case "taunt": {
      const targets = effectTargets("target", actor, techniqueTargets, fighters);
      return targets.length === 0 || targets.every((target) => target.tauntTurns > 0);
    }
    case "reset-field": {
      const hasStages = fighters.some((fighter) =>
        BATTLE_STAT_KEYS.some((stat) => fighter.stages[stat] !== 0),
      );
      const hasField =
        (state.field.weather !== null && !state.field.weather.ambient) ||
        (state.field.terrain !== null && !state.field.terrain.homeground) ||
        state.sides[0].veils.length > 0 ||
        state.sides[1].veils.length > 0 ||
        state.sides[0].hazards.length > 0 ||
        state.sides[1].hazards.length > 0;
      return !hasStages && !hasField;
    }
    case "restore-stamina":
      return actor.stamina >= actor.maxStamina;
    case "break": {
      const targets = effectTargets("target", actor, techniqueTargets, fighters);
      return (
        targets.length === 0 ||
        targets.every(
          (target) =>
            !(effect.removes.includes("brace") && target.brace) &&
            !(effect.removes.includes("evading") && hasStatus(target, "evading")),
        )
      );
    }
    case "drain":
    case "high-crit":
    case "recoil":
    case "multi-hit":
    case "conditional-power":
      return false;
  }
}

function statusTechniqueRedundant(
  actor: FighterState,
  tech: Technique,
  techniqueTargets: readonly FighterState[],
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
  effects: readonly TechniqueEffect[] = tech.effects,
): boolean {
  if (tech.class !== "status" || effects.length === 0) {
    return false;
  }
  return effects.every((effect) =>
    orderEffectRedundant(actor, effect, techniqueTargets, fighters, state, content),
  );
}

function withdrawReserve(
  actor: FighterState,
  fighters: readonly FighterState[],
  content: BattleContent,
): FighterState | null {
  if (hasStatusFlag(actor, "forbidWithdraw", content)) {
    return null;
  }
  return fighters.find((f) => f.side === actor.side && !f.active && !f.ko) ?? null;
}

function chooseOrderAction(
  actor: FighterState,
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
  turn: number,
  turnHits: Map<number, Set<number>>,
): Action | null {
  const orders = actor.orders;
  if (!orders || orders.rules.length === 0) {
    return null;
  }
  const slotOptions: { level: number; bond: number; trait?: string } = {
    level: actor.level,
    bond: actor.bond,
  };
  if (actor.trait !== undefined) {
    slotOptions.trait = actor.trait;
  }
  const slots = maxOrderSlots(slotOptions, content.orders);
  const tie = actor.tie;
  for (const rule of orders.rules.slice(0, slots)) {
    if (!orderConditionsHold(rule, actor, fighters, state, content, turn)) {
      continue;
    }
    if (rule.do === "rest") {
      if (actor.stamina >= actor.maxStamina && !hasStatus(actor, "winded")) {
        continue;
      }
      return { kind: "rest", actor: actor.idx, priority: "normal", tie };
    }
    if (rule.do === "withdraw") {
      if (!withdrawReserve(actor, fighters, content)) {
        continue;
      }
      return { kind: "withdraw", actor: actor.idx, priority: "normal", tie };
    }
    const techIdx = actor.techIds.indexOf(rule.do);
    if (techIdx < 0) {
      continue;
    }
    const tech = actor.techs[techIdx] as Technique;
    if (turn < (actor.cooldowns.get(techIdx) ?? 0)) {
      continue;
    }
    if (actor.tauntTurns > 0 && tech.class === "status") {
      continue;
    }
    if (
      hasStatusFlag(actor, "forbidPriority", content) &&
      (tech.priority === "quick" || tech.priority === "swift")
    ) {
      continue;
    }
    const selection = resolveOrderTechniqueTarget(
      rule.target,
      actor,
      tech,
      fighters,
      state,
      content,
    );
    if (!selection) {
      continue;
    }
    if (
      tech.class === "status" &&
      statusTechniqueRedundant(
        actor,
        tech,
        selection.techniqueTargets,
        fighters,
        state,
        content,
        effectiveTechniqueEffects(tech, synergyPartner(actor, tech, state, content) !== null),
      )
    ) {
      continue;
    }
    const cost = techniqueCost(actor, tech, content);
    if (actor.stamina < cost) {
      if (tech.class === "status") {
        continue;
      }
      const policy = rule.overexert ?? orders.overexert ?? "if-ko";
      if (policy === "never") {
        continue;
      }
      const hpCost = (cost - actor.stamina) * overexertHpPerPoint(actor.level);
      if (actor.hp - hpCost < 1) {
        continue;
      }
      const spreadBp =
        tech.target === "2F" && selection.techniqueTargets.length >= 2 ? BATTLE_V2.spreadBp : BP;
      const multiHit = hasEffectKind(tech, "multi-hit")?.hits ?? 1;
      const securesKo = selection.techniqueTargets.some((target) => {
        const minPerHit = computeDamage(
          actor,
          target,
          tech,
          { crit: false, rollBp: BATTLE_V2.rollMinBp, spreadBp, turn },
          state,
          content,
          turnHits,
        ).damage;
        return minPerHit * multiHit >= target.hp;
      });
      if (!securesKo) {
        continue;
      }
    }
    const priority = effectivePriority(actor, tech.priority, state);
    return {
      kind: "tech",
      actor: actor.idx,
      techIdx,
      targetIdx: selection.targetIdx,
      priority,
      tie,
    };
  }
  return null;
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
  const ordered = chooseOrderAction(actor, fighters, state, content, turn, turnHits);
  if (ordered) {
    return ordered;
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
    const aiEffects = effectiveTechniqueEffects(
      tech,
      synergyPartner(actor, tech, state, content) !== null,
    );
    if (tech.class === "status") {
      if (!affordable) {
        continue;
      }
      const scoreStatus = (_targetIdx: number, techniqueTargets: FighterState[]): number => {
        const value = effectListScore(
          actor,
          tech,
          aiEffects,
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
          { crit: false, rollBp: BATTLE_V2.aiRollBp, spreadBp, turn },
          state,
          content,
          turnHits,
        ).damage;
        const minPerHit = computeDamage(
          actor,
          hit,
          tech,
          { crit: false, rollBp: BATTLE_V2.rollMinBp, spreadBp, turn },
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
        const rider = effectListScore(actor, tech, aiEffects, [hit], fighters, state, content);
        score += rider;
        const drain = aiEffects.find((effect) => effect.kind === "drain");
        if (drain && drain.kind === "drain") {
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
        if (!securesKo || actor.orders?.overexert === "never") {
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

function resolveWithdraw(
  action: Extract<Action, { kind: "withdraw" }>,
  fighters: readonly FighterState[],
  state: BattleState,
  content: BattleContent,
  turn: number,
  events: BattleEventV2[],
  knockedOut: string[],
): void {
  const actor = fighters[action.actor] as FighterState;
  const reserve = withdrawReserve(actor, fighters, content);
  if (!reserve) {
    return;
  }
  actor.active = false;
  actor.brace = false;
  actor.cover = false;
  events.push([turn, "withdraw", actor.idx]);
  for (const stat of BATTLE_STAT_KEYS) {
    const before = actor.stages[stat];
    if (before !== 0) {
      actor.stages[stat] = 0;
      events.push([turn, "stage", actor.idx, stat, -before, 0, actor.hp]);
    }
  }
  enterField(reserve, turn, state, content, events, knockedOut);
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
    for (const fighter of fighters) {
      if (fighter.active && !fighter.ko) {
        applyWeatherStagePassives(fighter, state, content, turn, events);
      }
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
          applyStage(target, effect.stat, effect.delta, turn, content, events, actor);
        }
        break;
      }
      case "terrain":
        setTerrain(effect.set, effect.turns, false, turn, state, events);
        break;
      case "weather": {
        let turns = effect.turns;
        let stoneHolder: string | null = null;
        for (const itemEffect of itemEffects(actor, content)) {
          if (itemEffect.kind === "weather-turns" && itemEffect.weather === effect.set) {
            const boosted = itemTurns(actor, itemEffect.turns, content);
            if (boosted > turns) {
              turns = boosted;
              stoneHolder = actor.item ?? null;
            }
          }
        }
        setWeather(effect.set, turns, false, undefined, turn, state, fighters, content, events);
        if (stoneHolder) {
          logPassive("item", actor, stoneHolder, turn, events);
        }
        break;
      }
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
          healFighter(target, amount, turn, content, events, "heal", undefined, actor);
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
            const dropped = applyStage(target, bestStat, -1, turn, content, events, actor);
            if (dropped < 0) {
              applyStage(actor, bestStat, 1, turn, content, events);
            }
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
          healFighter(actor, amount, turn, content, events, "heal", undefined, actor);
        }
        break;
      }
      case "recoil": {
        if (totalDamage > 0 && !actor.ko) {
          const amount = Math.max(1, Math.floor(totalDamage / effect.divisor));
          const result = applyDamageTo(actor, amount, turn, content, events);
          events.push([turn, "recoil", actor.idx, result.damage, result.hpAfter]);
          if (result.hpAfter === 0) {
            markKnockedOut(actor, turn, knockedOut, events, content, state);
          } else {
            triggerAfterDamage(actor, turn, content, events);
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
  const thrifty = sourcedPassives(actor, content).find(
    ({ effect }) => effect.kind === "first-technique-free",
  );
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
  const synergy = tech.synergy;
  const partner = synergyPartner(actor, tech, state, content);
  const synergyForLog =
    partner !== null &&
    synergy !== null &&
    (synergy.condition === undefined ||
      targets.some((target) =>
        synergyPowerApplies(actor, target, tech, partner, content, turnHits),
      ));
  if (synergyForLog && partner) {
    events.push([turn, "synergy", actor.idx, partner.idx, action.techIdx]);
  }
  if (
    thrifty &&
    !actor.triggered.has("first-technique-free") &&
    techniqueCostWithoutThrifty(actor, tech, content) > 0
  ) {
    actor.triggered.add("first-technique-free");
    logPassive(thrifty.source, actor, thrifty.id, turn, events);
  }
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
    const effects = effectiveTechniqueEffects(tech, partner !== null);
    const chances = rollEffectChances(effects, tech, state, rng);
    applyEffects(
      actor,
      tech,
      effects,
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
  const crit = forcedCrit || critRoll < critChanceBpFor(actor, tech, content);
  const rollBp =
    BATTLE_V2.rollMinBp + rng.nextInt(0, BATTLE_V2.rollMaxBp - BATTLE_V2.rollMinBp + 1);
  const effects = effectiveTechniqueEffects(tech, partner !== null);
  const chances = rollEffectChances(effects, tech, state, rng);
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
    triggerAdaptive(target, tech, turn, content, events);
    let targetDamage = 0;
    for (let hitIndex = 0; hitIndex < multiHit; hitIndex++) {
      const { damage, flags, typeBp } = computeDamage(
        actor,
        target,
        tech,
        { crit, rollBp, spreadBp, turn },
        state,
        content,
        turnHits,
      );
      const applied = applyDamageTo(target, damage, turn, content, events);
      target.lastHitBy = actor.idx;
      targetDamage += applied.damage;
      totalDamage += applied.damage;
      events.push([
        turn,
        "hit",
        actor.idx,
        target.idx,
        action.techIdx,
        applied.damage,
        applied.hpAfter,
        flags,
      ]);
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
      if (applied.hpAfter === 0) {
        markKnockedOut(target, turn, knockedOut, events, content, state);
        break;
      }
      wakeFromSleep(target, turn, state, content, events);
    }
    if (targetDamage > 0 && !target.ko) {
      const hitEffects = effects.filter(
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
      triggerHitByTypeStage(target, tech, turn, content, events);
      triggerPartnerHitHeal(target, fighters, turn, content, events);
      triggerAfterDamage(target, turn, content, events);
    }
    if (tech.class === "physical" && targetDamage > 0 && !actor.ko) {
      applyThorns(target, actor, state, content, rng, turn, events, knockedOut);
      if (actor.ko) {
        break;
      }
    }
  }
  const actionEffects = effects.filter(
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
  if (totalDamage > 0 && !actor.ko && actor.item) {
    for (const effect of itemEffects(actor, content)) {
      if (effect.kind !== "heal-from-damage") {
        continue;
      }
      const fractionBp = itemFractionBp(actor, effect.divisor, content);
      const amount = Math.max(1, Math.floor((totalDamage * fractionBp) / BP));
      logPassive("item", actor, actor.item, turn, events);
      healFighter(actor, amount, turn, content, events, "heal", undefined, actor);
    }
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
          let amount = Math.max(1, Math.floor(fighter.maxHp / def.tick.divisor));
          if (def.tick.kind === "damage") {
            for (const { effect } of sourcedPassives(fighter, content)) {
              if (effect.kind === "status-tick-mod" && effect.status === instance.id) {
                amount = Math.max(1, Math.floor((amount * (100 + effect.pct)) / 100));
              }
            }
            const result = applyDamageTo(fighter, amount, turn, content, events);
            events.push([turn, "tick", fighter.idx, instance.id, -result.damage, result.hpAfter]);
            if (result.hpAfter === 0) {
              markKnockedOut(fighter, turn, knockedOut, events, content, state);
              break;
            }
            triggerAfterDamage(fighter, turn, content, events);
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
  fighter.enteredTurn = turn;
  events.push([turn, "enter", fighter.idx, fighter.hp, fighter.stamina]);
  applyStartPassives(fighter, state, content, turn, events);
  const hazards = state.sides[fighter.side].hazards;
  if (hazards.some((hazard) => hazard.name === "shardfield") && !fighter.ko) {
    const damage = Math.max(1, Math.floor(fighter.maxHp / 8));
    const result = applyDamageTo(fighter, damage, turn, content, events);
    events.push([turn, "hazard-hit", fighter.idx, "shardfield", result.damage, result.hpAfter]);
    if (result.hpAfter === 0) {
      markKnockedOut(fighter, turn, knockedOut, events, content, state);
      return;
    }
    triggerAfterDamage(fighter, turn, content, events);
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
      phase: input.field.phase,
    },
    sides: [
      {
        veils: [],
        hazards: [],
        defending: input.sides[0].defending === true,
        home: input.sides[0].home === true,
      },
      {
        veils: [],
        hazards: [],
        defending: input.sides[1].defending === true,
        home: input.sides[1].home === true,
      },
    ],
    fighters,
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
    for (const { source, id, effect } of sourcedPassives(fighter, content)) {
      if (effect.kind !== "max-stamina") {
        continue;
      }
      const bp = source === "item" ? itemPctBp(fighter, effect.pct, content) : effect.pct * 100;
      fighter.maxStamina = Math.max(1, Math.floor((fighter.maxStamina * (BP + bp)) / BP));
      fighter.stamina = fighter.maxStamina;
      logPassive(source, fighter, id, 0, events);
    }
  }
  for (const fighter of fighters) {
    if (fighter.active && !fighter.ko) {
      applyStartPassives(fighter, state, content, 0, events);
    }
  }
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
      for (const { effect } of sourcedPassives(actor, content)) {
        if (effect.kind === "priority-override" && effect.from === priority) {
          rank = effect.rank;
        }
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
      } else if (action.kind === "withdraw") {
        resolveWithdraw(action, fighters, state, content, turn, events, knockedOut);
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
export function toBattleLogV2(
  input: BattleInputV2,
  result: BattleResultV2,
  content: BattleContent = BATTLE_CONTENT,
): BattleLogV2 {
  const combatants: BattleLogCombatantV2[] = [];
  for (const side of [0, 1] as const) {
    const sideKey: BattleSide = side === 0 ? "attacker" : "defender";
    for (const creature of input.sides[side].creatures) {
      let maxStamina = Math.max(1, creature.stats.stamina);
      if (creature.item) {
        let scale = BP;
        const passiveEffects = [
          ...(creature.trait ? (content.traits.get(creature.trait)?.effects ?? []) : []),
          ...(creature.quirk ? (content.quirks.get(creature.quirk)?.effects ?? []) : []),
        ];
        for (const effect of passiveEffects) {
          if (effect.kind === "item-boost") {
            scale = Math.floor((scale * (BP + effect.pct * 100)) / BP);
          }
        }
        for (const effect of content.items.get(creature.item)?.effects ?? []) {
          if (effect.kind === "max-stamina") {
            const pctBp = Math.floor((effect.pct * 100 * scale) / BP);
            maxStamina = Math.max(1, Math.floor((maxStamina * (BP + pctBp)) / BP));
          }
        }
      }
      const combatant: BattleLogCombatantV2 = {
        id: creature.id,
        side: sideKey,
        speciesId: creature.speciesId ?? creature.archetypeId ?? creature.id,
        level: creature.level,
        types: [...creature.types],
        maxHp: Math.max(1, creature.stats.vigor),
        maxStamina,
        techniques: [...creature.techniques],
      };
      if (creature.trait !== undefined) {
        combatant.trait = creature.trait;
      }
      if (creature.quirk !== undefined) {
        combatant.quirk = creature.quirk;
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
