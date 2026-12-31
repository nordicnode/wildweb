import { describe, expect, it } from "vitest";
import {
  genomeLooks,
  genomePalette,
  randomGenome,
  rgbToOklch,
  SHINY_COAT_L,
  shinyCoatFault,
} from "../src/index";

// ADR-0060: a Shiny's coat turns too, so even a creature that is mostly coat
// never reads as plain, and the turn never lands muddy, washed out or in
// Frost/Spectral territory. A second colour variant (Frost, Albino...) tints
// on top by design; the glints stay the tell there, so those are left out.
describe("Shiny coat", () => {
  it("is never plain, muddy, washed or Frost-like on 1000 wild creatures", () => {
    const faults: string[] = [];
    let checked = 0;
    for (let i = 0; i < 1000; i++) {
      const g = randomGenome(`shiny:${i}`);
      if (genomeLooks(g).some((l) => l.tint)) continue;
      checked++;
      const plain = genomePalette({ ...g, shiny: false }).ramps[0][4]!;
      const shiny = genomePalette({ ...g, shiny: true }).ramps[0][4]!;
      const f = shinyCoatFault(shiny, plain);
      if (f) faults.push(`${i} ${g.body} ${f}`);
      const l = rgbToOklch(shiny).l;
      expect(l).toBeGreaterThanOrEqual(SHINY_COAT_L[0] - 0.01);
      expect(l).toBeLessThanOrEqual(SHINY_COAT_L[1] + 0.01);
    }
    expect(checked).toBeGreaterThan(900);
    expect(faults).toEqual([]);
  });
});
