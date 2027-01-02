import { describe, expect, it } from "vitest";
import { parseSeasonState, SEASON_ANCHOR_MS, type SeasonState, seasonTrack } from "../src/index";

// Season track view model (ADR-0162): the player's place in the season in plain words.

const DAY = 86_400_000;
const START = SEASON_ANCHOR_MS;

function stateOf(overrides: Partial<SeasonState> = {}): SeasonState {
  return {
    number: 1,
    startsAt: new Date(START).toISOString(),
    endsAt: new Date(START + 28 * DAY).toISOString(),
    phase: "open",
    renownDailyCap: 60,
    tribes: [],
    top: [],
    archive: [],
    ...overrides,
  };
}

describe("season track view model", () => {
  it("counts the day and the time left in an open season", () => {
    const track = seasonTrack({
      state: stateOf(),
      nowMs: START + 4 * DAY,
      renown: 12,
      tribe: null,
      underdog: false,
    });
    expect(track.headline).toBe("Season 1 · day 5 of 28");
    expect(track.clockLine).toBe("24d 0h left");
    expect(track.progressBp).toBe(1429);
    expect(track.renown).toBe(12);
    expect(track.dailyCap).toBe(60);
  });

  it("reads upcoming, land rush and the final 72 hours", () => {
    const upcoming = seasonTrack({
      state: stateOf({ phase: "upcoming" }),
      nowMs: START - 3 * DAY - 4 * 3_600_000,
      renown: 0,
      tribe: null,
      underdog: false,
    });
    expect(upcoming.headline).toBe("Season 1 · starts soon");
    expect(upcoming.clockLine).toBe("Starts in 3d 4h");
    expect(upcoming.progressBp).toBe(0);

    const rush = seasonTrack({
      state: stateOf({ phase: "land-rush" }),
      nowMs: START + 12 * 3_600_000,
      renown: 0,
      tribe: null,
      underdog: false,
    });
    expect(rush.clockLine).toBe("Land rush · 12h 0m left");

    const final = seasonTrack({
      state: stateOf({ phase: "final-72h" }),
      nowMs: START + 28 * DAY - 36 * 3_600_000,
      renown: 0,
      tribe: null,
      underdog: false,
    });
    expect(final.clockLine).toBe("Final 72 hours · 1d 12h left");
  });

  it("shows what an action pays today, with the underdog boost", () => {
    const plain = seasonTrack({
      state: stateOf(),
      nowMs: START + DAY,
      renown: 0,
      tribe: "mossborn",
      underdog: false,
    });
    expect(plain.rateLine).toBe("A catch pays 5 Renown · challenge win 6 · daily cap 60");

    const boosted = seasonTrack({
      state: stateOf({ phase: "final-72h" }),
      nowMs: START + 26 * DAY,
      renown: 0,
      tribe: "mossborn",
      underdog: true,
    });
    expect(boosted.rateLine).toBe(
      "A catch pays 7 Renown (underdog ×1.5) · challenge win 9 · daily cap 60",
    );
  });

  it("tracks the explorer, champion and victor goals", () => {
    const top = Array.from({ length: 10 }, () => ({
      name: "player",
      renown: 50,
      tribe: "mossborn" as const,
    }));
    const state = stateOf({
      tribes: [
        { tribe: "emberclaw", score: 300, shareBp: 6000 },
        { tribe: "mossborn", score: 200, shareBp: 4000 },
      ],
      top,
    });

    const behind = seasonTrack({
      state,
      nowMs: START + 5 * DAY,
      renown: 30,
      tribe: "mossborn",
      underdog: true,
    });
    const explorer = behind.goals.find((g) => g.key === "explorer");
    const champion = behind.goals.find((g) => g.key === "champion");
    const victor = behind.goals.find((g) => g.key === "victor");
    expect(explorer?.met).toBe(true);
    expect(explorer?.hint).toBe("Title plate earned — you are on the board");
    expect(champion?.met).toBe(false);
    expect(champion?.hint).toBe("Top 10 finish: 21 more Renown to reach the top 10");
    expect(victor?.met).toBe(false);
    expect(victor?.hint).toBe("Your tribe’s season points decide the Victor title");

    const inTop = seasonTrack({
      state,
      nowMs: START + 5 * DAY,
      renown: 55,
      tribe: "emberclaw",
      underdog: false,
    });
    expect(inTop.goals.find((g) => g.key === "champion")?.met).toBe(true);
    expect(inTop.goals.find((g) => g.key === "victor")?.met).toBe(true);
    expect(inTop.goals.find((g) => g.key === "victor")?.hint).toBe(
      "Your tribe leads on season points — title and a prestige star for every member",
    );

    const fresh = seasonTrack({
      state: stateOf(),
      nowMs: START + 5 * DAY,
      renown: 0,
      tribe: null,
      underdog: false,
    });
    expect(fresh.goals.find((g) => g.key === "explorer")?.met).toBe(false);
    expect(fresh.goals.find((g) => g.key === "explorer")?.hint).toBe(
      "Earn 1 Renown this season to get the title plate",
    );
    expect(fresh.goals.find((g) => g.key === "champion")?.met).toBe(false);
  });

  it("reads the victor hint from banked season points, not list order", () => {
    // Points arrive ranked by the server, but the hint must follow the
    // highest points even if a stale list is out of order, and a season
    // with nothing banked yet has no leader.
    const state = stateOf({
      tribes: [
        { tribe: "mossborn", score: 300, shareBp: 2500 },
        { tribe: "emberclaw", score: 900, shareBp: 7500 },
      ],
    });
    const track = seasonTrack({
      state,
      nowMs: START + 5 * DAY,
      renown: 10,
      tribe: "emberclaw",
      underdog: false,
    });
    expect(track.goals.find((g) => g.key === "victor")?.met).toBe(true);
    const fresh = seasonTrack({
      state: stateOf({
        tribes: [
          { tribe: "emberclaw", score: 0, shareBp: 0 },
          { tribe: "mossborn", score: 0, shareBp: 0 },
          { tribe: "tidewalkers", score: 0, shareBp: 0 },
        ],
      }),
      nowMs: START + 5 * DAY,
      renown: 10,
      tribe: "emberclaw",
      underdog: false,
    });
    expect(fresh.goals.find((g) => g.key === "victor")?.met).toBe(false);
  });

  it("reads a season state parsed from the wire", () => {
    const wire = parseSeasonState({
      number: 2,
      startsAt: new Date(START + 28 * DAY).toISOString(),
      endsAt: new Date(START + 56 * DAY).toISOString(),
      phase: "open",
      renownDailyCap: 60,
      tribes: [],
      top: [{ name: "Ada", renown: 40, tribe: "mossborn" }],
      archive: [],
    });
    expect(wire).not.toBeNull();
    const track = seasonTrack({
      state: wire as SeasonState,
      nowMs: START + 29 * DAY,
      renown: 40,
      tribe: "mossborn",
      underdog: false,
    });
    expect(track.headline).toBe("Season 2 · day 2 of 28");
    // Fewer than ten players ranked: a player on the board already holds the top-10 place.
    expect(track.goals.find((g) => g.key === "champion")?.met).toBe(true);
  });
});
