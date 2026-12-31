import { maxOrderSlots, parseOrders, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Battle engine v2 orders (ADR-0117, migration 0026): POST /creatures/orders
// and effective orders on GET /me.

const T0 = Date.UTC(2027, 0, 1);

type Body = Record<string, unknown> & { error?: { code: string } };

const RULE = { do: "tackle", target: "foe.lowestHp" };

function setup(options: { rateLimited?: boolean } = {}) {
  const repository = new MemoryGameRepository(() => T0);
  const principals = new Map([
    ["token-a", { userId: "attacker", displayName: "Ada" }],
    ["token-b", { userId: "bystander", displayName: "Bo" }],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: "test-game-seed",
    battleSeed: () => "fixed-seed",
    now: () => T0,
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 12 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  function creature(
    ownerId: string,
    speciesId = "bognewt",
    extra: Partial<CreatureRecord> = {},
  ): CreatureRecord {
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId,
      stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(T0).toISOString(),
      genes: "8888888",
      temperament: "steady",
      xp: xpForLevel(10),
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
      ...extra,
    };
    repository.creatures.push(record);
    return record;
  }

  async function player(userId: string) {
    await repository.createProfileIfMissing(userId, userId);
    await repository.pickTribe(userId, "mossborn");
  }

  async function post(path: string, body: unknown, token: string | null = "token-a") {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await app.request(
      path,
      { method: "POST", headers, body: JSON.stringify(body) },
      env,
    );
    return { status: res.status, body: (await res.json()) as Body, headers: res.headers };
  }

  async function me(token = "token-a") {
    const res = await app.request("/me", { headers: { Authorization: `Bearer ${token}` } }, env);
    return {
      status: res.status,
      body: (await res.json()) as Body & { creatures: CreatureRecord[] },
    };
  }

  return { repository, app, env, creature, player, post, me };
}

describe("POST /creatures/orders (ADR-0117)", () => {
  it("requires auth and is rate limited", async () => {
    const { app, env, creature } = setup();
    const record = creature("attacker");
    const anon = await app.request(
      "/creatures/orders",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatureId: record.id, orders: { rules: [RULE] } }),
      },
      env,
    );
    expect(anon.status).toBe(401);
    const limited = setup({ rateLimited: true });
    const res = await limited.post("/creatures/orders", {
      creatureId: creature("attacker").id,
      orders: { rules: [RULE] },
    });
    expect(res.status).toBe(429);
    expect(res.body.error?.code).toBe("rate_limited");
    expect(res.headers.get("Retry-After")).toBe("12");
  });

  it("returns suggested effective orders on /me until saved", async () => {
    const { me, creature, player } = setup();
    await player("attacker");
    const record = creature("attacker");
    const initial = await me();
    expect(initial.status).toBe(200);
    const listed = initial.body.creatures.find((c) => c.id === record.id);
    expect(listed?.orders).toBeDefined();
    const parsed = parseOrders(listed?.orders);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.orders.rules.length).toBeGreaterThan(0);
    }
    expect(record.orders).toBeUndefined();
  });

  it("saves, replaces and clears orders within the creature's level slots", async () => {
    const { post, me, creature, player, repository } = setup();
    await player("attacker");
    const record = creature("attacker");
    const saved = {
      rules: [{ if: [{ "self.hp.below": 25 }], do: "withdraw" }, RULE],
    };
    const first = await post("/creatures/orders", { creatureId: record.id, orders: saved });
    expect(first.status).toBe(200);
    expect((first.body.creature as CreatureRecord).orders).toEqual(saved);
    expect(repository.creatures.find((c) => c.id === record.id)?.orders).toEqual(saved);
    const listed = await me();
    expect(listed.body.creatures.find((c) => c.id === record.id)?.orders).toEqual(saved);

    const three = {
      overexert: "never",
      rules: [
        { if: [{ "partner.hp.below": 50 }], do: "patch", target: "partner" },
        { if: [{ "foe.status.none": true }], do: "lull", target: "foe.lowestHp" },
        RULE,
      ],
    };
    const replaced = await post("/creatures/orders", { creatureId: record.id, orders: three });
    expect(replaced.status).toBe(200);
    expect((replaced.body.creature as CreatureRecord).orders).toEqual(three);

    const cleared = await post("/creatures/orders", {
      creatureId: record.id,
      orders: { rules: [] },
    });
    expect(cleared.status).toBe(200);
    expect(repository.creatures.find((c) => c.id === record.id)?.orders).toEqual({ rules: [] });
    const after = await me();
    const effective = after.body.creatures.find((c) => c.id === record.id)?.orders;
    expect(effective).toBeDefined();
    const parsed = parseOrders(effective);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.orders.rules.length).toBeGreaterThan(0);
    }

    const nullCleared = await post("/creatures/orders", { creatureId: record.id, orders: null });
    expect(nullCleared.status).toBe(200);
    expect(repository.creatures.find((c) => c.id === record.id)?.orders).toEqual({ rules: [] });
  });

  it("enforces rule slots from the creature's level", async () => {
    const { post, creature, player } = setup();
    await player("attacker");
    const low = creature("attacker", "bognewt", { xp: xpForLevel(1) });
    expect(maxOrderSlots({ level: 1, bond: 0 })).toBe(2);
    const threeRules = {
      rules: [RULE, RULE, RULE],
    };
    const rejected = await post("/creatures/orders", { creatureId: low.id, orders: threeRules });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error?.code).toBe("invalid_orders");
    expect(low.orders).toBeUndefined();

    const two = await post("/creatures/orders", {
      creatureId: low.id,
      orders: { rules: [RULE, RULE] },
    });
    expect(two.status).toBe(200);

    const level30 = creature("attacker", "bognewt", { xp: xpForLevel(30) });
    const five = await post("/creatures/orders", {
      creatureId: level30.id,
      orders: { rules: [RULE, RULE, RULE, RULE, RULE] },
    });
    expect(five.status).toBe(200);
    const six = await post("/creatures/orders", {
      creatureId: level30.id,
      orders: { rules: [RULE, RULE, RULE, RULE, RULE, RULE] },
    });
    expect(six.status).toBe(400);
    expect(six.body.error?.code).toBe("invalid_orders");
  });

  it("refuses malformed orders, unknown ids, bad creatures and other players", async () => {
    const { post, creature, player, repository } = setup();
    await player("attacker");
    const mine = creature("attacker");
    const theirs = creature("bystander");

    const badId = await post("/creatures/orders", {
      creatureId: "nope",
      orders: { rules: [RULE] },
    });
    expect(badId.status).toBe(400);
    expect(badId.body.error?.code).toBe("bad_request");

    const invalidOrders: unknown[] = [
      undefined,
      {},
      { rules: "no" },
      { rules: [RULE], extra: true },
      { rules: [{ do: "not-a-technique" }] },
      { rules: [{ do: "@strongest-hit" }] },
      { rules: [{ do: "tackle", if: [{ nope: true }] }] },
      { rules: [{ do: "tackle", if: [{ "self.hp.below": 30 }] }] },
      { rules: [{ do: "tackle", target: "nope" }] },
      { rules: [{ do: "tackle", overexert: "always" }] },
      { rules: Array.from({ length: 8 }, () => RULE) },
      {
        rules: Array.from({ length: 7 }, () => ({
          if: Array.from({ length: 8 }, () => ({ "self.firstTurn": true })),
          do: "tackle",
        })),
      },
    ];
    for (const orders of invalidOrders) {
      const res = await post("/creatures/orders", { creatureId: mine.id, orders });
      expect(res.status, JSON.stringify(orders)).toBe(400);
      expect(res.body.error?.code, JSON.stringify(orders)).toBe("invalid_orders");
    }
    expect(mine.orders).toBeUndefined();

    const foreign = await post("/creatures/orders", {
      creatureId: theirs.id,
      orders: { rules: [RULE] },
    });
    expect(foreign.status).toBe(404);
    expect(foreign.body.error?.code).toBe("creature_not_found");
    expect(theirs.orders).toBeUndefined();

    const missing = await post("/creatures/orders", {
      creatureId: crypto.randomUUID(),
      orders: { rules: [RULE] },
    });
    expect(missing.status).toBe(404);
    expect(missing.body.error?.code).toBe("creature_not_found");

    const ko = creature("attacker", "bognewt", {
      status: "ko",
      koUntil: new Date(T0 + 8 * 3600_000).toISOString(),
    });
    const ok = await post("/creatures/orders", {
      creatureId: ko.id,
      orders: { rules: [{ do: "brace" }] },
    });
    expect(ok.status).toBe(200);
    expect(repository.creatures.find((c) => c.id === ko.id)?.orders).toEqual({
      rules: [{ do: "brace" }],
    });
  });
});
