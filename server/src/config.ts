export interface ServerEnv {
  /**
   * One or more packed extension origins, comma-separated, e.g.
   * "chrome-extension://<edge-store-id>,chrome-extension://<chrome-tester-id>" (ADR-0026).
   */
  EXTENSION_ORIGIN?: string;
  SUPABASE_URL?: string;
  SUPABASE_JWT_SECRET?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_SITE_KEY?: string;
  GAME_SEED?: string;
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
