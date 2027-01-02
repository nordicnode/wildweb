import { BIOMES, type CreatureSpeciesId, dexTierLine } from "@wildweb/shared";
import type { DexResponse, DexTitleView } from "./api";

// Dex view helpers (ADR-0166): the plain-text line under each dex entry (tier
// progress plus where to find it now) and the biome-completion title list.
// Kept apart from the side panel markup so the Hub dex tab can use the same
// words later.

export type DexEntryView = DexResponse["species"][number];

/** Tier progress and today's where-to-find hint for one dex entry. */
export function dexEntryDetail(entry: DexEntryView): string {
  const speciesId = entry.speciesId as CreatureSpeciesId;
  const where = entry.where ?? "";
  if (!entry.seen && !entry.caught) {
    // The name stays hidden until first met, but the hint still helps.
    return where.length > 0 ? `Where to look — ${where}` : "";
  }
  const tiers = dexTierLine(speciesId, {
    seen: entry.seen,
    caught: entry.caught,
    variant: entry.variant === true,
    night: entry.night === true,
    weathers: entry.weathers ?? [],
    bred: entry.bred === true,
  });
  const hint = entry.seen && !entry.caught ? (entry.hint ?? "") : "";
  const rest = where.length > 0 ? `${tiers} · ${where}` : tiers;
  return hint.length > 0 ? `${hint} · ${rest}` : rest;
}

/** One plain line per biome title: earned, or progress toward it. */
export function dexTitleLines(titles: readonly DexTitleView[] | undefined): string[] {
  if (!titles || titles.length === 0) {
    return [];
  }
  return titles.map((title) => {
    const biome = BIOMES[title.biome]?.name ?? title.biome;
    if (title.earned) {
      return `Title earned — ${title.title} (${biome}): ${title.description}`;
    }
    return `${title.title} (${biome}) — ${title.caught.length} of ${title.total} caught`;
  });
}
