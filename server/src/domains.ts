import { DOMAIN_BIOMES, lookupBiome, type BiomeId } from "@wildweb/shared";

// Dens are keyed by registrable domain. Only domains listed in
// data/domains.json (M2-1, ADR-0018) are valid scout/guard targets; everything
// else is "untamed wilds". The client sends the registrable domain it resolved
// locally, so the server accepts exact keys only.

export function normalizeDomain(domain: string): string {
  return domain.trim().toLowerCase().replace(/\.$/, "");
}

export function biomeForDomain(domain: string): BiomeId | null {
  const normalized = normalizeDomain(domain);
  if (normalized.length === 0 || !Object.hasOwn(DOMAIN_BIOMES, normalized)) {
    return null;
  }
  return lookupBiome(normalized);
}
