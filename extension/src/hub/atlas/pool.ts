// Main-thread side of the atlas workers (ADR-0044): a small pool with a
// request queue. Requests carry a `wanted` check so work for chunks that
// scrolled away is skipped before it reaches a worker.
import type { BiomeId, TribeId } from "@wildweb/shared";
import type { DenFoot } from "./close/ground";
import type { InfluenceGrid } from "./datasource";
import type { AtlasFeatures } from "./features";
import type { VillageWalkLayout, WalkGraph, WalkLair } from "./folk/walkgraph";
import type { LairTier } from "./lairs/kit";
import type { Lod } from "./lod";
import type { FogField, Layer } from "./paint";
import type { FromWorker, ToWorker } from "./protocol";

export interface ImageResult {
  bitmap: ImageBitmap | null;
  pixels: Uint8ClampedArray | null;
  blob?: Blob | null;
  w: number;
  h: number;
  ms: number;
  anchorX?: number;
  anchorY?: number;
  body?: { x0: number; y0: number; x1: number; y1: number };
  door?: { x: number; y: number };
}

export type PoolResult = ImageResult | WalkGraph | null;

type Job = {
  id: number;
  msg: ToWorker & { id: number };
  wanted: () => boolean;
  resolve: (r: PoolResult) => void;
  reject: (e: Error) => void;
};

export interface PaintStats {
  painted: number;
  totalMs: number;
  maxMs: number;
}

export class AtlasPool {
  private readonly workers: Worker[] = [];
  private readonly busy: (Job | null)[] = [];
  private queue: Job[] = [];
  private nextId = 1;
  readonly stats: PaintStats = { painted: 0, totalMs: 0, maxMs: 0 };

  constructor(
    private readonly create: () => Worker,
    private readonly size: number,
  ) {}

  /** Starts the workers; the first builds the seed's features, the rest receive them. */
  async init(
    seed: string,
    cached: AtlasFeatures | null = null,
  ): Promise<{ features: AtlasFeatures; ms: number }> {
    if (cached) {
      for (let i = 0; i < this.size; i++) {
        const w = this.create();
        const index = this.workers.length;
        w.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(index, e.data);
        w.postMessage({ type: "init", seed, features: cached } satisfies ToWorker);
        this.workers.push(w);
        this.busy.push(null);
      }
      return { features: cached, ms: 0 };
    }
    const first = this.create();
    this.workers.push(first);
    this.busy.push(null);
    const features = await new Promise<{ features: AtlasFeatures; ms: number }>(
      (resolve, reject) => {
        first.onmessage = (e: MessageEvent<FromWorker>) => {
          if (e.data.type === "features") resolve({ features: e.data.features, ms: e.data.ms });
          else if (e.data.type === "error") reject(new Error(e.data.message));
        };
        first.onerror = (e) => reject(new Error(e.message || "atlas worker failed"));
        first.postMessage({ type: "init", seed, features: null } satisfies ToWorker);
      },
    );
    first.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(0, e.data);
    for (let i = 1; i < this.size; i++) {
      const w = this.create();
      const index = this.workers.length;
      w.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(index, e.data);
      w.postMessage({ type: "init", seed, features: features.features } satisfies ToWorker);
      this.workers.push(w);
      this.busy.push(null);
    }
    return features;
  }

  broadcast(msg: ToWorker): void {
    for (const w of this.workers) w.postMessage(msg);
  }

  setTerritory(grid: InfluenceGrid, version: number): void {
    this.broadcast({ type: "territory", grid, version });
  }

  setFog(field: FogField, version: number): void {
    this.broadcast({ type: "fog", field, version });
  }

  paint(
    layer: Layer,
    lod: Lod,
    cx: number,
    cy: number,
    wanted: () => boolean,
    blob = false,
    dens?: DenFoot[] | undefined,
  ): Promise<ImageResult | null> {
    return this.enqueue(
      { type: "paint", id: 0, layer, lod, cx, cy, blob, dens },
      wanted,
    ) as Promise<ImageResult | null>;
  }

  lair(
    key: string,
    biome: BiomeId,
    tier: LairTier,
    tribe: TribeId | null,
    landmark: boolean,
    wanted: () => boolean,
    unclaimed = false,
  ): Promise<ImageResult | null> {
    return this.enqueue(
      { type: "lair", id: 0, key, biome, tier, tribe, landmark, unclaimed },
      wanted,
      true,
    ) as Promise<ImageResult | null>;
  }

  /** The Close walk graph of one settlement cell (built in the worker, never on the page). */
  walkgraph(
    cell: number,
    dens: WalkLair[],
    wanted: () => boolean,
    layout?: VillageWalkLayout,
  ): Promise<WalkGraph | null> {
    return this.enqueue(
      { type: "walkgraph", id: 0, cell, dens, layout },
      wanted,
    ) as Promise<WalkGraph | null>;
  }

  queued(): number {
    return this.queue.length + this.busy.filter(Boolean).length;
  }

  /** Drops queued jobs nobody wants any more. */
  prune(): void {
    const keep: Job[] = [];
    for (const j of this.queue) {
      if (j.wanted()) keep.push(j);
      else j.resolve(null);
    }
    this.queue = keep;
  }

  private enqueue(
    msg: ToWorker & { id: number },
    wanted: () => boolean,
    urgent = false,
  ): Promise<PoolResult> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const job: Job = { id, msg: { ...msg, id }, wanted, resolve, reject };
      if (urgent) this.queue.unshift(job);
      else this.queue.push(job);
      this.pump();
    });
  }

  private pump(): void {
    for (let i = 0; i < this.workers.length; i++) {
      if (this.busy[i]) continue;
      let job = this.queue.shift();
      while (job && !job.wanted()) {
        job.resolve(null);
        job = this.queue.shift();
      }
      if (!job) return;
      this.busy[i] = job;
      this.workers[i]!.postMessage(job.msg);
    }
  }

  private onMessage(index: number, msg: FromWorker): void {
    const job = this.busy[index];
    if (msg.type === "features") return;
    this.busy[index] = null;
    if (job && msg.id === job.id) {
      if (msg.type === "error") job.reject(new Error(msg.message));
      else if (msg.type === "walkgraph") {
        job.resolve(msg.graph);
      } else {
        if (job.msg.type === "paint") {
          this.stats.painted++;
          this.stats.totalMs += msg.ms;
          this.stats.maxMs = Math.max(this.stats.maxMs, msg.ms);
        }
        const { type: _t, id: _i, ...rest } = msg;
        job.resolve(rest);
      }
    }
    this.pump();
  }

  destroy(): void {
    for (const w of this.workers) w.terminate();
    for (const j of this.queue) j.resolve(null);
    this.queue = [];
  }
}
