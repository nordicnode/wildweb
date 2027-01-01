// Close and Region folk layer for living villages C6 (ADR-0528/0529,
// people.md F2/F3 budgets): placeholder dots only — the Muse folk atlas,
// throng tiles and Region art replace the dot draw calls in a later art task.
// What lives here is the logic: the stateless walkers evaluated into a fixed
// SoA buffer, the on-screen budget split by the allocator, the 360 throng
// tiles and 400 Region particles, and the frame-budget governor that sheds
// walkers first. Nothing is stored per person and nothing is allocated in the
// per-tick path once the buffers are sized.
import { Container, Graphics } from "pixi.js";
import {
  allocateActivities,
  allocateWalkers,
  evalSettlement,
  evalThrong,
  FolkClock,
  folkCapsForLod,
  REGION_CAP,
  settlementSeed,
  WALKER_STRIDE,
  type WalkerAlloc,
  type WalkerDemand,
} from "./agents";
import { FolkGovernor, type FolkTier } from "./governor";
import { allocateRegion, type RegionAlloc, type RegionDemand, regionPoint } from "./region";
import type { WalkGraph } from "./walkgraph";

export interface FolkScene {
  cell: number;
  graph: WalkGraph | null;
  /** Settlement centre in world tiles. */
  cx: number;
  cy: number;
  /** The nine folk pools N[a] of the cell (C3 folk model). */
  pools: Float32Array;
  population: number;
  home: number;
  bustle: number;
  lit: number;
  caravans: number;
  /** On-screen area × (1.5 − distance from the screen centre). */
  weight: number;
}

export interface FolkLayerOptions {
  reducedMotion: boolean;
  tier: FolkTier;
  /** 32-bit hash of the world seed. */
  seed: number;
}

export interface FolkStats {
  walkers: number;
  throngs: number;
  region: number;
  budget: number;
  level: number;
  p95: number;
  scenes: number;
}

const WALKER_HALF_W = 1;
const WALKER_HEIGHT = 4;
const THRONG_SIZE = 6;
const REGION_ART_PX = 8;
const WALKER_COLOR = 0xf4e3c2;
const THRONG_COLOR = 0xb89a6e;
const SMOKE_COLOR = 0xc9c2b4;
const LIGHT_COLOR = 0xffd27a;
const HAZE_COLOR = 0xd8c9a8;
const CARAVAN_COLOR = 0xfff6dc;

export class FolkLayer {
  /** Close dots in Close art px (40 per tile), added to the Close LOD root. */
  readonly closeC = new Container();
  /** Region dots in Region art px (8 per tile), added to the Region LOD root. */
  readonly regionC = new Container();
  readonly governor: FolkGovernor;
  private readonly closeG = new Graphics();
  private readonly regionG = new Graphics();
  private scenes: FolkScene[] = [];
  private walkerAlloc: WalkerAlloc[] = [];
  private regionAlloc: RegionAlloc[] = [];
  private actScratch = new Int32Array(9);
  private walkerBuf = new Float32Array(0);
  private throngBuf = new Float32Array(0);
  private totalWalkers = 0;
  private totalThrongs = 0;
  private totalRegion = 0;
  private allocLevel = -1;
  private drawn = false;
  private lod = 0;
  private readonly clock: FolkClock;

  constructor(private readonly options: FolkLayerOptions) {
    this.closeC.addChild(this.closeG);
    this.regionC.addChild(this.regionG);
    this.governor = new FolkGovernor(options.tier);
    this.clock = new FolkClock(options.reducedMotion);
    this.closeC.visible = false;
    this.regionC.visible = false;
  }

  /** Visible settlements this frame; re-allocates the budgets when the set changes. */
  setScenes(scenes: FolkScene[]): void {
    this.scenes = scenes;
    this.reallocate();
  }

  /** Feeds one measured frame delta to the governor; returns the walker budget. */
  recordFrame(frameMs: number, nowMs: number): number {
    const budget = this.governor.observe(frameMs, nowMs);
    if (this.governor.level !== this.allocLevel) this.reallocate();
    return budget;
  }

  private reallocate(): void {
    const scenes = this.scenes;
    const n = scenes.length;
    const demands: WalkerDemand[] = new Array(n);
    const regionDemands: RegionDemand[] = new Array(n);
    const weights: number[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const s = scenes[i]!;
      let outdoors = 0;
      for (const a of [1, 2, 3, 4, 6, 7]) outdoors += s.pools[a] ?? 0;
      demands[i] = {
        walkableTiles: s.graph?.walkableTiles ?? 0,
        outdoors,
        weight: s.weight,
      };
      regionDemands[i] = {
        home: s.home,
        population: s.population,
        bustle: s.bustle,
        lit: s.lit,
        caravans: s.caravans,
      };
      weights[i] = s.weight;
    }
    this.walkerAlloc = new Array(n);
    this.totalWalkers = allocateWalkers(
      demands,
      this.governor.walkers,
      this.governor.throngs,
      this.walkerAlloc,
    );
    this.totalThrongs = 0;
    for (const a of this.walkerAlloc) this.totalThrongs += a.throngs;
    if (this.walkerBuf.length < this.totalWalkers * WALKER_STRIDE)
      this.walkerBuf = new Float32Array(this.totalWalkers * WALKER_STRIDE);
    if (this.throngBuf.length < this.totalThrongs * WALKER_STRIDE)
      this.throngBuf = new Float32Array(this.totalThrongs * WALKER_STRIDE);
    this.regionAlloc = new Array(n);
    this.totalRegion = allocateRegion(regionDemands, REGION_CAP, weights, this.regionAlloc);
    this.allocLevel = this.governor.level;
  }

  /**
   * Redraws the layer for one clock second `t` at `lod` (1 = Region, 2 =
   * Close). A reduced-motion frame is the same call with a held `t`, so the
   * world still looks inhabited with no animation loop.
   */
  draw(t: number, lod: number): void {
    this.lod = lod;
    const close = lod === 2;
    this.closeC.visible = close;
    this.regionC.visible = lod === 1;
    // Reduced motion: the clock holds its first second, so folk stay frozen
    // however often a pan or zoom re-renders the map.
    if (close) this.drawClose(this.clock.now(t));
    else if (lod === 1) this.drawRegion();
    this.drawn = true;
  }

  private drawClose(t: number): void {
    const g = this.closeG;
    g.clear();
    let yo = 0;
    let to = 0;
    for (let i = 0; i < this.scenes.length; i++) {
      const scene = this.scenes[i]!;
      const alloc = this.walkerAlloc[i];
      if (!scene.graph || !alloc) continue;
      const graph = scene.graph;
      const seed = settlementSeed(this.options.seed, scene.cell);
      if (alloc.walkers > 0) {
        allocateActivities(scene.pools, alloc.walkers, this.actScratch);
        const written = evalSettlement(graph, seed, this.actScratch, t, this.walkerBuf, yo);
        for (let k = 0; k < written; k++) {
          const o = (yo + k) * WALKER_STRIDE;
          const alpha = this.walkerBuf[o + 2]!;
          if (alpha <= 0) continue;
          const x = this.walkerBuf[o]!;
          const y = this.walkerBuf[o + 1]!;
          g.rect(x - WALKER_HALF_W, y - WALKER_HEIGHT, WALKER_HALF_W * 2, WALKER_HEIGHT).fill({
            color: WALKER_COLOR,
            alpha: Math.max(0.25, Math.round(alpha * 4) / 4),
          });
        }
        yo += alloc.walkers;
      }
      for (let k = 0; k < alloc.throngs; k++) {
        if (!evalThrong(graph, seed, k, this.throngBuf, (to + k) * WALKER_STRIDE)) continue;
        const o = (to + k) * WALKER_STRIDE;
        const x = this.throngBuf[o]!;
        const y = this.throngBuf[o + 1]!;
        g.rect(x - THRONG_SIZE / 2, y - THRONG_SIZE, THRONG_SIZE, THRONG_SIZE).fill({
          color: THRONG_COLOR,
          alpha: 0.55,
        });
      }
      to += alloc.throngs;
    }
  }

  private drawRegion(): void {
    const g = this.regionG;
    g.clear();
    for (let i = 0; i < this.scenes.length; i++) {
      const scene = this.scenes[i]!;
      const alloc = this.regionAlloc[i];
      if (!alloc) continue;
      const seed = settlementSeed(this.options.seed, scene.cell);
      const cx = scene.cx * REGION_ART_PX;
      const cy = scene.cy * REGION_ART_PX;
      let slot = 0;
      if (alloc.haze > 0) {
        const r = Math.max(4, Math.min(16, 3 + Math.log10(1 + Math.max(0, scene.population)) * 2));
        g.rect(cx - r, cy - r, r * 2, r * 2).fill({ color: HAZE_COLOR, alpha: 0.12 });
      }
      for (let k = 0; k < alloc.smoke; k++, slot++) {
        const p = regionPoint(seed, slot, cx, cy, 2.5);
        g.rect(p.x, p.y - 2, 1, 2).fill({ color: SMOKE_COLOR, alpha: 0.5 });
      }
      for (let k = 0; k < alloc.lights; k++, slot++) {
        const p = regionPoint(seed, slot, cx, cy, 3.5);
        g.rect(p.x, p.y, 1, 1).fill({ color: LIGHT_COLOR, alpha: 0.9 });
      }
      for (let k = 0; k < alloc.caravans; k++, slot++) {
        const p = regionPoint(seed, slot, cx, cy, 5);
        g.rect(p.x, p.y, 2, 1).fill({ color: CARAVAN_COLOR, alpha: 0.9 });
      }
    }
  }

  /** Whether a tick still needs drawing (false before the first frame of a level). */
  get hasDrawn(): boolean {
    return this.drawn;
  }

  stats(): FolkStats {
    const caps = folkCapsForLod(this.lod, this.governor.tier);
    return {
      walkers: Math.min(this.totalWalkers, caps.walkers),
      throngs: Math.min(this.totalThrongs, caps.throngs),
      region: Math.min(this.totalRegion, caps.region),
      budget: this.governor.walkers,
      level: this.governor.level,
      p95: Math.round(this.governor.p95 * 10) / 10,
      scenes: this.scenes.length,
    };
  }

  /** The caps at a zoom level (default: the level last drawn), for the playtest counter. */
  caps(lod: number = this.lod): { walkers: number; throngs: number; region: number } {
    return folkCapsForLod(lod, this.governor.tier);
  }

  destroy(): void {
    this.closeC.destroy({ children: true });
    this.regionC.destroy({ children: true });
  }
}
