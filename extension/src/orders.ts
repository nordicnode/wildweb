import {
  effectiveOrders,
  levelForXp,
  maxOrderSlots,
  ORDERS_DATA,
  type Orders,
  ordersForPreset,
  parseOrders,
  suggestOrders,
} from "@wildweb/shared";
import type { Creature } from "./api";
import { creatureLoadout } from "./loadout";

// Orders editor helpers (ADR-0117): saved orders are JSON text (conditions and
// targets from data/orders.json), presets and "Suggest orders" resolve concrete
// technique ids from the loadout. Pure, so they are unit-tested without a DOM.

export type OrdersTextParse = { ok: true; orders: Orders } | { ok: false; error: string };

export function creatureOrderSlots(creature: Pick<Creature, "xp" | "bond">): number {
  return maxOrderSlots({ level: levelForXp(creature.xp ?? 0), bond: creature.bond ?? 0 });
}

/** Pretty JSON for the text editor. */
export function formatOrdersInput(orders: Orders): string {
  return JSON.stringify(orders, null, 2);
}

/** Parses the text editor's JSON against the catalogue and the creature's rule slots. */
export function parseOrdersText(
  text: string,
  maxRules: number = ORDERS_DATA.slots.max,
): OrdersTextParse {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Type the battle orders, or pick a preset." };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      error: "The battle orders couldn't be read. Check the brackets and commas.",
    };
  }
  const parsed = parseOrders(raw, { maxRules });
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  return { ok: true, orders: parsed.orders };
}

/** Card line: "2 rules" or "automatic" when no rules are saved. */
export function formatOrdersText(orders: Orders): string {
  const count = orders.rules.length;
  if (count === 0) {
    return "automatic";
  }
  return `${count} rule${count === 1 ? "" : "s"}`;
}

/** A named preset resolved from the creature's loadout. */
export function presetOrdersForCreature(
  creature: Pick<Creature, "xp" | "speciesId" | "loadout">,
  presetId: string,
): Orders {
  return ordersForPreset(presetId, creatureLoadout(creature), {
    maxRules: creatureOrderSlots(creature),
  });
}

/** "Suggest orders": a role preset resolved from the creature's loadout. */
export function suggestedOrdersForCreature(
  creature: Pick<Creature, "xp" | "speciesId" | "loadout">,
): Orders {
  return suggestOrders(creatureLoadout(creature), {
    maxRules: creatureOrderSlots(creature),
  });
}

/** Effective orders on a creature: saved rules, else suggested orders (also for older servers). */
export function creatureOrders(
  creature: Pick<Creature, "xp" | "speciesId" | "loadout" | "orders">,
): Orders {
  return effectiveOrders(creature.orders, creatureLoadout(creature), {
    maxRules: creatureOrderSlots(creature),
  });
}

export interface OrderPresetSummary {
  id: string;
  name: string;
  description: string;
}

/**
 * The preset the creature's effective orders already match (O7 presets-first),
 * or null for a custom plan. Lets the detail name the current plan and mark
 * its preset button instead of presenting the text editor as the only truth.
 */
export function matchingOrderPreset(
  creature: Pick<Creature, "xp" | "speciesId" | "loadout" | "orders">,
): string | null {
  const current = JSON.stringify(creatureOrders(creature));
  for (const preset of orderPresets()) {
    if (JSON.stringify(presetOrdersForCreature(creature, preset.id)) === current) {
      return preset.id;
    }
  }
  return null;
}

export function orderPresets(): readonly OrderPresetSummary[] {
  return ORDERS_DATA.presets.map((preset) => ({
    id: preset.id,
    name: preset.name,
    description: preset.description,
  }));
}

/** Plain-text catalogue lines for the editor's expandable list. */
export function ordersCatalogueLines(): string[] {
  const lines: string[] = [];
  for (const condition of ORDERS_DATA.conditions) {
    let value = "";
    if (condition.kind === "number") {
      value = ` (${(condition.values ?? []).join("/")})`;
    } else if (condition.kind === "integer") {
      value = ` (${condition.min}-${condition.max})`;
    } else if (condition.kind === "boolean") {
      value = " (true/false)";
    } else if (condition.kind === "technique") {
      value = " (technique id)";
    } else if (condition.kind === "type") {
      value = " (type id)";
    } else if (condition.kind === "status") {
      value = " (status id)";
    } else if (condition.kind === "weather") {
      value = " (weather id)";
    } else if (condition.kind === "terrain") {
      value = condition.allowNone ? " (terrain id or none)" : " (terrain id)";
    }
    lines.push(`${condition.id}${value} — ${condition.label}`);
  }
  for (const target of ORDERS_DATA.targets) {
    lines.push(`target ${target.id} — ${target.label}`);
  }
  lines.push(`special actions: ${ORDERS_DATA.specialActions.join(", ")}`);
  return lines;
}
