import {
  CREATURE_PARTS,
  type CreatureGenome,
  type CreatureSpeciesId,
  composeCreature,
  founderGenome,
  creatureDisplayName as genomeDisplayName,
  genomeKey,
  isCreatureGenome,
  isCreatureSpeciesId,
  isFounderSpecies,
  type RgbaImage,
  speciesName,
  variantBadges,
} from "@wildweb/shared";
import { ART_SIZES, CREATURE_ART, CREATURE_PARTS_ART, pixelArt } from "./art";
import { type EvolutionLook, evolutionLook, evolvedSpritePixels } from "./evolution-look";
import { IdbCache } from "./hub/atlas/cache";

export {
  type EvolutionKind,
  type EvolutionLook,
  evolutionLook,
  evolvedSpritePixels,
} from "./evolution-look";

// Procedural creature sprites (ADR-0033). A creature that carries a genome is
// drawn by composing parts from the bundled parts atlas onto a 48x48 canvas;
// a creature without one keeps its hand-made founder sprite (ADR-0029). The
// atlas is decoded once; each genome's pixels are cached by its genome key.
//
// Composing one sprite costs tens of milliseconds of main-thread time, and the
// side panel is a fresh page every time it opens, so the bakes are also kept
// on the device (ADR-0080): IndexedDB rows keyed by a hash of the genome key,
// under a version prefix that changes whenever the creature art code or the
// parts atlas changes. A cached canvas is painted in the same task it is
// created, so a redraw never shows an empty frame.

/** Bump to drop every stored creature bake. */
export const CREATURE_BAKE_VERSION = 1;
declare const __CREATURE_ART_HASH__: string | undefined;
/** Content hash of the creature art sources, set at build time (vite.config.ts). */
const ART_HASH = typeof __CREATURE_ART_HASH__ === "string" ? __CREATURE_ART_HASH__ : "dev";
export const CREATURE_BAKE_PREFIX = `creature:b${CREATURE_BAKE_VERSION}:${ART_HASH}`;
export const CREATURE_BAKE_MAX = 512;
const SPRITE_BYTES = ART_SIZES.creature.width * ART_SIZES.creature.height * 4;

/** Where genome bakes persist between page loads; null keeps them in memory only. */
export interface SpriteStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: Uint8ClampedArray): Promise<void>;
  prune(): Promise<void>;
}

let spriteStore: SpriteStore | null | undefined;
function store(): SpriteStore | null {
  if (spriteStore === undefined) {
    spriteStore =
      typeof indexedDB === "undefined"
        ? null
        : new IdbCache(CREATURE_BAKE_PREFIX, "wildweb-art", CREATURE_BAKE_MAX);
  }
  return spriteStore;
}

/** Swaps the persistent store (tests) and clears the memory cache. */
export function setSpriteStore(next: SpriteStore | null): void {
  spriteStore = next;
  spriteCache.clear();
  pending.clear();
  pruned = false;
}

/** The stored row key for a genome: a SHA-256 of its genome key (no genome is stored in clear). */
export async function bakeKey(genome: CreatureGenome): Promise<string> {
  const bytes = new TextEncoder().encode(genomeKey(genome));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = "";
  for (const b of digest.subarray(0, 16)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export const PARTS_ATLAS = CREATURE_PARTS_ART;

export type AtlasLoader = () => Promise<RgbaImage>;

/** Decodes the bundled atlas PNG through a canvas (extension pages only). */
export const loadAtlasFromImage: AtlasLoader = async () => {
  const img = new Image();
  img.src = PARTS_ATLAS;
  await img.decode();
  const { width, height } = CREATURE_PARTS.atlas;
  const canvas =
    typeof OffscreenCanvas === "function"
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement("canvas"), { width, height });
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!ctx) {
    throw new Error("2D canvas unavailable");
  }
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, width, height);
  return { width, height, data: data.data };
};

let atlasLoader: AtlasLoader = loadAtlasFromImage;
let atlasPromise: Promise<RgbaImage> | null = null;
const spriteCache = new Map<string, Uint8ClampedArray>();
const pending = new Map<string, Promise<Uint8ClampedArray>>();
const SPRITE_CACHE_MAX = 256;
let pruned = false;

/** Swaps the atlas loader (tests) and clears the memory cache. */
export function setAtlasLoader(loader: AtlasLoader): void {
  atlasLoader = loader;
  atlasPromise = null;
  spriteCache.clear();
  pending.clear();
}

export function loadPartsAtlas(): Promise<RgbaImage> {
  if (!atlasPromise) {
    atlasPromise = atlasLoader().catch((error: unknown) => {
      atlasPromise = null;
      throw error;
    });
  }
  return atlasPromise;
}

function remember(key: string, pixels: Uint8ClampedArray): void {
  if (spriteCache.size >= SPRITE_CACHE_MAX) {
    const oldest = spriteCache.keys().next().value;
    if (oldest !== undefined) spriteCache.delete(oldest);
  }
  spriteCache.set(key, pixels);
}

async function bake(genome: CreatureGenome): Promise<Uint8ClampedArray> {
  const persistent = store();
  const row = persistent ? await bakeKey(genome).catch(() => null) : null;
  if (persistent && row) {
    const stored = await persistent.get(row).catch(() => null);
    if (stored instanceof Uint8ClampedArray && stored.length === SPRITE_BYTES) {
      return stored;
    }
  }
  const pixels = composeCreature(genome, await loadPartsAtlas());
  if (persistent && row) {
    void persistent
      .put(row, pixels)
      .then(() => {
        if (pruned) return;
        pruned = true;
        return persistent.prune();
      })
      .catch(() => undefined);
  }
  return pixels;
}

/** The genome's pixels when they are already in memory (no work, no wait). */
export function cachedGenomeSprite(genome: CreatureGenome): Uint8ClampedArray | null {
  return spriteCache.get(genomeKey(genome)) ?? null;
}

/**
 * The 48x48 RGBA pixels for a genome: from memory, else from the device
 * cache, else composed (once, however many callers ask at the same time).
 */
export async function genomeSprite(genome: CreatureGenome): Promise<Uint8ClampedArray> {
  const key = genomeKey(genome);
  const hit = spriteCache.get(key);
  if (hit) {
    return hit;
  }
  let job = pending.get(key);
  if (!job) {
    job = bake(genome).then(
      (pixels) => {
        pending.delete(key);
        remember(key, pixels);
        return pixels;
      },
      (error: unknown) => {
        pending.delete(key);
        throw error;
      },
    );
    pending.set(key, job);
  }
  return job;
}

export function spriteCacheSize(): number {
  return spriteCache.size;
}

/**
 * A decorative canvas showing the genome at an integer scale. It is returned
 * at once and painted when the atlas is ready; on failure it stays empty (the
 * card's text still names the creature).
 */
export function genomeArt(genome: CreatureGenome, scale = 1): HTMLCanvasElement {
  const { width, height } = ART_SIZES.creature;
  const factor = Math.max(1, Math.round(scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.style.width = `${width * factor}px`;
  canvas.style.height = `${height * factor}px`;
  canvas.className = "pixel-art art-creature";
  canvas.setAttribute("aria-hidden", "true");
  canvas.dataset.genome = genomeKey(genome);
  const paint = (pixels: Uint8ClampedArray): void => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const image = ctx.createImageData(width, height);
    image.data.set(pixels);
    ctx.putImageData(image, 0, 0);
    canvas.dataset.painted = "true";
  };
  // A sprite already in memory is painted now, so a redraw never flashes empty.
  const ready = cachedGenomeSprite(genome);
  if (ready) {
    paint(ready);
    return canvas;
  }
  void genomeSprite(genome)
    .then(paint)
    .catch(() => {
      canvas.dataset.painted = "failed";
    });
  return canvas;
}

export type CreatureLook = {
  speciesId: CreatureSpeciesId;
  genome?: unknown;
  /** Evolution (ADR-0176): stage 1 draws the branch look over the sprite. */
  stage?: number;
  evolution?: string | null;
};

function validGenome(creature: CreatureLook): CreatureGenome | null {
  return creature.genome !== undefined &&
    creature.genome !== null &&
    isCreatureGenome(creature.genome)
    ? creature.genome
    : null;
}

export type ArtSource =
  { kind: "genome"; genome: CreatureGenome } | { kind: "founder"; src: string } | { kind: "none" };

/**
 * How a creature is drawn (ADR-0038): its own genome when it carries a valid
 * one; otherwise a founder species' hand-made sprite; otherwise a base
 * species' founder genome (all parts from that base, natural colours), so any
 * of the 50 species can be drawn (dex silhouettes, older payloads). An id this
 * build does not know draws nothing.
 */
export function creatureArtSource(creature: CreatureLook): ArtSource {
  const genome = validGenome(creature);
  if (genome) {
    return { kind: "genome", genome };
  }
  if (isFounderSpecies(creature.speciesId)) {
    return { kind: "founder", src: CREATURE_ART[creature.speciesId] };
  }
  if (isCreatureSpeciesId(creature.speciesId)) {
    return { kind: "genome", genome: founderGenome(creature.speciesId) };
  }
  return { kind: "none" };
}

const founderPixelsCache = new Map<string, Promise<Uint8ClampedArray>>();

/** A founder sprite's pixels, decoded once (the evolved look paints over them). */
function founderPixels(src: string): Promise<Uint8ClampedArray> {
  let job = founderPixelsCache.get(src);
  if (!job) {
    job = (async () => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const { width, height } = ART_SIZES.creature;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("2D canvas unavailable");
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, width, height).data;
    })().catch((error: unknown) => {
      founderPixelsCache.delete(src);
      throw error;
    });
    founderPixelsCache.set(src, job);
  }
  return job;
}

/** The evolved form on a canvas: base pixels through `evolvedSpritePixels`. */
function evolvedArt(
  source: Exclude<ArtSource, { kind: "none" }>,
  look: EvolutionLook,
  evolution: string,
  scale: number,
): HTMLCanvasElement {
  const { width, height } = ART_SIZES.creature;
  const factor = Math.max(1, Math.round(scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.style.width = `${width * factor}px`;
  canvas.style.height = `${height * factor}px`;
  canvas.className = "pixel-art art-creature is-evolved";
  canvas.setAttribute("aria-hidden", "true");
  canvas.dataset.evolution = evolution;
  const paint = (pixels: Uint8ClampedArray): void => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const image = ctx.createImageData(width, height);
    image.data.set(evolvedSpritePixels(pixels, look));
    ctx.putImageData(image, 0, 0);
    canvas.dataset.painted = "true";
  };
  const ready = source.kind === "genome" ? cachedGenomeSprite(source.genome) : null;
  if (ready) {
    paint(ready);
    return canvas;
  }
  void (source.kind === "genome" ? genomeSprite(source.genome) : founderPixels(source.src))
    .then(paint)
    .catch(() => {
      canvas.dataset.painted = "failed";
    });
  return canvas;
}

export function creatureArt(creature: CreatureLook, scale = 1): HTMLElement {
  const source = creatureArtSource(creature);
  const look = evolutionLook(creature);
  if (look && source.kind !== "none") {
    return evolvedArt(source, look, creature.evolution ?? look.kind, scale);
  }
  if (source.kind === "genome") {
    return genomeArt(source.genome, scale);
  }
  if (source.kind === "founder") {
    return pixelArt(source.src, "creature", scale);
  }
  const blank = document.createElement("span");
  blank.className = "pixel-art art-creature";
  blank.setAttribute("aria-hidden", "true");
  return blank;
}

/** The genome's name (with its rarest variant's prefix, e.g. "Spectral Mossjaw") when it has one, else the species name. */
export function creatureDisplayName(creature: CreatureLook): string {
  const genome = validGenome(creature);
  return genome ? genomeDisplayName(genome) : speciesName(creature.speciesId);
}

/**
 * Small badges for the creature's variants (ADR-0039), or null when it has
 * none: a span with one glyph per variant, titled with their names.
 */
export function variantBadgeElement(creature: CreatureLook): HTMLElement | null {
  const genome = validGenome(creature);
  const badges = genome ? variantBadges(genome) : [];
  if (badges.length === 0) return null;
  const span = document.createElement("span");
  span.className = "variant-badges";
  span.textContent = badges.map((b) => b.badge).join("");
  span.title = badges.map((b) => b.prefix).join(", ");
  span.setAttribute("aria-label", `Variants: ${span.title}`);
  return span;
}
