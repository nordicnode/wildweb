import {
  biomeNameOf,
  featuredBonusText,
  featuredSiteFor,
  featuredSites,
  type SiteInfo,
  type WorldPulse,
} from "@wildweb/shared";

// Site of the day view-model (ADR-0225), plain text only. Hark's UI renders these
// strings; nothing here touches the DOM, the layout or CSS. The six featured sites
// come from the pulse's day seed on the device (shared `featuredSites`), so
// nothing new is sent or stored. DOM-free so the helpers are testable.

export const FEATURED_TITLE = "Site of the day";
export const FEATURED_EMPTY = "The day's featured sites appear once this hour's update arrives.";

/** True when the player is standing on today's featured curated site. */
export function isFeaturedHere(
  pulse: WorldPulse | null,
  site: Pick<SiteInfo, "tier" | "domain" | "biome"> | null,
): boolean {
  if (!pulse || !site || site.tier !== "curated") {
    return false;
  }
  return featuredSiteFor(pulse, site.biome) === site.domain;
}

/** The site card line when this is today's featured site; null everywhere else. */
export function featuredHereLine(
  pulse: WorldPulse | null,
  site: Pick<SiteInfo, "tier" | "domain" | "biome"> | null,
): string | null {
  if (!isFeaturedHere(pulse, site)) {
    return null;
  }
  return `${FEATURED_TITLE}: ${featuredBonusText()}.`;
}

export interface FeaturedRow {
  biome: string;
  domain: string;
  /** e.g. "Highlands: wikipedia.org — 50% more creatures spawn here today". */
  line: string;
}

/** The Hub list of six, one plain line per biome; empty until the pulse is known. */
export function featuredRows(pulse: WorldPulse | null): FeaturedRow[] {
  return featuredSites(pulse).map(({ biome, domain }) => ({
    biome,
    domain,
    line: `${biomeNameOf(biome)}: ${domain} — ${featuredBonusText()}`,
  }));
}

export interface FeaturedPanelModel {
  title: string;
  /** One plain line per biome; empty while the pulse is unknown. */
  lines: string[];
  /** Shown instead of the lines when the pulse is unknown. */
  empty: string;
}

/** Everything the Hub's "Site of the day" list needs, as text. */
export function featuredPanelModel(pulse: WorldPulse | null): FeaturedPanelModel {
  const rows = featuredRows(pulse);
  return {
    title: FEATURED_TITLE,
    lines: rows.map((row) => row.line),
    empty: FEATURED_EMPTY,
  };
}
