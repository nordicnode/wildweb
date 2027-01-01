import type { TradeResult, TraderGoodView, TraderResponse } from "./api";

// Trader card helpers (audit #1, ADR-0151). Pure, so they are unit-tested
// without a DOM; the side panel draws them with existing classes.

export const TRADER_GROUPS: ReadonlyArray<{
  group: TraderGoodView["group"];
  label: string;
}> = [
  { group: "items", label: "Held items" },
  { group: "training", label: "Training and eggs" },
  { group: "trainer", label: "Trainer and titles" },
];

export interface TraderSection {
  group: TraderGoodView["group"];
  label: string;
  rows: TraderGoodView[];
}

/** The catalogue split into the card's sections, in catalogue order. */
export function traderSections(trader: TraderResponse): TraderSection[] {
  const sections: TraderSection[] = [];
  for (const { group, label } of TRADER_GROUPS) {
    const rows = trader.goods.filter((good) => good.group === group);
    if (rows.length > 0) {
      sections.push({ group, label, rows });
    }
  }
  return sections;
}

/** "40 Shells", "36 Shells (Bazaar deal, 40 normally)" or "3 Starshards". */
export function traderPriceText(
  good: Pick<TraderGoodView, "price" | "basePrice" | "material">,
  atBazaar: boolean,
): string {
  if (good.material) {
    const { quantity, name } = good.material;
    return `${quantity} ${name}${quantity === 1 ? "" : "s"}`;
  }
  if (atBazaar && good.price < good.basePrice) {
    return `${good.price} Shells (Bazaar deal, ${good.basePrice} normally)`;
  }
  return `${good.price} Shells`;
}

/** "Event materials: 2 Starshards." or null when the player holds none (ADR-0191). */
export function traderMaterialsLine(
  trader: Pick<TraderResponse, "goods" | "materials">,
): string | null {
  const held = (trader.materials ?? []).filter((entry) => entry.quantity > 0);
  if (held.length === 0) {
    return null;
  }
  const parts = held.map((entry) => {
    const name =
      trader.goods.find((good) => good.material?.id === entry.materialId)?.material?.name ??
      entry.materialId;
    return `${entry.quantity} ${name}${entry.quantity === 1 ? "" : "s"}`;
  });
  return `Event materials: ${parts.join(", ")}.`;
}

/** The purse line: what you have, or what to do when it is empty. */
export function traderPurseLine(shells: number): string {
  if (shells <= 0) {
    return "No Shells yet. Earn Shells by completing quests, claiming clan goals or holding dens.";
  }
  return `You have ${shells} ${shells === 1 ? "Shell" : "Shells"}.`;
}

/** One line at the top of the card: Bazaar stall or travelling trader. */
export function traderIntro(trader: Pick<TraderResponse, "atBazaar" | "discountBp">): string {
  if (trader.atBazaar) {
    const pct = Math.round(trader.discountBp / 100);
    return `The Trader has a stall at this Bazaar landmark: ${pct}% off everything today.`;
  }
  return "The Trader takes Shells for held items, training, egg warmth, a rename and titles.";
}

/** Plain words for a purchase, or for a replayed request. */
export function tradeNotice(
  result: TradeResult,
  good: Pick<TraderGoodView, "name">,
  warmthHours = 6,
): string {
  if (result.outcome === "replayed") {
    return `You already bought ${good.name}. Nothing was charged twice.`;
  }
  const paid = `${result.price} ${result.price === 1 ? "Shell" : "Shells"}`;
  switch (result.kind) {
    case "item":
      return `Bought ${good.name} for ${paid}. Equip it on a creature's card.`;
    case "tonic":
      return `Bought ${good.name} for ${paid}. Training points added.`;
    case "warmth":
      return `Bought ${good.name} for ${paid}. That egg will hatch ${warmthHours} hours sooner.`;
    case "rename":
      return `Bought ${good.name} for ${paid}. You are now ${result.displayName ?? "renamed"}.`;
    case "title":
      return `Bought ${good.name} for ${paid}. Your new title shows beside your name.`;
    case "cosmetic":
      return result.material
        ? `Bought ${good.name} with ${result.material.quantity} of its event material. Your new title shows beside your name.`
        : `Bought ${good.name} for ${paid}. Your new title shows beside your name.`;
  }
}

/** True when the player can afford the good right now. */
export function canAfford(shells: number, price: number): boolean {
  return shells >= price;
}

/** The name of a cosmetic title slug ("bazaar-patron" -> "Bazaar Patron"). */
export function titleLabel(slug: string | null | undefined): string | null {
  if (!slug) {
    return null;
  }
  return slug
    .split("-")
    .filter((part) => part.length > 0)
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join(" ");
}

/** How many rows each Trader group shows before its "Show all" toggle. */
export const TRADER_PREVIEW_COUNT = 4;

/** The rows a group shows: the first few, or all when expanded. */
export function traderVisibleRows<T>(rows: readonly T[], expanded: boolean): readonly T[] {
  return expanded ? rows : rows.slice(0, TRADER_PREVIEW_COUNT);
}

/** "You need 12 more Shells." when short, else null. */
export function traderShortLine(shells: number, price: number): string | null {
  const missing = price - shells;
  if (missing <= 0) {
    return null;
  }
  return `You need ${missing} more ${missing === 1 ? "Shell" : "Shells"}.`;
}
