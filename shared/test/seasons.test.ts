import { describe, expect, it } from "vitest";
import {
  parseSeasonState,
  RENOWN_AWARDS,
  renownFor,
  renownMultiplierBp,
  SEASON_ANCHOR_MS,
  SEASON_RULES,
  seasonAt,
} from "../src/index";

// Seasons v1 (ADR-0161): clock, phases, Renown multipliers and the wire parser.

const DAY = 86_400_000;

describe("season clock", () => {
  it("numbers seasons from the anchor and knows the land rush and final 72 hours", () => {
    const start = seasonAt(SEASON_ANCHOR_MS + 60_000);
    expect(start.number).toBe(1);
    expect(start.phase).toBe("land-rush");
    expect(start.startsAt).toBe(SEASON_ANCHOR_MS);
    expect(start.endsAt).toBe(SEASON_ANCHOR_MS + SEASON_RULES.ms);

    expect(seasonAt(SEASON_ANCHOR_MS + 10 * DAY).phase).toBe("open");
    const final = seasonAt(SEASON_ANCHOR_MS + SEASON_RULES.ms - 3_600_000);
    expect(final.phase).toBe("final-72h");

    const second = seasonAt(SEASON_ANCHOR_MS + SEASON_RULES.ms + 1000);
    expect(second.number).toBe(2);
    expect(second.startsAt).toBe(SEASON_ANCHOR_MS + SEASON_RULES.ms);
    expect(second.phase).toBe("land-rush");

    // Before the anchor the clock reads season 1 as upcoming, never the land rush.
    const before = seasonAt(SEASON_ANCHOR_MS - 10 * DAY);
    expect(before.number).toBe(1);
    expect(before.phase).toBe("upcoming");
    expect(before.startsAt).toBe(SEASON_ANCHOR_MS);
  });

  it("pays the underdog x1.25 and the final-72h underdog x1.5", () => {
    expect(renownMultiplierBp({ underdog: false, phase: "open" })).toBe(10_000);
    expect(renownMultiplierBp({ underdog: true, phase: "open" })).toBe(12_500);
    expect(renownMultiplierBp({ underdog: true, phase: "final-72h" })).toBe(15_000);
    expect(renownMultiplierBp({ underdog: false, phase: "final-72h" })).toBe(10_000);
    expect(renownFor("catch", { underdog: false, phase: "open" })).toBe(RENOWN_AWARDS.catch);
    expect(renownFor("catch", { underdog: true, phase: "open" })).toBe(6);
    expect(renownFor("catch", { underdog: true, phase: "final-72h" })).toBe(7);
    expect(renownFor("scout", { underdog: false, phase: "land-rush" })).toBe(2);
  });
});

describe("parseSeasonState", () => {
  it("parses a Worker answer and drops unknown tribes and players", () => {
    const state = parseSeasonState({
      number: 2,
      startsAt: "2027-02-01T00:00:00.000Z",
      endsAt: "2027-03-01T00:00:00.000Z",
      phase: "final-72h",
      renownDailyCap: 60,
      tribes: [
        { tribe: "mossborn", score: 40, shareBp: 5000 },
        { tribe: "atlantis", score: 9, shareBp: 100 },
      ],
      top: [
        { name: "Ada", renown: 120, tribe: "mossborn" },
        { name: "Bo", renown: 90, tribe: "nope" },
        { renown: 50 },
      ],
      archive: [
        {
          number: 1,
          winnerTribe: "emberclaw",
          scores: { tribes: [{ tribe: "emberclaw", score: 30, shareBp: 6000 }] },
          endedAt: "2027-02-01T00:00:00.000Z",
        },
        { number: 0 },
      ],
    });
    expect(state).not.toBeNull();
    expect(state?.number).toBe(2);
    expect(state?.phase).toBe("final-72h");
    expect(state?.tribes).toEqual([{ tribe: "mossborn", score: 40, shareBp: 5000 }]);
    expect(state?.top).toEqual([
      { name: "Ada", renown: 120, tribe: "mossborn" },
      { name: "Bo", renown: 90, tribe: null },
    ]);
    expect(state?.archive).toHaveLength(1);
    expect(state?.archive[0]?.winnerTribe).toBe("emberclaw");
    expect(state?.archive[0]?.tribes[0]?.tribe).toBe("emberclaw");
    expect(parseSeasonState({ number: 0 })).toBeNull();
    expect(parseSeasonState("nope")).toBeNull();
  });
});
