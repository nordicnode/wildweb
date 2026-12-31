// Print one creature from a feature-kind row of the "new parts" sheet: the
// resolved genome (with features and repairs) and the sprite as ASCII.
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/diag/dumpw.ts <feature-kind> <column 0-4>
// Kinds are the keys of FEATURE_RULES in shared/src/creature-features.ts.
import { type FeatureKind, resolveGenome } from "../../../shared/src/index.ts";
import { asciiSprite, atlas, pick } from "./common.ts";

const kind = process.argv[2] as FeatureKind;
const col = Number(process.argv[3] ?? 0);
const g = pick(kind)[col];
if (!g) {
  console.error(`no creature at column ${col} for kind ${kind}`);
  process.exit(1);
}
const r = resolveGenome(g, atlas);
const { body, head, crest, wings, tail, variants, mutations, pattern, features } = r.genome;
console.log(
  JSON.stringify({
    body,
    head,
    crest,
    wings,
    tail,
    variants,
    mutations,
    pattern,
    features,
    repairs: r.repairs,
  }),
);
console.log(asciiSprite(r.render.codes, r.render.slots));
