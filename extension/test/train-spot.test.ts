import { CREATURE_STATS, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { trainSpotModel, trainSpotText } from "../src/train-spot";

// The Train spot (ADR-0141): a plain-words line on each creature that shows
// where its training points went and what to do next.

type Progress = Parameters<typeof trainSpotModel>[0];

function progress(overrides: Partial<Progress> = {}): Progress {
  return {
    genes: "8888888",
    temperament: "steady",
    xp: xpForLevel(10),
    tp: { vigor: 4, stamina: 0, bite: 8, guard: 0, spark: 0, ward: 0, wits: 0 },
    tpUnspent: 0,
    ...overrides,
  };
}

describe("Train spot (ADR-0141)", () => {
  it("shows where the points went and how many are left to spend", () => {
    const model = trainSpotModel(progress({ tpUnspent: 3 }));
    expect(model.spent).toBe(12);
    expect(model.unspent).toBe(3);
    expect(model.rows.map((r) => `${r.name} +${r.points}`)).toEqual(["Vigor +4", "Bite +8"]);
    expect(model.line).toBe("Trained: Vigor +4, Bite +8 (12 of 120 points spent)");
    expect(model.hint).toBe("Tap + on a stat to spend it.");
    expect(trainSpotText(progress({ tpUnspent: 1 }))).toBe(
      "Trained: Vigor +4, Bite +8 (12 of 120 points spent). Tap + on a stat to spend it.",
    );
  });

  it("tells a brand-new player how training points are earned", () => {
    const model = trainSpotModel(progress({ tp: {}, tpUnspent: 0 }));
    expect(model.spent).toBe(0);
    expect(model.line).toBe("Trained: no points spent yet");
    expect(model.hint).toBe(
      "Earn training points by winning battles, levelling up and finishing weekly quests.",
    );
  });

  it("says training is full at the 120-point cap", () => {
    const model = trainSpotModel(
      progress({
        tp: { vigor: 40, stamina: 40, bite: 40 },
        tpUnspent: 0,
      }),
    );
    expect(model.spent).toBe(CREATURE_STATS.tpTotal);
    expect(model.hint).toBe("Training is full — every stat is at its cap.");
  });
});
