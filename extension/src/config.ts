export interface ExtensionConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  apiUrl: string;
  turnstileSiteKey: string;
}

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

export function readExtensionConfig(env?: Record<string, string | undefined>): ExtensionConfig {
  const source = env ?? (import.meta.env as Record<string, string | undefined>);
  return {
    supabaseUrl: normalizeUrl(source.VITE_SUPABASE_URL),
    supabaseAnonKey: normalizeKey(source.VITE_SUPABASE_ANON_KEY),
    apiUrl: normalizeUrl(source.VITE_API_URL),
    turnstileSiteKey: normalizeKey(source.VITE_TURNSTILE_SITE_KEY),
  };
}

export function isSignInConfigured(config: ExtensionConfig): boolean {
  return Boolean(config.supabaseUrl && config.supabaseAnonKey && config.apiUrl);
}

export function isTurnstileConfigured(config: ExtensionConfig): boolean {
  return Boolean(config.turnstileSiteKey);
}
