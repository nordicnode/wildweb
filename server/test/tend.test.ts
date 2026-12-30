import { TEND } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1, 12);
const USER = "user-1";

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  let limiterCalls = 0;
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user"
        ? { userId: USER, displayName: "Ada" }
        : token === "token-other"
          ? { userId: "user-2", displayName: null }
          : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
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
  const tend = (creatureId: unknown, token: string | null = "token-user") => {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return app.request(
      "/tend",
      { method: "POST", body: JSON.stringify({ creatureId }), headers },
      { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN },
    );
  };
  return {
    repository,
    tend,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    limiterCalls: () => limiterCalls,
  };
}

async function koCreature(
  ctx: ReturnType<typeof setup>,
  ownerId = USER,
  overrides: Partial<CreatureRecord> = {},
): Promise<CreatureRecord> {
  await ctx.repository.createProfileIfMissing(ownerId, "Fixture");
  const record: CreatureRecord = {
    id: crypto.randomUUID(),
    ownerId,
    speciesId: "bognewt",
    stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
    care: 0,
    careDay: null,
    status: "ko",
    koUntil: new Date(START + 8 * HOUR).toISOString(),
    createdAt: new Date(START).toISOString(),
    ...overrides,
  };
  ctx.repository.creatures.push(record);
  return record;
}

const codeOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe("POST /tend (ADR-0036)", () => {
  it("requires auth and a creature id, and is rate-limited", async () => {
    const ctx = setup();
    expect((await ctx.tend("x", null)).status).toBe(401);
    expect((await ctx.tend("not-a-uuid")).status).toBe(400);
    const limited = setup({ rateLimited: true });
    const creature = await koCreature(limited);
    const res = await limited.tend(creature.id);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("9");
  });

  it("takes 30 minutes off per hourly tend, 2h at most, for no energy", async () => {
    const ctx = setup();
    const creature = await koCreature(ctx);
    const energy = ctx.repository.profiles.get(USER)?.energy;

    const first = await ctx.tend(creature.id);
    expect(first.status).toBe(200);
    const body = (await first.json()) as {
      creature: { koUntil: string; koRemainingMs: number };
      tendsLeft: number;
    };
    expect(body.tendsLeft).toBe(3);
    expect(Date.parse(body.creature.koUntil)).toBe(START + 7.5 * HOUR);
    expect(body.creature.koRemainingMs).toBe(7.5 * HOUR);

    const soon = await ctx.tend(creature.id);
    expect(soon.status).toBe(409);
    expect(soon.headers.get("Retry-After")).toBe(String(HOUR / 1000));
    expect(await codeOf(soon)).toBe("tend_cooldown");

    for (const h of [1, 2, 3]) {
      ctx.setNow(START + h * HOUR);
      expect((await ctx.tend(creature.id)).status).toBe(200);
    }
    expect(Date.parse(creature.koUntil as string)).toBe(
      START + 8 * HOUR - TEND.cutMs * TEND.maxPerKo,
    );
    ctx.setNow(START + 4 * HOUR);
    const capped = await ctx.tend(creature.id);
    expect(capped.status).toBe(409);
    expect(await codeOf(capped)).toBe("tend_cap");
    expect(ctx.repository.profiles.get(USER)?.energy).toBe(energy);
  });

  it("refuses healthy creatures and other players' creatures", async () => {
    const ctx = setup();
    const healthy = await koCreature(ctx, USER, { status: "home", koUntil: null });
    const res = await ctx.tend(healthy.id);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("not_ko");
    const theirs = await koCreature(ctx, "user-2");
    const other = await ctx.tend(theirs.id);
    expect(other.status).toBe(404);
    expect(await codeOf(other)).toBe("creature_not_found");
  });

  it("records the tend on the creature (count and time)", async () => {
    const ctx = setup();
    const creature = await koCreature(ctx);
    await ctx.tend(creature.id);
    expect(creature.koTends).toBe(1);
    expect(creature.lastTendedAt).toBe(new Date(START).toISOString());
  });
});
