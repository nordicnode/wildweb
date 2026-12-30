import { GAME_VERSION } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";

describe("GET /health", () => {
  it("returns ok and the game version without auth", async () => {
    const app = createApp();
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: GAME_VERSION });
  });

  it("returns 404 with the error envelope for an unknown route", async () => {
    const app = createApp();
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: "not_found", message: "Route not found" },
    });
  });

  it("returns 500 with the error envelope when a handler throws", async () => {
    const app = createApp({
      extend: (instance) => {
        instance.get("/boom", () => {
          throw new Error("secret internals");
        });
      },
    });
    const res = await app.request("/boom");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({
      error: { code: "internal_error", message: "Internal server error" },
    });
    expect(JSON.stringify(body)).not.toContain("secret internals");
  });
});
