// Shared helpers for the creature scan scripts in this folder (see README.md).
import {
  type CreatureGenome,
  FEATURE_RULES,
  type FeatureKind,
  featureAllowed,
  randomGenome,
  setFeature,
} from "../../../shared/src/index.ts";
import { loadAtlas } from "../debug-creatures.ts";

/** Sprite side in pixels. */
export const N = 48;

/** The bundled parts atlas, decoded once. */
export const atlas = loadAtlas();

/**
 * One character per sprite pixel: "." empty, "#" outline, else the part-slot
 * index (0-9, A-J) that drew the pixel, "?" when no slot owns it.
 */
export function asciiSprite(codes: Int16Array, slots: Int8Array): string {
  const lines: string[] = [];
  for (let y = 0; y < N; y++) {
    let line = "";
    for (let x = 0; x < N; x++) {
      const c = codes[y * N + x] ?? -1;
      const s = slots[y * N + x] ?? -1;
      line += c < 0 ? "." : c === 0 ? "#" : s >= 0 ? ("0123456789ABCDEFGHIJ"[s] ?? "?") : "?";
    }
    lines.push(line);
  }
  return lines.join("\n");
}

/**
 * The genomes the "new parts" sheet (procedural-new-parts.png from
 * preview-creatures.ts) tries for `kind`: different bodies that allow the kind,
 * sizes 1,2,0,1,2. Same seeds as that sheet, but BEFORE the quality gate, so
 * column numbers match the sheet only when the gate kept every one.
 */
export function pick(kind: FeatureKind, seed = "wildweb"): CreatureGenome[] {
  const rule = FEATURE_RULES[kind];
  const row: CreatureGenome[] = [];
  const bodies = new Set<string>();
  for (let j = 0; j < 400 && row.length < 5; j++) {
    const g = randomGenome(`${seed}:np:${kind}:${j}`);
    delete g.features;
    if (bodies.has(g.body) || !featureAllowed(g, kind)) continue;
    setFeature(g, rule.slot, { kind, size: [1, 2, 0, 1, 2][row.length] ?? 0 });
    bodies.add(g.body);
    row.push(g);
  }
  return row;
}
