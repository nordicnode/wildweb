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
});
