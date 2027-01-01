import { describe, expect, it } from "vitest";
import { tradeGraph } from "../src/route-graph";
import {
  defaultTradeState,
  encodeTradeState,
  legTarget,
  parseTradeState,
  pathBasisPoints,
  priceMultiplierPct,
  TRADE_HUB_SLOTS,
  TRADE_SUPPLY_SLOTS,
  TRADE_TALLY_CLEAR_KIND,
  TRADE_TALLY_DELIVERY_KIND,
  TRADE_TALLY_ESCORT_KIND,
  TRADE_TALLY_FORAGE_KIND,
  type TradeTickInputs,
  type TradeTopology,
  tradeFamilyForBiome,
  tradeForageScope,
  tradeHubScope,
  tradeInputsFromTallies,
  tradeSupplyScope,
  tradeTick,
  tradeTopology,
} from "../src/world/trade";

// Living villages trade S2 (ADR-0525): the hourly state is pure integer maths
// over the shared route graph, so the same inputs always give the same bytes.

const TOPOLOGY: TradeTopology = {
  legCount: 3,
  // Economy (`from`) 1 reaches market biome 0 along legs 0 and 1.
  routeLegs: [
    [[], [0, 1], [], [], [], []],
    [[], [], [], [], [], []],
    [[], [], [], [], [], []],
    [[], [], [], [], [], []],
    [[], [], [], [], [], []],
    [[], [], [], [], [], []],
  ],
};

function inputs(over: Partial<TradeTickInputs> = {}): TradeTickInputs {
  return {
    bustle: [120, 120, 120, 120, 120, 120],
    forage: [0, 0, 0, 0, 0, 0],
    blightedLegs: [false, false, false],
    besetLegs: [false, false, false],
    escorts: [0, 0, 0],
    clears: [0, 0, 0],
    deliveries: new Array(TRADE_SUPPLY_SLOTS).fill(0),
    hubDeliveries: new Array(TRADE_HUB_SLOTS).fill(0),
    ...over,
  };
}

describe("trade state (ADR-0525)", () => {
  it("starts neutral and encodes to two hex characters per byte", () => {
    const state = defaultTradeState(TOPOLOGY);
    expect(state.safety).toEqual([128, 128, 128]);
    expect(state.supply).toHaveLength(TRADE_SUPPLY_SLOTS);
    const hex = encodeTradeState(state);
    expect(hex).toHaveLength((3 + TRADE_SUPPLY_SLOTS + TRADE_HUB_SLOTS) * 2);
    expect(hex).toBe("80".repeat(3 + TRADE_SUPPLY_SLOTS + TRADE_HUB_SLOTS));
  });

  it("round-trips through its hex encoding", () => {
    const state = tradeTick(defaultTradeState(TOPOLOGY), inputs(), TOPOLOGY);
    expect(parseTradeState(encodeTradeState(state), TOPOLOGY)).toEqual(state);
  });

  it("refuses malformed hex and a length that does not match the topology", () => {
    const good = encodeTradeState(defaultTradeState(TOPOLOGY));
    expect(parseTradeState("zz", TOPOLOGY)).toBeNull();
    expect(parseTradeState(good.slice(2), TOPOLOGY)).toBeNull();
    expect(parseTradeState(`${good}00`, TOPOLOGY)).toBeNull();
    expect(parseTradeState(null, TOPOLOGY)).toBeNull();
    expect(parseTradeState(42, TOPOLOGY)).toBeNull();
  });

  it("is deterministic: the same inputs give the same bytes", () => {
    const start = defaultTradeState(TOPOLOGY);
    const a = encodeTradeState(tradeTick(start, inputs({ forage: [7, 0, 0, 0, 0, 0] }), TOPOLOGY));
    const b = encodeTradeState(tradeTick(start, inputs({ forage: [7, 0, 0, 0, 0, 0] }), TOPOLOGY));
    expect(b).toBe(a);
  });

  it("an idle world settles to fully safe legs", () => {
    let state = defaultTradeState(TOPOLOGY);
    for (let hour = 0; hour < 12; hour += 1) {
      state = tradeTick(state, inputs(), TOPOLOGY);
    }
    expect(state.safety).toEqual([255, 255, 255]);
  });

  it("a blighted leg drops downstream supply and raises that market's multiplier", () => {
    // A settled, well-stocked world first: blight pushes safety down from there.
    let settled = defaultTradeState(TOPOLOGY);
    for (let hour = 0; hour < 12; hour += 1) {
      settled = tradeTick(settled, inputs(), TOPOLOGY);
    }
    const before = priceMultiplierPct(settled, 1);
    let state = settled;
    for (let hour = 0; hour < 3; hour += 1) {
      state = tradeTick(state, inputs({ blightedLegs: [true, true, false] }), TOPOLOGY);
    }
    expect(state.safety[0]).toBeLessThan(settled.safety[0] as number);
    expect(state.supply[1]).toBeLessThan(settled.supply[1] as number);
    expect(priceMultiplierPct(state, 1)).toBeGreaterThan(before);
  });

  it("escorts and road clears pull a beset leg back up", () => {
    const beset = inputs({ besetLegs: [true, false, false] });
    const helped = inputs({
      besetLegs: [true, false, false],
      escorts: [6, 0, 0],
      clears: [1, 0, 0],
    });
    expect(legTarget(helped, 0)).toBeGreaterThan(legTarget(beset, 0));
    let state = defaultTradeState(TOPOLOGY);
    for (let hour = 0; hour < 4; hour += 1) {
      state = tradeTick(state, helped, TOPOLOGY);
    }
    expect(state.safety[0]).toBeGreaterThan(128);
  });

  it("the own-biome good never travels and always sells cheap", () => {
    const state = tradeTick(
      defaultTradeState(TOPOLOGY),
      inputs({ bustle: [200, 0, 0, 0, 0, 0] }),
      TOPOLOGY,
    );
    expect(state.supply[0]).toBe(150);
    expect(priceMultiplierPct(state, 0)).toBe(80);
  });

  it("a route with no legs carries nothing", () => {
    expect(pathBasisPoints([255, 255, 255], [])).toBe(0);
    expect(pathBasisPoints([255, 255, 255], [0])).toBe(10_000);
    expect(pathBasisPoints([255, 255, 255], [0, 1])).toBe(9_000);
  });

  it("deliveries raise supply and prosperity, and prosperity decays without them", () => {
    const delivered = inputs({
      deliveries: [0, 8, 0],
      hubDeliveries: [4],
    });
    let state = defaultTradeState(TOPOLOGY);
    const startProsper = state.prosper[0] as number;
    state = tradeTick(state, delivered, TOPOLOGY);
    expect(state.prosper[0]).toBeGreaterThan(startProsper);
    for (let hour = 0; hour < 40; hour += 1) {
      state = tradeTick(state, inputs(), TOPOLOGY);
    }
    expect(state.prosper[0]).toBeLessThan(startProsper);
  });

  it("takes its topology from the shared route graph: 39 legs, every pair routed", () => {
    const graph = tradeGraph();
    const topology = tradeTopology(graph);
    expect(topology.legCount).toBe(39);
    expect(graph.legs).toHaveLength(39);
    let routed = 0;
    for (let to = 0; to < 6; to += 1) {
      for (let from = 0; from < 6; from += 1) {
        const legs = topology.routeLegs[to]?.[from] ?? [];
        if (to === from) {
          expect(legs).toEqual([]);
          continue;
        }
        expect(legs.length, `${to}<-${from}`).toBeGreaterThan(0);
        for (const leg of legs) {
          expect(leg).toBeGreaterThanOrEqual(0);
          expect(leg).toBeLessThan(39);
        }
        routed += 1;
      }
    }
    expect(routed).toBe(30);
  });

  it("ticks the real world with the shared topology and stays inside 300 bytes", () => {
    const topology = tradeTopology(tradeGraph());
    const state = tradeTick(defaultTradeState(topology), inputs(), topology);
    expect(encodeTradeState(state).length).toBe((39 + TRADE_SUPPLY_SLOTS + 24) * 2);
    expect(encodeTradeState(state).length).toBeLessThanOrEqual(300);
  });

  it("maps tallies onto the tick inputs and ignores everything else", () => {
    const topology = tradeTopology();
    const inputs = tradeInputsFromTallies(
      [
        { scope: tradeForageScope(2), kind: TRADE_TALLY_FORAGE_KIND, n: 4 },
        { scope: tradeSupplyScope(1, 2), kind: TRADE_TALLY_DELIVERY_KIND, n: 3 },
        { scope: tradeHubScope(5), kind: TRADE_TALLY_DELIVERY_KIND, n: 2 },
        { scope: 7, kind: TRADE_TALLY_ESCORT_KIND, n: 2 },
        { scope: 7, kind: TRADE_TALLY_CLEAR_KIND, n: 1 },
        { scope: 7, kind: TRADE_TALLY_CLEAR_KIND, n: 0 },
        { scope: 900, kind: TRADE_TALLY_FORAGE_KIND, n: 9 },
        { scope: 500, kind: TRADE_TALLY_DELIVERY_KIND, n: 9 },
        { scope: 40, kind: TRADE_TALLY_CLEAR_KIND, n: 9 },
        { scope: tradeSupplyScope(1, 7), kind: TRADE_TALLY_DELIVERY_KIND, n: 9 },
      ],
      topology,
    );
    expect(inputs.forage[2]).toBe(4);
    expect(inputs.forage[0]).toBe(0);
    expect(inputs.deliveries[1 * 6 + 2]).toBe(3);
    expect(inputs.hubDeliveries[5]).toBe(2);
    expect(inputs.escorts[7]).toBe(2);
    expect(inputs.clears[7]).toBe(1);
    expect(inputs.bustle.every((value) => value === 0)).toBe(true);
    expect(inputs.blightedLegs.every((value) => value === false)).toBe(true);
    expect(inputs.besetLegs.every((value) => value === false)).toBe(true);
    expect(inputs.deliveries.filter((value) => value === 9)).toEqual([]);
    expect(inputs.forage.filter((value) => value === 9)).toEqual([]);
  });

  it("names a family for a biome by its place in the world list", () => {
    expect(tradeFamilyForBiome("swamp")).toBe(0);
    expect(tradeFamilyForBiome("nowhere")).toBe(-1);
  });
});
