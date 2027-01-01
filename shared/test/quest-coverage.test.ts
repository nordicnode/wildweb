import { describe, expect, it } from "vitest";
import { QUEST_SYSTEM_BITS, QUEST_SYSTEMS } from "../src/onboarding";
import { QUEST_FAMILIES, QUEST_POOL } from "../src/quests";

// Backlog B-26 (ADR-0425): every live quest system has at least one daily and
// one weekly template, and every quest family is offered in both pools.

describe("quest template coverage (backlog B-26, ADR-0425)", () => {
  it("gives every quest system at least one daily and one weekly template", () => {
    const missing: string[] = [];
    for (const system of QUEST_SYSTEMS) {
      const bit = QUEST_SYSTEM_BITS[system];
      if (!QUEST_POOL.daily.some((t) => (t.systems & bit) !== 0)) {
        missing.push(`${system}: no daily`);
      }
      if (!QUEST_POOL.weekly.some((t) => (t.systems & bit) !== 0)) {
        missing.push(`${system}: no weekly`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("offers every quest family daily and weekly, except explore which has no counter", () => {
    // "explore" has no server counter on purpose: a quest on the sites a player
    // visited would read browsing data, which ADR-0043 forbids (quests.ts
    // refuses every `visit.*` metric).
    for (const family of QUEST_FAMILIES.filter((f) => f !== "explore")) {
      expect(
        QUEST_POOL.daily.some((t) => t.family === family),
        `${family} daily`,
      ).toBe(true);
      expect(
        QUEST_POOL.weekly.some((t) => t.family === family),
        `${family} weekly`,
      ).toBe(true);
    }
    expect(QUEST_POOL.daily.some((t) => t.family === "explore")).toBe(false);
    expect(QUEST_POOL.weekly.some((t) => t.family === "explore")).toBe(false);
  });

  it("keeps the daily and weekly breeding templates on the same counter", () => {
    expect(QUEST_POOL.daily.find((t) => t.family === "breed")?.metric).toBe("breed");
    expect(QUEST_POOL.weekly.find((t) => t.family === "breed")?.metric).toBe("breed");
  });
});
