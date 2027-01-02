import { describe, expect, it } from "vitest";
import { denStoryLine, guardNamesLine } from "../src/den-story";

const NOW = Date.UTC(2027, 0, 8, 12);

describe("den story line (ADR-0710, board task #46)", () => {
  it("tells a contested den's story: flips and when it last changed hands", () => {
    expect(
      denStoryLine(
        {
          ownerTribe: "mossborn",
          flipCount: 3,
          flippedAt: new Date(NOW - 2 * 864e5).toISOString(),
        },
        NOW,
      ),
    ).toBe("This den has changed hands 3 times. Mossborn took it 2 days ago.");
    expect(
      denStoryLine(
        {
          ownerTribe: "emberclaw",
          flipCount: 1,
          flippedAt: new Date(NOW - 5 * 36e5).toISOString(),
        },
        NOW,
      ),
    ).toBe("This den has changed hands once. Emberclaw took it 5 hours ago.");
  });

  it("says a held den has never been taken, and an unclaimed one is waiting", () => {
    expect(denStoryLine({ ownerTribe: "tidewalkers", flipCount: 0, flippedAt: null }, NOW)).toBe(
      "Held by Tidewalkers — nobody has taken this den from them yet.",
    );
    expect(denStoryLine({ ownerTribe: null, flipCount: 0, flippedAt: null }, NOW)).toBe(
      "No tribe has held this den yet. Guard it to claim it for yours.",
    );
  });

  it("stays quiet on an older server or nonsense values", () => {
    expect(denStoryLine({ ownerTribe: "mossborn" }, NOW)).toBeNull();
    expect(denStoryLine({ ownerTribe: "mossborn", flipCount: Number.NaN }, NOW)).toBeNull();
    expect(
      denStoryLine({ ownerTribe: "mossborn", flipCount: 2, flippedAt: "not-a-date" }, NOW),
    ).toBe("This den has changed hands 2 times.");
  });
});

describe("guard name card (ADR-0710)", () => {
  it("names the players guarding, once each", () => {
    expect(
      guardNamesLine([{ playerName: "Ada" }, { playerName: "Ben" }, { playerName: "Ada" }]),
    ).toBe("Guarded by Ada and Ben.");
    expect(guardNamesLine([{ playerName: "Ada" }, {}, { playerName: "  " }])).toBe(
      "Guarded by Ada.",
    );
    expect(guardNamesLine([])).toBeNull();
    expect(guardNamesLine([{}])).toBeNull();
  });
});
