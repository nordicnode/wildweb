import type { RateLimitStore } from "../src/rate-limit";

export const TEST_EXTENSION_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

export class MemoryKv implements RateLimitStore {
  readonly entries = new Map<string, string>();

  async get(key: string, _type: "text"): Promise<string | null> {
    return this.entries.get(key) ?? null;
  }

  async put(key: string, value: string, _options?: { expirationTtl: number }): Promise<void> {
    this.entries.set(key, value);
  }
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlEncodeText(text: string): string {
  return base64UrlEncode(new TextEncoder().encode(text));
}
