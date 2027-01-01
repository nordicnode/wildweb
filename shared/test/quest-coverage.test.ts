import { describe, expect, it } from "vitest";
import questsJson from "../../data/quests.json";
import { metricSystems } from "../src/onboarding";
import { parseQuestPool, QUEST_FAMILIES, type QuestFamily } from "../src/quests";

// Quest template coverage audit (Backlog B-26, ADR-0425): every live quest
// family has at least one daily and one weekly template, every template names
// a real family and a metric the server records, and no family is a dead end.

const pool = parseQuestPool(questsJson);

function counts(period: "daily" | "weekly"): Map<QuestFamily, number> {
  const out = new Map<QuestFamily, number>();
  for (const template of pool[period]) {
    out.set(template.family, (out.get(template.family) ?? 0) + 1);
  }
  return out;
}

describe("quest template coverage (ADR-0425)", () => {
  it("gives every family a daily and a weekly template", () => {
    const daily = counts("daily");
    const weekly = counts("weekly");
    const gaps: string[] = [];
    for (const family of QUEST_FAMILIES) {
      if ((daily.get(family) ?? 0) === 0) gaps.push(`${family} (daily)`);
      if ((weekly.get(family) ?? 0) === 0) gaps.push(`${family} (weekly)`);
    }
    expect(gaps).toEqual([]);
  });

  it("uses only known families and gives each one enough templates to fill a set", () => {
    for (const period of ["daily", "weekly"] as const) {
      for (const template of pool[period]) {
        expect(QUEST_FAMILIES, template.id).toContain(template.family);
      }
      const families = new Set(pool[period].map((t) => t.family));
      expect(families.size, period).toBeGreaterThanOrEqual(QUEST_FAMILIES.length);
    }
  });

  it("only asks for counters the server records and a system a player can unlock", () => {
    for (const period of ["daily", "weekly"] as const) {
      for (const template of pool[period]) {
        expect(
          metricSystems(template.metric),
          `${template.id} -> ${template.metric}`,
        ).not.toBeNull();
      }
    }
  });

  it("gives the breeding family a daily quest as well as the weekly one", () => {
    const daily = pool.daily.filter((t) => t.family === "breed");
    const weekly = pool.weekly.filter((t) => t.family === "breed");
    expect(daily.length).toBeGreaterThanOrEqual(1);
    expect(weekly.length).toBeGreaterThanOrEqual(1);
    expect(daily[0]?.metric).toBe("breed");
  });
});
