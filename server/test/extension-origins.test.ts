import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import {
  configuredExtensionId,
  configuredExtensionIds,
  configuredExtensionOrigin,
  configuredExtensionOrigins,
} from "../src/config";
import { isAllowedTurnstileRedirect } from "../src/turnstile-page";

// ADR-0026: the Edge Add-ons build and the Chrome load-unpacked tester build have
// different extension ids, so EXTENSION_ORIGIN takes a comma-separated list.
const EDGE_ID = "abcdefghijklmnopabcdefghijklmnop";
const CHROME_ID = "ponmlkjihgfedcbaponmlkjihgfedcba";
const UNKNOWN_ID = "aaaaaaaaaaaaaaaabbbbbbbbbbbbbbbb";
const EDGE_ORIGIN = `chrome-extension://${EDGE_ID}`;
const CHROME_ORIGIN = `chrome-extension://${CHROME_ID}`;
const env = { EXTENSION_ORIGIN: ` ${EDGE_ORIGIN} , ${CHROME_ORIGIN}/ ` };

const app = createApp({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
});

describe("configured extension origins", () => {
  it("parses a comma-separated list, trimming spaces and trailing slashes", () => {
    expect(configuredExtensionOrigins(env)).toEqual([EDGE_ORIGIN, CHROME_ORIGIN]);
    expect(configuredExtensionIds(env)).toEqual([EDGE_ID, CHROME_ID]);
    expect(configuredExtensionOrigin(env)).toBe(EDGE_ORIGIN);
    expect(configuredExtensionId(env)).toBe(EDGE_ID);
  });

  it("drops invalid entries and duplicates and fails closed when nothing is valid", () => {
    expect(
      configuredExtensionOrigins({
        EXTENSION_ORIGIN: `https://evil.example,chrome-extension://short,${EDGE_ORIGIN},${EDGE_ORIGIN}`,
      }),
    ).toEqual([EDGE_ORIGIN]);
    expect(configuredExtensionOrigins({ EXTENSION_ORIGIN: "" })).toEqual([]);
    expect(configuredExtensionOrigins({})).toEqual([]);
    expect(configuredExtensionOrigin({ EXTENSION_ORIGIN: "chrome-extension://nope" })).toBeNull();
  });

  it("grants CORS to each listed extension and refuses an unlisted one", async () => {
    for (const origin of [EDGE_ORIGIN, CHROME_ORIGIN]) {
      const res = await app.request(
        "/health",
        { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "GET" } },
        env,
      );
      expect(res.status).toBe(204);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    }
    const refused = await app.request(
      "/health",
      {
        method: "OPTIONS",
        headers: {
          Origin: `chrome-extension://${UNKNOWN_ID}`,
          "Access-Control-Request-Method": "GET",
        },
      },
      env,
    );
    expect(refused.status).toBe(403);
  });

  it("lets the Turnstile bridge redirect to each listed extension only", async () => {
    for (const id of [EDGE_ID, CHROME_ID]) {
      const redirect = `https://${id}.chromiumapp.org/turnstile`;
      const res = await app.request(
        `/turnstile?redirect_uri=${encodeURIComponent(redirect)}&sitekey=site-key-1`,
        {},
        env,
      );
      expect(res.status).toBe(200);
    }
    const foreign = await app.request(
      `/turnstile?redirect_uri=${encodeURIComponent(`https://${UNKNOWN_ID}.chromiumapp.org/turnstile`)}&sitekey=site-key-1`,
      {},
      env,
    );
    expect(foreign.status).toBe(400);
  });

  it("accepts a list of ids in the redirect validator", () => {
    const ids = [EDGE_ID, CHROME_ID];
    expect(isAllowedTurnstileRedirect(`https://${CHROME_ID}.chromiumapp.org/x`, ids)).toBe(true);
    expect(isAllowedTurnstileRedirect(`https://${UNKNOWN_ID}.chromiumapp.org/x`, ids)).toBe(false);
    expect(isAllowedTurnstileRedirect(`https://${EDGE_ID}.chromiumapp.org/x`, [])).toBe(false);
  });
});
