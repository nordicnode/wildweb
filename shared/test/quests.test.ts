import { describe, expect, it } from "vitest";
import questsJson from "../../data/quests.json";
import {
  advanceStreak,
  BIOMES,
  DAY_MS,
  dailyResetAt,
  generateQuests,
  isQuestComplete,
  mergeCounters,
  parseQuestPool,
  QUEST,
  QUEST_POOL,
  QUEST_WEATHERS,
  questDay,
  questProgress,
  questTags,
  questWeek,
  streakView,
  TYPE_CHART,
  TYPE_IDS,
  WORLD_BIOMES,
  weeklyResetAt,
  weekStartDay,
  XP_AWARDS,
} from "../src/index";

const SEED = "0123456789abcdef0123456789abcdef";
const PLAYER = "11111111-1111-4111-8111-111111111111";

function firstQuest<T>(items: readonly T[]): T {
  const item = items[0];
  if (!item) throw new Error("the test pool is not empty");
  return item;
}

function seedFor(i: number): string {
  return (i * 2654435761).toString(16).padStart(32, "0").slice(-32);
}

function clone(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(questsJson)) as Record<string, unknown>;
}

describe("quest templates (data/quests.json)", () => {
  it("has 40+ valid templates across daily and weekly pools", () => {
    expect(QUEST_POOL.daily.length + QUEST_POOL.weekly.length).toBeGreaterThanOrEqual(40);
    expect(QUEST_POOL.daily.length).toBeGreaterThanOrEqual(25);
    expect(QUEST_POOL.weekly.length).toBeGreaterThanOrEqual(12);
  });

  it("covers every kind of goal the design asks for", () => {
    const metrics = [...QUEST_POOL.daily, ...QUEST_POOL.weekly].map((t) => t.metric);
    for (const needle of [
      "catch.biome.",
      "scout.biome.",
      "catch.type.",
      "catch.phase.night",
      "catch.weather.",
      "cleanse",
      "guard",
      "hold.hours",
      "tend",
      "spot.rare",
      "dex.new",
    ]) {
      expect(
        metrics.some((m) => m.startsWith(needle)),
        needle,
      ).toBe(true);
    }
  });

  it("has no device-trust quests and never reads visit.* browsing counters", () => {
    for (const t of [...QUEST_POOL.daily, ...QUEST_POOL.weekly]) {
      expect(t.trust).toBe("server");
      expect(t.metric.startsWith("visit.")).toBe(false);
    }
  });

  it("pays XP within the period range and never above the per-award clamp", () => {
    for (const t of QUEST_POOL.daily) {
      expect(t.reward.xp).toBeGreaterThanOrEqual(30);
      expect(t.reward.xp).toBeLessThanOrEqual(60);
    }
    for (const t of QUEST_POOL.weekly) {
      expect(t.reward.xp).toBeGreaterThanOrEqual(120);
      expect(t.reward.xp).toBeLessThanOrEqual(150);
    }
    const xps = [...QUEST_POOL.daily, ...QUEST_POOL.weekly].map((t) => t.reward.xp);
    expect(QUEST.streakBonus.xp).toBe(150);
    expect(Math.max(...xps, QUEST.streakBonus.xp)).toBeLessThanOrEqual(XP_AWARDS.maxXp);
    expect(XP_AWARDS.maxXp).toBe(200);
  });

  it("pays an egg on every weekly quest, so a weekly always ends with a new partner", () => {
    for (const t of QUEST_POOL.weekly) {
      expect(t.reward.egg, t.id).toBe(true);
    }
    for (const t of [...QUEST_POOL.daily, ...QUEST_POOL.event]) {
      expect(t.reward.egg, t.id).toBe(false);
    }
  });

  it("pays training points on weekly quests only (ADR-0141)", () => {
    for (const t of QUEST_POOL.weekly) {
      expect(t.reward.tp).toBe(QUEST.weeklyTp);
    }
    for (const t of [...QUEST_POOL.daily, ...QUEST_POOL.event]) {
      expect(t.reward.tp).toBe(0);
    }
    // A reward over the period's TP cap is refused.
    const greedyTp = clone();
    firstQuest(greedyTp.daily as Array<{ reward: Record<string, number> }>).reward.tp = 2;
    expect(() => parseQuestPool(greedyTp)).toThrow(/cap/);
    const badTp = clone();
    firstQuest(badTp.weekly as Array<{ reward: Record<string, unknown> }>).reward.tp = 1.5;
    expect(() => parseQuestPool(badTp)).toThrow(/bad reward/);
  });

  it("rejects bad templates with a clear error", () => {
    const device = clone();
    firstQuest(device.daily as Array<{ trust: string }>).trust = "device";
    expect(() => parseQuestPool(device)).toThrow(/trust must be server/);

    const browsing = clone();
    firstQuest(browsing.daily as Array<{ metric: string }>).metric = "visit.biome.";
    expect(() => parseQuestPool(browsing)).toThrow(/visit/);

    const greedy = clone();
    firstQuest(greedy.daily as Array<{ reward: { shells: number } }>).reward.shells = 500;
    expect(() => parseQuestPool(greedy)).toThrow(/cap/);

    const greedyXp = clone();
    firstQuest(greedyXp.daily as Array<{ reward: { xp: number } }>).reward.xp = 201;
    expect(() => parseQuestPool(greedyXp)).toThrow(/cap/);

    const noXp = clone();
    delete firstQuest(noXp.daily as Array<{ reward: Record<string, unknown> }>).reward.xp;
    expect(() => parseQuestPool(noXp)).toThrow(/bad reward/);

    const dupe = clone();
    const daily = dupe.daily as Array<{ id: string }>;
    const second = daily[1];
    const head = daily[0];
    if (!second || !head) throw new Error("the test pool has three dailies");
    second.id = head.id;
    expect(() => parseQuestPool(dupe)).toThrow(/duplicate/);

    const mismatch = clone();
    const withBiome = (mismatch.daily as Array<{ metric: string; param?: string }>).find(
      (t) => t.param === "biome",
    );
    if (!withBiome) throw new Error("the pool has a biome template");
    withBiome.metric = withBiome.metric.replace("{biome}", "{type}");
    expect(() => parseQuestPool(mismatch)).toThrow(/placeholder/);
  });
});

describe("generateQuests", () => {
  it("is deterministic for (seed, player) and differs across players and days", () => {
    const a = generateQuests({ period: "daily", seed: SEED, playerId: PLAYER, periodIndex: 20000 });
    const b = generateQuests({ period: "daily", seed: SEED, playerId: PLAYER, periodIndex: 20000 });
    expect(a).toEqual(b);
    const sets = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const day = generateQuests({
        period: "daily",
        seed: seedFor(i + 1),
        playerId: PLAYER,
        periodIndex: 20000 + i,
      });
      sets.add(day.map((q) => `${q.templateId}:${q.param}:${q.goal}`).join("|"));
      const other = generateQuests({
        period: "daily",
        seed: seedFor(i + 1),
        playerId: `${PLAYER.slice(0, -1)}2`,
        periodIndex: 20000 + i,
      });
      sets.add(other.map((q) => `${q.templateId}:${q.param}:${q.goal}`).join("|"));
    }
    // 80 sets, nearly all different: the pool is big enough for near-infinite play.
    expect(sets.size).toBeGreaterThan(70);
  });

  it("never repeats a quest family in a set and only draws server quests", () => {
    for (let i = 0; i < 2000; i++) {
      for (const period of ["daily", "weekly"] as const) {
        const quests = generateQuests({
          period,
          seed: seedFor(i + 7),
          playerId: `p${i}`,
          periodIndex: i,
          rerolledSlot: i % 4 === 3 ? null : i % 3,
        });
        expect(quests).toHaveLength(3);
        expect(new Set(quests.map((q) => q.family)).size).toBe(3);
        expect(quests.every((q) => q.trust === "server")).toBe(true);
        expect(quests.map((q) => q.slot)).toEqual([0, 1, 2]);
        for (const q of quests) {
          expect(q.goal).toBeGreaterThanOrEqual(1);
          expect(q.title).not.toMatch(/[{}]/);
          expect(q.hint).not.toMatch(/[{}]/);
          expect(q.metric).not.toMatch(/[{}]/);
        }
      }
    }
  });

  it("reads naturally at a goal of one (#245)", () => {
    const titles = new Map<string, string>();
    for (let i = 0; i < 2000; i++) {
      for (const q of generateQuests({
        period: "daily",
        seed: seedFor(i + 13),
        playerId: `p${i}`,
        periodIndex: i,
      })) {
        expect(q.title, q.templateId).not.toMatch(/\b1 (times|dens|creatures|guards)\b/);
        expect(q.hint, q.templateId).not.toMatch(/\b1 (times|dens|creatures|guards)\b/);
        titles.set(`${q.templateId}:${q.goal}`, q.title);
      }
    }
    expect(titles.get("forage-any:1")).toBe("Forage once");
    expect(titles.get("forage-any:2")).toBe("Forage 2 times");
    expect(titles.get("trade-any:1")).toBe("Visit the Trader once");
    expect(titles.get("trade-any:2")).toBe("Visit the Trader 2 times");
  });

  it("uses most of the pool over time (variety)", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      for (const q of generateQuests({
        period: "daily",
        seed: seedFor(i + 3),
        playerId: PLAYER,
        periodIndex: i,
      })) {
        seen.add(q.templateId);
      }
    }
    expect(seen.size).toBe(QUEST_POOL.daily.length);
  });

  it("fills parameters from real game data", () => {
    for (let i = 0; i < 400; i++) {
      for (const q of generateQuests({
        period: "daily",
        seed: seedFor(i + 11),
        playerId: PLAYER,
        periodIndex: i,
      })) {
        const template = QUEST_POOL.daily.find((t) => t.id === q.templateId);
        if (!template) throw new Error(`${q.templateId} is in the daily pool`);
        if (template.param === "biome") expect(WORLD_BIOMES).toContain(q.param);
        if (template.param === "type") expect(TYPE_IDS).toContain(q.param);
        if (template.param === "weather") expect(QUEST_WEATHERS).toContain(q.param);
        expect(q.reward.xp).toBeGreaterThan(0);
        if (q.reward.egg) {
          expect(Object.values(BIOMES).map((b) => b.nativeSpecies)).toContain(q.reward.eggSpecies);
        } else {
          expect(q.reward.eggSpecies).toBeNull();
        }
      }
    }
  });

  it("rerolls one slot into a new family, keeping the other two", () => {
    for (let i = 0; i < 300; i++) {
      const input = {
        period: "daily" as const,
        seed: seedFor(i + 5),
        playerId: PLAYER,
        periodIndex: i,
      };
      const before = generateQuests(input);
      const slot = i % 3;
      const after = generateQuests({ ...input, rerolledSlot: slot });
      for (const s of [0, 1, 2]) {
        if (s === slot) {
          const rerolled = after[s];
          const original = before[s];
          if (!rerolled || !original) throw new Error("three daily slots");
          expect(rerolled.templateId).not.toBe(original.templateId);
          expect(rerolled.family).not.toBe(original.family);
          expect(rerolled.rerolled).toBe(true);
          expect(rerolled.id).toBe(original.id);
        } else {
          expect(after[s]).toEqual(before[s]);
        }
      }
      expect(generateQuests({ ...input, rerolledSlot: slot })).toEqual(after);
    }
  });

  it("ignores rerolls on weekly sets", () => {
    const input = { period: "weekly" as const, seed: SEED, playerId: PLAYER, periodIndex: 2900 };
    expect(generateQuests({ ...input, rerolledSlot: 1 })).toEqual(generateQuests(input));
  });
});

// Catch quests read abundance (cohesion 5.5, ADR-0598): a biome whose common
// creature is Scarce is never the target while another biome will do, and a
// biome whose common creature is Abundant is where catch quests point.
describe("generateQuests with abundance", () => {
  const reefPlentiful = {
    swamp: { bognewt: 200 },
    reef: { "reef-puffer": 1800 },
  };
  const swampPlentiful = {
    swamp: { bognewt: 1800 },
    reef: { "reef-puffer": 200 },
  };

  function catchParams(
    templateId: string,
    abundance: Record<string, Record<string, number>>,
    seeds = 600,
  ): string[] {
    const params: string[] = [];
    for (let i = 0; i < seeds; i++) {
      for (const q of generateQuests({
        period: "daily",
        seed: seedFor(i + 21),
        playerId: PLAYER,
        periodIndex: i,
        abundance,
      })) {
        if (q.templateId === templateId && q.param !== null) {
          params.push(q.param);
        }
      }
    }
    return params;
  }

  it("points catch-biome quests at the Abundant biome, and swaps with the pulse", () => {
    const reef = catchParams("catch-biome", reefPlentiful);
    expect(reef.length).toBeGreaterThan(10);
    expect(new Set(reef)).toEqual(new Set(["reef"]));
    const swamp = catchParams("catch-biome", swampPlentiful);
    expect(swamp.length).toBeGreaterThan(10);
    expect(new Set(swamp)).toEqual(new Set(["swamp"]));
  });

  it("steers catch-type and catch-weather quests to the Abundant biome too", () => {
    const types = catchParams("catch-type", reefPlentiful);
    expect(types.length).toBeGreaterThan(10);
    for (const type of types) {
      expect(TYPE_CHART.types[type as keyof typeof TYPE_CHART.types].biome).toBe("reef");
    }
    const weathers = catchParams("catch-weather", reefPlentiful);
    expect(weathers.length).toBeGreaterThan(10);
    for (const weather of weathers) {
      expect(weather.startsWith("reef.")).toBe(true);
    }
  });

  it("never points a catch quest at a Scarce biome when none is Abundant", () => {
    const params = catchParams("catch-biome", { swamp: { bognewt: 200 } });
    expect(params.length).toBeGreaterThan(10);
    expect(params).not.toContain("swamp");
    expect(new Set(params).size).toBeGreaterThan(1);
  });

  it("still fills catch quests when every biome is Scarce", () => {
    const allScarce = Object.fromEntries(
      Object.values(BIOMES).map((b) => [b.id, { [b.nativeSpecies]: 200 }]),
    );
    const params = catchParams("catch-biome", allScarce);
    expect(params.length).toBeGreaterThan(10);
    expect(new Set(params).size).toBeGreaterThan(1);
  });

  it("leaves the set unchanged when abundance is neutral or absent", () => {
    for (let i = 0; i < 200; i++) {
      const input = {
        period: "daily" as const,
        seed: seedFor(i + 31),
        playerId: PLAYER,
        periodIndex: i,
      };
      expect(generateQuests({ ...input, abundance: {} })).toEqual(generateQuests(input));
    }
  });

  it("does not steer non-catch biome quests", () => {
    const seen = new Set<string>();
    for (const templateId of ["scout-biome", "guard-biome", "forage-biome", "cleanse-biome"]) {
      for (const param of catchParams(templateId, reefPlentiful)) {
        seen.add(param);
      }
    }
    expect(seen.has("swamp")).toBe(true);
  });
});

describe("progress and tags", () => {
  const nightCatch = {
    kind: "catch" as const,
    caught: true,
    biome: "caverns" as const,
    wilds: false,
    phase: "dusk" as const,
    weather: "echo",
    types: ["crystal", "mind"] as const,
    rarity: "rare" as const,
    shiny: false,
    blighted: true,
  };

  it("tags a catch with everything a quest may ask about", () => {
    expect(questTags(nightCatch)).toEqual(
      expect.arrayContaining([
        "spot.rare",
        "catch",
        "catch.biome.caverns",
        "catch.phase.dusk",
        "catch.phase.twilight",
        "catch.curated",
        "catch.weather.caverns.echo",
        "catch.type.crystal",
        "catch.type.mind",
        "catch.rarity.rare",
        "catch.uncommon",
        "catch.rare",
        "catch.blighted",
      ]),
    );
    expect(questTags({ ...nightCatch, caught: false })).toEqual(["spot.rare"]);
    expect(questTags({ kind: "scout", biome: "reef", wilds: true })).toEqual([
      "scout",
      "scout.biome.reef",
      "scout.wilds",
    ]);
    expect(questTags({ kind: "cleanse", biome: "swamp", heart: true })).toEqual([
      "cleanse",
      "cleanse.biome.swamp",
      "cleanse.heart",
    ]);
    expect(questTags({ kind: "tend" })).toEqual(["tend"]);
    for (const tag of questTags(nightCatch)) expect(tag).toMatch(/^[a-z0-9._-]+$/);
  });

  it("counts, counts distinct tags and reads gauges, capped at the goal", () => {
    const counters = mergeCounters([
      { catch: 2, "scout.biome.reef": 1, "scout.biome.swamp": 3, "hold.hours": 5 },
      { catch: 1, "scout.biome.reef": 2, "scout.biome.jungle": 0 },
    ]);
    expect(questProgress({ metric: "catch", mode: "count", goal: 10 }, counters)).toBe(3);
    expect(questProgress({ metric: "catch", mode: "count", goal: 2 }, counters)).toBe(2);
    expect(questProgress({ metric: "scout.biome.", mode: "distinct", goal: 6 }, counters)).toBe(2);
    expect(questProgress({ metric: "hold.hours", mode: "gauge", goal: 8 }, counters)).toBe(5);
    expect(isQuestComplete({ metric: "missing", mode: "count", goal: 1 }, counters)).toBe(false);
  });
});

describe("days, weeks and streaks", () => {
  it("aligns days with the pulse day and weeks with Monday 00:00 UTC", () => {
    const now = Date.UTC(2027, 0, 6, 15, 30); // a Wednesday
    expect(questDay(now)).toBe(Math.floor(now / DAY_MS));
    expect(dailyResetAt(now)).toBe(Date.UTC(2027, 0, 7));
    expect(weeklyResetAt(now)).toBe(Date.UTC(2027, 0, 11));
    expect(new Date(weekStartDay(questWeek(questDay(now))) * DAY_MS).getUTCDay()).toBe(1);
    expect(questWeek(questDay(Date.UTC(2027, 0, 10, 23)))).toBe(questWeek(questDay(now)));
    expect(questWeek(questDay(Date.UTC(2027, 0, 11)))).toBe(questWeek(questDay(now)) + 1);
  });

  it("counts consecutive full days and pays a bonus every 7th", () => {
    let streak = null as ReturnType<typeof advanceStreak> | null;
    const bonuses: number[] = [];
    for (let day = 100; day < 115; day++) {
      streak = advanceStreak(streak, day);
      if (streak.bonus) bonuses.push(streak.current);
    }
    expect(bonuses).toEqual([7, 14]);
    expect(advanceStreak(streak, 114)).toMatchObject({ current: 15, bonus: false });
    const broken = advanceStreak(streak, 117);
    expect(broken).toMatchObject({ current: 1, best: 15, lastDay: 117 });
  });

  it("shows a broken streak as 0 and counts down to the bonus", () => {
    const s = { current: 5, best: 9, lastDay: 200 };
    expect(streakView(s, 200)).toEqual({ current: 5, best: 9, doneToday: true, toBonus: 2 });
    expect(streakView(s, 201)).toEqual({ current: 5, best: 9, doneToday: false, toBonus: 2 });
    expect(streakView(s, 202)).toEqual({ current: 0, best: 9, doneToday: false, toBonus: 7 });
    expect(streakView(null, 5)).toEqual({ current: 0, best: 0, doneToday: false, toBonus: 7 });
  });
});

describe("quests 2.0 (ADR-0255): new families, tags, materials and event quests", () => {
  it("tags forage, trade and breed actions so the new families can count them", () => {
    expect(questTags({ kind: "forage", material: "peat", biome: "swamp" })).toEqual([
      "forage",
      "forage.material.peat",
      "forage.biome.swamp",
    ]);
    expect(questTags({ kind: "trade", tradeKind: "item" })).toEqual(["trade", "trade.item"]);
    expect(questTags({ kind: "breed" })).toEqual(["breed"]);
  });

  it("pays a biome's own forage material on a biome forage quest", () => {
    const template = QUEST_POOL.daily.find((t) => t.id === "forage-biome");
    expect(template?.reward.material).toEqual({ id: "biome", count: 1 });
    let found = 0;
    for (let i = 0; i < 200 && found === 0; i++) {
      const quests = generateQuests({
        period: "daily",
        seed: seedFor(i),
        playerId: PLAYER,
        periodIndex: 20_820,
      });
      const quest = quests.find((q) => q.templateId === "forage-biome");
      if (quest) {
        found += 1;
        const [first] = quest.metric.split(".").slice(-1);
        expect(quest.param).not.toBeNull();
        expect(quest.reward.material?.id).toBeTruthy();
        expect(quest.reward.material?.count).toBe(1);
        expect(quest.metric).toBe(`forage.biome.${quest.param}`);
        expect(String(first).length).toBeGreaterThan(0);
      }
    }
    expect(found).toBe(1);
  });

  it("rejects a material reward for an unknown material or an unreasonable count", () => {
    const badMaterial = clone();
    const daily = badMaterial.daily as Array<Record<string, unknown>>;
    (daily[0]?.reward as Record<string, unknown>).material = { id: "unobtainium", count: 1 };
    expect(() => parseQuestPool(badMaterial)).toThrow(/reward.material/);
    const badCount = clone();
    const daily2 = badCount.daily as Array<Record<string, unknown>>;
    (daily2[0]?.reward as Record<string, unknown>).material = { id: "peat", count: 99 };
    expect(() => parseQuestPool(badCount)).toThrow(/reward.material/);
  });

  it("offers event quests only while their real-world event condition is active", () => {
    const templates = QUEST_POOL.event.map((t) => `${t.id}:${t.event}`);
    expect(templates).toContain("event-aurora-catch:aurora");
    expect(templates).toContain("event-eclipse-catch:eclipse");
    let withoutEvent = 0;
    let withEvent = 0;
    for (let i = 0; i < 400; i++) {
      const plain = generateQuests({
        period: "daily",
        seed: seedFor(i),
        playerId: PLAYER,
        periodIndex: 20_820,
      });
      if (plain.some((q) => q.templateId.startsWith("event-"))) {
        withoutEvent += 1;
      }
      const active = generateQuests({
        period: "daily",
        seed: seedFor(i),
        playerId: PLAYER,
        periodIndex: 20_820,
        activeEvents: ["aurora", "eclipse"],
      });
      if (
        active.some(
          (q) => q.templateId === "event-aurora-catch" || q.templateId === "event-eclipse-catch",
        )
      ) {
        withEvent += 1;
      }
    }
    expect(withoutEvent).toBe(0);
    expect(withEvent).toBeGreaterThan(0);
  });
});

describe("scroll quest rewards (ADR-0705)", () => {
  it("weekly w-win, w-rare and w-dex pay a partner-type scroll; others pay none", () => {
    for (const id of ["w-win", "w-rare", "w-dex"]) {
      const t = QUEST_POOL.weekly.find((x) => x.id === id);
      expect(t?.reward.scroll, id).toBe("type");
    }
    for (const t of [...QUEST_POOL.daily, ...QUEST_POOL.weekly, ...QUEST_POOL.event]) {
      if (!["w-win", "w-rare", "w-dex"].includes(t.id)) {
        expect(t.reward.scroll ?? null, t.id).toBeNull();
      }
    }
  });

  it("parseTemplate rejects a scroll reward that is not type/any", () => {
    const bad = clone();
    const weekly = bad.weekly as Array<Record<string, unknown>>;
    (weekly[0] as { reward: Record<string, unknown> }).reward.scroll = "scroll-zap";
    expect(() => parseQuestPool(bad)).toThrow(/scroll/);
  });
});
