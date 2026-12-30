export interface ServerEnv {
  EXTENSION_ORIGIN?: string;
  SUPABASE_URL?: string;
  SUPABASE_JWT_SECRET?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_SITE_KEY?: string;
  GAME_SEED?: string;
  RATE_LIMIT_KV?: KVNamespace;
}

export const EXTENSION_ORIGIN_PREFIX = "chrome-extension://";

export function configuredExtensionOrigin(env: ServerEnv): string | null {
  const origin = env.EXTENSION_ORIGIN?.trim();
  if (!origin?.startsWith(EXTENSION_ORIGIN_PREFIX)) {
    return null;
  }
  return origin;
}

const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

export function configuredExtensionId(env: ServerEnv): string | null {
  const origin = configuredExtensionOrigin(env);
  if (!origin) {
    return null;
  }
  const id = origin.slice(EXTENSION_ORIGIN_PREFIX.length).replace(/\/+$/, "").toLowerCase();
  return EXTENSION_ID_PATTERN.test(id) ? id : null;
}
