import { describe, expect, it } from "vitest";
import {
  RELEASE,
  RELEASE_BLOCK_TEXT,
  releaseBlock,
  releaseConfirmText,
  releaseDoneText,
  releaseShells,
} from "../src";

describe("release to the wild (ADR-0167)", () => {
  it("keeps the numbers conservative and shared", () => {
    expect(RELEASE.shells).toBeGreaterThan(0);
    expect(RELEASE.variantShells).toBeGreaterThan(0);
    expect(RELEASE.abundanceGain).toBeGreaterThan(0);
    expect(RELEASE.dailyCap).toBeGreaterThan(0);
    expect(releaseShells(false)).toBe(RELEASE.shells);
    expect(releaseShells(true)).toBe(RELEASE.shells + RELEASE.variantShells);
  });

  it("blocks the starter, posted creatures and the last of a species", () => {
    expect(releaseBlock({ isStarter: true }, 5)).toBe("starter");
    expect(releaseBlock({ status: "posted" }, 5)).toBe("posted");
    expect(releaseBlock({ status: "home" }, 1)).toBe("last_of_species");
    expect(releaseBlock({ status: "home" }, 0)).toBe("last_of_species");
    expect(releaseBlock({ status: "home", isStarter: false }, 2)).toBeNull();
    expect(releaseBlock({ status: "ko" }, 2)).toBeNull();
    for (const text of Object.values(RELEASE_BLOCK_TEXT)) {
      expect(text.length).toBeGreaterThan(0);
    }
  });

  it("states plainly what the player keeps and gains before the release", () => {
    const text = releaseConfirmText({
      name: "Bognewt",
      speciesName: "Bognewt",
      biome: "swamp",
      shells: 12,
    });
    expect(text).toContain("Release Bognewt to the wild?");
    expect(text).toContain("You keep your other Bognewt");
    expect(text).toContain("12 Shells");
    expect(text).toContain("Swamp");
  });

  it("reports the reward and the abundance raise in plain words", () => {
    expect(
      releaseDoneText({
        speciesName: "Bognewt",
        biome: "swamp",
        shells: 12,
        abundanceBefore: 1000,
        abundanceAfter: 1120,
      }),
    ).toBe("Bognewt went back to the wild. +12 Shells. Bognewt is more common in the Swamp now.");
    expect(
      releaseDoneText({
        speciesName: "Bognewt",
        biome: "reef",
        shells: 20,
        abundanceBefore: 2000,
        abundanceAfter: 2000,
      }),
    ).toBe("Bognewt went back to the wild. +20 Shells.");
    expect(
      releaseDoneText({
        speciesName: "Bognewt",
        biome: "reef",
        shells: 12,
        abundanceBefore: null,
        abundanceAfter: null,
      }),
    ).toBe("Bognewt went back to the wild. +12 Shells.");
    expect(
      releaseDoneText({
        speciesName: "Bognewt",
        biome: "swamp",
        shells: 0,
        abundanceBefore: 1000,
        abundanceAfter: 1120,
      }),
    ).toBe(
      "Bognewt went back to the wild. It was with you less than a day, so it paid no Shells. Bognewt is more common in the Swamp now.",
    );
  });

  it("keeps the daily payout below a day's quests and needs a day of ownership", () => {
    const day = RELEASE.dailyCap * releaseShells(true);
    expect(day).toBeLessThanOrEqual(18);
    expect(RELEASE.minOwnedHours).toBe(24);
  });
});
