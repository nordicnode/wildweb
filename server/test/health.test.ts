import { GAME_VERSION } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import app from "../src/index";

describe("GET /health", () => {
  it("returns ok and the game version", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: GAME_VERSION });
  });

  it("returns 404 for an unknown route", async () => {
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
  });
});
