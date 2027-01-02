import { type BiomeId, LANDMARKS } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Crafting v0 (ADR-0146): POST /craft with a recipe from data/recipes.json.
// The Worker checks the recipe and its target, Postgres consumes the inputs and
// applies the effect (memory mirror here).

const START = Date.UTC(2027, 0, 4, 0, 5);
const USER = "user-1";
const OTHER = "user-2";

const DEN_OF: Record<BiomeId, string> = Object.fromEntries(
  LANDMARKS.map((landmark) => [landmark.biome, landmark.domain]),
) as Record<BiomeId, string>;

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user"
        ? { userId: USER, displayName: "Ada" }
        : token === "token-other"
          ? { userId: OTHER, displayName: "Bo" }
          : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now,
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 9 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  const request = (
    path: string,
    init: { method?: string; body?: unknown; token?: string | null } = {},
  ) => {
    const headers = new Headers({ "Content-Type": "application/json" });
    const token = init.token === undefined ? "token-user" : init.token;
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return app.request(
      path,
      {
        method: init.method ?? "GET",
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      },
      env,
    );
  };
  return {
    repository,
    craft: (body: unknown, token: string | null = "token-user") =>
      request("/craft", { method: "POST", body, token }),
    me: (token: string | null = "token-user") => request("/me", { token }),
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

async function giveMaterials(
  repository: MemoryGameRepository,
  materials: string[],
  count = 3,
): Promise<void> {
  for (const material of materials) {
    await repository.grantMaterial(USER, material, count, START);
  }
}

type CraftBody = {
  outcome?: string;
  recipe?: string;
  kind?: string;
  effect?: Record<string, unknown>;
  inventory?: Array<{ material: string; count: number }>;
  error?: { code: string; missing?: Array<{ material: string; count: number }> };
};

const T0_ISO = new Date(START).toISOString();

describe("POST /craft (ADR-0146)", () => {
  it("requires sign-in, a known recipe and goes through the rate limiter", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    expect((await ctx.craft({ recipe: "scent-lure", denKey: DEN_OF.swamp }, null)).status).toBe(
      401,
    );
    const unknown = await ctx.craft({ recipe: "dragon-egg" });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as CraftBody).error?.code).toBe("bad_request");
    const limited = setup({ rateLimited: true });
    await limited.repository.createProfileIfMissing(USER, "Ada");
    const res = await limited.craft({ recipe: "scent-lure", denKey: DEN_OF.swamp });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("9");
  });

  it("refuses without the materials, costing nothing", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await ctx.repository.grantMaterial(USER, "reed", 1, START);
    const res = await ctx.craft({ recipe: "scent-lure", denKey: DEN_OF.swamp });
    expect(res.status).toBe(409);
    const body = (await res.json()) as CraftBody;
    expect(body.error?.code).toBe("insufficient_materials");
    expect(body.error?.missing).toEqual([
      { material: "reed", count: 1 },
      { material: "amber", count: 1 },
    ]);
    expect(await ctx.repository.listMaterials(USER)).toEqual([{ material: "reed", count: 1 }]);
  });

  it("crafts a lure at this site for 30 minutes and lists it in /me", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await giveMaterials(ctx.repository, ["reed", "amber"]);
    const res = await ctx.craft({ recipe: "scent-lure", denKey: DEN_OF.jungle });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CraftBody;
    expect(body.outcome).toBe("crafted");
    expect(body.kind).toBe("lure");
    expect(body.effect).toMatchObject({
      kind: "lure",
      denKey: DEN_OF.jungle,
      tiers: { uncommon: 2, rare: 2 },
      expiresAt: new Date(START + 30 * 60_000).toISOString(),
    });
    expect(body.inventory).toEqual([
      { material: "amber", count: 2 },
      { material: "reed", count: 1 },
    ]);
    const lure = await ctx.repository.getLure(DEN_OF.jungle, START);
    expect(lure?.tiers).toEqual({ uncommon: 2, rare: 2 });

    const me = (await (await ctx.me()).json()) as {
      lures?: Array<{ denKey: string; tiers: Record<string, number>; expiresAt: string }>;
    };
    expect(me.lures?.[0]).toMatchObject({ denKey: DEN_OF.jungle, tiers: { uncommon: 2, rare: 2 } });

    // A second lure at the same site extends the first instead of replacing it.
    await giveMaterials(ctx.repository, ["reed", "amber"]);
    const again = await ctx.craft({ recipe: "scent-lure", denKey: DEN_OF.jungle });
    const second = (await again.json()) as CraftBody;
    expect((second.effect as { expiresAt: string }).expiresAt).toBe(
      new Date(START + 60 * 60_000).toISOString(),
    );

    // Once it runs out the site is plain again and /me says nothing about it.
    ctx.setNow(START + 61 * 60_000);
    expect(await ctx.repository.getLure(DEN_OF.jungle, START + 61 * 60_000)).toBeNull();
    const after = (await (await ctx.me()).json()) as { lures?: unknown[] };
    expect(after.lures).toBeUndefined();
  });

  it("refuses a weaker lure while a stronger one is running", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await giveMaterials(ctx.repository, ["reed", "amber", "pearl", "crystal"]);
    const grand = await ctx.craft({ recipe: "grand-lure", denKey: DEN_OF.jungle });
    expect(grand.status).toBe(200);
    const weaker = await ctx.craft({ recipe: "scent-lure", denKey: DEN_OF.jungle });
    expect(weaker.status).toBe(409);
    expect(((await weaker.json()) as CraftBody).error?.code).toBe("lure_active");
    const lure = await ctx.repository.getLure(DEN_OF.jungle, START);
    expect(lure?.tiers).toEqual({ uncommon: 2, rare: 4 });
  });

  it("needs a site for a lure", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await giveMaterials(ctx.repository, ["reed", "amber"]);
    const res = await ctx.craft({ recipe: "scent-lure" });
    expect(res.status).toBe(400);
  });

  it("places a den fixture only on a den the player's tribe holds", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await ctx.repository.pickTribe(USER, "mossborn");
    await giveMaterials(ctx.repository, ["slate", "brass"]);
    const denKey = DEN_OF.swamp;
    ctx.repository.dens.set(denKey, {
      domain: denKey,
      biome: "swamp",
      ownerTribe: "mossborn",
      strength: 0,
      updatedAt: T0_ISO,
    });
    const res = await ctx.craft({ recipe: "ward-stone", denKey });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CraftBody;
    expect(body.effect).toMatchObject({
      kind: "fixture",
      denKey,
      strength: 4,
      expiresAt: new Date(START + 72 * 3_600_000).toISOString(),
    });
    expect(ctx.repository.fixtures.get(denKey)?.strength).toBe(4);

    // Another tribe's den is refused and nothing is consumed.
    const enemy = DEN_OF.reef;
    ctx.repository.dens.set(enemy, {
      domain: enemy,
      biome: "reef",
      ownerTribe: "emberclaw",
      strength: 0,
      updatedAt: T0_ISO,
    });
    await giveMaterials(ctx.repository, ["slate", "brass"]);
    const before = await ctx.repository.listMaterials(USER);
    const refused = await ctx.craft({ recipe: "ward-stone", denKey: enemy });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as CraftBody).error?.code).toBe("den_not_owned");
    expect(await ctx.repository.listMaterials(USER)).toEqual(before);
  });

  it("upgrades a den fixture by level and refuses a downgrade (ADR-0577)", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await ctx.repository.pickTribe(USER, "mossborn");
    const denKey = DEN_OF.swamp;
    ctx.repository.dens.set(denKey, {
      domain: denKey,
      biome: "swamp",
      ownerTribe: "mossborn",
      strength: 0,
      updatedAt: T0_ISO,
    });
    await giveMaterials(ctx.repository, ["slate", "brass", "crystal", "amber"], 20);
    const grand = await ctx.craft({ recipe: "grand-ward", denKey });
    expect(grand.status).toBe(200);
    const body = (await grand.json()) as CraftBody;
    expect(body.effect).toMatchObject({ kind: "fixture", denKey, level: 3, strength: 10 });
    expect(ctx.repository.fixtures.get(denKey)).toMatchObject({ level: 3, strength: 10 });

    // A weaker ward cannot replace the standing Grand Ward, costing nothing.
    const before = await ctx.repository.listMaterials(USER);
    const weaker = await ctx.craft({ recipe: "ward-stone", denKey });
    expect(weaker.status).toBe(409);
    expect(((await weaker.json()) as CraftBody).error?.code).toBe("fixture_stronger");
    expect(await ctx.repository.listMaterials(USER)).toEqual(before);
    expect(ctx.repository.fixtures.get(denKey)?.level).toBe(3);

    // Same level refreshes; after it fades a level 1 ward stands again.
    const refresh = await ctx.craft({ recipe: "grand-ward", denKey });
    expect(refresh.status).toBe(200);
    ctx.setNow(START + 73 * 3_600_000);
    const again = await ctx.craft({ recipe: "ward-stone", denKey });
    expect(again.status).toBe(200);
    expect(ctx.repository.fixtures.get(denKey)).toMatchObject({ level: 1, strength: 4 });
  });

  it("needs a tribe before placing a fixture", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await giveMaterials(ctx.repository, ["slate", "brass"]);
    const res = await ctx.craft({ recipe: "ward-stone", denKey: DEN_OF.swamp });
    expect(res.status).toBe(409);
    expect(((await res.json()) as CraftBody).error?.code).toBe("tribe_required");
  });

  it("purifies one Blighted creature: two fewer care days", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await giveMaterials(ctx.repository, ["blightshard", "crystal", "vine"]);
    const creature: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId: "bognewt",
      stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: T0_ISO,
      blighted: true,
      cleansed: false,
      blightCareDays: 5,
    };
    ctx.repository.creatures.push(creature);

    // Care days count progress, so two more reach the cap of seven and cleanse.
    const res = await ctx.craft({ recipe: "purifier", creatureId: creature.id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CraftBody;
    expect(body.effect).toEqual({
      kind: "purifier",
      creatureId: creature.id,
      blightCareDays: 7,
    });
    expect(creature.blightCareDays).toBe(7);
    expect(creature.cleansed).toBe(true);

    // A cleansed creature is no longer Blighted: a further purifier is refused.
    await giveMaterials(ctx.repository, ["blightshard", "crystal", "vine"]);
    const again = await ctx.craft({ recipe: "purifier", creatureId: creature.id });
    expect(again.status).toBe(409);
    expect(((await again.json()) as CraftBody).error?.code).toBe("creature_not_blighted");

    // A creature that is not Blighted is refused.
    const clean: CreatureRecord = { ...creature, id: crypto.randomUUID(), blighted: false };
    ctx.repository.creatures.push(clean);
    await giveMaterials(ctx.repository, ["blightshard", "crystal", "vine"]);
    const refused = await ctx.craft({ recipe: "purifier", creatureId: clean.id });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as CraftBody).error?.code).toBe("creature_not_blighted");

    // Not a valid id, and not the player's creature.
    expect((await ctx.craft({ recipe: "purifier", creatureId: "nope" })).status).toBe(400);
    const other = { ...creature, id: crypto.randomUUID(), ownerId: OTHER };
    ctx.repository.creatures.push(other);
    const missing = await ctx.craft({ recipe: "purifier", creatureId: other.id });
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as CraftBody).error?.code).toBe("creature_not_found");
  });

  it("warms an egg six hours sooner and refuses unknown eggs", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await giveMaterials(ctx.repository, ["wool", "silk", "coral"]);
    const eggId = crypto.randomUUID();
    ctx.repository.eggs.push({
      id: eggId,
      ownerId: USER,
      speciesId: "bognewt",
      domain: "quest:d1",
      foundAt: START - 3_600_000,
      hatchAt: new Date(START + 24 * 3_600_000).toISOString(),
      hatchedAt: null,
    });
    const res = await ctx.craft({ recipe: "warm-nest", eggId });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CraftBody;
    expect(body.effect).toEqual({
      kind: "incubator",
      eggId,
      hatchAt: new Date(START + 18 * 3_600_000).toISOString(),
    });
    // One Warm Nest per egg.
    await giveMaterials(ctx.repository, ["wool", "silk", "coral"]);
    const twice = await ctx.craft({ recipe: "warm-nest", eggId });
    expect(twice.status).toBe(409);
    expect(((await twice.json()) as CraftBody).error?.code).toBe("egg_already_warmed");

    const unknown = await ctx.craft({ recipe: "warm-nest", eggId: crypto.randomUUID() });
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as CraftBody).error?.code).toBe("egg_not_found");
    expect((await ctx.craft({ recipe: "warm-nest", eggId: "nope" })).status).toBe(400);
  });

  it("does not let the client pick the inputs or the effect", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await giveMaterials(ctx.repository, ["reed", "amber"]);
    const res = await ctx.craft({
      recipe: "scent-lure",
      denKey: DEN_OF.swamp,
      inputs: [{ material: "reed", count: 1 }],
      minutes: 240,
      tiers: { rare: 5 },
    });
    const body = (await res.json()) as CraftBody;
    expect(body.effect).toMatchObject({
      kind: "lure",
      tiers: { uncommon: 2, rare: 2 },
      expiresAt: new Date(START + 30 * 60_000).toISOString(),
    });
    expect(body.inventory).toEqual([
      { material: "amber", count: 2 },
      { material: "reed", count: 1 },
    ]);
  });
});
