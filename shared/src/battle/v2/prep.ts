import { CREATURE_SPECIES } from "../../creature-species";
import { levelForXp } from "../../creature-stats";
import { baseTypes } from "../../creature-types";
import { type OwnedItemRecord, ownsItem } from "../../inventory";
import { type AttackTypeId, TYPE_CHART, type TypeId, typeDisplay } from "../../type-chart";
import type { GenomeParts } from "./learnset";
import { knownFor, LOADOUT_MAX, loadoutFor } from "./loadout";
import {
  autoPresetId,
  effectiveOrders,
  maxOrderSlots,
  ORDERS_DATA,
  type Orders,
  ordersForPreset,
  suggestOrders,
} from "./orders";
import { getItem, ITEMS, isItemId } from "./passives";
import { TECHNIQUES, type TechniqueClass } from "./techniques";

// Battle prep model (audit #7, ADR-0170): one pure plan the Battle prep screen
// renders — presets first, a technique picker with type info, an item slot
// from the owned inventory and the orders editor behind "Advanced". The server
// stays authoritative: the client only sends the saved loadout, item and orders
// through the existing routes and the chosen squad ids to POST /challenge.

/** At most three creatures fight a den challenge (B4, ADR-0118). */
export const PREP_SQUAD_MAX = 3;
/** Two creatures take the field, the rest is reserve. */
export const PREP_ACTIVE_SLOTS = 2;

export interface PrepCreatureInput {
  id: string;
  speciesId: string;
  /** Lifetime XP; the level is derived with the shared D2 formula when not given. */
  xp?: number | null;
  level?: number | null;
  /** Saved loadout ids; the default for its level fills in when absent. */
  loadout?: readonly string[] | null;
  /** Its genome: parts unlock techniques (ADR-0195). */
  genome?: GenomeParts | null;
  /** Scroll-taught technique ids. */
  taught?: readonly unknown[] | null;
  heldItem?: string | null;
  /** Saved orders (parsed leniently); absent falls back to the suggested preset. */
  orders?: unknown;
  /** False when the creature cannot fight right now (KO or guarding a den). */
  available?: boolean;
  unavailableReason?: string | null;
}

export interface PrepDefenderInput {
  speciesId: string;
  /** Overrides the species' own types when a caller already knows them. */
  types?: readonly TypeId[] | null;
}

export interface PrepTypeView {
  id: TypeId;
  name: string;
  colour: string;
}

export interface PrepTechniqueOption {
  id: string;
  name: string;
  type: AttackTypeId;
  typeName: string;
  typeColour: string;
  klass: TechniqueClass;
  power: number;
  stamina: number;
  /** True when the technique shares a type with the creature (same-type bonus). */
  sameType: boolean;
  /** True when the creature has learned it (only a known technique can be equipped, ADR-0195). */
  known: boolean;
  equipped: boolean;
  /** Plain-words line for the picker. */
  line: string;
}

export interface PrepItemOption {
  id: string;
  name: string;
  description: string;
  /** How many the player owns (0 for a legacy item that is held but not owned). */
  quantity: number;
  equipped: boolean;
  owned: boolean;
}

export interface PrepPresetView {
  id: string;
  name: string;
  description: string;
  /** Rules resolved for this creature's loadout at its level. */
  orders: Orders;
  ruleCount: number;
  /** The preset the creature's loadout suggests automatically. */
  recommended: boolean;
}

export interface PrepOrdersPlan {
  /** Presets first: pick one, save it, done. */
  presets: PrepPresetView[];
  /** The preset that matches the creature's current orders. */
  currentPresetId: string;
  /** Behind "Advanced": the rule slots and the raw orders for the editor. */
  advanced: {
    slots: number;
    maxRules: number;
    /** Saved rules when the player has custom ones, else the suggested preset. */
    orders: Orders;
    /** True when nothing custom is saved yet. */
    automatic: boolean;
  };
}

export interface PrepCreaturePlan {
  creatureId: string;
  speciesId: string;
  level: number;
  types: PrepTypeView[];
  available: boolean;
  unavailableReason: string | null;
  /** Heading line: "Bognewt · L10 · Mire". */
  line: string;
  loadout: string[];
  /** Every technique this creature knows (learnset, parts, taught). */
  known: string[];
  techniques: PrepTechniqueOption[];
  item: {
    equipped: string | null;
    options: PrepItemOption[];
    note: string | null;
  };
  orders: PrepOrdersPlan;
}

export interface BattlePrepPlan {
  defenders: { speciesId: string; types: PrepTypeView[] }[];
  creatures: PrepCreaturePlan[];
  /** Ready-to-send default pick for POST /challenge: up to three available creatures. */
  suggestedSquad: { creatureIds: string[]; active: string[] };
  /** Plain-words line when no creature can fight. */
  note: string | null;
}

function speciesTypes(speciesId: string): TypeId[] {
  const known = CREATURE_SPECIES.get(speciesId)?.types ?? baseTypes(speciesId);
  return known ? [...known] : [];
}

function typeViews(types: readonly TypeId[]): PrepTypeView[] {
  return types.map((id) => {
    const display = typeDisplay(id);
    return { id, name: display.name, colour: display.colour };
  });
}

function typeNames(types: readonly TypeId[]): string[] {
  return types.map((type) => TYPE_CHART.types[type].name);
}

function creatureLevel(creature: PrepCreatureInput): number {
  if (typeof creature.level === "number" && Number.isFinite(creature.level)) {
    return Math.max(1, Math.min(50, Math.floor(creature.level)));
  }
  return levelForXp(creature.xp ?? 0);
}

function techniqueOptions(
  ownTypes: readonly TypeId[],
  loadout: readonly string[],
  known: readonly string[],
): PrepTechniqueOption[] {
  const options: PrepTechniqueOption[] = TECHNIQUES.map((tech) => {
    const display = typeDisplay(tech.type);
    const sameType =
      tech.type !== "plain" &&
      tech.type !== "blight" &&
      (ownTypes as readonly string[]).includes(tech.type);
    return {
      id: tech.id,
      name: tech.name,
      type: tech.type,
      typeName: display.name,
      typeColour: display.colour,
      klass: tech.class,
      power: tech.power,
      stamina: tech.stamina,
      sameType,
      known: known.includes(tech.id),
      equipped: loadout.includes(tech.id),
      line: `${tech.name} · ${display.name} ${tech.class}${tech.power > 0 ? ` · ${tech.power} power` : ""} · ${tech.stamina} STA`,
    };
  });
  options.sort(
    (a, b) =>
      Number(b.equipped) - Number(a.equipped) ||
      Number(b.sameType) - Number(a.sameType) ||
      Number(a.klass === "status") - Number(b.klass === "status") ||
      b.power - a.power ||
      a.stamina - b.stamina ||
      a.name.localeCompare(b.name),
  );
  return options;
}

function itemOptions(heldItem: string | null, owned: readonly OwnedItemRecord[]): PrepItemOption[] {
  const quantities = new Map<string, number>();
  for (const row of owned) {
    if (row.quantity > 0) {
      quantities.set(row.itemId, (quantities.get(row.itemId) ?? 0) + row.quantity);
    }
  }
  const options: PrepItemOption[] = [];
  for (const item of ITEMS) {
    const quantity = quantities.get(item.id);
    if (quantity === undefined) {
      continue;
    }
    options.push({
      id: item.id,
      name: item.name,
      description: item.description,
      quantity,
      equipped: heldItem === item.id,
      owned: true,
    });
  }
  if (heldItem !== null && !options.some((option) => option.equipped)) {
    const definition = getItem(heldItem);
    options.unshift({
      id: heldItem,
      name: definition?.name ?? heldItem,
      description: definition?.description ?? "",
      quantity: 0,
      equipped: true,
      owned: false,
    });
  }
  return options;
}

function ordersPlan(
  creature: PrepCreatureInput,
  loadout: readonly string[],
  level: number,
): PrepOrdersPlan {
  const slots = maxOrderSlots({ level, bond: 0 });
  const suggested = suggestOrders(loadout, { maxRules: slots });
  const saved = effectiveOrders(creature.orders, loadout, { maxRules: slots });
  const recommendedId = autoPresetId(loadout);
  const presets: PrepPresetView[] = ORDERS_DATA.presets.map((preset) => {
    const orders = ordersForPreset(preset.id, loadout, { maxRules: slots });
    return {
      id: preset.id,
      name: preset.name,
      description: preset.description,
      orders,
      ruleCount: orders.rules.length,
      recommended: preset.id === recommendedId,
    };
  });
  const currentPresetId = matchPreset(saved, presets) ?? recommendedId;
  const automatic = matchPreset(saved, presets) !== null;
  return {
    presets,
    currentPresetId,
    advanced: { slots, maxRules: slots, orders: automatic ? suggested : saved, automatic },
  };
}

function matchPreset(orders: Orders, presets: readonly PrepPresetView[]): string | null {
  const key = JSON.stringify(orders);
  for (const preset of presets) {
    if (JSON.stringify(preset.orders) === key) {
      return preset.id;
    }
  }
  return null;
}

function creaturePlan(
  creature: PrepCreatureInput,
  owned: readonly OwnedItemRecord[],
): PrepCreaturePlan {
  const level = creatureLevel(creature);
  const types = speciesTypes(creature.speciesId);
  const owner = {
    speciesId: creature.speciesId,
    level,
    genome: creature.genome ?? null,
    taught: creature.taught ?? [],
  };
  const known = knownFor(owner);
  const loadout = loadoutFor(owner, creature.loadout ?? null);
  const heldItem =
    typeof creature.heldItem === "string" && isItemId(creature.heldItem) ? creature.heldItem : null;
  const available = creature.available !== false;
  const reason = available ? null : (creature.unavailableReason ?? "resting");
  const name = CREATURE_SPECIES.get(creature.speciesId)?.name ?? creature.speciesId;
  const names = typeNames(types);
  const item: PrepCreaturePlan["item"] = {
    equipped: heldItem,
    options: itemOptions(heldItem, owned),
    note:
      heldItem !== null && !ownsItem(owned, heldItem)
        ? "You don't own the held item any more. Pick one from your inventory."
        : null,
  };
  return {
    creatureId: creature.id,
    speciesId: creature.speciesId,
    level,
    types: typeViews(types),
    available,
    unavailableReason: reason,
    line: `${name} · L${level}${names.length > 0 ? ` · ${names.join(" / ")}` : ""}`,
    loadout,
    known,
    techniques: techniqueOptions(types, loadout, known),
    item,
    orders: ordersPlan(creature, loadout, level),
  };
}

/** Suggested squad: the first available creatures, strongest level first, active pair first. */
function suggestedSquad(creatures: readonly PrepCreaturePlan[]): {
  creatureIds: string[];
  active: string[];
} {
  const ready = creatures
    .filter((creature) => creature.available)
    .sort((a, b) => b.level - a.level);
  const creatureIds = ready.slice(0, PREP_SQUAD_MAX).map((creature) => creature.creatureId);
  const active = creatureIds.slice(0, Math.min(PREP_ACTIVE_SLOTS, creatureIds.length));
  return { creatureIds, active };
}

/**
 * Builds the ready-to-render Battle prep plan for a den challenge from the
 * player's squad, the items they own and the den's scouted defenders.
 */
export function buildBattlePrep(input: {
  squad: readonly PrepCreatureInput[];
  /** Owned item rows (GET /inventory, ADR-0150). */
  owned?: readonly OwnedItemRecord[];
  defenders?: readonly PrepDefenderInput[];
}): BattlePrepPlan {
  const owned = input.owned ?? [];
  const creatures = input.squad.map((creature) => creaturePlan(creature, owned));
  const defenders = (input.defenders ?? []).map((defender) => ({
    speciesId: defender.speciesId,
    types: typeViews(defender.types ?? speciesTypes(defender.speciesId)),
  }));
  const ready = creatures.filter((creature) => creature.available).length;
  return {
    defenders,
    creatures,
    suggestedSquad: suggestedSquad(creatures),
    note:
      ready === 0
        ? "No creature can fight right now. Resting creatures recover over time, or tend one to hurry it along."
        : null,
  };
}

/** Preset orders for one creature and preset id (the screen's one-tap path). */
export function prepPresetOrders(plan: PrepCreaturePlan, presetId: string): Orders | null {
  return plan.orders.presets.find((preset) => preset.id === presetId)?.orders ?? null;
}

/** Max loadout size, re-exported so a screen never hard-codes it. */
export const PREP_LOADOUT_MAX = LOADOUT_MAX;
