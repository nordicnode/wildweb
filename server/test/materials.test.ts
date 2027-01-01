import {
  type BiomeId,
  biomeForageMaterials,
  blightCells,
  cellBiome,
  decodeBlightGrid,
  LANDMARKS,
  TRADE_TALLY_FORAGE_KIND,
  tradeFamilyForBiome,
  type WorldPulse,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Materials and forage (ADR-0145): POST /forage once per site per day, the
// inventory in GET /me and GET /materials, and Blightshards from POST /cleanse.

const START = Date.UTC(2027, 0, 4, 0, 5);
const USER = "user-1";
const OTHER = "user-2";

/** A curated den key of each biome (a curated landmark of the biome). */
const DEN_OF: Record<BiomeId, string> = Object.fromEntries(
  LANDMARKS.map((landmark) => [landmark.biome, landmark.domain]),
) as Record<BiomeId, string>;

type LogRecord = Record<string, unknown>;

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  const logs: LogRecord[] = [];
  let limiterCalls = 0;
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user"
        ? { userId: USER, displayName: "Ada" }
        : token === "token-other"
          ? { userId: OTHER, displayName: "Bo" }
          : null,
    repository,
    logger: {
      info: (event, fields) => logs.push({ event, ...fields }),
      warn: (event, fields) => logs.push({ event, ...fields }),
      error: (event, fields) => logs.push({ event, ...fields }),
    },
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
    logs,
    forage: (body: unknown, token: string | null = "token-user") =>
      request("/forage", { method: "POST", body, token }),
    me: (token: string | null = "token-user") => request("/me", { token }),
    materials: (token: string | null = "token-user") => request("/materials", { token }),
    cleanse: (body: unknown) => request("/cleanse", { method: "POST", body }),
    world: () => request("/world", { token: null }),
    setNow: (ms: number) => {
      nowMs = ms;
    },
    limiterCalls: () => limiterCalls,
  };
}

type ForageBody = {
  outcome: string;
  material: string;
  name: string;
  biome: BiomeId;
  denKey: string;
  count: number;
  foragesToday: number;
  dailyCap: number;
  error?: { code: string };
};

describe("POST /forage (ADR-0145)", () => {
  it("requires sign-in, a site, and goes through the rate limiter", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    expect((await ctx.forage({ denKey: DEN_OF.swamp }, null)).status).toBe(401);
    expect((await ctx.forage({})).status).toBe(400);
    const limited = setup({ rateLimited: true });
    await limited.repository.createProfileIfMissing(USER, "Ada");
    const res = await limited.forage({ denKey: DEN_OF.swamp });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("9");
    expect(limited.limiterCalls()).toBe(1);
  });

  it("adds one trade forage tally for the biome's family on a successful forage", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const tallies: Array<{ scope: number; kind: number; n: number }> = [];
    Object.assign(ctx.repository, {
      noteTradeTally: async (scope: number, kind: number, n: number) => {
        tallies.push({ scope, kind, n });
      },
    });
    expect((await ctx.forage({ denKey: DEN_OF.swamp })).status).toBe(200);
    expect(tallies).toEqual([
      { scope: 300 + tradeFamilyForBiome("swamp"), kind: TRADE_TALLY_FORAGE_KIND, n: 1 },
    ]);
    // A refused second forage on the same site adds nothing.
    expect((await ctx.forage({ denKey: DEN_OF.swamp })).status).toBe(409);
    expect(tallies).toHaveLength(1);
  });

  it("grants a material of the site's biome, once per site per day, and lists it in /me", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const first = await ctx.forage({ denKey: DEN_OF.swamp });
    expect(first.status).toBe(200);
    const body = (await first.json()) as ForageBody;
    const swampIds = biomeForageMaterials("swamp").map((m) => m.id);
    expect(swampIds).toContain(body.material);
    expect(body.biome).toBe("swamp");
    expect(body.count).toBe(1);
    expect(body.foragesToday).toBe(1);
    expect(body.name.length).toBeGreaterThan(0);

    const again = await ctx.forage({ denKey: DEN_OF.swamp });
    expect(again.status).toBe(409);
    expect(((await again.json()) as ForageBody).error?.code).toBe("already_foraged");

    // Another biome's site pays again, with that biome's own material.
    const other = await ctx.forage({ denKey: DEN_OF.highlands });
    const otherBody = (await other.json()) as ForageBody;
    expect(other.status).toBe(200);
    expect(biomeForageMaterials("highlands").map((m) => m.id)).toContain(otherBody.material);
    expect(otherBody.foragesToday).toBe(2);

    const me = (await (await ctx.me()).json()) as {
      inventory: Array<{ material: string; count: number }>;
    };
    expect(me.inventory).toHaveLength(2);
    expect(me.inventory.find((entry) => entry.material === body.material)?.count).toBe(1);

    const materials = (await (await ctx.materials()).json()) as {
      inventory: Array<{ material: string; name: string; count: number }>;
      rules: { dailyCap: number };
    };
    expect(materials.inventory.map((entry) => entry.material).sort()).toEqual(
      me.inventory.map((entry) => entry.material).sort(),
    );
    expect(materials.rules.dailyCap).toBeGreaterThan(0);

    // The next UTC day the same site pays again.
    ctx.setNow(START + 24 * 60 * 60 * 1000);
    const tomorrow = await ctx.forage({ denKey: DEN_OF.swamp });
    expect(tomorrow.status).toBe(200);
    expect(((await tomorrow.json()) as ForageBody).count).toBe(2);
  });

  it("counts forages up to the daily cap and then stops", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    // Curated landmarks are plenty to hit the cap of 20.
    const keys = LANDMARKS.map((landmark) => landmark.domain);
    const distinct = [...new Set(keys)];
    expect(distinct.length).toBeGreaterThan(20);
    for (let i = 0; i < 20; i++) {
      const res = await ctx.forage({ denKey: distinct[i] });
      expect(res.status, distinct[i]).toBe(200);
    }
    const capped = await ctx.forage({ denKey: distinct[20] });
    expect(capped.status).toBe(409);
    expect(((await capped.json()) as ForageBody).error?.code).toBe("forage_cap");
  });

  it("is server-authoritative: the client cannot choose the material or the count", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const res = await ctx.forage({
      denKey: DEN_OF.caverns,
      material: "blightshard",
      count: 999,
    });
    const body = (await res.json()) as ForageBody;
    expect(body.material).not.toBe("blightshard");
    expect(biomeForageMaterials("caverns").map((m) => m.id)).toContain(body.material);
    expect(body.count).toBe(1);
    const held = await ctx.repository.listMaterials(USER);
    expect(held.find((entry) => entry.material === "blightshard")).toBeUndefined();
  });

  it("needs a profile", async () => {
    const ctx = setup();
    const res = await ctx.forage({ denKey: DEN_OF.swamp });
    expect(res.status).toBe(409);
    expect(((await res.json()) as ForageBody).error?.code).toBe("profile_required");
  });

  it("keeps a visited domain out of logs, storage and responses", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const site = "quiet-heron-birding.org";
    const res = await ctx.forage({ site });
    // The wild site may be refused (DNS unavailable in tests) or accepted; either
    // way nothing stores or echoes the domain.
    const text = await res.text();
    expect(text).not.toContain(site);
    expect(text).not.toContain("heron");
    const dump = JSON.stringify({
      text,
      logs: ctx.logs,
      inventory: [...ctx.repository.materialInventory.entries()],
      forages: [...ctx.repository.materialForages.entries()].map(([id, set]) => [id, [...set]]),
    });
    expect(dump).not.toContain("heron");
  });
});

describe("Blightshards come from cleansing only (ADR-0145)", () => {
  async function ready(ctx: ReturnType<typeof setup>) {
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const pulse = (await (await ctx.world()).json()) as { pulse: WorldPulse };
    const grid = decodeBlightGrid(pulse.pulse.state.blight?.grid) as Uint8Array;
    const heartCells = new Set(pulse.pulse.state.blight?.hearts.map((h) => h.cell));
    const land = blightCells().land;
    const blighted = land.find((c) => grid[c] === 1 && !heartCells.has(c)) as number;
    return { blighted };
  }

  it("grants one Blightshard for a cleansed cell and shows it in the inventory", async () => {
    const ctx = setup();
    const { blighted } = await ready(ctx);
    const denKey = DEN_OF[cellBiome(blighted) as BiomeId];
    const res = await ctx.cleanse({ cell: blighted, denKey });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      outcome: string;
      materials: Array<{ material: string; granted: number; count: number }>;
    };
    expect(body.outcome).toBe("cleansed");
    expect(body.materials).toEqual([{ material: "blightshard", granted: 1, count: 1 }]);
    const me = (await (await ctx.me()).json()) as {
      inventory: Array<{ material: string; count: number }>;
    };
    expect(me.inventory).toEqual([{ material: "blightshard", count: 1 }]);
  });

  it("grants two for a Blight Heart strike", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const pulseBody = (await (await ctx.world()).json()) as { pulse: WorldPulse };
    const heart = pulseBody.pulse.state.blight?.hearts[0];
    expect(heart).toBeDefined();
    const res = await ctx.cleanse({ heart: heart?.id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      outcome: string;
      materials: Array<{ material: string; granted: number; count: number }>;
    };
    expect(body.outcome).toBe("struck");
    expect(body.materials).toEqual([{ material: "blightshard", granted: 2, count: 2 }]);
  });

  it("grants nothing for a refused cleanse", async () => {
    const ctx = setup();
    await ready(ctx);
    const res = await ctx.cleanse({ cell: 0, denKey: DEN_OF.swamp });
    expect(res.status).toBe(409);
    expect(await ctx.repository.listMaterials(USER)).toEqual([]);
  });
});
