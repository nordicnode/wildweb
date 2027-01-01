import { describe, expect, it } from "vitest";
import {
  BOND,
  BOND_AWARDS,
  BOND_TIERS,
  bondAfterAward,
  bondNextTier,
  bondText,
  bondTierFloor,
  bondTierName,
  bondTierOf,
  nicknameAllowed,
  normaliseBond,
  parseNickname,
} from "../src/bond";

describe("bond tiers (ADR-0175)", () => {
  it("maps bond to a tier at each threshold and names it in plain words", () => {
    expect(bondTierOf(0)).toBe(0);
    expect(bondTierOf(9)).toBe(0);
    expect(bondTierOf(10)).toBe(1);
    expect(bondTierOf(29)).toBe(1);
    expect(bondTierOf(30)).toBe(2);
    expect(bondTierOf(59)).toBe(2);
    expect(bondTierOf(60)).toBe(3);
    expect(bondTierOf(84)).toBe(3);
    expect(bondTierOf(85)).toBe(4);
    expect(bondTierOf(100)).toBe(4);
    expect(bondTierName(0)).toBe("New companion");
    expect(bondTierName(35)).toBe("Trusted");
    expect(bondTierName(60)).toBe("Devoted");
  });

  it("clamps anything odd to 0-100", () => {
    expect(normaliseBond(undefined)).toBe(0);
    expect(normaliseBond("abc")).toBe(0);
    expect(normaliseBond(-5)).toBe(0);
    expect(normaliseBond(140)).toBe(100);
    expect(normaliseBond(12.9)).toBe(12);
  });

  it("gives every tier a floor a bond never falls below", () => {
    expect(BOND_TIERS.map((t) => t.min)).toEqual([0, 10, 30, 60, 85]);
    for (const tier of BOND_TIERS) {
      expect(bondTierFloor(tier.tier)).toBe(tier.min);
      expect(bondTierOf(tier.min)).toBe(tier.tier);
    }
  });

  it("names the next tier and what is left to reach it", () => {
    expect(bondNextTier(0)).toEqual({ name: "Warming up", min: 10, remaining: 10 });
    expect(bondNextTier(30)?.remaining).toBe(30);
    expect(bondNextTier(100)).toBeNull();
    expect(bondText(34)).toBe("Bond 34 · Trusted (26 to Devoted)");
    expect(bondText(100)).toBe("Bond 100 · Inseparable");
  });

  it("unlocks a nickname at Trusted (30)", () => {
    expect(BOND.nicknameAt).toBe(30);
    expect(nicknameAllowed(29)).toBe(false);
    expect(nicknameAllowed(30)).toBe(true);
  });
});

describe("bond awards (ADR-0175)", () => {
  it("has a positive award for every source and never exceeds the ceiling", () => {
    for (const value of Object.values(BOND_AWARDS)) {
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThanOrEqual(BOND.awardMax);
    }
  });

  it("caps one award at 5, a day at 12 and bond at 100", () => {
    expect(bondAfterAward(0, 2)).toEqual({ bond: 2, added: 2 });
    expect(bondAfterAward(0, 9)).toEqual({ bond: 5, added: 5 });
    expect(bondAfterAward(0, 2, 11)).toEqual({ bond: 1, added: 1 });
    expect(bondAfterAward(0, 2, 12)).toEqual({ bond: 0, added: 0 });
    expect(bondAfterAward(99, 3)).toEqual({ bond: 100, added: 1 });
    expect(bondAfterAward(100, 2)).toEqual({ bond: 100, added: 0 });
    expect(bondAfterAward(0, -2)).toEqual({ bond: 0, added: 0 });
  });
});

describe("nicknames (ADR-0175)", () => {
  it("trims, cleans and caps at 16 characters", () => {
    expect(parseNickname("  Pip   the  Bold ")).toEqual({ ok: true, nickname: "Pip the Bold" });
    expect(parseNickname("   ")).toEqual({ ok: true, nickname: null });
    expect(parseNickname(null)).toEqual({ ok: true, nickname: null });
    expect(parseNickname("abcdefghijklmnop")).toEqual({ ok: true, nickname: "abcdefghijklmnop" });
    expect(parseNickname("abcdefghijklmnopq")).toEqual({ ok: false, reason: "too_long" });
    expect(parseNickname("Pip\u0007")).toEqual({ ok: false, reason: "bad_characters" });
    expect(parseNickname("Pip\u200b")).toEqual({ ok: false, reason: "bad_characters" });
    expect(parseNickname("Pip\u202e")).toEqual({ ok: false, reason: "bad_characters" });
    expect(parseNickname("Pip\u2066")).toEqual({ ok: false, reason: "bad_characters" });
    expect(parseNickname(42)).toEqual({ ok: false, reason: "bad_characters" });
  });
});
