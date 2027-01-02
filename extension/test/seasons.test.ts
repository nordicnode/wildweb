import { describe, expect, it } from "vitest";
import { seasonArchiveLine, seasonLine, seasonStandingsLine, titlesLine } from "../src/seasons";

// Seasons v1 in plain words (ADR-0161).

const NOW = Date.UTC(2027, 0, 20, 12);
const STATE = {
  number: 1,
  startsAt: "2027-01-04T00:00:00.000Z",
  endsAt: "2027-02-01T00:00:00.000Z",
  phase: "open" as const,
  renownDailyCap: 60,
  tribes: [
    { tribe: "mossborn" as const, score: 30, shareBp: 6000 },
    { tribe: "emberclaw" as const, score: 20, shareBp: 4000 },
  ],
  top: [{ name: "Ada", renown: 120, tribe: "mossborn" as const }],
  archive: [],
};

describe("season copy", () => {
  it("shows the season line with the phase, countdown and the player's Renown", () => {
    expect(seasonLine(STATE, NOW, { renown: 12, prestige: 2 })).toBe(
      "Season 1 · 11d 12h left · Renown 12 · 2 prestige stars",
    );
    expect(seasonLine({ ...STATE, phase: "land-rush" }, NOW, null)).toContain(
      "land rush: dens reset, everyone starts equal",
    );
    const final = seasonLine(
      { ...STATE, phase: "final-72h", endsAt: new Date(NOW + 3_600_000).toISOString() },
      NOW,
      { renown: 5 },
    );
    expect(final).toContain("final 72 hours");
    const upcoming = seasonLine(
      { ...STATE, phase: "upcoming", startsAt: new Date(NOW + 86_400_000).toISOString() },
      NOW,
      null,
    );
    expect(upcoming).toBe("Season 1 · starts in 1d 0h");
    expect(seasonLine(null, NOW, null)).toBeNull();
  });

  it("names the territory leader and the Renown leader", () => {
    expect(seasonStandingsLine(STATE)).toBe(
      "Mossborn lead the season with 30 season points · then Emberclaw 20 · most Renown: Ada (120).",
    );
    expect(seasonStandingsLine(null)).toBeNull();
    // Nothing banked yet (every tribe listed at 0): no leader is named.
    const unbanked = {
      ...STATE,
      tribes: STATE.tribes.map((t) => ({ ...t, score: 0, shareBp: 0 })),
      top: [],
    };
    expect(seasonStandingsLine(unbanked)).toBeNull();
  });

  it("describes the archived season and lists title plates", () => {
    const archived = {
      ...STATE,
      archive: [
        {
          number: 1,
          winnerTribe: "emberclaw" as const,
          tribes: [],
          endedAt: "2027-02-01T00:00:00.000Z",
        },
      ],
    };
    expect(seasonArchiveLine(archived)).toContain("Last season (1): Emberclaw won the season.");
    expect(seasonArchiveLine(STATE)).toBeNull();
    expect(titlesLine(["Season 1 Explorer", "Season 1 Victor"])).toBe(
      "Titles: Season 1 Explorer · Season 1 Victor",
    );
    expect(titlesLine([])).toBe("");
  });
});
