import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import {
  configuredFirefoxExtensionIds,
  configuredFirefoxRedirectHosts,
  firefoxRedirectHost,
  isAllowedExtensionOrigin,
  isFirefoxExtensionOrigin,
} from "../src/config";
import { isAllowedTurnstileRedirect } from "../src/turnstile-page";

// ADR-0032: Firefox gives each install a random moz-extension://<uuid> origin and
// redirects sign-in to https://<sha1(gecko id)>.extensions.allizom.org/.
const GECKO_ID = "wildweb@nordicnode";
const FIREFOX_HOST = "73441118ccf85890cd13400f9d9d8e1fc715c8b3.extensions.allizom.org";
const MOZ_ORIGIN = "moz-extension://0b6c4f7e-2d6a-4c1e-9b8a-3f2e1d0c9b8a";
const CHROME_ID = "ponmlkjihgfedcbaponmlkjihgfedcba";
const env = { EXTENSION_ORIGIN: `chrome-extension://${CHROME_ID}`, FIREFOX_EXTENSION_ID: GECKO_ID };
const chromeOnly = { EXTENSION_ORIGIN: `chrome-extension://${CHROME_ID}` };

const app = createApp({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
});

function preflight(origin: string, environment: Record<string, string>) {
  return app.request(
    "/health",
    { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "GET" } },
    environment,
  );
}

function turnstile(redirect: string, environment: Record<string, string>) {
  return app.request(
    `/turnstile?redirect_uri=${encodeURIComponent(redirect)}&sitekey=site-key-1`,
    {},
    environment,
  );
}

describe("Firefox add-on config", () => {
  it("parses Gecko ids (email-style or GUID), dropping junk and duplicates", () => {
    expect(
      configuredFirefoxExtensionIds({
        FIREFOX_EXTENSION_ID: ` ${GECKO_ID} ,not an id,${GECKO_ID},{0b6c4f7e-2d6a-4c1e-9b8a-3f2e1d0c9b8a}, `,
      }),
    ).toEqual([GECKO_ID, "{0b6c4f7e-2d6a-4c1e-9b8a-3f2e1d0c9b8a}"]);
    expect(configuredFirefoxExtensionIds({})).toEqual([]);
  });

  it("derives the same redirect host Firefox's identity.getRedirectURL() uses", async () => {
    expect(await firefoxRedirectHost(GECKO_ID)).toBe(FIREFOX_HOST);
    expect(await configuredFirefoxRedirectHosts(env)).toEqual([FIREFOX_HOST]);
    expect(await configuredFirefoxRedirectHosts(chromeOnly)).toEqual([]);
  });

  it("recognises only well-formed moz-extension origins", () => {
    expect(isFirefoxExtensionOrigin(MOZ_ORIGIN)).toBe(true);
    for (const origin of [
      "moz-extension://not-a-uuid",
      `${MOZ_ORIGIN}/`,
      `${MOZ_ORIGIN}.evil.example`,
      "https://0b6c4f7e-2d6a-4c1e-9b8a-3f2e1d0c9b8a.example",
      `chrome-extension://${CHROME_ID}`,
    ]) {
      expect(isFirefoxExtensionOrigin(origin), origin).toBe(false);
    }
  });
});

describe("CORS for Firefox", () => {
  it("answers a moz-extension origin only when a Firefox id is configured", async () => {
    const allowed = await preflight(MOZ_ORIGIN, env);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe(MOZ_ORIGIN);

    expect((await preflight(MOZ_ORIGIN, chromeOnly)).status).toBe(403);
    expect(isAllowedExtensionOrigin(chromeOnly, MOZ_ORIGIN)).toBe(false);
  });

  it("keeps Chrome/Edge behaviour and still refuses web pages", async () => {
    const chrome = await preflight(`chrome-extension://${CHROME_ID}`, env);
    expect(chrome.status).toBe(204);
    expect((await preflight("https://evil.example", env)).status).toBe(403);
    expect((await preflight("moz-extension://garbage", env)).status).toBe(403);
  });
});

describe("Turnstile bridge for Firefox", () => {
  it("redirects to the configured add-on's allizom host and nowhere else", async () => {
    expect((await turnstile(`https://${FIREFOX_HOST}/turnstile`, env)).status).toBe(200);
    expect((await turnstile(`https://${CHROME_ID}.chromiumapp.org/turnstile`, env)).status).toBe(
      200,
    );
    const otherAddon = await firefoxRedirectHost("someone-else@example");
    for (const redirect of [
      `https://${otherAddon}/turnstile`,
      `https://${FIREFOX_HOST}:8443/turnstile`,
      `http://${FIREFOX_HOST}/turnstile`,
      `https://${FIREFOX_HOST}.evil.example/turnstile`,
      `https://evil.example/${FIREFOX_HOST}/turnstile`,
    ]) {
      expect((await turnstile(redirect, env)).status, redirect).toBe(400);
    }
    // Without FIREFOX_EXTENSION_ID the Firefox host is refused (fail closed).
    expect((await turnstile(`https://${FIREFOX_HOST}/turnstile`, chromeOnly)).status).toBe(400);
  });

  it("validator accepts Firefox hosts alone and still fails closed with nothing configured", () => {
    expect(isAllowedTurnstileRedirect(`https://${FIREFOX_HOST}/x`, [], [FIREFOX_HOST])).toBe(true);
    expect(isAllowedTurnstileRedirect(`https://${FIREFOX_HOST}/x`, [], [])).toBe(false);
    expect(isAllowedTurnstileRedirect(`https://${FIREFOX_HOST}/x`, null)).toBe(false);
  });
});
