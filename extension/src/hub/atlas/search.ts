// Map search (ADR-0044). Everything is looked up on the device: the landmark
// cities, the bundled curated site list, the seed's named places, and any
// site the player types, classified and hashed locally the same way the
// fog of war does (ADR-0043: the den key cached on the device after an
// action, else the on-device site key). A typed long-tail site is shown only
// when the player has explored its spot (they have visited it); nothing is
// sent anywhere.
import {
  BIOMES,
  type BiomeId,
  classifySite,
  curatedBiome,
  DOMAIN_BIOMES,
  denKeyPosition,
  denPosition,
  LANDMARKS,
  type SiteInfo,
} from "@wildweb/shared";
import type { Place } from "./features";

export type SearchKind = "landmark" | "site" | "place" | "visited" | "unexplored";

export interface SearchResult {
  kind: SearchKind;
  /** What the row shows. */
  title: string;
  detail: string;
  biome: BiomeId | null;
  x: number;
  y: number;
  /** The den key to open a card for (curated domain or wild key), when it is a den. */
  denKey: string | null;
  score: number;
}

function norm(text: string): string {
  return text
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .trim();
}

function scoreOf(hay: string, q: string): number {
  const h = hay.toLowerCase();
  if (h === q) return 100;
  if (h.startsWith(q)) return 80 - Math.min(20, h.length - q.length);
  const at = h.indexOf(q);
  if (at >= 0) return 50 - Math.min(20, at);
  // Word starts: "grand souk" for "gs".
  const initials = h
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("");
  return q.length >= 2 && initials.startsWith(q) ? 30 : 0;
}

export interface SearchIndex {
  places: readonly Place[];
  /** The player's visited places with their names (ADR-0077), on this device only. */
  visited?: readonly {
    key: string;
    biome: BiomeId;
    x: number;
    y: number;
    name?: string;
    unclaimed?: boolean;
  }[];
}

/** Synchronous matches over public, bundled names (no browsing data involved). */
export function searchNames(index: SearchIndex, query: string, limit = 8): SearchResult[] {
  const q = norm(query);
  if (q.length < 1) return [];
  const out: SearchResult[] = [];
  for (const l of LANDMARKS) {
    const s = Math.max(scoreOf(l.name, q), scoreOf(l.domain, q));
    if (s > 0)
      out.push({
        kind: "landmark",
        title: l.name,
        detail: `${l.domain} · ${BIOMES[l.biome].name}`,
        biome: l.biome,
        x: l.x + 0.5,
        y: l.y + 0.5,
        denKey: l.domain,
        score: s + 20,
      });
  }
  if (q.length >= 2) {
    for (const domain of Object.keys(DOMAIN_BIOMES)) {
      if (LANDMARKS.some((l) => l.domain === domain)) continue;
      const s = scoreOf(domain, q);
      if (s <= 0) continue;
      const p = denKeyPosition(domain);
      const biome = curatedBiome(domain);
      if (!p || !biome) continue;
      out.push({
        kind: "site",
        title: domain,
        detail: BIOMES[biome].name,
        biome,
        x: p.x,
        y: p.y,
        denKey: domain,
        score: s,
      });
    }
    for (const v of index.visited ?? []) {
      if (!v.name) continue;
      const s = scoreOf(v.name, q);
      if (s <= 0) continue;
      out.push({
        kind: "visited",
        title: v.name,
        detail: `${v.unclaimed ? "Unclaimed" : "Held"} · you've been here · ${BIOMES[v.biome].name}`,
        biome: v.biome,
        x: v.x,
        y: v.y,
        denKey: v.key,
        score: s + 10,
      });
    }
    for (const pl of index.places) {
      const s = scoreOf(pl.name, q);
      if (s > 0)
        out.push({
          kind: "place",
          title: pl.name,
          detail: `Wild hamlet · ${BIOMES[pl.biome].name}`,
          biome: pl.biome,
          x: pl.x,
          y: pl.y,
          denKey: null,
          score: s - 5,
        });
    }
  }
  // A visited curated site also matches as a plain site: keep the visited row.
  const visitedTitles = new Set(out.filter((r) => r.kind === "visited").map((r) => r.title));
  return out
    .filter((r) => r.kind === "visited" || !visitedTitles.has(r.title))
    .sort((a, b) => b.score - a.score || (a.title < b.title ? -1 : 1))
    .slice(0, limit);
}

/**
 * A site the player typed, resolved on the device: its den key and spot. A
 * long-tail site appears only if `explored(x, y)` says the player has been
 * there; otherwise the result says it is still unexplored and has no spot.
 */
export async function resolveTypedSite(
  query: string,
  explored: (x: number, y: number) => boolean,
  keyFor: (site: SiteInfo) => Promise<string>,
  classify: (query: string) => Promise<SiteInfo | null> = async (q) => classifySite(q),
): Promise<SearchResult | null> {
  const q = norm(query);
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(q)) return null;
  const site = await classify(q);
  if (!site || site.tier === "curated") return null;
  const key = await keyFor(site);
  const p = denPosition(key, site.biome);
  if (!p) return null;
  if (!explored(p.x, p.y))
    return {
      kind: "unexplored",
      title: site.domain,
      detail: "Not explored yet. Visit the site to reveal its den.",
      biome: site.biome,
      x: Number.NaN,
      y: Number.NaN,
      denKey: null,
      score: 0,
    };
  return {
    kind: "visited",
    title: site.domain,
    detail: `Your wild den · ${BIOMES[site.biome].name} · only you see this`,
    biome: site.biome,
    x: p.x,
    y: p.y,
    denKey: key,
    score: 90,
  };
}
