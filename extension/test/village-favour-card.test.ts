import { describe, expect, it } from "vitest";
import { villageFavourCardView } from "../src/village-favour-card";

// Village favour line on the den card (task #30, ADR-0546, ADR-0606):
// shown from day 3+ once a tribe is chosen, hidden before that.
const NOW = Date.parse("2027-01-10T12:00:00.000Z");
const DAY = 86_400_000;
const favour = { week: 2976, leader: "mossborn" as const, leaderPoints: 34, total: 41 };

describe("village favour card view", () => {
  it("shows the shared line with the leader tribe colour chip from day 3", () => {
    expect(
      villageFavourCardView(
        favour,
        { tribeId: "emberclaw", hatchedAt: new Date(NOW - 2 * DAY).toISOString() },
        NOW,
      ),
    ).toEqual({
      line: "Mossborn is this village's favourite (34 favour this week)",
      leader: "mossborn",
      colour: "#3fa35c",
    });
  });

  it("hides before day 3 and before a tribe is chosen", () => {
    expect(
      villageFavourCardView(
        favour,
        { tribeId: "emberclaw", hatchedAt: new Date(NOW - 2 * DAY + 1).toISOString() },
        NOW,
      ),
    ).toBeNull();
    expect(
      villageFavourCardView(
        favour,
        { tribeId: null, hatchedAt: new Date(NOW - 10 * DAY).toISOString() },
        NOW,
      ),
    ).toBeNull();
    expect(
      villageFavourCardView(favour, { tribeId: "emberclaw", hatchedAt: null }, NOW),
    ).toBeNull();
    expect(villageFavourCardView(favour, null, NOW)).toBeNull();
  });

  it("shows the plain-words empty state with no chip when nobody is favoured", () => {
    expect(
      villageFavourCardView(
        { week: 2976, leader: null, leaderPoints: 0, total: 3 },
        { tribeId: "tidewalkers", hatchedAt: new Date(NOW - 3 * DAY).toISOString() },
        NOW,
      ),
    ).toEqual({
      line: "No tribe is favoured here yet. Help the village to win it for yours.",
      leader: null,
      colour: null,
    });
  });

  it("hides a malformed server answer instead of drawing nonsense", () => {
    const profile = {
      tribeId: "mossborn" as const,
      hatchedAt: new Date(NOW - 3 * DAY).toISOString(),
    };
    expect(villageFavourCardView(null, profile, NOW)).toBeNull();
    expect(villageFavourCardView({ leader: "mossborn" }, profile, NOW)).toBeNull();
    expect(villageFavourCardView("mossborn", profile, NOW)).toBeNull();
  });
});
