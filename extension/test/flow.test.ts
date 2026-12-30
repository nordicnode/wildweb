import { describe, expect, it } from "vitest";
import type { MeResponse } from "../src/api";
import { resolveStep } from "../src/flow";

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
