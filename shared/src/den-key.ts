import type { SiteInfo } from "./classify";
import { BIOMES } from "./constants";
import type { BiomeId } from "./types";

// Two kinds of key name a site (ADR-0027, revised by ADR-0043 and ADR-0135):
//
// - The DEN key: how the server stores a den. Curated sites (data/domains.json) use
//   their plain registrable domain, e.g. "github.com". Every other ("wilds") site is
//   `wilds:<hex>` (stable den key, ADR-0135), where hex = HMAC-SHA256(
//   WILDS_SECRET_PEPPER, domain) and the secret pepper lives only in the Worker.
//   The den's biome is fixed when it is first claimed and stored on the den row, so
//   the key no longer names a biome. During the rollout old `wilds:<biome>:<hex>`
//   keys still parse. Since ADR-0043 the device can NOT compute a wild den key: the
//   Worker computes it when a player action sends the site's registrable domain
//   (verified real by DNS), returns it, and the device caches domain -> key on the
//   device only. The domain is never logged or stored.
//
// - The SITE key: `wilds:<biome>:<sha256 hex of WILDS_PEPPER + domain>` with the
//   PUBLIC pepper below. The device computes it locally and never sends it. It seeds
//   the per-player spawn roll (so a spawn can be shown on a wild site before any
//   action) and places a site on the map for the local fog of war until its den
//   key is known. The Worker recomputes it from the verified domain to check a
//   catch, then discards it. It is never stored on the server.
//
// A site key keeps the strict `wilds:<biome>:<64 hex>` shape; a stable den key is
// `wilds:<64 hex>`. Both parse as wild keys, so the map, the encounter tier and the
// parser treat them alike.

/**
 * Public, versioned pepper for SITE keys. It is NOT a secret: it ships in the
 * extension bundle. It only feeds on-device spawn seeds and local map placement;
 * changing it changes every wild spawn, so bump the version with care.
 */
export const WILDS_PEPPER_VERSION = 1;
export const WILDS_PEPPER = "wildweb:wilds-den-pepper:v1:";
export const WILDS_KEY_PREFIX = "wilds:";

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];
const WILD_DEN_KEY_RE = new RegExp(`^wilds:(?:(${BIOME_IDS.join("|")}):)?([0-9a-f]{64})$`);

export interface WildDenKey {
  /** Biome named by a legacy den key or a site key; null for a stable den key (ADR-0135). */
  biome: BiomeId | null;
  /** Lowercase hex: a secret-peppered HMAC for den keys, a public-pepper SHA-256 for site keys. */
  hash: string;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Public-pepper SHA-256 of a registrable domain, lowercase hex (on-device only). */
export function wildSiteHash(registrableDomain: string): Promise<string> {
  return sha256Hex(`${WILDS_PEPPER}${registrableDomain}`);
}

/** The on-device site key of a wilds site: `wilds:<biome>:<public hash>`. Never sent. */
export async function wildSiteKey(registrableDomain: string, biome: BiomeId): Promise<string> {
  return `${WILDS_KEY_PREFIX}${biome}:${await wildSiteHash(registrableDomain)}`;
}

/**
 * The site key that seeds this site's spawns: a curated site's plain domain, or
 * the public-pepper key of a wilds site. Computed on the device (and by the
 * Worker from a verified domain); never sent, never stored by the server.
 */
export function siteKeyFor(site: SiteInfo): Promise<string> {
  return site.tier === "curated"
    ? Promise.resolve(site.domain)
    : wildSiteKey(site.domain, site.biome);
}

/** Strictly parses a wild key; null for anything else (no trimming, no case folding). */
export function parseWildDenKey(key: unknown): WildDenKey | null {
  if (typeof key !== "string") {
    return null;
  }
  const match = WILD_DEN_KEY_RE.exec(key);
  if (!match) {
    return null;
  }
  return { biome: (match[1] as BiomeId | undefined) ?? null, hash: match[2] as string };
}

export function isWildDenKey(key: unknown): key is string {
  return parseWildDenKey(key) !== null;
}
