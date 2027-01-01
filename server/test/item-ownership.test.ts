import { STARTER_ITEM_ID, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Item ownership (audit #1, ADR-0150): GET /inventory and the ownership check
// in POST /creatures/item.

const T0 = Date.UTC(2027, 0, 1);

type Body = Record<string, unknown> & { error?: { code: string; message: string } };

interface InventoryBody {
  items: Array<{ id: string; name: string; description: string; quantity: number }>;
  starterItemId: string;
  maxStack: number;
}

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
          ? { allowed: false, retryAfterSeconds: 7 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  function creature(ownerId: string): CreatureRecord {
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId: "bognewt",
      stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(T0).toISOString(),
      genes: "8888888",
      temperament: "steady",
      xp: xpForLevel(5),
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
    };
    repository.creatures.push(record);
    return record;
  }

  async function player(userId = "attacker") {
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
    return { status: res.status, body: (await res.json()) as Body };
  }

  async function get(path: string, token: string | null = "token-a") {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await app.request(path, { headers }, env);
    return { status: res.status, body: (await res.json()) as Body };
  }

  return { repository, app, env, creature, player, post, get };
}

describe("GET /inventory (ADR-0150)", () => {
  it("requires auth and is rate limited", async () => {
    const { app, env } = setup();
    const anon = await app.request("/inventory", {}, env);
    expect(anon.status).toBe(401);

    const limited = setup({ rateLimited: true });
    const res = await limited.get("/inventory");
    expect(res.status).toBe(429);
    expect(res.body.error?.code).toBe("rate_limited");
  });

  it("lists the starter item a new player owns with its name and description", async () => {
    const { get, player } = setup();
    await player();
    const res = await get("/inventory");
    expect(res.status).toBe(200);
    const body = res.body as unknown as InventoryBody;
    expect(body.starterItemId).toBe(STARTER_ITEM_ID);
    expect(body.items).toEqual([
      {
        id: STARTER_ITEM_ID,
        name: "Berry Pouch",
        description: "At below half HP, heals 25% of max HP once per battle.",
        quantity: 1,
      },
    ]);
  });

  it("shows granted items in catalogue order with their quantities", async () => {
    const { get, player, repository } = setup();
    await player();
    await repository.grantItem("attacker", "storm-totem");
    await repository.grantItem("attacker", "berry-pouch");
    await repository.grantItem("attacker", "shell-bell");
    const res = await get("/inventory");
    const body = res.body as unknown as InventoryBody;
    expect(body.items.map((item) => [item.id, item.quantity])).toEqual([
      ["storm-totem", 1],
      ["shell-bell", 1],
      ["berry-pouch", 2],
    ]);
  });
});

describe("POST /creatures/item ownership (ADR-0150)", () => {
  it("refuses an item the player does not own and leaves the creature unchanged", async () => {
    const { post, player, creature, repository } = setup();
    await player();
    const record = creature("attacker");
    const res = await post("/creatures/item", { creatureId: record.id, item: "storm-totem" });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("item_not_owned");
    expect(repository.creatures.find((c) => c.id === record.id)?.heldItem).toBeUndefined();

    await repository.grantItem("attacker", "storm-totem");
    const owned = await post("/creatures/item", { creatureId: record.id, item: "storm-totem" });
    expect(owned.status).toBe(200);
    expect((owned.body.creature as CreatureRecord).heldItem).toBe("storm-totem");
  });

  it("lets a player equip their starter item and clear any item", async () => {
    const { post, player, creature, repository } = setup();
    await player();
    const record = creature("attacker");
    const starter = await post("/creatures/item", {
      creatureId: record.id,
      item: STARTER_ITEM_ID,
    });
    expect(starter.status).toBe(200);
    expect((starter.body.creature as CreatureRecord).heldItem).toBe(STARTER_ITEM_ID);

    const cleared = await post("/creatures/item", { creatureId: record.id, item: null });
    expect(cleared.status).toBe(200);
    expect(repository.creatures.find((c) => c.id === record.id)?.heldItem).toBeNull();
  });

  it("does not let one player use another player's item", async () => {
    const { post, player, creature, repository } = setup();
    await player("attacker");
    await player("bystander");
    await repository.grantItem("bystander", "storm-totem");
    const record = creature("attacker");
    const res = await post("/creatures/item", { creatureId: record.id, item: "storm-totem" });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("item_not_owned");
  });
});
