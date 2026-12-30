import type { SiteInfo } from "./classify";
import { BIOMES } from "./constants";
import type { BiomeId } from "./types";

// Den keys (ADR-0027). A den is identified on the server by its key:
// - curated sites (data/domains.json): the plain registrable domain, e.g. "github.com";
// - every other ("wilds") site: "wilds:<biome>:<sha256 hex>", computed on the device,
//   where the hash is SHA-256(WILDS_PEPPER + registrableDomain).
// The raw long-tail domain never leaves the browser (rule 3, ADR-0023).
//
// The biome sits in the key in the clear because the server cannot recover it from a
// hash. It is part of the den's identity: a client that claims a different biome for a
// site does not change that site's den, it only addresses a different key that no
// honest client ever computes (a "ghost" den, no stronger than inventing a random
// hash, which the server can never rule out). Honest clients run the same bundled
// classifier, so every honest player lands on the same key for the same site.

/**
 * Public, versioned pepper. It is NOT a secret: it ships in the extension bundle.
 * It only means a precomputed SHA-256 table of domain names does not apply directly;
 * anyone with the bundle can still hash a list of candidate domains and match keys.
 * Changing it re-keys every wild den, so bump the version (and the key prefix) only
 * with a migration plan; dens decay in 72h, so old keys simply fade out.
 */
export const WILDS_PEPPER_VERSION = 1;
export const WILDS_PEPPER = "wildweb:wilds-den-pepper:v1:";
export const WILDS_KEY_PREFIX = "wilds:";

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];
const WILD_DEN_KEY_RE = new RegExp(`^wilds:(${BIOME_IDS.join("|")}):([0-9a-f]{64})$`);

export interface WildDenKey {
  biome: BiomeId;
  /** Lowercase hex SHA-256 of WILDS_PEPPER + registrable domain. */
  hash: string;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Peppered SHA-256 of a registrable domain, lowercase hex. */
export function wildDenHash(registrableDomain: string): Promise<string> {
  return sha256Hex(`${WILDS_PEPPER}${registrableDomain}`);
}

/** The den key for a wilds site: `wilds:<biome>:<hash>`. */
export async function wildDenKey(registrableDomain: string, biome: BiomeId): Promise<string> {
  return `${WILDS_KEY_PREFIX}${biome}:${await wildDenHash(registrableDomain)}`;
}

/** The key the server knows this site's den by. Curated sites keep their plain domain. */
export function denKeyFor(site: SiteInfo): Promise<string> {
  return site.tier === "curated"
    ? Promise.resolve(site.domain)
    : wildDenKey(site.domain, site.biome);
}

/** Strictly parses a wild den key; null for anything else (no trimming, no case folding). */
export function parseWildDenKey(key: unknown): WildDenKey | null {
  if (typeof key !== "string") {
    return null;
  }
  const match = WILD_DEN_KEY_RE.exec(key);
  if (!match) {
    return null;
  }
  return { biome: match[1] as BiomeId, hash: match[2] as string };
}

export function isWildDenKey(key: unknown): key is string {
  return parseWildDenKey(key) !== null;
}
