import { bondTierOf } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Bond on the Worker (ADR-0175): awards after tend/guard/catch/challenge, the
// nickname route and the bond-funded order slot.

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1, 12);
const USER = "user-1";
const RULE = { if: [{ "self.hp.below": 50 }], do: "tackle", target: "foe.lowestHp" };

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  let limiterCalls = 0;
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user"
        ? { userId: USER, displayName: "Ada" }
        : token === "token-other"
          ? { userId: "user-2", displayName: null }
          : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now,
    rateLimiter: {
      consume: async () => {
        limiterCalls += 1;
        return options.rateLimited
          ? { allowed: false, retryAfterSeconds: 9 }
          : { allowed: true, retryAfterSeconds: 0 };
      },
    },
  });
  const post = (path: string, body: unknown, token: string | null = "token-user") => {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return app.request(
      path,
      { method: "POST", body: JSON.stringify(body), headers },
      { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN },
    );
  };
  return {
    repository,
    post,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    limiterCalls: () => limiterCalls,
  };
}

async function creature(
  ctx: ReturnType<typeof setup>,
  overrides: Partial<CreatureRecord> = {},
): Promise<CreatureRecord> {
  if (!ctx.repository.profiles.has(USER)) {
    await ctx.repository.createProfileIfMissing(USER, "Fixture");
  }
  const record: CreatureRecord = {
    id: crypto.randomUUID(),
    ownerId: USER,
    speciesId: "bognewt",
    stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
    care: 0,
    careDay: null,
    status: "home",
    koUntil: null,
    createdAt: new Date(START).toISOString(),
    ...overrides,
  };
  ctx.repository.creatures.push(record);
  return record;
}

const codeOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe("bond growth on the Worker (ADR-0175)", () => {
  it("tending a knocked-out creature earns bond and answers the new value", async () => {
    const ctx = setup();
    const fallen = await creature(ctx, {
      status: "ko",
      koUntil: new Date(START + 8 * HOUR).toISOString(),
    });
    const res = await ctx.post("/tend", { creatureId: fallen.id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { creature: { bond: number; bondTier: number } };
    expect(body.creature.bond).toBe(2);
    expect(body.creature.bondTier).toBe(0);
    expect(ctx.repository.creatures.find((c) => c.id === fallen.id)?.bond).toBe(2);
  });

  it("does not fail a tend when the bond award fails", async () => {
    const ctx = setup();
    ctx.repository.failBond = true;
    const fallen = await creature(ctx, {
      status: "ko",
      koUntil: new Date(START + 8 * HOUR).toISOString(),
    });
    const res = await ctx.post("/tend", { creatureId: fallen.id });
    expect(res.status).toBe(200);
  });

  it("awarding bond twice in a day stays under the daily cap", async () => {
    const ctx = setup();
    const friend = await creature(ctx, { bond: 0 });
    const awards = await ctx.repository.awardBond(
      USER,
      Array.from({ length: 4 }, () => ({ creatureId: friend.id, amount: 5 })),
      START,
    );
    expect(awards.reduce((sum, a) => sum + a.added, 0)).toBe(12);
    expect(awards.at(-1)?.bond).toBe(12);
  });
});

describe("POST /creatures/nickname (ADR-0175)", () => {
  it("needs auth, a creature id and a sane name", async () => {
    const ctx = setup();
    const friend = await creature(ctx, { bond: 0 });
    expect(
      (await ctx.post("/creatures/nickname", { creatureId: friend.id, nickname: "Pip" }, null))
        .status,
    ).toBe(401);
    expect(
      (await ctx.post("/creatures/nickname", { creatureId: "nope", nickname: "Pip" })).status,
    ).toBe(400);
    const limited = setup({ rateLimited: true });
    expect(
      (await limited.post("/creatures/nickname", { creatureId: friend.id, nickname: "Pip" }))
        .status,
    ).toBe(429);
  });

  it("refuses before Trusted (bond 30) and saves once the bond is there", async () => {
    const ctx = setup();
    const friend = await creature(ctx, { bond: 0 });
    const early = await ctx.post("/creatures/nickname", { creatureId: friend.id, nickname: "Pip" });
    expect(early.status).toBe(409);
    expect(await codeOf(early)).toBe("bond_low");

    friend.bond = 30;
    friend.bondTier = bondTierOf(30);
    const saved = await ctx.post("/creatures/nickname", {
      creatureId: friend.id,
      nickname: "  Pip  ",
    });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as { creature: CreatureRecord };
    expect(body.creature.nickname).toBe("Pip");

    const tooLong = await ctx.post("/creatures/nickname", {
      creatureId: friend.id,
      nickname: "seventeen letters",
    });
    expect(tooLong.status).toBe(400);
    expect(await codeOf(tooLong)).toBe("invalid_nickname");

    const cleared = await ctx.post("/creatures/nickname", { creatureId: friend.id, nickname: "" });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as { creature: CreatureRecord }).creature.nickname).toBeNull();
  });

  it("refuses another player's creature", async () => {
    const ctx = setup();
    const theirs = await creature(ctx, { ownerId: "user-2", bond: 60 });
    const res = await ctx.post("/creatures/nickname", { creatureId: theirs.id, nickname: "Mine" });
    expect(res.status).toBe(404);
  });
});

describe("the bond order slot (ADR-0175, data/orders.json slots.bondUnlock)", () => {
  it("refuses the extra rule below bond 60 and accepts it at bond 60", async () => {
    const ctx = setup();
    const friend = await creature(ctx, { bond: 0, xp: 0 });
    const three = {
      overexert: "never",
      rules: [
        { if: [{ "partner.hp.below": 50 }], do: "patch", target: "partner" },
        { if: [{ "foe.status.none": true }], do: "lull", target: "foe.lowestHp" },
        RULE,
      ],
    };
    const refused = await ctx.post("/creatures/orders", { creatureId: friend.id, orders: three });
    expect(refused.status).toBe(400);
    expect(await codeOf(refused)).toBe("invalid_orders");

    friend.bond = 60;
    friend.bondTier = bondTierOf(60);
    const accepted = await ctx.post("/creatures/orders", { creatureId: friend.id, orders: three });
    expect(accepted.status).toBe(200);
    const body = (await accepted.json()) as { creature: { orders: { rules: unknown[] } } };
    expect(body.creature.orders.rules).toHaveLength(3);
  });
});
