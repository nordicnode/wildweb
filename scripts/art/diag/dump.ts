// Print one wild creature as text: its genome, the gate's repairs, the parts it
// was built from, then the 48x48 sprite as ASCII (see asciiSprite in common.ts).
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/diag/dump.ts <index> [seed]
// <index> is the N in randomGenome(`${seed}:${N}`) (seed defaults to "wildweb");
// on the 100-random sheet, row r column c is index (r-1)*10 + (c-1).
import { randomGenome, resolveGenome } from "../../../shared/src/index.ts";
import { asciiSprite, atlas } from "./common.ts";

const index = Number(process.argv[2] ?? 0);
const seed = process.argv[3] ?? "wildweb";
const genome = randomGenome(`${seed}:${index}`);
const r = resolveGenome(genome, atlas);
console.log(JSON.stringify(genome));
console.log(
  JSON.stringify({
    repairs: r.repairs,
    parts: r.render.layout.parts.map((p) => [p.slot, p.base, p.img.w, p.img.h]),
  }),
);
console.log(asciiSprite(r.render.codes, r.render.slots));
