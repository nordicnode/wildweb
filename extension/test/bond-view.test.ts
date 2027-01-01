import { describe, expect, it } from "vitest";
import { bondCardLine, bondHowTo, namedTitle } from "../src/bond-view";

describe("creature card bond text (ADR-0175)", () => {
  it("shows the bond, its tier and what is left to the next one", () => {
    expect(bondCardLine({ bond: 0 })).toBe("Bond 0 · New companion (10 to Warming up)");
    expect(bondCardLine({ bond: 34 })).toBe("Bond 34 · Trusted (26 to Devoted)");
    expect(bondCardLine({ bond: 100 })).toBe("Bond 100 · Inseparable");
    expect(bondCardLine({})).toBe("Bond 0 · New companion (10 to Warming up)");
  });

  it("prefers the nickname over the species name, and falls back when it is empty", () => {
    expect(namedTitle({ nickname: "Pip" }, "Bognewt")).toBe("Pip");
    expect(namedTitle({ nickname: "   " }, "Bognewt")).toBe("Bognewt");
    expect(namedTitle({ nickname: null }, "Bognewt")).toBe("Bognewt");
    expect(namedTitle({}, "Bognewt")).toBe("Bognewt");
  });

  it("explains in plain words how bond grows", () => {
    expect(bondHowTo()).toContain("guard a den together");
    expect(bondHowTo()).toContain("never drops below");
  });
});
