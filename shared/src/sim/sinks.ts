import { CREATURE_STATS } from "../creature-stats";
import { TRADER, traderGoods } from "../trader";
import { type ArchetypeId, type SinkProposal, simulateEconomy } from "./economy";

// Repeatable Shells sink proposals (ADR-0296). The simulator measures what the
// Trader's one-off shelf does to income (ADR-0230: a grinder owns it by day 21
// and then banks every Shell). These are candidate designs, expressed as a
// price and a capacity so the ledger can be compared before anyone edits the
// Trader's table. Nothing here is wired into the game.

const TONIC_PRICE = traderGoods().find((good) => good.kind === "tonic")?.price ?? 40;

/** Tonics usable on every creature in the squad, not just the partner. */
export const PROPOSAL_SQUAD_TONICS: SinkProposal = {
  id: "proposal:squad-tonics",
  price: TONIC_PRICE,
  capacity: Math.ceil((3 * CREATURE_STATS.tpTotal) / TRADER.tonicTp),
};

/** A Bazaar stall that trades 20 Shells for one biome material, endlessly. */
export const PROPOSAL_BAZAAR_TRADES: SinkProposal = {
  id: "proposal:bazaar-trade",
  price: 20,
};

/** Six new cosmetic titles each season (roughly 200-600 Shells each). */
export const PROPOSAL_ROTATING_TITLES: SinkProposal = {
  id: "proposal:season-titles",
  price: 300,
  capacity: 6,
};

export const SINK_PROPOSALS: readonly SinkProposal[] = [
  PROPOSAL_SQUAD_TONICS,
  PROPOSAL_BAZAAR_TRADES,
  PROPOSAL_ROTATING_TITLES,
];

export interface SinkComparisonRow {
  archetype: ArchetypeId;
  /** "none" for the real Trader alone, else the proposal id. */
  variant: string;
  shellsEarned: number;
  shellsSpent: number;
  shellsEnd28: number;
  shellsEnd84: number;
  saturationDay28: number | null;
  saturationDay84: number | null;
}

const ARCHETYPES: readonly ArchetypeId[] = ["casual", "regular", "grinder"];

/**
 * Runs the same player with the real Trader alone and with each proposal
 * added, at 28 and 84 days. Deterministic per seed.
 */
export function compareSinkProposals(options: { seed?: string } = {}): SinkComparisonRow[] {
  const seed = options.seed ?? "sim:sinks:v1";
  const rows: SinkComparisonRow[] = [];
  for (const archetype of ARCHETYPES) {
    for (const variant of ["none", ...SINK_PROPOSALS.map((p) => p.id)] as const) {
      const proposals =
        variant === "none" ? [] : SINK_PROPOSALS.filter((p) => p.id === (variant as string));
      const short = simulateEconomy({ seed, days: 28, archetype, sinkProposals: proposals });
      const long = simulateEconomy({ seed, days: 84, archetype, sinkProposals: proposals });
      rows.push({
        archetype,
        variant,
        shellsEarned: short.shells.earned,
        shellsSpent: short.shells.spent,
        shellsEnd28: short.shells.end,
        shellsEnd84: long.shells.end,
        saturationDay28: short.sinkSaturationDay,
        saturationDay84: long.sinkSaturationDay,
      });
    }
  }
  return rows;
}

export interface MarketLedgerRow {
  archetype: ArchetypeId;
  /** "none" is the game's economy today; "market" is the same run with the hub market (ADR-0535). */
  variant: "none" | "market";
  shellsEarned: number;
  shellsSpent: number;
  shellsEnd28: number;
  shellsEnd84: number;
  saturationDay28: number | null;
  saturationDay84: number | null;
  marketBought: number;
  marketSold: number;
  marketSpent: number;
  marketEarned: number;
}

/**
 * The hub market before and after (ADR-0535): the same player with the real
 * Trader alone and with the market beside it, at 28 and 84 days. Deterministic
 * per seed.
 */
export function compareMarketLedger(options: { seed?: string } = {}): MarketLedgerRow[] {
  const seed = options.seed ?? "sim:market:v1";
  const rows: MarketLedgerRow[] = [];
  for (const archetype of ARCHETYPES) {
    for (const variant of ["none", "market"] as const) {
      const market = variant === "market";
      const short = simulateEconomy({ seed, days: 28, archetype, market });
      const long = simulateEconomy({ seed, days: 84, archetype, market });
      rows.push({
        archetype,
        variant,
        shellsEarned: short.shells.earned,
        shellsSpent: short.shells.spent,
        shellsEnd28: short.shells.end,
        shellsEnd84: long.shells.end,
        saturationDay28: short.sinkSaturationDay,
        saturationDay84: long.sinkSaturationDay,
        marketBought: short.market.bought,
        marketSold: short.market.sold,
        marketSpent: short.market.spent,
        marketEarned: short.market.earned,
      });
    }
  }
  return rows;
}
