import { describe, expect, it } from "vitest";
import {
  activeTrailStep,
  firstSessionComplete,
  type NextStepState,
  nextStep,
  timeUntilLine,
} from "../src/next-step";
import { FIRST_TRAIL_STEPS, firstTrailStepBit } from "../src/onboarding";

// Backlog B-01 (ADR-0300): the Next step model picks the single first match
// over live account facts and always says something (§7 of onboarding-v2).

const NOW = 1_800_000_000_000;
const ALL_STEPS = FIRST_TRAIL_STEPS.reduce((mask, step) => mask | firstTrailStepBit(step), 0);

/** A trainer past the whole tutorial, with nothing urgent and nothing here. */
const SETTLED: NextStepState = {
  signedIn: true,
  tribe: "Mossborn",
  starter: { hatched: true, name: "Fern" },
  trail: { steps: ALL_STEPS, skippedAt: null, showEverything: false },
  dens: { held: 3, guardedTaken: false, unscoutedHere: false, canGuardHere: true },
  team: { canTend: 0, eggsReady: 0, restingUntil: null },
  quests: { claimable: 0 },
  here: { wildCreature: false, blight: false, biome: null },
  progress: { densTaken: 4, questsClaimed: 6, traderVisited: true, logRead: true },
  now: NOW,
};

const with_ = (patch: Partial<NextStepState>): NextStepState => ({ ...SETTLED, ...patch });

describe("the Next step model (ADR-0300)", () => {
  // One row per state the bar can show: the table is the contract.
  const rows: Array<[string, NextStepState, string, string]> = [
    ["signed out", with_({ signedIn: false }), "sign_in", "Sign in"],
    ["no tribe yet", with_({ tribe: null }), "pick_tribe", "Pick a tribe"],
    ["egg not hatched", with_({ starter: { hatched: false, name: null } }), "hatch", "Hatch"],
    [
      "first trail: catch",
      with_({ trail: { steps: 0, skippedAt: null, showEverything: false } }),
      "trail_catch",
      "Catch",
    ],
    [
      "first trail: dex",
      with_({
        trail: { steps: firstTrailStepBit("catch"), skippedAt: null, showEverything: false },
      }),
      "trail_dex",
      "Open Dex",
    ],
    [
      "first trail: scout",
      with_({
        trail: {
          steps: firstTrailStepBit("catch") | firstTrailStepBit("dex"),
          skippedAt: null,
          showEverything: false,
        },
      }),
      "trail_scout",
      "Scout",
    ],
    [
      "first trail: guard",
      with_({
        trail: {
          steps: firstTrailStepBit("catch") | firstTrailStepBit("dex") | firstTrailStepBit("scout"),
          skippedAt: null,
          showEverything: false,
        },
      }),
      "trail_guard",
      "Guard",
    ],
    [
      "first trail: map",
      with_({
        trail: {
          steps:
            firstTrailStepBit("catch") |
            firstTrailStepBit("dex") |
            firstTrailStepBit("scout") |
            firstTrailStepBit("guard"),
          skippedAt: null,
          showEverything: false,
        },
      }),
      "trail_map",
      "Open map",
    ],
    [
      "a den you guarded was taken",
      with_({ dens: { ...SETTLED.dens, guardedTaken: true } }),
      "den_taken",
      "Scout it",
    ],
    ["an egg is ready", with_({ team: { ...SETTLED.team, eggsReady: 1 } }), "egg_ready", "Hatch"],
    [
      "two eggs are ready",
      with_({ team: { ...SETTLED.team, eggsReady: 2 } }),
      "egg_ready",
      "Hatch",
    ],
    ["a quest can be claimed", with_({ quests: { claimable: 1 } }), "claim_quest", "Claim"],
    ["three quests can be claimed", with_({ quests: { claimable: 3 } }), "claim_quest", "Claim"],
    ["a creature can be tended", with_({ team: { ...SETTLED.team, canTend: 2 } }), "tend", "Tend"],
    [
      "a wild creature is here",
      with_({ here: { wildCreature: true, blight: false, biome: "Highlands" } }),
      "wild_here",
      "Catch",
    ],
    [
      "blight is here",
      with_({ here: { wildCreature: false, blight: true, biome: "Mire" } }),
      "blight_here",
      "Cleanse",
    ],
    [
      "a den here is unscouted",
      with_({ dens: { ...SETTLED.dens, unscoutedHere: true } }),
      "unscouted_den",
      "Scout",
    ],
    [
      "first den not taken yet",
      with_({ progress: { ...SETTLED.progress, densTaken: 0 } }),
      "scout_site",
      "Scout",
    ],
    [
      "the Trader has never been visited",
      with_({ progress: { ...SETTLED.progress, traderVisited: false } }),
      "visit_trader",
      "Visit the Trader",
    ],
    [
      "the Log has never been opened",
      with_({ progress: { ...SETTLED.progress, logRead: false } }),
      "read_log",
      "Open the Log",
    ],
    [
      "the team is resting",
      with_({ team: { ...SETTLED.team, restingUntil: NOW + 2 * 3600_000 + 10 * 60_000 } }),
      "resting",
      "Open map",
    ],
    [
      "a biome is known and nothing else is",
      with_({ here: { wildCreature: false, blight: false, biome: "Highlands" } }),
      "visit_biome",
      "Open map",
    ],
    [
      "nothing at all is known",
      with_({ here: { wildCreature: false, blight: false, biome: null } }),
      "scout_site",
      "Scout",
    ],
  ];

  it.each(rows)("%s → %s", (_label, input, kind, action) => {
    const step = nextStep(input);
    expect(step.kind).toBe(kind);
    expect(step.action).toBe(action);
    expect(step.line.length).toBeGreaterThan(0);
  });

  it("never returns an empty line and always names a target", () => {
    const step = nextStep(SETTLED);
    expect(step.line.trim()).not.toBe("");
    expect(step.target).toBeTruthy();
  });

  it("puts the bands in order: blocking, trail, urgent, here, ambient", () => {
    const everything: NextStepState = {
      signedIn: true,
      tribe: "Mossborn",
      starter: { hatched: true, name: "Fern" },
      trail: { steps: 0, skippedAt: null, showEverything: false },
      dens: { held: 0, guardedTaken: true, unscoutedHere: true, canGuardHere: true },
      team: { canTend: 3, eggsReady: 2, restingUntil: NOW + 60_000 },
      quests: { claimable: 4 },
      here: { wildCreature: true, blight: true, biome: "Highlands" },
      progress: { densTaken: 0, questsClaimed: 0, traderVisited: false, logRead: false },
      now: NOW,
    };
    expect(nextStep({ ...everything, signedIn: false }).band).toBe("blocking");
    expect(nextStep(everything).band).toBe("trail");
    expect(
      nextStep({
        ...everything,
        trail: { steps: ALL_STEPS, skippedAt: null, showEverything: false },
      }).band,
    ).toBe("urgent");
    expect(
      nextStep({
        ...everything,
        trail: { steps: ALL_STEPS, skippedAt: null, showEverything: false },
        dens: { ...everything.dens, guardedTaken: false },
        team: { canTend: 0, eggsReady: 0, restingUntil: null },
        quests: { claimable: 0 },
      }).band,
    ).toBe("here");
    expect(
      nextStep({
        ...everything,
        trail: { steps: ALL_STEPS, skippedAt: null, showEverything: false },
        dens: { ...everything.dens, guardedTaken: false, unscoutedHere: false },
        team: { canTend: 0, eggsReady: 0, restingUntil: null },
        quests: { claimable: 0 },
        here: { wildCreature: false, blight: false, biome: null },
      }).band,
    ).toBe("ambient");
  });

  it("skips guarding when an enemy holds the den and points at the map instead", () => {
    const trail = {
      steps: firstTrailStepBit("catch") | firstTrailStepBit("dex") | firstTrailStepBit("scout"),
      skippedAt: null,
      showEverything: false,
    };
    expect(activeTrailStep(trail, true)).toBe("guard");
    expect(activeTrailStep(trail, false)).toBe("map");
    const step = nextStep(with_({ trail, dens: { ...SETTLED.dens, canGuardHere: false } }));
    expect(step.kind).toBe("trail_map");
    expect(step.band).toBe("trail");
  });

  it("leaves the tutorial alone once it was skipped or Show everything is on", () => {
    const fresh = { steps: 0, skippedAt: null, showEverything: false };
    expect(
      nextStep(with_({ trail: fresh, progress: { ...SETTLED.progress, densTaken: 0 } })).kind,
    ).toBe("trail_catch");
    expect(
      nextStep(
        with_({
          trail: { ...fresh, skippedAt: "2026-12-31T00:00:00Z" },
          progress: { ...SETTLED.progress, densTaken: 0 },
        }),
      ).kind,
    ).toBe("scout_site");
    expect(
      nextStep(
        with_({
          trail: { ...fresh, showEverything: true },
          progress: { ...SETTLED.progress, densTaken: 0 },
        }),
      ).kind,
    ).toBe("scout_site");
  });

  it("counts plain words, never bare numbers, for repeats", () => {
    expect(nextStep(with_({ team: { ...SETTLED.team, eggsReady: 1 } })).line).toBe(
      "An egg is ready to hatch.",
    );
    expect(nextStep(with_({ team: { ...SETTLED.team, eggsReady: 3 } })).line).toBe(
      "3 eggs are ready to hatch.",
    );
    expect(nextStep(with_({ quests: { claimable: 1 } })).line).toBe("A quest is ready to claim.");
    expect(nextStep(with_({ team: { ...SETTLED.team, canTend: 1 } })).line).toBe(
      "A creature can be tended now.",
    );
  });

  it("says when the resting team is back", () => {
    expect(
      nextStep(with_({ team: { ...SETTLED.team, restingUntil: NOW + 2 * 3600_000 + 10 * 60_000 } }))
        .line,
    ).toBe("Your team is resting: back in 2h 10m.");
    expect(timeUntilLine(45 * 60_000)).toBe("in 45m");
    expect(timeUntilLine(3 * 3600_000)).toBe("in 3h");
    expect(timeUntilLine(20_000)).toBe("in under a minute");
    expect(timeUntilLine(-5)).toBe("any minute now");
  });

  it("knows when the first session is done", () => {
    expect(firstSessionComplete(SETTLED)).toBe(true);
    expect(firstSessionComplete(with_({ starter: { hatched: false, name: null } }))).toBe(false);
    expect(firstSessionComplete(with_({ progress: { ...SETTLED.progress, densTaken: 0 } }))).toBe(
      false,
    );
    expect(
      firstSessionComplete(with_({ progress: { ...SETTLED.progress, questsClaimed: 0 } })),
    ).toBe(false);
    expect(
      firstSessionComplete(with_({ progress: { ...SETTLED.progress, traderVisited: false } })),
    ).toBe(false);
    expect(firstSessionComplete(with_({ progress: { ...SETTLED.progress, logRead: false } }))).toBe(
      false,
    );
  });
});
