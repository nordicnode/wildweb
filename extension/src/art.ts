import type { BiomeId, SpeciesId, TribeId } from "@wildweb/shared";

// Bundled pixel-art assets (ADR-0029, docs/ART.md). Paths are relative to the
// extension root (public/ is copied there by Vite), so they resolve from
// sidepanel.html without any network request.

export const ART_SIZES = {
  creature: { width: 48, height: 48 },
  tribe: { width: 32, height: 32 },
  biome: { width: 192, height: 64 },
} as const;

export const CREATURE_ART: Readonly<Record<SpeciesId, string>> = {
  bognewt: "art/creatures/bognewt.png",
  "gilded-magpie": "art/creatures/gilded-magpie.png",
  glowmoth: "art/creatures/glowmoth.png",
  "reef-puffer": "art/creatures/reef-puffer.png",
  "canopy-howler": "art/creatures/canopy-howler.png",
  "highland-ibex": "art/creatures/highland-ibex.png",
};

export const BIOME_ART: Readonly<Record<BiomeId, string>> = {
  swamp: "art/biomes/swamp.png",
  bazaar: "art/biomes/bazaar.png",
  caverns: "art/biomes/caverns.png",
  reef: "art/biomes/reef.png",
  jungle: "art/biomes/jungle.png",
  highlands: "art/biomes/highlands.png",
};

export const TRIBE_ART: Readonly<Record<TribeId, string>> = {
  mossborn: "art/tribes/mossborn.png",
  emberclaw: "art/tribes/emberclaw.png",
  tidewalkers: "art/tribes/tidewalkers.png",
};

export type ArtKind = keyof typeof ART_SIZES;

/**
 * Builds a decorative pixel-art <img>. The art always sits next to text that
 * names the thing, so it is hidden from assistive tech. `scale` is an integer
 * multiple of the native size so pixels stay square under
 * `image-rendering: pixelated`.
 */
export function pixelArt(src: string, kind: ArtKind, scale = 1): HTMLImageElement {
  const size = ART_SIZES[kind];
  const factor = Math.max(1, Math.round(scale));
  const img = document.createElement("img");
  img.src = src;
  img.alt = "";
  img.setAttribute("aria-hidden", "true");
  img.className = `pixel-art art-${kind}`;
  img.width = size.width * factor;
  img.height = size.height * factor;
  img.decoding = "async";
  img.draggable = false;
  return img;
}
