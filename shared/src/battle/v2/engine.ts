import type { BattleSide } from "../../battle";
import { createRng, type Rng } from "../../rng";
import { STAT7_KEYS, type Stats7 } from "../../species-stats-rules";
import { BP, effectivenessBp, TYPE_IDS, type TypeId } from "../../type-chart";
import type { BiomeId } from "../../types";
import { PHASE_IDS, type PhaseId } from "../../world/clock";
import {
  applyDamageModifiers,
  BATTLE_V2,
  baseDamage,
  HIT_FLAGS,
  initiativeWits,
  overexertHpPerPoint,
  PRIORITY_RANK,
  restAmount,
  staminaRegen,
} from "./rules";
import {
  BATTLE_CONTENT,
  BATTLE_CONTENT_VERSION,
  type BattleContent,
  type PriorityTier,
  type StatusId,
  type TargetKind,
  type Technique,
} from "./techniques";

// Battle engine v2 (ADR-0113, creature-depth 4.7 / 5 / 12.3). One pure,
// deterministic function: same input, seed and content give the same result on
// the Worker, in the extension and in tests. Integer maths only; one seeded
// RNG stream `battle:v2:<seed>` drawn in a fixed order (turn-start initiative
// tie-breaks, AI choice tie-breaks, then per action: accuracy, crit, roll).
// B1 is the D3 core: damage, STAB, types, stamina, Rest, overexertion,
// priority, cooldowns, default AI and the compact event log. Statuses, traits,
// items, stages, weather, terrain, synergy and orders arrive in B2-B4.

export const BATTLE_MODES = ["den", "spar", "duel", "ranked", "titan"] as const;
export type BattleModeV2 = (typeof BATTLE_MODES)[number];

export interface BattleFieldV2 {
  biome: BiomeId;
  /** World weather id at the den's site (mapped to a battle weather in B2). */
  weather: string;
  phase: PhaseId;
  homeground?: BiomeId;
}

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
  /** Orders (B3); ignored by the B1 default AI. */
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
  | [turn: number, kind: "sta", actor: number, staAfter: number, hpAfter: number]
  | [turn: number, kind: "status", actor: number, status: StatusId, turns: number, hpAfter: number]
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

interface FighterState {
  idx: number;
  side: 0 | 1;
  id: string;
  speciesId: string;
  level: number;
  types: readonly TypeId[];
  stats: Stats7;
  techIds: readonly string[];
  techs: readonly Technique[];
  maxHp: number;
  hp: number;
  maxStamina: number;
  stamina: number;
  /** Tech index -> first turn it can be used again (turn + cooldown + 1). */
  cooldowns: Map<number, number>;
  winded: boolean;
  active: boolean;
  ko: boolean;
  tie: number;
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
  return {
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
    cooldowns: new Map(),
    winded: false,
    active: false,
    ko: false,
    tie: 0,
  };
}

function parseInput(
  input: BattleInputV2,
  content: BattleContent,
): {
  fighters: FighterState[];
  slotCounts: [number, number];
} {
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

function isStab(tech: Technique, types: readonly TypeId[]): boolean {
  if (tech.type === "plain" || tech.type === "blight") {
    return false;
  }
  return types.includes(tech.type);
}

function hasHighCrit(tech: Technique): boolean {
  return tech.effects.some((effect) => effect.kind === "high-crit");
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
): DamageResult {
  const physical = tech.class === "physical";
  const attack = physical ? actor.stats.bite : actor.stats.spark;
  const defense = physical ? target.stats.guard : target.stats.ward;
  const base = baseDamage(actor.level, tech.power, attack, defense);
  const stab = isStab(tech, actor.types);
  const typeBp = effectivenessBp(tech.type, target.types);
  const damage = applyDamageModifiers(base, [
    stab ? BATTLE_V2.stabBp : BP,
    typeBp,
    options.spreadBp,
    options.crit ? BATTLE_V2.critDamageBp : BP,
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

function aliveActive(fighters: readonly FighterState[], side: 0 | 1): FighterState[] {
  return fighters.filter((f) => f.side === side && f.active && !f.ko);
}

function foesOf(fighters: readonly FighterState[], actor: FighterState): FighterState[] {
  return aliveActive(fighters, actor.side === 0 ? 1 : 0);
}

function statusTargetIdx(
  actor: FighterState,
  tech: Technique,
  fighters: readonly FighterState[],
): number {
  switch (tech.target) {
    case "1F": {
      const foes = foesOf(fighters, actor);
      return foes[0]?.idx ?? -1;
    }
    case "SELF":
    case "ALLY":
      return actor.idx;
    default:
      return -1;
  }
}

function chooseAction(
  actor: FighterState,
  fighters: readonly FighterState[],
  rng: Rng,
  turn: number,
): Action {
  const tie = actor.tie;
  if (actor.winded) {
    return { kind: "rest", actor: actor.idx, priority: "normal", tie };
  }
  const candidates: Array<{ action: Action; score: number }> = [];
  const missing = actor.maxStamina - actor.stamina;
  candidates.push({
    action: { kind: "rest", actor: actor.idx, priority: "normal", tie },
    score: Math.floor((missing * BATTLE_V2.aiRestMissingFactor) / Math.max(1, actor.maxStamina)),
  });
  const foes = foesOf(fighters, actor);
  for (let techIdx = 0; techIdx < actor.techs.length; techIdx++) {
    const tech = actor.techs[techIdx] as Technique;
    if (turn < (actor.cooldowns.get(techIdx) ?? 0)) {
      continue;
    }
    const cost = tech.stamina;
    const affordable = actor.stamina >= cost;
    if (tech.class === "status") {
      if (!affordable) {
        continue;
      }
      const score = BATTLE_V2.aiStatusValue - cost * BATTLE_V2.aiStaminaPenalty;
      candidates.push({
        action: {
          kind: "tech",
          actor: actor.idx,
          techIdx,
          targetIdx: statusTargetIdx(actor, tech, fighters),
          priority: tech.priority,
          tie,
        },
        score,
      });
      continue;
    }
    if (foes.length === 0) {
      continue;
    }
    const spreadBp = tech.target === "2F" && foes.length >= 2 ? BATTLE_V2.spreadBp : BP;
    const targets = tech.target === "2F" ? [null] : foes;
    for (const target of targets) {
      const hits = target === null ? foes : [target];
      let score = 0;
      let securesKo = false;
      for (const hit of hits) {
        const expected = computeDamage(actor, hit, tech, {
          crit: false,
          rollBp: BATTLE_V2.aiRollBp,
          spreadBp,
        }).damage;
        const min = computeDamage(actor, hit, tech, {
          crit: false,
          rollBp: BATTLE_V2.rollMinBp,
          spreadBp,
        }).damage;
        score += Math.min(1000, Math.floor((expected * 1000) / hit.maxHp));
        if (expected >= hit.hp) {
          score += BATTLE_V2.aiKoBonus;
        }
        if (min >= hit.hp) {
          securesKo = true;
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
      candidates.push({
        action: {
          kind: "tech",
          actor: actor.idx,
          techIdx,
          targetIdx: target === null ? -1 : target.idx,
          priority: tech.priority,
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

function resolveRest(actor: FighterState, turn: number, events: BattleEventV2[]): void {
  actor.stamina = Math.min(actor.maxStamina, actor.stamina + restAmount(actor.maxStamina));
  actor.winded = false;
  events.push([turn, "rest", actor.idx, actor.stamina, actor.hp]);
}

function resolveTargets(
  actor: FighterState,
  tech: Technique,
  chosenIdx: number,
  fighters: readonly FighterState[],
): FighterState[] {
  const foes = foesOf(fighters, actor);
  if (tech.target === "SELF" || tech.target === "ALLY") {
    return [actor];
  }
  if (tech.target === "SIDE" || tech.target === "FSIDE" || tech.target === "FLD") {
    return [];
  }
  if (tech.target === "2F") {
    return foes;
  }
  const chosen = foes.find((f) => f.idx === chosenIdx);
  return chosen ? [chosen] : foes[0] ? [foes[0]] : [];
}

function resolveTechnique(
  action: Extract<Action, { kind: "tech" }>,
  fighters: readonly FighterState[],
  rng: Rng,
  turn: number,
  events: BattleEventV2[],
  knockedOut: string[],
): void {
  const actor = fighters[action.actor] as FighterState;
  const tech = actor.techs[action.techIdx] as Technique;
  const targets = resolveTargets(actor, tech, action.targetIdx, fighters);
  if (tech.class !== "status" && targets.length === 0) {
    return;
  }
  const cost = tech.stamina;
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
  events.push([turn, "tech", actor.idx, action.techIdx, targets[0]?.idx ?? -1]);
  if (overexert) {
    actor.stamina = 0;
    actor.hp -= hpCost;
    events.push([turn, "sta", actor.idx, 0, actor.hp]);
    actor.winded = true;
    events.push([turn, "status", actor.idx, "winded", 1, actor.hp]);
  } else if (cost > 0) {
    actor.stamina -= cost;
    events.push([turn, "sta", actor.idx, actor.stamina, actor.hp]);
  }
  if (tech.cooldown > 0) {
    actor.cooldowns.set(action.techIdx, turn + tech.cooldown + 1);
  }
  if (tech.class === "status") {
    return;
  }
  const accuracyBp = tech.accuracy * 100;
  if (rng.nextInt(0, BP) >= accuracyBp) {
    for (const target of targets) {
      events.push([turn, "miss", actor.idx, target.idx, action.techIdx]);
    }
    return;
  }
  const critChance = hasHighCrit(tech) ? BATTLE_V2.highCritBp : BATTLE_V2.critBp;
  const crit = rng.nextInt(0, BP) < critChance;
  const rollBp =
    BATTLE_V2.rollMinBp + rng.nextInt(0, BATTLE_V2.rollMaxBp - BATTLE_V2.rollMinBp + 1);
  const spreadBp = tech.target === "2F" && targets.length >= 2 ? BATTLE_V2.spreadBp : BP;
  for (const target of targets) {
    if (target.ko) {
      continue;
    }
    const { damage, flags, typeBp } = computeDamage(actor, target, tech, {
      crit,
      rollBp,
      spreadBp,
    });
    target.hp = Math.max(0, target.hp - damage);
    events.push([turn, "hit", actor.idx, target.idx, action.techIdx, damage, target.hp, flags]);
    if (typeBp >= BATTLE_V2.chemistryMinBp) {
      const before = actor.stamina;
      actor.stamina = Math.min(actor.maxStamina, actor.stamina + BATTLE_V2.chemistryRefund);
      if (actor.stamina !== before) {
        events.push([turn, "sta", actor.idx, actor.stamina, actor.hp]);
      }
    }
    if (target.hp === 0) {
      target.ko = true;
      knockedOut.push(target.id);
      events.push([turn, "ko", target.idx]);
    }
  }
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
  let turn = 0;
  let winner: BattleSide | null = null;
  while (turn < BATTLE_V2.maxTurns) {
    turn += 1;
    events.push([turn, "round"]);
    for (const fighter of fighters) {
      if (fighter.active && !fighter.ko) {
        fighter.tie = rng.nextFloat();
      }
    }
    const actions: Action[] = [];
    for (const fighter of fighters) {
      if (fighter.active && !fighter.ko) {
        actions.push(chooseAction(fighter, fighters, rng, turn));
      }
    }
    actions.sort(
      (a, b) =>
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        initiativeWits((fighters[b.actor] as FighterState).stats.wits, b.priority) -
          initiativeWits((fighters[a.actor] as FighterState).stats.wits, a.priority) ||
        a.tie - b.tie ||
        a.actor - b.actor,
    );
    for (const action of actions) {
      const actor = fighters[action.actor] as FighterState;
      if (actor.ko || !actor.active) {
        continue;
      }
      if (action.kind === "rest") {
        resolveRest(actor, turn, events);
      } else {
        resolveTechnique(action, fighters, rng, turn, events, knockedOut);
      }
      if (aliveActive(fighters, 0).length === 0 || aliveActive(fighters, 1).length === 0) {
        break;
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
    for (const side of [0, 1] as const) {
      const alive = fighters.filter((f) => f.side === side && f.active && !f.ko);
      while (alive.length < slotCounts[side]) {
        const next = fighters.find((f) => f.side === side && !f.active && !f.ko);
        if (!next) {
          break;
        }
        next.active = true;
        alive.push(next);
        events.push([turn, "enter", next.idx, next.hp, next.stamina]);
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

/** Exported for tests: the target kinds the engine understands. */
export const ENGINE_TARGET_KINDS: readonly TargetKind[] = [
  "1F",
  "2F",
  "SELF",
  "ALLY",
  "SIDE",
  "FSIDE",
  "FLD",
];
