import type { AnyTypeId, BiomeId, PhaseId, SpeciesId, TribeId, WeatherIcon } from "@wildweb/shared";

// Bundled pixel-art assets (ADR-0029, docs/ART.md). Paths are relative to the
// extension root (public/ is copied there by Vite), so they resolve from
// sidepanel.html without any network request.

export const ART_SIZES = {
  creature: { width: 48, height: 48 },
  tribe: { width: 32, height: 32 },
  biome: { width: 192, height: 64 },
  icon: { width: 16, height: 16 },
  type: { width: 16, height: 16 },
  logo: { width: 114, height: 32 },
} as const;

// The Wildweb logo (ADR-0081): drawn in code by scripts/art/logo.ts. The lockup
// is the Sprout emblem beside the WILDWEB wordmark; it is shown at 1x in the
// side panel and Hub headers and at 2x on the welcome step. The toolbar and
// store icons (icon-16/32/48/128.png) sit at the extension root.
export const LOGO_ART = {
  lockup: "art/logo/lockup.png",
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

// World icons (ADR-0034): drawn in code by scripts/art/world-icons.ts.
export const PHASE_ART: Readonly<Record<PhaseId, string>> = {
  dawn: "art/world/phase-dawn.png",
  day: "art/world/phase-day.png",
  dusk: "art/world/phase-dusk.png",
  night: "art/world/phase-night.png",
};

export const WEATHER_ART: Readonly<Record<WeatherIcon, string>> = {
  clear: "art/world/clear.png",
  mist: "art/world/mist.png",
  rain: "art/world/rain.png",
  downpour: "art/world/downpour.png",
  storm: "art/world/storm.png",
  wind: "art/world/wind.png",
  haze: "art/world/haze.png",
  still: "art/world/still.png",
  echo: "art/world/echo.png",
  wave: "art/world/wave.png",
  bloom: "art/world/bloom.png",
  snow: "art/world/snow.png",
  "gold-rain": "art/world/gold-rain.png",
  glowfall: "art/world/glowfall.png",
  riptide: "art/world/riptide.png",
  "canopy-storm": "art/world/canopy-storm.png",
  aurora: "art/world/aurora.png",
};

/**
 * Parts atlas for procedural creatures (ADR-0033): grey + alpha, each pixel an
 * encoded (channel, shade) pair painted at runtime by shared/creature-compose.
 */
export const CREATURE_PARTS_ART = "art/parts/creature-parts.png";

// Type icons (ADR-0035): the twelve creature types plus Plain and Blight.
export const TYPE_ART: Readonly<Record<AnyTypeId, string>> = {
  mire: "art/types/mire.png",
  storm: "art/types/storm.png",
  gilt: "art/types/gilt.png",
  ember: "art/types/ember.png",
  crystal: "art/types/crystal.png",
  circuit: "art/types/circuit.png",
  tide: "art/types/tide.png",
  mind: "art/types/mind.png",
  verdant: "art/types/verdant.png",
  feral: "art/types/feral.png",
  gale: "art/types/gale.png",
  frost: "art/types/frost.png",
  plain: "art/types/plain.png",
  blight: "art/types/blight.png",
};

// Forage material icons (ADR-0068): drawn in code by scripts/art/material-icons.ts.
// Ids match data/materials.json; gameplay (Task 15) is not wired yet.
export const MATERIAL_IDS = [
  "peat",
  "reed",
  "brass",
  "silk",
  "crystal",
  "wire",
  "coral",
  "pearl",
  "vine",
  "amber",
  "slate",
  "wool",
] as const;
export type MaterialArtId = (typeof MATERIAL_IDS)[number];

export const MATERIAL_ART: Readonly<Record<MaterialArtId, string>> = Object.fromEntries(
  MATERIAL_IDS.map((id) => [id, `art/materials/${id}.png`]),
) as Record<MaterialArtId, string>;

/** The bundled icon for a material id, or undefined for an unknown id. */
export function materialArt(id: string): string | undefined {
  return (MATERIAL_ART as Readonly<Record<string, string>>)[id];
}

export type ArtKind = keyof typeof ART_SIZES;

// The side panel rebuilds its whole view on every redraw, so every <img> used
// to be new each time, and setting `src` on a new element costs ~2 ms in the
// panel once the old elements are gone (Chromium loads the file again): ~40 ms
// of each ~60 ms redraw (ADR-0080). Instead, an <img> that a previous redraw
// dropped from the page is handed out again for the same file and size: its
// attributes are reset to exactly what a new one gets, but its `src` never
// changes, so it shows the already decoded image at once. An element is only
// reused once it is off the page and a task has passed since it was handed
// out, so one redraw never gets the same element twice.
const IMG_POOL_PER_KEY = 64;
const imgPool = new Map<string, HTMLImageElement[]>();
const lent = new Set<HTMLImageElement>();
let lentClear: ReturnType<typeof setTimeout> | null = null;

function lend(img: HTMLImageElement): void {
  lent.add(img);
  if (lentClear === null) {
    lentClear = setTimeout(() => {
      lent.clear();
      lentClear = null;
    }, 0);
  }
}

function freeImg(key: string): HTMLImageElement | null {
  for (const img of imgPool.get(key) ?? []) {
    if (img.isConnected === false && !lent.has(img)) return img;
  }
  return null;
}

/** How many <img> elements the art pool holds (tests). */
export function pooledArtCount(): number {
  let n = 0;
  for (const list of imgPool.values()) n += list.length;
  return n;
}

/**
 * Builds a decorative pixel-art <img>. The art always sits next to text that
 * names the thing, so it is hidden from assistive tech. `scale` is an integer
 * multiple of the native size so pixels stay square under
 * `image-rendering: pixelated`.
 */
export function pixelArt(src: string, kind: ArtKind, scale = 1): HTMLImageElement {
  const size = ART_SIZES[kind];
  const factor = Math.max(1, Math.round(scale));
  const key = `${src}|${kind}|${factor}`;
  const reused = freeImg(key);
  let img: HTMLImageElement;
  if (reused) {
    img = reused;
    // Back to a new element's attributes (callers add classes and styles); src stays.
    for (const name of img.getAttributeNames()) if (name !== "src") img.removeAttribute(name);
  } else {
    img = document.createElement("img");
    img.src = src;
    const list = imgPool.get(key) ?? [];
    if (list.length < IMG_POOL_PER_KEY) {
      list.push(img);
      imgPool.set(key, list);
    }
  }
  lend(img);
  img.alt = "";
  img.setAttribute("aria-hidden", "true");
  img.className = `pixel-art art-${kind}`;
  img.width = size.width * factor;
  img.height = size.height * factor;
  img.decoding = "async";
  img.draggable = false;
  return img;
}
