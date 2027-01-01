import { describe, expect, it } from "vitest";
import type { Creature, MeResponse } from "../src/api";
import { applyHatch, resolveStep } from "../src/flow";

const PROFILE = {
  id: "user-1",
  displayName: "Ada",
  tribeId: null,
  tribePickedAt: null,
  energy: 12,
  energyUpdatedAt: "2026-12-30T00:00:00.000Z",
  hatchedAt: null,
  createdAt: "2026-12-30T00:00:00.000Z",
  smallestTribeBonus: false,
};

function me(overrides: Partial<NonNullable<MeResponse["profile"]>> = {}): MeResponse {
  return {
    userId: "user-1",
    profile: {
      ...PROFILE,
      ...overrides,
    } as MeResponse["profile"],
    creatures: [],
  };
}

describe("panel state machine", () => {
  it("starts signed out when there is no account response", () => {
    expect(resolveStep(null)).toBe("signed-out");
  });

  it("asks for signup when the profile is missing", () => {
    expect(resolveStep({ userId: "user-1", profile: null, creatures: [] })).toBe("signup");
  });

  it("asks for a tribe when no tribe is picked", () => {
    expect(resolveStep(me())).toBe("tribe");
  });

  it("asks for a hatch after the tribe is picked", () => {
    expect(
      resolveStep(me({ tribeId: "mossborn", tribePickedAt: "2026-12-30T00:05:00.000Z" })),
    ).toBe("hatch");
  });

  it("shows home after the starter has hatched", () => {
    expect(
      resolveStep(
        me({
          tribeId: "mossborn",
          tribePickedAt: "2026-12-30T00:05:00.000Z",
          hatchedAt: "2026-12-30T00:06:00.000Z",
        }),
      ),
    ).toBe("home");
  });
});

describe("applyHatch", () => {
  const CREATURE: Creature = {
    id: "creature-1",
    ownerId: "user-1",
    speciesId: "bognewt",
    stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
    care: 0,
    careDay: null,
    status: "home",
    koUntil: null,
    createdAt: "2026-12-30T00:06:00.000Z",
  };

  it("moves a picked account to home from the hatch response alone", () => {
    const picked = me({ tribeId: "mossborn", tribePickedAt: "2026-12-30T00:05:00.000Z" });
    const hatched = applyHatch(picked, CREATURE);
    expect(hatched?.profile?.hatchedAt).toBe(CREATURE.createdAt);
    expect(hatched?.creatures).toEqual([CREATURE]);
    expect(resolveStep(hatched)).toBe("home");
  });

  it("does not duplicate an already-listed creature", () => {
    const existing = me({
      tribeId: "mossborn",
      hatchedAt: "2026-12-30T00:06:00.000Z",
    });
    const withCreature: MeResponse = { ...existing, creatures: [CREATURE] };
    expect(applyHatch(withCreature, CREATURE)?.creatures).toEqual([CREATURE]);
  });

  it("leaves a missing account untouched", () => {
    expect(applyHatch(null, CREATURE)).toBeNull();
  });

  it("marks the guaranteed first wild creature ready right after the hatch (issue #229)", () => {
    const picked = me({ tribeId: "mossborn", tribePickedAt: "2026-12-30T00:05:00.000Z" });
    const hatched = applyHatch(picked, CREATURE);
    expect(hatched?.firstWildReady).toBe(true);
    // A player who already caught a wild creature stays off the guarantee.
    const caught = me({
      tribeId: "mossborn",
      hatchedAt: "2026-12-30T00:06:00.000Z",
    });
    if (caught.profile) {
      caught.profile.firstCatchAt = "2026-12-30T00:07:00.000Z";
    }
    caught.firstWildReady = false;
    expect(applyHatch(caught, CREATURE)?.firstWildReady).toBe(false);
  });
});
