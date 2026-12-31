import { ORDERS_DATA, type OrdersData } from "./orders";
import {
  ITEM_MAP,
  type ItemDefinition,
  QUIRK_MAP,
  type QuirkDefinition,
  TRAIT_MAP,
  type TraitDefinition,
} from "./passives";
import { STATUS_MAP, type StatusDefinition } from "./statuses";
import { TECHNIQUE_MAP, type Technique } from "./techniques";

// The battle v2 content bundle (design 12.3): techniques, statuses, traits,
// quirks, items and the orders catalogue. The engine takes a bundle so tests can pass focused
// content and a stored battle records the bundle version.

export interface BattleContent {
  techniques: ReadonlyMap<string, Technique>;
  statuses: ReadonlyMap<string, StatusDefinition>;
  traits: ReadonlyMap<string, TraitDefinition>;
  quirks: ReadonlyMap<string, QuirkDefinition>;
  items: ReadonlyMap<string, ItemDefinition>;
  orders: OrdersData;
}

export interface PassiveBundle {
  traits?: readonly TraitDefinition[];
  quirks?: readonly QuirkDefinition[];
  items?: readonly ItemDefinition[];
}

export const BATTLE_CONTENT: BattleContent = {
  techniques: TECHNIQUE_MAP,
  statuses: STATUS_MAP,
  traits: TRAIT_MAP,
  quirks: QUIRK_MAP,
  items: ITEM_MAP,
  orders: ORDERS_DATA,
};

/** Test/helper bundle: the given techniques plus the bundled content unless overridden. */
export function contentWithTechniques(
  list: readonly Technique[],
  statuses?: readonly StatusDefinition[],
  passives?: PassiveBundle,
): BattleContent {
  return {
    techniques: new Map(list.map((tech) => [tech.id, tech])),
    statuses: statuses ? new Map(statuses.map((status) => [status.id, status])) : STATUS_MAP,
    traits: passives?.traits
      ? new Map(passives.traits.map((trait) => [trait.id, trait]))
      : TRAIT_MAP,
    quirks: passives?.quirks
      ? new Map(passives.quirks.map((quirk) => [quirk.id, quirk]))
      : QUIRK_MAP,
    items: passives?.items ? new Map(passives.items.map((item) => [item.id, item])) : ITEM_MAP,
    orders: ORDERS_DATA,
  };
}

/** Test/helper bundle: the bundled techniques plus the given statuses. */
export function contentWithStatuses(list: readonly StatusDefinition[]): BattleContent {
  return {
    techniques: TECHNIQUE_MAP,
    statuses: new Map(list.map((status) => [status.id, status])),
    traits: TRAIT_MAP,
    quirks: QUIRK_MAP,
    items: ITEM_MAP,
    orders: ORDERS_DATA,
  };
}
