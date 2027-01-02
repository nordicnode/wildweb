import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { TEST_EXTENSION_ORIGIN } from "./helpers";

const app = createApp({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
});
const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
const foreignOrigin = "https://evil.example";

describe("CORS", () => {
  it("answers a preflight from the configured extension origin", async () => {
    const res = await app.request(
      "/health",
      {
        method: "OPTIONS",
        headers: {
          Origin: TEST_EXTENSION_ORIGIN,
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers": "Authorization",
        },
      },
      env,
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(TEST_EXTENSION_ORIGIN);
    expect(res.headers.get("Access-Control-Allow-Origin")).not.toBe("*");
    expect(res.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
    // DELETE /me (ADR-0585) must survive preflight.
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("DELETE");
  });

  it("adds CORS headers for an allowed origin on a normal request", async () => {
    const res = await app.request("/health", { headers: { Origin: TEST_EXTENSION_ORIGIN } }, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(TEST_EXTENSION_ORIGIN);
    expect(res.headers.get("Vary")).toContain("Origin");
  });

  it("rejects a preflight from a foreign origin with 403", async () => {
    const res = await app.request(
      "/health",
      {
        method: "OPTIONS",
        headers: {
          Origin: foreignOrigin,
          "Access-Control-Request-Method": "GET",
        },
      },
      env,
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(await res.json()).toEqual({
      error: { code: "cors_forbidden", message: "Origin not allowed" },
    });
  });

  it("never grants a foreign origin CORS access on a normal request", async () => {
    const res = await app.request("/health", { headers: { Origin: foreignOrigin } }, env);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("rejects cross-origin requests when EXTENSION_ORIGIN is unset", async () => {
    const res = await app.request(
      "/health",
      { method: "OPTIONS", headers: { Origin: TEST_EXTENSION_ORIGIN } },
      {},
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("refuses to treat a wildcard config as an allowed origin", async () => {
    const res = await app.request(
      "/health",
      { method: "OPTIONS", headers: { Origin: TEST_EXTENSION_ORIGIN } },
      { EXTENSION_ORIGIN: "*" },
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
