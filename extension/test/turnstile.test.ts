import { describe, expect, it, vi } from "vitest";
import { buildTurnstileUrl, obtainTurnstileToken, parseTurnstileRedirect } from "../src/turnstile";

const REDIRECT = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/turnstile";

describe("Turnstile bridge", () => {
  it("builds the Worker bridge URL with the redirect and site key", () => {
    const url = new URL(
      buildTurnstileUrl({
        apiUrl: "https://api.wildweb.example/",
        redirectUri: REDIRECT,
        siteKey: "site-key-1",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://api.wildweb.example/turnstile");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("sitekey")).toBe("site-key-1");
  });

  it("parses the token from the redirect URL", () => {
    expect(parseTurnstileRedirect(`${REDIRECT}?token=abc123`)).toBe("abc123");
    expect(parseTurnstileRedirect(`${REDIRECT}?token=`)).toBeNull();
    expect(parseTurnstileRedirect(`${REDIRECT}`)).toBeNull();
    expect(parseTurnstileRedirect("not a url")).toBeNull();
  });

  it("launches the auth flow on the bridge URL and returns the token", async () => {
    const launchWebAuthFlow = vi.fn(async () => `${REDIRECT}?token=turnstile-token-1`);
    const token = await obtainTurnstileToken({
      apiUrl: "https://api.wildweb.example",
      siteKey: "site-key-1",
      redirectUri: REDIRECT,
      launchWebAuthFlow,
    });
    expect(token).toBe("turnstile-token-1");
    expect(launchWebAuthFlow).toHaveBeenCalledWith({
      url: buildTurnstileUrl({
        apiUrl: "https://api.wildweb.example",
        redirectUri: REDIRECT,
        siteKey: "site-key-1",
      }),
      interactive: true,
    });
  });

  it("returns null when the flow is cancelled", async () => {
    const token = await obtainTurnstileToken({
      apiUrl: "https://api.wildweb.example",
      siteKey: "site-key-1",
      redirectUri: REDIRECT,
      launchWebAuthFlow: async () => undefined,
    });
    expect(token).toBeNull();
  });
});
