import { describe, expect, it } from "vitest";
import { computeCodeChallenge, generateCodeVerifier } from "../src/pkce";

describe("PKCE helpers", () => {
  it("matches the RFC 7636 S256 test vector", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    await expect(computeCodeChallenge(verifier)).resolves.toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("generates a 43-character base64url verifier from random bytes", () => {
    const verifier = generateCodeVerifier((length) =>
      Uint8Array.from({ length }, (_, index) => index),
    );
    expect(verifier).toHaveLength(43);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("uses fresh randomness by default", () => {
    const first = generateCodeVerifier();
    const second = generateCodeVerifier();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
  });
});
