import { describe, expect, it } from "vitest";
import { isSignInConfigured, isTurnstileConfigured, readExtensionConfig } from "../src/config";

describe("extension config", () => {
  it("treats an empty environment as unconfigured", () => {
    const config = readExtensionConfig({});
    expect(config).toEqual({
      supabaseUrl: "",
      supabaseAnonKey: "",
      apiUrl: "",
      turnstileSiteKey: "",
      authProviders: ["google", "github"],
    });
    expect(isSignInConfigured(config)).toBe(false);
    expect(isTurnstileConfigured(config)).toBe(false);
  });

  it("normalises trailing slashes and accepts valid URLs", () => {
    const config = readExtensionConfig({
      VITE_SUPABASE_URL: " https://project.supabase.co/ ",
      VITE_SUPABASE_ANON_KEY: " anon-key ",
      VITE_API_URL: "https://api.wildweb.example///",
      VITE_TURNSTILE_SITE_KEY: "site-key",
    });
    expect(config).toEqual({
      supabaseUrl: "https://project.supabase.co",
      supabaseAnonKey: "anon-key",
      apiUrl: "https://api.wildweb.example",
      turnstileSiteKey: "site-key",
      authProviders: ["google", "github"],
    });
    expect(isSignInConfigured(config)).toBe(true);
    expect(isTurnstileConfigured(config)).toBe(true);
  });

  it("rejects non-http URLs and missing keys", () => {
    const config = readExtensionConfig({
      VITE_SUPABASE_URL: "javascript:alert(1)",
      VITE_SUPABASE_ANON_KEY: "anon-key",
      VITE_API_URL: "not a url",
    });
    expect(config.supabaseUrl).toBe("");
    expect(config.apiUrl).toBe("");
    expect(isSignInConfigured(config)).toBe(false);
  });

  it("keeps sign-in configurable without a Turnstile site key", () => {
    const config = readExtensionConfig({
      VITE_SUPABASE_URL: "https://project.supabase.co",
      VITE_SUPABASE_ANON_KEY: "anon-key",
      VITE_API_URL: "http://127.0.0.1:8787",
    });
    expect(isSignInConfigured(config)).toBe(true);
    expect(isTurnstileConfigured(config)).toBe(false);
  });

  it("reads the live sign-in providers from VITE_AUTH_PROVIDERS (task #87)", () => {
    const base = {
      VITE_SUPABASE_URL: "https://project.supabase.co",
      VITE_SUPABASE_ANON_KEY: "anon-key",
      VITE_API_URL: "https://api.wildweb.example",
    };
    const githubOnly = readExtensionConfig({ ...base, VITE_AUTH_PROVIDERS: "github" });
    expect(githubOnly.authProviders).toEqual(["github"]);
    expect(isSignInConfigured(githubOnly)).toBe(true);

    const both = readExtensionConfig({ ...base, VITE_AUTH_PROVIDERS: " GitHub, google github " });
    expect(both.authProviders).toEqual(["github", "google"]);

    // A list with no provider we support is a build mistake: sign-in counts
    // as unconfigured rather than showing a button that dead-ends.
    const none = readExtensionConfig({ ...base, VITE_AUTH_PROVIDERS: "myspace" });
    expect(none.authProviders).toEqual([]);
    expect(isSignInConfigured(none)).toBe(false);
  });
});
