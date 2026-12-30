import { describe, expect, it } from "vitest";
import { KO_RECOVERY_MS } from "../src/constants";
import { MIN_TENDED_KO_MS, TEND, tendedKoUntil, tendStateAt } from "../src/tend";

const NOW = Date.UTC(2027, 0, 1, 12);
const HOUR = 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

describe("tend rules (ADR-0036)", () => {
  it("caps the total cut at 2h, so an 8h KO lasts at least 6h", () => {
    expect(TEND.cutMs * TEND.maxPerKo).toBe(2 * HOUR);
    expect(MIN_TENDED_KO_MS).toBe(KO_RECOVERY_MS - 2 * HOUR);
    expect(MIN_TENDED_KO_MS).toBe(6 * HOUR);
  });

  it("allows a tend on a recovering creature that was never tended", () => {
    expect(tendStateAt({ status: "ko", koUntil: iso(NOW + 5 * HOUR) }, NOW)).toEqual({
      canTend: true,
      tendsLeft: 4,
    });
  });

  it("refuses healthy, posted and already-recovered creatures", () => {
    expect(tendStateAt({ status: "home", koUntil: null }, NOW).reason).toBe("not_ko");
    expect(tendStateAt({ status: "posted", koUntil: null }, NOW).reason).toBe("not_ko");
    expect(tendStateAt({ status: "ko", koUntil: iso(NOW - 1) }, NOW).reason).toBe("not_ko");
    expect(tendStateAt({ status: "ko", koUntil: null }, NOW).reason).toBe("not_ko");
  });

  it("waits an hour between tends and reports when the next one opens", () => {
    const state = tendStateAt(
      {
        status: "ko",
        koUntil: iso(NOW + 5 * HOUR),
        koTends: 1,
        lastTendedAt: iso(NOW - 20 * 60_000),
      },
      NOW,
    );
    expect(state).toEqual({
      canTend: false,
      reason: "tend_cooldown",
      tendsLeft: 3,
      nextTendAt: NOW + 40 * 60_000,
    });
    expect(
      tendStateAt(
        { status: "ko", koUntil: iso(NOW + 5 * HOUR), koTends: 1, lastTendedAt: iso(NOW - HOUR) },
        NOW,
      ).canTend,
    ).toBe(true);
  });

  it("stops after four tends on one KO", () => {
    expect(
      tendStateAt(
        { status: "ko", koUntil: iso(NOW + 5 * HOUR), koTends: 4, lastTendedAt: null },
        NOW,
      ).reason,
    ).toBe("tend_cap");
  });

  it("never pushes the KO end before now", () => {
    expect(tendedKoUntil(NOW + 2 * HOUR, NOW)).toBe(NOW + 90 * 60_000);
    expect(tendedKoUntil(NOW + 10 * 60_000, NOW)).toBe(NOW);
  });
});
