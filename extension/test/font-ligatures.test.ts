import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Pixelify's `liga` feature draws "fi"/"fl" as glyphs that read as "A"
// ("first" showed as "Arst"). Both sheets turn ligatures off for every element.
describe("pixel font ligatures", () => {
  for (const sheet of ["src/sidepanel.css", "src/hub/hub.css"]) {
    it(`${sheet} disables ligatures on every element`, () => {
      const css = readFileSync(new URL(`../${sheet}`, import.meta.url), "utf8");
      expect(css).toMatch(
        /\*,\s*\*::before,\s*\*::after\s*\{\s*font-variant-ligatures:\s*none\s*!important;/,
      );
    });
  }
});
