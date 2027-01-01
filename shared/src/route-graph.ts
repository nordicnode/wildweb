import { denCellAt, MAP_CELL_COLS, MAP_CELL_ROWS } from "./map-scale";
import { DEN_BIOME_MATERIAL, MATERIALS } from "./materials";
import { hashSeedString } from "./rng";
import type { BiomeId } from "./types";
import {
  CONTINENTS,
  LANDMARKS,
  sampleWorldTile,
  TERRAIN,
  WORLD_BIOMES,
  WORLD_SEED,
} from "./worldmap";

// Shared route graph pieces (ADR-0524, living villages C4): the topology the
// atlas draws and the server prices must come from one code path, so the MST
// and the coast search live here. Nothing here knows a domain or a player.

export interface RoutePoint {
  x: number;
  y: number;
}

/** Minimum spanning tree (Prim) over points. Same edges in the same order every time. */
export function mst(pts: readonly RoutePoint[]): [number, number][] {
  if (pts.length < 2) return [];
  const inT = new Set([0]);
  const edges: [number, number][] = [];
  while (inT.size < pts.length) {
    let best = Number.POSITIVE_INFINITY;
    let bi = -1;
    let bj = -1;
    for (const i of inT)
      for (let j = 0; j < pts.length; j++)
        if (!inT.has(j)) {
          const d = Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y);
          if (d < best) {
            best = d;
            bi = i;
            bj = j;
          }
        }
    inT.add(bj);
    edges.push([bi, bj]);
  }
  return edges;
}

/** Land for route purposes: dry ground or beach, never open water. */
export function routeLandAt(x: number, y: number, seed: string = WORLD_SEED): boolean {
  const tile = sampleWorldTile(x, y, seed);
  return tile.terrain === TERRAIN.land || tile.terrain === TERRAIN.beach;
}

/**
 * Where a sea lane meets the coast of `from` on its way to `to`: walk from the
 * middle of the strait back towards our own centre, and the first land tile
 * wins. Falls back to the continent centre when the whole line is water.
 */
export function coastToward(
  from: BiomeId,
  to: BiomeId,
  isLand: (p: RoutePoint) => boolean = (p) => routeLandAt(p.x, p.y),
  step = 0.25,
): RoutePoint {
  const a = CONTINENTS[from];
  const b = CONTINENTS[to];
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const L = Math.hypot(dx, dy);
  for (let t = L / 2; t > 0; t -= step) {
    const p = { x: a.cx + (dx / L) * t, y: a.cy + (dy / L) * t };
    if (isLand(p)) return { x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 };
  }
  return { x: a.cx, y: a.cy };
}

export interface CaravanOptions {
  seed: string;
  nowMs: number;
  count?: number;
  /** Tiles a caravan covers in an hour. */
  speedTilesPerHour?: number;
}

export interface CaravanPoint {
  /** 0..1 along the polyline in the direction of travel. */
  t: number;
  x: number;
  y: number;
  forward: boolean;
}

export const CARAVAN_SPEED_TILES_PER_HOUR = 0.6;

/** Length of a polyline in tiles. */
export function polylineLength(pts: readonly RoutePoint[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i += 1) {
    total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  }
  return total;
}

/** The point `distance` tiles along a polyline, clamped to its ends. */
export function pointAlong(pts: readonly RoutePoint[], distance: number): RoutePoint {
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1 || distance <= 0) return { ...pts[0]! };
  let left = distance;
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const leg = Math.hypot(b.x - a.x, b.y - a.y);
    if (leg <= 0) continue;
    if (left <= leg) {
      const f = left / leg;
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    }
    left -= leg;
  }
  return { ...pts[pts.length - 1]! };
}

/**
 * Where the caravans on one route are at a moment: each one has a phase from
 * the seed and walks the polyline at a fixed pace from the clock alone, so
 * every viewer sees the same caravan in the same place and nothing is stored.
 */
export function caravanPositions(
  pts: readonly RoutePoint[],
  options: CaravanOptions,
): CaravanPoint[] {
  const length = polylineLength(pts);
  if (pts.length < 2 || length <= 0) return [];
  const count = Math.max(0, Math.trunc(options.count ?? 1));
  const speed = options.speedTilesPerHour ?? CARAVAN_SPEED_TILES_PER_HOUR;
  const hours = options.nowMs / 3_600_000;
  const out: CaravanPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const forward = i % 2 === 0;
    const phase = hashSeedString(`caravan:${options.seed}:${i}`) / 4294967296;
    const walked = phase * length + hours * speed;
    const wrapped = ((walked % length) + length) % length;
    const distance = forward ? wrapped : length - wrapped;
    const point = pointAlong(pts, distance);
    out.push({ t: distance / length, x: point.x, y: point.y, forward });
  }
  return out;
}

/** Continent pairs joined by a sea lane (the atlas and the trade graph share this list). */
export const SEA_LANE_PAIRS: readonly (readonly [BiomeId, BiomeId])[] = [
  ["swamp", "bazaar"],
  ["bazaar", "caverns"],
  ["reef", "jungle"],
  ["jungle", "highlands"],
  ["swamp", "reef"],
  ["bazaar", "jungle"],
  ["caverns", "highlands"],
];

// Trade route graph (ADR-0524, trade.md §3). The Worker, the village card and
// the atlas read this one topology: 24 hub cities (the LANDMARKS), 14 ports
// (two per sea lane), 32 road legs from each continent's own MST, 7 sea legs,
// and the named routes between every ordered pair of biomes. Node ids and
// route names never carry a domain (ADR-0043).

export type TradeNodeId = `hub:${string}` | `port:${BiomeId}:${BiomeId}`;

export interface TradeNode {
  id: TradeNodeId;
  kind: "hub" | "port";
  biome: BiomeId;
  /** Plain name: the landmark's fantasy name, or "<Biome> port to <Biome>". */
  name: string;
  x: number;
  y: number;
}

export interface TradeLeg {
  id: number;
  a: TradeNodeId;
  b: TradeNodeId;
  kind: "road" | "sea";
  /** Straight-line tiles times the road-winding factor (1.3). */
  lengthTiles: number;
  /** Map cells the corridor passes through, with a one-cell buffer. */
  cells: number[];
}

export interface TradeRoute {
  id: number;
  from: BiomeId;
  to: BiomeId;
  /** Leg ids from `from` to `to`, in travel order. */
  legs: number[];
  name: string;
  /** A biome's own home route over its road legs. */
  home: boolean;
}

export interface TradeGraph {
  v: 1;
  seed: string;
  nodes: TradeNode[];
  legs: TradeLeg[];
  routes: TradeRoute[];
}

export const TRADE_GRAPH_VERSION = 1;
export const TRADE_ROAD_WINDING = 1.3;

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** The corridor cells a straight segment passes over, plus a one-cell buffer. */
export function corridorCells(a: RoutePoint, b: RoutePoint): number[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.max(1, Math.ceil(length / 0.5));
  const cells = new Set<number>();
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    const cell = denCellAt(x, y);
    const col = cell % MAP_CELL_COLS;
    const row = Math.floor(cell / MAP_CELL_COLS);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nc = col + dx;
        const nr = row + dy;
        if (nc < 0 || nr < 0 || nc >= MAP_CELL_COLS || nr >= MAP_CELL_ROWS) continue;
        cells.add(nr * MAP_CELL_COLS + nc);
      }
    }
  }
  return [...cells].sort((x, y) => x - y);
}

function legLength(a: RoutePoint, b: RoutePoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y) * TRADE_ROAD_WINDING;
}

function biomeNodes(nodes: readonly TradeNode[], biome: BiomeId): TradeNode[] {
  return nodes.filter((node) => node.biome === biome);
}

/** Fewest legs, then shortest, then lowest leg ids: the path a route takes. */
function bestPath(
  nodes: readonly TradeNode[],
  legs: readonly TradeLeg[],
  fromBiome: BiomeId,
  toBiome: BiomeId,
): number[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const targets = new Set(biomeNodes(nodes, toBiome).map((node) => node.id));
  type Step = { legs: number[]; length: number; at: TradeNodeId };
  const better = (a: Step, b: Step | undefined): boolean => {
    if (!b) return true;
    if (a.legs.length !== b.legs.length) return a.legs.length < b.legs.length;
    if (Math.abs(a.length - b.length) > 1e-9) return a.length < b.length;
    for (let i = 0; i < a.legs.length; i += 1) {
      if (a.legs[i]! !== b.legs[i]!) return a.legs[i]! < b.legs[i]!;
    }
    return false;
  };
  const best = new Map<TradeNodeId, Step>();
  const queue: Step[] = [];
  for (const node of biomeNodes(nodes, fromBiome)) {
    const step: Step = { legs: [], length: 0, at: node.id };
    best.set(node.id, step);
    queue.push(step);
  }
  let answer: Step | null = null;
  while (queue.length > 0) {
    const step = queue.shift() as Step;
    const current = best.get(step.at);
    if (current !== step) continue;
    if (targets.has(step.at) && step.legs.length > 0) {
      if (better(step, answer ?? undefined)) answer = step;
      continue;
    }
    if (step.legs.length >= nodes.length) continue;
    for (const leg of legs) {
      const other = leg.a === step.at ? leg.b : leg.b === step.at ? leg.a : null;
      if (other === null || !byId.has(other)) continue;
      const next: Step = {
        legs: [...step.legs, leg.id],
        length: step.length + leg.lengthTiles,
        at: other,
      };
      if (better(next, best.get(other))) {
        best.set(other, next);
        queue.push(next);
      }
    }
  }
  return answer ? answer.legs : [];
}

/** A goods word for a biome: the name of the material its dens pay out. */
function routeWord(biome: BiomeId, pepper: string): string {
  const materialId = DEN_BIOME_MATERIAL[biome];
  const entry = MATERIALS.find((material) => material.id === materialId);
  const word = entry?.name ?? materialId;
  return hashSeedString(`trade-route:${pepper}:${biome}`) % 2 === 0 ? word : `Old ${word}`;
}

const graphCache = new Map<string, TradeGraph>();

/** The shared trade graph for a seed: build once, then reuse. */
export function tradeGraph(seed: string = WORLD_SEED): TradeGraph {
  const hit = graphCache.get(seed);
  if (hit) return hit;
  const nodes: TradeNode[] = [];
  for (const landmark of LANDMARKS) {
    nodes.push({
      id: `hub:${slug(landmark.name)}`,
      kind: "hub",
      biome: landmark.biome,
      name: landmark.name,
      x: landmark.x + 0.5,
      y: landmark.y + 0.5,
    });
  }
  for (const [a, b] of SEA_LANE_PAIRS) {
    const ha = coastToward(a, b);
    const hb = coastToward(b, a);
    nodes.push({
      id: `port:${a}:${b}`,
      kind: "port",
      biome: a,
      name: `${a[0]!.toUpperCase()}${a.slice(1)} port to ${b}`,
      x: ha.x,
      y: ha.y,
    });
    nodes.push({
      id: `port:${b}:${a}`,
      kind: "port",
      biome: b,
      name: `${b[0]!.toUpperCase()}${b.slice(1)} port to ${a}`,
      x: hb.x,
      y: hb.y,
    });
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const legs: TradeLeg[] = [];
  const roadLegsByBiome = new Map<BiomeId, number[]>();
  for (const biome of WORLD_BIOMES as BiomeId[]) {
    const group = biomeNodes(nodes, biome);
    const ids: number[] = [];
    for (const [i, j] of mst(group)) {
      const a = group[i]!;
      const b = group[j]!;
      const id = legs.length;
      legs.push({
        id,
        a: a.id,
        b: b.id,
        kind: "road",
        lengthTiles: legLength(a, b),
        cells: corridorCells(a, b),
      });
      ids.push(id);
    }
    roadLegsByBiome.set(biome, ids);
  }
  for (const [a, b] of SEA_LANE_PAIRS) {
    const from = byId.get(`port:${a}:${b}`) as TradeNode;
    const to = byId.get(`port:${b}:${a}`) as TradeNode;
    legs.push({
      id: legs.length,
      a: from.id,
      b: to.id,
      kind: "sea",
      lengthTiles: legLength(from, to),
      cells: corridorCells(from, to),
    });
  }
  const routes: TradeRoute[] = [];
  for (const from of WORLD_BIOMES as BiomeId[]) {
    for (const to of WORLD_BIOMES as BiomeId[]) {
      if (from === to) continue;
      const path = bestPath(nodes, legs, from, to);
      const sea = path.some((id) => legs[id]!.kind === "sea");
      const word = routeWord(from, `${from}:${to}`);
      routes.push({
        id: routes.length,
        from,
        to,
        legs: path,
        name: sea ? `the ${word} Way` : `${word} Road`,
        home: false,
      });
    }
  }
  for (const biome of WORLD_BIOMES as BiomeId[]) {
    const word = routeWord(biome, `home:${biome}`);
    routes.push({
      id: routes.length,
      from: biome,
      to: biome,
      legs: [...(roadLegsByBiome.get(biome) ?? [])],
      name: `the ${word} Home Road`,
      home: true,
    });
  }
  const graph: TradeGraph = { v: TRADE_GRAPH_VERSION, seed, nodes, legs, routes };
  graphCache.set(seed, graph);
  return graph;
}

/** The leg ids of every route, in route order: a fixed index array per seed. */
export function routeLegs(graph: TradeGraph = tradeGraph()): number[][] {
  return graph.routes.map((route) => [...route.legs]);
}
