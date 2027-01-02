import { describe, expect, it } from "vitest";
import { GAME_ERROR_COPY } from "../src/error-copy";
import { giftCount, giftNotice } from "../src/gifting";

describe("gifting copy (ADR-0575)", () => {
  it("clamps the count to the cap and what is held", () => {
    expect(giftCount(3, 8)).toBe(3);
    expect(giftCount(9, 8)).toBe(5);
    expect(giftCount(4, 2)).toBe(2);
    expect(giftCount(0, 8)).toBe(1);
  });

  it("explains a full recipient bag in plain words", () => {
    expect(GAME_ERROR_COPY.recipient_full).toBe(
      "Their bag is full of that material. Nothing was sent.",
    );
  });

  it("says what was sent and when the next gift opens", () => {
    expect(giftNotice("Bo", "Peat", 3)).toBe(
      "Gift sent: 3 Peat to Bo. You can gift again tomorrow.",
    );
  });
});
