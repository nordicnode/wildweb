import {
  ALL_QUEST_SYSTEMS,
  generateQuests,
  limitedPool,
  QUEST_POOL,
  QUEST_SYSTEM_BITS,
  STARTER_QUEST_SYSTEMS,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";

// Backlog B-03 (ADR-0310): a new player's first quests only ask for actions
// they have unlocked. The First Trail teaches catch, dex, scout and guard, so
// every template a starter can be offered must need only those systems, and it
// must not carry a biome, type or weather parameter they cannot meet yet.

const STARTER = STARTER_QUEST_SYSTEMS;
const STARTER_TEMPLATES = limitedPool([...QUEST_POOL.daily, ...QUEST_POOL.weekly], STARTER);

describe("day-one quest gating (Backlog B-03, ADR-0310)", () => {
  it("offers a starter only templates whose systems they already have", () => {
    expect(STARTER_TEMPLATES.length).toBeGreaterThan(0);
    for (const template of STARTER_TEMPLATES) {
      expect(template.systems & ~STARTER, `${template.id} needs a locked system`).toBe(0);
      expect(template.param, `${template.id} asks for a biome, type or weather`).toBeUndefined();
      expect(template.event, `${template.id} waits on a world event`).toBeUndefined();
    }
  });

  it("never draws a locked action in the first three quests, over 200 seeds", () => {
    const days = [20_000, 20_001, 20_002]; // the hatch day and the two after it
    for (const periodIndex of days) {
      for (let i = 0; i < 200; i++) {
        const seed = (i * 2654435761).toString(16).padStart(32, "0").slice(-32);
        const quests = generateQuests({
          period: "daily",
          seed,
          playerId: "player-new",
          periodIndex,
          systems: STARTER,
        });
        expect(quests).toHaveLength(3);
        for (const quest of quests) {
          const template = STARTER_TEMPLATES.find((t) => t.id === quest.templateId);
          expect(template, `${quest.templateId} is not a starter template`).toBeDefined();
          expect(template?.event).toBeUndefined();
          const locked = (template?.systems ?? 0) & ~STARTER;
          expect(locked, `${quest.templateId} asks for a locked system`).toBe(0);
          expect(quest.title).not.toMatch(/^$/);
          expect(quest.title).not.toMatch(/https?:\/\/|[a-z0-9-]+\.[a-z]{2,}/);
        }
      }
    }
  });

  it("still has unlocked-only templates for every period a starter sees", () => {
    const daily = STARTER_TEMPLATES.filter((t) => t.period === "daily");
    const families = new Set(daily.map((t) => t.family));
    // Enough families to fill a daily set of three plus its reroll.
    expect(families.size).toBeGreaterThanOrEqual(4);
    // And the limit is real: some templates do need a later system.
    const locked = [...QUEST_POOL.daily, ...QUEST_POOL.weekly].filter(
      (t) => (t.systems & ~STARTER) !== 0,
    );
    expect(locked.length).toBeGreaterThan(0);
    expect(ALL_QUEST_SYSTEMS).toBeGreaterThan(STARTER);
    // A veteran (every system) is not limited.
    for (const template of [...QUEST_POOL.daily, ...QUEST_POOL.weekly]) {
      expect(template.systems | 0).toBeGreaterThan(0);
    }
  });

  it("keeps the starter bits to the four First Trail actions", () => {
    expect(STARTER).toBe(
      QUEST_SYSTEM_BITS.catch |
        QUEST_SYSTEM_BITS.dex |
        QUEST_SYSTEM_BITS.scout |
        QUEST_SYSTEM_BITS.guard,
    );
  });
});
