import { computeCodeChallenge, generateCodeVerifier } from "./pkce";
import type { AuthSession, AuthStore } from "./session";

export type OAuthProvider = "google" | "github";

export interface OAuthConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

/** How a sign-in popup ended without a session (task #87). */
export type AuthFailure = "closed" | "denied";

export interface AuthErrorDetails {
  /** The provider the player tried. */
  provider?: OAuthProvider | undefined;
  failure?: AuthFailure | undefined;
  /** The other live provider to point the player at, when there is one. */
  fallback?: OAuthProvider | undefined;
}

export class AuthError extends Error {
  readonly provider: OAuthProvider | undefined;
  readonly failure: AuthFailure | undefined;
  readonly fallback: OAuthProvider | undefined;

  constructor(
    message: string,
    readonly status?: number,
    details: AuthErrorDetails = {},
  ) {
    super(message);
    this.name = "AuthError";
    this.provider = details.provider;
    this.failure = details.failure;
    this.fallback = details.fallback;
  }
}

export function isRetryableAuthStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export type LaunchWebAuthFlow = (options: {
  url: string;
  interactive: boolean;
}) => Promise<string | undefined>;

export function chromeLaunchWebAuthFlow(options: {
  url: string;
  interactive: boolean;
}): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow(options, (redirectUrl) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new AuthError(error.message ?? "The browser sign-in window failed"));
        return;
      }
      resolve(redirectUrl);
    });
  });
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function buildAuthorizeUrl(
  config: OAuthConfig,
  params: { provider: OAuthProvider; redirectTo: string; codeChallenge: string },
): string {
  const url = new URL(`${stripTrailingSlash(config.supabaseUrl)}/auth/v1/authorize`);
  url.searchParams.set("provider", params.provider);
  url.searchParams.set("redirect_to", params.redirectTo);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "s256");
  return url.toString();
}

export function parseAuthorizationRedirect(redirectUrl: string): string {
  let url: URL;
  try {
    url = new URL(redirectUrl);
  } catch {
    throw new AuthError("Sign-in returned an invalid redirect");
  }
  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
  const read = (key: string) => url.searchParams.get(key) ?? hashParams.get(key);
  const error = read("error_description") ?? read("error");
  if (error) {
    throw new AuthError(`Sign-in failed: ${error}`);
  }
  const code = read("code");
  if (!code) {
    throw new AuthError("Sign-in did not return an authorization code");
  }
  return code;
}

function parseTokenResponse(body: unknown, nowMs: number): AuthSession {
  if (typeof body !== "object" || body === null) {
    throw new AuthError("Sign-in returned an invalid token response");
  }
  const record = body as Record<string, unknown>;
  const accessToken = record.access_token;
  const refreshToken = record.refresh_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    throw new AuthError("Sign-in response is missing an access token");
  }
  if (typeof refreshToken !== "string" || refreshToken.length === 0) {
    throw new AuthError("Sign-in response is missing a refresh token");
  }
  let expiresAt: number;
  if (typeof record.expires_at === "number" && Number.isFinite(record.expires_at)) {
    expiresAt = record.expires_at * 1000;
  } else if (typeof record.expires_in === "number" && Number.isFinite(record.expires_in)) {
    expiresAt = nowMs + record.expires_in * 1000;
  } else {
    expiresAt = nowMs + 60 * 60 * 1000;
  }
  return { accessToken, refreshToken, expiresAt };
}

async function postToken(
  config: OAuthConfig,
  grant: string,
  body: Record<string, string>,
  fetchImpl: typeof fetch,
  now: () => number,
): Promise<AuthSession> {
  const response = await fetchImpl(
    `${stripTrailingSlash(config.supabaseUrl)}/auth/v1/token?grant_type=${grant}`,
    {
      method: "POST",
      headers: {
        apikey: config.supabaseAnonKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  if (!response.ok) {
    throw new AuthError(
      `Sign-in token request failed with status ${response.status}`,
      response.status,
    );
  }
  return parseTokenResponse(await response.json(), now());
}

export function exchangePkceCode(options: {
  config: OAuthConfig;
  code: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<AuthSession> {
  return postToken(
    options.config,
    "pkce",
    { auth_code: options.code, code_verifier: options.codeVerifier },
    options.fetchImpl ?? fetch,
    options.now ?? Date.now,
  );
}

export function refreshAccessToken(options: {
  config: OAuthConfig;
  refreshToken: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<AuthSession> {
  return postToken(
    options.config,
    "refresh_token",
    { refresh_token: options.refreshToken },
    options.fetchImpl ?? fetch,
    options.now ?? Date.now,
  );
}

const EXPIRY_SKEW_MS = 30_000;

export interface AuthManagerOptions {
  config: OAuthConfig;
  /** Providers live in this build; a closed popup names the other one. */
  providers?: readonly OAuthProvider[];
  store: AuthStore;
  redirectUrl: string;
  launchWebAuthFlow: LaunchWebAuthFlow;
  fetchImpl?: typeof fetch;
  now?: () => number;
  randomBytes?: (length: number) => Uint8Array;
}

export interface AuthManager {
  signIn(provider: OAuthProvider): Promise<AuthSession>;
  ensureAccessToken(options?: { forceRefresh?: boolean }): Promise<string | null>;
  refresh(): Promise<AuthSession | null>;
  hasSession(): Promise<boolean>;
  signOut(): Promise<void>;
}

export function createAuthManager(options: AuthManagerOptions): AuthManager {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const config = options.config;

  const exchange = (code: string, codeVerifier: string) =>
    exchangePkceCode({ config, code, codeVerifier, fetchImpl, now });

  const refresh: AuthManager["refresh"] = async () => {
    const refreshToken = await options.store.readRefreshToken();
    if (!refreshToken) {
      return null;
    }
    try {
      const session = await refreshAccessToken({ config, refreshToken, fetchImpl, now });
      await options.store.saveSession(session);
      return session;
    } catch (error) {
      if (
        error instanceof AuthError &&
        error.status !== undefined &&
        !isRetryableAuthStatus(error.status)
      ) {
        await options.store.clear();
        return null;
      }
      throw error;
    }
  };

  return {
    async signIn(provider) {
      const verifier = generateCodeVerifier(options.randomBytes);
      const challenge = await computeCodeChallenge(verifier);
      await options.store.saveVerifier(verifier);
      const authorizeUrl = buildAuthorizeUrl(config, {
        provider,
        redirectTo: options.redirectUrl,
        codeChallenge: challenge,
      });
      // A popup that closes or is denied is how a provider that is off, or
      // still in Google Testing, reaches the player (task #87). Tag it with
      // the provider tried and the other live one, so the copy can name the
      // button that will work instead of saying "try again" forever.
      const providers = options.providers ?? ["google", "github"];
      const fallback = providers.find((candidate) => candidate !== provider);
      const popupError = (message: string, failure: AuthFailure) =>
        new AuthError(message, undefined, { provider, failure, fallback });
      let redirectUrl: string | undefined;
      try {
        redirectUrl = await options.launchWebAuthFlow({ url: authorizeUrl, interactive: true });
      } catch (error) {
        await options.store.takeVerifier();
        throw popupError(
          error instanceof Error ? error.message : "Sign-in was cancelled",
          "closed",
        );
      }
      if (!redirectUrl) {
        await options.store.takeVerifier();
        throw popupError("Sign-in was cancelled", "closed");
      }
      let code: string;
      try {
        code = parseAuthorizationRedirect(redirectUrl);
      } catch (error) {
        await options.store.takeVerifier();
        if (error instanceof AuthError && error.message.startsWith("Sign-in failed:")) {
          throw popupError(error.message, "denied");
        }
        throw error;
      }
      const storedVerifier = await options.store.takeVerifier();
      if (!storedVerifier) {
        throw new AuthError("Sign-in expired before it completed. Try again.");
      }
      const session = await exchange(code, storedVerifier);
      await options.store.saveSession(session);
      return session;
    },
    async ensureAccessToken(refreshOptions) {
      if (!refreshOptions?.forceRefresh) {
        const access = await options.store.readAccess();
        if (access && access.expiresAt - now() > EXPIRY_SKEW_MS) {
          return access.accessToken;
        }
      }
      const session = await refresh();
      return session?.accessToken ?? null;
    },
    refresh,
    hasSession() {
      return options.store.hasSession();
    },
    async signOut() {
      await options.store.clear();
    },
  };
}
