import { describe, expect, it } from "vitest";
import {
  CREATURE_BASES,
  type CreatureGenome,
  founderGenome,
  genomeLooks,
  genomePalette,
  randomGenome,
  rgbToOklch,
  SHINY_COAT_HUES,
  SHINY_TRIM_MIN_CHROMA,
  SHINY_TRIM_NEUTRAL,
  shinyRamps,
} from "../src/index";

// ADR-0071: a Shiny's wings and markings never come out muddy. Every winged
// base (birds, and insect or membrane wings), as a founder and as wild
// creatures, at every place the coat search can start: no visible step of
// any channel lands in olive, khaki or mustard (hue 50 to 110) unless the coat
// itself is there, and a coloured marking or accent keeps a chroma floor.
const WINGED = [...CREATURE_BASES.values()]
  .filter(
    (b) =>
      b.type === "avian" || b.parts.wings?.kind === "insect" || b.parts.wings?.kind === "membrane",
  )
  .map((b) => b.id);
const olive = (h: number) => h >= 50 && h <= 110;
const near = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180) < 30;

function faults(g: CreatureGenome, label: string): string[] {
  const out: string[] = [];
  const plain = genomePalette({ ...g, shiny: false }).ramps;
  const redEyes = genomeLooks(g).some((l) => l.eyes === "red");
  for (let start = 0; start < SHINY_COAT_HUES.length; start++) {
    const ramps = shinyRamps(plain, start, redEyes);
    const coatHue = rgbToOklch(ramps[0][4]!).h;
    ramps.forEach((ramp, ch) => {
      if (ch === 2 && redEyes) return;
      const mid = rgbToOklch(ramp[4]!);
      const neutral = ch > 0 && rgbToOklch(plain[ch]![4]!).c < SHINY_TRIM_NEUTRAL;
      if (neutral) {
        if (mid.c > 0.04)
          out.push(`${label} s${start} ch${ch} neutral went coloured ${mid.c.toFixed(3)}`);
        return;
      }
      if (ch > 0 && mid.c < SHINY_TRIM_MIN_CHROMA - 0.01)
        out.push(`${label} s${start} ch${ch} dusty ${mid.c.toFixed(3)}`);
      // Steps 1-6 are the visible fill; the outer two are near-black and near-white.
      for (let s = 1; s <= 6; s++) {
        const o = rgbToOklch(ramp[s]!);
        if (o.c >= 0.03 && olive(o.h) && !near(o.h, coatHue))
          out.push(
            `${label} s${start} ch${ch} step${s} olive h${o.h.toFixed(0)} c${o.c.toFixed(3)}`,
          );
      }
    });
  }
  return out;
}

describe("Shiny wings and markings", () => {
  it("covers the winged bases", () => {
    for (const id of [
      "crag-eagle",
      "saffron-macaw",
      "jungle-toucan",
      "gilded-magpie",
      "glowmoth",
      "echo-bat",
      "fen-dragonfly",
    ])
      expect(WINGED).toContain(id);
  });

  it("stay clean on every winged founder at every coat hue", () => {
    expect(WINGED.flatMap((id) => faults(founderGenome(id), id))).toEqual([]);
  });

  it("stay clean on wild winged creatures at every coat hue", () => {
    const out: string[] = [];
    let n = 0;
    for (let i = 0; i < 1500 && n < 300; i++) {
      const g = randomGenome(`shiny-wings:${i}`);
      if (!WINGED.includes(g.body) && !(g.wings && WINGED.includes(g.wings))) continue;
      if (genomeLooks(g).some((l) => l.tint)) continue;
      n++;
      out.push(...faults(g, `${i} ${g.body}`));
    }
    expect(n).toBeGreaterThan(100);
    expect(out).toEqual([]);
  });
});
