import { describe, expect, it } from "vitest";
import {
  type BiomeId,
  MAP_CELL_COUNT,
  routeLegs,
  SEA_LANE_PAIRS,
  TRADE_GRAPH_VERSION,
  type TradeGraph,
  tradeGraph,
} from "../src/index";

const graph: TradeGraph = tradeGraph();
const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));

function legsTouch(a: number, b: number): boolean {
  const first = graph.legs[a]!;
  const second = graph.legs[b]!;
  return (
    first.a === second.a || first.a === second.b || first.b === second.a || first.b === second.b
  );
}

describe("trade graph shape", () => {
  it("has 24 hub cities and 14 ports", () => {
    expect(graph.v).toBe(TRADE_GRAPH_VERSION);
    expect(graph.nodes.filter((node) => node.kind === "hub")).toHaveLength(24);
    expect(graph.nodes.filter((node) => node.kind === "port")).toHaveLength(14);
    expect(SEA_LANE_PAIRS).toHaveLength(7);
    expect(graph.nodes).toHaveLength(38);
  });

  it("has the 39 legs: 32 road legs from the continent trees and 7 sea legs", () => {
    const road = graph.legs.filter((leg) => leg.kind === "road");
    const sea = graph.legs.filter((leg) => leg.kind === "sea");
    expect(graph.legs).toHaveLength(39);
    expect(road).toHaveLength(32);
    expect(sea).toHaveLength(7);
    expect(graph.legs.map((leg) => leg.id)).toEqual(graph.legs.map((_, index) => index));
  });

  it("joins the right number of nodes on each continent", () => {
    const counts: Record<string, number> = {};
    for (const node of graph.nodes) {
      counts[node.biome] = (counts[node.biome] ?? 0) + 1;
    }
    expect(Object.values(counts).reduce((sum, n) => sum + n, 0)).toBe(38);
    expect(new Set(Object.values(counts))).toEqual(new Set([6, 7]));
  });

  it("gives every leg a length, two known ends and corridor cells on the map", () => {
    for (const leg of graph.legs) {
      expect(leg.lengthTiles).toBeGreaterThan(0);
      expect(nodeById.has(leg.a)).toBe(true);
      expect(nodeById.has(leg.b)).toBe(true);
      expect(leg.a).not.toBe(leg.b);
      expect(leg.cells.length).toBeGreaterThan(0);
      for (const cell of leg.cells) {
        expect(cell).toBeGreaterThanOrEqual(0);
        expect(cell).toBeLessThan(MAP_CELL_COUNT);
      }
    }
  });

  it("never puts a domain in a node id, a name or a route name", () => {
    for (const node of graph.nodes) {
      expect(node.id).not.toContain(".");
      expect(node.name).not.toContain(".");
    }
    for (const route of graph.routes) {
      expect(route.name).not.toContain(".");
      expect(route.name).toMatch(/^[A-Za-z' -]+$/);
    }
  });
});

describe("trade routes", () => {
  it("has the 30 between-biome routes and 6 home routes", () => {
    expect(graph.routes).toHaveLength(36);
    expect(graph.routes.filter((route) => !route.home)).toHaveLength(30);
    expect(graph.routes.filter((route) => route.home)).toHaveLength(6);
    const pairs = new Set(
      graph.routes.filter((route) => !route.home).map((route) => `${route.from}>${route.to}`),
    );
    expect(pairs.size).toBe(30);
  });

  it("walks every between-biome route leg by leg from its biome to the other", () => {
    for (const route of graph.routes) {
      if (route.home) continue;
      expect(route.legs.length).toBeGreaterThan(0);
      const first = graph.legs[route.legs[0]!]!;
      const last = graph.legs[route.legs[route.legs.length - 1]!]!;
      const firstEnds = [nodeById.get(first.a), nodeById.get(first.b)];
      const lastEnds = [nodeById.get(last.a), nodeById.get(last.b)];
      expect(firstEnds.some((node) => node?.biome === route.from)).toBe(true);
      expect(lastEnds.some((node) => node?.biome === route.to)).toBe(true);
      for (let i = 1; i < route.legs.length; i += 1) {
        expect(legsTouch(route.legs[i - 1]!, route.legs[i]!)).toBe(true);
      }
    }
  });

  it("keeps each home route on its own continent's roads", () => {
    for (const route of graph.routes.filter((item) => item.home)) {
      expect(route.from).toBe(route.to);
      expect(route.legs.length).toBeGreaterThan(0);
      for (const id of route.legs) {
        const leg = graph.legs[id]!;
        expect(leg.kind).toBe("road");
        const a = nodeById.get(leg.a)!;
        const b = nodeById.get(leg.b)!;
        expect(a.biome).toBe(route.from as BiomeId);
        expect(b.biome).toBe(route.from as BiomeId);
      }
    }
  });

  it("gives every route a name and a fixed leg list for the hourly tick", () => {
    const legs = routeLegs(graph);
    expect(legs).toHaveLength(graph.routes.length);
    for (const [index, route] of graph.routes.entries()) {
      expect(route.name.length).toBeGreaterThan(4);
      expect(legs[index]).toEqual(route.legs);
      for (const id of route.legs) {
        expect(graph.legs[id]).toBeDefined();
      }
    }
  });

  it("is the same graph every time it is read", () => {
    expect(tradeGraph()).toBe(graph);
    expect(routeLegs()).toEqual(routeLegs(graph));
  });
});
