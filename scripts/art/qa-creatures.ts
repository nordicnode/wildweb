// Quality report for procedurally composed creatures (ADR-0039):
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/qa-creatures.ts [genomes=10000] [sample=2000]
// Draws `genomes` random wild creatures through the quality gate (resolveGenome)
// and prints: creatures that still have a fault after repair (must be 0), the
// repair rate, founder-parts fallbacks, which faults the gate repaired, creatures
// off the ground line, and the near-duplicate rate over `sample` creatures.
// Requires ImageMagick 7 (`magick`).

import {
  creatureFaults,
  GROUND_ROW,
  genomeToRecipe,
  isNearDuplicate,
  randomGenome,
  renderCreature,
  resolveGenome,
  spriteHash,
} from "../../shared/src/index.ts";
import { loadAtlas } from "./debug-creatures.ts";

const N = Number(process.argv[2] ?? 10_000);
const SAMPLE = Number(process.argv[3] ?? 2_000);
const atlas = loadAtlas();

let faulty = 0;
let repaired = 0;
let founder = 0;
let offGround = 0;
const repairedFaults = new Map<string, number>();
for (let i = 0; i < N; i++) {
  const genome = randomGenome(`qa:${i}`);
  const first = creatureFaults(genome, renderCreature(genomeToRecipe(genome), atlas), atlas);
  for (const f of first) {
    const key = `${f.kind}:${f.slot ?? "-"}`;
    repairedFaults.set(key, (repairedFaults.get(key) ?? 0) + 1);
  }
  const r = resolveGenome(genome, atlas);
  if (creatureFaults(r.genome, r.render, atlas).length > 0) faulty++;
  if (r.repairs.length > 0) repaired++;
  if (r.repairs.includes("founder parts")) founder++;
  if (r.render.bounds[3] !== GROUND_ROW) offGround++;
}

const hashes = Array.from({ length: SAMPLE }, (_, i) =>
  spriteHash(resolveGenome(randomGenome(`uniq:${i}`), atlas).render),
);
const dup = new Set<number>();
for (let i = 0; i < SAMPLE; i++) {
  for (let j = i + 1; j < SAMPLE; j++) {
    if (isNearDuplicate(hashes[i] as never, hashes[j] as never)) {
      dup.add(i);
      dup.add(j);
    }
  }
}

const pct = (n: number, d: number) => `${((100 * n) / d).toFixed(2)}%`;
console.log(`genomes: ${N}`);
console.log(`faults after the gate: ${faulty}`);
console.log(`repaired: ${repaired} (${pct(repaired, N)})`);
console.log(`founder-parts fallback: ${founder} (${pct(founder, N)})`);
console.log(`off the ground line (row ${GROUND_ROW}): ${offGround}`);
console.log(`near-duplicates: ${dup.size} of ${SAMPLE} (${pct(dup.size, SAMPLE)})`);
console.log(
  "faults the gate repaired:",
  [...repairedFaults.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v}`)
    .join(", "),
);
