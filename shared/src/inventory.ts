import { ITEMS, type ItemId } from "./battle/v2/passives";

// Item ownership (audit #1, ADR-0150). Held items are owned: a creature can
// only hold an item its owner has in the inventory.

/** Every player gets this one item on signup and keeps it (never consumed). */
export const STARTER_ITEM_ID: ItemId = "berry-pouch";

/** Most of one item a player can hold (the database check matches). */
export const INVENTORY_MAX_STACK = 99;

/** One owned item row as stored: item id and how many. */
export interface OwnedItemRecord {
  itemId: string;
  quantity: number;
}

/** One inventory row as GET /inventory and the panel show it. */
export interface InventoryItemView {
  id: string;
  name: string;
  description: string;
  quantity: number;
}

/** Owned items in catalogue order, with names and descriptions from data/items.json. */
export function inventoryView(owned: readonly OwnedItemRecord[]): InventoryItemView[] {
  const quantities = new Map<string, number>();
  for (const row of owned) {
    if (row.quantity > 0) {
      quantities.set(row.itemId, (quantities.get(row.itemId) ?? 0) + row.quantity);
    }
  }
  const view: InventoryItemView[] = [];
  for (const item of ITEMS) {
    const quantity = quantities.get(item.id);
    if (quantity !== undefined) {
      view.push({ id: item.id, name: item.name, description: item.description, quantity });
    }
  }
  return view;
}

/** True when the player owns at least one of the item right now. */
export function ownsItem(owned: readonly OwnedItemRecord[], itemId: string): boolean {
  return owned.some((row) => row.itemId === itemId && row.quantity > 0);
}
