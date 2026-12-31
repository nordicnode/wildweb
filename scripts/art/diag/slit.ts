// Scan for "vertical black bars": a 1 px EMPTY column with creature pixels on
// both sides, outlined on both sides, running down >= 4 rows (the head|body or
// tail|body seam the owner reported on 2026-12-30). Prints how many of the
// first <count> wild creatures have one and up to 30 examples as
// index:runLength:leftSlot|rightSlot. Natural gaps (between legs, beak halves)
// also show up; head|body and tail|body pairs are the real faults.
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/diag/slit.ts [count=2000] [seed]
import { PART_SLOTS, randomGenome, resolveGenome } from "../../../shared/src/index.ts";
import { atlas, N } from "./common.ts";

export function slits(codes: Int16Array): { best: number; at: number } {
  const filled = (i: number) => (codes[i] ?? -1) >= 0;
  const mark = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 1; x < N - 1; x++) {
      const i = y * N + x;
      if (!filled(i) && filled(i - 1) && filled(i + 1)) mark[i] = 1;
    }
  }
  let best = 0;
  let at = -1;
  for (let x = 1; x < N - 1; x++) {
    let run = 0;
    for (let y = 0; y < N; y++) {
      if (mark[y * N + x]) {
        run++;
        if (run > best) {
          best = run;
          at = y * N + x;
        }
      } else run = 0;
    }
  }
  return { best, at };
}

const count = Number(process.argv[2] ?? 2000);
const seed = process.argv[3] ?? "wildweb";
let hits = 0;
const examples: string[] = [];
for (let i = 0; i < count; i++) {
  const r = resolveGenome(randomGenome(`${seed}:${i}`), atlas);
  const s = slits(r.render.codes);
  if (s.best < 4) continue;
  hits++;
  if (examples.length < 30) {
    const left = PART_SLOTS[r.render.slots[s.at - 1] ?? -1] ?? "?";
    const right = PART_SLOTS[r.render.slots[s.at + 1] ?? -1] ?? "?";
    examples.push(`${i}:${s.best}:${left}|${right}`);
  }
}
console.log(`${hits} of ${count} have a slit >= 4 rows`);
console.log(examples.join(" "));
