import { xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Battle engine v2 held items (ADR-0116, migration 0025): POST /creatures/item
// and /me heldItem.

const T0 = Date.UTC(2027, 0, 1);

type Body = Record<string, unknown> & { error?: { code: string } };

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

describe("POST /creatures/item (ADR-0116)", () => {
  it("requires auth and is rate limited", async () => {
    const { app, env, creature } = setup();
    const record = creature("attacker");
    const anon = await app.request(
      "/creatures/item",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatureId: record.id, item: "storm-totem" }),
      },
      env,
    );
    expect(anon.status).toBe(401);
    const limited = setup({ rateLimited: true });
    const res = await limited.post("/creatures/item", {
      creatureId: creature("attacker").id,
      item: "storm-totem",
    });
    expect(res.status).toBe(429);
    expect(res.body.error?.code).toBe("rate_limited");
    expect(res.headers.get("Retry-After")).toBe("12");
  });

  it("equips, swaps and clears a held item and shows it on /me", async () => {
    const { post, me, creature, player, repository } = setup();
    await player("attacker");
    await repository.grantItem("attacker", "storm-totem");
    await repository.grantItem("attacker", "shell-bell");
    const record = creature("attacker");
    const initial = await me();
    expect(initial.body.creatures.find((c) => c.id === record.id)?.heldItem).toBeNull();

    const equipped = await post("/creatures/item", {
      creatureId: record.id,
      item: "storm-totem",
    });
    expect(equipped.status).toBe(200);
    expect((equipped.body.creature as CreatureRecord).heldItem).toBe("storm-totem");
    const listed = await me();
    expect(listed.body.creatures.find((c) => c.id === record.id)?.heldItem).toBe("storm-totem");

    const swapped = await post("/creatures/item", {
      creatureId: record.id,
      item: "shell-bell",
    });
    expect(swapped.status).toBe(200);
    expect((swapped.body.creature as CreatureRecord).heldItem).toBe("shell-bell");

    const cleared = await post("/creatures/item", { creatureId: record.id, item: null });
    expect(cleared.status).toBe(200);
    expect((cleared.body.creature as CreatureRecord).heldItem).toBeNull();
    const after = await me();
    expect(after.body.creatures.find((c) => c.id === record.id)?.heldItem).toBeNull();
  });

  it("refuses bad creature ids, bad items, unknown items and other players' creatures", async () => {
    const { post, creature, player, repository } = setup();
    await player("attacker");
    await repository.grantItem("attacker", "storm-totem");
    await repository.grantItem("attacker", "last-leaf");
    const mine = creature("attacker");
    const theirs = creature("bystander");
    const badId = await post("/creatures/item", { creatureId: "nope", item: "storm-totem" });
    expect(badId.status).toBe(400);
    expect(badId.body.error?.code).toBe("bad_request");

    for (const item of [
      "",
      "not-an-item",
      "Storm-Totem",
      "storm totem",
      "a".repeat(40),
      "zap",
      42,
      {},
      undefined,
    ]) {
      const res = await post("/creatures/item", { creatureId: mine.id, item });
      expect(res.status, JSON.stringify(item)).toBe(400);
      expect(res.body.error?.code, JSON.stringify(item)).toBe("invalid_item");
    }
    expect(mine.heldItem).toBeUndefined();

    const foreign = await post("/creatures/item", {
      creatureId: theirs.id,
      item: "storm-totem",
    });
    expect(foreign.status).toBe(404);
    expect(foreign.body.error?.code).toBe("creature_not_found");
    expect(theirs.heldItem).toBeUndefined();

    const missing = await post("/creatures/item", {
      creatureId: crypto.randomUUID(),
      item: "storm-totem",
    });
    expect(missing.status).toBe(404);

    // Even a KO'd or posted creature can change its item (outside battle).
    const ko = creature("attacker", "bognewt", {
      status: "ko",
      koUntil: new Date(T0 + 8 * 3600_000).toISOString(),
    });
    const ok = await post("/creatures/item", { creatureId: ko.id, item: "last-leaf" });
    expect(ok.status).toBe(200);
    expect(repository.creatures.find((c) => c.id === ko.id)?.heldItem).toBe("last-leaf");
  });
});
