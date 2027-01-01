import { describe, expect, it } from "vitest";
import {
  nextSeasonStart,
  SEASON_ANCHOR_MS,
  SEASON_RULES,
  type SeasonState,
  seasonRollover,
} from "../src/index";

// Season rollover (ADR-0361): when the next boundary falls and what an opening
// day resets in plain words.

const DAY = 86_400_000;

function state(overrides: Partial<SeasonState> = {}): SeasonState {
  return {
    number: 2,
    startsAt: new Date(SEASON_ANCHOR_MS + SEASON_RULES.ms).toISOString(),
    endsAt: new Date(SEASON_ANCHOR_MS + 2 * SEASON_RULES.ms).toISOString(),
    phase: "land-rush",
    renownDailyCap: 60,
    tribes: [],
    top: [],
    archive: [],
    ...overrides,
  };
}

describe("season rollover", () => {
  it("points at the next boundary: the season's start while upcoming, else its end", () => {
    expect(nextSeasonStart(SEASON_ANCHOR_MS - 10 * DAY)).toBe(SEASON_ANCHOR_MS);
    expect(nextSeasonStart(SEASON_ANCHOR_MS + 60_000)).toBe(SEASON_ANCHOR_MS + SEASON_RULES.ms);
    expect(nextSeasonStart(SEASON_ANCHOR_MS + 10 * DAY)).toBe(SEASON_ANCHOR_MS + SEASON_RULES.ms);
  });

  it("shows the rollover line only during the opening day", () => {
    expect(seasonRollover(state()).line).toContain("Season 2 opened");
    expect(seasonRollover(state({ phase: "open" }))).toEqual({
      inLandRush: false,
      opened: null,
      line: null,
    });
    expect(seasonRollover(state({ phase: "final-72h" })).line).toBeNull();
    expect(seasonRollover(state({ phase: "upcoming" })).line).toBeNull();
  });

  it("names the season that just ended and its winning tribe", () => {
    const rolled = seasonRollover(
      state({
        archive: [
          {
            number: 1,
            winnerTribe: "mossborn",
            tribes: [],
            endedAt: new Date(SEASON_ANCHOR_MS + SEASON_RULES.ms).toISOString(),
          },
        ],
      }),
    );
    expect(rolled).toMatchObject({ inLandRush: true, opened: 2 });
    expect(rolled.line).toContain("Season 1 went to the Mossborn tribe");
    expect(rolled.line).toContain("Renown is back to 0");
  });

  it("stays short when the archive has no winner to name", () => {
    const rolled = seasonRollover(state({ archive: [] }));
    expect(rolled.line).toBe(
      "Season 2 opened \u2014 Renown is back to 0 and every biome is up for grabs.",
    );
  });
});
