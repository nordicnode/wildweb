import type { ServerEnv } from "./config";

export interface TokenPrincipal {
  userId: string;
  /**
   * Always null (board task #71, ADR-0586): the Google/GitHub name in the
   * token is never read, so it can never become the public display name.
   * Signup seeds a generated trainer name instead. The field stays so test
   * principals keep one shape; production verifiers never fill it.
   */
  displayName: string | null;
  /** Token issued-at (seconds), when the token carries one. DELETE /me
   * requires a fresh token as a cheap re-auth (ADR-0585). */
  issuedAt?: number | null;
}

export type TokenVerifier = (token: string) => Promise<TokenPrincipal | null>;

interface JwtHeader {
  alg?: unknown;
  kid?: unknown;
}

// Only the claims authentication needs. Name claims (name, full_name,
// user_name, user_metadata) are deliberately not declared or read (#71).
interface JwtPayload {
  sub?: unknown;
  exp?: unknown;
  iat?: unknown;
  aud?: unknown;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/");
    const padLength = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + "=".repeat(padLength));
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function decodeJsonSegment(segment: string): unknown {
  const bytes = base64UrlToBytes(segment);
  if (!bytes) {
    return null;
  }
  try {
    return JSON.parse(textDecoder.decode(bytes));
  } catch {
    return null;
  }
}

function principalFromPayload(payload: unknown, nowMs: number): TokenPrincipal | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const claims = payload as JwtPayload;
  const { sub, exp, aud } = claims;
  if (typeof sub !== "string" || sub.length === 0) {
    return null;
  }
  if (typeof exp !== "number" || exp * 1000 <= nowMs) {
    return null;
  }
  if (aud !== undefined && aud !== "authenticated") {
    return null;
  }
  return {
    userId: sub,
    displayName: null,
    // Only present when the token carries a numeric iat, so principals
    // without one keep their exact old shape.
    ...(typeof claims.iat === "number" ? { issuedAt: claims.iat } : {}),
  };
}

export function createHs256Verifier(secret: string, now: () => number = Date.now): TokenVerifier {
  let keyPromise: Promise<CryptoKey> | null = null;
  const getKey = () => {
    keyPromise ??= crypto.subtle.importKey(
      "raw",
      textEncoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    return keyPromise;
  };

  return async (token) => {
    const parts = token.split(".");
    if (parts.length !== 3) {
      return null;
    }
    const [headerSegment, payloadSegment, signatureSegment] = parts;
    if (!headerSegment || !payloadSegment || !signatureSegment) {
      return null;
    }
    const header = decodeJsonSegment(headerSegment) as JwtHeader | null;
    if (header?.alg !== "HS256") {
      return null;
    }
    const signature = base64UrlToBytes(signatureSegment);
    if (!signature) {
      return null;
    }
    const data = textEncoder.encode(`${headerSegment}.${payloadSegment}`);
    const valid = await crypto.subtle.verify("HMAC", await getKey(), signature, data);
    if (!valid) {
      return null;
    }
    return principalFromPayload(decodeJsonSegment(payloadSegment), now());
  };
}

interface Jwk extends JsonWebKey {
  kid?: string;
}

interface JwksCache {
  keys: Map<string, Jwk>;
  fetchedAt: number;
}

const JWKS_TTL_MS = 10 * 60 * 1000;

function verifyAlgorithm(
  alg: string,
): AlgorithmIdentifier | RsaHashedImportParams | EcKeyImportParams | null {
  switch (alg) {
    case "ES256":
      return { name: "ECDSA", namedCurve: "P-256" };
    case "RS256":
      return { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    default:
      return null;
  }
}

export function createJwksVerifier(
  supabaseUrl: string,
  now: () => number = Date.now,
): TokenVerifier {
  const baseUrl = supabaseUrl.replace(/\/$/, "");
  let cache: JwksCache | null = null;

  const loadKeys = async (forceRefresh: boolean): Promise<Map<string, Jwk>> => {
    const nowMs = now();
    if (!forceRefresh && cache && nowMs - cache.fetchedAt < JWKS_TTL_MS) {
      return cache.keys;
    }
    const response = await fetch(`${baseUrl}/auth/v1/.well-known/jwks.json`);
    if (!response.ok) {
      throw new Error(`JWKS fetch failed with status ${response.status}`);
    }
    const body = (await response.json()) as { keys?: unknown };
    const keys = new Map<string, Jwk>();
    if (Array.isArray(body.keys)) {
      for (const entry of body.keys) {
        if (typeof entry === "object" && entry !== null) {
          const jwk = entry as Jwk;
          if (typeof jwk.kid === "string") {
            keys.set(jwk.kid, jwk);
          }
        }
      }
    }
    cache = { keys, fetchedAt: nowMs };
    return keys;
  };

  const verifyWithKey = async (
    alg: string,
    jwk: Jwk,
    signingInput: string,
    signature: Uint8Array<ArrayBuffer>,
  ): Promise<boolean> => {
    const importAlg = verifyAlgorithm(alg);
    if (!importAlg) {
      return false;
    }
    const key = await crypto.subtle.importKey("jwk", jwk, importAlg, false, ["verify"]);
    if (alg === "ES256") {
      return crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        signature,
        textEncoder.encode(signingInput),
      );
    }
    return crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      signature,
      textEncoder.encode(signingInput),
    );
  };

  return async (token) => {
    const parts = token.split(".");
    if (parts.length !== 3) {
      return null;
    }
    const [headerSegment, payloadSegment, signatureSegment] = parts;
    if (!headerSegment || !payloadSegment || !signatureSegment) {
      return null;
    }
    const header = decodeJsonSegment(headerSegment) as JwtHeader | null;
    if (!header || typeof header.alg !== "string" || typeof header.kid !== "string") {
      return null;
    }
    const signature = base64UrlToBytes(signatureSegment);
    if (!signature) {
      return null;
    }
    try {
      let keys: Map<string, Jwk>;
      try {
        keys = await loadKeys(false);
      } catch {
        keys = await loadKeys(true);
      }
      let jwk = keys.get(header.kid);
      if (!jwk) {
        keys = await loadKeys(true);
        jwk = keys.get(header.kid);
      }
      if (!jwk) {
        return null;
      }
      const valid = await verifyWithKey(
        header.alg,
        jwk,
        `${headerSegment}.${payloadSegment}`,
        signature,
      );
      if (!valid) {
        return null;
      }
    } catch {
      return null;
    }
    return principalFromPayload(decodeJsonSegment(payloadSegment), now());
  };
}

export function createSupabaseVerifier(
  env: ServerEnv,
  now: () => number = Date.now,
): TokenVerifier {
  if (env.SUPABASE_JWT_SECRET) {
    return createHs256Verifier(env.SUPABASE_JWT_SECRET, now);
  }
  if (env.SUPABASE_URL) {
    return createJwksVerifier(env.SUPABASE_URL, now);
  }
  return async () => null;
}
