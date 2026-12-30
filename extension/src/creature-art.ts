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

// Procedural creature sprites (ADR-0033). A creature that carries a genome is
// drawn by composing parts from the bundled parts atlas onto a 48x48 canvas;
// a creature without one keeps its hand-made founder sprite (ADR-0029). The
// atlas is decoded once; each genome's pixels are cached by its genome key.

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
const SPRITE_CACHE_MAX = 256;

/** Swaps the atlas loader (tests) and clears every cache. */
export function setAtlasLoader(loader: AtlasLoader): void {
  atlasLoader = loader;
  atlasPromise = null;
  spriteCache.clear();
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

/** The 48x48 RGBA pixels for a genome, composed once and cached. */
export async function genomeSprite(genome: CreatureGenome): Promise<Uint8ClampedArray> {
  const key = genomeKey(genome);
  const hit = spriteCache.get(key);
  if (hit) {
    return hit;
  }
  const pixels = composeCreature(genome, await loadPartsAtlas());
  if (spriteCache.size >= SPRITE_CACHE_MAX) {
    const oldest = spriteCache.keys().next().value;
    if (oldest !== undefined) spriteCache.delete(oldest);
  }
  spriteCache.set(key, pixels);
  return pixels;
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
  void genomeSprite(genome)
    .then((pixels) => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const image = ctx.createImageData(width, height);
      image.data.set(pixels);
      ctx.putImageData(image, 0, 0);
      canvas.dataset.painted = "true";
    })
    .catch(() => {
      canvas.dataset.painted = "failed";
    });
  return canvas;
}

export type CreatureLook = { speciesId: CreatureSpeciesId; genome?: unknown };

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

export function creatureArt(creature: CreatureLook, scale = 1): HTMLElement {
  const source = creatureArtSource(creature);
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
