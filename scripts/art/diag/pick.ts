// List the genomes the "new parts" sheet tries for one feature kind (before the
// gate), with whether the gate kept the feature, so a sheet cell can be traced
// to its genome. See dumpw.ts to print one as ASCII.
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/diag/pick.ts <feature-kind>
import { FEATURE_RULES, type FeatureKind, resolveGenome } from "../../../shared/src/index.ts";
import { atlas, pick } from "./common.ts";

const kind = process.argv[2] as FeatureKind;
if (!(kind in FEATURE_RULES)) {
  console.error(`unknown kind; one of: ${Object.keys(FEATURE_RULES).join(", ")}`);
  process.exit(1);
}
const slot = FEATURE_RULES[kind].slot;
for (const [col, g] of pick(kind).entries()) {
  const r = resolveGenome(g, atlas);
  const kept = r.genome.features?.[slot]?.kind === kind;
  console.log(col, kept ? "kept" : "dropped", g.body, g.head, JSON.stringify(r.repairs));
}
