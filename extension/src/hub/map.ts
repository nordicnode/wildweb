// CSP-safe PixiJS (ADR-0028): this module swaps Pixi's generated-code paths
// (new Function) for plain polyfills, so the renderer runs under the MV3
// extension CSP, which forbids eval. The Vite build also strips the original
// generators from the bundle (see vite.config.ts).
import "pixi.js/unsafe-eval";
import {
  BIOMES,
  type BiomeId,
  generateWorld,
  LANDMARKS,
  type PhaseId,
  sampleWorldTile,
  TERRAIN,
  TRIBES,
  WORLD_SEED,
  type WorldMap,
} from "@wildweb/shared";
import {
  Application,
  CanvasSource,
  Container,
  Graphics,
  ImageSource,
  Sprite,
  Text,
  Texture,
  TextureStyle,
} from "pixi.js";
import { type FogCell, fogAlpha, type HeartMarker } from "../blight";
import { FOG_CELL_TILES, type FogState, isRevealed } from "../fog";
import {
  type Camera,
  clampCamera,
  detailFor,
  fitCamera,
  LABEL_TILE_PX,
  type MapDetail,
  panBy,
  screenToWorld,
  type Viewport,
  zoomAt,
} from "./camera";
import { type DenMarker, fogPixels, skyPixels, territoryGrid, territoryPixels } from "./model";
import { bakeWorld, TILE_PX } from "./tileart";

/** Terrain is uploaded in square chunks so no single texture gets large. */
const CHUNK_TILES = 64;

export interface MapHover {
  tileX: number;
  tileY: number;
  biome: string | null;
  biomeId: BiomeId | null;
  explored: boolean;
  landmark: string | null;
}

/** Icons drawn over a continent (phase, weather), anchored at a tile. */
export interface SkyGlyph {
  x: number;
  y: number;
  icons: readonly string[];
}

/** Screen size of a 16 px world icon on the map (2x, integer so pixels stay square). */
const GLYPH_PX = 32;

export interface WorldMapView {
  setFog(fog: FogState): void;
  /** Tints each continent by its biome's phase and draws its glyphs (ADR-0034). */
  setSky(phases: Readonly<Record<BiomeId, PhaseId>>, glyphs: readonly SkyGlyph[]): void;
  setDens(markers: readonly DenMarker[]): void;
  /** Animated purple Blight fog over cells and heart markers with HP bars (ADR-0037). */
  setBlight(cells: readonly FogCell[], hearts: readonly HeartMarker[]): void;
  zoomBy(factor: number): void;
  reset(): void;
  detail(): MapDetail;
  destroy(): void;
}

export interface WorldMapOptions {
  host: HTMLElement;
  onHover?: (hover: MapHover | null) => void;
  onDetail?: (detail: MapDetail) => void;
}

function rgbaCanvas(width: number, height: number, data: Uint8ClampedArray): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("2D canvas is unavailable");
  }
  const image = context.createImageData(width, height);
  image.data.set(data);
  context.putImageData(image, 0, 0);
  return canvas;
}

function canvasTexture(canvas: HTMLCanvasElement): Texture {
  return new Texture({ source: new CanvasSource({ resource: canvas, scaleMode: "nearest" }) });
}

// Bundled art only (rule 4). Loaded through an <img> rather than Pixi's Assets,
// which may decode in a blob: worker that the extension CSP does not allow.
const iconTextures = new Map<string, Promise<Texture>>();
function iconTexture(src: string): Promise<Texture> {
  let texture = iconTextures.get(src);
  if (!texture) {
    texture = new Promise<Texture>((resolve, reject) => {
      const img = new Image();
      img.onload = () =>
        resolve(new Texture({ source: new ImageSource({ resource: img, scaleMode: "nearest" }) }));
      img.onerror = () => reject(new Error(`icon ${src} failed to load`));
      img.src = src;
    });
    iconTextures.set(src, texture);
  }
  return texture;
}

function hexNumber(hex: string): number {
  return Number.parseInt(hex.replace("#", ""), 16);
}

function bakeTerrainChunks(world: WorldMap, layer: Container): void {
  const bitmap = bakeWorld(world);
  const full = rgbaCanvas(bitmap.width, bitmap.height, bitmap.data);
  const fullContext = full.getContext("2d");
  const chunkPx = CHUNK_TILES * TILE_PX;
  for (let cy = 0; cy * chunkPx < bitmap.height; cy++) {
    for (let cx = 0; cx * chunkPx < bitmap.width; cx++) {
      const width = Math.min(chunkPx, bitmap.width - cx * chunkPx);
      const height = Math.min(chunkPx, bitmap.height - cy * chunkPx);
      const chunk = document.createElement("canvas");
      chunk.width = width;
      chunk.height = height;
      const context = chunk.getContext("2d");
      if (!context || !fullContext) {
        throw new Error("2D canvas is unavailable");
      }
      context.drawImage(full, cx * chunkPx, cy * chunkPx, width, height, 0, 0, width, height);
      const sprite = new Sprite(canvasTexture(chunk));
      sprite.position.set(cx * chunkPx, cy * chunkPx);
      layer.addChild(sprite);
    }
  }
}

/** A tiny pixel-art keep for landmark cities, drawn in world pixels. */
function drawKeep(graphics: Graphics, x: number, y: number, flag: number): void {
  const px = Math.round(x * TILE_PX) - 6;
  const py = Math.round(y * TILE_PX) - 9;
  graphics.rect(px, py + 4, 12, 8).fill(0x2a2320);
  graphics.rect(px + 1, py + 5, 10, 6).fill(0x9a8f84);
  graphics.rect(px + 1, py + 3, 2, 2).fill(0x9a8f84);
  graphics.rect(px + 5, py + 3, 2, 2).fill(0x9a8f84);
  graphics.rect(px + 9, py + 3, 2, 2).fill(0x9a8f84);
  graphics.rect(px + 5, py + 8, 2, 3).fill(0x3a2a1a);
  graphics.rect(px + 10, py - 3, 1, 7).fill(0x3a2a1a);
  graphics.rect(px + 11, py - 3, 4, 3).fill(flag);
}

/** A den marker in world pixels: a tribe-coloured banner on a post. */
function drawDen(graphics: Graphics, marker: DenMarker): void {
  const colour = hexNumber(TRIBES[marker.tribe].colour);
  const px = Math.round(marker.x * TILE_PX);
  const py = Math.round(marker.y * TILE_PX);
  graphics.rect(px - 3, py - 3, 7, 5).fill(0x141018);
  graphics.rect(px - 2, py - 2, 5, 3).fill(colour);
  graphics.rect(px - 2, py + 2, 1, 2).fill(0x3a2a1a);
}

export async function createWorldMap(options: WorldMapOptions): Promise<WorldMapView> {
  TextureStyle.defaultOptions.scaleMode = "nearest";
  const world = generateWorld(WORLD_SEED);
  const worldSize = { width: world.width * TILE_PX, height: world.height * TILE_PX };

  const app = new Application();
  await app.init({
    resizeTo: options.host,
    background: "#0b1328",
    antialias: false,
    autoDensity: true,
    resolution: window.devicePixelRatio || 1,
  });
  options.host.append(app.canvas);
  app.canvas.dataset.mapCanvas = app.renderer.name;

  const worldLayer = new Container();
  const terrainLayer = new Container();
  const denLayer = new Graphics();
  const fogSprite = new Sprite();
  const territorySprite = new Sprite();
  const skySprite = new Sprite();
  const keepLayer = new Graphics();
  const labelLayer = new Container();
  const glyphLayer = new Container();
  const blightLayer = new Graphics();
  const heartLayer = new Graphics();
  worldLayer.addChild(
    terrainLayer,
    denLayer,
    skySprite,
    fogSprite,
    territorySprite,
    blightLayer,
    keepLayer,
    heartLayer,
  );
  app.stage.addChild(worldLayer, glyphLayer, labelLayer);

  bakeTerrainChunks(world, terrainLayer);
  fogSprite.scale.set(TILE_PX);
  territorySprite.scale.set(TILE_PX);
  skySprite.scale.set(TILE_PX);
  let glyphs: Array<{ glyph: SkyGlyph; sprites: Sprite[] }> = [];
  let skyVersion = 0;

  let fog: FogState | null = null;
  let markers: readonly DenMarker[] = [];
  const view = (): Viewport => ({ width: app.screen.width, height: app.screen.height });
  let camera: Camera = fitCamera(view(), worldSize);
  let currentDetail: MapDetail = detailFor(camera.scale, TILE_PX);

  const labels = LANDMARKS.map((landmark) => {
    const label = new Text({
      text: landmark.name,
      style: {
        fontFamily: "monospace",
        fontSize: 12,
        fontWeight: "bold",
        fill: 0xf7f0dc,
        stroke: { color: 0x10131f, width: 3 },
      },
    });
    label.anchor.set(0.5, 0);
    labelLayer.addChild(label);
    return { landmark, label };
  });

  function replaceTexture(sprite: Sprite, texture: Texture): void {
    const previous = sprite.texture;
    sprite.texture = texture;
    if (previous && previous !== Texture.EMPTY) {
      previous.destroy(true);
    }
  }

  function drawKeeps(): void {
    keepLayer.clear();
    const owners = new Map(markers.map((marker) => [marker.key, marker.tribe]));
    for (const landmark of LANDMARKS) {
      const tribe = owners.get(landmark.domain);
      drawKeep(
        keepLayer,
        landmark.x + 0.5,
        landmark.y + 0.5,
        tribe ? hexNumber(TRIBES[tribe].colour) : 0xd8d2c4,
      );
    }
  }

  function applyCamera(): void {
    camera = clampCamera(camera, view(), worldSize);
    worldLayer.position.set(camera.offsetX, camera.offsetY);
    worldLayer.scale.set(camera.scale);
    const detail = detailFor(camera.scale, TILE_PX);
    denLayer.visible = detail === "close";
    territorySprite.alpha = detail === "close" ? 0.25 : 1;
    const showLabels = camera.scale * TILE_PX >= LABEL_TILE_PX;
    for (const { landmark, label } of labels) {
      label.visible = showLabels;
      label.position.set(
        Math.round((landmark.x + 0.5) * TILE_PX * camera.scale + camera.offsetX),
        Math.round((landmark.y + 1.2) * TILE_PX * camera.scale + camera.offsetY),
      );
    }
    for (const { glyph, sprites } of glyphs) {
      const sx = Math.round((glyph.x + 0.5) * TILE_PX * camera.scale + camera.offsetX);
      const sy = Math.round((glyph.y + 0.5) * TILE_PX * camera.scale + camera.offsetY);
      sprites.forEach((sprite, index) => {
        sprite.position.set(sx + index * (GLYPH_PX + 2) - GLYPH_PX, sy - GLYPH_PX / 2);
      });
    }
    if (detail !== currentDetail) {
      currentDetail = detail;
      options.onDetail?.(detail);
    }
    options.host.dataset.mapDetail = detail;
  }

  // Pointer pan, wheel zoom and keyboard, on the DOM canvas.
  const canvas = app.canvas;
  canvas.tabIndex = 0;
  let drag: { x: number; y: number; id: number } | null = null;

  function localPoint(event: PointerEvent | WheelEvent): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function hoverAt(x: number, y: number): MapHover | null {
    const point = screenToWorld(camera, x, y);
    const tileX = Math.floor(point.x / TILE_PX);
    const tileY = Math.floor(point.y / TILE_PX);
    if (tileX < 0 || tileY < 0 || tileX >= world.width || tileY >= world.height) {
      return null;
    }
    const tile = sampleWorldTile(tileX, tileY);
    const dry =
      tile.terrain === TERRAIN.land ||
      tile.terrain === TERRAIN.beach ||
      tile.terrain === TERRAIN.lake;
    const near = LANDMARKS.find(
      (landmark) => Math.abs(landmark.x - tileX) <= 1 && Math.abs(landmark.y - tileY) <= 1,
    );
    return {
      tileX,
      tileY,
      biome: dry && tile.biome ? BIOMES[tile.biome].name : null,
      biomeId: dry ? tile.biome : null,
      explored: fog
        ? isRevealed(fog, Math.floor(tileX / FOG_CELL_TILES), Math.floor(tileY / FOG_CELL_TILES))
        : false,
      landmark: near ? `${near.name} (${near.domain})` : null,
    };
  }

  const onPointerDown = (event: PointerEvent): void => {
    drag = { ...localPoint(event), id: event.pointerId };
    canvas.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent): void => {
    const point = localPoint(event);
    if (drag && drag.id === event.pointerId) {
      camera = panBy(camera, point.x - drag.x, point.y - drag.y, view(), worldSize);
      drag = { ...point, id: event.pointerId };
      applyCamera();
    }
    options.onHover?.(hoverAt(point.x, point.y));
  };
  const onPointerUp = (event: PointerEvent): void => {
    if (drag?.id === event.pointerId) {
      drag = null;
    }
  };
  const onPointerLeave = (): void => options.onHover?.(null);
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const point = localPoint(event);
    camera = zoomAt(camera, Math.exp(-event.deltaY * 0.0015), point.x, point.y, view(), worldSize);
    applyCamera();
  };
  const onDoubleClick = (event: MouseEvent): void => {
    const rect = canvas.getBoundingClientRect();
    camera = zoomAt(
      camera,
      2,
      event.clientX - rect.left,
      event.clientY - rect.top,
      view(),
      worldSize,
    );
    applyCamera();
  };
  const onKey = (event: KeyboardEvent): void => {
    const step = 48;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const move = moves[event.key];
    if (move) {
      camera = panBy(camera, move[0], move[1], view(), worldSize);
    } else if (event.key === "+" || event.key === "=") {
      camera = zoomAt(camera, 1.5, app.screen.width / 2, app.screen.height / 2, view(), worldSize);
    } else if (event.key === "-") {
      camera = zoomAt(
        camera,
        1 / 1.5,
        app.screen.width / 2,
        app.screen.height / 2,
        view(),
        worldSize,
      );
    } else {
      return;
    }
    event.preventDefault();
    applyCamera();
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("dblclick", onDoubleClick);
  canvas.addEventListener("keydown", onKey);
  app.renderer.on("resize", applyCamera);

  // The Blight: redrawn about 12 times a second so the fog swells and the
  // hearts beat; static when the player prefers reduced motion.
  let blightCells: readonly FogCell[] = [];
  let hearts: readonly HeartMarker[] = [];
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  function drawBlight(tMs: number): void {
    blightLayer.clear();
    const size = FOG_CELL_TILES * TILE_PX;
    for (const cell of blightCells) {
      blightLayer.rect(cell.x * TILE_PX, cell.y * TILE_PX, size, size).fill({
        color: cell.depth >= 3 ? 0x4a145f : 0x7a2a9e,
        alpha: fogAlpha(cell, tMs, reducedMotion),
      });
    }
    heartLayer.clear();
    const beat = reducedMotion ? 1 : 1 + 0.15 * Math.sin((tMs / 700) * Math.PI * 2);
    for (const heart of hearts) {
      const cx = heart.x * TILE_PX;
      const cy = heart.y * TILE_PX;
      const r = TILE_PX * 1.4 * (heart.broken ? 1 : beat);
      heartLayer
        .poly([cx, cy - r, cx + r, cy, cx, cy + r, cx - r, cy])
        .fill({ color: heart.broken ? 0x6d6a73 : 0xc23bff, alpha: 0.95 })
        .stroke({ color: 0x1a0624, width: 2 });
      const barW = TILE_PX * 4;
      const barY = cy - TILE_PX * 2.6;
      heartLayer.rect(cx - barW / 2, barY, barW, TILE_PX * 0.6).fill({ color: 0x1a0624 });
      if (heart.hpShare > 0) {
        heartLayer
          .rect(cx - barW / 2, barY, barW * heart.hpShare, TILE_PX * 0.6)
          .fill({ color: 0xe04060 });
      }
    }
  }
  let lastBlightDraw = 0;
  app.ticker.add(() => {
    const now = performance.now();
    if (
      reducedMotion ||
      now - lastBlightDraw < 80 ||
      (blightCells.length === 0 && hearts.length === 0)
    ) {
      return;
    }
    lastBlightDraw = now;
    drawBlight(now);
  });

  drawKeeps();
  applyCamera();

  return {
    setBlight(cells, next) {
      blightCells = cells;
      hearts = next;
      drawBlight(performance.now());
      options.host.dataset.blightCells = String(cells.length);
      options.host.dataset.blightHearts = String(next.length);
    },
    setFog(next) {
      fog = next;
      replaceTexture(
        fogSprite,
        canvasTexture(
          rgbaCanvas(world.width, world.height, fogPixels(next, world.width, world.height)),
        ),
      );
    },
    setSky(phases, next) {
      replaceTexture(
        skySprite,
        canvasTexture(rgbaCanvas(world.width, world.height, skyPixels(world, phases))),
      );
      const version = ++skyVersion;
      void Promise.all(
        next.map(async (glyph) => ({
          glyph,
          sprites: (await Promise.all(glyph.icons.map(iconTexture))).map((texture) => {
            const sprite = new Sprite(texture);
            sprite.width = GLYPH_PX;
            sprite.height = GLYPH_PX;
            return sprite;
          }),
        })),
      )
        .then((built) => {
          if (version !== skyVersion) {
            return; // a newer sky arrived while these loaded
          }
          glyphLayer.removeChildren();
          glyphs = built;
          for (const { sprites } of built) {
            glyphLayer.addChild(...sprites);
          }
          applyCamera();
          options.host.dataset.skyGlyphs = String(built.length);
        })
        .catch(() => undefined);
    },
    setDens(next) {
      markers = next;
      denLayer.clear();
      for (const marker of next) {
        if (!marker.landmark) {
          drawDen(denLayer, marker);
        }
      }
      const grid = territoryGrid(next, world);
      replaceTexture(
        territorySprite,
        canvasTexture(rgbaCanvas(world.width, world.height, territoryPixels(grid, world))),
      );
      drawKeeps();
    },
    zoomBy(factor) {
      camera = zoomAt(
        camera,
        factor,
        app.screen.width / 2,
        app.screen.height / 2,
        view(),
        worldSize,
      );
      applyCamera();
    },
    reset() {
      camera = fitCamera(view(), worldSize);
      applyCamera();
    },
    detail: () => currentDetail,
    destroy() {
      app.renderer.off("resize", applyCamera);
      app.destroy(true, { children: true, texture: true });
    },
  };
}
