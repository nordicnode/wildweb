import { describe, expect, it } from "vitest";
import {
  BREED_PICK_SIZE,
  breedNotice,
  breedPickText,
  breedReady,
  canBreedCreature,
  toggleBreedPick,
} from "../src/breeding";

const NOW = Date.parse("2027-01-03T12:00:00.000Z");

describe("breeding helpers (ADR-0103)", () => {
  it("toggles two parents and never picks more than two", () => {
    expect(BREED_PICK_SIZE).toBe(2);
    expect(toggleBreedPick([], "a")).toEqual(["a"]);
    expect(toggleBreedPick(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleBreedPick(["a", "b"], "c")).toEqual(["a", "b"]);
    expect(toggleBreedPick(["a", "b"], "a")).toEqual(["b"]);
    expect(breedReady(["a", "b"])).toBe(true);
    expect(breedReady(["a"])).toBe(false);
  });

  it("says what is still needed to breed", () => {
    expect(breedPickText([])).toBe("Pick two healthy creatures to breed.");
    expect(breedPickText(["Ada"])).toBe("Pick one more parent (Ada)");
    expect(breedPickText(["Ada", "Bognewt"])).toBe("Breeding Ada × Bognewt");
  });

  it("allows posted guards to breed but not knocked-out creatures", () => {
    expect(canBreedCreature({ status: "home", koUntil: null }, NOW)).toBe(true);
    expect(canBreedCreature({ status: "posted", koUntil: null }, NOW)).toBe(true);
    expect(
      canBreedCreature({ status: "ko", koUntil: new Date(NOW + 3_600_000).toISOString() }, NOW),
    ).toBe(false);
    expect(canBreedCreature({ status: "ko", koUntil: new Date(NOW - 1).toISOString() }, NOW)).toBe(
      true,
    );
  });

  it("announces the egg and its 24 h hatch", () => {
    expect(breedNotice({ replayed: false })).toBe("Egg laid. Hatches in 24 h.");
    expect(breedNotice({ replayed: true })).toBe("Egg already laid. Hatches in 24 h.");
  });
});
