// Messages between the Hub page and the atlas workers (ADR-0044).
import type { BiomeId, TribeId } from "@wildweb/shared";
import type { DenFoot } from "./close/ground";
import type { InfluenceGrid } from "./datasource";
import type { AtlasFeatures } from "./features";
import type { VillageWalkLayout, WalkGraph, WalkLair } from "./folk/walkgraph";
import type { LairTier } from "./lairs/kit";
import type { Lod } from "./lod";
import type { FogField, Layer } from "./paint";

export type ToWorker =
  | { type: "init"; seed: string; features: AtlasFeatures | null }
  | { type: "territory"; grid: InfluenceGrid; version: number }
  | { type: "fog"; field: FogField; version: number }
  | {
      type: "paint";
      id: number;
      layer: Layer;
      lod: Lod;
      cx: number;
      cy: number;
      blob: boolean;
      /** Close terrain: the den lairs the page draws here, whose ground is cleared. */
      dens?: DenFoot[] | undefined;
    }
  | {
      type: "walkgraph";
      id: number;
      cell: number;
      dens: WalkLair[];
      /** C5 village layout for the cell, when the page has one. */
      layout?: VillageWalkLayout | undefined;
    }
  | {
      type: "lair";
      id: number;
      key: string;
      biome: BiomeId;
      tier: LairTier;
      tribe: TribeId | null;
      landmark: boolean;
      /** An unheld site the player visited: drawn as its unclaimed lair (ADR-0077). */
      unclaimed?: boolean;
    };

export type FromWorker =
  | { type: "features"; features: AtlasFeatures; ms: number }
  | {
      type: "image";
      id: number;
      /** Null when the layer is empty there (nothing to upload). */
      bitmap: ImageBitmap | null;
      pixels: Uint8ClampedArray | null;
      /** PNG of the chunk, for the on-device cache (seed-only layers). */
      blob?: Blob | null;
      w: number;
      h: number;
      ms: number;
      anchorX?: number;
      anchorY?: number;
      body?: { x0: number; y0: number; x1: number; y1: number };
      door?: { x: number; y: number };
    }
  | { type: "walkgraph"; id: number; graph: WalkGraph; ms: number }
  | { type: "error"; id: number; message: string };
