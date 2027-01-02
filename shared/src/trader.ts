import { ITEMS, type ItemId } from "./battle/v2/passives";
import { DOMAIN_BIOMES } from "./domains";
import { EVENT_PACKAGES } from "./world/packages";

// The Trader (audit #1, ADR-0151): the Shells sink. Every price lives here;
// the Worker decides what a purchase costs and the database never trusts a
// client number. Lures from the materials recipes (ADR-0145+) slot in here as
// extra goods once their recipes land.

export const TRADER = {
  /** Training points one tonic adds to a creature (capped at the 120 total). */
  tonicTp: 4,
  /** Hours of incubation one warmth takes off an egg's hatch time. */
  warmthHours: 6,
  /** Longest trainer name the rename accepts. */
  renameMaxLength: 20,
  /** 10% off every price at a curated Bazaar landmark (basis points). */
  bazaarDiscountBp: 1000,
  /** Highest price the database accepts for one purchase. */
  maxPrice: 100_000,
  /** Longest request id the trades table accepts. */
  requestIdMax: 64,
} as const;

export type TraderKind = "item" | "tonic" | "warmth" | "rename" | "title";
export type TraderGroup = "items" | "training" | "trainer";

export interface TraderGood {
  /** Stable purchase id the client sends: "item:storm-totem", "tonic", "title:bazaar-patron". */
  sku: string;
  kind: TraderKind;
  group: TraderGroup;
  name: string;
  description: string;
  /** Price in Shells before any Bazaar discount. */
  price: number;
  /** For kind "item": the held item id from data/items.json. */
  itemId?: ItemId;
  /** For kind "title": the title slug shown after the trainer name. */
  title?: string;
}

/**
 * Held items with an effect that is not wired yet (#243, ADR-0561; #161,
 * ADR-0703): progression effects (XP, TP, evolution, bond) exist only as
 * data descriptors — `passives.ts` parses them, but no award path reads the
 * held item — so selling them would take Shells for a promise. Training
 * Weights is the mixed case: its Wits -10% stat-mod is wired, but the
 * headline TP x2 is not, so the whole item stays unsold. They stay out of
 * the catalogue — `GET /trader` never lists them and `POST /trade` refuses
 * their sku as `invalid_sku` — until the task that wires each effect
 * removes it here. Prices below stay recorded for that day; the Worker is
 * the authority on what is sellable, and migration 0157 refunds past
 * Training Weights buyers (ADR-0703).
 */
export const TRADER_UNSOLD_ITEM_IDS: readonly ItemId[] = [
  "training-weights",
  "lucky-clover",
  "stillstone",
  "bond-ribbon",
];

/** Price in Shells of each of the 31 held items (data/items.json order). */
export const TRADER_ITEM_PRICES: Readonly<Record<ItemId, number>> = {
  "mire-totem": 40,
  "storm-totem": 40,
  "gilt-totem": 40,
  "ember-totem": 40,
  "crystal-totem": 40,
  "circuit-totem": 40,
  "tide-totem": 40,
  "mind-totem": 40,
  "verdant-totem": 40,
  "feral-totem": 40,
  "gale-totem": 40,
  "frost-totem": 40,
  "stamina-gourd": 50,
  "swift-feather": 50,
  "iron-bark": 60,
  "silk-veil": 60,
  "cleansing-charm": 40,
  "last-leaf": 80,
  "shell-bell": 60,
  "storm-stone": 50,
  "heat-stone": 50,
  "rain-stone": 50,
  "snow-stone": 50,
  "mirror-shard": 50,
  "wardens-banner": 70,
  "siege-horn": 70,
  "berry-pouch": 30,
  "training-weights": 120,
  "lucky-clover": 160,
  stillstone: 90,
  "bond-ribbon": 120,
};

/** Cosmetics sold for Shells (cosmetic only: a title after the trainer name). */
export const TRADER_TITLES: ReadonlyArray<{ slug: string; name: string; price: number }> = [
  { slug: "bazaar-patron", name: "Bazaar Patron", price: 90 },
  { slug: "trailblazer", name: "Trailblazer", price: 60 },
  { slug: "shell-collector", name: "Shell Collector", price: 150 },
];

/**
 * Event cosmetics (ADR-0190, ADR-0541): one title per event package, sold for
 * Shells in the trainer group beside the standing titles. A package whose
 * cosmetic is priced in an event material is not sold for Shells and is left
 * out until a material sink exists.
 */
export function eventCosmeticGoods(): TraderGood[] {
  const goods: TraderGood[] = [];
  for (const pkg of EVENT_PACKAGES) {
    const cosmetic = pkg.cosmetic;
    if (!cosmetic || cosmetic.cost.shells === undefined) {
      continue;
    }
    goods.push({
      sku: `title:${cosmetic.id}`,
      kind: "title",
      group: "trainer",
      name: cosmetic.name,
      description: cosmetic.description,
      price: cosmetic.cost.shells,
      title: cosmetic.id,
    });
  }
  return goods;
}

/** Every sellable good: the wired held items, the tonic, warmth, rename, titles and event titles. */
export function traderGoods(extra: readonly TraderGood[] = []): TraderGood[] {
  const goods: TraderGood[] = [];
  for (const item of ITEMS) {
    if (TRADER_UNSOLD_ITEM_IDS.includes(item.id)) {
      continue;
    }
    goods.push({
      sku: `item:${item.id}`,
      kind: "item",
      group: "items",
      name: item.name,
      description: item.description,
      price: TRADER_ITEM_PRICES[item.id],
      itemId: item.id,
    });
  }
  goods.push(
    {
      sku: "tonic",
      kind: "tonic",
      group: "training",
      name: "Training Tonic",
      description: `+${TRADER.tonicTp} training points for one creature.`,
      price: 40,
    },
    {
      sku: "warmth",
      kind: "warmth",
      group: "training",
      name: "Incubator Warmth",
      description: `${TRADER.warmthHours} hours off one egg's hatch time.`,
      price: 30,
    },
    {
      sku: "rename",
      kind: "rename",
      group: "trainer",
      name: "Trainer Rename",
      description: "Pick a new trainer name.",
      price: 20,
    },
  );
  for (const title of TRADER_TITLES) {
    goods.push({
      sku: `title:${title.slug}`,
      kind: "title",
      group: "trainer",
      name: `${title.name} title`,
      description: "A title shown after your trainer name.",
      price: title.price,
      title: title.slug,
    });
  }
  for (const good of eventCosmeticGoods()) {
    goods.push(good);
  }
  for (const good of extra) {
    goods.push(good);
  }
  return goods;
}

const GOODS: readonly TraderGood[] = traderGoods();

/** One sellable good by sku, or undefined. */
export function traderGood(
  sku: string,
  goods: readonly TraderGood[] = GOODS,
): TraderGood | undefined {
  return goods.find((good) => good.sku === sku);
}

/** Price after a discount in basis points (0 = the shelf price, rounded down). */
export function traderPriceWithDiscountBp(
  good: Pick<TraderGood, "price">,
  discountBp: number,
): number {
  if (!Number.isFinite(discountBp) || discountBp <= 0) {
    return good.price;
  }
  const clamped = Math.min(10_000, Math.round(discountBp));
  return Math.max(0, Math.floor((good.price * (10_000 - clamped)) / 10_000));
}

/** Price after the Bazaar landmark discount (10% off, rounded down). */
export function traderPrice(good: Pick<TraderGood, "price">, atBazaar: boolean): number {
  return traderPriceWithDiscountBp(good, atBazaar ? TRADER.bazaarDiscountBp : 0);
}

/**
 * True when a den key is a curated Bazaar landmark. Only curated domains in
 * data/domains.json with biome "bazaar" count; anything else is refused, so no
 * visited domain is ever needed or stored (ADR-0043 unchanged).
 */
export function isBazaarLandmark(denKey: unknown): boolean {
  return (
    typeof denKey === "string" &&
    denKey.length > 0 &&
    denKey.length <= 253 &&
    Object.hasOwn(DOMAIN_BIOMES, denKey) &&
    DOMAIN_BIOMES[denKey] === "bazaar"
  );
}

/** Trainer names: 1-20 printable characters, trimmed. */
export function cleanTrainerName(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (trimmed.length < 1 || trimmed.length > TRADER.renameMaxLength) {
    return null;
  }
  // No control characters and no angle brackets or backslashes.
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || ch === "<" || ch === ">" || ch === "\\") {
      return null;
    }
  }
  return trimmed;
}

/** Request ids: 8-64 URL-safe characters (UUIDs from the client fit). */
export function isTradeRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value);
}
