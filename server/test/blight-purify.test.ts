import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Blighted creature trait and purification (ADR-0108): /me exposes blighted,
// cleansed and blightCareDays; a healthy Blighted creature can be tended once
// per UTC day; seven distinct UTC days set cleansed; KO tending is unchanged.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.UTC(2027, 0, 1, 12);
const USER = "user-1";

type CreatureBody = CreatureRecord & {
  blighted: boolean;
  cleansed: boolean;
  blightCareDays: number;
  koRemainingMs: number;
};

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
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  async function request(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer token-user");
    return app.request(path, { ...init, headers }, env);
  }

  const tend = (creatureId: string) =>
    request("/tend", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ creatureId }),
    });

  async function me() {
    const res = await request("/me");
    return (await res.json()) as { creatures: CreatureBody[] };
  }

  async function addCreature(overrides: Partial<CreatureRecord> = {}) {
    if (!repository.profiles.has(USER)) {
      await repository.createProfileIfMissing(USER, "Ada");
    }
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId: "bognewt",
      stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(START).toISOString(),
      ...overrides,
    };
    repository.creatures.push(record);
    return record;
  }

  return {
    repository,
    tend,
    me,
    addCreature,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

const codeOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe("Blighted creature trait and purification (ADR-0108)", () => {
  it("exposes blighted, cleansed and blightCareDays on every creature in /me", async () => {
    const ctx = setup();
    const plain = await ctx.addCreature();
    const blighted = await ctx.addCreature({
      blighted: true,
      cleansed: false,
      blightCareDays: 2,
    });
    const body = await ctx.me();
    expect(body.creatures.find((c) => c.id === plain.id)).toMatchObject({
      blighted: false,
      cleansed: false,
      blightCareDays: 0,
    });
    expect(body.creatures.find((c) => c.id === blighted.id)).toMatchObject({
      blighted: true,
      cleansed: false,
      blightCareDays: 2,
    });
  });

  it("tends a healthy Blighted creature once per UTC day and cleanses it on the seventh day", async () => {
    const ctx = setup();
    const creature = await ctx.addCreature({
      blighted: true,
      cleansed: false,
      blightCareDays: 0,
    });

    const first = await ctx.tend(creature.id);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { creature: CreatureBody };
    expect(firstBody.creature).toMatchObject({
      status: "home",
      blighted: true,
      cleansed: false,
      blightCareDays: 1,
    });

    // Same UTC day: refused with Retry-After until 00:00 UTC.
    ctx.setNow(START + HOUR);
    const sameDay = await ctx.tend(creature.id);
    expect(sameDay.status).toBe(409);
    expect(await codeOf(sameDay)).toBe("tend_cooldown");
    expect(sameDay.headers.get("Retry-After")).toBe(String(11 * 3600));

    for (let day = 1; day <= 6; day++) {
      ctx.setNow(START + day * DAY);
      const res = await ctx.tend(creature.id);
      expect(res.status, `day ${day + 1}`).toBe(200);
      const body = (await res.json()) as { creature: CreatureBody };
      expect(body.creature.blightCareDays, `day ${day + 1}`).toBe(day + 1);
      expect(body.creature.cleansed, `day ${day + 1}`).toBe(day === 6);
      expect(body.creature.blighted, `day ${day + 1}`).toBe(day !== 6);
    }

    const after = await ctx.me();
    expect(after.creatures.find((c) => c.id === creature.id)).toMatchObject({
      blighted: false,
      cleansed: true,
      blightCareDays: 7,
    });

    // Cleansed: a healthy creature cannot be tended any more.
    ctx.setNow(START + 7 * DAY);
    const done = await ctx.tend(creature.id);
    expect(done.status).toBe(409);
    expect(await codeOf(done)).toBe("not_ko");
  });

  it("counts a KO tend on a Blighted creature as one care day and keeps the KO rules", async () => {
    const ctx = setup();
    const creature = await ctx.addCreature({
      blighted: true,
      cleansed: false,
      blightCareDays: 0,
      status: "ko",
      koUntil: new Date(START + 8 * HOUR).toISOString(),
    });

    const first = await ctx.tend(creature.id);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { creature: CreatureBody; tendsLeft: number };
    expect(firstBody.tendsLeft).toBe(3);
    expect(firstBody.creature).toMatchObject({
      status: "ko",
      koTends: 1,
      blighted: true,
      cleansed: false,
      blightCareDays: 1,
    });
    expect(Date.parse(firstBody.creature.koUntil as string)).toBe(START + 7.5 * HOUR);

    // A second KO tend the same UTC day cuts the KO again but adds no care day.
    ctx.setNow(START + HOUR);
    const second = await ctx.tend(creature.id);
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { creature: CreatureBody };
    expect(secondBody.creature).toMatchObject({ koTends: 2, blightCareDays: 1 });
    expect(Date.parse(secondBody.creature.koUntil as string)).toBe(START + 7 * HOUR);

    // After the KO has run out, the still-Blighted creature can be tended for care.
    ctx.setNow(START + DAY);
    const care = await ctx.tend(creature.id);
    expect(care.status).toBe(200);
    const careBody = (await care.json()) as { creature: CreatureBody };
    expect(careBody.creature).toMatchObject({
      status: "home",
      blighted: true,
      cleansed: false,
      blightCareDays: 2,
    });
  });

  it("refuses healthy non-Blighted and already-Cleansed creatures", async () => {
    const ctx = setup();
    const plain = await ctx.addCreature();
    const plainRes = await ctx.tend(plain.id);
    expect(plainRes.status).toBe(409);
    expect(await codeOf(plainRes)).toBe("not_ko");

    const cleansed = await ctx.addCreature({
      blighted: false,
      cleansed: true,
      blightCareDays: 7,
    });
    const cleansedRes = await ctx.tend(cleansed.id);
    expect(cleansedRes.status).toBe(409);
    expect(await codeOf(cleansedRes)).toBe("not_ko");
  });
});
