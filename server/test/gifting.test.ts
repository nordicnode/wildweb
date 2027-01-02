import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Gifting (ADR-0575): clanmate material gifts, 1/day, max 5, both accounts
// 3+ days old, self-gift blocked. Server-authoritative; no site data.

const START = Date.UTC(2027, 0, 10, 12, 0);
const DAY = 86_400_000;
const USER = "11111111-1111-4111-8111-111111111111";
const MATE = "22222222-2222-4222-8222-222222222222";
const OUTSIDER = "33333333-3333-4333-8333-333333333333";
const CLAN = "44444444-4444-4444-8444-444444444444";

function setup() {
  let nowMs = START;
  const repository = new MemoryGameRepository(() => nowMs);
  const logs: Record<string, unknown>[] = [];
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
    repository,
    logger: {
      info: (event, fields) => logs.push({ event, ...fields }),
      warn: (event, fields) => logs.push({ event, ...fields }),
      error: (event, fields) => logs.push({ event, ...fields }),
    },
    now: () => nowMs,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const gift = (body: unknown) =>
    app.request(
      "/gifts/material",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer token-user" },
        body: JSON.stringify(body),
      },
      { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN },
    );
  return { repository, logs, gift, setNow: (ms: number) => (nowMs = ms) };
}

async function seed(ctx: ReturnType<typeof setup>, ageDays = 10) {
  for (const [id, name] of [
    [USER, "Ada"],
    [MATE, "Bo"],
    [OUTSIDER, "Cy"],
  ] as const) {
    await ctx.repository.createProfileIfMissing(id, name);
    const profile = ctx.repository.profiles.get(id);
    if (profile) profile.createdAt = new Date(START - ageDays * DAY).toISOString();
  }
  for (const id of [USER, MATE]) {
    ctx.repository.clanMembers.set(id, {
      playerId: id,
      clanId: CLAN,
      rank: "member",
      warband: 1,
      joinedAt: START - DAY,
      lastActiveAt: START,
      week: 1,
      weekPoints: 0,
      totalPoints: 0,
      dayIndex: 0,
      dayPoints: 0,
    });
  }
  await ctx.repository.grantMaterial(USER, "peat", 8, START);
}

type Body = { outcome?: string; count?: number; error?: { code: string } };

describe("POST /gifts/material (ADR-0575)", () => {
  it("moves materials to a clanmate and logs count-only", async () => {
    const ctx = setup();
    await seed(ctx);
    const res = await ctx.gift({ recipientId: MATE, material: "peat", count: 3 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Body).outcome).toBe("gifted");
    expect(await ctx.repository.listMaterials(USER)).toEqual([{ material: "peat", count: 5 }]);
    expect(await ctx.repository.listMaterials(MATE)).toEqual([{ material: "peat", count: 3 }]);
    const log = ctx.logs.find((l) => l.event === "gift_sent");
    expect(log).toMatchObject({ material: "peat", count: 3 });
    expect(JSON.stringify(log)).not.toContain(USER);
    expect(JSON.stringify(log)).not.toContain(MATE);
  });

  it("blocks self-gift, non-clanmate, over-cap count and insufficient balance", async () => {
    const ctx = setup();
    await seed(ctx);
    const cases: [unknown, string][] = [
      [{ recipientId: USER, material: "peat", count: 1 }, "self_gift"],
      [{ recipientId: OUTSIDER, material: "peat", count: 1 }, "not_clanmate"],
      [{ recipientId: MATE, material: "peat", count: 6 }, "gift_too_big"],
      [{ recipientId: MATE, material: "peat", count: 0 }, "bad_request"],
      [{ recipientId: MATE, material: "nope", count: 1 }, "bad_request"],
    ];
    for (const [body, code] of cases) {
      const res = await ctx.gift(body);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(((await res.json()) as Body).error?.code).toBe(code);
    }
    await ctx.repository.grantMaterial(USER, "reed", 1, START);
    const poor = await ctx.gift({ recipientId: MATE, material: "reed", count: 2 });
    expect(((await poor.json()) as Body).error?.code).toBe("insufficient_materials");
  });

  it("refuses when the recipient would pass the material cap, spending nothing", async () => {
    const ctx = setup();
    await seed(ctx);
    for (let i = 0; i < 9; i++) await ctx.repository.grantMaterial(MATE, "peat", 100, START);
    await ctx.repository.grantMaterial(MATE, "peat", 99, START);
    const res = await ctx.gift({ recipientId: MATE, material: "peat", count: 2 });
    expect(res.status).toBe(409);
    expect(((await res.json()) as Body).error?.code).toBe("recipient_full");
    expect(await ctx.repository.listMaterials(USER)).toEqual([{ material: "peat", count: 8 }]);
    expect(await ctx.repository.listMaterials(MATE)).toEqual([{ material: "peat", count: 999 }]);
    // The refusal does not use up today's gift: exactly to the cap works.
    const fits = await ctx.gift({ recipientId: MATE, material: "peat", count: 1 });
    expect(fits.status).toBe(200);
    expect(await ctx.repository.listMaterials(MATE)).toEqual([{ material: "peat", count: 1000 }]);
  });

  it("enforces one gift a day and the 3-day account age gate", async () => {
    const ctx = setup();
    await seed(ctx);
    expect((await ctx.gift({ recipientId: MATE, material: "peat", count: 1 })).status).toBe(200);
    const again = await ctx.gift({ recipientId: MATE, material: "peat", count: 1 });
    expect(again.status).toBe(409);
    expect(((await again.json()) as Body).error?.code).toBe("gift_daily_cap");
    ctx.setNow(START + DAY);
    expect((await ctx.gift({ recipientId: MATE, material: "peat", count: 1 })).status).toBe(200);

    const young = setup();
    await seed(young, 1);
    const res = await young.gift({ recipientId: MATE, material: "peat", count: 1 });
    expect(res.status).toBe(409);
    expect(((await res.json()) as Body).error?.code).toBe("account_too_new");
  });
});
