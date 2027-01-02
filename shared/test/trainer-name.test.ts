import { describe, expect, it } from "vitest";
import { cleanTrainerName } from "../src/trader";
import {
  isGeneratedTrainerName,
  TRAINER_NAME_FIRST_WORDS,
  TRAINER_NAME_SECOND_WORDS,
  trainerNameFromSeed,
} from "../src/trainer-name";

// Board task #71 (ADR-0586): a new profile is seeded with a generated trainer
// name from curated words (like clan names), never the OAuth provider name.

describe("trainerNameFromSeed", () => {
  it("is deterministic for the same seed", () => {
    expect(trainerNameFromSeed("user-1")).toBe(trainerNameFromSeed("user-1"));
    expect(trainerNameFromSeed("11111111-1111-4111-8111-111111111111")).toBe(
      trainerNameFromSeed("11111111-1111-4111-8111-111111111111"),
    );
  });

  it("only ever combines curated words", () => {
    for (let i = 0; i < 200; i++) {
      const name = trainerNameFromSeed(`user-${i}`);
      expect(isGeneratedTrainerName(name), name).toBe(true);
    }
  });

  it("always fits the 20-character rename limit and passes rename cleaning", () => {
    for (const first of TRAINER_NAME_FIRST_WORDS) {
      for (const second of TRAINER_NAME_SECOND_WORDS) {
        const name = `${first} ${second}`;
        expect(name.length, name).toBeLessThanOrEqual(20);
        expect(cleanTrainerName(name)).toBe(name);
      }
    }
  });

  it("spreads different seeds over many different names", () => {
    const names = new Set(Array.from({ length: 200 }, (_, i) => trainerNameFromSeed(`u${i}`)));
    expect(names.size).toBeGreaterThan(150);
  });

  it("word lists have no duplicates", () => {
    expect(new Set(TRAINER_NAME_FIRST_WORDS).size).toBe(TRAINER_NAME_FIRST_WORDS.length);
    expect(new Set(TRAINER_NAME_SECOND_WORDS).size).toBe(TRAINER_NAME_SECOND_WORDS.length);
    expect(TRAINER_NAME_FIRST_WORDS.length).toBeGreaterThanOrEqual(32);
    expect(TRAINER_NAME_SECOND_WORDS.length).toBeGreaterThanOrEqual(32);
  });
});

describe("isGeneratedTrainerName", () => {
  it("rejects free text, provider-style names and non-strings", () => {
    expect(isGeneratedTrainerName("Grace Hopper")).toBe(false);
    expect(isGeneratedTrainerName("Trainer")).toBe(false);
    expect(isGeneratedTrainerName("")).toBe(false);
    expect(isGeneratedTrainerName(null)).toBe(false);
    expect(isGeneratedTrainerName(42)).toBe(false);
  });
});
