import {
  catchSeed,
  createRng,
  DOMAIN_BIOMES,
  encounterSlot,
  eventBanner,
  eventConditionTags,
  generateQuests,
  HOUR_MS,
  lookupBiome,
  parsePulse,
  parseWorldEventRecord,
  rollCatch,
  rollWorldSpawn,
  type WorldEventRecord,
  type WorldPulse,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createCaptureLogger, type LogRecord } from "../src/logging";
import { CRON_SCHEDULES, cronTaskFor, runScheduledTask } from "../src/scheduled";
import {
  auroraEventsFor,
  fetchNoaaKpForecast,
  NOAA_KP_URL,
  parseNoaaKpForecast,
  runWorldEventsSync,
} from "../src/world-events";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const HOUR = HOUR_MS;
const STARFALL_DAY = Date.UTC(2027, 7, 13, 12, 0);
const STARFALL_HOUR = STARFALL_DAY / HOUR;
const GAME_SEED = "test-game-seed";
const USER = "user-1";
const PEPPER = "test-wilds-secret-pepper-0123456789abcdef";

function starfall(overrides: Partial<WorldEventRecord> = {}): WorldEventRecord {
  const record = parseWorldEventRecord({
    id: "perseids-2027",
    kind: "real",
    category: "starfall",
    source: "imo",
    startsAt: Date.UTC(2027, 7, 13, 0),
    endsAt: Date.UTC(2027, 7, 14, 0),
    biome: "highlands",
    intensity: 2,
    effect: {
      tag: "starfall",
      material: "starshard",
      ambient: "falling-stars",
      announceHours: 24,
      priority: 8,
    },
    copyKey: "starfall",
    ...overrides,
  });
  if (!record) {
    throw new Error("invalid fixture event");
  }
  return record;
}

function eclipse(): WorldEventRecord {
  const record = parseWorldEventRecord({
    id: "solar-2027-08-02",
    kind: "real",
    category: "eclipse",
    source: "sky",
    startsAt: Date.UTC(2027, 7, 2, 9),
    endsAt: Date.UTC(2027, 7, 2, 12),
    biome: null,
    intensity: 3,
    effect: {
      weather: "eclipse",
      titanbornOdds: 0.05,
      ambient: "eclipse",
      tag: "eclipse",
    },
    copyKey: "eclipse",
  });
  if (!record) {
    throw new Error("invalid eclipse fixture");
  }
  return record;
}

function auroraFixture(kp: number, blockStart = STARFALL_DAY): WorldEventRecord[] {
  return auroraEventsFor(blockStart + 30 * 60 * 1000, [{ blockStart, kp }]);
}

function kpResponse(rows: unknown[]): typeof fetch {
  return (async () =>
    ({
      ok: true,
      json: async () => rows,
    }) as Response) as unknown as typeof fetch;
}

function pulseAt(hour: number, events?: WorldEventRecord[], daySeed = "a".repeat(32)): WorldPulse {
  const seed = "b".repeat(32);
  return {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: Math.floor(hour / 3), seed, prev: seed },
      day: { index: Math.floor(hour / 24), seed: daySeed },
      activity: { attempts: 0, catches: 0 },
      ...(events ? { events } : {}),
    },
  };
}

describe("NOAA SWPC Kp forecast (E1, ADR-0122)", () => {
  it("parses the forecast array to numbers only and aligns rows to 3-hour blocks", () => {
    const rows = parseNoaaKpForecast([
      {
        time_tag: "2027-08-13T12:00:00",
        kp: 5.33,
        observed: "observed",
        noaa_scale: "G1",
        title: "SECRET FEED",
      },
      { time_tag: "2027-08-13T15:00:00", kp: 7.33, observed: "predicted", noaa_scale: "G3" },
      { time_tag: "2027-08-13T18:00:00", kp: 2, observed: "predicted", noaa_scale: null },
      { time_tag: "not-a-date", kp: 9 },
      { time_tag: "2027-08-13T21:00:00", kp: "5" },
      { time_tag: "2027-08-14T00:00:00", kp: 12 },
      null,
    ]);
    expect(rows).toEqual([
      { blockStart: Date.UTC(2027, 7, 13, 12), kp: 5.33 },
      { blockStart: Date.UTC(2027, 7, 13, 15), kp: 7.33 },
      { blockStart: Date.UTC(2027, 7, 13, 18), kp: 2 },
    ]);
    expect(JSON.stringify(rows)).not.toContain("SECRET");
    expect(() => parseNoaaKpForecast({ rows: [] })).toThrow(/noaa_kp_invalid/);
  });

  it("fetches the public JSON with a User-Agent and fails closed on HTTP errors", async () => {
    let seenUrl = "";
    let seenHeaders: HeadersInit | undefined;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenHeaders = init?.headers;
      return {
        ok: true,
        json: async () => [{ time_tag: "2027-08-13T12:00:00", kp: 5 }],
      } as Response;
    }) as typeof fetch;
    const rows = await fetchNoaaKpForecast(fetchImpl);
    expect(seenUrl).toBe(NOAA_KP_URL);
    expect((seenHeaders as Record<string, string>)["User-Agent"]).toContain("Wildweb");
    expect(rows).toEqual([{ blockStart: Date.UTC(2027, 7, 13, 12), kp: 5 }]);
    await expect(
      fetchNoaaKpForecast((async () => ({ ok: false, status: 503 }) as Response) as typeof fetch),
    ).rejects.toThrow(/noaa_kp_http_503/);
  });

  it("G1+ forces Aurora in the Highlands; G3+ adds Glowfall in the Caverns", () => {
    const g1 = auroraFixture(5.33);
    expect(g1).toHaveLength(1);
    expect(g1[0]).toMatchObject({
      id: `noaa-kp-${STARFALL_HOUR}`,
      kind: "real",
      category: "aurora",
      source: "noaa-swpc",
      startsAt: STARFALL_DAY,
      endsAt: STARFALL_DAY + 3 * HOUR,
      biome: "highlands",
      intensity: 1,
      copyKey: "aurora",
    });
    expect(g1[0]?.effect).toMatchObject({
      weather: { highlands: "aurora" },
      ambient: "aurora",
      tag: "aurora",
    });

    const g3 = auroraFixture(7.33);
    expect(g3[0]).toMatchObject({
      intensity: 3,
      copyKey: "aurora-glowfall",
    });
    expect(g3[0]?.effect.weather).toEqual({ highlands: "aurora", caverns: "glowfall" });

    expect(auroraFixture(4.67)).toEqual([]);
    expect(
      auroraEventsFor(STARFALL_DAY, [{ blockStart: STARFALL_DAY - 3 * HOUR, kp: 5.33 }]),
    ).toEqual([]);
  });
});

describe("hourly world events sync", () => {
  it("writes calendar sources and the current NOAA block; feed text never enters rows or logs", async () => {
    const repository = new MemoryGameRepository(() => STARFALL_DAY);
    const records: LogRecord[] = [];
    let fetches = 0;
    const fetchImpl = kpResponse([
      { time_tag: "2027-08-13T12:00:00", kp: 5.33, title: "SECRET FEED TITLE" },
      { time_tag: "2027-08-13T15:00:00", kp: 2 },
    ]);
    const result = await runWorldEventsSync(
      repository,
      STARFALL_DAY,
      createCaptureLogger(records),
      {
        fetchImpl: (async (...args: Parameters<typeof fetch>) => {
          fetches += 1;
          return fetchImpl(...args);
        }) as typeof fetch,
      },
    );
    expect(fetches).toBe(1);
    expect(result.failed).toEqual([]);
    expect(result.counts).toMatchObject({ imo: 1, "noaa-swpc": 1, festival: 0, sky: 0 });
    const stored = [...repository.worldEvents.values()];
    expect(stored.map((e) => e.id).sort()).toEqual([`noaa-kp-${STARFALL_HOUR}`, "perseids-2027"]);
    expect(JSON.stringify(stored)).not.toContain("SECRET");
    expect(JSON.stringify(records)).not.toContain("SECRET");
    expect(records.find((r) => r.event === "world_events_sync")?.fields).toMatchObject({
      imo: 1,
      "noaa-swpc": 1,
      festival: 0,
      sky: 0,
    });
  });

  it("honours EVENT_SOURCES_OFF: skipped sources are cleared and NOAA is not fetched", async () => {
    const repository = new MemoryGameRepository(() => STARFALL_DAY);
    await repository.worldEventsReplaceSource("noaa-swpc", auroraFixture(5.33), STARFALL_DAY);
    await repository.worldEventsReplaceSource(
      "festival",
      [
        starfall({
          id: "festival-x",
          category: "festival",
          source: "festival",
          biome: "bazaar",
          copyKey: "festival-holi",
        }),
      ],
      STARFALL_DAY,
    );
    let fetched = false;
    const fetchImpl = (async () => {
      fetched = true;
      throw new Error("should not fetch");
    }) as unknown as typeof fetch;
    const records: LogRecord[] = [];
    const result = await runWorldEventsSync(
      repository,
      STARFALL_DAY,
      createCaptureLogger(records),
      {
        fetchImpl,
        sourcesOff: "noaa-swpc, festival",
      },
    );
    expect(fetched).toBe(false);
    expect(result.skipped.sort()).toEqual(["festival", "noaa-swpc"]);
    expect([...repository.worldEvents.keys()]).toEqual(["perseids-2027"]);
  });

  it("keeps an active Aurora event when the NOAA fetch fails, and logs only the error name", async () => {
    const repository = new MemoryGameRepository(() => STARFALL_DAY);
    await repository.worldEventsReplaceSource("noaa-swpc", auroraFixture(5.33), STARFALL_DAY);
    const records: LogRecord[] = [];
    const result = await runWorldEventsSync(
      repository,
      STARFALL_DAY,
      createCaptureLogger(records),
      {
        fetchImpl: (async () => {
          throw new Error("SECRET FEED URL TEXT");
        }) as typeof fetch,
      },
    );
    expect(result.failed).toEqual(["noaa-swpc"]);
    expect(repository.worldEvents.has(`noaa-kp-${STARFALL_HOUR}`)).toBe(true);
    const failed = records.find((r) => r.event === "world_events_source_failed");
    expect(failed).toMatchObject({ level: "error", fields: { source: "noaa-swpc" } });
    expect(JSON.stringify(records)).not.toContain("SECRET");
  });

  it("runs before world_tick in the existing hourly cron (no new cron slot)", async () => {
    expect(Object.keys(CRON_SCHEDULES)).toHaveLength(4);
    const order: string[] = [];
    const records: LogRecord[] = [];
    const repository = {
      worldEventsReplaceSource: async (source: string, events: readonly WorldEventRecord[]) => {
        order.push(`events:${source}`);
        return events.length;
      },
      worldTick: async (now: number) => {
        order.push("world_tick");
        return pulseAt(Math.floor(now / HOUR));
      },
      ageBlightedGuards: async () => 0,
      decayDens: async () => ({ expiredGuards: 0, densUpdated: 0, densCleared: 0, densPruned: 0 }),
    };
    await runScheduledTask(
      cronTaskFor(CRON_SCHEDULES.decay),
      {
        repository,
        rpc: async <T>() => 0 as T,
        events: repository,
        fetchImpl: kpResponse([{ time_tag: "2027-08-13T12:00:00", kp: 5.33 }]),
      },
      STARFALL_DAY,
      createCaptureLogger(records),
    );
    expect(order.slice(0, 4)).toEqual([
      "events:sky",
      "events:imo",
      "events:festival",
      "events:noaa-swpc",
    ]);
    expect(order[4]).toBe("world_tick");
  });
});

describe("pulse events on GET /world and quests", () => {
  it("serves active events in the pulse; weather overrides follow the pulse", async () => {
    const repository = new MemoryGameRepository(() => STARFALL_DAY);
    await repository.worldEventsReplaceSource("imo", [starfall()], STARFALL_DAY);
    const app = createApp({
      repository,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      now: () => STARFALL_DAY,
    });
    const res = await app.request("/world", {}, { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { pulse: WorldPulse };
    expect(parsePulse(body.pulse)).toEqual(body.pulse);
    expect(body.pulse.state.events?.map((e) => e.id)).toEqual(["perseids-2027"]);
    expect(eventConditionTags(body.pulse.state.events)).toContain("starfall");
    expect(eventBanner(Date.UTC(2027, 7, 13, 12), body.pulse)).toMatchObject({
      title: "Starfall",
      state: "active",
    });
  });

  it("offers and claims an event-conditioned quest while Starfall is active", async () => {
    const now = STARFALL_DAY;
    const day = Math.floor(now / 86_400_000);
    let daySeed: string | null = null;
    for (let i = 1; i <= 200 && !daySeed; i++) {
      const seed = i.toString(16).padStart(32, "0");
      const quests = generateQuests({
        period: "daily",
        seed,
        playerId: USER,
        periodIndex: day,
        activeEvents: ["starfall"],
      });
      if (quests.some((q) => q.templateId === "event-starfall")) {
        daySeed = seed;
      }
    }
    expect(daySeed).not.toBeNull();
    if (daySeed === null) throw new Error("no starfall day seed found");
    const hour = encounterSlot(now);
    const pulse = pulseAt(hour, [starfall()], daySeed);
    const repository = new MemoryGameRepository(() => now);
    repository.pulses.set(hour, pulse);
    await repository.createProfileIfMissing(USER, "Ada");
    const app = createApp({
      tokenVerifier: async (token) =>
        token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
      repository,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      now: () => now,
      rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    });
    const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
    const get = async (path: string) =>
      app.request(path, { headers: { Authorization: "Bearer token-user" } }, env);
    const listing = (await (await get("/quests")).json()) as {
      daily: Array<{
        slot: number;
        templateId: string;
        metric: string;
        goal: number;
        progress: number;
        complete: boolean;
      }>;
    };
    const quest = listing.daily.find((q) => q.templateId === "event-starfall");
    expect(quest).toBeDefined();
    if (!quest) throw new Error("missing event quest");
    expect(quest.metric).toBe("catch.event.starfall");
    expect(quest.progress).toBe(0);
    await repository.noteQuestActivity(
      USER,
      day,
      Array.from({ length: quest.goal }, () => "catch.event.starfall"),
      now,
    );
    const after = (await (await get("/quests")).json()) as typeof listing;
    const progressed = after.daily.find((q) => q.templateId === "event-starfall");
    expect(progressed).toMatchObject({ progress: quest.goal, complete: true });
    const claimRes = await app.request(
      "/quests/claim",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer token-user",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ period: "daily", slot: quest.slot }),
      },
      env,
    );
    expect(claimRes.status).toBe(200);
    expect(await claimRes.json()).toMatchObject({ outcome: "claimed" });
  });

  it("offers only the first quest of an event chain until it is claimed (ADR-0192)", async () => {
    const now = STARFALL_DAY;
    const day = Math.floor(now / 86_400_000);
    const festivalEvent = parseWorldEventRecord({
      id: "festival-holi-2027",
      kind: "real",
      category: "festival",
      source: "festival",
      startsAt: Date.UTC(2027, 7, 13, 0),
      endsAt: Date.UTC(2027, 7, 14, 0),
      biome: "bazaar",
      intensity: 2,
      effect: { tag: "festival", ambient: "lanterns", priority: 9 },
      copyKey: "festival-holi",
    });
    if (!festivalEvent) throw new Error("festival event fixture did not parse");
    let daySeed: string | null = null;
    for (let i = 1; i <= 400 && !daySeed; i++) {
      const seed = i.toString(16).padStart(32, "0");
      const quests = generateQuests({
        period: "daily",
        seed,
        playerId: USER,
        periodIndex: day,
        activeEvents: ["festival"],
        openEventQuests: ["event-festival-catch"],
      });
      if (quests.some((q) => q.templateId === "event-festival-catch")) {
        daySeed = seed;
      }
    }
    expect(daySeed).not.toBeNull();
    if (daySeed === null) throw new Error("no festival day seed found");
    const hour = encounterSlot(now);
    const repository = new MemoryGameRepository(() => now);
    repository.pulses.set(hour, pulseAt(hour, [festivalEvent], daySeed));
    await repository.createProfileIfMissing(USER, "Ada");
    const app = createApp({
      tokenVerifier: async (token) =>
        token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
      repository,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      now: () => now,
      rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    });
    const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
    const res = await app.request(
      "/quests",
      { headers: { Authorization: "Bearer token-user" } },
      env,
    );
    expect(res.status).toBe(200);
    const listing = (await res.json()) as { daily: Array<{ templateId: string }> };
    const templates = listing.daily.map((q) => q.templateId);
    expect(templates).toContain("event-festival-catch");
    expect(templates).not.toContain("event-festival-trade");
  });
});

describe("Eclipse Titanborn catch", () => {
  it("grants Titanborn from the secret catch roll and tags the catch with the event", async () => {
    const now = Date.UTC(2027, 7, 2, 10, 10);
    const hour = encounterSlot(now);
    const eclipseEvent = eclipse();
    const pulse = pulseAt(hour, [eclipseEvent]);
    const repository = new MemoryGameRepository(() => now);
    repository.pulses.set(hour, pulse);
    await repository.createProfileIfMissing(USER, "Ada");
    const app = createApp({
      tokenVerifier: async (token) =>
        token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
      repository,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      gameSeed: GAME_SEED,
      now: () => now,
      domainResolver: async () => "no_records",
      rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    });
    const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN, WILDS_SECRET_PEPPER: PEPPER };
    const curated = Object.keys(DOMAIN_BIOMES).sort();
    let found: { denKey: string; genome: unknown } | null = null;
    for (const denKey of curated) {
      const biome = lookupBiome(denKey);
      if (!biome) continue;
      const spawn = rollWorldSpawn({ playerId: USER, denKey, biome, pulse });
      if (!spawn) continue;
      const seed = catchSeed(GAME_SEED, USER, denKey, hour);
      if (!rollCatch(seed, spawn.rarity, 1)) continue;
      // Titanborn roll uses `${seed}:titanborn`.
      if (createRng(`${seed}:titanborn`).nextFloat() < 0.05) {
        found = { denKey, genome: spawn.genome };
        break;
      }
    }
    expect(found).not.toBeNull();
    if (!found) throw new Error("no eclipse Titanborn fixture den found");
    const res = await app.request(
      "/encounter/catch",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer token-user",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ denKey: found.denKey }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      outcome: string;
      genome: { variants?: string[] };
      creature: { genome?: { variants?: string[] } };
    };
    expect(body.outcome).toBe("caught");
    expect(body.genome.variants).toContain("titanborn");
    expect(body.creature.genome?.variants).toContain("titanborn");
    const counters = repository.questActivity.get(`${USER}:${Math.floor(now / 86_400_000)}`);
    expect(counters).toMatchObject({ "catch.event.eclipse": 1 });
  });
});

describe("Starfall event drop (ADR-0191)", () => {
  function appFor(repository: MemoryGameRepository, pulse: WorldPulse, now: number) {
    const hour = encounterSlot(now);
    repository.pulses.set(hour, pulse);
    return createApp({
      tokenVerifier: async (token) =>
        token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
      repository,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      gameSeed: GAME_SEED,
      now: () => now,
      domainResolver: async () => "no_records",
      rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    });
  }

  function findStarfallDen(now: number, pulse: WorldPulse): string | null {
    const hour = encounterSlot(now);
    for (const denKey of Object.keys(DOMAIN_BIOMES).sort()) {
      const biome = lookupBiome(denKey);
      if (!biome) continue;
      const spawn = rollWorldSpawn({ playerId: USER, denKey, biome, pulse });
      if (!spawn) continue;
      const seed = catchSeed(GAME_SEED, USER, denKey, hour);
      if (!rollCatch(seed, spawn.rarity, 1)) continue;
      if (createRng(`${seed}:eventdrop:starfall`).nextFloat() < 0.4) {
        return denKey;
      }
    }
    return null;
  }

  it("drops a Starshard on a caught creature during Starfall", async () => {
    const now = STARFALL_DAY + 10 * HOUR;
    const pulse = pulseAt(encounterSlot(now), [starfall()]);
    const repository = new MemoryGameRepository(() => now);
    await repository.createProfileIfMissing(USER, "Ada");
    const denKey = findStarfallDen(now, pulse);
    expect(denKey).not.toBeNull();
    if (!denKey) throw new Error("no starfall drop fixture den found");
    const app = appFor(repository, pulse, now);
    const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN, WILDS_SECRET_PEPPER: PEPPER };
    const res = await app.request(
      "/encounter/catch",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer token-user",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ denKey }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      outcome: string;
      eventDrop?: { materialId: string; name: string; balance: number };
    };
    expect(body.outcome).toBe("caught");
    expect(body.eventDrop).toMatchObject({
      materialId: "starshard",
      name: "Starshard",
      balance: 1,
    });
    expect(await repository.listEventMaterials(USER)).toEqual([
      { materialId: "starshard", quantity: 1 },
    ]);
  });

  it("stops dropping once the package cap is reached", async () => {
    const now = STARFALL_DAY + 10 * HOUR;
    const pulse = pulseAt(encounterSlot(now), [starfall()]);
    const repository = new MemoryGameRepository(() => now);
    await repository.createProfileIfMissing(USER, "Ada");
    const denKey = findStarfallDen(now, pulse);
    expect(denKey).not.toBeNull();
    if (!denKey) throw new Error("no starfall drop fixture den found");
    for (let index = 0; index < 3; index += 1) {
      await repository.grantEventReward({
        userId: USER,
        grantKey: `perseids-2027:starshard:${index}`,
        eventId: "perseids-2027",
        itemId: "starshard",
        quantity: 1,
        now,
      });
    }
    const app = appFor(repository, pulse, now);
    const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN, WILDS_SECRET_PEPPER: PEPPER };
    const res = await app.request(
      "/encounter/catch",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer token-user",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ denKey }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { outcome: string; eventDrop?: unknown };
    expect(body.outcome).toBe("caught");
    expect(body.eventDrop).toBeUndefined();
    expect(await repository.listEventMaterials(USER)).toEqual([
      { materialId: "starshard", quantity: 3 },
    ]);
  });
});
