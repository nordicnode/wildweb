import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const T0 = Date.UTC(2027, 0, 6, 12);
const ME = "user-me";

function setup(options: { rateLimited?: boolean } = {}) {
  const repository = new MemoryGameRepository(() => T0);
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-me" ? { userId: ME, displayName: "Ada" } : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: "test-game-seed",
    now: () => T0,
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 17 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  async function get(path: string, token: string | null = "token-me") {
    const headers = new Headers();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const res = await app.request(path, { headers }, env);
    return { res, body: (await res.json()) as Record<string, unknown> };
  }

  return { repository, get };
}

describe("GET /chronicle (ADR-0185)", () => {
  it("requires auth and enforces the rate limit", async () => {
    const ctx = setup();
    expect((await ctx.get("/chronicle", null)).res.status).toBe(401);
    const limited = setup({ rateLimited: true });
    expect((await limited.get("/chronicle")).res.status).toBe(429);
  });

  it("pages the Chronicle newest first with a cursor", async () => {
    const ctx = setup();
    for (let i = 0; i < 7; i++) {
      await ctx.repository.chronicleAdd({
        kind: "den_flip",
        text: `Mossborn took a Swamp den #${i}.`,
        biome: "swamp",
        tribe: "mossborn",
        now: T0 + i * 1000,
      });
    }
    const first = await ctx.get("/chronicle?limit=5");
    expect(first.res.status).toBe(200);
    const entries = first.body.entries as Array<{ id: number; text: string; kind: string }>;
    expect(entries).toHaveLength(5);
    expect(entries[0]?.text).toContain("#6");
    const nextBefore = first.body.nextBefore as number;
    expect(nextBefore).toBe(entries[4]?.id);

    const second = await ctx.get(`/chronicle?limit=5&before=${nextBefore}`);
    const rest = second.body.entries as Array<{ id: number; text: string }>;
    expect(rest).toHaveLength(2);
    expect(second.body.nextBefore).toBeNull();
    expect(rest.every((e) => e.id < nextBefore)).toBe(true);
    expect(JSON.stringify(entries)).not.toContain("http");
  });

  it("rejects a malformed cursor or limit", async () => {
    const ctx = setup();
    expect((await ctx.get("/chronicle?before=abc")).res.status).toBe(400);
    expect((await ctx.get("/chronicle?limit=-1")).res.status).toBe(400);
  });
});
