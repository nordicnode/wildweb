import { describe, expect, it } from "vitest";
import questsJson from "../../data/quests.json";
import {
  ALL_QUEST_SYSTEMS,
  EMPTY_TRAIL_RECORD,
  FIRST_TRAIL_STEPS,
  FUNNEL_STEPS,
  firstTrailStepBit,
  formatFunnelReport,
  generateQuests,
  inStarterWindow,
  limitedPool,
  mergeTrailRecord,
  metricSystems,
  parseQuestPool,
  parseTrailUpdate,
  QUEST_POOL,
  QUEST_SYSTEM_BITS,
  type Quest,
  questSystemNames,
  questTemplate,
  questUnlocks,
  STARTER_QUEST_SYSTEMS,
  TRAIL_DONE_MAX,
  TRAIL_STEPS_MAX,
  type TrailRecord,
  trailBit,
} from "../src/index";

// Onboarding v2 O4 (ADR-0128): the account's trail record, day-one quest
// unlocks and the funnel report.

const DAY_MS = 86_400_000;
const DAY = 20_820; // 2027-01-03, a quest day
const NOW = "2027-01-03T12:00:00.000Z";
const hatchedOn = (day: number, hour = 10) =>
  new Date(day * DAY_MS + hour * 3_600_000).toISOString();

function seedFor(i: number): string {
  return (i * 2654435761).toString(16).padStart(32, "0").slice(-32);
}

const record = (patch: Partial<TrailRecord> = {}): TrailRecord => ({
  ...EMPTY_TRAIL_RECORD,
  ...patch,
});

/**
 * Quest sets for fixed seeds, players and options (as templateId|goal|param), so
 * the day-one unlock gating can prove it never changes what a set contains.
 * Regenerated with the Quests 2.0 templates (ADR-0256); main's pre-2.0 golden is
 * in the PR history.
 */
const MAIN_SETS: Record<string, string[]> = {
  "1:daily:null": ["cleanse-any|2|null", "catch-blighted|1|null", "dex-new|1|null"],
  "1:daily:1": ["cleanse-any|2|null", "forage-any|2|null", "dex-new|1|null"],
  "1:weekly:null": ["w-breed|1|null", "w-catch-types|5|null", "w-trade|2|null"],
  "2:daily:null": ["catch-any|2|null", "battle-win|1|null", "catch-landmark|2|null"],
  "2:daily:1": ["catch-any|2|null", "cleanse-heart|3|null", "catch-landmark|2|null"],
  "2:weekly:null": ["w-guard|7|null", "w-win|3|null", "w-cleanse|20|null"],
  "3:daily:null": ["forage-any|2|null", "scout-wilds|1|null", "cleanse-heart|2|null"],
  "3:daily:1": ["forage-any|2|null", "tend|2|null", "cleanse-heart|2|null"],
  "3:weekly:null": ["w-cleanse|19|null", "w-scout|19|null", "w-dex|5|null"],
  "4:daily:null": ["scout-wilds|2|null", "spot-rare|1|null", "cleanse-any|2|null"],
  "4:daily:1": ["scout-wilds|2|null", "catch-wilds|2|null", "cleanse-any|2|null"],
  "4:weekly:null": ["w-catch-biomes|4|null", "w-cleanse|19|null", "w-trade|2|null"],
  "5:daily:null": ["guard-any|2|null", "catch-type|1|mind", "scout-biomes|3|null"],
  "5:daily:1": ["guard-any|2|null", "dex-new|1|null", "scout-biomes|3|null"],
  "5:weekly:null": ["w-catch-biomes|5|null", "w-scout|19|null", "w-tend|5|null"],
  "6:daily:null": ["catch-weather|1|caverns.still", "battle-win|1|null", "scout-biomes|3|null"],
  "6:daily:1": ["catch-weather|1|caverns.still", "dex-new|1|null", "scout-biomes|3|null"],
  "6:weekly:null": ["w-catch-night|5|null", "w-guard|7|null", "w-dex|5|null"],
};

const summary = (quests: readonly Quest[]) =>
  quests.map((q) => `${q.templateId}|${q.goal}|${q.param}`);

describe("trail record", () => {
  it("numbers trails like O2's completedMask: bit n-1 for trail n", () => {
    expect(trailBit(1)).toBe(1);
    expect(trailBit(4)).toBe(8);
    expect(trailBit(9)).toBe(256);
    expect(TRAIL_DONE_MAX).toBe(511);
    expect(() => trailBit(0)).toThrow();
    expect(() => trailBit(10)).toThrow();
  });

  it("gives each First Trail step its own bit, in trail order", () => {
    expect(FIRST_TRAIL_STEPS).toEqual(["catch", "dex", "scout", "guard", "map"]);
    expect(FIRST_TRAIL_STEPS.map(firstTrailStepBit)).toEqual([1, 2, 4, 8, 16]);
    expect(TRAIL_STEPS_MAX).toBe(31);
  });

  it("accepts a well-formed update", () => {
    expect(parseTrailUpdate({ done: 5, steps: 3, skipped: true, showEverything: false })).toEqual({
      ok: true,
      update: { done: 5, steps: 3, skipped: true, showEverything: false },
    });
    expect(parseTrailUpdate({ steps: 0 })).toEqual({ ok: true, update: { steps: 0 } });
  });

  it("refuses out-of-range, fractional, wrong-typed, unknown and empty updates", () => {
    for (const body of [
      { done: 512 },
      { done: -1 },
      { done: 1.5 },
      { done: "3" },
      { steps: 32 },
      { skipped: false },
      { skipped: "yes" },
      { showEverything: 1 },
      { done: 1, url: "example.com" },
      {},
      null,
      [1],
      "done",
    ]) {
      expect(parseTrailUpdate(body).ok, JSON.stringify(body)).toBe(false);
    }
  });

  it("merges by adding bits: an older device or a replay never un-finishes a trail", () => {
    const start = record({ done: 0b101, steps: 0b00011 });
    const merged = mergeTrailRecord(start, { done: 0b010, steps: 0b00100 }, NOW);
    expect(merged.done).toBe(0b111);
    expect(merged.steps).toBe(0b00111);
    // Sending fewer bits (a stale device) keeps what the account has.
    expect(mergeTrailRecord(merged, { done: 0, steps: 0 }, NOW)).toEqual(merged);
  });

  it("sets the skip time once and lets Show everything go both ways", () => {
    const skipped = mergeTrailRecord(record(), { skipped: true }, NOW);
    expect(skipped.skippedAt).toBe(NOW);
    const later = mergeTrailRecord(skipped, { skipped: true }, "2027-01-05T00:00:00.000Z");
    expect(later.skippedAt).toBe(NOW);
    const on = mergeTrailRecord(later, { showEverything: true }, NOW);
    expect(on.showEverything).toBe(true);
    expect(mergeTrailRecord(on, { showEverything: false }, NOW).showEverything).toBe(false);
    expect(mergeTrailRecord(on, { done: 1 }, NOW).showEverything).toBe(true);
  });
});

describe("quest systems", () => {
  it("classifies every template in data/quests.json", () => {
    for (const t of [...QUEST_POOL.daily, ...QUEST_POOL.weekly, ...QUEST_POOL.event]) {
      expect(metricSystems(t.metric), t.id).not.toBeNull();
      expect(t.systems, t.id).toBe(metricSystems(t.metric));
    }
  });

  it("maps counters to the system a player must know to move them", () => {
    const names = (metric: string) => questSystemNames(metricSystems(metric) ?? 0);
    expect(names("catch")).toEqual(["catch"]);
    expect(names("catch.biome.swamp")).toEqual(["catch"]);
    expect(names("spot.rare")).toEqual(["catch"]);
    expect(names("catch.blighted")).toEqual(["catch", "blight"]);
    expect(names("dex.new")).toEqual(["dex"]);
    expect(names("scout.wilds")).toEqual(["scout"]);
    expect(names("guard")).toEqual(["guard"]);
    expect(names("hold.hours")).toEqual(["guard"]);
    expect(names("cleanse.heart")).toEqual(["blight"]);
    expect(names("tend")).toEqual(["tend"]);
    expect(names("win")).toEqual(["challenge"]);
    expect(names("flip")).toEqual(["challenge"]);
    expect(names("forage")).toEqual(["catch"]);
    expect(names("breed")).toEqual(["tend"]);
    expect(names("trade.item")).toEqual(["challenge"]);
    expect(metricSystems("mystery")).toBeNull();
    expect(metricSystems("catcher")).toBeNull();
  });

  it("refuses a template whose counter no system owns", () => {
    const raw = JSON.parse(JSON.stringify(questsJson)) as { daily: Array<Record<string, unknown>> };
    (raw.daily[0] as Record<string, unknown>).metric = "mystery";
    expect(() => parseQuestPool(raw)).toThrow(/metricSystems/);
  });

  it("refuses a pool a brand-new player could not fill (reroll included)", () => {
    const raw = JSON.parse(JSON.stringify(questsJson)) as { daily: Array<Record<string, unknown>> };
    // Leave only two starter families in the daily pool (catch and guard).
    raw.daily = raw.daily.filter((t) => !["scout", "collect", "care"].includes(String(t.family)));
    expect(() => parseQuestPool(raw)).toThrow(/starter quests/);
  });

  it("the starter pool can be done on any site with what the First Trail teaches", () => {
    const daily = limitedPool(QUEST_POOL.daily, STARTER_QUEST_SYSTEMS);
    expect(daily.length).toBeGreaterThanOrEqual(8);
    for (const t of daily) {
      expect(t.param, t.id).toBeUndefined();
      expect(t.systems & ~STARTER_QUEST_SYSTEMS, t.id).toBe(0);
    }
    const ids = daily.map((t) => t.id);
    expect(ids).toContain("catch-any");
    expect(ids).toContain("dex-new");
    expect(ids).toContain("scout-dens");
    expect(ids).toContain("guard-any");
    // Blight, battle, Tend and biome-bound quests wait.
    for (const id of [
      "catch-blighted",
      "cleanse-any",
      "battle-win",
      "tend",
      "catch-biome",
      "scout-biome",
    ]) {
      expect(ids).not.toContain(id);
    }
    expect(limitedPool(QUEST_POOL.daily, ALL_QUEST_SYSTEMS)).toBe(QUEST_POOL.daily);
  });
});

describe("questUnlocks", () => {
  it("limits a player who has not hatched yet to the First Trail systems", () => {
    expect(questUnlocks({ hatchedAt: null, trail: record(), day: DAY })).toEqual({
      systems: STARTER_QUEST_SYSTEMS,
      pin: true,
    });
  });

  it("limits the hatch day and the two days after it, then lifts the limit", () => {
    for (const day of [DAY, DAY + 1, DAY + 2]) {
      expect(questUnlocks({ hatchedAt: hatchedOn(DAY, 23), trail: record(), day })).toEqual({
        systems: STARTER_QUEST_SYSTEMS,
        pin: true,
      });
    }
    expect(questUnlocks({ hatchedAt: hatchedOn(DAY, 23), trail: record(), day: DAY + 3 })).toEqual({
      systems: ALL_QUEST_SYSTEMS,
      pin: false,
    });
    // A long-standing player is never limited, whatever the record says.
    expect(questUnlocks({ hatchedAt: hatchedOn(DAY - 40), trail: record(), day: DAY })).toEqual({
      systems: ALL_QUEST_SYSTEMS,
      pin: false,
    });
    expect(inStarterWindow("not a date", DAY)).toBe(false);
  });

  it("adds what finished trails teach: Rivals brings battles and Tend, the Blight brings cleansing", () => {
    const at = (done: number) =>
      questSystemNames(
        questUnlocks({ hatchedAt: hatchedOn(DAY), trail: record({ done }), day: DAY }).systems,
      );
    expect(at(0)).toEqual(["catch", "dex", "scout", "guard"]);
    expect(at(trailBit(2) | trailBit(3))).toEqual(["catch", "dex", "scout", "guard"]);
    expect(at(trailBit(4))).toEqual(["catch", "dex", "scout", "guard", "tend", "challenge"]);
    expect(at(trailBit(6))).toEqual(["catch", "dex", "scout", "guard", "blight"]);
    expect(at(trailBit(4) | trailBit(6))).toEqual(questSystemNames(ALL_QUEST_SYSTEMS));
  });

  it("unlocks everything (still pinned for the day) after Skip tutorial or with Show everything", () => {
    for (const trail of [record({ skippedAt: NOW }), record({ showEverything: true })]) {
      expect(questUnlocks({ hatchedAt: hatchedOn(DAY), trail, day: DAY })).toEqual({
        systems: ALL_QUEST_SYSTEMS,
        pin: true,
      });
    }
  });
});

describe("generateQuests with unlocks", () => {
  it("generates the same sets whether the pool is limited or fully unlocked", () => {
    for (const [key, expected] of Object.entries(MAIN_SETS)) {
      const [i, period, reroll] = key.split(":") as [string, "daily" | "weekly", string];
      const input = {
        period,
        seed: seedFor(Number(i)),
        playerId: `player-${i}`,
        periodIndex: 20_820,
        rerolledSlot: reroll === "null" ? null : Number(reroll),
        activeEvents: i === "3" ? ["starfall"] : [],
      };
      expect(summary(generateQuests(input)), key).toEqual(expected);
      expect(summary(generateQuests({ ...input, systems: ALL_QUEST_SYSTEMS })), key).toEqual(
        expected,
      );
    }
  });

  it("gives a new player three different starter quests every day, and a reroll that still fits", () => {
    for (let i = 0; i < 300; i++) {
      for (const period of ["daily", "weekly"] as const) {
        const base = {
          period,
          seed: seedFor(i + 1),
          playerId: `player-${i}`,
          periodIndex: DAY,
          systems: STARTER_QUEST_SYSTEMS,
          activeEvents: i % 7 === 0 ? ["starfall", "festival"] : [],
        };
        const sets = [generateQuests(base)];
        if (period === "daily") {
          for (const slot of [0, 1, 2]) {
            sets.push(generateQuests({ ...base, rerolledSlot: slot }));
          }
        }
        for (const set of sets) {
          expect(set).toHaveLength(3);
          expect(new Set(set.map((q) => q.family)).size).toBe(3);
          for (const q of set) {
            const t = questTemplate(q.templateId);
            expect(t?.systems ?? -1, q.templateId).not.toBe(-1);
            expect((t?.systems ?? 0) & ~STARTER_QUEST_SYSTEMS, q.templateId).toBe(0);
            expect(q.param, q.templateId).toBeNull();
          }
        }
      }
    }
  });

  it("brings battle and Tend quests in once Rivals is finished, and never the Blight before its trail", () => {
    const systems = STARTER_QUEST_SYSTEMS | QUEST_SYSTEM_BITS.challenge | QUEST_SYSTEM_BITS.tend;
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) {
      for (const q of generateQuests({
        period: "daily",
        seed: seedFor(i + 7),
        playerId: `p-${i}`,
        periodIndex: DAY,
        systems,
      })) {
        seen.add(q.templateId);
      }
    }
    expect(seen.has("battle-win")).toBe(true);
    expect(seen.has("tend")).toBe(true);
    for (const id of seen) {
      expect(id.startsWith("cleanse"), id).toBe(false);
      expect(id).not.toBe("catch-blighted");
    }
  });
});

describe("formatFunnelReport", () => {
  it("prints each First Trail step with its share of sign-ups and of the step before", () => {
    const rows = [
      { step_no: 1, step: "signed_up", players: 40 },
      { step_no: 2, step: "picked_tribe", players: 38 },
      { step_no: 3, step: "hatched", players: 36 },
      { step_no: 4, step: "first_catch", players: 30 },
      { step_no: 5, step: "opened_dex", players: 27 },
      { step_no: 6, step: "scouted", players: 24 },
      { step_no: 7, step: "guarded", players: 20 },
      { step_no: 8, step: "saw_map", players: 18 },
      { step_no: 9, step: "finished_first_trail", players: 15 },
      { step_no: 10, step: "skipped_tutorial", players: 4 },
    ];
    const text = formatFunnelReport(rows, { from: "2027-01-01", to: "2027-01-08" });
    expect(text).toContain("signed up from 2027-01-01 to 2027-01-08");
    expect(text).toMatch(/1\. Signed up\s+40\s+100%/);
    expect(text).toMatch(/4\. Caught a first wild creature\s+30\s+75%\s+83\.3%/);
    expect(text).toMatch(/9\. Finished the First Trail\s+15\s+37\.5%\s+83\.3%/);
    expect(text).toContain("Skipped the tutorial: 4 (10% of sign-ups)");
    expect(text.split("\n").filter((l) => /^\d\. /.test(l))).toHaveLength(FUNNEL_STEPS.length);
  });

  it("shows zeros and dashes for an empty window instead of dividing by zero", () => {
    const text = formatFunnelReport([], { from: "2027-01-01", to: "2027-01-02" });
    expect(text).toMatch(/1\. Signed up\s+0\s+-/);
    expect(text).not.toContain("NaN");
    expect(text).not.toContain("Infinity");
  });
});
