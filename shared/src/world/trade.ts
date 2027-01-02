// Living villages, trade slice S2 (ADR-0525, docs/design/living-villages/trade.md §4):
// the hourly trade state — pure integer maths, one small record per hour.
//
// The state is three byte arrays: safety per trade leg, supply per (biome,
// foreign family) and prosperity per hub. It is ~93 bytes, written as hex so
// the row stays small and every reader parses the same thing. Nothing here
// touches the network or the database, and no value is ever derived from a
// visited site: the leg ids come from the shared route graph (C4).

import { MATERIAL_IDS, type MaterialId, materialById, materialPrice } from "../materials";
import { type TradeGraph, tradeGraph } from "../route-graph";
import { LANDMARKS, WORLD_BIOMES } from "../worldmap";

export const TRADE_STATE_VERSION = 1;
export const TRADE_FAMILIES = 6;
export const TRADE_BIOMES = 6;
export const TRADE_SUPPLY_SLOTS = TRADE_BIOMES * TRADE_FAMILIES;
export const TRADE_HUB_SLOTS = 24;
/** How old a stored state may be before a reader treats the market as closed. */
export const TRADE_STATE_MAX_AGE_HOURS = 3;

/** The neutral state: every leg safe, every market stocked at half. */
export const TRADE_NEUTRAL_BYTE = 128;

export interface TradeState {
  /** Per leg, 0-255: how safe the road or sea lane is this hour. */
  safety: number[];
  /** Per (biome, foreign family) slot, 0-255: how much of the good is here. */
  supply: number[];
  /** Per hub, 0-255: how busy and well supplied the city is. */
  prosper: number[];
}

export interface TradeTopology {
  /** Legs in the shared route graph (39 for WORLD_SEED). */
  legCount: number;
  /**
   * Leg ids of the route from a producing family's biome `from` to the market
   * biome `to`, indexed [to][from]; an empty list means no route (no trade).
   */
  routeLegs: ReadonlyArray<ReadonlyArray<readonly number[]>>;
}

export function defaultTradeState(topology: TradeTopology): TradeState {
  return {
    safety: new Array<number>(topology.legCount).fill(TRADE_NEUTRAL_BYTE),
    supply: new Array<number>(TRADE_SUPPLY_SLOTS).fill(TRADE_NEUTRAL_BYTE),
    prosper: new Array<number>(TRADE_HUB_SLOTS).fill(TRADE_NEUTRAL_BYTE),
  };
}

export interface TradeTickInputs {
  /** Region bustle per family this hour, 0-255 (the NPC baseline). */
  bustle: readonly number[];
  /** Player forage per family in the last hour (the tally). */
  forage: readonly number[];
  /** Per leg: any corridor cell is Blighted this hour. */
  blightedLegs: readonly boolean[];
  /** Per leg: the leg is beset (a marauder band holds it) this hour. */
  besetLegs: readonly boolean[];
  /** Per leg: escort strength units posted on it. */
  escorts: readonly number[];
  /** Per leg: road clears this hour. */
  clears: readonly number[];
  /** Per supply slot: units delivered into that (biome, family) this hour. */
  deliveries: readonly number[];
  /** Per hub: deliveries landed at that hub this hour. */
  hubDeliveries: readonly number[];
}

/** Half-up division of a non-negative number by a positive divisor. */
function divRound(value: number, divisor: number): number {
  return Math.floor((value + divisor / 2) / divisor);
}

const clampByte = (value: number): number => Math.max(0, Math.min(255, value));

/** The safety a leg is pulled toward this hour, before the half-step. */
export function legTarget(inputs: TradeTickInputs, leg: number): number {
  const blighted = inputs.blightedLegs[leg] === true ? 96 : 0;
  const beset = inputs.besetLegs[leg] === true ? 48 : 0;
  const escort = Math.min(96, 8 * (inputs.escorts[leg] ?? 0));
  const cleared = Math.min(64, 16 * (inputs.clears[leg] ?? 0));
  return clampByte(255 - blighted - beset + escort + cleared);
}

/** Production of a family this hour: the bustle floor plus what players foraged. */
export function production(inputs: TradeTickInputs, family: number): number {
  const bustle = divRound(3 * (inputs.bustle[family] ?? 0), 4);
  return clampByte(bustle + Math.min(64, 4 * (inputs.forage[family] ?? 0)));
}

/** The route factor in basis points: every leg's safety, with a hop penalty. */
export function pathBasisPoints(safety: readonly number[], legs: readonly number[]): number {
  if (legs.length === 0) {
    return 0;
  }
  let factor = 10_000;
  for (const leg of legs) {
    factor = divRound(factor * (safety[leg] ?? 0), 255);
  }
  for (let hop = 1; hop < legs.length; hop += 1) {
    factor = divRound(factor * 9, 10);
  }
  return factor;
}

/**
 * One hour of trade: safety eases halfway to its target, supply eases a
 * quarter of the way to what the routes can carry, and prosperity decays by
 * a twenty-fourth while deliveries push it up. Same inputs, same bytes.
 */
export function tradeTick(
  prev: TradeState,
  inputs: TradeTickInputs,
  topology: TradeTopology,
): TradeState {
  const safety = new Array<number>(topology.legCount);
  for (let leg = 0; leg < topology.legCount; leg += 1) {
    const target = legTarget(inputs, leg);
    safety[leg] = clampByte(
      (prev.safety[leg] ?? TRADE_NEUTRAL_BYTE) +
        divRound(target - (prev.safety[leg] ?? TRADE_NEUTRAL_BYTE), 2),
    );
  }

  const productionByFamily = Array.from({ length: TRADE_FAMILIES }, (_, family) =>
    production(inputs, family),
  );

  const supply = new Array<number>(TRADE_SUPPLY_SLOTS);
  for (let slot = 0; slot < TRADE_SUPPLY_SLOTS; slot += 1) {
    const biome = Math.floor(slot / TRADE_FAMILIES);
    const family = slot % TRADE_FAMILIES;
    if (biome === family) {
      // A biome's own good never travels: it is always stocked at home.
      supply[slot] = clampByte(productionByFamily[family] ?? TRADE_NEUTRAL_BYTE);
      continue;
    }
    const legs = topology.routeLegs[biome]?.[family] ?? [];
    const factor = pathBasisPoints(safety, legs);
    const delivered = inputs.deliveries[slot] ?? 0;
    const target = clampByte(
      divRound((productionByFamily[family] ?? 0) * factor, 10_000) + Math.min(64, 4 * delivered),
    );
    const before = prev.supply[slot] ?? TRADE_NEUTRAL_BYTE;
    supply[slot] = clampByte(before + divRound(target - before, 4));
  }

  const prosper = new Array<number>(TRADE_HUB_SLOTS);
  for (let hub = 0; hub < TRADE_HUB_SLOTS; hub += 1) {
    const before = prev.prosper[hub] ?? TRADE_NEUTRAL_BYTE;
    const up = Math.min(32, 2 * (inputs.hubDeliveries[hub] ?? 0));
    prosper[hub] = clampByte(before - Math.ceil(before / 24) + up);
  }

  return { safety, supply, prosper };
}

/** The hex encoding stored in `trade_states.state`: 2 hex chars per byte. */
export function encodeTradeState(state: TradeState): string {
  const bytes = [...state.safety, ...state.supply, ...state.prosper].map((value) =>
    clampByte(Math.round(value)).toString(16).padStart(2, "0"),
  );
  return bytes.join("");
}

/**
 * Parses the stored hex. Malformed text or a length that does not match the
 * topology returns null, so a bad row reads as "no state" rather than as a
 * half-parsed world.
 */
export function parseTradeState(text: unknown, topology: TradeTopology): TradeState | null {
  if (typeof text !== "string" || !/^[0-9a-f]*$/.test(text)) {
    return null;
  }
  const expected = (topology.legCount + TRADE_SUPPLY_SLOTS + TRADE_HUB_SLOTS) * 2;
  if (text.length !== expected) {
    return null;
  }
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 2) {
    bytes.push(Number.parseInt(text.slice(i, i + 2), 16));
  }
  return {
    safety: bytes.slice(0, topology.legCount),
    supply: bytes.slice(topology.legCount, topology.legCount + TRADE_SUPPLY_SLOTS),
    prosper: bytes.slice(topology.legCount + TRADE_SUPPLY_SLOTS),
  };
}

/**
 * The price multiplier of a good in a market, in percent: 250 means 2.5x.
 * Cheap at home (80%), climbing to 250% in a cut-off market.
 */
export function priceMultiplierPct(state: TradeState, slot: number): number {
  const biome = Math.floor(slot / TRADE_FAMILIES);
  const family = slot % TRADE_FAMILIES;
  if (biome === family) {
    return 80;
  }
  const stocked = state.supply[slot] ?? TRADE_NEUTRAL_BYTE;
  const pct = divRound(250 * 100 - (170 * 100 * stocked) / 255, 100);
  return Math.max(80, Math.min(250, pct));
}

/**
 * The tick's topology, read from the shared route graph (ADR-0524): the leg
 * count of the world and, for every ordered pair of biomes, the legs of the
 * route that carries that good. A biome's own pair has no route: its good is
 * always stocked at home.
 */
export function tradeTopology(graph: TradeGraph = tradeGraph()): TradeTopology {
  const index = (biome: string): number => WORLD_BIOMES.indexOf(biome as never);
  const routeLegs: number[][][] = WORLD_BIOMES.map(() => WORLD_BIOMES.map(() => [] as number[]));
  for (const route of graph.routes) {
    if (route.home) {
      continue;
    }
    const to = index(route.to);
    const from = index(route.from);
    if (to < 0 || from < 0) {
      continue;
    }
    const slot = routeLegs[to]?.[from];
    if (slot && slot.length === 0) {
      slot.push(...route.legs);
    }
  }
  return { legCount: graph.legs.length, routeLegs };
}

/**
 * The tally scopes and kinds the hourly tick reads (design §4): a leg id for
 * escorts and road clears, `100 + biome * 8 + family` for a delivery into a
 * market, `200 + hub` for a delivery landed at a hub, `300 + family` for a
 * forage. Every one is a number, never a den key or a player.
 */
export const TRADE_TALLY_FORAGE_KIND = 1;
export const TRADE_TALLY_DELIVERY_KIND = 2;
export const TRADE_TALLY_ESCORT_KIND = 3;
export const TRADE_TALLY_CLEAR_KIND = 4;

export interface TradeTally {
  scope: number;
  kind: number;
  n: number;
}

/** The goods family a biome produces: its own index in the world's biome list. */
export function tradeFamilyForBiome(biome: string): number {
  return WORLD_BIOMES.indexOf(biome as never);
}

export function tradeForageScope(family: number): number {
  return 300 + family;
}

export function tradeSupplyScope(biome: number, family: number): number {
  return 100 + biome * 8 + family;
}

export function tradeHubScope(hub: number): number {
  return 200 + hub;
}

/**
 * The tick inputs a Worker can gather from `trade_tallies` alone: player
 * forages, deliveries, hub deliveries, escort strength (kind 3, scope = leg
 * id) and road clears (kind 4). Bustle, Blight and beset legs stay at zero
 * until the step can read them, so the first ticked world eases from neutral
 * on tallies only.
 */
export function tradeInputsFromTallies(
  tallies: readonly TradeTally[],
  topology: TradeTopology,
): TradeTickInputs {
  const forage = new Array<number>(TRADE_FAMILIES).fill(0);
  const deliveries = new Array<number>(TRADE_SUPPLY_SLOTS).fill(0);
  const hubDeliveries = new Array<number>(TRADE_HUB_SLOTS).fill(0);
  const escorts = new Array<number>(topology.legCount).fill(0);
  const clears = new Array<number>(topology.legCount).fill(0);
  for (const tally of tallies) {
    const n = Number.isFinite(tally.n) ? Math.max(0, Math.trunc(tally.n)) : 0;
    if (n === 0) {
      continue;
    }
    const scope = Math.trunc(tally.scope);
    const kind = Math.trunc(tally.kind);
    if (kind === TRADE_TALLY_FORAGE_KIND && scope >= 300 && scope < 300 + TRADE_FAMILIES) {
      forage[scope - 300] = (forage[scope - 300] ?? 0) + n;
      continue;
    }
    if (kind === TRADE_TALLY_ESCORT_KIND && scope >= 0 && scope < topology.legCount) {
      escorts[scope] = (escorts[scope] ?? 0) + n;
      continue;
    }
    if (kind === TRADE_TALLY_CLEAR_KIND && scope >= 0 && scope < topology.legCount) {
      clears[scope] = (clears[scope] ?? 0) + n;
      continue;
    }
    if (kind !== TRADE_TALLY_DELIVERY_KIND) {
      continue;
    }
    if (scope >= 200 && scope < 200 + TRADE_HUB_SLOTS) {
      hubDeliveries[scope - 200] = (hubDeliveries[scope - 200] ?? 0) + n;
      continue;
    }
    if (scope >= 100 && scope < 100 + 8 * TRADE_BIOMES) {
      const biome = Math.floor((scope - 100) / 8);
      const family = (scope - 100) % 8;
      if (family < TRADE_FAMILIES) {
        const slot = biome * TRADE_FAMILIES + family;
        deliveries[slot] = (deliveries[slot] ?? 0) + n;
      }
    }
  }
  return {
    bustle: new Array<number>(TRADE_FAMILIES).fill(0),
    forage,
    blightedLegs: new Array<boolean>(topology.legCount).fill(false),
    besetLegs: new Array<boolean>(topology.legCount).fill(false),
    escorts,
    clears,
    deliveries,
    hubDeliveries,
  };
}

// ---------------------------------------------------------------------------
// Market (trade.md §5.1, living villages trade slice S3).
//
// A hub city market buys and sells the twelve forage materials at prices
// derived from the same trade state the hourly tick writes: a good is cheap
// where it is made (80% of base) and climbs toward 250% in a cut-off market.
// Buying costs ceil(base * m * 4) Shells, selling pays floor(base * m * 0.5):
// the sell ceiling (6) is always below the buy floor (10), whatever the state,
// so buying to sell always loses Shells.

export const TRADE_MARKET = {
  /** Buying costs ceil(base * m * 4). */
  buyFactor: 4,
  /** Selling pays floor(base * m * 0.5), as a percentage factor. */
  sellFactorPct: 50,
  /** Units one player may sell in one UTC day (warden/clan bonuses are S6). */
  sellCapPerDay: 12,
  /** Units of one material a player may buy per window. */
  buyLimitPer4h: 20,
  /** Buy limit window in hours. */
  buyWindowHours: 4,
  /** Most lines one market request may carry. */
  maxLines: 8,
  /** Most units one line may ask for. */
  maxQtyPerLine: 50,
  /** Price range the database accepts for one unit: buy floor > sell ceiling. */
  minBuyPrice: 10,
  maxBuyPrice: 50,
  minSellPrice: 1,
  maxSellPrice: 8,
  /** Trade rows are pruned to this many days (ADR-0534). */
  tradeRetentionDays: 7,
  /** Largest count of one material the purse (and the buy) allows. */
  materialCap: 1000,
  /** The curated market matrix is read this many hours back, else closed. */
  priceGraceMs: 2 * 60 * 1000,
} as const;

export type MarketSide = "buy" | "sell";

/** One of the 24 hub cities that runs a market, in the trade graph's order. */
export interface MarketHub {
  /** 0-23: the hub's slot in the trade state (prosper) and its tallies. */
  index: number;
  /** The graph node id: `hub:<name-slug>` (never a domain). */
  id: string;
  name: string;
  biome: string;
  /** 0-5: the hub biome's index in `WORLD_BIOMES`. */
  biomeIndex: number;
}

/** The market hubs (the 24 landmark cities) in graph order. */
export function tradeHubs(graph: TradeGraph = tradeGraph()): MarketHub[] {
  const hubs: MarketHub[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== "hub") {
      continue;
    }
    hubs.push({
      index: hubs.length,
      id: node.id,
      name: node.name,
      biome: node.biome,
      biomeIndex: WORLD_BIOMES.indexOf(node.biome as never),
    });
  }
  return hubs;
}

/** A hub city by node id (`hub:grand-souk`), or null. */
export function marketHub(hubId: unknown, graph: TradeGraph = tradeGraph()): MarketHub | null {
  if (typeof hubId !== "string" || hubId.length === 0 || hubId.length > 64) {
    return null;
  }
  return tradeHubs(graph).find((hub) => hub.id === hubId) ?? null;
}

/** The goods family a material belongs to: its biome's index (0-5), or null. */
export function marketFamily(materialId: string): number | null {
  const biome = materialById(materialId)?.biome;
  if (!biome) {
    return null;
  }
  const index = WORLD_BIOMES.indexOf(biome as never);
  return index < 0 ? null : index;
}

/** The supply slot of a material in a market biome: biome * 6 + family. */
export function marketSlot(biomeIndex: number, family: number): number {
  return biomeIndex * TRADE_FAMILIES + family;
}

/** Ceil(base * m * 4): what one unit of a material costs at a market, in Shells. */
export function marketBuyPrice(materialId: string, multiplierPct: number): number | null {
  if (marketFamily(materialId) === null) {
    return null;
  }
  const base = materialPrice(materialId);
  if (base === undefined) {
    return null;
  }
  return Math.ceil((base * multiplierPct * TRADE_MARKET.buyFactor) / 100);
}

/** Floor(base * m * 0.5): what one unit of a material sells for, in Shells. */
export function marketSellPrice(materialId: string, multiplierPct: number): number | null {
  if (marketFamily(materialId) === null) {
    return null;
  }
  const base = materialPrice(materialId);
  if (base === undefined) {
    return null;
  }
  return Math.floor((base * multiplierPct * TRADE_MARKET.sellFactorPct) / 10_000);
}

/** The price of one material at one hub this hour, both ways. */
export interface MarketQuote {
  material: string;
  family: number;
  slot: number;
  multiplierPct: number;
  buy: number;
  sell: number;
}

export function marketQuote(
  state: TradeState,
  hub: MarketHub,
  materialId: string,
): MarketQuote | null {
  const family = marketFamily(materialId);
  if (family === null) {
    return null;
  }
  const slot = marketSlot(hub.biomeIndex, family);
  const multiplierPct = priceMultiplierPct(state, slot);
  const buy = marketBuyPrice(materialId, multiplierPct);
  const sell = marketSellPrice(materialId, multiplierPct);
  if (buy === null || sell === null) {
    return null;
  }
  return { material: materialId, family, slot, multiplierPct, buy, sell };
}

/** The twelve forage materials the market trades (never Blightshard). */
export const TRADE_MATERIALS: readonly MaterialId[] = MATERIAL_IDS.filter(
  (material): material is MaterialId => marketFamily(material) !== null,
);

/** Every traded material at one hub, in `MATERIAL_IDS` order (Blightshard is not traded). */
export function marketQuotes(state: TradeState, hub: MarketHub): MarketQuote[] {
  const quotes: MarketQuote[] = [];
  for (const material of TRADE_MATERIALS) {
    const quote = marketQuote(state, hub, material);
    if (quote) {
      quotes.push(quote);
    }
  }
  return quotes;
}

/**
 * True when `at` (the curated site key the extension sends, ADR-0151) is this
 * hub city's own landmark, which doubles a delivery's prosperity credit. The
 * value is only compared, never stored or logged.
 */
export function isMarketHubAt(hub: MarketHub, at: unknown): boolean {
  if (typeof at !== "string" || at.length === 0 || at.length > 253) {
    return false;
  }
  return LANDMARKS.some((landmark) => landmark.domain === at && landmark.name === hub.name);
}
