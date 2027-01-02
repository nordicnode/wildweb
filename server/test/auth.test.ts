import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createHs256Verifier, createJwksVerifier } from "../src/auth";
import { base64UrlEncodeText, MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

function stubApp() {
  const tokens = new Map([
    ["good-token", "user-1"],
    ["other-token", "user-2"],
  ]);
  return createApp({
    tokenVerifier: async (token) => {
      const userId = tokens.get(token);
      return userId ? { userId, displayName: null } : null;
    },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    repository: new MemoryGameRepository(),
  });
}

const env = {
  EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN,
};

describe("auth middleware", () => {
  it("returns 401 with envelope when the token is missing", async () => {
    const app = stubApp();
    const res = await app.request("/me", {}, env);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: "unauthorized", message: "Missing bearer token" },
    });
  });

  it("returns 401 when the Authorization scheme is not Bearer", async () => {
    const app = stubApp();
    const res = await app.request("/me", { headers: { Authorization: "Basic good-token" } }, env);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("unauthorized");
  });

  it("returns 401 for a bad token", async () => {
    const app = stubApp();
    const res = await app.request("/me", { headers: { Authorization: "Bearer bad-token" } }, env);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: "unauthorized", message: "Invalid or expired token" },
    });
  });

  it("attaches userId for a valid token", async () => {
    const app = stubApp();
    const res = await app.request("/me", { headers: { Authorization: "Bearer good-token" } }, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      userId: "user-1",
      profile: null,
      firstWildReady: false,
      creatures: [],
      eggs: [],
      scrolls: [],
      clan: null,
      clanCooldownUntil: null,
      guardedDens: [],
      inventory: [],
    });
  });

  it("returns 401 when the verifier throws", async () => {
    const app = createApp({
      tokenVerifier: async () => {
        throw new Error("boom");
      },
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
      repository: new MemoryGameRepository(),
    });
    const res = await app.request("/me", { headers: { Authorization: "Bearer token" } }, env);
    expect(res.status).toBe(401);
  });
});

describe("HS256 verifier", () => {
  async function sign(secret: string, payload: Record<string, unknown>) {
    const header = base64UrlEncodeText(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const body = base64UrlEncodeText(JSON.stringify(payload));
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${header}.${body}`),
    );
    const signatureSegment = btoa(String.fromCharCode(...new Uint8Array(signature)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    return `${header}.${body}.${signatureSegment}`;
  }

  const now = 1_800_000_000_000;
  const futureExp = Math.floor(now / 1000) + 3600;
  const pastExp = Math.floor(now / 1000) - 10;

  it("accepts a valid token and returns the subject", async () => {
    const verifier = createHs256Verifier("test-secret", () => now);
    const token = await sign("test-secret", {
      sub: "user-1",
      exp: futureExp,
      iat: Math.floor(now / 1000) - 60,
      aud: "authenticated",
    });
    // issuedAt feeds DELETE /me's fresh-token re-auth (ADR-0585).
    expect(await verifier(token)).toEqual({
      userId: "user-1",
      displayName: null,
      issuedAt: Math.floor(now / 1000) - 60,
    });
  });

  it("rejects a token signed with the wrong secret", async () => {
    const verifier = createHs256Verifier("test-secret", () => now);
    const token = await sign("other-secret", { sub: "user-1", exp: futureExp });
    expect(await verifier(token)).toBeNull();
  });

  it("rejects an expired token", async () => {
    const verifier = createHs256Verifier("test-secret", () => now);
    const token = await sign("test-secret", { sub: "user-1", exp: pastExp });
    expect(await verifier(token)).toBeNull();
  });

  it("rejects a token with a foreign audience", async () => {
    const verifier = createHs256Verifier("test-secret", () => now);
    const token = await sign("test-secret", { sub: "user-1", exp: futureExp, aud: "anon" });
    expect(await verifier(token)).toBeNull();
  });

  it("uses the env secret when no verifier is injected", async () => {
    const app = createApp({
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
      repository: new MemoryGameRepository(),
    });
    const token = await sign("env-secret", {
      sub: "user-1",
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    const res = await app.request(
      "/me",
      { headers: { Authorization: `Bearer ${token}` } },
      {
        ...env,
        SUPABASE_JWT_SECRET: "env-secret",
      },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      userId: "user-1",
      profile: null,
      firstWildReady: false,
      creatures: [],
      eggs: [],
      scrolls: [],
      clan: null,
      clanCooldownUntil: null,
      guardedDens: [],
      inventory: [],
    });
  });
});

describe("JWKS verifier", () => {
  it("verifies an ES256 token against a fetched JWKS", async () => {
    const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ]);
    const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
    const kid = "key-1";
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ keys: [{ ...publicJwk, kid, alg: "ES256" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    try {
      const header = base64UrlEncodeText(JSON.stringify({ alg: "ES256", kid, typ: "JWT" }));
      const now = Math.floor(Date.now() / 1000);
      const body = base64UrlEncodeText(
        JSON.stringify({ sub: "user-jwks", exp: now + 3600, aud: "authenticated" }),
      );
      const signingInput = `${header}.${body}`;
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        keyPair.privateKey,
        new TextEncoder().encode(signingInput),
      );
      const signatureSegment = btoa(String.fromCharCode(...new Uint8Array(signature)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
      const token = `${signingInput}.${signatureSegment}`;
      const verifier = createJwksVerifier("https://example.supabase.co");
      expect(await verifier(token)).toEqual({ userId: "user-jwks", displayName: null });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
