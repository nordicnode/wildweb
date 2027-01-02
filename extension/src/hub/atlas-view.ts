// The Hub's painted atlas (ADR-0044), replacing ADR-0028's tile grid. Terrain
// is painted in chunks per level of detail by the atlas workers, cached, and
// shown as PixiJS sprites; zooming between World, Region and Close cross-fades
// the chunk sets. Live layers (territory, fog, dens, the Blight, the "you are
// here" pin) sit on top. Pan and zoom only move cached textures: nothing is
// repainted per frame, and the renderer draws only when something changed.
//
// CSP-safe PixiJS (ADR-0028): swaps Pixi's generated-code paths for polyfills.
import "pixi.js/unsafe-eval";
import {
  BIOMES,
  type BiomeId,
  CONTINENTS,
  generateWorld,
  hashString,
  LANDMARKS,
  type Landmark,
  type PhaseId,
  TRIBES,
  type TribeId,
  type WeatherIcon,
  WORLD_BIOMES,
  WORLD_HEIGHT,
  WORLD_SEED,
  WORLD_WIDTH,
} from "@wildweb/shared";
import {
  Application,
  CanvasSource,
  Container,
  Graphics,
  ImageSource,
  Sprite,
  Texture,
  TextureStyle,
} from "pixi.js";
import { type FogCell, fogAlpha, type HeartMarker } from "../blight";
import { FOG_CELL_TILES, type FogState, isRevealed } from "../fog";
import {
  type AmbientLair,
  AmbientLoop,
  type AmbientScene,
  ambientDots,
  ambientEnabled,
  DEFAULT_BUSTLE,
  phaseWash,
  viewPhase,
  zoneGrid,
} from "./atlas/ambient";
import {
  HEART_BAR,
  type HeartArt,
  type HeartLook,
  heartArt,
  heartGlow,
  heartHoverText,
  heartTop,
} from "./atlas/blight-heart";
import { AtlasCache } from "./atlas/cache";
import type { DenFoot } from "./atlas/close/ground";
import { closeRoadPts } from "./atlas/close/paths";
import { lairSpurs, SPUR_REACH } from "./atlas/close/spurs";
import { type DenPoint, influenceFrom, type MapDataSource } from "./atlas/datasource";
import {
  chunkDenMemo,
  type LaidDen,
  layoutDens,
  placeSite,
  type SitePlacement,
} from "./atlas/den-layout";
import { type AtlasFeatures, FEATURES_VERSION, type Place, placeName } from "./atlas/features";
import { KeyedPool } from "./atlas/keyed-pool";
import { type Box, type LabelKind, type LabelReq, placeGlyphs, placeLabels } from "./atlas/labels";
import { landmarkIcon } from "./atlas/lairs/icons";
import { LAIR_KIT_VERSION, type LairTier, lairTierOf } from "./atlas/lairs/kit";
import {
  ART_PX,
  CHUNK,
  chunkKey,
  chunksFor,
  LEVEL_ZOOM,
  LOD_NAMES,
  type Lod,
  type LodName,
  lodForZoom,
  lodWithHysteresis,
  MAX_ZOOM,
  nextZoomStop,
  restZoom,
  type TileRect,
  wheelFactor,
} from "./atlas/lod";
import { fogField, type Layer, PAINT_VERSION } from "./atlas/paint";
import {
  type HamletLair,
  hamletLairs,
  LAIR_FOOT,
  lairSpot,
  lairsClash,
  nearLandmark,
  wildlifeAt,
} from "./atlas/places";
import { AtlasPool, type ImageResult } from "./atlas/pool";
import {
  type Camera,
  type ContentEllipse,
  clampCamera,
  fitCamera,
  screenToWorld,
  type Viewport,
  type WorldSize,
} from "./camera";
import { skyPixels } from "./model";

export interface MapHover {
  tileX: number;
  tileY: number;
  biome: string | null;
  biomeId: BiomeId | null;
  explored: boolean;
  landmark: string | null;
  /** A Blight Heart under the pointer: "Blight Heart · 180 / 400 HP" (ADR-0079). */
  heart?: string | null;
}

export interface SkyGlyph {
  x: number;
  y: number;
  icons: readonly string[];
}

export type AtlasSelection =
  | {
      kind: "den";
      key: string;
      biome: BiomeId;
      tribe: TribeId | null;
      name: string;
      x: number;
      y: number;
      landmark: Landmark | null;
      weight: number;
      /** The site's domain when this device knows it (search of the player's own site). */
      domain?: string;
    }
  | { kind: "hamlet"; place: Place; x: number; y: number }
  | { kind: "here"; key: string; biome: BiomeId; x: number; y: number };

/** How far (tiles) a landmark's grand lair rises above its anchor up close (see nearLandmark). */
const LANDMARK_RISE = 3.6;

export interface HerePin {
  x: number;
  y: number;
  key: string;
  biome: BiomeId;
  /** Shown only on this device (the card's "only you see this" line). */
  domain: string;
}

export interface LayerToggles {
  territory: boolean;
  roads: boolean;
  fog: boolean;
  blight: boolean;
  weather: boolean;
}

export interface AtlasView {
  readonly features: AtlasFeatures;
  setFog(fog: FogState): void;
  setSky(
    phases: Readonly<Record<BiomeId, PhaseId>>,
    glyphs: readonly SkyGlyph[],
    weather?: Readonly<Partial<Record<BiomeId, WeatherIcon>>>,
  ): void;
  /**
   * How busy each region is, 0–1 (default 0.5): scales villagers, lit windows
   * and smoke in the living-world layer (ADR-0073, docs/design/bustle.md).
   */
  setBustle(bustle: Readonly<Partial<Record<BiomeId, number>>>): void;
  setData(source: MapDataSource): void;
  setBlight(cells: readonly FogCell[], hearts: readonly HeartMarker[]): void;
  setHere(pin: HerePin | null): void;
  /** Where a site is marked at every zoom: the anchor of the lair drawn for it (pin, search, centre-on-me). */
  placeOf(key: string, biome: BiomeId): { x: number; y: number };
  setLayers(layers: Partial<LayerToggles>): void;
  zoomStep(dir: 1 | -1): void;
  zoomToLevel(level: LodName): void;
  flyTo(x: number, y: number, zoom?: number): void;
  reset(): void;
  /** Re-fit the whole world if the camera is still at the fitted view (overlay rects changed). */
  refitIfFitted(): void;
  detail(): LodName;
  /** Current camera: zoom (screen px per tile) and the tile at the top-left. */
  camera(): { zoom: number; x0: number; y0: number; width: number; height: number };
  project(x: number, y: number): { x: number; y: number };
  stats(): Record<string, number>;
  /** Selectable markers on screen (for tests and screenshots). */
  markersOnScreen(): { id: string; x: number; y: number }[];
  /** How one marker is drawn right now (playtest probe). */
  markerInfo(id: string): {
    alpha: number;
    visible: boolean;
    art: boolean;
    mode: string;
    fading: boolean;
  } | null;
  destroy(): void;
}

export interface AtlasOptions {
  host: HTMLElement;
  createWorker: () => Worker;
  art: (path: string) => string;
  onHover?: (hover: MapHover | null) => void;
  onDetail?: (detail: LodName) => void;
  onSelect?: (selection: AtlasSelection | null) => void;
  onCamera?: () => void;
  /** Screen areas covered by UI panels, kept free of labels. */
  blocked?: () => Box[];
  /** Screen areas the whole-world fit must keep the islands clear of (defaults to `blocked`). */
  fitBlocked?: () => Box[];
}

const WORLD: WorldSize = { width: WORLD_WIDTH, height: WORLD_HEIGHT, maxScale: MAX_ZOOM };
const LABEL_SCALE = 2;
/**
 * The six islands as ellipses for the inset-aware fit (ADR-0557): continent
 * centres and radii shrunk a little, so the fit protects land and beach
 * (measured extents sit inside 0.92 of the radii) without treating the sea
 * at an island's corners as land.
 */
const ISLANDS: readonly ContentEllipse[] = WORLD_BIOMES.map((b) => {
  const c = CONTINENTS[b];
  return { cx: c.cx, cy: c.cy, rx: c.rx * 0.92, ry: c.ry * 0.92 };
});
/** Most den names shown at once in the Close view (the nearest the middle win). */
const CLOSE_DEN_LABELS = 8;
/** Most chunk textures kept on the GPU before the least recently used go. */
const CHUNK_CAP = 220;
const FADE_MS = 220;
/** Longest a level change waits for the new level's terrain before fading it in anyway. */
const FADE_WAIT_MS = 600;
const LAYERS: readonly Layer[] = ["terrain", "roads", "territory", "fog"];

const BIOME_TITLE: Record<BiomeId, [string, string, number, number]> = {
  swamp: ["THE SWAMP", "news", 46, 45],
  bazaar: ["THE BAZAAR", "shopping", 132, 64],
  caverns: ["THE CAVERNS", "dev & tech", 210, 68],
  reef: ["THE REEF", "social", 44, 96],
  jungle: ["THE JUNGLE", "video & entertainment", 131, 138],
  highlands: ["THE HIGHLANDS", "reference & learning", 213, 93],
};
const SEAS: readonly [string, number, number][] = [
  ["The Narrow Strait", 87, 80],
  ["Sea of Links", 128, 82],
  ["Packet Deeps", 170, 80],
];

// ---------- label raster (bundled pixel font, no anti-aliasing) ----------

interface LabelStyle {
  font: string;
  /** A subtle translucent backing plate (Close-view names, ADR-0049). */
  wash?: string;
  fill: string;
  outline?: string;
  plate?: string;
  plateEdge?: string;
  spacing: number;
  upper?: boolean;
  shadow?: string;
}
const STY: Record<LabelKind | "sub", LabelStyle> = {
  biome: {
    font: "16px Silkscreen",
    fill: "#f6ecd2",
    outline: "#1b1208",
    spacing: 3,
    upper: true,
    shadow: "#1b1208",
  },
  biomeSub: {
    font: "8px Silkscreen",
    fill: "#f0c461",
    outline: "#1b1208",
    spacing: 1,
    upper: true,
  },
  sea: { font: "8px Silkscreen", fill: "#8fb3e0", spacing: 2, upper: true },
  city: {
    font: "8px Silkscreen",
    wash: "#10121e",
    fill: "#fff3d6",
    outline: "#140e06",
    spacing: 0,
  },
  village: {
    font: "8px Silkscreen",
    wash: "#10121e",
    fill: "#efe4c8",
    outline: "#141008",
    spacing: 0,
  },
  den: { font: "8px Silkscreen", wash: "#10121e", fill: "#efe4c8", outline: "#141008", spacing: 0 },
  wild: { font: "8px Silkscreen", fill: "#f6e0a8", outline: "#141008", spacing: 0 },
  pin: {
    font: "8px Silkscreen",
    fill: "#1b1208",
    plate: "#e9b552",
    plateEdge: "#1b1208",
    spacing: 1,
    upper: true,
  },
  count: {
    font: "8px Silkscreen",
    fill: "#fff3d6",
    plate: "#1b1f33",
    plateEdge: "#e9b552",
    spacing: 0,
  },
  sub: { font: "8px Silkscreen", fill: "#bcd8ff", outline: "#140e06", spacing: 0 },
};

interface Raster {
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
}

function rasterText(text: string, st: LabelStyle): { mask: Uint8Array; w: number; h: number } {
  const c = document.createElement("canvas");
  const g = c.getContext("2d");
  if (!g) throw new Error("2D canvas is unavailable");
  g.font = st.font;
  (g as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${st.spacing}px`;
  const w = Math.ceil(g.measureText(text).width) + 4;
  const h = Number.parseInt(st.font, 10) + 6;
  c.width = w;
  c.height = h;
  g.font = st.font;
  (g as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${st.spacing}px`;
  g.textBaseline = "top";
  g.fillStyle = "#fff";
  g.fillText(text, 2, 2);
  const d = g.getImageData(0, 0, w, h).data;
  const full = new Uint8Array(w * h);
  let x0 = w;
  let x1 = -1;
  let y0 = h;
  let y1 = -1;
  for (let i = 0; i < w * h; i++)
    if ((d[i * 4 + 3] ?? 0) >= 110) {
      full[i] = 1;
      const x = i % w;
      const y = (i / w) | 0;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  if (x1 < 0) return { mask: new Uint8Array(1), w: 1, h: 1 };
  const tw = x1 - x0 + 1;
  const th = y1 - y0 + 1;
  const mask = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++)
    for (let x = 0; x < tw; x++) mask[y * tw + x] = full[(y + y0) * w + x + x0] ?? 0;
  return { mask, w: tw, h: th };
}

function hexRgb(h: string): [number, number, number] {
  return [
    Number.parseInt(h.slice(1, 3), 16),
    Number.parseInt(h.slice(3, 5), 16),
    Number.parseInt(h.slice(5, 7), 16),
  ];
}

function renderLabel(text: string, kind: LabelKind, sub?: string): Raster {
  const st = STY[kind];
  const main = rasterText(st.upper ? text.toUpperCase() : text, st);
  const second = sub ? rasterText(sub, STY.sub) : null;
  const pad = st.plate || st.wash ? 3 : 2;
  const w = Math.max(main.w, second ? second.w : 0) + pad * 2;
  const h = main.h + pad * 2 + (second ? second.h + 2 : 0) + (st.shadow ? 1 : 0);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("2D canvas is unavailable");
  const img = g.createImageData(w, h);
  const put = (x: number, y: number, col: string): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const [r, gg, b] = hexRgb(col);
    const i = (y * w + x) * 4;
    img.data[i] = r;
    img.data[i + 1] = gg;
    img.data[i + 2] = b;
    img.data[i + 3] = 255;
  };
  if (st.wash) {
    // Rounded translucent plate behind the text; the outline stays crisp on top.
    const [r, gg, b] = hexRgb(st.wash);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const corner = (y === 0 || y === h - 1) && (x === 0 || x === w - 1);
        if (corner) continue;
        const i = (y * w + x) * 4;
        img.data[i] = r;
        img.data[i + 1] = gg;
        img.data[i + 2] = b;
        img.data[i + 3] = 120;
      }
  }
  if (st.plate && st.plateEdge)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const edge = y === 0 || y === h - 1 || x === 0 || x === w - 1;
        const corner = (y === 0 || y === h - 1) && (x === 0 || x === w - 1);
        if (!corner) put(x, y, edge ? st.plateEdge : st.plate);
      }
  const draw = (
    r: { mask: Uint8Array; w: number; h: number },
    s: LabelStyle,
    ox: number,
    oy: number,
  ): void => {
    if (s.shadow)
      for (let y = 0; y < r.h; y++)
        for (let x = 0; x < r.w; x++)
          if (r.mask[y * r.w + x]) put(ox + x + 1, oy + y + 2, s.shadow);
    if (s.outline)
      for (let y = 0; y < r.h; y++)
        for (let x = 0; x < r.w; x++)
          if (r.mask[y * r.w + x])
            for (let dy = -1; dy <= 1; dy++)
              for (let dx = -1; dx <= 1; dx++)
                if (dx || dy) put(ox + x + dx, oy + y + dy, s.outline);
    for (let y = 0; y < r.h; y++)
      for (let x = 0; x < r.w; x++) if (r.mask[y * r.w + x]) put(ox + x, oy + y, s.fill);
  };
  draw(main, st, Math.round((w - main.w) / 2), pad);
  if (second) draw(second, STY.sub, Math.round((w - second.w) / 2), pad + main.h + 2);
  g.putImageData(img, 0, 0);
  return { canvas, w, h };
}

// ---------- textures ----------

function canvasTexture(canvas: HTMLCanvasElement | OffscreenCanvas, linear = false): Texture {
  return new Texture({
    source: new CanvasSource({
      resource: canvas as HTMLCanvasElement,
      scaleMode: linear ? "linear" : "nearest",
    }),
  });
}

function pixelsCanvas(w: number, h: number, data: Uint8ClampedArray): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("2D canvas is unavailable");
  const img = g.createImageData(w, h);
  img.data.set(data);
  g.putImageData(img, 0, 0);
  return canvas;
}

function resultTexture(r: ImageResult): Texture | null {
  if (r.bitmap)
    return new Texture({ source: new ImageSource({ resource: r.bitmap, scaleMode: "nearest" }) });
  if (r.pixels) return canvasTexture(pixelsCanvas(r.w, r.h, r.pixels));
  return null;
}

const imageTextures = new Map<string, Promise<Texture>>();
function imageTexture(src: string): Promise<Texture> {
  let t = imageTextures.get(src);
  if (!t) {
    t = new Promise<Texture>((resolve, reject) => {
      const img = new Image();
      img.onload = () =>
        resolve(new Texture({ source: new ImageSource({ resource: img, scaleMode: "nearest" }) }));
      img.onerror = () => reject(new Error(`image ${src} failed to load`));
      img.src = src;
    });
    imageTextures.set(src, t);
  }
  return t;
}

function pinPixels(): { w: number; h: number; data: Uint8ClampedArray } {
  const w = 15;
  const h = 20;
  const data = new Uint8ClampedArray(w * h * 4);
  const set = (x: number, y: number, c: string): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const [r, g, b] = hexRgb(c);
    const i = (y * w + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  };
  const cx = 7;
  for (let y = 0; y < 18; y++) {
    const half = y < 10 ? Math.sqrt(Math.max(0, 36 - (y - 6) * (y - 6))) : (1 - (y - 10) / 8) * 5;
    for (let x = Math.round(cx - half - 1); x <= Math.round(cx + half + 1); x++)
      set(x, y + 1, "#2a1a0c");
    for (let x = Math.round(cx - half); x <= Math.round(cx + half); x++)
      set(x, y + 1, x < cx - half * 0.3 ? "#ffe19a" : x < cx + half * 0.4 ? "#e9b552" : "#b27a22");
  }
  for (let y = 5; y <= 9; y++)
    for (let x = 5; x <= 9; x++) if ((x - 7) ** 2 + (y - 7) ** 2 <= 5) set(x, y, "#2a1a0c");
  for (let y = 6; y <= 8; y++)
    for (let x = 6; x <= 8; x++) if ((x - 7) ** 2 + (y - 7) ** 2 <= 1.5) set(x, y, "#fff6dc");
  return { w, h, data };
}

// ---------- the view ----------

interface ChunkEntry {
  key: string;
  layer: Layer;
  lod: Lod;
  cx: number;
  cy: number;
  sprite: Sprite | null;
  state: "loading" | "ready" | "empty";
  version: number;
  used: number;
  /** Close terrain: the den lairs whose ground this chunk clears (ADR-0049). */
  dens?: DenFoot[] | undefined;
}

interface HeartView {
  h: HeartMarker;
  body: Sprite;
  glow: Sprite | null;
  bar: Graphics;
  /** Screen box of the sprite while it is on screen. */
  box: Box | null;
}

interface Marker {
  id: string;
  sprite: Sprite;
  wx: number;
  wy: number;
  anchorX: number;
  anchorY: number;
  /** "art": scales with the map at Close; "fixed": a constant 2x icon. */
  mode: "art" | "fixed";
  /** Extra size factor on an "art" marker (wild creatures stand at half size). */
  artScale?: number;
  select: AtlasSelection | null;
  /** Cluster markers zoom in instead of selecting. */
  cluster?: boolean;
  label?: { text: string; kind: LabelKind; sub?: string; prio: number };
  body?: { x0: number; y0: number; x1: number; y1: number };
  /** Pool key: a marker with the same key is reused across rebuilds (same sprite, same texture). */
  rk?: string;
  /** Destroyed: late texture arrivals for it are dropped. */
  dead?: boolean;
  /** Created by a level change: fades in with the new level's terrain. */
  fadeIn?: boolean;
  /** The pin's lair: up close the pin's tip stands on its roof once its art has loaded. */
  perch?: Marker;
}

export async function createAtlasView(options: AtlasOptions): Promise<AtlasView> {
  TextureStyle.defaultOptions.scaleMode = "nearest";
  const host = options.host;
  const t0 = performance.now();
  const size = Math.max(2, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
  const pool = new AtlasPool(options.createWorker, size);
  const fontsReady = document.fonts
    ? Promise.all([
        document.fonts.load("8px Silkscreen"),
        document.fonts.load("16px Silkscreen"),
      ]).catch(() => undefined)
    : Promise.resolve();
  // Seed-only data is cached on the device; a returning player skips the painting.
  const cache = new AtlasCache(
    `${WORLD_SEED}:f${FEATURES_VERSION}:p${PAINT_VERSION}:l${LAIR_KIT_VERSION}`,
  );
  const cachedFeatures = await cache.get<AtlasFeatures>("features");
  const [{ features, ms: featuresMs }] = await Promise.all([
    pool.init(WORLD_SEED, cachedFeatures),
    fontsReady,
  ]);
  if (!cachedFeatures) void cache.put("features", features).then(() => cache.prune());

  const app = new Application();
  await app.init({
    resizeTo: host,
    background: "#0b1328",
    antialias: false,
    autoDensity: true,
    resolution: window.devicePixelRatio || 1,
    autoStart: false,
    roundPixels: true,
  });
  app.ticker.stop();
  host.append(app.canvas);
  app.canvas.dataset.mapCanvas = app.renderer.name;

  const lodRoot: Container[] = [];
  const layerC: Record<Layer, Container>[] = [];
  for (let l = 0; l < 3; l++) {
    const root = new Container();
    const set = {} as Record<Layer, Container>;
    for (const layer of LAYERS) {
      set[layer] = new Container();
      root.addChild(set[layer]);
    }
    root.visible = false;
    lodRoot.push(root);
    layerC.push(set);
  }
  const worldC = new Container(); // tile units
  const skySprite = new Sprite();
  const blightG = new Graphics();
  worldC.addChild(skySprite, blightG);
  // Blight Hearts (ADR-0079): baked sprites in screen space, HP bars a constant size.
  const heartC = new Container();
  const markerC = new Container(); // screen space
  const fadeMarkerC = new Container(); // the previous level's markers while it fades out
  const glyphC = new Container();
  const labelC = new Container();
  app.stage.addChild(...lodRoot, worldC, fadeMarkerC, markerC, heartC, glyphC, labelC);

  // ---- state ----
  const view = (): Viewport => ({ width: app.screen.width, height: app.screen.height });
  // The inset-aware whole-world fit (ADR-0557): the largest scale whose
  // placement keeps every island clear of the Hub's overlays, from their real
  // rects. Cached on the viewport size and the rects, so panning does not
  // re-run the search; a resize or a legend toggle changes the key.
  let fitCache: { key: string; fit: Camera } | null = null;
  function fit(): Camera {
    const v = view();
    const avoid = (options.fitBlocked ?? options.blocked)?.() ?? [];
    const key = `${v.width}x${v.height}|${avoid.map((b) => b.map((n) => Math.round(n)).join(",")).join(";")}`;
    if (fitCache?.key !== key) {
      fitCache = { key, fit: fitCamera(v, WORLD, { avoid, content: ISLANDS }) };
    }
    return fitCache.fit;
  }
  let cam: Camera = fit();
  /** The camera is sitting at the fitted whole-world view (so a resize re-fits). */
  let fitted = true;
  let shownLod: Lod = lodForZoom(cam.scale);
  let fadeFrom: Lod | null = null;
  let fadeStart = 0;
  let fadeAsked = 0;
  lodRoot[shownLod]!.visible = true;
  const layers: LayerToggles = {
    territory: true,
    roads: true,
    fog: true,
    blight: true,
    weather: true,
  };
  const chunks = new Map<string, ChunkEntry>();
  let needed = new Set<string>();
  let useTick = 0;
  let fogVersion = 0;
  let territoryVersion = 0;
  let fog: FogState | null = null;
  let source: MapDataSource | null = null;
  let here: HerePin | null = null;
  let markers: Marker[] = [];
  let markerKey = "";
  let skyGlyphs: { glyph: SkyGlyph; sprites: Sprite[] }[] = [];
  let blightCells: readonly FogCell[] = [];
  let hearts: readonly HeartMarker[] = [];
  let heartViews: HeartView[] = [];
  let heartLook: HeartLook | null = null;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const world = generateWorld(WORLD_SEED);
  const perf = {
    firstFrameMs: 0,
    featuresMs,
    frames: 0,
    frameMsMax: 0,
    frameMsTotal: 0,
    cacheHits: 0,
    blankMarkerFrames: 0,
    ambientMs: 0,
  };

  // ---- rendering on demand ----
  let frameQueued = false;
  let anim: ((now: number) => boolean) | null = null;
  function requestRender(): void {
    if (frameQueued) return;
    frameQueued = true;
    requestAnimationFrame(frame);
  }
  function frame(now: number): void {
    frameQueued = false;
    const s = performance.now();
    let again = false;
    if (anim?.(now)) again = true;
    else anim = null;
    if (fadeFrom !== null && Number.isNaN(fadeStart)) {
      // The fade waits (briefly) for the new level's terrain, so it fades in
      // something rather than nothing; a slow device still gets it after FADE_WAIT_MS.
      if (levelReady(shownLod) || performance.now() - fadeAsked >= FADE_WAIT_MS)
        fadeStart = performance.now();
    }
    if (fadeFrom !== null && !Number.isNaN(fadeStart)) {
      const t = Math.min(1, (performance.now() - fadeStart) / FADE_MS);
      lodRoot[shownLod]!.alpha = t;
      // The old level stays underneath until the new one's terrain is painted,
      // so a level change never shows bare background (ADR-0075).
      if (t >= 1 && levelReady(shownLod)) {
        lodRoot[fadeFrom]!.visible = false;
        fadeFrom = null;
      } else if (t < 1) again = true;
    }
    layout();
    app.render();
    drawAmbient();
    const ms = performance.now() - s;
    perf.frames++;
    perf.frameMsTotal += ms;
    perf.frameMsMax = Math.max(perf.frameMsMax, ms);
    if (again) requestRender();
  }

  /** Every terrain chunk the view needs at this level is painted. */
  function levelReady(lod: Lod): boolean {
    const prefix = `terrain:${lod}:`;
    for (const key of needed)
      if (
        key.startsWith(prefix) &&
        chunks.get(key)?.state !== "ready" &&
        chunks.get(key)?.state !== "empty"
      )
        return false;
    return true;
  }

  // ---- camera ----
  function tileRect(margin = 0): TileRect {
    const v = view();
    const a = screenToWorld(cam, 0, 0);
    const b = screenToWorld(cam, v.width, v.height);
    return { x0: a.x - margin, y0: a.y - margin, x1: b.x + margin, y1: b.y + margin };
  }

  function setCamera(next: Camera): void {
    const f = fit();
    cam = clampCamera(next, view(), WORLD, f);
    fitted =
      Math.abs(cam.scale - f.scale) < 0.001 &&
      Math.abs(cam.offsetX - f.offsetX) < 0.6 &&
      Math.abs(cam.offsetY - f.offsetY) < 0.6;
    host.dataset.mapFit = f.scale.toFixed(3);
    host.dataset.mapFitted = fitted ? "1" : "0";
    const lod = lodWithHysteresis(cam.scale, shownLod);
    if (lod !== shownLod && lod === fadeFrom) {
      // Straight back to the level still held underneath: show it as it is, no fade from nothing.
      lodRoot[shownLod]!.visible = false;
      shownLod = lod;
      fadeFrom = null;
      lodRoot[lod]!.alpha = 1;
      host.dataset.mapDetail = LOD_NAMES[lod];
      host.dataset.mapLod = String(lod);
      options.onDetail?.(LOD_NAMES[lod]);
    } else if (lod !== shownLod) {
      // Cross-fade: the new level fades in over the old one.
      if (fadeFrom !== null) lodRoot[fadeFrom]!.visible = false;
      fadeFrom = shownLod;
      shownLod = lod;
      fadeStart = Number.NaN;
      fadeAsked = performance.now();
      window.setTimeout(requestRender, FADE_WAIT_MS + 5);
      lodRoot[lod]!.visible = true;
      lodRoot[lod]!.alpha = 0;
      host.dataset.mapDetail = LOD_NAMES[lod];
      host.dataset.mapLod = String(lod);
      options.onDetail?.(LOD_NAMES[lod]);
    }
    scheduleChunks();
    requestRender();
    loop.poke();
    options.onCamera?.();
  }

  function animateTo(x: number, y: number, zoom: number, ms = 450): void {
    wheel = null;
    const v = view();
    const from = { ...screenToWorld(cam, v.width / 2, v.height / 2), z: cam.scale };
    const start = performance.now();
    anim = (now) => {
      const t = Math.min(1, (now - start) / ms);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const z = Math.exp(Math.log(from.z) + (Math.log(zoom) - Math.log(from.z)) * e);
      const cx = from.x + (x - from.x) * e;
      const cy = from.y + (y - from.y) * e;
      setCamera({ scale: z, offsetX: v.width / 2 - cx * z, offsetY: v.height / 2 - cy * z });
      return t < 1;
    };
    requestRender();
  }

  // Wheel zoom: each event multiplies a goal zoom (clamped, so zooming out past
  // the whole world does not bank up), and the camera eases toward it around
  // the cursor. When the wheel goes quiet the goal may be nudged onto whole art
  // pixels, but only forward (restZoom): a single notch stays where it landed.
  let wheel: {
    goal: number;
    start: number;
    wx: number;
    wy: number;
    sx: number;
    sy: number;
    ended: boolean;
  } | null = null;
  let settleTimer = 0;
  function armWheel(): void {
    // Progress follows wall time since the last step, not the rAF timestamp:
    // a frame's timestamp is when it began, usually before this arm call, so
    // the first eased step used to be ~1 ms worth (2% of the way) and a slow
    // device (software WebGL, ~250 ms frames) was still short of the goal a
    // half-second later; a notch read as sliding on after it landed.
    let last = performance.now();
    anim = () => {
      const g = wheel;
      if (!g) return false;
      const now = performance.now();
      const dt = Math.max(1, now - last);
      last = now;
      const k = reducedMotion ? 1 : 1 - Math.exp(-dt / 55);
      const lz = Math.log(cam.scale);
      const lg = Math.log(g.goal);
      const done = Math.abs(lg - lz) < 0.002;
      const z = done ? g.goal : Math.exp(lz + (lg - lz) * k);
      setCamera({ scale: z, offsetX: g.sx - g.wx * z, offsetY: g.sy - g.wy * z });
      if (done && g.ended) wheel = null;
      return !done;
    };
    requestRender();
  }
  function wheelZoom(factor: number, sx: number, sy: number): void {
    const min = fit().scale;
    const w = screenToWorld(cam, sx, sy);
    const going = wheel && !wheel.ended ? wheel : null;
    const base = going ? going.goal : cam.scale;
    const goal = Math.max(min, Math.min(MAX_ZOOM, base * factor));
    wheel = { goal, start: going?.start ?? cam.scale, wx: w.x, wy: w.y, sx, sy, ended: false };
    armWheel();
    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      const g = wheel;
      if (!g || g.ended) return;
      const lod = lodWithHysteresis(g.goal, shownLod);
      g.goal = restZoom(g.goal, g.start, lod, fit().scale);
      g.ended = true;
      armWheel();
    }, 180);
  }

  // ---- chunks ----
  let chunkQueued = false;
  function scheduleChunks(): void {
    if (chunkQueued) return;
    chunkQueued = true;
    requestAnimationFrame(() => {
      chunkQueued = false;
      updateChunks();
    });
  }

  function layerOn(layer: Layer, lod: Lod): boolean {
    if (layer === "terrain") return true;
    if (layer === "roads") return layers.roads;
    if (layer === "territory") return layers.territory && lod < 2 && territoryVersion > 0;
    return layers.fog && fog !== null;
  }

  function versionOf(layer: Layer): number {
    return layer === "fog" ? fogVersion : layer === "territory" ? territoryVersion : 0;
  }

  // One layout per chunk per data version, shared by terrain and roads and
  // every pan frame (task #144): closeDens used to re-lay out every chunk on
  // every frame, ~2 ms a call.
  const closeDenMemo = chunkDenMemo<DenFoot[]>();
  /** The dens drawn as lairs whose clearing reaches Close chunk (cx, cy), in a stable order. */
  function closeDens(cx: number, cy: number): DenFoot[] {
    return closeDenMemo(source, cx, cy, () => {
      const t = CHUNK / ART_PX[2];
      const m = SPUR_REACH; // a lair's footpath or trail reaches at most this far (tiles)
      const rect = { x0: cx * t - m, y0: cy * t - m, x1: (cx + 1) * t + m, y1: (cy + 1) * t + m };
      return denLayout(rect)
        .map((l) => ({
          x: Math.round(l.x * 100) / 100,
          y: Math.round(l.y * 100) / 100,
          tier: l.tier,
        }))
        .sort((a, b) => a.y - b.y || a.x - b.x);
    });
  }

  /**
   * The den lairs drawn up close (ADR-0049), the same whatever part of the map
   * is on screen. The pin asks placeSite, which runs this same layout.
   */
  function denLayout(rect: { x0: number; y0: number; x1: number; y1: number }): LaidDen[] {
    return source ? layoutDens(features, source, rect) : [];
  }
  function densSig(dens: readonly DenFoot[]): string {
    let h = 2166136261;
    for (const d of dens) {
      for (const v of [d.x * 100, d.y * 100, d.tier]) {
        h ^= Math.round(v) & 0xffffffff;
        h = Math.imul(h, 16777619) >>> 0;
      }
    }
    return h.toString(36);
  }

  function updateChunks(): void {
    const next = new Set<string>();
    const order: [Lod, { cx: number; cy: number }, Layer][] = [];
    const lod = shownLod;
    const inner = chunksFor(lod, tileRect(), 0);
    const outer = chunksFor(lod, tileRect(), 1).filter(
      (c) => !inner.some((i) => i.cx === c.cx && i.cy === c.cy),
    );
    // Visible terrain first, then roads, then the live overlays, then the ring around the view.
    for (const group of [
      ["terrain", "roads"],
      ["territory", "fog"],
    ] as Layer[][])
      for (const c of inner) for (const layer of group) order.push([lod, c, layer]);
    for (const c of outer) for (const layer of LAYERS) order.push([lod, c, layer]);
    const toRequest: ChunkEntry[] = [];
    for (const [, { cx, cy }, layer] of order) {
      if (!layerOn(layer, lod)) continue;
      // Close terrain clears the ground under the den lairs drawn on it, so its
      // key carries those dens: a chunk repaints (and caches) per den layout.
      const dens =
        (layer === "terrain" || layer === "roads") && lod === 2 ? closeDens(cx, cy) : undefined;
      const key = chunkKey(layer, lod, cx, cy) + (dens?.length ? `:d${densSig(dens)}` : "");
      let e = chunks.get(key);
      next.add(key);
      const ver = versionOf(layer);
      if (!e) {
        e = {
          key,
          layer,
          lod,
          cx,
          cy,
          sprite: null,
          state: "loading",
          version: ver,
          used: ++useTick,
          dens,
        };
        chunks.set(key, e);
        toRequest.push(e);
      } else {
        e.used = ++useTick;
        if (e.version !== ver && e.state !== "loading") {
          e.version = ver;
          e.state = "loading";
          toRequest.push(e);
        }
      }
    }
    // The level held underneath a level change keeps what it has already
    // painted in view and paints nothing new. It used to ask for every chunk
    // of the view at its own detail while the new level painted: after a zoom
    // out, thousands of paints queued ahead of everything else and a map that
    // took minutes to settle (ADR-0075).
    if (fadeFrom !== null) {
      const held = fadeFrom;
      const r = tileRect();
      const t = CHUNK / ART_PX[held];
      for (const e of chunks.values()) {
        if (e.lod !== held || e.state === "loading" || !layerOn(e.layer, held)) continue;
        if ((e.cx + 1) * t < r.x0 || e.cx * t > r.x1 || (e.cy + 1) * t < r.y0 || e.cy * t > r.y1)
          continue;
        e.used = ++useTick;
        next.add(e.key);
      }
    }
    // `needed` is set before anything is requested, so a request's `wanted`
    // check can be exactly "still needed": paints for chunks that scrolled or
    // zoomed away are dropped from the worker queue instead of painted
    // (they used to stay queued for up to a minute after zooming out; ADR-0075).
    needed = next;
    for (const e of toRequest) request(e);
    pool.prune();
    for (const layer of LAYERS)
      for (let l = 0; l < 3; l++) layerC[l]![layer].visible = layerOn(layer, l as Lod);
    evict();
    reportPending();
  }

  const cacheable = (layer: Layer): boolean => layer === "terrain" || layer === "roads";
  async function fetchChunk(e: ChunkEntry): Promise<ImageResult | null> {
    const wanted = () => needed.has(e.key) && chunks.get(e.key) === e;
    if (cacheable(e.layer)) {
      const blob = await cache.get<Blob>(e.key);
      if (blob) {
        perf.cacheHits++;
        if (blob.size === 0) return { bitmap: null, pixels: null, w: CHUNK, h: CHUNK, ms: 0 };
        const bitmap = await createImageBitmap(blob).catch(() => null);
        if (bitmap) return { bitmap, pixels: null, w: CHUNK, h: CHUNK, ms: 0 };
      }
    }
    const r = await pool.paint(e.layer, e.lod, e.cx, e.cy, wanted, cacheable(e.layer), e.dens);
    if (r && cacheable(e.layer)) {
      if (r.blob) void cache.put(e.key, r.blob);
      else if (!r.bitmap && !r.pixels) void cache.put(e.key, new Blob([]));
    }
    return r;
  }

  function request(e: ChunkEntry): void {
    const want = e.version;
    void fetchChunk(e)
      .then((r) => {
        if (chunks.get(e.key) !== e) {
          r?.bitmap?.close();
          return;
        }
        if (!r) {
          // Dropped while it was briefly not needed; wanted again since: ask again.
          if (needed.has(e.key)) request(e);
          else chunks.delete(e.key);
          reportPending();
          return;
        }
        if (want !== versionOf(e.layer)) {
          r.bitmap?.close();
          e.state = "ready";
          e.version = -1;
          scheduleChunks();
          return;
        }
        const tex = resultTexture(r);
        if (e.sprite) {
          e.sprite.destroy({ texture: true, textureSource: true });
          e.sprite = null;
        }
        if (tex) {
          const s = new Sprite(tex);
          s.position.set(e.cx * CHUNK, e.cy * CHUNK);
          layerC[e.lod]![e.layer].addChild(s);
          e.sprite = s;
          e.state = "ready";
        } else e.state = "empty";
        if (e.layer === "terrain" && e.lod === 0) paintMinimapChunk(e, r);
        reportPending();
        requestRender();
      })
      .catch((err: unknown) => {
        // A failed paint used to leave a hole with nothing pending (blank map
        // chunks, fog missing at the edges); retry it a few times (ADR-0075).
        if (chunks.get(e.key) === e) chunks.delete(e.key);
        const n = (chunkFails.get(e.key) ?? 0) + 1;
        chunkFails.set(e.key, n);
        console.warn(`atlas chunk ${e.key} failed (${n})`, err);
        reportPending();
        if (n <= 3) scheduleChunks();
      });
  }

  const chunkFails = new Map<string, number>();
  function evict(): void {
    if (chunks.size <= CHUNK_CAP) return;
    const old = [...chunks.values()]
      .filter((e) => !needed.has(e.key) && e.state !== "loading")
      .sort((a, b) => a.used - b.used);
    for (const e of old.slice(0, chunks.size - CHUNK_CAP)) {
      e.sprite?.destroy({ texture: true, textureSource: true });
      chunks.delete(e.key);
    }
  }

  let firstReady = false;
  function reportPending(): void {
    let pending = 0;
    let terrainPending = 0;
    for (const key of needed)
      if (chunks.get(key)?.state === "loading") {
        pending++;
        if (key.startsWith("terrain:")) terrainPending++;
      }
    host.dataset.chunksPending = String(pending);
    host.dataset.chunks = String(chunks.size);
    if (terrainPending === 0 && needed.size > 0 && !firstReady) {
      firstReady = true;
      perf.firstFrameMs = performance.now() - t0;
      host.dataset.atlasReady = "1";
    }
  }

  // ---- minimap (painted once from the World chunks) ----
  const minimap = document.createElement("canvas");
  minimap.width = 200;
  minimap.height = 125;
  minimap.className = "minimap-canvas";
  minimap.dataset.minimap = "";
  function paintMinimapChunk(e: ChunkEntry, r: ImageResult): void {
    const g = minimap.getContext("2d");
    if (!g) return;
    g.imageSmoothingEnabled = true;
    const k = 200 / (WORLD_WIDTH * ART_PX[0]);
    const src = r.bitmap ?? (r.pixels ? pixelsCanvas(r.w, r.h, r.pixels) : null);
    if (!src) return;
    g.drawImage(src as CanvasImageSource, e.cx * CHUNK * k, e.cy * CHUNK * k, r.w * k, r.h * k);
  }
  // The bitmap is transferred to a texture; draw the minimap before upload consumes it.

  // ---- markers ----
  const lairTextures = new Map<string, Promise<{ tex: Texture; r: ImageResult } | null>>();
  /** Lair textures already painted, so a marker made again gets its art in the same frame. */
  const lairReady = new Map<string, { tex: Texture; r: ImageResult }>();
  const lairId = (
    key: string,
    tier: LairTier,
    tribe: TribeId | null,
    landmark: boolean,
    unclaimed = false,
  ) => `${landmark ? "L" : unclaimed ? "U" : "D"}:${key}:${tier}:${tribe ?? "-"}`;
  function lairTexture(
    key: string,
    biome: BiomeId,
    tier: LairTier,
    tribe: TribeId | null,
    landmark: boolean,
    unclaimed = false,
  ): Promise<{ tex: Texture; r: ImageResult } | null> {
    const id = lairId(key, tier, tribe, landmark, unclaimed);
    let p = lairTextures.get(id);
    if (!p) {
      p = pool
        .lair(key, biome, tier, tribe, landmark, () => true, unclaimed)
        .then((r) => {
          const tex = r ? resultTexture(r) : null;
          const out = tex && r ? { tex, r } : null;
          if (out && lairTextures.has(id)) lairReady.set(id, out);
          return out;
        });
      if (lairTextures.size > 600) {
        // Forget the oldest few, never the whole set (that made every lair repaint at once).
        for (const old of [...lairTextures.keys()].slice(0, 100)) {
          lairTextures.delete(old);
          lairReady.delete(old);
        }
      }
      lairTextures.set(id, p);
    }
    return p;
  }
  const iconTex = new Map<string, { tex: Texture; ax: number; ay: number }>();
  function landmarkIconTex(
    biome: BiomeId,
    tribe: TribeId | null,
    size: 0 | 1,
  ): { tex: Texture; ax: number; ay: number } {
    const id = `${biome}:${tribe ?? "-"}:${size}`;
    let t = iconTex.get(id);
    if (!t) {
      const art = landmarkIcon(biome, tribe, size);
      t = {
        tex: canvasTexture(pixelsCanvas(art.w, art.h, art.data)),
        ax: art.anchorX,
        ay: art.anchorY,
      };
      iconTex.set(id, t);
    }
    return t;
  }
  const pinTex = (() => {
    const p = pinPixels();
    return canvasTexture(pixelsCanvas(p.w, p.h, p.data));
  })();

  function denName(key: string, biome: BiomeId, landmark: Landmark | null): string {
    if (landmark) return landmark.name;
    if (key.startsWith("wilds:")) return placeName(key, biome);
    return key;
  }

  /** The previous level's markers, fading out with its terrain (destroyed when the fade ends). */
  let fadingMarkers: Marker[] = [];
  let markerLod: Lod | null = null;
  const markerStats = { rebuilds: 0, reused: 0, created: 0 };
  const markerPool = new KeyedPool<Marker>();
  /** Marker keys that have been drawn with art (bounded; for the blink counter). */
  const hadArt = new Set<string>();
  /** Wild creature textures by species, so a creature walking back into view is drawn at once. */
  const creatureTex = new Map<string, Texture>();
  function dropMarker(m: Marker): void {
    m.dead = true;
    m.sprite.destroy();
  }
  /** Gives an "art" marker its lair texture: at once when painted already, else when it arrives. */
  function applyLair(
    m: Marker,
    key: string,
    biome: BiomeId,
    tier: LairTier,
    tribe: TribeId | null,
    landmark: boolean,
    unclaimed = false,
    onArt?: (r: ImageResult) => void,
  ): void {
    const set = (t: { tex: Texture; r: ImageResult }) => {
      m.sprite.texture = t.tex;
      m.mode = "art";
      m.anchorX = t.r.anchorX ?? 0;
      m.anchorY = t.r.anchorY ?? 0;
      if (t.r.body) m.body = t.r.body;
      onArt?.(t.r);
    };
    const ready = lairReady.get(lairId(key, tier, tribe, landmark, unclaimed));
    if (ready) {
      set(ready);
      return;
    }
    void lairTexture(key, biome, tier, tribe, landmark, unclaimed).then((t) => {
      if (!t || m.dead) return;
      set(t);
      requestRender();
    });
  }

  let placeCache = new Map<string, SitePlacement>();
  let placeVersion = -1;
  let placeSource: MapDataSource | null = null;
  /** Where a site is marked at every zoom (the pin, centre-on-me, search): its lair's anchor. */
  function placeOf(key: string, biome: BiomeId): SitePlacement {
    const v = source?.version ?? -1;
    if (v !== placeVersion || source !== placeSource) {
      placeCache = new Map();
      placeVersion = v;
      placeSource = source;
    }
    const k = `${key}|${biome}`;
    let at = placeCache.get(k);
    if (!at) {
      at = placeSite(features, source, key, biome);
      placeCache.set(k, at);
    }
    return at;
  }
  function rebuildMarkers(): void {
    const lod = shownLod;
    const rect = tileRect(lod === 2 ? 4 : 16);
    const key = `${lod}:${source?.version ?? 0}:${here?.key ?? ""}:${Math.floor(rect.x0 / 8)}:${Math.floor(rect.y0 / 8)}:${Math.floor(rect.x1 / 8)}:${Math.floor(rect.y1 / 8)}`;
    if (key === markerKey) return;
    markerKey = key;
    // Markers are pooled by key (ADR-0075): a lair or landmark that stays in
    // view keeps its sprite and texture, so a rebuild never blanks it for a
    // frame while its art is fetched again (the zoom flicker Mikey saw).
    const levelChanged = markerLod !== null && markerLod !== lod;
    markerLod = lod;
    markerPool.begin(markers.map((m) => [m.rk ?? m.id, m] as const));
    markers = [];
    markerC.removeChildren();
    const take = (rk: string): Marker | undefined => markerPool.take(rk);
    const add = (m: Marker, rk?: string): void => {
      if (rk) m.rk = rk;
      if (levelChanged && m.id !== "here") m.fadeIn = true;
      markers.push(m);
      markerC.addChild(m.sprite);
    };
    const owner = (k: string): TribeId | null => source?.ownerOf(k) ?? null;
    // One placement for the pin at every zoom: the anchor of its site's own lair.
    const hereAt = here ? placeOf(here.key, here.biome) : null;
    // Landmarks: icons in the World and Region views, grand lairs up close.
    for (const l of LANDMARKS) {
      const x = l.x + 0.5;
      const y = l.y + 0.5;
      if (x < rect.x0 - 6 || x > rect.x1 + 6 || y < rect.y0 - 6 || y > rect.y1 + 8) continue;
      const tribe = owner(l.domain);
      const select: AtlasSelection = {
        kind: "den",
        key: l.domain,
        biome: l.biome,
        tribe,
        name: l.name,
        x,
        y,
        landmark: l,
        weight: 1,
      };
      const rk = `lm:${l.domain}|${lod}|${tribe ?? "-"}`;
      const kept = take(rk);
      if (kept) {
        kept.select = select;
        add(kept, rk);
        continue;
      }
      if (lod < 2) {
        const t = landmarkIconTex(l.biome, tribe, lod === 0 ? 0 : 1);
        add(
          {
            id: `lm:${l.domain}`,
            sprite: new Sprite(t.tex),
            wx: x,
            wy: y,
            anchorX: t.ax,
            anchorY: t.ay,
            mode: "fixed",
            select,
            label: {
              text: l.name,
              kind: "city",
              ...(lod === 1 ? { sub: l.domain } : {}),
              prio: 80,
            },
          },
          rk,
        );
      } else {
        // Until its grand lair is painted, the keep shows its Region icon, never nothing.
        const icon = landmarkIconTex(l.biome, tribe, 1);
        const m: Marker = {
          id: `lm:${l.domain}`,
          sprite: new Sprite(icon.tex),
          wx: x,
          wy: y,
          anchorX: icon.ax,
          anchorY: icon.ay,
          mode: "fixed",
          select,
          label: { text: l.name, kind: "city", sub: l.domain, prio: 120 },
        };
        applyLair(m, l.domain, l.biome, 2, tribe, true);
        add(m, rk);
      }
    }
    if (source && lod === 1) {
      // Region: one marker per aggregation cell; a count badge when dense.
      const region = source.getRegion(rect, 1);
      for (const cell of region.cells) {
        let best = 0;
        for (let t = 1; t < 3; t++) if (cell.counts[t]! > cell.counts[best]!) best = t;
        const tribe = (["mossborn", "emberclaw", "tidewalkers"] as const)[best]!;
        const rk = `cell:${cell.col}:${cell.row}|${tribe}|${cell.total}`;
        const kept = take(rk);
        if (kept) {
          add(kept, rk);
          continue;
        }
        add(
          {
            id: `cell:${cell.col}:${cell.row}`,
            sprite: new Sprite(clusterDot(tribe)),
            wx: cell.x,
            wy: cell.y,
            anchorX: 3,
            anchorY: 9,
            mode: "fixed",
            select: null,
            cluster: true,
            ...(cell.total >= 4
              ? { label: { text: String(cell.total), kind: "count" as const, prio: 30 } }
              : {}),
          },
          rk,
        );
      }
    }
    if (source && lod === 1) {
      // Region: a small signpost for each visited place nobody holds (ADR-0077).
      for (const p of source.getRegion(rect, 1).places) {
        // The current site's signpost stands where its lair and the pin do.
        const at = here && p.key === here.key && hereAt ? hereAt : p;
        add({
          id: `vp:${p.key}`,
          sprite: new Sprite(signTex()),
          wx: at.x,
          wy: at.y,
          anchorX: 3,
          anchorY: 9,
          mode: "fixed",
          select: denSelect(p),
          label: { text: p.name ?? "", kind: "den", prio: 22 },
        });
      }
    }
    if (lod === 2) {
      // Hamlets are baked into the terrain; they still answer clicks and carry names.
      for (const pl of features.places) {
        if (pl.x < rect.x0 || pl.x > rect.x1 || pl.y < rect.y0 || pl.y > rect.y1) continue;
        // The name sits on the hamlet's biggest lair; a place whose lairs found
        // no dry, free ground has nothing to name up close.
        const head = hamletLairs(pl, features).reduce<HamletLair | null>(
          (a, h) => (!a || h.tier > a.tier ? h : a),
          null,
        );
        if (head) {
          const f = LAIR_FOOT[head.tier];
          const A = ART_PX[2];
          const rk = `pl:${pl.id}`;
          add(
            take(rk) ?? {
              id: `pl:${pl.id}`,
              sprite: new Sprite(Texture.EMPTY),
              wx: head.x,
              wy: head.y,
              anchorX: 0,
              anchorY: 0,
              mode: "art",
              select: { kind: "hamlet", place: pl, x: head.x, y: head.y },
              label: { text: pl.name, kind: "village", prio: 55 + pl.rank * 5 },
              body: {
                x0: Math.round(-f.hw * A * 0.8),
                y0: Math.round(-f.up * A * 0.6),
                x1: Math.round(f.hw * A * 0.8),
                y1: 6,
              },
            },
            rk,
          );
        }
        const wl = wildlifeAt(pl, features);
        if (wl) {
          const rk = `wl:${pl.id}`;
          const kept = take(rk);
          if (kept) {
            add(kept, rk);
            continue;
          }
          const sp = new Sprite();
          const m: Marker = {
            id: `wl:${pl.id}`,
            sprite: sp,
            wx: wl.x,
            wy: wl.y,
            anchorX: 24,
            anchorY: 46,
            mode: "art",
            // Creature sprites are 48 px; at half size they stand below the
            // trees' crowns, as a wild animal should (Mikey 2026-12-30).
            artScale: 0.5,
            select: null,
          };
          if (wl.flip) sp.scale.x = -1;
          add(m, rk);
          const ready = creatureTex.get(wl.species);
          if (ready) sp.texture = ready;
          else
            void imageTexture(options.art(`art/creatures/${wl.species}.png`)).then((t) => {
              creatureTex.set(wl.species, t);
              if (m.dead) return;
              sp.texture = t;
              requestRender();
            });
        }
      }
      if (source) {
        // Individual dens, spaced so lairs never overlap; crowded ones fold into a badge.
        const placed: { m: Marker; extra: number }[] = [];
        for (const l of denLayout(rect)) {
          const d = { ...l.d, x: l.x, y: l.y };
          const rk = `den:${d.key}|${lairTierOf(d)}|${d.tribe ?? "-"}`;
          const kept = take(rk);
          const m = kept ?? denMarker(d);
          const unclaimed = d.unclaimed === true && !d.tribe;
          if (kept) {
            kept.wx = d.x;
            kept.wy = d.y;
            const sel = denSelect(d);
            kept.select = sel;
            const label = sel.kind === "den" ? sel.name : "";
            kept.label = { text: label, kind: "den", prio: (unclaimed ? 46 : 50) + d.weight * 5 };
          }
          add(m, rk);
          // After the lair is in the scene, so its sparkle draws on top of it (ADR-0077).
          if (kept && unclaimed)
            applyLair(kept, d.key, d.biome, lairTierOf(d), d.tribe, false, true, (r) => {
              if (r.door) addSparkle(d, kept, r.door);
            });
          placed.push({ m, extra: l.extra });
        }
        for (const p of placed)
          if (p.extra > 0) {
            p.m.label = {
              text: `${p.m.label?.text ?? ""} +${p.extra}`,
              kind: "den",
              prio: p.m.label?.prio ?? 50,
            };
          }
        host.dataset.denMarkers = String(placed.length);
      }
    }
    if (here && hereAt) {
      const rk = `here:${here.key}`;
      // Up close the pin's tip stands on the lair's roof, centred on its anchor,
      // so neither the pin nor its label covers the lair or the lair's name below it.
      const lift =
        lod < 2
          ? 0
          : hereAt.landmark
            ? LANDMARK_RISE
            : hereAt.tier !== null
              ? LAIR_FOOT[hereAt.tier].up
              : 0;
      // In Region the tip stands on top of the site's signpost (10 px tall), leaving it visible.
      const onSign =
        lod === 1 && !!source?.visitedPlaces?.().some((p) => p.key === here?.key && p.unclaimed);
      // The lair the Close view drew for this placement (its own, the one it folded into, or the landmark's).
      const perchId = hereAt.landmark ? `lm:${here.key}` : `den:${hereAt.hostKey ?? here.key}`;
      const perch = lod === 2 ? markers.find((m) => m.id === perchId) : undefined;
      const pin = take(rk) ?? {
        id: "here",
        sprite: new Sprite(pinTex),
        wx: hereAt.x,
        wy: hereAt.y - lift,
        anchorX: 7,
        anchorY: onSign ? 19 + 10 : 19,
        mode: "fixed" as const,
        select: {
          kind: "here" as const,
          key: here.key,
          biome: here.biome,
          x: hereAt.x,
          y: hereAt.y,
        },
        label: { text: "You are here", kind: "pin" as const, prio: 200 },
      };
      pin.wx = hereAt.x;
      pin.wy = hereAt.y - lift;
      pin.anchorY = onSign ? 19 + 10 : 19;
      if (perch) pin.perch = perch;
      else delete pin.perch;
      pin.select = { kind: "here", key: here.key, biome: here.biome, x: hereAt.x, y: hereAt.y };
      add(pin, rk);
      host.dataset.hereAt = `${hereAt.x.toFixed(2)},${hereAt.y.toFixed(2)}`;
    }
    // What left the view: on a level change it fades out with the old level's
    // terrain (one cross-fade, never both levels at full strength); otherwise it goes.
    for (const m of fadingMarkers) dropMarker(m);
    fadingMarkers = [];
    fadeMarkerC.removeChildren();
    const reused = markerPool.reused;
    for (const m of markerPool.leftovers()) {
      if (levelChanged && fadeFrom !== null && m.id !== "here") {
        fadingMarkers.push(m);
        fadeMarkerC.addChild(m.sprite);
      } else dropMarker(m);
    }
    host.dataset.markers = String(markers.length);
    host.dataset.markersReused = String(reused);
    markerStats.rebuilds++;
    markerStats.reused += reused;
    markerStats.created += markers.length - reused;
  }

  const dotTex = new Map<TribeId, Texture>();
  function clusterDot(tribe: TribeId): Texture {
    let t = dotTex.get(tribe);
    if (!t) {
      const [r, g, b] = hexRgb(TRIBES[tribe].colour);
      const w = 7;
      const h = 10;
      const data = new Uint8ClampedArray(w * h * 4);
      const set = (x: number, y: number, c: [number, number, number]): void => {
        const i = (y * w + x) * 4;
        data[i] = c[0];
        data[i + 1] = c[1];
        data[i + 2] = c[2];
        data[i + 3] = 255;
      };
      const out: [number, number, number] = [20, 14, 18];
      for (let y = 0; y < h; y++) set(2, y, out);
      for (let y = 0; y < 5; y++) for (let x = 2; x < 7; x++) set(x, y, out);
      for (let y = 1; y < 4; y++) for (let x = 3; x < 6; x++) set(x, y, [r, g, b]);
      set(3, 1, [Math.min(255, r + 60), Math.min(255, g + 60), Math.min(255, b + 60)]);
      for (let y = 4; y < 9; y++) set(3, y, [110, 74, 42]);
      t = canvasTexture(pixelsCanvas(w, h, data));
      dotTex.set(tribe, t);
    }
    return t;
  }

  function denSelect(d: DenPoint): AtlasSelection {
    return {
      kind: "den",
      key: d.key,
      biome: d.biome,
      tribe: d.tribe,
      name: d.name ?? denName(d.key, d.biome, d.landmark),
      x: d.x,
      y: d.y,
      landmark: d.landmark,
      weight: d.weight,
      // The player's own visited site: its domain is known on this device (ADR-0077).
      ...(d.name ? { domain: d.name } : {}),
    };
  }

  function denMarker(d: DenPoint): Marker {
    const sprite = new Sprite();
    const select = denSelect(d);
    const name = select.kind === "den" ? select.name : "";
    const m: Marker = {
      id: `den:${d.key}`,
      sprite,
      wx: d.x,
      wy: d.y,
      anchorX: 0,
      anchorY: 0,
      mode: "art",
      select,
      label: { text: name, kind: "den", prio: (d.unclaimed ? 46 : 50) + d.weight * 5 },
    };
    const unclaimed = d.unclaimed === true && !d.tribe;
    applyLair(m, d.key, d.biome, lairTierOf(d), d.tribe, false, unclaimed, (r) => {
      if (unclaimed && r.door) addSparkle(d, m, r.door);
    });
    return m;
  }

  // ---- unclaimed places (ADR-0077) ----
  let signTexture: Texture | null = null;
  /** Region marker for an unclaimed visited place: a tiny wooden signpost (7 x 10). */
  function signTex(): Texture {
    if (signTexture) return signTexture;
    const rows = [
      "#######",
      "#ppppp#",
      "#pdpdp#",
      "#ppppp#",
      "###w###",
      "..#w#..",
      "..#w#..",
      "..#w#..",
      "..#w#..",
      "..###..",
    ];
    const pal: Record<string, [number, number, number]> = {
      "#": [36, 22, 16],
      p: [200, 152, 90],
      d: [96, 62, 34],
      w: [122, 82, 46],
    };
    const w = 7;
    const h = rows.length;
    const data = new Uint8ClampedArray(w * h * 4);
    rows.forEach((row, y) => {
      for (let x = 0; x < w; x++) {
        const c = pal[row[x]!];
        if (!c) continue;
        const i = (y * w + x) * 4;
        data.set([c[0], c[1], c[2], 255], i);
      }
    });
    signTexture = canvasTexture(pixelsCanvas(w, h, data));
    return signTexture;
  }

  /** Three twinkle frames of a faint 4-point sparkle (7 x 7). */
  const sparkleFrames: Texture[] = [0, 1, 2].map((f) => {
    const w = 7;
    const data = new Uint8ClampedArray(w * w * 4);
    const put = (x: number, y: number, c: [number, number, number], a: number): void =>
      data.set([c[0], c[1], c[2], a], (y * w + x) * 4);
    const core: [number, number, number] = [255, 248, 214];
    const arm: [number, number, number] = [240, 200, 96];
    put(3, 3, core, 230);
    const reach = f + 1;
    for (let k = 1; k <= reach; k++) {
      const a = k === reach ? 150 : 210;
      put(3 + k, 3, arm, a);
      put(3 - k, 3, arm, a);
      put(3, 3 + k, arm, a);
      put(3, 3 - k, arm, a);
    }
    return canvasTexture(pixelsCanvas(w, w, data));
  });
  let sparkles: { s: Sprite; phase: number }[] = [];
  let sparkleTimer = 0;
  function addSparkle(d: DenPoint, lair: Marker, door: { x: number; y: number }): void {
    const phase = hashString(`spark:${d.key}`) % 6;
    const s = new Sprite(sparkleFrames[reducedMotion ? 1 : phase % 3]!);
    s.alpha = 0.8;
    const m: Marker = {
      id: `sp:${d.key}`,
      sprite: s,
      wx: lair.wx,
      wy: lair.wy,
      anchorX: lair.anchorX - door.x + 3,
      anchorY: lair.anchorY - door.y + 3,
      mode: "art",
      select: null,
    };
    markers.push(m);
    markerC.addChild(s);
    sparkles.push({ s, phase });
    ensureSparkleTimer();
  }
  /** A slow twinkle (about 3 steps a second) only while sparkles are on screen; none with reduced motion. */
  function ensureSparkleTimer(): void {
    if (reducedMotion || sparkleTimer) return;
    let step = 0;
    sparkleTimer = window.setInterval(() => {
      sparkles = sparkles.filter((p) => !p.s.destroyed);
      if (!sparkles.length) {
        window.clearInterval(sparkleTimer);
        sparkleTimer = 0;
        return;
      }
      if (document.hidden || shownLod !== 2) return;
      step++;
      for (const p of sparkles) {
        const f = (step + p.phase) % 6;
        p.s.texture = sparkleFrames[f < 3 ? f : 5 - f]!;
        p.s.alpha = f === 0 ? 0.45 : 0.8;
      }
      requestRender();
    }, 320);
  }

  function markerScale(m: Marker): number {
    if (m.mode === "fixed") return 2;
    return (cam.scale / ART_PX[2]) * (m.artScale ?? 1);
  }

  // ---- labels ----
  const labelCache = new Map<string, { tex: Texture; w: number; h: number }>();
  function labelTex(
    text: string,
    kind: LabelKind,
    sub?: string,
  ): { tex: Texture; w: number; h: number } {
    const id = `${kind}|${text}|${sub ?? ""}`;
    let t = labelCache.get(id);
    if (!t) {
      const r = renderLabel(text, kind, sub);
      t = { tex: canvasTexture(r.canvas), w: r.w, h: r.h };
      if (labelCache.size > 800) {
        for (const v of labelCache.values()) v.tex.destroy(true);
        labelCache.clear();
      }
      labelCache.set(id, t);
    }
    return t;
  }

  function screenOf(x: number, y: number): { x: number; y: number } {
    return { x: x * cam.scale + cam.offsetX, y: y * cam.scale + cam.offsetY };
  }

  function layout(): void {
    const lod = shownLod;
    for (let l = 0; l < 3; l++) {
      const root = lodRoot[l]!;
      if (!root.visible) continue;
      const k = cam.scale / ART_PX[l as Lod];
      root.scale.set(k);
      root.position.set(Math.round(cam.offsetX), Math.round(cam.offsetY));
    }
    worldC.scale.set(cam.scale);
    worldC.position.set(Math.round(cam.offsetX), Math.round(cam.offsetY));
    rebuildMarkers();
    placeHearts(lod);
    const v = view();
    const reqs: LabelReq[] = [];
    const place = (m: Marker): { x: number; y: number; s: number } => {
      if (m.perch?.body) {
        // Tip on the roof: the top of the lair's drawn body, centred on its anchor.
        const pr = m.perch;
        const rise = ((pr.anchorY - (pr.body?.y0 ?? 0)) / ART_PX[2]) * (pr.artScale ?? 1);
        m.wx = pr.wx;
        m.wy = pr.wy - rise - 0.05;
      }
      const p = screenOf(m.wx, m.wy);
      const s = markerScale(m);
      m.sprite.scale.set(m.sprite.scale.x < 0 ? -s : s, s);
      const ax = m.sprite.scale.x < 0 ? -m.anchorX : m.anchorX;
      m.sprite.position.set(
        Math.round(p.x - (m.sprite.scale.x < 0 ? -1 : 1) * ax * s),
        Math.round(p.y - m.anchorY * s),
      );
      if (m.sprite.scale.x < 0) m.sprite.position.x = Math.round(p.x + m.anchorX * s);
      m.sprite.visible = p.x > -400 && p.y > -400 && p.x < v.width + 400 && p.y < v.height + 400;
      return { ...p, s };
    };
    // One cross-fade per level change: the old level's markers fade out as the
    // new level's fade in, in step with the terrain (lodRoot alpha).
    let blankNow = 0;
    const fadeT = fadeFrom !== null ? lodRoot[shownLod]!.alpha : 1;
    if (fadeFrom === null && fadingMarkers.length) {
      for (const m of fadingMarkers) dropMarker(m);
      fadingMarkers = [];
      fadeMarkerC.removeChildren();
    }
    for (const m of fadingMarkers) place(m);
    fadeMarkerC.alpha = 1 - fadeT;
    for (const m of markers) {
      const { x: px, y: py, s } = place(m);
      const p = { x: px, y: py };
      m.sprite.alpha = m.fadeIn && fadeFrom !== null ? fadeT : 1;
      // A lair, keep or creature that was drawn and is now on screen with no art
      // is a blink (playtest gate, ADR-0075); first-time pop-in is not.
      if (m.sprite.visible && !m.id.startsWith("pl:")) {
        const rk = m.rk ?? m.id;
        if (m.sprite.texture !== Texture.EMPTY) hadArt.add(rk);
        else if (hadArt.has(rk)) blankNow++;
      }
      if (m.label && m.sprite.visible) {
        const iconW =
          m.mode === "fixed"
            ? (m.sprite.texture.width || 10) * s
            : (m.body ? m.body.x1 - m.body.x0 : 40) * s;
        const iconH =
          m.mode === "fixed"
            ? (m.sprite.texture.height || 10) * s
            : (m.body ? m.body.y1 - m.body.y0 : 30) * s;
        const icon: Box =
          m.label.kind === "count"
            ? [p.x - 2, p.y - 18, 4, 4]
            : [p.x - iconW / 2, p.y - iconH, iconW, iconH + 2];
        if (m.label.kind === "pin")
          reqs.push({
            id: m.id,
            text: m.label.text,
            kind: "pin",
            x: p.x,
            // Above the pin's head, wherever its tip stands.
            y: p.y - m.anchorY * s - 14,
            prio: 200,
            fixed: true,
          });
        else if (lod === 2 && m.label.kind !== "count")
          reqs.push({
            id: m.id,
            text: m.label.text,
            ...(m.label.sub ? { sub: m.label.sub } : {}),
            kind: m.label.kind,
            x: p.x,
            y: p.y + 4,
            prio: m.label.prio,
            icon: [p.x - iconW / 2, p.y - iconH, iconW, iconH],
            below: true,
          });
        else
          reqs.push({
            id: m.id,
            text: m.label.text,
            ...(m.label.sub ? { sub: m.label.sub } : {}),
            kind: m.label.kind,
            x: p.x,
            y: p.y - iconH / 2,
            prio: m.label.prio,
            icon,
          });
      }
    }
    if (blankNow > 0) perf.blankMarkerFrames++;
    if (hadArt.size > 4000) hadArt.clear();
    if (lod === 0) {
      for (const b of WORLD_BIOMES) {
        const [title, sub, x, y] = BIOME_TITLE[b];
        const p = screenOf(x, y);
        reqs.push({
          id: `bt:${b}`,
          text: title,
          kind: "biome",
          x: p.x,
          y: p.y,
          prio: 100,
          fixed: true,
        });
        reqs.push({
          id: `bs:${b}`,
          text: sub,
          kind: "biomeSub",
          x: p.x,
          y: p.y + (cam.scale < 4 ? 16 : cam.scale < 5.5 ? 23 : 30),
          prio: 99,
          fixed: true,
        });
      }
      for (const [t, x, y] of SEAS) {
        const p = screenOf(x, y);
        reqs.push({ id: `sea:${t}`, text: t, kind: "sea", x: p.x, y: p.y, prio: 60, fixed: true });
      }
    }
    if (lod === 1) {
      for (const pl of features.places) {
        const p = screenOf(pl.x, pl.y);
        if (p.x < -50 || p.y < -50 || p.x > v.width + 50 || p.y > v.height + 50) continue;
        reqs.push({
          id: `pl:${pl.id}`,
          text: pl.name,
          kind: "village",
          x: p.x,
          y: p.y - 4,
          prio: 40 + pl.rank * 10,
          icon: [p.x - 10, p.y - 10, 20, 12],
        });
      }
    }
    const obstacles: Box[] = [...(options.blocked?.() ?? []), ...heartBoxes()];
    if (lod === 2) {
      // Close view: labels keep off every lair and creature, not only their own,
      // and only the dens nearest the middle of the screen get a name (ADR-0049).
      const s = cam.scale / ART_PX[2];
      for (const pl of features.places) {
        for (const h of hamletLairs(pl, features)) {
          const p = screenOf(h.x, h.y);
          if (p.x < -200 || p.y < -200 || p.x > v.width + 200 || p.y > v.height + 200) continue;
          const hw = [24, 30, 36][h.tier]! * s;
          const hh = [36, 44, 54][h.tier]! * s;
          obstacles.push([p.x - hw, p.y - hh, hw * 2, hh + 6 * s]);
        }
        const wl = wildlifeAt(pl, features);
        if (wl) {
          const p = screenOf(wl.x, wl.y);
          obstacles.push([p.x - 11 * s, p.y - 22 * s, 22 * s, 23 * s]);
        }
      }
      const dens = reqs
        .filter((r) => r.kind === "den")
        .sort(
          (a, b) =>
            Math.hypot(a.x - v.width / 2, a.y - v.height / 2) -
            Math.hypot(b.x - v.width / 2, b.y - v.height / 2),
        );
      const keep = new Set(dens.slice(0, CLOSE_DEN_LABELS).map((r) => r.id));
      for (let i = reqs.length - 1; i >= 0; i--)
        if (reqs[i]!.kind === "den" && !keep.has(reqs[i]!.id)) reqs.splice(i, 1);
    }
    // Biome titles scale with the fit (issue #246): at a small window the
    // whole-world zoom is ~3 and a fixed 2x title is as wide as its island.
    const labelScale = (kind: LabelKind): number =>
      kind === "biome" || kind === "biomeSub" || kind === "sea"
        ? cam.scale < 4
          ? 1
          : cam.scale < 5.5
            ? 1.5
            : LABEL_SCALE
        : LABEL_SCALE;
    const measure = (r: LabelReq) => {
      const t = labelTex(r.text, r.kind, r.sub);
      const s = labelScale(r.kind);
      return { w: t.w * s, h: t.h * s };
    };
    const placed = placeLabels(reqs, measure, { w: v.width, h: v.height }, obstacles);
    labelC.removeChildren();
    const byId = new Map(reqs.map((r) => [r.id, r]));
    for (const p of placed) {
      const r = byId.get(p.id);
      if (!r) continue;
      const s = new Sprite(labelTex(r.text, r.kind, r.sub).tex);
      s.scale.set(labelScale(r.kind));
      s.position.set(p.x, p.y);
      labelC.addChild(s);
    }
    host.dataset.labels = String(placed.length);
    // Weather glyphs only in the World view.
    glyphC.visible = layers.weather && lod === 0;
    // Glyphs keep off the placed labels (a sun sat on "THE REEF"; ADR-0059).
    const groups: Box[] = skyGlyphs.map(({ glyph, sprites }) => {
      const p = screenOf(glyph.x + 0.5, glyph.y + 0.5);
      return [p.x - 32, p.y - 16, sprites.length * 34 - 2, 32];
    });
    const spots =
      lod === 0
        ? placeGlyphs(
            groups,
            [
              // Labels with a little air around them, and the den icons.
              ...placed.map((q) => [q.x - 20, q.y - 8, q.w + 40, q.h + 16] as Box),
              ...reqs.flatMap((r) => (r.icon ? [r.icon] : [])),
            ],
            { w: v.width, h: v.height },
          )
        : groups.map((g) => [g[0], g[1]] as [number, number]);
    skyGlyphs.forEach(({ sprites }, k) => {
      const [gx, gy] = spots[k]!;
      sprites.forEach((sprite, i) => {
        sprite.position.set(Math.round(gx + i * 34), Math.round(gy));
      });
    });
    blightG.visible = layers.blight;
    heartC.visible = layers.blight;
  }

  // ---- input ----
  const canvas = app.canvas;
  canvas.tabIndex = 0;
  let drag: { x: number; y: number; id: number; moved: number } | null = null;
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function hitMarker(x: number, y: number): Marker | null {
    let best: Marker | null = null;
    for (const m of markers) {
      if (!m.select && !m.cluster) continue;
      const p = screenOf(m.wx, m.wy);
      const s = markerScale(m);
      const b =
        m.body ??
        (m.mode === "fixed"
          ? {
              x0: -m.anchorX - 2,
              y0: -m.anchorY - 2,
              x1: (m.sprite.texture.width || 8) - m.anchorX + 2,
              y1: (m.sprite.texture.height || 8) - m.anchorY + 2,
            }
          : null);
      if (!b) continue;
      const bx0 = m.body ? p.x + (b.x0 - m.anchorX) * s : p.x + b.x0 * s;
      const by0 = m.body ? p.y + (b.y0 - m.anchorY) * s : p.y + b.y0 * s;
      const bx1 = m.body ? p.x + (b.x1 - m.anchorX) * s : p.x + b.x1 * s;
      const by1 = m.body ? p.y + (b.y1 - m.anchorY) * s : p.y + b.y1 * s;
      if (m.id.startsWith("pl:")) {
        // Hamlet bodies are given relative to the place point.
        if (
          x >= p.x + b.x0 * s &&
          x <= p.x + b.x1 * s &&
          y >= p.y + b.y0 * s &&
          y <= p.y + b.y1 * s &&
          (!best || m.wy > best.wy)
        )
          best = m;
        continue;
      }
      if (
        x >= bx0 &&
        x <= bx1 &&
        y >= by0 &&
        y <= by1 &&
        (!best || m.wy > best.wy || best.id.startsWith("pl:"))
      )
        best = m;
    }
    return best;
  }

  function hoverAt(x: number, y: number): MapHover | null {
    const w = screenToWorld(cam, x, y);
    const tileX = Math.floor(w.x);
    const tileY = Math.floor(w.y);
    if (tileX < 0 || tileY < 0 || tileX >= WORLD_WIDTH || tileY >= WORLD_HEIGHT) return null;
    const i = tileY * WORLD_WIDTH + tileX;
    const code = world.biome[i] ?? 255;
    const terrain = world.terrain[i] ?? 0;
    const dry = terrain >= 3;
    const biomeId = dry && code !== 255 ? (WORLD_BIOMES[code] ?? null) : null;
    const near = LANDMARKS.find((l) => Math.abs(l.x - tileX) <= 1 && Math.abs(l.y - tileY) <= 1);
    const heart = heartAt(x, y);
    return {
      tileX,
      tileY,
      biome: biomeId ? BIOMES[biomeId].name : null,
      biomeId,
      explored: fog
        ? isRevealed(fog, Math.floor(tileX / FOG_CELL_TILES), Math.floor(tileY / FOG_CELL_TILES))
        : false,
      landmark: near ? `${near.name} (${near.domain})` : null,
      heart: heart ? heartHoverText(heart) : null,
    };
  }

  canvas.addEventListener("pointerdown", (e) => {
    drag = { ...local(e), id: e.pointerId, moved: 0 };
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic or already-released pointers cannot be captured; dragging still works.
    }
    anim = null;
    wheel = null;
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = local(e);
    if (drag && drag.id === e.pointerId) {
      const dx = p.x - drag.x;
      const dy = p.y - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      drag.x = p.x;
      drag.y = p.y;
      setCamera({ ...cam, offsetX: cam.offsetX + dx, offsetY: cam.offsetY + dy });
    } else {
      canvas.style.cursor = hitMarker(p.x, p.y) ? "pointer" : "grab";
    }
    options.onHover?.(hoverAt(p.x, p.y));
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const p = local(e);
    if (drag.moved < 5) {
      const hit = hitMarker(p.x, p.y);
      if (hit?.cluster) animateTo(hit.wx, hit.wy, LEVEL_ZOOM.close);
      else options.onSelect?.(hit?.select ?? null);
    }
    drag = null;
  });
  canvas.addEventListener("pointercancel", () => {
    drag = null;
  });
  canvas.addEventListener("pointerleave", () => options.onHover?.(null));
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const p = local(e);
      wheelZoom(wheelFactor(e.deltaY, e.deltaMode), p.x, p.y);
    },
    { passive: false },
  );
  canvas.addEventListener("dblclick", (e) => {
    const p = local(e);
    const min = fit().scale;
    const target = nextZoomStop(cam.scale, 1, min);
    const w = screenToWorld(cam, p.x, p.y);
    animateTo(w.x, w.y, target, 300);
  });
  canvas.addEventListener("keydown", (e) => {
    const step = 64;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const mv = moves[e.key];
    if (mv) setCamera({ ...cam, offsetX: cam.offsetX + mv[0], offsetY: cam.offsetY + mv[1] });
    else if (e.key === "+" || e.key === "=") api.zoomStep(1);
    else if (e.key === "-") api.zoomStep(-1);
    else return;
    e.preventDefault();
  });
  app.renderer.on("resize", () => {
    // A fitted whole-world view stays fitted at the new size (issue #246:
    // shrinking the window must not slide the islands back under the panels).
    if (fitted) cam = fit();
    setCamera(cam);
  });

  // ---- living-world layer (ADR-0073) ----
  // One ~8 fps timer drives everything that moves on its own: the Blight's
  // slow breathe (cached geometry, no redraw) and the ambient canvas over the
  // chunks (weather, lights, smoke, fireflies, villagers). It runs only while
  // the tab is visible and motion is allowed, and sleeps a minute after input.
  const ambientCanvas = reducedMotion ? null : document.createElement("canvas");
  if (ambientCanvas) {
    ambientCanvas.dataset.ambient = "";
    Object.assign(ambientCanvas.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      pointerEvents: "none",
      imageRendering: "pixelated",
    });
    canvas.after(ambientCanvas);
  }
  const grid = {
    width: world.width,
    height: world.height,
    terrain: world.terrain,
    zone: zoneGrid(world.width, world.height, world.terrain, world.biome),
    biomes: WORLD_BIOMES,
  };
  let skyPhases: Readonly<Partial<Record<BiomeId, PhaseId>>> = {};
  let skyWeather: Readonly<Partial<Record<BiomeId, WeatherIcon>>> = {};
  let bustle: Readonly<Partial<Record<BiomeId, number>>> = {};
  let sceneKey = "";
  /** Bumped when the den data changes, so the lairs in view are gathered again. */
  let sceneData = 0;
  let sceneLairs: AmbientLair[] = [];
  let scenePaths: { x: number; y: number }[][] = [];
  let ambientDrawn = false;
  const blightMoves = () => layers.blight && (blightCells.length > 0 || hearts.length > 0);
  const ambientOn = () => ambientCanvas !== null && ambientEnabled(shownLod, reducedMotion);
  function sceneFor(rect: TileRect): void {
    // Lairs and paths change only with the view; gather them once per rect.
    // Snapped to a 6-tile grid with a margin, so panning and zoom tweens reuse it.
    const g = 6;
    const near = {
      x0: Math.floor(rect.x0 / g) * g - g,
      y0: Math.floor(rect.y0 / g) * g - g,
      x1: Math.ceil(rect.x1 / g) * g + g,
      y1: Math.ceil(rect.y1 / g) * g + g,
    };
    const key = `${shownLod}:${near.x0}:${near.y0}:${near.x1}:${near.y1}:${sceneData}`;
    if (key === sceneKey) return;
    sceneKey = key;
    sceneLairs = [];
    scenePaths = [];
    if (shownLod !== 2) return;
    const laid = denLayout(near);
    const dens = laid.map((l) => ({ x: l.x, y: l.y, tier: l.tier }));
    for (const p of features.places) {
      if (p.x < near.x0 - 3 || p.x > near.x1 + 3 || p.y < near.y0 - 3 || p.y > near.y1 + 3)
        continue;
      for (const h of hamletLairs(p, features)) sceneLairs.push({ ...h, biome: p.biome });
    }
    for (const d of laid) sceneLairs.push({ x: d.x, y: d.y, tier: d.tier, biome: d.d.biome });
    scenePaths = lairSpurs(features, dens, near).map((pts) => [...pts]);
    for (const r of features.roads) {
      if (r.kind === "ferry") continue;
      const pts = closeRoadPts(r, features);
      // Road stretches in view, cut into walks of ~4 tiles.
      let run: { x: number; y: number }[] = [];
      for (const p of pts) {
        const inside = p.x > near.x0 && p.x < near.x1 && p.y > near.y0 && p.y < near.y1;
        if (inside) run.push(p);
        if ((!inside || run.length >= 16) && run.length) {
          if (run.length > 4) scenePaths.push(run);
          run = [];
        }
      }
      if (run.length > 4) scenePaths.push(run);
    }
  }
  function drawAmbient(): void {
    if (!ambientCanvas) return;
    const t0 = performance.now();
    const ctx = ambientCanvas.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const v = view();
    const w = Math.round(v.width * dpr);
    const h = Math.round(v.height * dpr);
    if (ambientCanvas.width !== w || ambientCanvas.height !== h) {
      ambientCanvas.width = w;
      ambientCanvas.height = h;
    }
    // While chunks paint, the workers need the CPU more than the rain does:
    // the layer steps aside until the view has loaded.
    if (!ambientOn() || host.dataset.chunksPending !== "0") {
      if (ambientDrawn) ctx.clearRect(0, 0, w, h);
      ambientDrawn = false;
      host.dataset.ambientDots = "0";
      return;
    }
    const rect = tileRect();
    sceneFor(rect);
    const now = Date.now();
    const scene: AmbientScene = {
      lod: shownLod,
      rect,
      hour: Math.floor(now / 3_600_000),
      t: now,
      phases: skyPhases,
      weather: layers.weather ? skyWeather : {},
      bustle: (b) => bustle[b] ?? DEFAULT_BUSTLE,
      lairs: sceneLairs,
      places: shownLod === 1 ? features.places : [],
      paths: scenePaths,
    };
    const dots = ambientDots(scene, grid);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;
    const wash = phaseWash(viewPhase(scene, grid));
    if (wash) {
      ctx.globalAlpha = wash.a;
      ctx.fillStyle = wash.c;
      ctx.fillRect(0, 0, w, h);
    }
    const art = (cam.scale / ART_PX[shownLod]) * dpr; // device px per art px
    const ox = cam.offsetX * dpr;
    const oy = cam.offsetY * dpr;
    const tile = cam.scale * dpr;
    for (const d of dots) {
      ctx.globalAlpha = d.a;
      ctx.fillStyle = d.c;
      const x = Math.round(ox + d.x * tile);
      const y = Math.round(oy + d.y * tile);
      ctx.fillRect(x, y, Math.max(1, Math.round(d.w * art)), Math.max(1, Math.round(d.h * art)));
    }
    ctx.globalAlpha = 1;
    ambientDrawn = true;
    host.dataset.ambientDots = String(dots.length);
    perf.ambientMs = Math.max(perf.ambientMs, performance.now() - t0);
  }
  const loop = new AmbientLoop(
    () => {
      if (blightMoves()) {
        const now = performance.now();
        blightG.alpha = 0.8 + 0.2 * Math.sin((now / 1600) * Math.PI * 2);
        // The hearts' cores glow a little brighter and dimmer, a slow heartbeat
        // (ADR-0079; the loop itself is off under reduced motion).
        const glow = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin((now / 1100) * Math.PI * 2));
        for (const v of heartViews) if (v.glow) v.glow.alpha = glow;
        requestRender();
      } else if (ambientOn()) drawAmbient();
      host.dataset.ambientLoop = "1";
    },
    () => !reducedMotion && (blightMoves() || ambientOn()),
    {
      now: () => performance.now(),
      hidden: () => document.hidden,
      setInterval: (fn, ms) => window.setInterval(fn, ms),
      clearInterval: (id) => window.clearInterval(id),
    },
  );
  const onVisibility = () => {
    loop.update();
    if (!loop.running) host.dataset.ambientLoop = "0";
  };
  document.addEventListener("visibilitychange", onVisibility);
  for (const type of ["pointerdown", "pointermove", "wheel", "keydown"] as const)
    canvas.addEventListener(type, () => loop.poke(), { passive: true });

  function drawBlight(): void {
    blightG.clear();
    for (const cell of blightCells)
      blightG
        .rect(cell.x, cell.y, FOG_CELL_TILES, FOG_CELL_TILES)
        .fill({ color: cell.depth >= 3 ? 0x4a145f : 0x7a2a9e, alpha: fogAlpha(cell, 0, true) });
    buildHearts();
    loop.update();
  }

  // ---- Blight Hearts (ADR-0079) ----
  type HeartTex = { tex: Texture; art: HeartArt; top: number };
  const heartTex = new Map<string, HeartTex>();
  function heartTexture(key: string, make: () => HeartArt): HeartTex {
    let t = heartTex.get(key);
    if (!t) {
      const art = make();
      t = { tex: canvasTexture(pixelsCanvas(art.w, art.h, art.data)), art, top: heartTop(art) };
      heartTex.set(key, t);
    }
    return t;
  }
  function buildHearts(): void {
    for (const v of heartViews) {
      v.body.destroy();
      v.glow?.destroy();
      v.bar.destroy();
    }
    heartC.removeChildren();
    heartViews = hearts.map((h) => {
      const body = new Sprite(Texture.EMPTY);
      const glow = h.broken ? null : new Sprite(Texture.EMPTY);
      const bar = new Graphics();
      bar.rect(0, 0, HEART_BAR.w, HEART_BAR.h).fill({ color: 0x1a0624 });
      bar
        .rect(1, 1, Math.max(0, Math.round((HEART_BAR.w - 2) * h.hpShare)), HEART_BAR.h - 2)
        .fill({ color: 0xe04060 });
      heartC.addChild(body, ...(glow ? [glow] : []), bar);
      return { h, body, glow, bar, box: null };
    });
    heartLook = null;
  }
  function placeHearts(lod: Lod): void {
    if (!heartViews.length) return;
    const look: HeartLook = lod === 2 ? "close" : lod === 1 ? "region" : "world";
    if (look !== heartLook) {
      heartLook = look;
      for (const v of heartViews) {
        v.body.texture = heartTexture(`${look}:${v.h.broken ? 1 : 0}`, () =>
          heartArt(look, v.h.broken),
        ).tex;
        if (v.glow)
          v.glow.texture =
            look === "world"
              ? Texture.EMPTY
              : heartTexture(`${look}:glow`, () => heartGlow(look)).tex;
      }
    }
    // Close: map scale (tree scale). Region and World: a constant 2x icon.
    const k = look === "close" ? cam.scale / ART_PX[2] : 2;
    const v0 = view();
    for (const v of heartViews) {
      const { art, top } = heartTexture(`${look}:${v.h.broken ? 1 : 0}`, () =>
        heartArt(look, v.h.broken),
      );
      const p = screenOf(v.h.x, v.h.y);
      const x = Math.round(p.x - art.anchorX * k);
      const y = Math.round(p.y - art.anchorY * k);
      const on = p.x > -200 && p.y > -200 && p.x < v0.width + 200 && p.y < v0.height + 200;
      for (const s of v.glow ? [v.body, v.glow] : [v.body]) {
        s.scale.set(k);
        s.position.set(x, y);
        s.visible = on;
      }
      const y0 = y + top * k;
      v.box = on ? [x, y0, art.w * k, (art.h - top) * k] : null;
      // HP bar: Region and Close only, a few pixels above the sprite, never for a broken heart.
      v.bar.visible = on && look !== "world" && !v.h.broken;
      v.bar.position.set(Math.round(p.x - HEART_BAR.w / 2), Math.round(y0) - HEART_BAR.h - 3);
    }
  }
  function heartBoxes(): Box[] {
    const out: Box[] = [];
    if (!layers.blight) return out;
    for (const v of heartViews)
      if (v.box) out.push([v.box[0], v.box[1] - 8, v.box[2], v.box[3] + 8]);
    return out;
  }
  function heartAt(x: number, y: number): HeartMarker | null {
    if (!layers.blight) return null;
    for (const v of heartViews) {
      const b = v.box;
      if (b && x >= b[0] && x <= b[0] + b[2] && y >= b[1] - 8 && y <= b[1] + b[3]) return v.h;
    }
    return null;
  }

  function centreOnWorld(): void {
    cam = fit();
    setCamera(cam);
  }

  host.append(minimap);
  host.dataset.mapDetail = LOD_NAMES[shownLod];
  host.dataset.mapLod = String(shownLod);
  centreOnWorld();

  function resetWorld(): void {
    // Land exactly on the inset-aware fit, not just its scale: the offset
    // is what keeps the islands clear of the overlays.
    const v = view();
    const f = fit();
    const c = screenToWorld(f, v.width / 2, v.height / 2);
    animateTo(c.x, c.y, f.scale, 380);
  }

  const api: AtlasView = {
    features,
    setFog(next) {
      fog = next;
      fogVersion++;
      pool.setFog(
        fogField(next.cols, next.rows, FOG_CELL_TILES, (c, r) => isRevealed(next, c, r)),
        fogVersion,
      );
      scheduleChunks();
    },
    setBustle(next) {
      bustle = next;
      requestRender();
    },
    setSky(phases, glyphs, weather) {
      skyPhases = phases;
      skyWeather = weather ?? {};
      loop.update();
      // Tint only land and beaches: open water keeps its own colour.
      const px = skyPixels(world, phases);
      for (let i = 0; i < world.width * world.height; i++)
        px[i * 4 + 3] = (world.terrain[i] ?? 0) < 3 ? 0 : Math.round((px[i * 4 + 3] ?? 0) * 0.45);
      const tex = canvasTexture(pixelsCanvas(world.width, world.height, px), true);
      const prev = skySprite.texture;
      skySprite.texture = tex;
      if (prev && prev !== Texture.EMPTY) prev.destroy(true);
      void Promise.all(
        glyphs.map(async (glyph) => ({
          glyph,
          sprites: (await Promise.all(glyph.icons.map((src) => imageTexture(src)))).map((t) => {
            const s = new Sprite(t);
            s.width = 32;
            s.height = 32;
            return s;
          }),
        })),
      )
        .then((built) => {
          glyphC.removeChildren();
          skyGlyphs = built;
          for (const { sprites } of built) glyphC.addChild(...sprites);
          host.dataset.skyGlyphs = String(built.length);
          requestRender();
        })
        .catch(() => undefined);
      requestRender();
    },
    setData(next) {
      source = next;
      sceneData++;
      markerKey = "";
      const cells = next.getRegion({ x0: 0, y0: 0, x1: WORLD_WIDTH, y1: WORLD_HEIGHT }, 0).cells;
      territoryVersion++;
      pool.setTerritory(influenceFrom(cells), territoryVersion);
      scheduleChunks();
      requestRender();
    },
    setBlight(cells, next) {
      blightCells = cells;
      hearts = next;
      drawBlight();
      host.dataset.blightCells = String(cells.length);
      host.dataset.blightHearts = String(next.length);
      requestRender();
    },
    placeOf(key, biome) {
      const at = placeOf(key, biome);
      return { x: at.x, y: at.y };
    },
    setHere(pin) {
      here = pin;
      markerKey = "";
      requestRender();
    },
    setLayers(next) {
      Object.assign(layers, next);
      scheduleChunks();
      requestRender();
    },
    zoomStep(dir) {
      const v = view();
      const min = fit().scale;
      const c = screenToWorld(cam, v.width / 2, v.height / 2);
      animateTo(c.x, c.y, nextZoomStop(cam.scale, dir, min), 260);
    },
    zoomToLevel(level) {
      const v = view();
      if (level === "world") {
        resetWorld();
        return;
      }
      const c = screenToWorld(cam, v.width / 2, v.height / 2);
      animateTo(c.x, c.y, Math.max(fit().scale, LEVEL_ZOOM[level]), 380);
    },
    flyTo(x, y, zoom) {
      animateTo(x, y, zoom ?? LEVEL_ZOOM.close, 520);
    },
    reset: resetWorld,
    refitIfFitted() {
      if (!fitted) return;
      const f = fit();
      if (
        Math.abs(cam.scale - f.scale) < 0.001 &&
        Math.abs(cam.offsetX - f.offsetX) < 0.6 &&
        Math.abs(cam.offsetY - f.offsetY) < 0.6
      )
        return;
      cam = f;
      setCamera(cam);
    },
    detail: () => LOD_NAMES[shownLod],
    camera() {
      const v = view();
      const a = screenToWorld(cam, 0, 0);
      return {
        zoom: cam.scale,
        x0: a.x,
        y0: a.y,
        width: v.width / cam.scale,
        height: v.height / cam.scale,
      };
    },
    project: screenOf,
    stats() {
      return {
        firstFrameMs: Math.round(perf.firstFrameMs),
        featuresMs: Math.round(perf.featuresMs),
        chunksPainted: pool.stats.painted,
        chunkCacheHits: perf.cacheHits,
        chunkPaintAvgMs: pool.stats.painted
          ? Math.round(pool.stats.totalMs / pool.stats.painted)
          : 0,
        chunkPaintMaxMs: Math.round(pool.stats.maxMs),
        frames: perf.frames,
        frameAvgMs: perf.frames ? Math.round((perf.frameMsTotal / perf.frames) * 100) / 100 : 0,
        frameMaxMs: Math.round(perf.frameMsMax * 100) / 100,
        workers: size,
        chunksCached: chunks.size,
        chunksLoading: [...chunks.values()].filter((e) => e.state === "loading").length,
        neededLoading: [...needed].filter((k) => chunks.get(k)?.state === "loading").length,
        neededMissing: [...needed].filter((k) => !chunks.has(k)).length,
        needed: needed.size,
        queue: pool.queued(),
        fading: fadeFrom !== null ? 1 : 0,
        blankMarkerFrames: perf.blankMarkerFrames,
        markerRebuilds: markerStats.rebuilds,
        markersReused: markerStats.reused,
        markersCreated: markerStats.created,
        ambientMsMax: Math.round(perf.ambientMs * 100) / 100,
      };
    },
    markerInfo(id) {
      const m = markers.find((k) => k.id === id) ?? fadingMarkers.find((k) => k.id === id);
      if (!m) return null;
      return {
        alpha: m.sprite.alpha * (fadingMarkers.includes(m) ? fadeMarkerC.alpha : 1),
        visible: m.sprite.visible,
        art: m.sprite.texture !== Texture.EMPTY,
        mode: m.mode,
        fading: fadingMarkers.includes(m),
      };
    },
    markersOnScreen() {
      const v = view();
      return markers
        .filter((m) => m.select)
        .map((m) => ({ id: m.id, ...screenOf(m.wx, m.wy) }))
        .filter((p) => p.x > 0 && p.y > 0 && p.x < v.width && p.y < v.height);
    },
    destroy() {
      loop.stop();
      document.removeEventListener("visibilitychange", onVisibility);
      pool.destroy();
      app.destroy(true, { children: true, texture: true });
    },
  };
  return api;
}
