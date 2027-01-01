// Living villages, trade slice S2 (ADR-0525, docs/design/living-villages/trade.md §4):
// the hourly trade state — pure integer maths, one small record per hour.
//
// The state is three byte arrays: safety per trade leg, supply per (biome,
// foreign family) and prosperity per hub. It is ~93 bytes, written as hex so
// the row stays small and every reader parses the same thing. Nothing here
// touches the network or the database, and no value is ever derived from a
// visited site: the leg ids come from the shared route graph (C4).

import { type TradeGraph, tradeGraph } from "../route-graph";
import { WORLD_BIOMES } from "../worldmap";

export const TRADE_STATE_VERSION = 1;
export const TRADE_FAMILIES = 6;
export const TRADE_BIOMES = 6;
export const TRADE_SUPPLY_SLOTS = 30;
export const TRADE_HUB_SLOTS = 24;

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
