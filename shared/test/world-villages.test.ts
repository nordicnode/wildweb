import { describe, expect, it } from "vitest";
import {
  mergeVillages,
  PULSE_VILLAGES_MAX,
  type PulseVillage,
  parsePulse,
  parsePulseVillages,
  pulseVillages,
} from "../src/world";

// Migration 0128 (ADR-0530, ADR-0531): the pulse carries the villages whose
// growth stage changed that hour as `state.villages: [[id, stage, fort], ...]`,
// where `id` is the site-free village token (16 hex), never a site key.

const SEED = "0123456789abcdef0123456789abcdef";
// sha256("wildweb:village:v1:example.com") first 16 hex, pinned by the SQL test.
const ID_A = "9f2c1a7b4d8e6035";
const ID_B = "3b7e5c1d9a2f4860";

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
  it("parses changed entries as village id, stage and fort", () => {
    const pulse = parsePulse(
      rawPulse([
        [ID_A, 2, 3],
        [ID_B, 1, 0],
      ]),
    );
    expect(pulse?.state.villages).toEqual([
      { id: ID_A, stage: 2, fort: 3 },
      { id: ID_B, stage: 1, fort: 0 },
    ]);
  });

  it("leaves the state without villages when none are listed", () => {
    const pulse = parsePulse(rawPulse([]));
    expect(pulse).not.toBeNull();
    expect(pulse?.state.villages).toBeUndefined();
  });

  it("rejects the whole list when an entry is malformed", () => {
    expect(parsePulseVillages([["", 1, 0]])).toBeNull();
    expect(parsePulseVillages([[ID_A, 4, 0]])).toBeNull();
    expect(parsePulseVillages([[ID_A, 1, 6]])).toBeNull();
    expect(parsePulseVillages([[ID_A, 1.5, 0]])).toBeNull();
    expect(parsePulseVillages([[ID_A, 1]])).toBeNull();
    expect(parsePulseVillages(["example.com"])).toBeNull();
    expect(parsePulseVillages({ id: ID_A })).toBeNull();
    expect(parsePulse(rawPulse([[ID_A, 9, 0]]))?.state.villages).toBeUndefined();
  });

  it("never accepts a site key or a wild den key: only the 16-hex village token", () => {
    expect(parsePulseVillages([["example.com", 1, 0]])).toBeNull();
    expect(parsePulseVillages([["wilds:jungle:aaaa", 1, 0]])).toBeNull();
    expect(parsePulseVillages([[`wilds:${"a".repeat(64)}`, 1, 0]])).toBeNull();
    expect(parsePulseVillages([[ID_A.toUpperCase(), 1, 0]])).toBeNull();
  });

  it("caps the list at the pulse's 64 entries", () => {
    const full = Array.from({ length: PULSE_VILLAGES_MAX }, (_, i) => [
      i.toString(16).padStart(16, "0"),
      1,
      0,
    ]);
    expect(parsePulseVillages(full)).toHaveLength(PULSE_VILLAGES_MAX);
    expect(parsePulseVillages([...full, [ID_A, 1, 0]])).toBeNull();
  });

  it("merges changed entries onto the villages a client already knows", () => {
    const known: Record<string, PulseVillage> = {
      [ID_B]: { id: ID_B, stage: 1, fort: 2 },
      [ID_A]: { id: ID_A, stage: 0, fort: 0 },
    };
    const merged = mergeVillages(known, [{ id: ID_A, stage: 2, fort: 1 }]);
    expect(merged[ID_B]).toEqual({ id: ID_B, stage: 1, fort: 2 });
    expect(merged[ID_A]).toEqual({ id: ID_A, stage: 2, fort: 1 });
    expect(known[ID_A]?.stage).toBe(0);
  });

  it("reads no villages from a pulse without them or from no pulse", () => {
    expect(pulseVillages(null)).toEqual([]);
    expect(pulseVillages(parsePulse(rawPulse(undefined)))).toEqual([]);
    expect(pulseVillages(parsePulse(rawPulse([[ID_A, 3, 5]])))).toEqual([
      { id: ID_A, stage: 3, fort: 5 },
    ]);
  });
});
