import { type BiomeId, DOMAIN_BIOMES, lookupBiome, parseWildDenKey } from "@wildweb/shared";

// Dens are keyed by den key (ADR-0027, ADR-0135). A curated site (data/domains.json,
// M2-1, ADR-0018) is keyed by its plain registrable domain; the client sends the
// domain it resolved locally, so the server accepts exact listed keys only. Every
// other site is keyed by `wilds:<hmac hex>` (stable den key, ADR-0135), computed by
// the Worker with a secret pepper from a verified domain (ADR-0043, wild-sites.ts);
// old `wilds:<biome>:<hmac hex>` keys still parse during the rollout. Routes take
// their den through `resolveDenTarget`, which refuses a bare wild key from a client;
// `resolveDenKey` below only parses the key format.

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

export interface ResolvedDen {
  /** The key the den is stored and snapshotted under. */
  key: string;
  /** Null only for a stable wild key, whose biome lives on the den row (ADR-0135). */
  biome: BiomeId | null;
  tier: "curated" | "wilds";
}

/**
 * Resolves a den key from a request. Wild keys must match the exact format (no
 * trimming or case folding, so one site never has two spellings); curated keys
 * are normalised and must be listed. Anything else is rejected.
 */
export function resolveDenKey(raw: unknown): ResolvedDen | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 256) {
    return null;
  }
  if (raw.startsWith("wilds:")) {
    const wild = parseWildDenKey(raw);
    return wild ? { key: raw, biome: wild.biome, tier: "wilds" } : null;
  }
  const domain = normalizeDomain(raw);
  const biome = biomeForDomain(domain);
  return biome ? { key: domain, biome, tier: "curated" } : null;
}
