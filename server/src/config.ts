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
