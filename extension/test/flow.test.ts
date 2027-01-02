import { describe, expect, it } from "vitest";
import type { Creature, MeResponse } from "../src/api";
import { applyHatch, resolveStep, scoutAfterGuard } from "../src/flow";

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

describe("scoutAfterGuard (ADR-0713)", () => {
  it("builds the den view from the guard answer, with no re-scout", () => {
    const guard = {
      creatureId: "c1",
      playerId: "user-1",
      speciesId: "bognewt" as const,
      postedAt: "2027-01-01T00:00:00.000Z",
    };
    const mate = { ...guard, creatureId: "c2", playerId: "user-2" };
    const scout = scoutAfterGuard(null, {
      domain: "youtube.com",
      denKey: "youtube.com",
      biome: "jungle",
      ownerTribe: "mossborn",
      strength: 8,
      guard,
      guards: [mate, guard],
      refreshed: false,
      energy: 10,
      energyUpdatedAt: "2027-01-01T00:00:00.000Z",
    });
    expect(scout.guards).toEqual([mate, guard]);
    expect(scout).toMatchObject({ ownerTribe: "mossborn", strength: 8, egg: null, energy: 10 });
  });

  it("falls back to merging into the last scout on an older server without guards", () => {
    const guard = {
      creatureId: "c1",
      playerId: "user-1",
      speciesId: "bognewt" as const,
      postedAt: "2027-01-01T01:00:00.000Z",
    };
    const mate = { ...guard, creatureId: "c2", playerId: "user-2" };
    const prev = {
      domain: "youtube.com",
      biome: "jungle" as const,
      ownerTribe: "mossborn" as const,
      strength: 4,
      guards: [mate],
      egg: null,
      energy: 12,
      energyUpdatedAt: "2027-01-01T00:00:00.000Z",
    };
    const scout = scoutAfterGuard(prev, {
      domain: "youtube.com",
      biome: "jungle",
      ownerTribe: "mossborn",
      strength: 8,
      guard,
      refreshed: false,
      energy: 10,
      energyUpdatedAt: "2027-01-01T01:00:00.000Z",
    });
    expect(scout.guards.map((g) => g.creatureId)).toEqual(["c2", "c1"]);
  });

  it("keeps Guarded-by names and den story fields after guarding (ADR-0710)", () => {
    const mate = {
      creatureId: "c2",
      playerId: "user-2",
      playerName: "Ada",
      speciesId: "bognewt" as const,
      postedAt: "2027-01-01T00:00:00.000Z",
    };
    const prev = {
      domain: "youtube.com",
      biome: "jungle" as const,
      ownerTribe: "mossborn" as const,
      strength: 4,
      flipCount: 3,
      flippedAt: "2026-12-31T00:00:00.000Z",
      guards: [mate],
      egg: null,
      energy: 12,
      energyUpdatedAt: "2027-01-01T00:00:00.000Z",
    };
    const guard = {
      creatureId: "c1",
      playerId: "user-1",
      speciesId: "bognewt" as const,
      postedAt: "2027-01-01T01:00:00.000Z",
    };
    // Older server: guards without names, no story fields -> prev fallbacks.
    const older = scoutAfterGuard(prev, {
      domain: "youtube.com",
      biome: "jungle",
      ownerTribe: "mossborn",
      strength: 8,
      guard,
      guards: [
        {
          creatureId: mate.creatureId,
          playerId: mate.playerId,
          speciesId: mate.speciesId,
          postedAt: mate.postedAt,
        },
        guard,
      ],
      refreshed: false,
      energy: 10,
      energyUpdatedAt: "2027-01-01T01:00:00.000Z",
    });
    expect(older.guards.find((g) => g.creatureId === "c2")?.playerName).toBe("Ada");
    expect(older.flipCount).toBe(3);
    expect(older.flippedAt).toBe("2026-12-31T00:00:00.000Z");
    // Current server: names + story fields come from the guard answer.
    const current = scoutAfterGuard(prev, {
      domain: "youtube.com",
      biome: "jungle",
      ownerTribe: "mossborn",
      strength: 8,
      flipCount: 4,
      flippedAt: "2027-01-01T00:30:00.000Z",
      guard: { ...guard, playerName: "Bo" },
      guards: [mate, { ...guard, playerName: "Bo" }],
      refreshed: false,
      energy: 10,
      energyUpdatedAt: "2027-01-01T01:00:00.000Z",
    });
    expect(current.guards.map((g) => g.playerName)).toEqual(["Ada", "Bo"]);
    expect(current.flipCount).toBe(4);
    expect(current.flippedAt).toBe("2027-01-01T00:30:00.000Z");
  });
});
