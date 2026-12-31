// "Floating part" scan for code-drawn features (tail tips, horns, whiskers...):
// builds solid 2x2 pixel blocks, joins them into components, and reports how
// many of each feature's pixels sit in the main body component (attached) vs
// another component (a visual island that reads as floating). Prints one line
// per feature on the first <count> wild creatures, labelled with the
// 100-random sheet cell rRcC. Flags every bad tail tip the owner saw, but also
// over-drawn side fins (their own outline splits the fill), so read it as a
// pointer to look at, not a verdict.
// Wild creatures carry no features while ENABLED_FEATURE_KINDS is empty
// (ADR-0046); then this prints nothing. Use dumpw.ts / pick() to test a kind.
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/diag/diag.ts [count=100] [seed]
import {
  FEATURE_SLOT_INDEX,
  type FeatureSlot,
  randomGenome,
  resolveGenome,
} from "../../../shared/src/index.ts";
import { atlas, N } from "./common.ts";

export function islands(codes: Int16Array, slots: Int8Array, slotIndex: number) {
  const fill = (i: number) => (codes[i] ?? -1) > 0;
  const solid = new Uint8Array(N * N);
  for (let y = 0; y < N - 1; y++) {
    for (let x = 0; x < N - 1; x++) {
      const i = y * N + x;
      if (fill(i) && fill(i + 1) && fill(i + N) && fill(i + N + 1)) solid[i] = 1;
    }
  }
  const comp = new Int32Array(N * N).fill(-1);
  const sizes: number[] = [];
  for (let i = 0; i < N * N; i++) {
    if (!solid[i] || (comp[i] ?? -1) >= 0) continue;
    const id = sizes.length;
    let n = 0;
    const stack = [i];
    comp[i] = id;
    for (let j = stack.pop(); j !== undefined; j = stack.pop()) {
      n++;
      const x = j % N;
      for (const k of [j - 1, j + 1, j - N, j + N]) {
        if (k < 0 || k >= N * N || Math.abs((k % N) - x) > 1) continue;
        if (solid[k] && (comp[k] ?? -1) < 0) {
          comp[k] = id;
          stack.push(k);
        }
      }
    }
    sizes.push(n);
  }
  const main = sizes.indexOf(Math.max(...sizes));
  let px = 0;
  let inMain = 0;
  let inOther = 0;
  for (let i = 0; i < N * N; i++) {
    if (slots[i] !== slotIndex) continue;
    if (fill(i)) px++;
    let m = false;
    let o = false;
    for (const b of [i, i - 1, i - N, i - N - 1]) {
      if (b < 0 || !solid[b] || Math.abs((b % N) - (i % N)) > 1) continue;
      if (comp[b] === main) m = true;
      else o = true;
    }
    if (m) inMain++;
    else if (o) inOther++;
  }
  return { px, inMain, inOther };
}

const count = Number(process.argv[2] ?? 100);
const seed = process.argv[3] ?? "wildweb";
for (let i = 0; i < count; i++) {
  const r = resolveGenome(randomGenome(`${seed}:${i}`), atlas);
  for (const [slot, feat] of Object.entries(r.genome.features ?? {})) {
    if (!feat) continue;
    const a = islands(r.render.codes, r.render.slots, FEATURE_SLOT_INDEX[slot as FeatureSlot]);
    const cell = `r${Math.floor(i / 10) + 1}c${(i % 10) + 1}`;
    console.log(`${cell} ${slot} ${feat.kind} s${feat.size}`, JSON.stringify(a));
  }
}
