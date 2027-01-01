import { describe, expect, it } from "vitest";
import {
  mergeVillages,
  PULSE_VILLAGES_MAX,
  type PulseVillage,
  parsePulse,
  parsePulseVillages,
  pulseVillages,
} from "../src/world";

// Migration 0128 (ADR-0531): the pulse carries the villages whose growth stage
// changed that hour as `state.villages: [[key, stage, fort], ...]`.

const SEED = "0123456789abcdef0123456789abcdef";
const KEY = "example.com";

function rawPulse(villages: unknown): unknown {
  return {
    hour: 499_092,
    seed: SEED,
    state: {
      v: 1,
      weather: { block: 166_364, seed: SEED, prev: SEED },
      day: { index: 20_795, seed: SEED },
      activity: { attempts: 0, catches: 0 },
      villages,
    },
  };
}

describe("pulse villages (C7)", () => {
  it("parses changed entries as key, stage and fort", () => {
    const pulse = parsePulse(
      rawPulse([
        [KEY, 2, 3],
        ["other.example", 1, 0],
      ]),
    );
    expect(pulse?.state.villages).toEqual([
      { key: KEY, stage: 2, fort: 3 },
      { key: "other.example", stage: 1, fort: 0 },
    ]);
  });

  it("leaves the state without villages when none are listed", () => {
    const pulse = parsePulse(rawPulse([]));
    expect(pulse).not.toBeNull();
    expect(pulse?.state.villages).toBeUndefined();
  });

  it("rejects the whole list when an entry is malformed", () => {
    expect(parsePulseVillages([["", 1, 0]])).toBeNull();
    expect(parsePulseVillages([[KEY, 4, 0]])).toBeNull();
    expect(parsePulseVillages([[KEY, 1, 6]])).toBeNull();
    expect(parsePulseVillages([[KEY, 1.5, 0]])).toBeNull();
    expect(parsePulseVillages([[KEY, 1]])).toBeNull();
    expect(parsePulseVillages(["example.com"])).toBeNull();
    expect(parsePulseVillages({ key: KEY })).toBeNull();
    expect(parsePulse(rawPulse([[KEY, 9, 0]]))?.state.villages).toBeUndefined();
  });

  it("never accepts a wild den key: only chartered sites carry a stage", () => {
    const wild = `wilds:jungle:${"a".repeat(64)}`;
    expect(parsePulseVillages([[wild, 1, 0]])).toBeNull();
  });

  it("caps the list at the pulse's 64 entries", () => {
    const full = Array.from({ length: PULSE_VILLAGES_MAX }, (_, i) => [`site${i}.example`, 1, 0]);
    expect(parsePulseVillages(full)).toHaveLength(PULSE_VILLAGES_MAX);
    expect(parsePulseVillages([...full, ["one-too-many.example", 1, 0]])).toBeNull();
  });

  it("merges changed entries onto the villages a client already knows", () => {
    const known: Record<string, PulseVillage> = {
      "old.example": { key: "old.example", stage: 1, fort: 2 },
      [KEY]: { key: KEY, stage: 0, fort: 0 },
    };
    const merged = mergeVillages(known, [{ key: KEY, stage: 2, fort: 1 }]);
    expect(merged["old.example"]).toEqual({ key: "old.example", stage: 1, fort: 2 });
    expect(merged[KEY]).toEqual({ key: KEY, stage: 2, fort: 1 });
    expect(known[KEY]?.stage).toBe(0);
  });

  it("reads no villages from a pulse without them or from no pulse", () => {
    expect(pulseVillages(null)).toEqual([]);
    expect(pulseVillages(parsePulse(rawPulse(undefined)))).toEqual([]);
    expect(pulseVillages(parsePulse(rawPulse([[KEY, 3, 5]])))).toEqual([
      { key: KEY, stage: 3, fort: 5 },
    ]);
  });
});
