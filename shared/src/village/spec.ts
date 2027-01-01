// Living villages: the VillageSpec a plot is drawn from (ADR-0524,
// docs/design/living-villages/villages.md §4). A spec is one pure, deterministic
// description of a village plot: streets, districts, lots with a growth order,
// walls and the services the lots unlock. Nothing here is random at runtime and
// nothing here draws: the atlas worker paints a spec, the server reads it to
// check a service, and the tests pin its vectors.

import type { BiomeId } from "../types";
import type { VillageCategory, VillageTier } from "./tier";

export const VILLAGE_GEN_VERSION = 1;

export type GateSide = "n" | "e" | "s" | "w";
export const GATE_SIDES: readonly GateSide[] = ["n", "e", "s", "w"];

/** Where a village's geography lets it build: its gate, its shore and its roads. */
export interface VillageGeo {
  gateSide: GateSide;
  shoreSide?: GateSide | undefined;
  river?: boolean | undefined;
  onRoad: boolean;
}

export interface VillageQuarter {
  key: string;
  category: VillageCategory;
}

export interface VillageInput {
  /** Den key: a chartered domain, a `wilds:` key or a cell fallback. Never stored in the spec. */
  key: string;
  biome: BiomeId;
  tier: VillageTier;
  category: VillageCategory;
  /** Prosperity stage 0..3; the layout is the max stage and the stage reveals a prefix. */
  stage: 0 | 1 | 2 | 3;
  /** Other chartered sites sharing the cell, in rank order, at most three. */
  quarters: readonly VillageQuarter[];
  geo: VillageGeo;
  worldSeed: string;
}

export type VillageFeatureKind =
  | "well"
  | "home"
  | "tavern"
  | "notice"
  | "market"
  | "stalls"
  | "shrine"
  | "guildhall"
  | "plaza"
  | "barracks"
  | "citadel"
  | "docks"
  | "caravanserai"
  | "signature";

export type LotUse = "feature" | "home" | "den" | "yard";

export interface VillageLot {
  /** Stable within the spec: the lot's index in `lots`. */
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  district: number;
  use: LotUse;
  feature?: VillageFeatureKind;
  /** Signature chain step, e.g. `printing-house` (a description, never a company). */
  sig?: string;
  level?: 0 | 1 | 2;
  /** Door side: the street the lot faces. */
  facing: GateSide;
  /** Growth order: the lot is built when `order < visibleCount(stage)`. */
  order: number;
}

export type DistrictKind = "core" | "market" | "signature" | "residential" | "docks" | "quarter";

export interface VillageDistrict {
  id: number;
  kind: DistrictKind;
  quarterKey?: string;
  seed: [number, number];
}

export interface VillageRoad {
  pts: [number, number][];
  width: 1 | 2;
}

export interface VillageWalls {
  kind: "palisade" | "wall";
  /** Closed rectangle, clockwise from the north-west corner. */
  pts: [number, number][];
  gates: [number, number][];
  towers: [number, number][];
}

export type ServiceId =
  "tavern" | "market" | "walls" | "shrine" | "library" | "guild" | "festival" | "trade";

export interface VillageSpec {
  v: typeof VILLAGE_GEN_VERSION;
  /** Cache key: the content hash of the spec. */
  sig: string;
  name: string;
  tier: VillageTier;
  plot: { w: number; h: number };
  roads: VillageRoad[];
  districts: VillageDistrict[];
  walls?: VillageWalls;
  /** Every lot at the max stage, sorted by growth order. */
  lots: VillageLot[];
  /** Lot ids that ward pages may use as den lots, in street order. */
  denLots: number[];
  services: ServiceId[];
  /** Draw caps handed to the walker slice. */
  agents: { close: number; plot: number };
}

/** Share of the lots standing at each prosperity stage (villages.md §4.2). */
export const STAGE_VISIBLE_BP = [5_500, 7_000, 8_500, 10_000] as const;

/** Plot size in tiles by tier; a hamlet has no plot (its lair card only). */
export const VILLAGE_PLOT: Readonly<Record<1 | 2 | 3 | 4, { w: number; h: number }>> = {
  1: { w: 12, h: 8 },
  2: { w: 16, h: 12 },
  3: { w: 24, h: 16 },
  4: { w: 24, h: 16 },
};

/** Draw caps by tier: `[close, plot]` for hamlet, village, town, city, capital. */
export const VILLAGE_AGENT_CAPS: readonly (readonly [number, number])[] = [
  [3, 0],
  [6, 24],
  [12, 48],
  [20, 80],
  [32, 120],
];

/** Signature buildings by category and tier (villages.md §3.3): village, town, city and up. */
export const VILLAGE_SIGNATURES: Readonly<
  Record<VillageCategory, readonly [string, string, string]>
> = {
  news: ["crier-post", "printing-house", "gazette-tower"],
  weather: ["weathervane", "observatory", "sky-gallery"],
  shopping: ["stalls", "bazaar", "grand-bazaar"],
  auctions: ["stalls", "bazaar", "hagglers-ring"],
  travel: ["stables", "caravanserai", "waystation"],
  realestate: ["land-office", "surveyors-lodge", "guild-exchange"],
  vehicles: ["stables", "caravanserai", "waystation"],
  jobs: ["hiring-board", "surveyors-lodge", "guild-exchange"],
  tech: ["tinkers-shed", "workshop", "foundry"],
  dev: ["tinkers-shed", "workshop", "foundry"],
  ai: ["tinkers-shed", "workshop", "automaton-works"],
  security: ["watch-post", "keep", "vault-warehouse"],
  files: ["watch-post", "keep", "vault-warehouse"],
  social: ["moot-green", "moot-hall", "thousand-burrows"],
  forum: ["moot-green", "moot-hall", "thousand-burrows"],
  chat: ["moot-green", "pigeon-loft", "thousand-burrows"],
  blog: ["moot-green", "moot-hall", "thousand-burrows"],
  photo: ["moot-green", "moot-hall", "gallery"],
  video: ["puppet-stage", "playhouse", "grand-theatre"],
  music: ["puppet-stage", "bandstand", "drum-hall"],
  gaming: ["games-pit", "arena", "colosseum"],
  sports: ["games-pit", "arena", "colosseum"],
  reference: ["schoolhouse", "library", "great-library"],
  education: ["schoolhouse", "library", "great-library"],
  science: ["schoolhouse", "observatory", "great-library"],
  none: ["shrine-grove", "shrine-grove", "shrine-grove"],
};

/** How many signature buildings each tier holds. */
export const VILLAGE_SIGNATURE_SLOTS: Readonly<Record<VillageTier, number>> = {
  0: 0,
  1: 1,
  2: 2,
  3: 3,
  4: 4,
};

/** How many den lots a village plot offers to ward pages. */
export const VILLAGE_DEN_LOTS: Readonly<Record<VillageTier, number>> = {
  0: 0,
  1: 6,
  2: 12,
  3: 24,
  4: 30,
};

/** The plain-words tier name of a plot, for card copy. */
export const VILLAGE_PLOT_LINE = "the village plot" as const;
