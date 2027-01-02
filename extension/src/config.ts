import type { OAuthProvider } from "./auth";

export interface ExtensionConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  apiUrl: string;
  turnstileSiteKey: string;
  /**
   * The sign-in providers live in this build (`VITE_AUTH_PROVIDERS`, task
   * #87). Only these get a button: a provider that is off in Supabase, or
   * still in Google Testing, must not be offered as a dead end.
   */
  authProviders: OAuthProvider[];
}

/** Every provider the panel can offer, in the default button order. */
export const AUTH_PROVIDERS: readonly OAuthProvider[] = ["google", "github"];

function normalizeUrl(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return "";
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return "";
    }
    return trimmed.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function normalizeKey(value: string | undefined): string {
  return value?.trim() ?? "";
}

/**
 * Parse `VITE_AUTH_PROVIDERS` ("github", "google,github"). Unset or empty
 * keeps both buttons, so builds made before task #87 are unchanged. A list
 * naming no supported provider parses to none, and sign-in then counts as
 * unconfigured instead of showing a button that cannot work.
 */
export function parseAuthProviders(value: string | undefined): OAuthProvider[] {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return [...AUTH_PROVIDERS];
  }
  const providers: OAuthProvider[] = [];
  for (const token of trimmed.toLowerCase().split(/[\s,]+/)) {
    if ((AUTH_PROVIDERS as readonly string[]).includes(token)) {
      const provider = token as OAuthProvider;
      if (!providers.includes(provider)) {
        providers.push(provider);
      }
    }
  }
  return providers;
}

export function readExtensionConfig(env?: Record<string, string | undefined>): ExtensionConfig {
  const source = env ?? (import.meta.env as Record<string, string | undefined>);
  return {
    supabaseUrl: normalizeUrl(source.VITE_SUPABASE_URL),
    supabaseAnonKey: normalizeKey(source.VITE_SUPABASE_ANON_KEY),
    apiUrl: normalizeUrl(source.VITE_API_URL),
    turnstileSiteKey: normalizeKey(source.VITE_TURNSTILE_SITE_KEY),
    authProviders: parseAuthProviders(source.VITE_AUTH_PROVIDERS),
  };
}

export function isSignInConfigured(config: ExtensionConfig): boolean {
  return Boolean(
    config.supabaseUrl && config.supabaseAnonKey && config.apiUrl && config.authProviders.length,
  );
}

export function isTurnstileConfigured(config: ExtensionConfig): boolean {
  return Boolean(config.turnstileSiteKey);
}
