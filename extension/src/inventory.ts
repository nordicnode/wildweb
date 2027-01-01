import type { InventoryItem } from "./api";

// Item ownership helpers (audit #1, ADR-0150). Pure, so they are unit-tested
// without a DOM.

/** Item picker lines limited to what the player owns: "Berry Pouch (berry-pouch) · ...". */
export function ownedItemLines(items: readonly InventoryItem[]): string[] {
  return items.map((item) => `${item.name} (${item.id}) · ${item.description}`);
}

/** Summary line for the inventory: "You own: Berry Pouch ×2, Storm Totem". */
export function inventorySummary(items: readonly InventoryItem[]): string {
  if (items.length === 0) {
    return "You don't own any items yet. Earn Shells from quests and buy one at the Trader.";
  }
  return `You own: ${items
    .map((item) => (item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name))
    .join(", ")}`;
}
