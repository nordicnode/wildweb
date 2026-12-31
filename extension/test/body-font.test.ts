import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// ADR-0064: Jersey 10 (bundled, OFL) sets sentences in the side panel and Hub;
// Silkscreen keeps headings, labels and buttons.
const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

describe("Jersey 10 body font", () => {
  it("is bundled with its OFL credit", () => {
    expect(existsSync(new URL("../public/fonts/Jersey10-Regular.ttf", import.meta.url))).toBe(true);
    const ofl = read("public/fonts/OFL.txt");
    expect(ofl).toContain("Jersey 10: Copyright 2023 The Soft Type Project Authors");
    expect(ofl).toContain("SIL OPEN FONT LICENSE Version 1.1");
  });

  for (const sheet of ["src/sidepanel.css", "src/hub/hub.css"]) {
    it(`${sheet} declares it and sets it on body`, () => {
      const css = read(sheet);
      expect(css).toMatch(
        /@font-face\s*\{\s*font-family:\s*Jersey10;\s*src:\s*url\("\/fonts\/Jersey10-Regular\.ttf"\)/,
      );
      const body = /(?:^|\n)(?:html,\s*)?body\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
      expect(body).toMatch(/font:\s*\d+px\s*\/\s*1\.3\s+Jersey10/);
      // Jersey 10 sets small: never below 16px for body text.
      expect(Number(/font:\s*(\d+)px/.exec(body)?.[1])).toBeGreaterThanOrEqual(16);
      expect(css).not.toMatch(/\d+px Pixelify/);
    });
  }

  it("keeps Silkscreen on side-panel headings and buttons", () => {
    const css = read("src/sidepanel.css");
    for (const sel of ["h1", "h2", "h3", "button"]) {
      const rule = new RegExp(`(?:^|\\n)${sel}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
      expect(rule).toMatch(/Silkscreen/);
    }
  });
});
