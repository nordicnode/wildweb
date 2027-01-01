// Living villages: the VillageSpec generator (ADR-0526,
// docs/design/living-villages/villages.md §4.3). One pure, deterministic
// function turns a charter lookup (key, biome, tier, category, quarters, geo,
// world seed) into the plot the atlas worker paints and the server reads for
// services. All maths is integer tile maths on a small grid, so the Worker and
// the device always lay out the same village: the main street from the gate,
// side streets, lots in street order, the civic and signature buildings first,
// then dens, then homes. Nothing is stored per lot and nothing is random at
// runtime.

import { createRng, hashSeedString, type Rng } from "../rng";
import type { BiomeId } from "../types";
import {
  GATE_SIDES,
  type GateSide,
  type ServiceId,
  STAGE_VISIBLE_BP,
  VILLAGE_AGENT_CAPS,
  VILLAGE_DEN_LOTS,
  VILLAGE_GEN_VERSION,
  VILLAGE_PLOT,
  VILLAGE_SIGNATURE_SLOTS,
  VILLAGE_SIGNATURES,
  type VillageDistrict,
  type VillageInput,
  type VillageLot,
  type VillageRoad,
  type VillageSpec,
  type VillageWalls,
} from "./spec";
import type { VillageCategory, VillageTier } from "./tier";

const MAX_LOTS = 360;
const SIDE_STREET_STEP = 4;
const SIDE_STREET_BUDGET: Readonly<Record<VillageTier, number>> = { 0: 0, 1: 2, 2: 4, 3: 6, 4: 8 };

/** The village name: a biome-flavoured syllable pair from the key, never the domain. */
export const VILLAGE_NAME_PREFIX: Readonly<Record<BiomeId, readonly string[]>> = {
  swamp: ["Mire", "Fen", "Bog", "Marsh", "Sedge"],
  bazaar: ["Brass", "Lantern", "Dinar", "Souk", "Gilt"],
  caverns: ["Glim", "Deep", "Hollow", "Quartz", "Echo"],
  reef: ["Tide", "Pearl", "Coral", "Salt", "Shell"],
  jungle: ["Vine", "Canopy", "Fern", "Moss", "Hush"],
  highlands: ["Storm", "Crag", "Peak", "Pine", "Thistle"],
};

export const VILLAGE_NAME_SUFFIX = [
  "ford",
  "mere",
  "wick",
  "stead",
  "holm",
  "gate",
  "bury",
  "field",
  "reach",
  "hollow",
  "fen",
  "dale",
] as const;

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function tierOf(value: unknown): VillageTier {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
  return clamp(n, 0, 4) as VillageTier;
}

function stageOf(value: unknown): 0 | 1 | 2 | 3 {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
  return clamp(n, 0, 3) as 0 | 1 | 2 | 3;
}

function hex8(value: number): string {
  return (value >>> 0).toString(16).padStart(8, "0");
}

/** Stable 16-hex-char content hash of a spec (two mixed 32-bit passes). */
export function villageSig(body: unknown): string {
  const text = JSON.stringify(body);
  const a = hashSeedString(`village-sig-a:${text}`);
  const b = hashSeedString(`village-sig-b:${text}`);
  return `${hex8(a)}${hex8(b)}`;
}

/** The village's plain-words name from the biome and the key seed. */
export function villageName(biome: BiomeId, key: string, worldSeed: string): string {
  const prefix = VILLAGE_NAME_PREFIX[biome] ?? VILLAGE_NAME_PREFIX.swamp;
  const rng = createRng(`village-name:v1:${key}:${worldSeed}`);
  const head = prefix[rng.nextInt(0, prefix.length)] as string;
  const tail = VILLAGE_NAME_SUFFIX[rng.nextInt(0, VILLAGE_NAME_SUFFIX.length)] as string;
  return `${head}${tail}`;
}

interface Point {
  x: number;
  y: number;
}

function tileIndex(w: number, x: number, y: number): number {
  return y * w + x;
}

function inPlot(w: number, h: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < w && y < h;
}

function markStreet(streets: Uint8Array, w: number, h: number, x: number, y: number, width: 1 | 2) {
  for (let dy = 0; dy < width; dy++) {
    for (let dx = 0; dx < width; dx++) {
      const px = x + dx;
      const py = y + dy;
      if (inPlot(w, h, px, py)) {
        streets[tileIndex(w, px, py)] = 1;
      }
    }
  }
}

function markLine(
  streets: Uint8Array,
  w: number,
  h: number,
  from: Point,
  to: Point,
  width: 1 | 2,
): void {
  if (from.x === to.x) {
    const y0 = Math.min(from.y, to.y);
    const y1 = Math.max(from.y, to.y);
    for (let y = y0; y <= y1; y++) {
      markStreet(streets, w, h, from.x, y, width);
    }
    return;
  }
  const x0 = Math.min(from.x, to.x);
  const x1 = Math.max(from.x, to.x);
  for (let x = x0; x <= x1; x++) {
    markStreet(streets, w, h, x, from.y, width);
  }
}

function gateTile(side: GateSide, w: number, h: number, rng: Rng): Point {
  const offset = rng.nextInt(-2, 3);
  if (side === "n" || side === "s") {
    return { x: clamp((w >> 1) + offset, 2, w - 3), y: side === "n" ? 0 : h - 1 };
  }
  return { x: side === "w" ? 0 : w - 1, y: clamp((h >> 1) + offset, 2, h - 3) };
}

const FACING_ORDER: readonly GateSide[] = GATE_SIDES;

interface RawLot {
  x: number;
  y: number;
  w: number;
  h: number;
  facing: GateSide;
  district: number;
  use: VillageLot["use"];
  feature?: VillageLot["feature"];
  sig?: string;
  level?: 0 | 1 | 2;
}

function streetFacing(
  streets: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  lw: number,
  lh: number,
): GateSide | null {
  for (const side of FACING_ORDER) {
    if (side === "n") {
      for (let i = 0; i < lw; i++) {
        if (inPlot(w, h, x + i, y - 1) && streets[tileIndex(w, x + i, y - 1)] === 1) return "n";
      }
    } else if (side === "s") {
      for (let i = 0; i < lw; i++) {
        if (inPlot(w, h, x + i, y + lh) && streets[tileIndex(w, x + i, y + lh)] === 1) return "s";
      }
    } else if (side === "w") {
      for (let i = 0; i < lh; i++) {
        if (inPlot(w, h, x - 1, y + i) && streets[tileIndex(w, x - 1, y + i)] === 1) return "w";
      }
    } else {
      for (let i = 0; i < lh; i++) {
        if (inPlot(w, h, x + lw, y + i) && streets[tileIndex(w, x + lw, y + i)] === 1) return "e";
      }
    }
  }
  return null;
}

function rectFree(
  streets: Uint8Array,
  used: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  lw: number,
  lh: number,
  margin: number,
): boolean {
  if (x < margin || y < margin || x + lw > w - margin || y + lh > h - margin) {
    return false;
  }
  for (let dy = 0; dy < lh; dy++) {
    for (let dx = 0; dx < lw; dx++) {
      const idx = tileIndex(w, x + dx, y + dy);
      if (streets[idx] === 1 || used[idx] === 1) {
        return false;
      }
    }
  }
  return true;
}

function distanceSq(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

function hamletSpec(input: VillageInput): VillageSpec {
  const name = villageName(input.biome, input.key, input.worldSeed);
  const plot = { w: 0, h: 0 };
  const roads: VillageRoad[] = [];
  const districts: VillageDistrict[] = [];
  const lots: VillageLot[] = [];
  const denLots: number[] = [];
  const services: ServiceId[] = [];
  const agents = { close: VILLAGE_AGENT_CAPS[0]?.[0] ?? 3, plot: 0 };
  const sig = villageSig({
    v: VILLAGE_GEN_VERSION,
    name,
    tier: 0,
    plot,
    roads,
    districts,
    lots,
    denLots,
    services,
    agents,
    biome: input.biome,
    category: input.category,
  });
  return {
    v: VILLAGE_GEN_VERSION,
    sig,
    name,
    tier: 0,
    plot,
    roads,
    districts,
    lots,
    denLots,
    services,
    agents,
  };
}

/**
 * The plot of one village: roads, districts, lots in growth order, walls and
 * services. Deterministic for (key, biome, tier, category, quarters, geo,
 * worldSeed, stage); a hamlet (tier 0) has no plot at all.
 */
export function villageSpec(input: VillageInput): VillageSpec {
  const tier = tierOf(input.tier);
  if (tier === 0) {
    return hamletSpec(input);
  }
  const stage = stageOf(input.stage);
  const plot = VILLAGE_PLOT[tier as 1 | 2 | 3 | 4];
  const w = plot.w;
  const h = plot.h;
  const rng = createRng(`village:v1:${input.key}:${input.worldSeed}`);
  const streets = new Uint8Array(w * h);
  const used = new Uint8Array(w * h);
  const cx = w >> 1;
  const cy = h >> 1;
  const margin = tier >= 2 ? 1 : 0;
  const side = input.geo.gateSide;
  const gate = gateTile(side, w, h, rng);

  // 1. Main street: the gate to the plaza at the centre, with one right-angle elbow.
  const mainWidth: 1 | 2 = tier >= 2 ? 2 : 1;
  const roads: VillageRoad[] = [];
  const elbow: Point = side === "n" || side === "s" ? { x: gate.x, y: cy } : { x: cx, y: gate.y };
  markLine(streets, w, h, gate, elbow, mainWidth);
  markLine(streets, w, h, elbow, { x: cx, y: cy }, mainWidth);
  roads.push({
    pts: [
      [gate.x, gate.y],
      [elbow.x, elbow.y],
    ],
    width: mainWidth,
  });
  roads.push({
    pts: [
      [elbow.x, elbow.y],
      [cx, cy],
    ],
    width: mainWidth,
  });

  // 2. Side streets: perpendicular branches every few tiles, clipped inside the walls.
  const budget = SIDE_STREET_BUDGET[tier];
  const branches: VillageRoad[] = [];
  const lo = margin;
  const hiX = w - 1 - margin;
  const hiY = h - 1 - margin;
  const tried = new Set<string>();
  const addBranch = (from: Point, to: Point) => {
    const key = `${from.x},${from.y}->${to.x},${to.y}`;
    if (tried.has(key) || branches.length >= budget) return;
    tried.add(key);
    markLine(streets, w, h, from, to, 1);
    branches.push({
      pts: [
        [from.x, from.y],
        [to.x, to.y],
      ],
      width: 1,
    });
  };
  const verticalSegment = side === "n" || side === "s";
  if (verticalSegment) {
    const y0 = Math.min(gate.y, cy);
    const y1 = Math.max(gate.y, cy);
    for (let y = y0 + 2; y < y1 - 1; y += SIDE_STREET_STEP) {
      addBranch({ x: lo, y }, { x: hiX, y });
    }
  } else {
    const x0 = Math.min(gate.x, cx);
    const x1 = Math.max(gate.x, cx);
    for (let x = x0 + 2; x < x1 - 1; x += SIDE_STREET_STEP) {
      addBranch({ x, y: lo }, { x, y: hiY });
    }
  }
  // Branches off the elbow-to-centre leg, so every village has at least two streets.
  if (verticalSegment) {
    for (let x = lo + 2; x < hiX - 1; x += SIDE_STREET_STEP * 2) {
      addBranch({ x, y: lo }, { x, y: hiY });
    }
  } else {
    for (let y = lo + 2; y < hiY - 1; y += SIDE_STREET_STEP * 2) {
      addBranch({ x: lo, y }, { x: hiX, y });
    }
  }
  for (const branch of branches) {
    roads.push(branch);
  }

  // 3. lot anchors
  const signatureAnchor: Point =
    branches.length > 0
      ? {
          x: (branches[0]?.pts[1]?.[0] ?? cx + 1) | 0,
          y: (branches[0]?.pts[1]?.[1] ?? cy + 1) | 0,
        }
      : { x: margin, y: margin };
  const shoreAnchor: Point | null = input.geo.shoreSide
    ? shorePoint(input.geo.shoreSide, w, h, margin)
    : null;

  const districts: VillageDistrict[] = [];
  const anchors: Point[] = [];
  districts.push({ id: 0, kind: "core", seed: [cx, cy] });
  anchors.push({ x: cx, y: cy });
  if (tier >= 2) {
    const mx = clamp(cx + rng.nextInt(-2, 3), margin + 1, w - 2 - margin);
    const my = clamp(cy + rng.nextInt(-2, 3), margin + 1, h - 2 - margin);
    districts.push({ id: districts.length, kind: "market", seed: [mx, my] });
    anchors.push({ x: mx, y: my });
  }
  districts.push({
    id: districts.length,
    kind: "signature",
    seed: [signatureAnchor.x, signatureAnchor.y],
  });
  anchors.push(signatureAnchor);
  if (shoreAnchor) {
    districts.push({
      id: districts.length,
      kind: "docks",
      seed: [shoreAnchor.x, shoreAnchor.y],
    });
    anchors.push(shoreAnchor);
  }
  for (const quarter of input.quarters.slice(0, 3)) {
    const qx = rng.nextInt(margin + 1, w - 1 - margin);
    const qy = rng.nextInt(margin + 1, h - 1 - margin);
    districts.push({
      id: districts.length,
      kind: "quarter",
      quarterKey: quarter.key,
      seed: [qx, qy],
    });
    anchors.push({ x: qx, y: qy });
  }
  const residential: VillageDistrict = {
    id: districts.length,
    kind: "residential",
    seed: [w - 1 - margin, h - 1 - margin],
  };
  districts.push(residential);
  const residentialId = residential.id;
  anchors.push({ x: w - 1 - margin, y: h - 1 - margin });

  const districtOf = (lx: number, ly: number): number => {
    let best = residentialId;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < districts.length; i++) {
      const anchor = anchors[i];
      if (!anchor) continue;
      const d = distanceSq(lx, ly, anchor.x, anchor.y);
      if (d < bestDist) {
        bestDist = d;
        best = districts[i]?.id ?? residentialId;
      }
    }
    return best;
  };

  // 4. Lots: strip subdivision along the street frontage, largest first.
  const raw: RawLot[] = [];
  const SIZES: readonly [number, number][] = [
    [3, 3],
    [3, 2],
    [2, 3],
    [2, 2],
  ];
  for (let y = margin; y < h - margin; y++) {
    for (let x = margin; x < w - margin; x++) {
      if (raw.length >= MAX_LOTS) break;
      const idx = tileIndex(w, x, y);
      if (streets[idx] === 1 || used[idx] === 1) continue;
      for (const [lw, lh] of SIZES) {
        if (!rectFree(streets, used, w, h, x, y, lw, lh, margin)) continue;
        const facing = streetFacing(streets, w, h, x, y, lw, lh);
        if (!facing) continue;
        for (let dy = 0; dy < lh; dy++) {
          for (let dx = 0; dx < lw; dx++) {
            used[tileIndex(w, x + dx, y + dy)] = 1;
          }
        }
        const midX = x + Math.floor(lw / 2);
        const midY = y + Math.floor(lh / 2);
        raw.push({
          x,
          y,
          w: lw,
          h: lh,
          facing,
          district: districtOf(midX, midY),
          use: "home",
        });
        break;
      }
    }
  }

  // 5. Features: civic first (nearest the centre), then signatures, docks and the road stop.
  const byCentre = [...raw].sort(
    (a, b) =>
      distanceSq(a.x + a.w / 2, a.y + a.h / 2, cx, cy) -
        distanceSq(b.x + b.w / 2, b.y + b.h / 2, cx, cy) ||
      a.y - b.y ||
      a.x - b.x,
  );
  const civic: { feature: NonNullable<VillageLot["feature"]> }[] = [
    { feature: "well" },
    { feature: "tavern" },
    { feature: "notice" },
  ];
  if (tier >= 2) {
    civic.push({ feature: "market" }, { feature: "shrine" });
  }
  if (tier >= 3) {
    civic.push({ feature: "plaza" }, { feature: "guildhall" }, { feature: "barracks" });
  }
  if (tier >= 4) {
    civic.push({ feature: "citadel" });
  }
  const taken = new Set<RawLot>();
  for (const spec of civic) {
    const lot = byCentre.find((candidate) => !taken.has(candidate));
    if (!lot) break;
    taken.add(lot);
    lot.use = "feature";
    lot.feature = spec.feature;
  }
  const chain = VILLAGE_SIGNATURES[input.category as VillageCategory] ?? VILLAGE_SIGNATURES.none;
  const signatureCount = VILLAGE_SIGNATURE_SLOTS[tier];
  const bySignature = [...raw]
    .filter((lot) => !taken.has(lot))
    .sort(
      (a, b) =>
        distanceSq(a.x + a.w / 2, a.y + a.h / 2, signatureAnchor.x, signatureAnchor.y) -
          distanceSq(b.x + b.w / 2, b.y + b.h / 2, signatureAnchor.x, signatureAnchor.y) ||
        a.y - b.y ||
        a.x - b.x,
    );
  for (let slot = 0; slot < signatureCount; slot++) {
    const lot = bySignature[slot];
    if (!lot) break;
    taken.add(lot);
    lot.use = "feature";
    lot.feature = "signature";
    lot.sig = chain[Math.min(slot, chain.length - 1)] ?? "shrine-grove";
    lot.level = slot === 0 ? 0 : slot === 1 ? 1 : 2;
  }
  if (shoreAnchor) {
    const lot = [...raw]
      .filter((candidate) => !taken.has(candidate))
      .sort(
        (a, b) =>
          distanceSq(a.x + a.w / 2, a.y + a.h / 2, shoreAnchor.x, shoreAnchor.y) -
            distanceSq(b.x + b.w / 2, b.y + b.h / 2, shoreAnchor.x, shoreAnchor.y) ||
          a.y - b.y ||
          a.x - b.x,
      )[0];
    if (lot) {
      taken.add(lot);
      lot.use = "feature";
      lot.feature = "docks";
    }
  }
  if (input.geo.onRoad && tier >= 2) {
    const lot = [...raw]
      .filter((candidate) => !taken.has(candidate))
      .sort(
        (a, b) =>
          distanceSq(a.x + a.w / 2, a.y + a.h / 2, gate.x, gate.y) -
            distanceSq(b.x + b.w / 2, b.y + b.h / 2, gate.x, gate.y) ||
          a.y - b.y ||
          a.x - b.x,
      )[0];
    if (lot) {
      taken.add(lot);
      lot.use = "feature";
      lot.feature = "caravanserai";
    }
  }

  // 6. Dens in street order, then every remaining lot is a home.
  const denTarget = VILLAGE_DEN_LOTS[tier];
  const free = raw
    .filter((lot) => !taken.has(lot))
    .sort((a, b) => a.y - b.y || a.x - b.x || a.w - b.w || a.h - b.h);
  for (const lot of free.slice(0, denTarget)) {
    lot.use = "den";
    taken.add(lot);
  }
  for (const lot of raw) {
    if (lot.use === "home") {
      lot.use = "home";
    }
  }

  // 7. Walls (town and up): a ring one tile outside the built lots, towers at the
  //    corners and every eight tiles, gates where the main street crosses.
  let walls: VillageWalls | undefined;
  if (tier >= 2) {
    const x0 = 1;
    const y0 = 1;
    const x1 = w - 2;
    const y1 = h - 2;
    const pts: [number, number][] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ];
    const towers: [number, number][] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    for (let x = x0 + 8; x <= x1 - 2; x += 8) {
      towers.push([x, y0], [x, y1]);
    }
    for (let y = y0 + 8; y <= y1 - 2; y += 8) {
      towers.push([x0, y], [x1, y]);
    }
    const gates: [number, number][] = [];
    if (side === "n") gates.push([gate.x, y0]);
    else if (side === "s") gates.push([gate.x, y1]);
    else if (side === "w") gates.push([x0, gate.y]);
    else gates.push([x1, gate.y]);
    walls = { kind: tier === 2 ? "palisade" : "wall", pts, gates, towers };
  }

  // 8. Growth order: civic, signatures, other features, dens, then homes by distance.
  const rank = (lot: RawLot): number => {
    if (lot.use === "feature") {
      return lot.feature === "signature" ? 1 : 0;
    }
    if (lot.use === "den") return 2;
    if (lot.use === "home") return 3;
    return 4;
  };
  const ordered = [...raw].sort((a, b) => {
    const dr = rank(a) - rank(b);
    if (dr !== 0) return dr;
    if (a.use === "feature" && b.use === "feature" && a.feature !== b.feature) {
      const order = FEATURE_ORDER[a.feature ?? "well"] ?? 99;
      const other = FEATURE_ORDER[b.feature ?? "well"] ?? 99;
      if (order !== other) return order - other;
    }
    return (
      distanceSq(a.x + a.w / 2, a.y + a.h / 2, cx, cy) -
        distanceSq(b.x + b.w / 2, b.y + b.h / 2, cx, cy) ||
      a.y - b.y ||
      a.x - b.x
    );
  });

  const lots: VillageLot[] = ordered.map((lot, index) => {
    const out: VillageLot = {
      id: index,
      x: lot.x,
      y: lot.y,
      w: lot.w,
      h: lot.h,
      district: lot.district,
      use: lot.use,
      facing: lot.facing,
      order: index,
    };
    if (lot.feature !== undefined) out.feature = lot.feature;
    if (lot.sig !== undefined) out.sig = lot.sig;
    if (lot.level !== undefined) out.level = lot.level;
    return out;
  });
  const denLots = lots.filter((lot) => lot.use === "den").map((lot) => lot.id);
  const services = servicesOf(lots, walls, input.category);
  const caps = VILLAGE_AGENT_CAPS[tier] ?? VILLAGE_AGENT_CAPS[1];
  const name = villageName(input.biome, input.key, input.worldSeed);
  const plotBox = { w, h };
  const agents = { close: caps?.[0] ?? 6, plot: caps?.[1] ?? 24 };
  const sig = villageSig({
    v: VILLAGE_GEN_VERSION,
    name,
    tier,
    plot: plotBox,
    roads,
    districts,
    ...(walls ? { walls } : {}),
    lots,
    denLots,
    services,
    agents,
    biome: input.biome,
    category: input.category,
  });
  const spec: VillageSpec = {
    v: VILLAGE_GEN_VERSION,
    sig,
    name,
    tier,
    plot: plotBox,
    roads,
    districts,
    ...(walls ? { walls } : {}),
    lots,
    denLots,
    services,
    agents,
  };
  return spec;
}

const FEATURE_ORDER: Readonly<Record<string, number>> = {
  well: 0,
  plaza: 1,
  market: 2,
  tavern: 3,
  notice: 4,
  shrine: 5,
  guildhall: 6,
  barracks: 7,
  citadel: 8,
  signature: 9,
  docks: 10,
  caravanserai: 11,
  home: 12,
};

function shorePoint(side: GateSide, w: number, h: number, margin: number): Point {
  if (side === "n") return { x: w >> 1, y: margin };
  if (side === "s") return { x: w >> 1, y: h - 1 - margin };
  if (side === "w") return { x: margin, y: h >> 1 };
  return { x: w - 1 - margin, y: h >> 1 };
}

const FESTIVAL_CATEGORIES: readonly VillageCategory[] = ["video", "music", "gaming", "sports"];

function servicesOf(
  lots: readonly VillageLot[],
  walls: VillageWalls | undefined,
  category: VillageCategory,
): ServiceId[] {
  const out: ServiceId[] = [];
  const has = (feature: NonNullable<VillageLot["feature"]>) =>
    lots.some((lot) => lot.use === "feature" && lot.feature === feature);
  if (has("tavern")) out.push("tavern");
  if (has("market")) out.push("market");
  if (walls) out.push("walls");
  if (has("shrine")) out.push("shrine");
  if (lots.some((lot) => lot.sig !== undefined && lot.sig.includes("library"))) {
    out.push("library");
  }
  if (has("guildhall")) out.push("guild");
  if (lots.some((lot) => lot.feature === "signature") && FESTIVAL_CATEGORIES.includes(category)) {
    out.push("festival");
  }
  if (has("docks") || has("caravanserai")) out.push("trade");
  return out;
}

/** The lots standing at a prosperity stage: a prefix of the growth order. */
export function visibleLots(spec: VillageSpec, stage: number): VillageLot[] {
  if (spec.lots.length === 0) {
    return [];
  }
  const bp = STAGE_VISIBLE_BP[stageOf(stage)] ?? 10_000;
  const count = Math.min(
    spec.lots.length,
    Math.max(1, Math.round((spec.lots.length * bp) / 10_000)),
  );
  return spec.lots.slice(0, count);
}
