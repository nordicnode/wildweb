import { describe, expect, it } from "vitest";
import {
  type CreatureGenome,
  creatureRng,
  genomePalette,
  randomGenome,
  rgbToOklch,
  SHINY_MIN_CHROMA,
} from "../src/index";

// ADR-0060: a Shiny's coat turns too, so even a creature that is mostly coat
// (pale, grey, few markings) never reads as plain.
describe("Shiny coat", () => {
  it("moves the coat colour visibly on every one of 300 wild creatures", () => {
    for (let i = 0; i < 300; i++) {
      const g = randomGenome(creatureRng(`shiny:${i}`)) as CreatureGenome;
      const plain = genomePalette({ ...g, shiny: false }).ramps[0][4]!;
      const shiny = genomePalette({ ...g, shiny: true }).ramps[0][4]!;
      const a = rgbToOklch(plain);
      const b = rgbToOklch(shiny);
      // OKLab distance between the two mid coat colours.
      const ax = a.c * Math.cos((a.h * Math.PI) / 180);
      const ay = a.c * Math.sin((a.h * Math.PI) / 180);
      const bx = b.c * Math.cos((b.h * Math.PI) / 180);
      const by = b.c * Math.sin((b.h * Math.PI) / 180);
      const d = Math.hypot(a.l - b.l, ax - bx, ay - by);
      expect(d, `creature ${i}`).toBeGreaterThan(0.06);
      expect(b.c, `creature ${i} chroma`).toBeGreaterThanOrEqual(SHINY_MIN_CHROMA - 0.02);
    }
  });
});
