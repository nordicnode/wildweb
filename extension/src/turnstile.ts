import type { LaunchWebAuthFlow } from "./auth";

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function buildTurnstileUrl(options: {
  apiUrl: string;
  redirectUri: string;
  siteKey: string;
}): string {
  const url = new URL(`${stripTrailingSlash(options.apiUrl)}/turnstile`);
  url.searchParams.set("redirect_uri", options.redirectUri);
  url.searchParams.set("sitekey", options.siteKey);
  return url.toString();
}

export function parseTurnstileRedirect(redirectUrl: string): string | null {
  try {
    const url = new URL(redirectUrl);
    const token = url.searchParams.get("token");
    return token && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export async function obtainTurnstileToken(options: {
  apiUrl: string;
  siteKey: string;
  redirectUri: string;
  launchWebAuthFlow: LaunchWebAuthFlow;
}): Promise<string | null> {
  const url = buildTurnstileUrl({
    apiUrl: options.apiUrl,
    redirectUri: options.redirectUri,
    siteKey: options.siteKey,
  });
  const redirectUrl = await options.launchWebAuthFlow({ url, interactive: true });
  if (!redirectUrl) {
    return null;
  }
  return parseTurnstileRedirect(redirectUrl);
}
