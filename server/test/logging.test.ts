import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createCaptureLogger } from "../src/logging";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

describe("request id and structured logs", () => {
  it("sets a request id and never logs tokens, Authorization headers or URLs", async () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const logger = createCaptureLogger(records);
    const app = createApp({
      tokenVerifier: async (token) =>
        token === "super-secret-token-123"
          ? { userId: "user-1", displayName: "Secret Person" }
          : null,
      rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
      repository: new MemoryGameRepository(),
      logger,
    });
    const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

    const ok = await app.request(
      "/me?email=secret%40example.com",
      { headers: { Authorization: "Bearer super-secret-token-123" } },
      env,
    );
    expect(ok.status).toBe(200);
    const requestId = ok.headers.get("X-Request-Id");
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);

    await app.request("/me", { headers: { Authorization: "Bearer super-secret-token-123" } }, env);
    await app.request("/nope", {}, env);
    const bad = await app.request(
      "/me",
      { headers: { Authorization: "Bearer wrong-token-456" } },
      env,
    );
    expect(bad.status).toBe(401);

    expect(records.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(records);
    expect(serialized).not.toContain("super-secret-token-123");
    expect(serialized).not.toContain("wrong-token-456");
    expect(serialized).not.toContain("Bearer");
    expect(serialized.toLowerCase()).not.toContain("authorization");
    expect(serialized).not.toContain("secret@example.com");
    expect(serialized).not.toContain("http://");
    expect(serialized).not.toContain("https://");
    expect(serialized).not.toContain("url");
    expect(records.some((record) => record.fields.requestId === requestId)).toBe(true);
    expect(
      records.some(
        (record) => record.event === "request_completed" && record.fields.status === 401,
      ),
    ).toBe(true);
  });

  it("logs an unhandled error with a request id and no error details", async () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const app = createApp({
      logger: createCaptureLogger(records),
      extend: (instance) => {
        instance.get("/boom", () => {
          throw new Error("token=super-secret-token-123");
        });
      },
    });
    const res = await app.request("/boom");
    expect(res.status).toBe(500);
    expect(res.headers.get("X-Request-Id")).toBeTruthy();
    const serialized = JSON.stringify(records);
    expect(serialized).toContain("unhandled_error");
    expect(serialized).not.toContain("super-secret-token-123");
  });
});

describe("default JSON logger", () => {
  it("writes safe structured lines to the console", async () => {
    const lines: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    try {
      const app = createApp({
        tokenVerifier: async (token) =>
          token === "super-secret-token-123"
            ? { userId: "user-1", displayName: "Secret Person" }
            : null,
        rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
        repository: new MemoryGameRepository(),
      });
      const res = await app.request(
        "/me?email=secret%40example.com",
        { headers: { Authorization: "Bearer super-secret-token-123" } },
        { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN },
      );
      expect(res.status).toBe(200);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
    expect(lines.length).toBeGreaterThan(0);
    const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed.some((entry) => entry.event === "request_completed")).toBe(true);
    const joined = lines.join("\n");
    expect(joined).not.toContain("super-secret-token-123");
    expect(joined).not.toContain("Bearer");
    expect(joined.toLowerCase()).not.toContain("authorization");
    expect(joined).not.toContain("secret@example.com");
    expect(joined).not.toContain("url");
  });
});
