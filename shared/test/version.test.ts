import { describe, expect, it } from "vitest";
import { GAME_VERSION } from "../src/index";

describe("shared package", () => {
  it("exposes a semver game version", () => {
    expect(GAME_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
