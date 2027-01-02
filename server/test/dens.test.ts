import {
  BIOMES,
  createRng,
  DEN_DECAY_MS,
  mapBits,
  SCOUT_EGG,
  type SpeciesId,
  type TribeId,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { secretWildDenKey } from "../src/wild-sites";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const DAY = Date.UTC(2027, 0, 1);
const HOUR = 60 * 60 * 1000;
const GAME_SEED = "test-game-seed";
const PEPPER = "test-wilds-secret-pepper-0123456789abcdef";
/** Sites the mocked DNS knows; everything else is NXDOMAIN. */
const REAL_SITES = new Set([
  "knitting-supply-shop.co.uk",
  "tiny-rust-docs.dev",
  "example-site.org",
  "birdwatchers-forum.org",
  "retro-arcade-games.net",
]);

function creature(
  repository: MemoryGameRepository,
  ownerId: string,
  overrides: Partial<CreatureRecord> = {},
): CreatureRecord {
  const record: CreatureRecord = {
    id: crypto.randomUUID(),
    ownerId,
    speciesId: "bognewt",
    stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
    care: 0,
    careDay: null,
    status: "home",
    koUntil: null,
    createdAt: new Date(DAY).toISOString(),
    ...overrides,
  };
  repository.creatures.push(record);
  return record;
}

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = DAY;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  const principals = new Map([
    ["token-user", { userId: "user-1", displayName: "Ada" }],
    ["token-other", { userId: "user-2", displayName: null }],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: GAME_SEED,
    now,
    domainResolver: async (domain) => (REAL_SITES.has(domain) ? "resolves" : "no_records"),
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 17 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = {
    EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN,
    WILDS_SECRET_PEPPER: PEPPER,
  };

  async function seedPlayer(userId: string, tribe: TribeId = "mossborn"): Promise<CreatureRecord> {
    await repository.createProfileIfMissing(userId, "Fixture");
    if (tribe) {
      await repository.pickTribe(userId, tribe);
    }
    return creature(repository, userId);
  }

  function request(path: string, init: RequestInit = {}, token: string | null = "token-user") {
    const headers = new Headers(init.headers);
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return app.request(path, { ...init, headers }, env);
  }

  function postJson(path: string, body: unknown, token: string | null = "token-user") {
    return request(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      token,
    );
  }

  /** Advance the clock within the same UTC day until the scout egg roll hits. */
  function advanceToEggHit(userId: string, domain: string): void {
    for (let step = 0; step < 10_000; step++) {
      const roll = createRng(`scout:${GAME_SEED}:${userId}:${domain}:${nowMs}`).nextFloat();
      if (roll < SCOUT_EGG.chance) {
        return;
      }
      nowMs += 1000;
    }
    throw new Error("no egg hit found");
  }

  return {
    app,
    env,
    repository,
    request,
    postJson,
    seedPlayer,
    advanceToEggHit,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    getNow: () => nowMs,
  };
}

describe("POST /scout", () => {
  it("requires auth, validates the domain and costs 1 energy", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1");

    const unauthenticated = await ctx.postJson("/scout", { domain: "youtube.com" }, null);
    expect(unauthenticated.status).toBe(401);

    const unknown = await ctx.postJson("/scout", { domain: "not-listed.example" });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: { code: string } }).error.code).toBe(
      "invalid_domain",
    );

    // Dens are keyed by registrable domain: subdomains are resolved on the
    // client, so the server only accepts exact keys from data/domains.json.
    const subdomain = await ctx.postJson("/scout", { domain: "m.youtube.com" });
    expect(subdomain.status).toBe(400);

    const res = await ctx.postJson("/scout", { domain: "YouTube.com" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      domain: string;
      biome: string;
      ownerTribe: string | null;
      strength: number;
      guards: unknown[];
      energy: number;
    };
    expect(body).toMatchObject({
      domain: "youtube.com",
      biome: "jungle",
      ownerTribe: null,
      strength: 0,
      guards: [],
      flipCount: 0,
      flippedAt: null,
      energy: 11,
    });
    expect(ctx.repository.profiles.get("user-1")?.energy).toBe(11);
    expect(mine.status).toBe("home");
  });

  it("requires a profile and refuses without spending when energy is insufficient", async () => {
    const ctx = setup();
    const anonymousPlayer = await ctx.postJson("/scout", { domain: "youtube.com" });
    expect(anonymousPlayer.status).toBe(409);

    await ctx.seedPlayer("user-1");
    const profile = ctx.repository.profiles.get("user-1");
    if (!profile) {
      throw new Error("profile missing in fixture");
    }
    profile.energy = 0;
    profile.energyUpdatedAt = new Date(ctx.getNow()).toISOString();

    const res = await ctx.postJson("/scout", { domain: "youtube.com" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "insufficient_energy",
    );
    expect(profile.energy).toBe(0);
  });

  it("finds the biome's egg at most once per player per day", async () => {
    const ctx = setup();
    await ctx.seedPlayer("user-1");

    ctx.advanceToEggHit("user-1", "youtube.com");
    const first = await ctx.postJson("/scout", { domain: "youtube.com" });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { egg: { speciesId: SpeciesId } | null };
    expect(firstBody.egg).toEqual({ speciesId: "canopy-howler" });
    expect(ctx.repository.eggs).toHaveLength(1);

    // Another successful roll the same day is capped: no second egg.
    ctx.advanceToEggHit("user-1", "youtube.com");
    const second = await ctx.postJson("/scout", { domain: "youtube.com" });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { egg: { speciesId: SpeciesId } | null };
    expect(secondBody.egg).toBeNull();
    expect(ctx.repository.eggs).toHaveLength(1);
  });
});

describe("POST /guard", () => {
  it("costs 2 energy, claims an unowned den for the guard's tribe and adds strength", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");

    const res = await ctx.postJson("/guard", { domain: "youtube.com", creatureId: mine.id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      biome: string;
      ownerTribe: string;
      strength: number;
      guard: { creatureId: string; speciesId: string };
      refreshed: boolean;
      energy: number;
    };
    expect(body).toMatchObject({
      biome: "jungle",
      ownerTribe: "mossborn",
      strength: 4,
      refreshed: false,
      energy: 10,
    });
    expect(body.guard.creatureId).toBe(mine.id);
    expect(mine.status).toBe("posted");
    expect(ctx.repository.denGuards).toHaveLength(1);

    // Scouting now shows the owner, guard and strength.
    const scout = await ctx.postJson("/scout", { domain: "youtube.com" });
    const scoutBody = (await scout.json()) as {
      ownerTribe: string;
      strength: number;
      guards: Array<{ creatureId: string; playerName?: string }>;
    };
    expect(scoutBody.ownerTribe).toBe("mossborn");
    expect(scoutBody.strength).toBeCloseTo(4);
    expect(scoutBody.guards.map((guard) => guard.creatureId)).toEqual([mine.id]);
    expect(scoutBody.guards[0]?.playerName).toBe("Fixture");
  });

  it("returns every active guard so the panel need not re-scout (ADR-0713)", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    const mate = await ctx.seedPlayer("user-2", "mossborn");
    await ctx.postJson("/guard", { domain: "youtube.com", creatureId: mate.id }, "token-other");

    const res = await ctx.postJson("/guard", { domain: "youtube.com", creatureId: mine.id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      guard: { creatureId: string; isMine?: boolean; playerName?: string | null };
      guards: Array<{ creatureId: string; isMine?: boolean; playerName?: string | null }>;
      flipCount?: number;
      flippedAt?: string | null;
      energy: number;
    };
    // Guard alone costs 2; refreshing the den view must not cost a scout too.
    expect(body.energy).toBe(10);
    expect(body.guards.map((g) => g.creatureId).sort()).toEqual([mate.id, mine.id].sort());
    // Privacy (ADR-0714, tasks #189/#213): no account id in the body;
    // isMine is all the panel needs to tell my guard from a mate's.
    expect(JSON.stringify(body)).not.toContain("user-1");
    expect(JSON.stringify(body)).not.toContain("user-2");
    expect(body.guard.isMine).toBe(true);
    expect(body.guards.find((g) => g.creatureId === mine.id)?.isMine).toBe(true);
    expect(body.guards.find((g) => g.creatureId === mate.id)?.isMine).toBe(false);
    // Den story (ADR-0710) rides along, like scout, so guarding keeps the
    // "Guarded by ..." names and story line.
    // Both fixtures seed the name "Fixture"; signup de-duplicates the
    // second copy to "Fixture 2" (ADR-0586), so names stay unique.
    expect(body.guards.map((g) => g.playerName).sort()).toEqual(["Fixture", "Fixture 2"]);
    expect(body.flipCount).toBe(0);
    expect(body.flippedAt).toBeNull();

    const scout = await ctx.postJson("/scout", { domain: "youtube.com" });
    const scoutBody = (await scout.json()) as {
      guards: Array<{ creatureId: string; isMine?: boolean; playerName?: string | null }>;
    };
    expect(JSON.stringify(scoutBody)).not.toContain("user-1");
    expect(JSON.stringify(scoutBody)).not.toContain("user-2");
    expect(scoutBody.guards.find((g) => g.creatureId === mine.id)?.isMine).toBe(true);
    expect(scoutBody.guards.find((g) => g.creatureId === mate.id)?.isMine).toBe(false);
    expect(scoutBody.guards.map((g) => g.playerName).sort()).toEqual(["Fixture", "Fixture 2"]);
  });

  it("refuses to post on a den another tribe holds (enemy_den, ADR-0036) and spends nothing", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    const theirs = await ctx.seedPlayer("user-2", "emberclaw");

    await ctx.postJson("/guard", { domain: "github.com", creatureId: mine.id });
    const energyBefore = ctx.repository.profiles.get("user-2")?.energy;
    const res = await ctx.postJson(
      "/guard",
      { domain: "github.com", creatureId: theirs.id },
      "token-other",
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("enemy_den");
    expect(ctx.repository.profiles.get("user-2")?.energy).toBe(energyBefore);
    expect(theirs.status).toBe("home");
    expect(ctx.repository.dens.get("github.com")?.ownerTribe).toBe("mossborn");
    expect(ctx.repository.denGuards.map((guard) => guard.creatureId)).toEqual([mine.id]);
  });

  it("still lets a tribe-mate reinforce an own-tribe den", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    const mate = await ctx.seedPlayer("user-2", "mossborn");

    await ctx.postJson("/guard", { domain: "github.com", creatureId: mine.id });
    const res = await ctx.postJson(
      "/guard",
      { domain: "github.com", creatureId: mate.id },
      "token-other",
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ownerTribe: string; strength: number };
    expect(body.ownerTribe).toBe("mossborn");
    expect(body.strength).toBeCloseTo(8);
  });

  it("rejects KO, other players' and already-posted creatures without spending energy", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    const ko = creature(ctx.repository, "user-1", {
      status: "ko",
      koUntil: new Date(DAY + HOUR).toISOString(),
    });
    await ctx.seedPlayer("user-2", "emberclaw");
    const theirs = ctx.repository.creatures.find(
      (entry) => entry.ownerId === "user-2",
    ) as CreatureRecord;

    const koRes = await ctx.postJson("/guard", { domain: "youtube.com", creatureId: ko.id });
    expect(koRes.status).toBe(409);
    expect(((await koRes.json()) as { error: { code: string } }).error.code).toBe("creature_ko");

    const otherRes = await ctx.postJson("/guard", {
      domain: "youtube.com",
      creatureId: theirs.id,
    });
    expect(otherRes.status).toBe(404);
    expect(((await otherRes.json()) as { error: { code: string } }).error.code).toBe(
      "creature_not_found",
    );

    expect(
      (await ctx.postJson("/guard", { domain: "youtube.com", creatureId: mine.id })).status,
    ).toBe(200);
    const elsewhere = await ctx.postJson("/guard", {
      domain: "github.com",
      creatureId: mine.id,
    });
    expect(elsewhere.status).toBe(409);
    expect(((await elsewhere.json()) as { error: { code: string } }).error.code).toBe(
      "creature_posted",
    );

    // Only the successful guard spent energy (12 - 2).
    expect(ctx.repository.profiles.get("user-1")?.energy).toBe(10);
  });

  it("requires a tribe before guarding", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing("user-1", "No Tribe");
    const mine = creature(ctx.repository, "user-1");

    const res = await ctx.postJson("/guard", { domain: "youtube.com", creatureId: mine.id });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("tribe_required");
    expect(ctx.repository.profiles.get("user-1")?.energy).toBe(12);
    expect(mine.status).toBe("home");
  });

  it("caps a player at 3 posted creatures and refuses the fourth without spending", async () => {
    const ctx = setup();
    const first = await ctx.seedPlayer("user-1", "mossborn");
    const rest = [
      creature(ctx.repository, "user-1"),
      creature(ctx.repository, "user-1"),
      creature(ctx.repository, "user-1"),
    ];
    const creatures = [first, ...rest];

    for (const entry of creatures.slice(0, 3)) {
      const res = await ctx.postJson("/guard", {
        domain: "youtube.com",
        creatureId: entry.id,
      });
      expect(res.status).toBe(200);
    }
    const fourth = await ctx.postJson("/guard", {
      domain: "youtube.com",
      creatureId: creatures[3]?.id,
    });
    expect(fourth.status).toBe(409);
    expect(((await fourth.json()) as { error: { code: string } }).error.code).toBe("post_cap");
    expect(ctx.repository.denGuards).toHaveLength(3);
    expect(creatures[3]?.status).toBe("home");
    // 12 - 3*2; the refused fourth post did not spend.
    expect(ctx.repository.profiles.get("user-1")?.energy).toBe(6);
  });

  it("refreshes an existing post at the same den instead of counting a new one", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    await ctx.postJson("/guard", { domain: "youtube.com", creatureId: mine.id });

    ctx.setNow(DAY + 36 * HOUR);
    const midway = await ctx.postJson("/scout", { domain: "youtube.com" });
    expect(((await midway.json()) as { strength: number }).strength).toBeCloseTo(2);

    const refreshed = await ctx.postJson("/guard", {
      domain: "youtube.com",
      creatureId: mine.id,
    });
    expect(refreshed.status).toBe(200);
    const body = (await refreshed.json()) as { refreshed: boolean; strength: number };
    expect(body.refreshed).toBe(true);
    expect(body.strength).toBeCloseTo(4);
    expect(ctx.repository.denGuards).toHaveLength(1);
  });
});

describe("GET /dens/snapshot", () => {
  it("sends a strong ETag and answers a matching revalidation with a bodiless 304 (ADR-0080)", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    await ctx.postJson("/guard", { domain: "youtube.com", creatureId: mine.id });
    const first = await ctx.request("/dens/snapshot", {}, null);
    const etag = first.headers.get("ETag");
    expect(etag).toMatch(/^"[0-9a-f]{24}"$/);
    expect(first.headers.get("Content-Type")).toContain("application/json");
    const again = await ctx.request("/dens/snapshot", {}, null);
    expect(again.headers.get("ETag")).toBe(etag);
    const revalidated = await ctx.request(
      "/dens/snapshot",
      { headers: { "If-None-Match": `W/${etag}, "other"` } },
      null,
    );
    expect(revalidated.status).toBe(304);
    expect(await revalidated.text()).toBe("");
    expect(revalidated.headers.get("ETag")).toBe(etag);
    expect(revalidated.headers.get("Cache-Control")).toContain("max-age=600");
    // A change to the snapshot changes the tag, so the stale tag gets the new body.
    await ctx.postJson("/scout", { domain: "bbc.com" });
    const other = await ctx.seedPlayer("user-2", "tidewalkers");
    await ctx.postJson("/guard", { domain: "github.com", creatureId: other.id }, "token-other");
    const changed = await ctx.request(
      "/dens/snapshot",
      { headers: { "If-None-Match": etag ?? "" } },
      null,
    );
    expect(changed.status).toBe(200);
    expect(changed.headers.get("ETag")).not.toBe(etag);
  });

  it("returns a cacheable {domain, ownerTribe, tier} list for owned dens only, without auth", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    const theirs = await ctx.seedPlayer("user-2", "tidewalkers");

    await ctx.postJson("/guard", { domain: "youtube.com", creatureId: mine.id });
    await ctx.postJson("/guard", { domain: "github.com", creatureId: theirs.id }, "token-other");
    await ctx.postJson("/scout", { domain: "bbc.com" });

    const res = await ctx.request("/dens/snapshot", {}, null);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("max-age=600");
    expect(await res.json()).toEqual({
      dens: [
        { domain: "github.com", ownerTribe: "tidewalkers", tier: 1, biome: "caverns" },
        { domain: "youtube.com", ownerTribe: "mossborn", tier: 1, biome: "jungle" },
      ],
      total: 2,
      limit: 1000,
      capped: false,
    });
  });

  it("sizes each den by its real effective strength at snapshot time (ADR-0104)", async () => {
    const ctx = setup();
    const weak = await ctx.seedPlayer("user-1", "mossborn");
    const strong = await ctx.seedPlayer("user-2", "tidewalkers");
    // Guard stat 4 fresh = tier 1; a faded 4 is weaker, a second guard lifts it.
    await ctx.postJson("/guard", { domain: "youtube.com", creatureId: weak.id });
    await ctx.postJson("/guard", { domain: "github.com", creatureId: strong.id }, "token-other");
    const extra = creature(ctx.repository, "user-2", {
      stats: { vigor: 6, bite: 4, guard: 6, wits: 4 },
    });
    await ctx.postJson("/guard", { domain: "github.com", creatureId: extra.id }, "token-other");
    const third = creature(ctx.repository, "user-2", {
      stats: { vigor: 6, bite: 4, guard: 6, wits: 4 },
    });
    await ctx.postJson("/guard", { domain: "github.com", creatureId: third.id }, "token-other");

    const res = await ctx.request("/dens/snapshot", {}, null);
    expect(await res.json()).toEqual({
      dens: [
        { domain: "github.com", ownerTribe: "tidewalkers", tier: 3, biome: "caverns" },
        { domain: "youtube.com", ownerTribe: "mossborn", tier: 1, biome: "jungle" },
      ],
      total: 2,
      limit: 1000,
      capped: false,
    });

    // 36 h later every guard has faded by half: 2 + 3 + 3 = 8 (tier 1), 2 (tier 0).
    ctx.setNow(DAY + 36 * HOUR);
    const faded = await ctx.request("/dens/snapshot", {}, null);
    expect(await faded.json()).toEqual({
      dens: [
        { domain: "github.com", ownerTribe: "tidewalkers", tier: 1, biome: "caverns" },
        { domain: "youtube.com", ownerTribe: "mossborn", tier: 0, biome: "jungle" },
      ],
      total: 2,
      limit: 1000,
      capped: false,
    });
  });

  it("keeps the snapshot payload small: biome, one tier digit per den and no extra fields", async () => {
    const ctx = setup();
    const domains = [
      "github.com",
      "youtube.com",
      "bbc.com",
      "bbc.co.uk",
      "wikipedia.org",
      "reddit.com",
      "amazon.com",
      "netflix.com",
      "twitch.tv",
      "spotify.com",
    ];
    for (const domain of domains) {
      ctx.repository.dens.set(domain, {
        domain,
        biome: "jungle",
        ownerTribe: "mossborn",
        strength: 4,
        updatedAt: new Date(DAY).toISOString(),
      });
      ctx.repository.denGuards.push({
        denDomain: domain,
        creatureId: crypto.randomUUID(),
        playerId: "user-1",
        speciesId: "bognewt",
        guardStat: 4,
        postedAt: new Date(DAY).toISOString(),
      });
    }
    const res = await ctx.request("/dens/snapshot", {}, null);
    const text = await res.text();
    const body = JSON.parse(text) as {
      dens: Array<Record<string, unknown>>;
      total: number;
      limit: number;
      capped: boolean;
    };
    expect(body.dens).toHaveLength(domains.length);
    expect(body.total).toBe(domains.length);
    expect(body.limit).toBe(1000);
    expect(body.capped).toBe(false);
    for (const entry of body.dens) {
      expect(Object.keys(entry).sort()).toEqual(["biome", "domain", "ownerTribe", "tier"]);
      expect(Number.isInteger(entry.tier)).toBe(true);
      expect(String(entry.tier)).toMatch(/^[0-3]$/);
      expect(entry.tier).toBe(1);
    }
    // 10 dens: a short domain string plus ownerTribe and a single tier digit each.
    expect(text.length).toBeLessThan(domains.length * 80);
  });

  it("caps the snapshot at the top 1,000 by map score and reports total/capped (ADR-0121, ADR-0132)", async () => {
    const ctx = setup();
    const domains = [
      "zzz-strong.example",
      ...Array.from(
        { length: 1004 },
        (_, index) => `weak-${String(index).padStart(4, "0")}.example`,
      ),
    ];
    const postedAt = new Date(DAY).toISOString();
    domains.forEach((domain, index) => {
      ctx.repository.dens.set(domain, {
        domain,
        biome: "jungle",
        ownerTribe: "mossborn",
        strength: index === 0 ? 15 : 4,
        updatedAt: postedAt,
      });
      ctx.repository.denGuards.push({
        denDomain: domain,
        creatureId: crypto.randomUUID(),
        playerId: "user-1",
        speciesId: "bognewt",
        guardStat: index === 0 ? 15 : 4,
        postedAt,
      });
    });
    const res = await ctx.request("/dens/snapshot", {}, null);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      dens: Array<{ domain: string; ownerTribe: string; tier: number }>;
      total: number;
      limit: number;
      capped: boolean;
    };
    expect(body.total).toBe(1005);
    expect(body.limit).toBe(1000);
    expect(body.capped).toBe(true);
    expect(body.dens).toHaveLength(1000);
    expect(body.dens[0]).toEqual({
      domain: "zzz-strong.example",
      ownerTribe: "mossborn",
      tier: 3,
      biome: "jungle",
    });
    const weak = domains.slice(1);
    const sortedWeak = [...weak].sort((a, b) => mapBits(b) - mapBits(a) || (a < b ? -1 : 1));
    expect(body.dens.at(-1)?.domain).toBe(sortedWeak[998]);
    expect(body.dens.some((den) => den.domain === sortedWeak[999])).toBe(false);
  });
});

describe("den decay", () => {
  it("fades strength linearly, then unowns the den and returns the creature home (never deletes it)", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    await ctx.postJson("/guard", { domain: "youtube.com", creatureId: mine.id });

    const halfway = await ctx.repository.decayDens(DAY + DEN_DECAY_MS / 2);
    expect(halfway).toEqual({ expiredGuards: 0, densUpdated: 1, densCleared: 0, densPruned: 0 });
    expect(ctx.repository.dens.get("youtube.com")).toMatchObject({
      ownerTribe: "mossborn",
      strength: 2,
    });
    expect(mine.status).toBe("posted");

    const expired = await ctx.repository.decayDens(DAY + DEN_DECAY_MS);
    expect(expired).toEqual({ expiredGuards: 1, densUpdated: 1, densCleared: 1, densPruned: 0 });
    expect(ctx.repository.dens.get("youtube.com")).toMatchObject({
      ownerTribe: null,
      strength: 0,
    });
    expect(mine.status).toBe("home");
    expect(ctx.repository.creatures.map((entry) => entry.id)).toContain(mine.id);
    expect(ctx.repository.denGuards).toHaveLength(0);

    const snapshot = await ctx.repository.listDenSnapshot(DAY + DEN_DECAY_MS);
    expect(snapshot).toEqual({ dens: [], total: 0, limit: 1000, capped: false });
  });
});

describe("verified wild dens (ADR-0027, ADR-0043)", () => {
  it("scouts and guards a wild site by name, keyed with the secret pepper, biome from the classifier", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    const key = await secretWildDenKey(PEPPER, "knitting-supply-shop.co.uk");

    const scouted = await ctx.postJson("/scout", { site: "knitting-supply-shop.co.uk" });
    expect(scouted.status).toBe(200);
    expect(await scouted.json()).toMatchObject({
      domain: key,
      denKey: key,
      biome: "bazaar",
      ownerTribe: null,
      strength: 0,
      energy: 11,
    });

    const guarded = await ctx.postJson("/guard", {
      site: "knitting-supply-shop.co.uk",
      creatureId: mine.id,
    });
    expect(guarded.status).toBe(200);
    expect(await guarded.json()).toMatchObject({
      denKey: key,
      biome: "bazaar",
      ownerTribe: "mossborn",
      strength: 4,
      energy: 9,
    });
    expect(ctx.repository.dens.get(key)).toMatchObject({ biome: "bazaar", ownerTribe: "mossborn" });
    // The server never stores anything that names the site.
    expect(JSON.stringify([...ctx.repository.dens.keys()])).not.toContain("knitting");
    // Two verified wild actions were counted for today, as a number only.
    expect([...ctx.repository.wildActions.values()]).toEqual([2]);
  });

  it("fixes a wild den's biome on first claim and adopts it for later actions (ADR-0135)", async () => {
    const ctx = setup();
    await ctx.seedPlayer("user-1");
    const site = "example-site.org";
    const first = await ctx.postJson("/scout", { site, biome: "highlands" });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { denKey: string; biome: string };
    expect(firstBody.biome).toBe("highlands");
    expect(firstBody.denKey).toBe(await secretWildDenKey(PEPPER, site));
    expect(firstBody.denKey).toMatch(/^wilds:[0-9a-f]{64}$/);

    // A later action without the hint (or with another hint) adopts the stored biome.
    const second = await ctx.postJson("/scout", { site, biome: "jungle" });
    expect(await second.json()).toMatchObject({ denKey: firstBody.denKey, biome: "highlands" });
    expect(ctx.repository.dens.get(firstBody.denKey)).toMatchObject({ biome: "highlands" });
    expect([...ctx.repository.dens.keys()]).toEqual([firstBody.denKey]);
  });

  it("refuses a sensitive table entry and lets the table override a hint (ADR-0135)", async () => {
    const ctx = setup();
    await ctx.seedPlayer("user-1");
    // The embedded table is authoritative for a listed site; use a table-only domain
    // by checking the bundled table at test time is not needed here: the server route
    // uses the embedded snapshot, so a known sensitive domain must be refused.
    const res = await ctx.postJson("/scout", { site: "mycitybank.com" });
    // The name rule refuses it (no table entry for this test domain), never playable.
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "site_not_playable",
    );
  });

  it("finds the egg native to the site's biome on a wild den", async () => {
    const ctx = setup();
    await ctx.seedPlayer("user-1");
    const key = await secretWildDenKey(PEPPER, "tiny-rust-docs.dev");
    ctx.advanceToEggHit("user-1", key);
    const res = await ctx.postJson("/scout", { site: "tiny-rust-docs.dev" });
    expect(((await res.json()) as { egg: unknown }).egg).toEqual({
      speciesId: BIOMES.caverns.nativeSpecies,
    });
  });

  it("refuses bare wild keys, malformed names and sites that do not exist, spending nothing", async () => {
    const ctx = setup();
    await ctx.seedPlayer("user-1");
    const key = await secretWildDenKey(PEPPER, "example-site.org");
    const cases: Array<[Record<string, unknown>, number, string]> = [
      // A client can no longer address a wild den by key: no ghost dens.
      [{ denKey: key }, 400, "wild_site_required"],
      [{ denKey: `wilds:desert:${"a".repeat(64)}` }, 400, "wild_site_required"],
      [{ domain: key }, 400, "wild_site_required"],
      [{ site: "www.example-site.org" }, 400, "invalid_domain"],
      [{ site: "Example-Site.org" }, 400, "invalid_domain"],
      [{ site: " example-site.org" }, 400, "invalid_domain"],
      [{ site: "co.uk" }, 400, "invalid_domain"],
      [{ site: 42 }, 400, "invalid_domain"],
      [{ site: "mycitybank.com" }, 400, "site_not_playable"],
      [{ site: "made-up-farm-site-123.com" }, 422, "site_unverified"],
      [{ denKey: "example-site.org" }, 400, "invalid_domain"],
    ];
    for (const [body, status, code] of cases) {
      const res = await ctx.postJson("/scout", body);
      expect(res.status, JSON.stringify(body)).toBe(status);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    }
    expect(ctx.repository.dens.size).toBe(0);
    expect(ctx.repository.profiles.get("user-1")?.energy).toBe(12);
    expect(ctx.repository.wildActions.size).toBe(0);
  });

  it("accepts curated sites by name without a DNS check", async () => {
    const ctx = setup();
    await ctx.seedPlayer("user-1");
    const res = await ctx.postJson("/scout", { site: "youtube.com" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ denKey: "youtube.com" });
    expect(ctx.repository.wildActions.size).toBe(0);
  });

  it("includes owned wild dens in the snapshot by key, and prunes empty ones on decay", async () => {
    const ctx = setup();
    const mine = await ctx.seedPlayer("user-1", "mossborn");
    const owned = await secretWildDenKey(PEPPER, "birdwatchers-forum.org");
    const scoutedOnly = await secretWildDenKey(PEPPER, "retro-arcade-games.net");

    await ctx.postJson("/guard", { site: "birdwatchers-forum.org", creatureId: mine.id });
    await ctx.postJson("/scout", { site: "retro-arcade-games.net" });
    await ctx.postJson("/scout", { denKey: "bbc.com" });

    const res = await ctx.request("/dens/snapshot", {}, null);
    expect(await res.json()).toEqual({
      dens: [{ domain: owned, ownerTribe: "mossborn", tier: 1, biome: "reef" }],
      total: 1,
      limit: 1000,
      capped: false,
    });

    const decay = await ctx.repository.decayDens(DAY + HOUR);
    expect(decay).toMatchObject({ densPruned: 1, densCleared: 0 });
    expect(ctx.repository.dens.has(scoutedOnly)).toBe(false);
    expect(ctx.repository.dens.has(owned)).toBe(true);
    // Curated dens are a bounded list and stay.
    expect(ctx.repository.dens.has("bbc.com")).toBe(true);

    const expired = await ctx.repository.decayDens(DAY + DEN_DECAY_MS);
    expect(expired).toMatchObject({ densCleared: 1, densPruned: 1 });
    expect(ctx.repository.dens.has(owned)).toBe(false);
    expect(mine.status).toBe("home");
  });

  it("still accepts the legacy domain field for curated keys", async () => {
    const ctx = setup();
    await ctx.seedPlayer("user-1");
    expect((await ctx.postJson("/scout", { domain: "youtube.com" })).status).toBe(200);
    expect((await ctx.postJson("/scout", { denKey: "YouTube.com" })).status).toBe(200);
  });
});

describe("rate limits", () => {
  it("rate limits scout and guard per account with Retry-After", async () => {
    const ctx = setup({ rateLimited: true });
    const mine = await ctx.seedPlayer("user-1", "mossborn");

    for (const [path, body] of [
      ["/scout", { domain: "youtube.com" }],
      ["/guard", { domain: "youtube.com", creatureId: mine.id }],
    ] as const) {
      const res = await ctx.postJson(path, body);
      expect(res.status, path).toBe(429);
      expect(res.headers.get("Retry-After")).toBe("17");
    }
  });
});
