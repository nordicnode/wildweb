import { STARTER_ITEM_ID, TRADER, traderGoods, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// The Trader (audit #1, ADR-0151): GET /trader and POST /trade.

const T0 = Date.UTC(2027, 0, 1, 12, 0, 0);
const BAZAAR = "amazon.com";
const NON_BAZAAR = "adobe.com";

type Body = Record<string, unknown> & { error?: { code: string; message: string } };

interface TraderResponse {
  shells: number;
  atBazaar: boolean;
  discountBp: number;
  tonicTp: number;
  warmthHours: number;
  renameMaxLength: number;
  goods: Array<{
    sku: string;
    kind: string;
    group: string;
    name: string;
    description: string;
    price: number;
    basePrice: number;
    itemId?: string;
    title?: string;
    owned?: boolean;
  }>;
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
          ? { allowed: false, retryAfterSeconds: 9 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  function creature(ownerId: string, extra: Partial<CreatureRecord> = {}): CreatureRecord {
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
      ...extra,
    };
    repository.creatures.push(record);
    return record;
  }

  async function player(userId = "attacker", shells = 0) {
    await repository.createProfileIfMissing(userId, userId);
    await repository.pickTribe(userId, "mossborn");
    const profile = repository.profiles.get(userId);
    if (profile) {
      profile.shells = shells;
    }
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

  async function get(path: string, token: string | null = "token-a") {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await app.request(path, { headers }, env);
    return { status: res.status, body: (await res.json()) as Body, headers: res.headers };
  }

  return { repository, app, env, creature, player, post, get };
}

describe("GET /trader (ADR-0151)", () => {
  it("requires auth and is rate limited", async () => {
    const { app, env } = setup();
    const anon = await app.request("/trader", {}, env);
    expect(anon.status).toBe(401);
    const limited = setup({ rateLimited: true });
    const res = await limited.get("/trader");
    expect(res.status).toBe(429);
    expect(res.body.error?.code).toBe("rate_limited");
  });

  it("lists every good with prices and the player's Shells", async () => {
    const { get, player } = setup();
    await player("attacker", 120);
    const res = await get("/trader");
    expect(res.status).toBe(200);
    const body = res.body as unknown as TraderResponse;
    expect(body.shells).toBe(120);
    expect(body.atBazaar).toBe(false);
    expect(body.discountBp).toBe(0);
    expect(body.tonicTp).toBe(TRADER.tonicTp);
    expect(body.warmthHours).toBe(TRADER.warmthHours);
    expect(body.renameMaxLength).toBe(TRADER.renameMaxLength);
    expect(body.goods).toHaveLength(traderGoods().length);
    const totem = body.goods.find((good) => good.sku === "item:storm-totem");
    expect(totem).toMatchObject({ kind: "item", name: "Storm Totem", price: 40, basePrice: 40 });
    expect(body.goods.find((good) => good.sku === "tonic")?.price).toBe(40);
    expect(body.goods.find((good) => good.sku === "title:bazaar-patron")).toMatchObject({
      kind: "title",
      title: "bazaar-patron",
      price: 90,
    });
    const starwatcher = body.goods.find((good) => good.sku === "title:starwatcher");
    expect(starwatcher).toMatchObject({
      kind: "title",
      group: "trainer",
      title: "starwatcher",
      price: 240,
      basePrice: 240,
      owned: false,
    });
    for (const slug of [
      "lantern-bearer",
      "eclipse-watcher",
      "aurora-chaser",
      "sunward",
      "equinox-balance",
    ]) {
      expect(
        body.goods.find((good) => good.sku === `title:${slug}`),
        slug,
      ).toMatchObject({
        kind: "title",
        group: "trainer",
        owned: false,
      });
    }
  });

  it("marks a title the player already paid for as owned (ADR-0541)", async () => {
    const { get, post, player } = setup();
    await player("attacker", 300);
    const before = (await get("/trader")).body as unknown as TraderResponse;
    expect(before.goods.find((good) => good.sku === "title:bazaar-patron")?.owned).toBe(false);

    const bought = await post("/trade", {
      sku: "title:starwatcher",
      requestId: "req-title-star1",
    });
    expect(bought.status).toBe(200);

    const after = (await get("/trader")).body as unknown as TraderResponse;
    expect(after.goods.find((good) => good.sku === "title:starwatcher")?.owned).toBe(true);
    // The standing titles the player never bought stay for sale.
    expect(after.goods.find((good) => good.sku === "title:trailblazer")?.owned).toBe(false);
  });

  it("takes 10% off at a curated Bazaar landmark and leaves everything else full price", async () => {
    const { get, player } = setup();
    await player();
    const bazaar = await get(`/trader?at=${BAZAAR}`);
    const body = bazaar.body as unknown as TraderResponse;
    expect(body.atBazaar).toBe(true);
    expect(body.discountBp).toBe(TRADER.bazaarDiscountBp);
    const totem = body.goods.find((good) => good.sku === "item:storm-totem");
    expect(totem).toMatchObject({ price: 36, basePrice: 40 });

    for (const at of [NON_BAZAAR, "not-a-listed-site.example", "", "wilds:abc"]) {
      const other = await get(`/trader?at=${encodeURIComponent(at)}`);
      const otherBody = other.body as unknown as TraderResponse;
      expect(otherBody.atBazaar, at).toBe(false);
      expect(otherBody.goods.find((good) => good.sku === "item:storm-totem")?.price).toBe(40);
    }
  });
});

describe("POST /trade (ADR-0151)", () => {
  it("requires auth and is rate limited", async () => {
    const { post } = setup();
    const anon = await post("/trade", { sku: "item:storm-totem", requestId: "req-12345678" }, null);
    expect(anon.status).toBe(401);
    const limited = setup({ rateLimited: true });
    const res = await limited.post("/trade", {
      sku: "item:storm-totem",
      requestId: "req-12345678",
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("9");
  });

  it("buys an item, charges Shells, adds it to the inventory and replays a repeated request id", async () => {
    const { post, get, player, repository } = setup();
    await player("attacker", 100);
    const bought = await post("/trade", { sku: "item:storm-totem", requestId: "req-buy-0001" });
    expect(bought.status).toBe(200);
    expect(bought.body).toMatchObject({
      outcome: "purchased",
      sku: "item:storm-totem",
      kind: "item",
      name: "Storm Totem",
      price: 40,
      shells: 60,
      item: { id: "storm-totem", quantity: 1 },
    });

    const inventory = await get("/inventory");
    const items = (inventory.body as { items: Array<{ id: string; quantity: number }> }).items;
    expect(items.map((item) => item.id)).toEqual(["storm-totem", STARTER_ITEM_ID]);
    expect(items.find((item) => item.id === "storm-totem")?.quantity).toBe(1);

    const replay = await post("/trade", { sku: "item:storm-totem", requestId: "req-buy-0001" });
    expect(replay.status).toBe(200);
    expect(replay.body.outcome).toBe("replayed");
    expect(replay.body.shells).toBe(60);
    expect(repository.profiles.get("attacker")?.shells).toBe(60);
    const again = await get("/inventory");
    const againItems = (again.body as { items: Array<{ id: string; quantity: number }> }).items;
    expect(againItems.find((item) => item.id === "storm-totem")?.quantity).toBe(1);
  });

  it("charges the Bazaar discount price at a curated Bazaar landmark", async () => {
    const { post, player, repository } = setup();
    await player("attacker", 100);
    const res = await post("/trade", {
      sku: "item:storm-totem",
      requestId: "req-bazaar-1",
      at: BAZAAR,
    });
    expect(res.status).toBe(200);
    expect(res.body.price).toBe(36);
    expect(res.body.shells).toBe(64);
    expect(repository.profiles.get("attacker")?.shells).toBe(64);
  });

  it("refuses a purchase without enough Shells and leaves the balance untouched", async () => {
    const { post, player, repository } = setup();
    await player("attacker", 10);
    const res = await post("/trade", { sku: "item:storm-totem", requestId: "req-poor-001" });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("insufficient_shells");
    expect(repository.profiles.get("attacker")?.shells).toBe(10);
    const inventory = await repository.listInventory("attacker");
    expect(inventory.find((row) => row.itemId === "storm-totem")).toBeUndefined();

    // A replay after earning Shells works with the same request id.
    const profile = repository.profiles.get("attacker");
    if (profile) {
      profile.shells = 40;
    }
    const retried = await post("/trade", {
      sku: "item:storm-totem",
      requestId: "req-poor-001",
    });
    expect(retried.status).toBe(200);
    expect(retried.body.outcome).toBe("purchased");
    expect(repository.profiles.get("attacker")?.shells).toBe(0);
  });

  it("sells a training tonic that adds TP to one owned creature, and refuses a full one", async () => {
    const { post, player, creature, repository } = setup();
    await player("attacker", 100);
    const mine = creature("attacker");
    const theirs = creature("bystander");

    const res = await post("/trade", {
      sku: "tonic",
      requestId: "req-tonic-0001",
      creatureId: mine.id,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      outcome: "purchased",
      kind: "tonic",
      creatureId: mine.id,
      tpUnspent: 4,
      shells: 60,
    });
    expect(repository.creatures.find((c) => c.id === mine.id)?.tpUnspent).toBe(4);

    const bad = await post("/trade", {
      sku: "tonic",
      requestId: "req-tonic-0002",
      creatureId: "nope",
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error?.code).toBe("bad_request");

    const foreign = await post("/trade", {
      sku: "tonic",
      requestId: "req-tonic-0003",
      creatureId: theirs.id,
    });
    expect(foreign.status).toBe(404);
    expect(foreign.body.error?.code).toBe("creature_not_found");
    expect(repository.profiles.get("attacker")?.shells).toBe(60);

    mine.tpUnspent = 120;
    const full = await post("/trade", {
      sku: "tonic",
      requestId: "req-tonic-0004",
      creatureId: mine.id,
    });
    expect(full.status).toBe(409);
    expect(full.body.error?.code).toBe("tp_full");
    expect(repository.profiles.get("attacker")?.shells).toBe(60);
  });

  it("sells incubator warmth that takes 6 hours off an egg and refuses ready or unknown eggs", async () => {
    const { post, player, repository } = setup();
    await player("attacker", 100);
    const eggId = crypto.randomUUID();
    repository.eggs.push({
      id: eggId,
      ownerId: "attacker",
      speciesId: "bognewt",
      domain: "quest:d1",
      foundAt: T0 - 3600_000,
      hatchAt: new Date(T0 + 20 * 3600_000).toISOString(),
      hatchedAt: null,
    });
    const res = await post("/trade", { sku: "warmth", requestId: "req-warm-0001", eggId });
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe("warmth");
    expect(res.body.shells).toBe(70);
    const egg = repository.eggs.find((e) => e.id === eggId);
    expect(Date.parse(egg?.hatchAt ?? "")).toBe(T0 + 14 * 3600_000);

    const readyId = crypto.randomUUID();
    repository.eggs.push({
      id: readyId,
      ownerId: "attacker",
      speciesId: "bognewt",
      domain: "quest:d1",
      foundAt: T0 - 30 * 3600_000,
      hatchAt: new Date(T0 - 1000).toISOString(),
      hatchedAt: null,
    });
    const ready = await post("/trade", {
      sku: "warmth",
      requestId: "req-warm-0002",
      eggId: readyId,
    });
    expect(ready.status).toBe(409);
    expect(ready.body.error?.code).toBe("egg_ready");

    const unknown = await post("/trade", {
      sku: "warmth",
      requestId: "req-warm-0003",
      eggId: crypto.randomUUID(),
    });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error?.code).toBe("egg_not_found");
    expect(repository.profiles.get("attacker")?.shells).toBe(70);
  });

  it("sells a rename and a cosmetic title, refusing a bad name", async () => {
    const { post, player, repository } = setup();
    await player("attacker", 200);

    const named = await post("/trade", {
      sku: "rename",
      requestId: "req-rename-001",
      name: "  Ada   Lovelace ",
    });
    expect(named.status).toBe(200);
    expect(named.body).toMatchObject({
      outcome: "purchased",
      kind: "rename",
      displayName: "Ada Lovelace",
      shells: 180,
    });
    expect(repository.profiles.get("attacker")?.displayName).toBe("Ada Lovelace");

    for (const [index, name] of ["", "   ", "x".repeat(21), "<script>", 42].entries()) {
      const res = await post("/trade", {
        sku: "rename",
        requestId: `req-rename-bad-${index}`,
        name,
      });
      expect(res.status, JSON.stringify(name)).toBe(400);
      expect(res.body.error?.code).toBe("invalid_trainer_name");
    }
    expect(repository.profiles.get("attacker")?.shells).toBe(180);

    const titled = await post("/trade", {
      sku: "title:bazaar-patron",
      requestId: "req-title-0001",
    });
    expect(titled.status).toBe(200);
    expect(titled.body).toMatchObject({ kind: "title", title: "bazaar-patron", shells: 90 });
    expect(repository.profiles.get("attacker")?.title).toBe("bazaar-patron");
  });

  it("buys an event title and refuses buying it twice without charging again", async () => {
    const { post, player, repository } = setup();
    await player("attacker", 400);
    const shells = () => repository.profiles.get("attacker")?.shells;

    const bought = await post("/trade", {
      sku: "title:starwatcher",
      requestId: "req-event-star1",
    });
    expect(bought.status).toBe(200);
    expect(bought.body).toMatchObject({
      outcome: "purchased",
      kind: "title",
      sku: "title:starwatcher",
      title: "starwatcher",
      price: 240,
      shells: 160,
    });
    expect(repository.profiles.get("attacker")?.title).toBe("starwatcher");

    const again = await post("/trade", {
      sku: "title:starwatcher",
      requestId: "req-event-star2",
    });
    expect(again.status).toBe(409);
    expect(again.body.error?.code).toBe("title_owned");
    expect(shells()).toBe(160);

    const lantern = await post("/trade", {
      sku: "title:lantern-bearer",
      requestId: "req-event-lant1",
    });
    expect(lantern.status).toBe(200);
    expect(lantern.body).toMatchObject({ title: "lantern-bearer", price: 120, shells: 40 });
    expect(repository.profiles.get("attacker")?.title).toBe("lantern-bearer");
  });

  it("refuses buying a standing title that is already owned without charging", async () => {
    const { post, player, repository } = setup();
    await player("attacker", 200);
    const first = await post("/trade", {
      sku: "title:trailblazer",
      requestId: "req-trail-0001",
    });
    expect(first.status).toBe(200);
    expect(repository.profiles.get("attacker")?.shells).toBe(140);

    const second = await post("/trade", {
      sku: "title:trailblazer",
      requestId: "req-trail-0002",
    });
    expect(second.status).toBe(409);
    expect(second.body.error?.code).toBe("title_owned");
    expect(repository.profiles.get("attacker")?.shells).toBe(140);
  });

  it("refuses a full item stack, a tonic that would overflow and another trainer's name without charging", async () => {
    const { post, player, creature, repository } = setup();
    await player("attacker", 300);
    await player("bystander", 0);
    const shells = () => repository.profiles.get("attacker")?.shells;

    repository.inventory.set("attacker", new Map([["storm-totem", 99]]));
    const fullStack = await post("/trade", {
      sku: "item:storm-totem",
      requestId: "req-cap-00001",
    });
    expect(fullStack.status).toBe(409);
    expect(fullStack.body.error?.code).toBe("inventory_full");
    expect(shells()).toBe(300);
    expect(repository.inventory.get("attacker")?.get("storm-totem")).toBe(99);

    const nearlyFull = creature("attacker", { tpUnspent: 118 });
    const overflow = await post("/trade", {
      sku: "tonic",
      requestId: "req-over-0001",
      creatureId: nearlyFull.id,
    });
    expect(overflow.status).toBe(409);
    expect(overflow.body.error?.code).toBe("tp_overflow");
    expect(shells()).toBe(300);
    expect(repository.creatures.find((c) => c.id === nearlyFull.id)?.tpUnspent).toBe(118);

    const taken = await post("/trade", {
      sku: "rename",
      requestId: "req-name-0001",
      name: "BYSTANDER",
    });
    expect(taken.status).toBe(409);
    expect(taken.body.error?.code).toBe("trainer_name_taken");
    expect(shells()).toBe(300);
    expect(repository.profiles.get("attacker")?.displayName).toBe("attacker");

    const free = await post("/trade", {
      sku: "rename",
      requestId: "req-name-0002",
      name: "Ada Lovelace",
    });
    expect(free.status).toBe(200);
    expect(repository.profiles.get("attacker")?.displayName).toBe("Ada Lovelace");
    expect(shells()).toBe(280);
  });

  it("refuses an unknown sku and a malformed request id without charging", async () => {
    const { post, player, repository } = setup();
    await player("attacker", 100);
    const unknown = await post("/trade", { sku: "item:not-real", requestId: "req-bad-0001" });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error?.code).toBe("invalid_sku");

    const badId = await post("/trade", { sku: "item:storm-totem", requestId: "short" });
    expect(badId.status).toBe(400);
    expect(badId.body.error?.code).toBe("bad_request");
    expect(repository.profiles.get("attacker")?.shells).toBe(100);

    const missingBody = await post("/trade", {});
    expect(missingBody.status).toBe(400);
    expect(repository.profiles.get("attacker")?.shells).toBe(100);
  });

  it("neither lists nor sells items whose effect is not wired yet (#243, #161)", async () => {
    const { get, post, player, repository } = setup();
    await player("attacker", 500);
    const listed = (await get("/trader")).body as unknown as TraderResponse;
    for (const id of ["lucky-clover", "stillstone", "bond-ribbon", "training-weights"]) {
      expect(
        listed.goods.some((good) => good.sku === `item:${id}`),
        id,
      ).toBe(false);
      const refused = await post("/trade", {
        sku: `item:${id}`,
        requestId: `req-unsold-${id}`,
      });
      expect(refused.status, id).toBe(400);
      expect(refused.body.error?.code, id).toBe("invalid_sku");
    }
    expect(repository.profiles.get("attacker")?.shells).toBe(500);
  });
});
