import { TRAIT_SOURCES_TEXT, traitLine } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { hasTrait, traitCardLine, traitHowTo } from "../src/trait-view";

describe("trait card view (ADR-0290)", () => {
  it("shows a creature's trait as one line, and says how to earn one when it has none", () => {
    expect(traitCardLine("warden")).toBe(traitLine("warden"));
    expect(traitCardLine(null)).toContain("No trait yet.");
    expect(traitCardLine(undefined)).toContain("No trait yet.");
    expect(traitCardLine("not-a-trait")).toContain("No trait yet.");
  });

  it("knows whether a creature carries a trait", () => {
    expect(hasTrait({ trait: "warden" })).toBe(true);
    expect(hasTrait({ trait: null })).toBe(false);
    expect(hasTrait({ trait: "" })).toBe(false);
    expect(hasTrait({})).toBe(false);
  });

  it("states where traits come from in plain words", () => {
    expect(traitHowTo()).toBe(TRAIT_SOURCES_TEXT);
  });
});
