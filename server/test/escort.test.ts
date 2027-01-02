import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.UTC(2027, 0, 10, 12);
const USER = "user-1";

function setup() {
  let nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now,
    rateLimiter: {
      consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
    },
  });
  const escort = (body: unknown, token: string | null = "token-user") => {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return app.request(
      "/escort",
      { method: "POST", body: JSON.stringify(body), headers },
      { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN },
    );
  };
  return {
    repository,
    escort,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

async function creature(
  ctx: ReturnType<typeof setup>,
  overrides: Partial<CreatureRecord> = {},
  accountAgeMs = 10 * DAY,
): Promise<CreatureRecord> {
  await ctx.repository.createProfileIfMissing(USER, "Fixture");
  const profile = ctx.repository.profiles.get(USER);
  if (profile) profile.createdAt = new Date(START - accountAgeMs).toISOString();
  const record: CreatureRecord = {
    id: crypto.randomUUID(),
    ownerId: USER,
    speciesId: "bognewt",
    stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
    care: 0,
    careDay: null,
    status: "home",
    koUntil: null,
    createdAt: new Date(START - accountAgeMs).toISOString(),
    xp: 0,
    ...overrides,
  };
  ctx.repository.creatures.push(record);
  return record;
}

const codeOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe("POST /escort (trade S4, ADR-0582)", () => {
  it("posts a healthy creature for 4 hours and refuses a second", async () => {
    const ctx = setup();
    const first = await creature(ctx);
    const second = await creature(ctx);
    const res = await ctx.escort({ creatureId: first.id, legId: 3 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      escort: { creatureId: string; legId: number; escortUntil: string; units: number };
    };
    expect(body.escort).toMatchObject({ creatureId: first.id, legId: 3, units: 1 });
    expect(Date.parse(body.escort.escortUntil)).toBe(START + 4 * HOUR);
    expect(first.status).toBe("escort");

    const again = await ctx.escort({ creatureId: second.id, legId: 4 });
    expect(again.status).toBe(409);
    expect(await codeOf(again)).toBe("escort_cap");
  });

  it("refuses guarding, KO'd, young accounts and bad legs", async () => {
    const ctx = setup();
    const guarding = await creature(ctx, { status: "posted" });
    expect(await codeOf(await ctx.escort({ creatureId: guarding.id, legId: 0 }))).toBe(
      "creature_posted",
    );
    const ko = await creature(ctx, {
      status: "ko",
      koUntil: new Date(START + HOUR).toISOString(),
    });
    expect(await codeOf(await ctx.escort({ creatureId: ko.id, legId: 0 }))).toBe("creature_ko");
    const ok = await creature(ctx);
    expect((await ctx.escort({ creatureId: ok.id, legId: 39 })).status).toBe(400);
    expect((await ctx.escort({ creatureId: "nope", legId: 0 })).status).toBe(400);
    expect((await ctx.escort({ creatureId: ok.id, legId: 0 }, null)).status).toBe(401);

    const young = setup();
    const kid = await creature(young, {}, 2 * DAY);
    const res = await young.escort({ creatureId: kid.id, legId: 0 });
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("too_new");
  });

  it("settles exactly once after the post ends, paying XP", async () => {
    const ctx = setup();
    const c = await creature(ctx);
    expect((await ctx.escort({ creatureId: c.id, legId: 3 })).status).toBe(200);
    expect(await ctx.repository.settleEscorts(START + 3 * HOUR)).toEqual([]);
    const settled = await ctx.repository.settleEscorts(START + 4 * HOUR);
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({ userId: USER, creatureId: c.id, legId: 3, xp: 12 });
    expect(c.status).toBe("home");
    expect(c.xp).toBe(12);
    expect(await ctx.repository.settleEscorts(START + 5 * HOUR)).toEqual([]);
  });
});
