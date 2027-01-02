import { describe, expect, it, vi } from "vitest";
import {
  AuthError,
  buildAuthorizeUrl,
  createAuthManager,
  exchangePkceCode,
  parseAuthorizationRedirect,
  refreshAccessToken,
} from "../src/auth";
import { computeCodeChallenge } from "../src/pkce";
import { AUTH_KEYS, createAuthStore } from "../src/session";
import { jsonResponse, MemoryKeyValueStore } from "./fakes";

const CONFIG = {
  supabaseUrl: "https://project.supabase.co",
  supabaseAnonKey: "anon-key",
};
const REDIRECT = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/oauth";
const FIXED_BYTES = Uint8Array.from({ length: 32 }, (_, index) => index);

function tokenBody(overrides: Record<string, unknown> = {}) {
  return {
    access_token: "access-1",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 1_900_000_000,
    refresh_token: "refresh-1",
    ...overrides,
  };
}

function setupManager(
  options: {
    fetchImpl?: typeof fetch;
    launch?: (url: string) => Promise<string | undefined>;
    providers?: Array<"google" | "github">;
  } = {},
) {
  const session = new MemoryKeyValueStore();
  const local = new MemoryKeyValueStore();
  const store = createAuthStore(session, local);
  const launched: string[] = [];
  const manager = createAuthManager({
    config: CONFIG,
    store,
    redirectUrl: REDIRECT,
    randomBytes: () => FIXED_BYTES,
    now: () => 1_890_000_000_000,
    ...(options.providers ? { providers: options.providers } : {}),
    launchWebAuthFlow: async ({ url }) => {
      launched.push(url);
      if (options.launch) {
        return options.launch(url);
      }
      return `${REDIRECT}?code=auth-code-1`;
    },
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  return { manager, store, session, local, launched };
}

describe("authorize URL", () => {
  it("builds the Supabase authorize URL with PKCE parameters", () => {
    const url = new URL(
      buildAuthorizeUrl(CONFIG, {
        provider: "github",
        redirectTo: REDIRECT,
        codeChallenge: "challenge-1",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://project.supabase.co/auth/v1/authorize");
    expect(url.searchParams.get("provider")).toBe("github");
    expect(url.searchParams.get("redirect_to")).toBe(REDIRECT);
    expect(url.searchParams.get("code_challenge")).toBe("challenge-1");
    expect(url.searchParams.get("code_challenge_method")).toBe("s256");
  });

  it("extracts the authorization code and surfaces errors", () => {
    expect(parseAuthorizationRedirect(`${REDIRECT}?code=abc`)).toBe("abc");
    expect(() => parseAuthorizationRedirect(`${REDIRECT}#error=access_denied`)).toThrow(AuthError);
    expect(() => parseAuthorizationRedirect(`${REDIRECT}?error_description=Denied`)).toThrow(
      /Denied/,
    );
    expect(() => parseAuthorizationRedirect(`${REDIRECT}?state=only`)).toThrow(
      /authorization code/,
    );
    expect(() => parseAuthorizationRedirect("not a url")).toThrow(AuthError);
  });
});

describe("token requests", () => {
  it("exchanges the PKCE code with the verifier and anon key", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(tokenBody()));
    const session = await exchangePkceCode({
      config: CONFIG,
      code: "auth-code-1",
      codeVerifier: "verifier-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => 1_890_000_000_000,
    });

    expect(session).toEqual({
      accessToken: "access-1",
      expiresAt: 1_900_000_000_000,
      refreshToken: "refresh-1",
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://project.supabase.co/auth/v1/token?grant_type=pkce");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).apikey).toBe("anon-key");
    expect(JSON.parse(String(init.body))).toEqual({
      auth_code: "auth-code-1",
      code_verifier: "verifier-1",
    });
  });

  it("derives expiry from expires_in when expires_at is absent", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(tokenBody({ expires_at: undefined, expires_in: 120 })),
    );
    const session = await exchangePkceCode({
      config: CONFIG,
      code: "c",
      codeVerifier: "v",
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => 1_000,
    });
    expect(session.expiresAt).toBe(121_000);
  });

  it("rejects malformed token responses", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ access_token: "only-access" }));
    await expect(
      exchangePkceCode({
        config: CONFIG,
        code: "c",
        codeVerifier: "v",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toThrow(AuthError);
  });

  it("refreshes with the refresh token grant", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(tokenBody({ access_token: "access-2", refresh_token: "refresh-2" })),
    );
    const session = await refreshAccessToken({
      config: CONFIG,
      refreshToken: "refresh-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => 1_890_000_000_000,
    });
    expect(session.accessToken).toBe("access-2");
    expect(session.refreshToken).toBe("refresh-2");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://project.supabase.co/auth/v1/token?grant_type=refresh_token");
    expect(JSON.parse(String(init.body))).toEqual({ refresh_token: "refresh-1" });
  });

  it("throws AuthError when the token endpoint fails", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: "invalid_grant" }, 400));
    await expect(
      exchangePkceCode({
        config: CONFIG,
        code: "c",
        codeVerifier: "v",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/status 400/);
  });
});

describe("auth manager sign-in", () => {
  it("runs the PKCE flow and stores tokens in split storage", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(tokenBody()));
    const { manager, session, local, launched } = setupManager({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const result = await manager.signIn("google");
    expect(result.accessToken).toBe("access-1");
    expect(launched).toHaveLength(1);

    const authorizeUrl = new URL(launched[0] as string);
    expect(authorizeUrl.searchParams.get("provider")).toBe("google");
    expect(authorizeUrl.searchParams.get("redirect_to")).toBe(REDIRECT);
    const storedChallenges = await computeCodeChallenge(
      "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
    );
    expect(authorizeUrl.searchParams.get("code_challenge")).toBe(storedChallenges);

    const [tokenUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(tokenUrl).toBe("https://project.supabase.co/auth/v1/token?grant_type=pkce");
    expect(JSON.parse(String(init.body))).toEqual({
      auth_code: "auth-code-1",
      code_verifier: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
    });

    expect(session.data.get(AUTH_KEYS.accessToken)).toBe("access-1");
    expect(session.data.has(AUTH_KEYS.codeVerifier)).toBe(false);
    expect(local.data.get(AUTH_KEYS.refreshToken)).toBe("refresh-1");
  });

  it("fails cleanly when the user cancels the flow", async () => {
    const { manager, session, local } = setupManager({
      launch: async () => undefined,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    await expect(manager.signIn("github")).rejects.toThrow(/cancelled/);
    expect(session.data.size).toBe(0);
    expect(local.data.size).toBe(0);
  });

  it("names the fallback when a sign-in popup is closed or denied (task #87)", async () => {
    const closed = setupManager({
      launch: async () => undefined,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    const closedError = await closed.manager.signIn("google").catch((error: unknown) => error);
    expect(closedError).toBeInstanceOf(AuthError);
    expect(closedError).toMatchObject({
      provider: "google",
      failure: "closed",
      fallback: "github",
    });

    const denied = setupManager({
      launch: async () => `${REDIRECT}?error=access_denied&error_description=Access+blocked`,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    const deniedError = await denied.manager.signIn("google").catch((error: unknown) => error);
    expect(deniedError).toMatchObject({
      provider: "google",
      failure: "denied",
      fallback: "github",
    });

    const thrown = setupManager({
      launch: async () => {
        throw new AuthError("The user did not approve access.");
      },
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    const thrownError = await thrown.manager.signIn("github").catch((error: unknown) => error);
    expect(thrownError).toMatchObject({
      provider: "github",
      failure: "closed",
      fallback: "google",
    });

    // With only one live provider there is no fallback to name.
    const githubOnly = setupManager({
      providers: ["github"],
      launch: async () => undefined,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    const onlyError = await githubOnly.manager.signIn("github").catch((error: unknown) => error);
    expect(onlyError).toMatchObject({ provider: "github", failure: "closed" });
    expect((onlyError as AuthError).fallback).toBeUndefined();
  });
});

describe("access token lifecycle", () => {
  it("refreshes an expired token and persists the rotated session", async () => {
    const sessionStore = new MemoryKeyValueStore();
    const localStore = new MemoryKeyValueStore();
    const store = createAuthStore(sessionStore, localStore);
    await store.saveSession({
      accessToken: "expired",
      expiresAt: 1,
      refreshToken: "refresh-1",
    });
    const fetchMock = vi.fn(async () =>
      jsonResponse(tokenBody({ access_token: "fresh", refresh_token: "refresh-2" })),
    );
    const manager = createAuthManager({
      config: CONFIG,
      store,
      redirectUrl: REDIRECT,
      launchWebAuthFlow: async () => undefined,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => 1_890_000_000_000,
    });

    await expect(manager.ensureAccessToken()).resolves.toBe("fresh");
    expect(sessionStore.data.get(AUTH_KEYS.accessToken)).toBe("fresh");
    expect(localStore.data.get(AUTH_KEYS.refreshToken)).toBe("refresh-2");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("clears the session when refresh is rejected and returns null", async () => {
    const sessionStore = new MemoryKeyValueStore();
    const localStore = new MemoryKeyValueStore();
    const store = createAuthStore(sessionStore, localStore);
    await store.saveSession({
      accessToken: "expired",
      expiresAt: 1,
      refreshToken: "refresh-bad",
    });
    const fetchMock = vi.fn(async () => jsonResponse({ error: "invalid_grant" }, 400));
    const manager = createAuthManager({
      config: CONFIG,
      store,
      redirectUrl: REDIRECT,
      launchWebAuthFlow: async () => undefined,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => 1_890_000_000_000,
    });

    await expect(manager.ensureAccessToken()).resolves.toBeNull();
    await expect(store.hasSession()).resolves.toBe(false);
  });

  it("keeps valid credentials when refresh fails transiently", async () => {
    for (const status of [429, 503]) {
      const sessionStore = new MemoryKeyValueStore();
      const localStore = new MemoryKeyValueStore();
      const store = createAuthStore(sessionStore, localStore);
      await store.saveSession({
        accessToken: "expired",
        expiresAt: 1,
        refreshToken: "refresh-valid",
      });
      const manager = createAuthManager({
        config: CONFIG,
        store,
        redirectUrl: REDIRECT,
        launchWebAuthFlow: async () => undefined,
        fetchImpl: (async () => jsonResponse({ error: "busy" }, status)) as unknown as typeof fetch,
        now: () => 1_890_000_000_000,
      });

      await expect(manager.ensureAccessToken()).rejects.toThrow(AuthError);
      await expect(store.readRefreshToken()).resolves.toBe("refresh-valid");
      expect(sessionStore.data.get(AUTH_KEYS.accessToken)).toBe("expired");
    }
  });

  it("returns a valid token without a network call and can force a refresh", async () => {
    const sessionStore = new MemoryKeyValueStore();
    const localStore = new MemoryKeyValueStore();
    const store = createAuthStore(sessionStore, localStore);
    await store.saveSession({
      accessToken: "valid",
      expiresAt: 1_900_000_000_000,
      refreshToken: "refresh-1",
    });
    const fetchMock = vi.fn(async () =>
      jsonResponse(tokenBody({ access_token: "forced", refresh_token: "refresh-2" })),
    );
    const manager = createAuthManager({
      config: CONFIG,
      store,
      redirectUrl: REDIRECT,
      launchWebAuthFlow: async () => undefined,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => 1_890_000_000_000,
    });

    await expect(manager.ensureAccessToken()).resolves.toBe("valid");
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(manager.ensureAccessToken({ forceRefresh: true })).resolves.toBe("forced");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns null without a refresh token", async () => {
    const manager = createAuthManager({
      config: CONFIG,
      store: createAuthStore(new MemoryKeyValueStore(), new MemoryKeyValueStore()),
      redirectUrl: REDIRECT,
      launchWebAuthFlow: async () => undefined,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    await expect(manager.ensureAccessToken()).resolves.toBeNull();
    await expect(manager.hasSession()).resolves.toBe(false);
  });
});
