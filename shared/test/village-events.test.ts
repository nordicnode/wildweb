import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BIOMES } from "../src/constants";
import { TRADER } from "../src/trader";
import type { BiomeId } from "../src/types";
import { villageFor, villageSeed } from "../src/village";
import {
  eventWeekday,
  marketDayRoll,
  parsePulseFestivals,
  patronsDayRoll,
  VILLAGE_EVENT_KINDS,
  VILLAGE_EVENTS,
  type VillageEventInput,
  villageEventAt,
  villageEventCatchFactor,
  villageEventCrowd,
  villageEventForageRolls,
  villageEventForPulse,
  villageEventLine,
  villageEventName,
  villageEventRequestRewardBp,
  villageEventTraderDiscountBp,
  villageSizeForDenKey,
} from "../src/village-events";
import { parsePulse, type WorldPulse } from "../src/world/pulse";
import { WORLD_BIOMES } from "../src/worldmap";

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];
const DAY_SEED = "0123456789abcdef0123456789abcdef";
const SEASON = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

function keyAt(index: number): string {
  return `wilds:${index.toString(16).padStart(64, "0")}`;
}

function baseInput(overrides: Partial<VillageEventInput> = {}): VillageEventInput {
  return {
    seed: villageSeed(keyAt(1)),
    biome: "swamp",
    patron: villageFor(keyAt(1), "swamp").patron,
    size: "village",
    day: 20_000,
    daySeed: DAY_SEED,
    season: SEASON,
    festivals: [],
    ...overrides,
  };
}

function pulseAt(day: number, daySeed = DAY_SEED, festivals?: BiomeId[]): WorldPulse {
  const seed = daySeed;
  return {
    hour: day * 24 + 12,
    seed,
    state: {
      v: 1,
      weather: { block: 0, seed, prev: seed },
      day: { index: day, seed },
      activity: { attempts: 0, catches: 0 },
      ...(festivals ? { festivals } : {}),
    },
  };
}

describe("village event calendar (ADR-0543)", () => {
  it("is deterministic from the same inputs and returns at most one kind", () => {
    const input = baseInput();
    const a = villageEventAt(input);
    const b = villageEventAt(input);
    expect(b).toEqual(a);
    if (a) {
      expect(VILLAGE_EVENT_KINDS).toContain(a.kind);
      expect(a.day).toBe(input.day);
      expect(a.patron).toBe(input.patron);
    }
    // Every input across a week of days still yields at most one event kind.
    for (let day = 20_000; day < 20_007; day++) {
      const event = villageEventAt({ ...input, day });
      if (event) {
        expect(VILLAGE_EVENT_KINDS).toContain(event.kind);
      }
    }
  });

  it("puts about one village in seven on a market day for a 10k-key sample", () => {
    let market = 0;
    const sample = 10_000;
    for (let i = 0; i < sample; i++) {
      const seed = villageSeed(keyAt(i));
      if (marketDayRoll(DAY_SEED, SEASON, seed) === 0) {
        market += 1;
      }
    }
    const share = market / sample;
    expect(share).toBeGreaterThan(1 / 7 - 0.015);
    expect(share).toBeLessThan(1 / 7 + 0.015);
  });

  it("gives every village exactly one patron's day a week, on a UTC weekday", () => {
    // 2027-01-04 was a Monday: UTC weekday 0 with Monday first.
    const monday = Date.UTC(2027, 0, 4) / DAY_MS;
    expect(eventWeekday(monday)).toBe(0);
    expect(eventWeekday(monday + 6)).toBe(6);
    for (let i = 0; i < 20; i++) {
      const seed = villageSeed(keyAt(i));
      const roll = patronsDayRoll(seed);
      expect(roll).toBeGreaterThanOrEqual(0);
      expect(roll).toBeLessThan(7);
      let patronDays = 0;
      for (let offset = 0; offset < 7; offset++) {
        const day = monday + offset;
        const event = villageEventAt(baseInput({ seed, day }));
        if (event?.kind === "patrons-day") {
          patronDays += 1;
          expect(eventWeekday(day)).toBe(roll);
        }
      }
      expect(patronDays).toBe(1);
    }
  });

  it("keeps an event inside its UTC day and moves on at the day boundary", () => {
    // 23:59:59 UTC on the 8th and 00:00:00 UTC on the 9th are different days.
    const before = Date.UTC(2027, 0, 8, 23, 59, 59);
    const after = Date.UTC(2027, 0, 9, 0, 0, 0);
    const dayBefore = Math.floor(before / DAY_MS);
    const dayAfter = Math.floor(after / DAY_MS);
    expect(dayAfter).toBe(dayBefore + 1);
    // A seed whose patron's day is the 8th: the event is on both days' pulses
    // only if the village's weekday matches; otherwise the day index is still
    // the pulse's UTC day (never a local-time reading).
    const key = keyAt(3);
    const seed = villageSeed(key);
    const roll = patronsDayRoll(seed);
    const target = dayBefore + ((roll - eventWeekday(dayBefore) + 7) % 7);
    const onTarget = villageEventForPulse(pulseAt(target), {
      denKey: key,
      biome: "swamp",
      size: "village",
      season: SEASON,
    });
    expect(onTarget?.kind).toBe("patrons-day");
    expect(onTarget?.day).toBe(target);
    const nextDay = villageEventForPulse(pulseAt(target + 1), {
      denKey: key,
      biome: "swamp",
      size: "village",
      season: SEASON,
    });
    expect(nextDay?.kind).not.toBe("patrons-day");
  });

  it("holds a festival only in a festival region and only for a village or bigger", () => {
    const input = baseInput({ biome: "reef", festivals: ["reef"] });
    expect(villageEventAt(input)?.kind).toBe("festival");
    expect(villageEventAt({ ...input, size: "hamlet" })?.kind).not.toBe("festival");
    expect(villageEventAt({ ...input, biome: "swamp" })?.kind).not.toBe("festival");
    expect(villageEventAt({ ...input, festivals: [] })?.kind).not.toBe("festival");
    expect(villageSizeForDenKey(`wilds:${"a".repeat(64)}`)).toBe("hamlet");
    expect(villageSizeForDenKey("github.com")).toBe("village");
  });

  it("prefers a festival to patron's day, and patron's day to market day", () => {
    const key = keyAt(5);
    const seed = villageSeed(key);
    const monday = Date.UTC(2027, 0, 4) / DAY_MS;
    const patronDay = monday + ((patronsDayRoll(seed) - eventWeekday(monday) + 7) % 7);
    const base = baseInput({ seed, day: patronDay, biome: "swamp" });
    expect(villageEventAt(base)?.kind).toBe("patrons-day");
    expect(villageEventAt({ ...base, festivals: ["swamp"] })?.kind).toBe("festival");
    // A day that is both market day and patron's day yields patron's day.
    let marketPatronDay: number | null = null;
    for (let day = patronDay; day < patronDay + 700; day++) {
      if (
        eventWeekday(day) === patronsDayRoll(seed) &&
        marketDayRoll(DAY_SEED, SEASON, seed) === 0
      ) {
        marketPatronDay = day;
        break;
      }
    }
    const both = marketPatronDay ?? patronDay;
    expect(villageEventAt({ ...base, day: both })?.kind).toBe("patrons-day");
  });

  it("derives the pulse event from the same village identity as the device", () => {
    const key = keyAt(7);
    const village = villageFor(key, "highlands");
    const pulse = pulseAt(20_123);
    const event = villageEventForPulse(pulse, {
      denKey: key,
      biome: "highlands",
      size: "village",
      season: SEASON,
    });
    const direct = villageEventAt({
      seed: villageSeed(key),
      biome: "highlands",
      patron: village.patron,
      size: "village",
      day: 20_123,
      daySeed: DAY_SEED,
      season: SEASON,
      festivals: [],
    });
    expect(event).toEqual(direct);
    expect(
      villageEventForPulse(null, {
        denKey: key,
        biome: "highlands",
        size: "village",
        season: SEASON,
      }),
    ).toBeNull();
  });

  it("carries the festival regions through the pulse parse, dropping junk", () => {
    expect(parsePulseFestivals(["reef", "swamp"])).toEqual(["reef", "swamp"]);
    expect(parsePulseFestivals([])).toBeNull();
    expect(parsePulseFestivals(["reef", "reef"])).toBeNull();
    expect(parsePulseFestivals(["nowhere"])).toBeNull();
    expect(parsePulseFestivals(["reef", "swamp", "bazaar", "jungle"])).toBeNull();
    expect(parsePulseFestivals("reef")).toBeNull();
    const pulse = pulseAt(20_000, DAY_SEED, ["reef", "bazaar"]);
    const parsed = parsePulse(pulse);
    expect(parsed?.state.festivals).toEqual(["reef", "bazaar"]);
    const noFestivals = parsePulse({ ...pulse, state: { ...pulse.state, festivals: ["x"] } });
    expect(noFestivals?.state.festivals).toBeUndefined();
  });
});

describe("village event effects (ADR-0544)", () => {
  const marketEvent = { kind: "market-day" as const, day: 1, patron: "bognewt" as const };
  const patronEvent = { kind: "patrons-day" as const, day: 1, patron: "bognewt" as const };
  const festivalEvent = { kind: "festival" as const, day: 1, patron: "bognewt" as const };

  it("market day gives the Trader's 10% off and pays requests 50% more", () => {
    expect(villageEventTraderDiscountBp(marketEvent)).toBe(1000);
    expect(VILLAGE_EVENTS.marketDiscountBp).toBe(TRADER.bazaarDiscountBp);
    expect(villageEventTraderDiscountBp(patronEvent)).toBe(0);
    expect(villageEventTraderDiscountBp(null)).toBe(0);
    expect(villageEventRequestRewardBp(marketEvent)).toBe(15_000);
    expect(villageEventRequestRewardBp(patronEvent)).toBe(10_000);
    expect(villageEventRequestRewardBp(null)).toBe(10_000);
  });

  it("patron's day lifts the patron's catch chance to 1.2x only", () => {
    expect(villageEventCatchFactor(patronEvent, "bognewt")).toBe(1.2);
    expect(villageEventCatchFactor(patronEvent, "glowmoth")).toBe(1);
    expect(villageEventCatchFactor(marketEvent, "bognewt")).toBe(1);
    expect(villageEventCatchFactor(null, "bognewt")).toBe(1);
  });

  it("a festival adds one forage roll", () => {
    expect(villageEventForageRolls(festivalEvent)).toBe(2);
    expect(villageEventForageRolls(marketEvent)).toBe(1);
    expect(villageEventForageRolls(null)).toBe(1);
  });

  it("crowds the square and market per event kind (ADR-0730)", () => {
    expect(villageEventCrowd(festivalEvent)).toEqual({ square: 4, market: 2 });
    expect(villageEventCrowd(marketEvent)).toEqual({ square: 1, market: 2 });
    expect(villageEventCrowd(patronEvent)).toEqual({ square: 2, market: 1 });
    expect(villageEventCrowd(null)).toEqual({ square: 1, market: 1 });
    expect(villageEventCrowd(undefined)).toEqual({ square: 1, market: 1 });
  });

  it("names and describes each event in plain words, with no internals", () => {
    const names = { village: "Thistlewick", patron: "Bognewt" };
    for (const kind of VILLAGE_EVENT_KINDS) {
      const event = { kind, day: 1, patron: "bognewt" as const };
      expect(villageEventName(kind).length).toBeGreaterThan(3);
      const line = villageEventLine(event, names);
      expect(line).toContain("Thistlewick");
      expect(line).not.toMatch(/seed|hash|key|bucket|https?:|\d{4}-\d{2}-\d{2}/i);
    }
  });

  it("reads no storage, network or domain from the shared module", () => {
    const source = readFileSync(new URL("../src/village-events.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/fetch\(|chrome\.storage|localStorage|https?:\/\//);
    expect(source).not.toMatch(/\.[a-z]{2,}\//);
    expect(WORLD_BIOMES.every((biome) => BIOME_IDS.includes(biome))).toBe(true);
  });
});
