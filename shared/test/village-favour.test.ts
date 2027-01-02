import { describe, expect, it } from "vitest";
import {
  parseVillageFavour,
  tribeFavourBonus,
  VILLAGE_FAVOUR,
  villageFavourLine,
  villageWeek,
} from "../src/village-favour";

describe("village favour (living villages C12)", () => {
  it("counts Monday-anchored UTC weeks the same way as migration 0137", () => {
    // Monday 1970-01-05 is week 0; Sunday 1970-01-11 is still week 0.
    expect(villageWeek(Date.UTC(1970, 0, 5))).toBe(0);
    expect(villageWeek(Date.UTC(1970, 0, 11, 23, 59))).toBe(0);
    expect(villageWeek(Date.UTC(1970, 0, 12))).toBe(1);
    // Monday 2027-01-04 12:00 UTC.
    expect(villageWeek(Date.UTC(2027, 0, 4, 12))).toBe(villageWeek(Date.UTC(2027, 0, 4)));
    expect(villageWeek(Date.UTC(2027, 0, 10, 23))).toBe(villageWeek(Date.UTC(2027, 0, 4)));
    expect(villageWeek(Date.UTC(2027, 0, 11))).toBe(villageWeek(Date.UTC(2027, 0, 4)) + 1);
  });

  it("parses the RPC answer strictly and drops unknown fields", () => {
    expect(
      parseVillageFavour({ week: 2976, leader: "mossborn", leaderPoints: 34, total: 41, extra: 1 }),
    ).toEqual({ week: 2976, leader: "mossborn", leaderPoints: 34, total: 41 });
    expect(
      parseVillageFavour({ week: 2976, leader: "nobody", leaderPoints: 34, total: 41 }),
    ).toEqual({ week: 2976, leader: null, leaderPoints: 0, total: 41 });
    expect(parseVillageFavour([1, 2, 3])).toBeNull();
    expect(parseVillageFavour({ leader: "mossborn" })).toBeNull();
  });

  it("caps favour at 20% of the territory score, 0.25 per favoured village", () => {
    expect(VILLAGE_FAVOUR.threshold).toBe(10);
    expect(tribeFavourBonus(2, 100)).toBeCloseTo(0.5, 6);
    expect(tribeFavourBonus(100, 10)).toBeCloseTo(2, 6);
    expect(tribeFavourBonus(100, 0)).toBe(0);
    expect(tribeFavourBonus(-3, 100)).toBe(0);
  });

  it("writes the den card line in plain words", () => {
    expect(villageFavourLine({ week: 1, leader: "mossborn", leaderPoints: 34, total: 50 })).toBe(
      "Mossborn is this village's favourite (34 favour this week)",
    );
    expect(villageFavourLine({ week: 1, leader: null, leaderPoints: 0, total: 3 })).toBe(
      "No tribe is favoured here yet. Help the village to win it for yours.",
    );
  });
});
