import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { isAllowedTurnstileRedirect, isSafeSiteKey } from "../src/turnstile-page";

const app = createApp({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
});
const EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";
const OTHER_EXTENSION_ID = "ponmlkjihgfedcbaponmlkjihgfedcba";
const ENV = { EXTENSION_ORIGIN: `chrome-extension://${EXTENSION_ID}` };
const REDIRECT = `https://${EXTENSION_ID}.chromiumapp.org/turnstile`;

describe("GET /turnstile", () => {
  it("renders the Turnstile widget page with a nonce CSP and escaped config", async () => {
    const res = await app.request(
      `/turnstile?redirect_uri=${encodeURIComponent(REDIRECT)}&sitekey=site-key-1`,
      {},
      ENV,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const csp = res.headers.get("Content-Security-Policy") ?? "";
    const nonceMatch = /'nonce-([a-f0-9]+)'/.exec(csp);
    expect(nonceMatch).not.toBeNull();
    expect(csp).toContain("https://challenges.cloudflare.com");
    expect(csp).toContain("default-src 'none'");

    const html = await res.text();
    expect(html).toContain(`nonce="${nonceMatch?.[1]}"`);
    expect(html).toContain("https://challenges.cloudflare.com/turnstile/v0/api.js");
    expect(html).toContain(JSON.stringify("site-key-1"));
    expect(html).toContain(JSON.stringify(REDIRECT));
    expect(html).toContain("window.turnstile.render");
    expect(html).toContain('url.searchParams.set("token", token)');
  });

  it("uses the Worker TURNSTILE_SITE_KEY env when no sitekey query is given", async () => {
    const res = await app.request(
      `/turnstile?redirect_uri=${encodeURIComponent(REDIRECT)}`,
      {},
      { ...ENV, TURNSTILE_SITE_KEY: "env-site-key" },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(JSON.stringify("env-site-key"));
  });

  it("accepts a matching sitekey query and rejects a mismatched one when env is set", async () => {
    const env = { ...ENV, TURNSTILE_SITE_KEY: "env-site-key" };
    const matching = await app.request(
      `/turnstile?redirect_uri=${encodeURIComponent(REDIRECT)}&sitekey=env-site-key`,
      {},
      env,
    );
    expect(matching.status).toBe(200);

    const mismatched = await app.request(
      `/turnstile?redirect_uri=${encodeURIComponent(REDIRECT)}&sitekey=attacker-key`,
      {},
      env,
    );
    expect(mismatched.status).toBe(400);
    const body = (await mismatched.json()) as { error: { code: string } };
    expect(body.error.code).toBe("bad_request");
  });

  it("refuses every redirect when EXTENSION_ORIGIN is not configured", async () => {
    const res = await app.request(
      `/turnstile?redirect_uri=${encodeURIComponent(REDIRECT)}&sitekey=site-key-1`,
      {},
      {},
    );
    expect(res.status).toBe(400);
  });

  it("rejects missing or non-chromiumapp redirect URIs", async () => {
    const cases = [
      "",
      "https://evil.example/turnstile",
      "http://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/turnstile",
      "https://chromiumapp.org/turnstile",
      "https://evil.chromiumapp.org.evil.example/turnstile",
      `https://${OTHER_EXTENSION_ID}.chromiumapp.org/turnstile`,
      `https://${EXTENSION_ID}.chromiumapp.org:8443/turnstile`,
      "not-a-url",
    ];
    for (const redirect of cases) {
      const query = redirect
        ? `?redirect_uri=${encodeURIComponent(redirect)}&sitekey=site-key-1`
        : "?sitekey=site-key-1";
      const res = await app.request(`/turnstile${query}`, {}, ENV);
      expect(res.status, redirect).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("bad_request");
    }
  });

  it("rejects missing or unsafe site keys", async () => {
    for (const sitekey of ["", "bad key", "<script>", "x".repeat(101)]) {
      const res = await app.request(
        `/turnstile?redirect_uri=${encodeURIComponent(REDIRECT)}&sitekey=${encodeURIComponent(sitekey)}`,
        {},
        ENV,
      );
      expect(res.status, sitekey).toBe(400);
    }
    const missing = await app.request(
      `/turnstile?redirect_uri=${encodeURIComponent(REDIRECT)}`,
      {},
      ENV,
    );
    expect(missing.status).toBe(400);
  });
});

describe("turnstile page validators", () => {
  it("allows only our own extension's https chromiumapp.org redirect", () => {
    expect(isAllowedTurnstileRedirect(REDIRECT, EXTENSION_ID)).toBe(true);
    expect(
      isAllowedTurnstileRedirect(`https://${OTHER_EXTENSION_ID}.chromiumapp.org/x`, EXTENSION_ID),
    ).toBe(false);
    expect(isAllowedTurnstileRedirect(REDIRECT, null)).toBe(false);
    expect(isAllowedTurnstileRedirect("https://evil.example", EXTENSION_ID)).toBe(false);
    expect(isAllowedTurnstileRedirect("https://.chromiumapp.org/x", EXTENSION_ID)).toBe(false);
    expect(isAllowedTurnstileRedirect(null, EXTENSION_ID)).toBe(false);
  });

  it("accepts only simple site keys", () => {
    expect(isSafeSiteKey("0x4AAAAAA_site-key")).toBe(true);
    expect(isSafeSiteKey("site key")).toBe(false);
    expect(isSafeSiteKey(undefined)).toBe(false);
  });
});
