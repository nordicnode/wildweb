import { BLIGHT, ENCOUNTER, ENERGY } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import type { Creature } from "../src/api";
import {
  allKnockedOut,
  awayNotice,
  blightTraitText,
  energyStatus,
  knockedOutGuards,
  koWatchFrom,
  nextHourText,
  noSpawnText,
  pulseWaitingText,
  restingCreatures,
  WHILE_THEY_REST,
} from "../src/panel-state";

const NOW = Date.UTC(2027, 0, 1, 12, 10);
const MIN = 60_000;
const HOUR = 60 * MIN;

function creature(id: string, overrides: Partial<Creature> = {}): Creature {
  return {
    id,
    ownerId: "u",
    speciesId: "bognewt",
    stats: { vigor: 1, bite: 1, guard: 1, wits: 1 },
    care: 0,
    careDay: null,
    status: "home",
    koUntil: null,
    createdAt: new Date(NOW).toISOString(),
    ...overrides,
  };
}

const ko = (id: string, ms: number, extra: Partial<Creature> = {}) =>
  creature(id, { status: "ko", koUntil: new Date(NOW + ms).toISOString(), ...extra });

describe("blight trait text (ADR-0108)", () => {
  it("shows care progress for a Blighted creature and Cleansed once purified", () => {
    expect(blightTraitText(creature("a", { blighted: true, blightCareDays: 3 }))).toBe(
      "(Blighted, 3 of 7 days tended)",
    );
    expect(blightTraitText(creature("b", { blighted: true }))).toBe(
      "(Blighted, 0 of 7 days tended)",
    );
    expect(blightTraitText(creature("c", { cleansed: true, blightCareDays: 7 }))).toBe("Cleansed");
    expect(blightTraitText(creature("d"))).toBeNull();
    expect(blightTraitText(creature("e", { blighted: true, blightCareDays: 99 }))).toBe(
      `(Blighted, ${BLIGHT.careDays} of ${BLIGHT.careDays} days tended)`,
    );
    expect(BLIGHT.careDays).toBe(7);
  });
});

describe("energy status", () => {
  it("shows when the next point and a full bar arrive", () => {
    const status = energyStatus(
      { energy: 0, energyUpdatedAt: new Date(NOW - 5 * MIN).toISOString() },
      NOW,
    );
    expect(status.energy).toBe(0);
    expect(status.nextInMs).toBe(15 * MIN);
    expect(status.fullInMs).toBe(15 * MIN + (ENERGY.cap - 1) * ENERGY.regenMs);
    expect(status.text).toBe("Out of energy · +1 in 15m · full in 3h 55m");
  });

  it("counts regen since the last update and reports full", () => {
    const partial = energyStatus(
      { energy: 3, energyUpdatedAt: new Date(NOW - 45 * MIN).toISOString() },
      NOW,
    );
    expect(partial.energy).toBe(5);
    expect(partial.text).toBe(`Energy 5/${ENERGY.cap} · +1 in 15m`);
    const full = energyStatus({ energy: 12, energyUpdatedAt: new Date(NOW).toISOString() }, NOW);
    expect(full).toMatchObject({ nextInMs: null, fullInMs: null, text: "Energy 12/12 · full" });
  });
});

describe("empty states", () => {
  it("explains the wait for the new hour in plain words", () => {
    expect(pulseWaitingText()).toContain("The hour has just turned");
    expect(pulseWaitingText()).not.toMatch(/pulse|null|error/i);
  });

  it("says when a new spawn may appear", () => {
    expect(noSpawnText(NOW)).toContain("in 50m");
    expect(ENCOUNTER.slotMs).toBe(HOUR);
  });

  it("keeps the minutes in half-hour time zones (task #22)", () => {
    const before = process.env.TZ;
    try {
      // Next slot is 13:00 UTC, which is 6:30 pm in Kolkata (UTC+5:30):
      // dropping the minutes would send the player half an hour early.
      process.env.TZ = "Asia/Kolkata";
      expect(nextHourText(NOW)).toBe("6:30 pm");
      expect(noSpawnText(NOW)).toContain("come back at 6:30 pm");
      // A whole-hour zone still reads as a plain hour.
      process.env.TZ = "America/Los_Angeles";
      expect(nextHourText(NOW)).toBe("5 am");
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it("detects a fully knocked-out team, but not one with a guard or a healthy creature", () => {
    expect(allKnockedOut([], NOW)).toBe(false);
    expect(allKnockedOut([ko("a", HOUR), ko("b", 2 * HOUR)], NOW)).toBe(true);
    expect(allKnockedOut([ko("a", HOUR), creature("b")], NOW)).toBe(false);
    expect(allKnockedOut([ko("a", HOUR), creature("b", { status: "posted" })], NOW)).toBe(false);
    // A KO whose time has passed reads as healthy.
    expect(allKnockedOut([ko("a", -1)], NOW)).toBe(false);
  });

  it("lists the five things to do while the team rests", () => {
    expect(WHILE_THEY_REST.map((i) => i.id)).toEqual(["catch", "scout", "explore", "dex", "tend"]);
  });

  it("sorts resting creatures by recovery and includes their tend state", () => {
    const rows = restingCreatures(
      [
        ko("late", 5 * HOUR),
        ko("soon", HOUR, { koTends: 1, lastTendedAt: new Date(NOW - 10 * MIN).toISOString() }),
        creature("fine"),
      ],
      NOW,
    );
    expect(rows.map((r) => r.id)).toEqual(["soon", "late"]);
    expect(rows[0]?.tend).toMatchObject({ canTend: false, reason: "tend_cooldown" });
    expect(rows[1]?.tend).toEqual({ canTend: true, tendsLeft: 4 });
    expect(koWatchFrom([ko("a", HOUR)], NOW)).toEqual([
      { id: "a", name: "Bognewt", koUntil: NOW + HOUR },
    ]);
  });

  it("notices guards knocked out while the panel was closed", () => {
    const names = knockedOutGuards(
      ["a", "b"],
      [ko("a", HOUR), creature("b", { status: "posted" })],
      NOW,
    );
    expect(names).toEqual(["Bognewt"]);
    expect(awayNotice(names)).toContain("Bognewt lost a den fight");
    expect(awayNotice(["x", "y"])).toContain("2 of your guards");
    expect(awayNotice([])).toBeNull();
  });
});
