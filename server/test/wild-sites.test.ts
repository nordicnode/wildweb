import {
  createRng,
  DOMAIN_BIOMES,
  decodeSiteTable,
  encodeSiteTable,
  isWildDenKey,
  SCOUT_EGG,
  siteTableHash,
  utcDay,
  WILD_DAILY,
  wildSiteKey,
} from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createCaptureLogger, type LogRecord } from "../src/logging";
import {
  attemptBucketKey,
  createDenTargets,
  createDnsCache,
  createDohResolver,
  DNS_CACHE_TTL_MS,
  DOH_ENDPOINT,
  type DomainLookup,
  resolveDenTarget,
  secretWildDenKey,
  usablePepper,
} from "../src/wild-sites";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const PEPPER = "test-wilds-secret-pepper-0123456789abcdef";
const DAY = Date.UTC(2027, 0, 1, 9, 0);
const GAME_SEED = "test-game-seed";
const SITE = "quiet-heron-birding-forum.org";

function dohResponse(status: number, answerTypes: number[] = []): Response {
  return new Response(
    JSON.stringify({
      Status: status,
      Answer: answerTypes.map((type) => ({ name: "x.", type, TTL: 60, data: "1.2.3.4" })),
    }),
    { status: 200, headers: { "content-type": "application/dns-json" } },
  );
}

describe("createDohResolver (mocked DNS-over-HTTPS)", () => {
  function resolverWith(handler: (type: string) => Response | Promise<Response>) {
    const urls: string[] = [];
    const accepts: string[] = [];
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      accepts.push(new Headers(init?.headers).get("accept") ?? "");
      return handler(new URL(url).searchParams.get("type") ?? "");
    }) as typeof fetch;
    return { resolve: createDohResolver({ fetch: fetchMock, timeoutMs: 50 }), urls, accepts };
  }

  it("asks Cloudflare for A and AAAA with the dns-json accept header", async () => {
    const { resolve, urls, accepts } = resolverWith(() => dohResponse(0, [1]));
    expect(await resolve("example-site.org")).toBe("resolves");
    expect(urls.sort()).toEqual([
      `${DOH_ENDPOINT}?name=example-site.org&type=A`,
      `${DOH_ENDPOINT}?name=example-site.org&type=AAAA`,
    ]);
    expect(accepts).toEqual(["application/dns-json", "application/dns-json"]);
  });

  it("resolves on an AAAA answer alone, and through a CNAME chain ending in an address", async () => {
    const v6 = resolverWith((type) => (type === "AAAA" ? dohResponse(0, [28]) : dohResponse(0)));
    expect(await v6.resolve("v6-only.example")).toBe("resolves");
    const cname = resolverWith((type) => (type === "A" ? dohResponse(0, [5, 1]) : dohResponse(0)));
    expect(await cname.resolve("aliased.example")).toBe("resolves");
  });

  it("reports NXDOMAIN and empty answers as no records", async () => {
    expect(await resolverWith(() => dohResponse(3)).resolve("nope.example")).toBe("no_records");
    expect(await resolverWith(() => dohResponse(0)).resolve("empty.example")).toBe("no_records");
    // A CNAME that leads nowhere is not an address.
    expect(await resolverWith(() => dohResponse(0, [5])).resolve("dangling.example")).toBe(
      "no_records",
    );
  });

  it("fails closed when the resolver errors, times out or answers SERVFAIL", async () => {
    expect(
      await resolverWith(() => new Response("oops", { status: 502 })).resolve("a.example"),
    ).toBe("unavailable");
    expect(
      await resolverWith(() => {
        throw new TypeError("network down");
      }).resolve("a.example"),
    ).toBe("unavailable");
    expect(await resolverWith(() => dohResponse(2)).resolve("a.example")).toBe("unavailable");
    expect(await resolverWith(() => new Response("not json")).resolve("a.example")).toBe(
      "unavailable",
    );
    const hang = resolverWith(
      () =>
        new Promise<Response>(() => {
          // never answers; the 50 ms timeout must fire
        }),
    );
    const started = Date.now();
    expect(await hang.resolve("slow.example")).toBe("unavailable");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("secret wild den keys", () => {
  it("is HMAC-SHA256 of the versioned domain under the secret pepper", async () => {
    const key = await secretWildDenKey(PEPPER, SITE);
    // Reference vector computed independently (Python hmac/hashlib): changing the
    // pepper input format re-keys every wild den.
    const expected = "db41e65ee837487f19cdc983683e22dffcdc2f7e2e6d00b203c754275e2b7751";
    expect(key).toBe(`wilds:${expected}`);
    expect(isWildDenKey(key)).toBe(true);
    expect(key).not.toContain("wilds:reef:");
  });

  it("cannot be computed from the public pepper the extension ships", async () => {
    const den = await secretWildDenKey(PEPPER, SITE);
    expect(den).not.toBe(await wildSiteKey(SITE, "reef"));
    expect(den).not.toBe(await secretWildDenKey(`${PEPPER}x`, SITE));
  });

  it("needs a pepper of at least 32 characters", () => {
    expect(usablePepper(undefined)).toBeNull();
    expect(usablePepper("short")).toBeNull();
    expect(usablePepper(` ${PEPPER} `)).toBe(PEPPER);
  });

  it("buckets encounter attempts into 16 bits per biome", async () => {
    const den = await secretWildDenKey(PEPPER, SITE);
    const bucket = await attemptBucketKey(GAME_SEED, den, "reef");
    expect(bucket).toMatch(/^wilds:reef:[0-9a-f]{4}$/);
    expect(await attemptBucketKey(GAME_SEED, den, "reef")).toBe(bucket);
    // Many sites share a bucket, so a row cannot say which one it was.
    const buckets = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      buckets.add(await attemptBucketKey(GAME_SEED, `site-${i}`, "reef"));
    }
    expect(buckets.size).toBeGreaterThan(1900);
    expect(buckets.size).toBeLessThanOrEqual(2000);
  });
});

describe("resolveDenTarget", () => {
  const ok = async (): Promise<DomainLookup> => "resolves";

  it("verifies a wild site and returns its stable secret den key and public site key", async () => {
    const result = await resolveDenTarget({ site: SITE }, { pepper: PEPPER, resolver: ok });
    expect(result).toEqual({
      ok: true,
      den: {
        key: await secretWildDenKey(PEPPER, SITE),
        biome: "reef",
        tier: "wilds",
        siteKey: await wildSiteKey(SITE, "reef"),
      },
    });
  });

  it("accepts a valid biome hint, lets the table override it, and adopts a stored biome first", async () => {
    const hinted = await resolveDenTarget(
      { site: SITE, biome: "highlands" },
      { pepper: PEPPER, resolver: ok },
    );
    expect(hinted).toMatchObject({
      ok: true,
      den: { biome: "highlands", siteKey: await wildSiteKey(SITE, "highlands") },
    });
    expect(
      await resolveDenTarget({ site: SITE, biome: "desert" }, { pepper: PEPPER, resolver: ok }),
    ).toMatchObject({ ok: true, den: { biome: "reef" } });

    const table = decodeSiteTable(
      encodeSiteTable(
        [
          {
            hash: siteTableHash(SITE),
            value: 3, // caverns, low confidence
          },
          {
            hash: siteTableHash("bank-themed-shop.com"),
            value: 7, // sensitive
          },
        ],
        { buildDate: 20261231, sources: 1 },
      ),
    );
    expect(
      await resolveDenTarget(
        { site: SITE, biome: "highlands" },
        { pepper: PEPPER, resolver: ok, table },
      ),
    ).toMatchObject({ ok: true, den: { biome: "caverns" } });
    expect(
      await resolveDenTarget(
        { site: "bank-themed-shop.com", biome: "highlands" },
        { pepper: PEPPER, resolver: ok, table },
      ),
    ).toMatchObject({ ok: false, status: 400, code: "site_not_playable" });
    expect(
      await resolveDenTarget(
        { site: SITE, biome: "highlands" },
        {
          pepper: PEPPER,
          resolver: ok,
          table,
          lookupDenBiome: async () => "jungle",
        },
      ),
    ).toMatchObject({ ok: true, den: { biome: "jungle" } });
    expect(
      await resolveDenTarget(
        { site: "bank-themed-shop.com", biome: "highlands" },
        {
          pepper: PEPPER,
          resolver: ok,
          table,
          lookupDenBiome: async () => "swamp",
        },
      ),
    ).toMatchObject({ ok: true, den: { biome: "swamp" } });
    expect(DOMAIN_BIOMES["github.com"]).toBeDefined();
  });

  it("fails closed without a pepper or a working resolver", async () => {
    expect(await resolveDenTarget({ site: SITE }, { pepper: null, resolver: ok })).toMatchObject({
      ok: false,
      status: 503,
      code: "wilds_unavailable",
    });
    expect(
      await resolveDenTarget(
        { site: SITE },
        { pepper: PEPPER, resolver: async () => "unavailable" },
      ),
    ).toMatchObject({ ok: false, status: 503, code: "site_check_unavailable" });
  });

  it("never sends a curated site to DNS", async () => {
    const resolver = vi.fn(ok);
    const result = await resolveDenTarget({ site: "github.com" }, { pepper: null, resolver });
    expect(result).toMatchObject({ ok: true, den: { key: "github.com", tier: "curated" } });
    expect(resolver).not.toHaveBeenCalled();
  });

  it("never puts the domain in a refusal message", async () => {
    const result = await resolveDenTarget(
      { site: SITE },
      { pepper: PEPPER, resolver: async () => "no_records" },
    );
    expect(result).toMatchObject({ ok: false, code: "site_unverified" });
    expect(JSON.stringify(result)).not.toContain("heron");
  });
});

describe("DNS cache (ADR-0111)", () => {
  it("asks DNS once per TTL for a resolving site, then again after it", async () => {
    let t = 0;
    const dnsCache = createDnsCache(() => t);
    const resolver = vi.fn(async (): Promise<DomainLookup> => "resolves");
    const ctx = { pepper: PEPPER, resolver, dnsCache };
    await resolveDenTarget({ site: SITE }, ctx);
    await resolveDenTarget({ site: SITE }, ctx);
    expect(resolver).toHaveBeenCalledTimes(1);
    t = DNS_CACHE_TTL_MS + 1;
    await resolveDenTarget({ site: SITE }, ctx);
    expect(resolver).toHaveBeenCalledTimes(2);
  });

  it("never caches a failure", async () => {
    const dnsCache = createDnsCache();
    const resolver = vi.fn(async (): Promise<DomainLookup> => "unavailable");
    const ctx = { pepper: PEPPER, resolver, dnsCache };
    await resolveDenTarget({ site: SITE }, ctx);
    await resolveDenTarget({ site: SITE }, ctx);
    expect(resolver).toHaveBeenCalledTimes(2);
  });

  it("caps its size and caps any TTL at 10 minutes", () => {
    let t = 0;
    const cache = createDnsCache(() => t, 99 * 60 * 1000, 2);
    cache.add("a.com");
    cache.add("b.com");
    cache.add("c.com");
    expect(cache.has("a.com")).toBe(false);
    expect(cache.has("c.com")).toBe(true);
    t = DNS_CACHE_TTL_MS + 1;
    expect(cache.has("c.com")).toBe(false);
  });
});

describe("soft daily cap on the server", () => {
  it("counts verified wild actions per player per UTC day and tapers rewards past the cap", async () => {
    const repository = new MemoryGameRepository(() => DAY);
    const targets = createDenTargets({
      resolver: async () => "resolves",
      logger: createCaptureLogger([]),
    });
    const wild = {
      key: await secretWildDenKey(PEPPER, SITE),
      biome: "reef" as const,
      tier: "wilds" as const,
      siteKey: "x",
    };
    const curated = {
      key: "github.com",
      biome: "caverns" as const,
      tier: "curated" as const,
      siteKey: "github.com",
    };
    const factors: number[] = [];
    for (let i = 0; i < WILD_DAILY.fullOddsActions + 60; i++) {
      factors.push(await targets.rewardFactor(repository, "user-1", wild, DAY));
    }
    expect(factors.slice(0, WILD_DAILY.fullOddsActions).every((f) => f === 1)).toBe(true);
    expect(factors[WILD_DAILY.fullOddsActions]).toBeLessThan(1);
    expect(factors.at(-1)).toBeCloseTo(0.5);
    expect(Math.min(...factors)).toBeGreaterThan(0);
    // Curated dens are not counted; a new UTC day starts again at full odds.
    expect(await targets.rewardFactor(repository, "user-1", curated, DAY)).toBe(1);
    expect(await targets.rewardFactor(repository, "user-1", wild, DAY + 86_400_000)).toBe(1);
    // Only counts are kept, keyed by player and day.
    expect([...repository.wildActions.entries()]).toEqual([
      [`user-1#${utcDay(DAY)}`, WILD_DAILY.fullOddsActions + 60],
      [`user-1#${utcDay(DAY + 86_400_000)}`, 1],
    ]);
  });

  it("keeps full rewards when the counter fails, logging no site", async () => {
    const records: LogRecord[] = [];
    const targets = createDenTargets({
      resolver: async () => "resolves",
      logger: createCaptureLogger(records),
    });
    const failing = {
      countWildAction: async () => {
        throw new Error(`boom ${SITE}`);
      },
    };
    const den = { key: "k", biome: "reef" as const, tier: "wilds" as const, siteKey: "s" };
    expect(await targets.rewardFactor(failing, "user-1", den, DAY)).toBe(1);
    expect(records.map((r) => r.event)).toEqual(["wild_action_count_failed"]);
    expect(JSON.stringify(records)).not.toContain("heron");
  });
});

describe("a wild site is never logged or stored (ADR-0043)", () => {
  const consoleCalls: unknown[][] = [];
  beforeEach(() => {
    consoleCalls.length = 0;
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleCalls.push(args);
      });
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup(lookup: DomainLookup = "resolves") {
    let nowMs = DAY;
    const records: LogRecord[] = [];
    const repository = new MemoryGameRepository(() => nowMs);
    const resolved: string[] = [];
    const app = createApp({
      tokenVerifier: async (token) =>
        token === "t" ? { userId: "user-1", displayName: "A" } : null,
      repository,
      logger: createCaptureLogger(records),
      gameSeed: GAME_SEED,
      now: () => nowMs,
      domainResolver: async (domain) => {
        resolved.push(domain);
        return lookup;
      },
      rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    });
    const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN, WILDS_SECRET_PEPPER: PEPPER };
    const post = async (path: string, body: unknown) => {
      const res = await app.request(
        path,
        {
          method: "POST",
          headers: { Authorization: "Bearer t", "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        env,
      );
      return { status: res.status, text: await res.text() };
    };
    const get = async (path: string) => {
      const res = await app.request(path, { headers: { Authorization: "Bearer t" } }, env);
      return { status: res.status, text: await res.text() };
    };
    return {
      repository,
      records,
      resolved,
      post,
      get,
      setNow: (ms: number) => {
        nowMs = ms;
      },
    };
  }

  function everything(ctx: ReturnType<typeof setup>, responses: string[]): string {
    const repo = ctx.repository;
    return JSON.stringify({
      logs: ctx.records,
      console: consoleCalls,
      responses,
      profiles: [...repo.profiles.values()],
      creatures: repo.creatures,
      dens: [...repo.dens.entries()],
      guards: repo.denGuards,
      eggs: repo.eggs,
      battles: repo.battles,
      attempts: repo.encounterAttempts,
      dex: [...repo.dex.entries()],
      wildActions: [...repo.wildActions.entries()],
      questActivity: [...repo.questActivity.entries()],
      questWeeks: [...repo.questWeeks.entries()],
      questRerolls: [...repo.questRerolls.entries()],
      questClaims: repo.questClaims,
      questStreaks: [...repo.questStreaks.entries()],
    });
  }

  it("keeps the domain out of logs, console, storage and responses across every action", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing("user-1", "Ada");
    await ctx.repository.pickTribe("user-1", "mossborn");
    const creature = {
      id: crypto.randomUUID(),
      ownerId: "user-1",
      speciesId: "bognewt" as const,
      stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "home" as const,
      koUntil: null,
      createdAt: new Date(DAY).toISOString(),
    };
    ctx.repository.creatures.push(creature);
    // Make the scout find an egg so the egg row is exercised too.
    const den = await secretWildDenKey(PEPPER, SITE);
    let t = DAY;
    while (createRng(`scout:${GAME_SEED}:user-1:${den}:${t}`).nextFloat() >= SCOUT_EGG.chance) {
      t += 1000;
    }
    ctx.setNow(t);

    const responses: string[] = [];
    for (const [path, body] of [
      ["/scout", { site: SITE }],
      ["/guard", { site: SITE, creatureId: creature.id }],
      ["/encounter/catch", { site: SITE }],
      ["/challenge", { site: SITE, creatureIds: [creature.id], requestId: "req-00000001" }],
      ["/cleanse", { site: SITE, cell: 0 }],
    ] as const) {
      const res = await ctx.post(path, body);
      responses.push(res.text);
    }
    // Quest paths record counters only and never echo the site either.
    for (const path of ["/quests", "/quests/claim", "/quests/reroll"]) {
      const res =
        path === "/quests"
          ? await ctx.get(path)
          : await ctx.post(
              path,
              path.endsWith("claim") ? { period: "daily", slot: 0 } : { slot: 0 },
            );
      responses.push(res.text);
    }
    expect(JSON.parse(responses[0] as string)).toMatchObject({
      denKey: den,
      egg: expect.anything(),
    });
    expect(ctx.repository.eggs[0]?.domain).toBe("wilds:reef");
    // The first action reached the resolver with the site; the rest used the DNS cache (ADR-0111)...
    expect(ctx.resolved).toEqual([SITE]);
    // ...yet no trace of it is left anywhere.
    const dump = everything(ctx, responses);
    // Fragments stay site-specific: a bare "heron" also matches the creature
    // part `reed-heron` in a wild genome the dump legitimately contains.
    for (const fragment of [SITE, "quiet-heron", "quiet-heron-birding", "birding-forum"]) {
      expect(dump).not.toContain(fragment);
    }
    // The public site key (dictionary-reversible) is never stored or returned either.
    expect(dump).not.toContain((await wildSiteKey(SITE, "reef")).split(":")[2]);
  });

  it("keeps the domain out of refusals too", async () => {
    for (const lookup of ["no_records", "unavailable"] as const) {
      const ctx = setup(lookup);
      await ctx.repository.createProfileIfMissing("user-1", "Ada");
      const res = await ctx.post("/scout", { site: SITE });
      expect(res.status).toBe(lookup === "no_records" ? 422 : 503);
      expect(everything(ctx, [res.text])).not.toContain("heron");
    }
  });
});
