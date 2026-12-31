// What stands at each named place of the wilds (ADR-0044): a hamlet of
// unclaimed lairs in the Close view, and sometimes a wild creature nearby.
// Pure and seed-derived, shared by the painter (which bakes the lairs) and the
// page (which hit-tests and labels them).
import type { BiomeId } from "@wildweb/shared";
import type { Place } from "./features";
import type { LairTier } from "./lairs/kit";
import { hashString, mulberry } from "./noise";
import { sample } from "./terrain";

export interface HamletLair {
  key: string;
  x: number;
  y: number;
  tier: LairTier;
}

export function hamletLairs(place: Place): HamletLair[] {
  const r = mulberry(hashString(`hamlet:${place.id}`));
  const n = 2 + Math.floor(place.rank * 2.5);
  const out: HamletLair[] = [];
  const offsets: [number, number][] = [
    [0, 0],
    [-1.7, 0.5],
    [1.6, 0.8],
    [0.2, -1.3],
  ];
  for (let k = 0; k < n && k < offsets.length; k++) {
    const [dx, dy] = offsets[k]!;
    const x = place.x + dx + (r() - 0.5) * 0.4;
    const y = place.y + dy + (r() - 0.5) * 0.3;
    if (k > 0 && !sample(x, y, 1).land) continue;
    const roll = r();
    out.push({
      key: `${place.id}#${k}`,
      x,
      y,
      tier: (k === 0 ? (place.rank > 0.6 ? 2 : 1) : roll < 0.6 ? 0 : 1) as LairTier,
    });
  }
  return out;
}

/** The bundled creature that roams each biome's places (ADR-0029 art). */
export const BIOME_WILDLIFE: Readonly<Record<BiomeId, { species: string; name: string }>> = {
  swamp: { species: "bognewt", name: "Bog Newt" },
  bazaar: { species: "gilded-magpie", name: "Gilded Magpie" },
  caverns: { species: "glowmoth", name: "Glowmoth" },
  reef: { species: "reef-puffer", name: "Reef Puffer" },
  jungle: { species: "canopy-howler", name: "Canopy Howler" },
  highlands: { species: "highland-ibex", name: "Highland Ibex" },
};

export interface Wildlife {
  species: string;
  name: string;
  x: number;
  y: number;
  flip: boolean;
}

/** A wild creature near some places (about a third), on dry land in a clearing. */
export function wildlifeAt(place: Place): Wildlife | null {
  const r = mulberry(hashString(`wildlife:${place.id}`));
  if (r() > 0.38) return null;
  const a = r() * Math.PI * 2;
  const x = place.x + Math.cos(a) * 2.6;
  const y = place.y + Math.sin(a) * 1.8 + 0.6;
  if (!sample(x, y, 1).land) return null;
  return { ...BIOME_WILDLIFE[place.biome], x, y, flip: r() < 0.5 };
}
