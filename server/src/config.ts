export interface ServerEnv {
  /**
   * One or more packed extension origins, comma-separated, e.g.
   * "chrome-extension://<edge-store-id>,chrome-extension://<chrome-tester-id>" (ADR-0026).
   */
  EXTENSION_ORIGIN?: string;
  /**
   * Firefox add-on ids (Gecko ids), comma-separated, e.g. "wildweb@nordicnode" (ADR-0032).
   * Setting it lets Firefox's per-install moz-extension:// origins through CORS and lets
   * the Turnstile bridge redirect to https://<sha1(id)>.extensions.allizom.org/.
   */
  FIREFOX_EXTENSION_ID?: string;
  SUPABASE_URL?: string;
  SUPABASE_JWT_SECRET?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_SITE_KEY?: string;
  GAME_SEED?: string;
  /**
   * Secret pepper for wild den keys (ADR-0043): HMAC-SHA256 key, at least 32
   * characters, set with `wrangler secret put WILDS_SECRET_PEPPER`. Without it the
   * Worker refuses wild-site actions (503 wilds_unavailable); curated sites still
   * work. Changing it re-keys every wild den.
   */
  WILDS_SECRET_PEPPER?: string;
  /**
   * Comma-separated real-world event sources to switch off (E1, ADR-0122):
   * "sky", "imo", "noaa-swpc", "festival". Unset means all four are on.
   */
  EVENT_SOURCES_OFF?: string;
}

export const EVENT_SOURCE_NAMES = ["sky", "imo", "noaa-swpc", "festival"] as const;
export type EventSourceName = (typeof EVENT_SOURCE_NAMES)[number];

/** Parses EVENT_SOURCES_OFF into the set of sources to skip. */
export function configuredEventSourcesOff(env?: {
  EVENT_SOURCES_OFF?: string;
}): Set<EventSourceName> {
  const out = new Set<EventSourceName>();
  for (const part of (env?.EVENT_SOURCES_OFF ?? "").split(",")) {
    const name = part.trim().toLowerCase();
    if ((EVENT_SOURCE_NAMES as readonly string[]).includes(name)) {
      out.add(name as EventSourceName);
    }
  }
  return out;
}

/** Named rule flag that flips /challenge to engine v2 doubles (ADR-0118). */
export const BATTLE_RULE_FLAG = "battle-v2";

/**
 * Whether the named battle v2 rule flag is on (ADR-0118). The flag is on by
 * default once B4's balance harness passes; an optional `BATTLE_RULES`
 * comma-separated override (used by tests/drills) can turn it off without a
 * deploy-secret change: an unset value means the default list, and any list
 * without "battle-v2" (including an empty string) falls back to v1.
 */
export function battleV2Enabled(env?: { BATTLE_RULES?: string }): boolean {
  const raw = env?.BATTLE_RULES;
  if (raw === undefined) {
    return true;
  }
  return raw
    .split(",")
    .map((flag) => flag.trim())
    .includes(BATTLE_RULE_FLAG);
}

export const EXTENSION_ORIGIN_PREFIX = "chrome-extension://";

const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

function extensionIdFromOrigin(origin: string): string | null {
  const id = origin.slice(EXTENSION_ORIGIN_PREFIX.length).replace(/\/+$/, "").toLowerCase();
  return EXTENSION_ID_PATTERN.test(id) ? id : null;
}

/**
 * Every configured extension origin, normalised to `chrome-extension://<id>`.
 * Entries that are not a valid extension origin are ignored (fail closed).
 */
export function configuredExtensionOrigins(env: ServerEnv): string[] {
  const raw = env.EXTENSION_ORIGIN ?? "";
  const origins: string[] = [];
  for (const part of raw.split(",")) {
    const origin = part.trim();
    if (!origin.startsWith(EXTENSION_ORIGIN_PREFIX)) {
      continue;
    }
    const id = extensionIdFromOrigin(origin);
    if (!id) {
      continue;
    }
    const normalised = `${EXTENSION_ORIGIN_PREFIX}${id}`;
    if (!origins.includes(normalised)) {
      origins.push(normalised);
    }
  }
  return origins;
}

/** Extension ids (32 chars a-p) from every configured origin. */
export function configuredExtensionIds(env: ServerEnv): string[] {
  return configuredExtensionOrigins(env).map((origin) =>
    origin.slice(EXTENSION_ORIGIN_PREFIX.length),
  );
}

/** First configured origin, or null. Kept for callers that only need one. */
export function configuredExtensionOrigin(env: ServerEnv): string | null {
  return configuredExtensionOrigins(env)[0] ?? null;
}

/** First configured extension id, or null. */
export function configuredExtensionId(env: ServerEnv): string | null {
  return configuredExtensionIds(env)[0] ?? null;
}

// ---------------------------------------------------------------------------
// Firefox (ADR-0032)
// ---------------------------------------------------------------------------

const GECKO_EMAIL_ID = /^[a-zA-Z0-9-._]*@[a-zA-Z0-9-._]+$/;
const GECKO_GUID_ID =
  /^\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}$/;

/**
 * Firefox gives every installation a random internal UUID as its extension origin
 * (moz-extension://<uuid>), so no fixed origin can be allow-listed. Only extensions
 * can have this scheme; web pages cannot.
 */
const MOZ_EXTENSION_ORIGIN =
  /^moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Valid Gecko add-on ids from FIREFOX_EXTENSION_ID; invalid entries are ignored. */
export function configuredFirefoxExtensionIds(env: ServerEnv): string[] {
  const ids: string[] = [];
  for (const part of (env.FIREFOX_EXTENSION_ID ?? "").split(",")) {
    const id = part.trim();
    if (id.length === 0 || id.length > 80) {
      continue;
    }
    if ((GECKO_EMAIL_ID.test(id) || GECKO_GUID_ID.test(id)) && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Host of Firefox's identity.getRedirectURL() for an add-on id:
 * <sha1 hex of the id>.extensions.allizom.org (Firefox ext-identity.js).
 */
export async function firefoxRedirectHost(extensionId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(extensionId));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.join("")}.extensions.allizom.org`;
}

/** Redirect hosts for every configured Firefox add-on id. */
export function configuredFirefoxRedirectHosts(env: ServerEnv): Promise<string[]> {
  return Promise.all(configuredFirefoxExtensionIds(env).map(firefoxRedirectHost));
}

export function isFirefoxExtensionOrigin(origin: string): boolean {
  return MOZ_EXTENSION_ORIGIN.test(origin);
}

/**
 * Whether CORS may answer this Origin: a listed Chrome/Edge origin, or, when a
 * Firefox add-on id is configured, any moz-extension:// origin (fail closed otherwise).
 */
export function isAllowedExtensionOrigin(env: ServerEnv, origin: string): boolean {
  if (configuredExtensionOrigins(env).includes(origin)) {
    return true;
  }
  return configuredFirefoxExtensionIds(env).length > 0 && isFirefoxExtensionOrigin(origin);
}
