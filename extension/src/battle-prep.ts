import {
  type BattlePrepPlan,
  type OwnedItemRecord,
  PREP_LOADOUT_MAX,
  PREP_SQUAD_MAX,
  type PrepCreatureInput,
  parseLoadout,
} from "@wildweb/shared";
import type { Creature, InventoryItem } from "./api";
import { availabilityOf } from "./battle-replay";

// Battle prep view-model helpers (audit #7, ADR-0170). Pure, so the panel and
// the den card can render the shared prep plan without DOM or a server call;
// every save still goes through the existing loadout, item and orders routes.

/** A creature row from GET /me as the prep model expects it. */
export function prepCreatureInput(creature: Creature, now: number): PrepCreatureInput {
  const availability = availabilityOf(creature, now);
  return {
    id: creature.id,
    speciesId: creature.speciesId,
    xp: creature.xp ?? 0,
    loadout: creature.loadout ?? null,
    genome: creature.genome ?? null,
    taught: creature.taught ?? [],
    heldItem: creature.heldItem ?? null,
    orders: creature.orders,
    available: availability.available,
    unavailableReason: availability.available ? null : availability.reason,
  };
}

/** Owned inventory rows (GET /inventory) as the prep model expects them. */
export function prepOwnedItems(
  items: readonly InventoryItem[] | null | undefined,
): OwnedItemRecord[] {
  return (items ?? [])
    .filter((item) => item.quantity > 0)
    .map((item) => ({ itemId: item.id, quantity: item.quantity }));
}

/** Den guards as the prep model expects them (types come from the species). */
export function prepDefenders(guards: readonly { speciesId: string }[]): { speciesId: string }[] {
  return guards.map((guard) => ({ speciesId: guard.speciesId }));
}

/** Toggles a technique in a draft loadout; null when the loadout is already full. */
export function togglePrepTechnique(draft: readonly string[], id: string): string[] | null {
  if (draft.includes(id)) {
    return draft.filter((entry) => entry !== id);
  }
  if (draft.length >= PREP_LOADOUT_MAX) {
    return null;
  }
  return [...draft, id];
}

/** True when a draft loadout can be sent (1-4 different known ids). */
export function prepLoadoutValid(draft: readonly string[]): boolean {
  return parseLoadout([...draft]).ok;
}

/** Plain-words prep summary line for a picked creature ("Bognewt L10 · Brawler · Berry Pouch"). */
export function prepChoiceSummary(plan: BattlePrepPlan, creatureId: string): string | null {
  const creature = plan.creatures.find((entry) => entry.creatureId === creatureId);
  if (!creature) {
    return null;
  }
  const preset =
    creature.orders.presets.find((p) => p.id === creature.orders.currentPresetId)?.name ?? "custom";
  const item = creature.item.options.find((o) => o.equipped)?.name ?? "no item";
  return `${creature.line} · ${preset} · ${item}`;
}

/** The challenge payload for the picked creatures: at most three, first two active. */
export function prepSquadSelection(selected: readonly string[]): {
  creatureIds: string[];
  active: string[];
} {
  const creatureIds = [...new Set(selected)].slice(0, PREP_SQUAD_MAX);
  return { creatureIds, active: creatureIds.slice(0, 2) };
}
