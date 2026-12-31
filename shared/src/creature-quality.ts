import {
  CREST_MAX_OFF_HEAD,
  type CreatureRender,
  crestOffHead,
  EXTRA_SLOT_INDEX,
  effectiveShape,
  FEATURE_SLOT_INDEX,
  featureSlotOf,
  genomeToRecipe,
  headOnTop,
  islands,
  isUprightBody,
  MARK_SLOT_INDEX,
  type RgbaImage,
  renderCreature,
  SHELL_BODIES,
  SHELL_HEAD_MAX_ON_TOP,
} from "./creature-compose";
import { familyCheck, limbStanceMatch } from "./creature-families";
import { FEATURE_SLOTS, type FeatureSlot } from "./creature-features";
import {
  type AnyShapeGene,
  type CreatureGenome,
  checkLimbPair,
  checkSlot,
  compatibleParts,
  founderGenome,
  GENOME_SLOTS,
  type GenomeSlot,
  genomeMorph,
  harmonizePalette,
  keepsOwnPart,
  paletteHarmony,
  repairGenome,
  setFeature,
  slotRequired,
} from "./creature-genome";
import { CREATURE_PARTS, getBase } from "./creature-parts";
import { PART_SLOTS, type PartSlot } from "./creature-skeleton";

// Quality gate for composed creatures (ADR-0039): what counts as broken, a
// quality score, a deterministic repair that swaps offending parts until the
// creature passes, and perceptual hashes for near-duplicate checks. The
// composer never shows a genome that fails the gate: `resolveGenome` repairs
// it first (and the parts tables are tuned so that this is rare).

export type FaultKind =
  | "island" // a part not connected to the silhouette
  | "detached" // a part the layout could not attach to its parent
  | "feet" // a legged creature with no foot on the ground line
  | "overlap" // two parts that should not overlap, stacked
  | "margin" // the creature touches the frame edge
  | "shape" // silhouette coherence below threshold
  | "head" // the head does not touch the body in the final sprite
  | "shell-head" // a foreign head riding on top of a shell / dome body
  | "crescent" // an upright legless body without the tail drawn for it
  | "crest" // a foreign crest draped over the back instead of on the head
  | "neck" // a head joined to its body by a hair-thin neck
  | "tail-low" // a foreign tail hanging to the ground among the legs, read as a leg
  | "hip-bar" // a bare stretch of leg top hanging in the air, not under the body (ADR-0061)
  | "box-head" // a foreign head cut square: a long flat underside and a long flat wall (ADR-0061)
  | "seam" // a foreign head or tail split from the body by an empty slit (a dark bar)
  | "family" // a part from an animal family the body does not take (ADR-0047)
  | "split" // a code-drawn part that reads as a separate blob on the 48 px sprite
  | "head-size" // a foreign head out of scale with the body it sits on
  | "tail-size" // a foreign tail out of scale with the body
  | "missing" // a stored genome without a part its body needs (a ray's tail)
  | "mark" // a variant mark (crown, shard, sprout) not attached to the creature (ADR-0048)
  | "small"; // drawn much smaller than its body's founder (a ray without its tail)

/** A feature anchor's fault slot (ADR-0045), e.g. `feature:top`. */
export type FeatureFaultSlot = `feature:${FeatureSlot}`;
export type Fault = { kind: FaultKind; slot: PartSlot | "extra" | FeatureFaultSlot | null };

/** Thresholds the QA suite enforces (shared/test/creature-quality.test.ts). */
export const QUALITY_THRESHOLDS = {
  /** Silhouette coherence (main island share minus spur pixels), 0..1. */
  coherence: 0.82,
  /** Largest own-pixel overlap of two non-adjacent parts, as a share of the smaller. */
  overlap: 0.45,
  /** Palette harmony, 0..1 (see paletteHarmony). */
  harmony: 0.5,
  /** Weighted total (0.5 coherence + 0.25 non-overlap + 0.25 harmony). */
  total: 0.7,
} as const;

const slotName = (index: number): Fault["slot"] => {
  if (index === EXTRA_SLOT_INDEX) return "extra";
  const feature = featureSlotOf(index);
  if (feature) return `feature:${feature}`;
  return (PART_SLOTS[index] as PartSlot | undefined) ?? null;
};

export type QualityScore = {
  coherence: number;
  overlap: number;
  harmony: number;
  total: number;
};

/**
 * Silhouette coherence: the share of pixels in the main island, minus a
 * penalty for spur pixels (opaque pixels with at most one opaque 4-neighbour:
 * hair-thin lines and crumbs that read as noise at 48 px).
 */
export function silhouetteCoherence(render: CreatureRender): number {
  const { codes } = render;
  const { sizes } = islands(codes, 48, 48);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total === 0) return 0;
  const main = Math.max(...sizes) / total;
  let spurs = 0;
  for (let i = 0; i < 48 * 48; i++) {
    if ((codes[i] as number) < 0) continue;
    const x = i % 48;
    const y = Math.floor(i / 48);
    let n = 0;
    if (x > 0 && (codes[i - 1] as number) >= 0) n++;
    if (x < 47 && (codes[i + 1] as number) >= 0) n++;
    if (y > 0 && (codes[i - 48] as number) >= 0) n++;
    if (y < 47 && (codes[i + 48] as number) >= 0) n++;
    if (n <= 1) spurs++;
  }
  return Math.max(0, main - (3 * spurs) / total);
}

export function qualityScore(genome: CreatureGenome, render: CreatureRender): QualityScore {
  const coherence = silhouetteCoherence(render);
  const harmony = paletteHarmony(genome.palette, genome.hue);
  const overlapScore = 1 - render.overlap;
  return {
    coherence,
    overlap: render.overlap,
    harmony,
    total: 0.5 * coherence + 0.25 * overlapScore + 0.25 * harmony,
  };
}

/** Every reason the render is not a clean creature, empty when it passes. */
export function creatureFaults(
  genome: CreatureGenome,
  render: CreatureRender,
  atlas?: RgbaImage,
): Fault[] {
  const faults: Fault[] = [];
  render.specks.kept.forEach((_, i) => {
    faults.push({ kind: "island", slot: slotName(render.specks.keptSlots[i] ?? -1) });
  });
  for (const slot of render.layout.detached) faults.push({ kind: "detached", slot });
  const [x0, y0, x1, y1] = render.bounds;
  if (x1 < 0 || x0 < 1 || y0 < 1 || x1 > 46 || y1 > 46) faults.push({ kind: "margin", slot: null });
  if (render.legged) {
    const front = PART_SLOTS.indexOf("frontLimbs");
    const back = PART_SLOTS.indexOf("backLimbs");
    // A foot within the bottom two rows (scaling may drop a one-pixel toe).
    let foot = false;
    for (let y = Math.max(0, render.ground - 1); y <= render.ground; y++) {
      for (let x = 0; x < 48; x++) {
        const s = render.slots[y * 48 + x];
        if (s === front || s === back) foot = true;
      }
    }
    if (!foot) {
      // Blame the limb that ends highest (a bird has back legs only).
      let low = { front: -1, back: -1 };
      for (let i = 0; i < 48 * 48; i++) {
        const y = Math.floor(i / 48);
        if (render.slots[i] === front) low = { ...low, front: Math.max(low.front, y) };
        if (render.slots[i] === back) low = { ...low, back: Math.max(low.back, y) };
      }
      const slot: PartSlot =
        low.front < 0
          ? "backLimbs"
          : low.back < 0 || low.front <= low.back
            ? "frontLimbs"
            : "backLimbs";
      faults.push({ kind: "feet", slot });
    }
  }
  // Below-ground pixels cannot exist (layout crops them), but check anyway.
  for (let i = (render.ground + 1) * 48; i < 48 * 48; i++) {
    if ((render.codes[i] as number) >= 0) {
      faults.push({ kind: "feet", slot: slotName(render.slots[i] as number) });
      break;
    }
  }
  const head = PART_SLOTS.indexOf("head");
  const touching = new Set([
    PART_SLOTS.indexOf("body"),
    PART_SLOTS.indexOf("crest"),
    EXTRA_SLOT_INDEX,
  ]);
  let headPx = 0;
  let headTouch = 0;
  for (let i = 0; i < 48 * 48; i++) {
    if (render.slots[i] !== head) continue;
    headPx++;
    const x = i % 48;
    for (const j of [i - 1, i + 1, i - 48, i + 48]) {
      if (j < 0 || j >= 48 * 48 || Math.abs((j % 48) - x) > 1) continue;
      const s = render.slots[j] as number;
      if (s !== head && s >= 0 && touching.has(s) && s !== PART_SLOTS.indexOf("crest")) {
        headTouch++;
        break;
      }
    }
  }
  if (headPx > 0 && headTouch === 0) faults.push({ kind: "head", slot: "head" });
  else if (headPx > 0 && headTouch < NECK_MIN_CONTACT && !founderHead(genome, render)) {
    faults.push({ kind: "neck", slot: "head" });
  }
  // Only foreign legs: a body's own legs are drawn for it (a frog's arm lies flat).
  const bar = hipBar(render);
  const limbBase = render.layout.parts.find((p) => p.slot === bar)?.base;
  const ownBody = render.layout.parts.find((p) => p.slot === "body")?.base;
  if (bar && limbBase !== ownBody) faults.push({ kind: "hip-bar", slot: bar });
  const bodyPart = render.layout.parts.find((p) => p.slot === "body");
  const headPart = render.layout.parts.find((p) => p.slot === "head");
  if (
    bodyPart &&
    headPart &&
    headPart.base !== bodyPart.base &&
    SHELL_BODIES.has(bodyPart.base) &&
    headOnTop(headPart, bodyPart) > SHELL_HEAD_MAX_ON_TOP
  ) {
    faults.push({ kind: "shell-head", slot: "head" });
  }
  if (
    headPart &&
    bodyPart &&
    headPart.base !== bodyPart.base &&
    boxHead(render) >= BOX_HEAD_MIN_EDGE
  ) {
    faults.push({ kind: "box-head", slot: "head" });
  }
  const crestPart = render.layout.parts.find((p) => p.slot === "crest");
  if (
    crestPart &&
    headPart &&
    crestPart.base !== headPart.base &&
    crestOffHead(crestPart, headPart) > CREST_MAX_OFF_HEAD
  ) {
    faults.push({ kind: "crest", slot: "crest" });
  }
  // An upright legless body (a seahorse) stands on the curl of its own tail;
  // with any other tail it reads as a hollow crescent.
  if (bodyPart && !render.legged) {
    const tailPart = render.layout.parts.find((p) => p.slot === "tail");
    if (isUprightBody(bodyPart.base) && tailPart?.base !== bodyPart.base) {
      faults.push({ kind: "crescent", slot: "tail" });
    }
  }
  // A foreign tail that reaches the ground on a legged creature stands among
  // the feet and reads as a strange leg (a looped tail under a bird, ADR-0042).
  const tailPart = render.layout.parts.find((p) => p.slot === "tail");
  if (bodyPart && tailPart && render.legged && tailPart.base !== bodyPart.base) {
    if (tailOnGround(render) >= TAIL_GROUND_MAX) faults.push({ kind: "tail-low", slot: "tail" });
  }
  // One animal (ADR-0047): parts from a family the body does not take. New
  // genomes never carry them; stored ones are repaired here before drawing.
  const family = familyFault(genome);
  if (family) faults.push({ kind: "family", slot: family });
  for (const slot of ["tail", "crest", "wings"] as const) {
    if (genome[slot] === null && slotRequired(genome.body, slot))
      faults.push({ kind: "missing", slot });
  }
  // A foreign head or tail cut off from the body by a slit (ADR-0047).
  const shape = effectiveShape(genomeMorph(genome));
  for (const slot of ["head", "tail"] as const) {
    const part = render.layout.parts.find((p) => p.slot === slot);
    const moved = slot === "head" ? shape.neck !== 0 : shape.tail !== 0 || shape.curl !== 0;
    if (!bodyPart || !part || (part.base === bodyPart.base && !moved)) continue;
    if (seamRun(render, PART_SLOTS.indexOf(slot)) >= SEAM_MIN_ROWS) {
      faults.push({ kind: "seam", slot });
    }
  }
  // Foreign heads and tails in scale with the body (ADR-0047), against what the
  // body's founder shows when the atlas is at hand: a dragonfly's head is
  // bigger than its thorax, a ram's is a tenth of its fleece.
  const shares = slotShares(render);
  const founder = atlas ? founderStats(genome, atlas) : null;
  if (bodyPart && founder) {
    const body = Math.max(1, shares.body ?? 0);
    if (headPart && headPart.base !== bodyPart.base) {
      const r = (shares.head ?? 0) / body;
      const own = founder.head;
      if (
        r > Math.max(SIZE_LIMITS.headMax, own * SIZE_LIMITS.overFounder) ||
        r < SIZE_LIMITS.headMin
      ) {
        faults.push({ kind: "head-size", slot: "head" });
      }
    }
    const tail = render.layout.parts.find((p) => p.slot === "tail");
    if (tail && tail.base !== bodyPart.base) {
      const r = (shares.tail ?? 0) / body;
      const own = founder.tail;
      if (r > Math.max(SIZE_LIMITS.tailMax, own * SIZE_LIMITS.overFounder)) {
        faults.push({ kind: "tail-size", slot: "tail" });
      }
    }
  }
  // Much smaller than the body's founder at the same size (ADR-0047): a
  // lagoon ray that lost the long tail its tiny body relies on reads as a speck.
  if (founder && opaque(render) < SMALL_SHARE * founder.pixels) {
    const body = getBase(genome.body);
    const slot =
      body.parts.tail && genome.tail !== genome.body
        ? "tail"
        : body.parts.wings && genome.wings !== genome.body
          ? "wings"
          : null;
    faults.push({ kind: "small", slot });
  }
  // Variant marks that add pixels (a crown, shards, sprouts) stay attached (ADR-0048).
  if (loneMarks(render) > 0) faults.push({ kind: "mark", slot: null });
  const split = splitSlot(render);
  if (split !== null) faults.push({ kind: "split", slot: slotName(split) });
  if (render.overlap > QUALITY_THRESHOLDS.overlap) {
    faults.push({ kind: "overlap", slot: render.overlapSlot });
  }
  const score = qualityScore(genome, render);
  if (score.coherence < QUALITY_THRESHOLDS.coherence || score.total < QUALITY_THRESHOLDS.total) {
    faults.push({ kind: "shape", slot: null });
  }
  return faults;
}

// --- one animal (ADR-0047) -------------------------------------------------------------

/** The first slot whose part comes from a family the body (or, for a crest, the head) does not take. */
export function familyFault(genome: CreatureGenome): GenomeSlot | null {
  for (const slot of ["head", "frontLimbs", "backLimbs", "tail", "wings", "crest"] as const) {
    const id = genome[slot];
    if (id === null) continue;
    if (id !== genome.body && keepsOwnPart(genome.body, slot)) {
      const own = getBase(genome.body).parts[slot];
      const theirs = getBase(id).parts[slot];
      if (slot !== "wings" || !keepsOwnPart(id, slot) || own?.kind !== theirs?.kind) return slot;
    }
    const parent = slot === "crest" ? genome.head : genome.body;
    const kind = getBase(id).parts[slot]?.kind;
    const chimera = genome.mutations.includes(`chimera-${slot}`);
    const headKind = slot === "crest" ? getBase(parent).parts.head.kind : undefined;
    const type = getBase(genome.body).type;
    if (!familyCheck(parent, slot, id, kind, chimera, headKind, type).ok) return slot;
  }
  if (
    genome.frontLimbs &&
    genome.backLimbs &&
    genome.frontLimbs !== genome.backLimbs &&
    !limbStanceMatch(genome.frontLimbs, genome.backLimbs)
  ) {
    return genome.backLimbs === genome.body ? "frontLimbs" : "backLimbs";
  }
  return null;
}

/** Consecutive rows (or columns) of slit between a part and the body that count as a seam. */
export const SEAM_MIN_ROWS = 4;

/**
 * The longest run of rows (scanning across) or columns (scanning down) in which
 * a fill pixel of `slot` and a body fill pixel face each other across a narrow
 * slit (2 to 4 non-fill pixels with at least one empty, or 3 to 4 outline
 * pixels): the part's own outline, a gap or a sliver, then the body's outline,
 * read as a dark bar down the joint or a shelf under a lifted head.
 */
export function seamRun(render: CreatureRender, slot: number): number {
  const { codes, slots } = render;
  const body = PART_SLOTS.indexOf("body");
  const fill = (i: number) => (codes[i] as number) > 0;
  let best = 0;
  for (const across of [true, false]) {
    let run = 0;
    for (let line = 0; line < 48; line++) {
      let hit = false;
      for (let k = 0; k < 48 && !hit; k++) {
        const i = across ? line * 48 + k : k * 48 + line;
        const step = across ? 1 : 48;
        if (!fill(i)) continue;
        const s = slots[i] as number;
        if (s !== slot && s !== body) continue;
        let m = k + 1;
        let empty = false;
        while (m < 48 && !fill(i + (m - k) * step)) {
          if ((codes[i + (m - k) * step] as number) < 0) empty = true;
          m++;
        }
        const gap = m - k - 1;
        // A slit with a gap in it, or a band of three or four outline pixels.
        if (m >= 48 || gap < 2 || gap > 4 || (!empty && gap < 3)) continue;
        const t = slots[i + (m - k) * step] as number;
        if ((s === slot && t === body) || (s === body && t === slot)) hit = true;
      }
      run = hit ? run + 1 : 0;
      best = Math.max(best, run);
    }
  }
  return best;
}

/**
 * How big a foreign head and tail may be against the body, in drawn pixels on
 * the 48 px sprite: at most headMax (tailMax), or overFounder times what the
 * body's own founder shows when that is more (a dragonfly's head outweighs its
 * thorax), and at least headMin. Founders span head/body 0.06-1.42.
 */
export const SIZE_LIMITS = { headMin: 0.12, headMax: 0.9, tailMax: 1, overFounder: 1.3 } as const;

/** Opaque pixels per part slot on the 48 px sprite. */
function slotShares(render: CreatureRender): Partial<Record<PartSlot, number>> {
  const out: Partial<Record<PartSlot, number>> = {};
  for (let i = 0; i < 48 * 48; i++) {
    const s = PART_SLOTS[render.slots[i] as number];
    if (s && (render.codes[i] as number) >= 0) out[s] = (out[s] ?? 0) + 1;
  }
  return out;
}

/** Code-drawn part pixels a separate blob may hold before it is a `split` fault. */
export const SPLIT_MAX_PIXELS = 3;

/**
 * Visual islands on the 48 px sprite (ADR-0047). The eye reads a creature as
 * its solid areas: 2x2 blocks of fill joined edge to edge. Areas that meet
 * across one or two outline pixels along at least three pixels are one area
 * (a part drawn over the body with its own outline, like a side fin). A
 * code-drawn part (an appendage or feature) with more than SPLIT_MAX_PIXELS
 * fill pixels outside the largest area hangs off the creature as a blob on a
 * thread (a tail club on a one-pixel stalk). Returns that part's slot index.
 * Cut base parts are not judged: their own drawn contours and thin curls
 * already read correctly on the founders.
 */
/** A variant mark group must touch the creature along at least this many pixel edges. */
export const MARK_MIN_CONTACT = 2;

/**
 * Groups of variant-mark pixels (a Titanborn crown, Frost shards, Verdant
 * sprouts: slot MARK_SLOT_INDEX on the 48 px sprite) that touch the rest of
 * the creature along fewer than MARK_MIN_CONTACT pixel edges: a crown or a
 * shard floating above the creature (ADR-0048). Returns their count.
 */
export function loneMarks(render: CreatureRender): number {
  const N = 48;
  const { codes, slots } = render;
  const isMark = (i: number) => slots[i] === MARK_SLOT_INDEX && (codes[i] as number) >= 0;
  const seen = new Uint8Array(N * N);
  let lone = 0;
  for (let s = 0; s < N * N; s++) {
    if (seen[s] || !isMark(s)) continue;
    const stack = [s];
    seen[s] = 1;
    let contact = 0;
    while (stack.length > 0) {
      const i = stack.pop() as number;
      const x = i % N;
      const y = Math.floor(i / N);
      for (const [nx, ny] of [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ] as const) {
        if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
        const j = ny * N + nx;
        if (isMark(j)) {
          if (!seen[j]) {
            seen[j] = 1;
            stack.push(j);
          }
        } else if ((codes[j] as number) >= 0) contact++;
      }
    }
    if (contact < MARK_MIN_CONTACT) lone++;
  }
  return lone;
}

export function splitSlot(render: CreatureRender): number | null {
  const N = 48;
  const { codes, slots } = render;
  const fill = (i: number) => (codes[i] as number) > 0;
  const solid = new Uint8Array(N * N);
  for (let y = 0; y < N - 1; y++) {
    for (let x = 0; x < N - 1; x++) {
      const i = y * N + x;
      if (fill(i) && fill(i + 1) && fill(i + N) && fill(i + N + 1)) solid[i] = 1;
    }
  }
  const comp = new Int32Array(N * N).fill(-1);
  let count = 0;
  for (let i = 0; i < N * N; i++) {
    if (!solid[i] || (comp[i] as number) >= 0) continue;
    const stack = [i];
    comp[i] = count;
    while (stack.length > 0) {
      const j = stack.pop() as number;
      for (const k of [j - 1, j + 1, j - N, j + N]) {
        if (k < 0 || k >= N * N || Math.abs((k % N) - (j % N)) > 1) continue;
        if (solid[k] && (comp[k] as number) < 0) {
          comp[k] = count;
          stack.push(k);
        }
      }
    }
    count++;
  }
  if (count < 2) return null;
  const pc = new Int32Array(N * N).fill(-1);
  for (let i = 0; i < N * N; i++) {
    if (!solid[i]) continue;
    for (const p of [i, i + 1, i + N, i + N + 1])
      if ((pc[p] as number) < 0) pc[p] = comp[i] as number;
  }
  const parent = Array.from({ length: count }, (_, i) => i);
  const find = (a: number): number => {
    while (parent[a] !== a) a = parent[a] as number;
    return a;
  };
  const contacts = new Map<number, number>();
  for (let i = 0; i < N * N; i++) {
    if (codes[i] !== 0) continue;
    const x = i % N;
    const pairs: Array<[number, number]> = [];
    if (x > 0 && x < N - 1) pairs.push([i - 1, i + 1]);
    if (x > 0 && x < N - 2 && codes[i + 1] === 0) pairs.push([i - 1, i + 2]);
    pairs.push([i - N, i + N]);
    if (codes[i + N] === 0) pairs.push([i - N, i + 2 * N]);
    for (const [a, b] of pairs) {
      if (a < 0 || b >= N * N) continue;
      const ca = pc[a] as number;
      const cb = pc[b] as number;
      if (ca < 0 || cb < 0 || ca === cb) continue;
      const key = Math.min(ca, cb) * count + Math.max(ca, cb);
      contacts.set(key, (contacts.get(key) ?? 0) + 1);
    }
  }
  for (const [key, n] of contacts) {
    if (n >= 3) parent[find(Math.floor(key / count))] = find(key % count);
  }
  const size = new Map<number, number>();
  for (let i = 0; i < N * N; i++) {
    const c = pc[i] as number;
    if (c >= 0) size.set(find(c), (size.get(find(c)) ?? 0) + 1);
  }
  let main = -1;
  for (const [root, n] of size) if (main < 0 || n > (size.get(main) as number)) main = root;
  const drawn = new Set([EXTRA_SLOT_INDEX, ...Object.values(FEATURE_SLOT_INDEX)]);
  const stray = new Map<number, number>();
  for (let i = 0; i < N * N; i++) {
    const s = slots[i] as number;
    if (!drawn.has(s) || !fill(i)) continue;
    const c = pc[i] as number;
    if (c < 0 || find(c) === main) continue;
    stray.set(s, (stray.get(s) ?? 0) + 1);
  }
  for (const [s, n] of stray) if (n > SPLIT_MAX_PIXELS) return s;
  return null;
}

/** A creature may be drawn with no fewer than this share of its body's founder's pixels. */
export const SMALL_SHARE = 0.65;

function opaque(render: CreatureRender): number {
  let n = 0;
  for (let i = 0; i < 48 * 48; i++) if ((render.codes[i] as number) >= 0) n++;
  return n;
}

/** Variants that change how big a creature is drawn. */
const SIZE_VARIANTS: ReadonlySet<string> = new Set(["tiny", "giant", "titanborn"]);
const founderCache = new WeakMap<RgbaImage, Map<string, FounderStats>>();

type FounderStats = { pixels: number; head: number; tail: number };

/** The body's founder at this genome's size (and size variants): its pixels and head/tail share. */
function founderStats(genome: CreatureGenome, atlas: RgbaImage): FounderStats {
  const variants = (genome.variants ?? []).filter((v) => SIZE_VARIANTS.has(v));
  const key = `${genome.body}|${genome.size}|${variants.join(",")}`;
  const cache = founderCache.get(atlas) ?? new Map<string, FounderStats>();
  founderCache.set(atlas, cache);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const founder: CreatureGenome = {
    ...founderGenome(genome.body),
    size: genome.size,
    ...(variants.length > 0 ? { variants } : {}),
  };
  const render = renderCreature(genomeToRecipe(founder), atlas);
  const shares = slotShares(render);
  const body = Math.max(1, shares.body ?? 0);
  const stats = {
    pixels: opaque(render),
    head: (shares.head ?? 0) / body,
    tail: (shares.tail ?? 0) / body,
  };
  cache.set(key, stats);
  return stats;
}

/** Rows above the ground line a foreign tail may not reach into, and how many of its pixels may. */
export const TAIL_GROUND_ROWS = 3;
export const TAIL_GROUND_MAX = 4;

/**
 * Tail pixels in the bottom TAIL_GROUND_ROWS rows (the feet's rows) that sit
 * among the feet: at or in front of the hindmost foot. A tail lying on the
 * ground behind the feet (a lizard's) is fine.
 */
export function tailOnGround(render: CreatureRender): number {
  const tail = PART_SLOTS.indexOf("tail");
  const legs = new Set([PART_SLOTS.indexOf("frontLimbs"), PART_SLOTS.indexOf("backLimbs")]);
  const y0 = render.ground - TAIL_GROUND_ROWS + 1;
  let hind = 48;
  for (let y = y0; y <= render.ground; y++) {
    for (let x = 0; x < 48; x++)
      if (legs.has(render.slots[y * 48 + x] as number)) hind = Math.min(hind, x);
  }
  let n = 0;
  for (let y = y0; y <= render.ground; y++) {
    for (let x = hind; x < 48; x++) if (render.slots[y * 48 + x] === tail) n++;
  }
  return n;
}

/** Head pixels that must touch the body: below this the head hangs on a stalk. */
export const NECK_MIN_CONTACT = 3;

/** The head is the body's own and unstretched (as the base was drawn). */
function founderHead(genome: CreatureGenome, render: CreatureRender): boolean {
  const body = render.layout.parts.find((p) => p.slot === "body");
  const head = render.layout.parts.find((p) => p.slot === "head");
  return (
    body !== undefined &&
    head !== undefined &&
    body.base === head.base &&
    effectiveShape(genomeMorph(genome)).neck <= 0
  );
}

export type ResolvedCreature = {
  /** The genome that was drawn: the input, or its repaired form. */
  genome: CreatureGenome;
  render: CreatureRender;
  /** What was changed to make it render cleanly, empty when nothing was. */
  repairs: string[];
};

const MAX_REPAIRS = 12;

/**
 * Renders a genome, repairing it deterministically until it passes the gate
 * (ADR-0039): an offending part is swapped for the body's own part, then
 * dropped if optional, then for the nearest compatible part (same biome as the
 * part it replaces first, in base order); a shape fault first resets the
 * morph. The last resort is the body's founder parts (always clean) with the
 * genome's colours.
 */
export function resolveGenome(input: CreatureGenome, atlas: RgbaImage): ResolvedCreature {
  let genome = input;
  const repairs: string[] = [];
  if (paletteHarmony(genome.palette, genome.hue) < QUALITY_THRESHOLDS.harmony) {
    genome = structuredCloneGenome(genome);
    harmonizePalette(genome);
    repairs.push(`palette: secondary -> ${genome.palette[1]}`);
  }
  const tried = new Map<GenomeSlot, Set<string | null>>();
  for (let attempt = 0; attempt <= MAX_REPAIRS; attempt++) {
    const render = renderCreature(genomeToRecipe(genome), atlas);
    const faults = creatureFaults(genome, render, atlas);
    if (faults.length === 0) return { genome, render, repairs };
    if (attempt === MAX_REPAIRS) break;
    genome = structuredCloneGenome(genome);
    const fault = faults[0] as Fault;
    const fix = repairFault(genome, fault, tried);
    repairs.push(fix);
  }
  // Founder parts, same colours, morph and variants.
  const founder = founderGenome(input.body);
  const fallback: CreatureGenome = {
    ...founder,
    eyes: input.eyes,
    palette: [...input.palette] as [string, string, string],
    hue: input.hue,
    pattern: input.pattern,
    size: input.size,
    shiny: input.shiny,
    ...(input.variants ? { variants: [...input.variants] } : {}),
    ...(input.carriers ? { carriers: [...input.carriers] } : {}),
  };
  repairs.push("founder parts");
  let render = renderCreature(genomeToRecipe(fallback), atlas);
  // At the smallest sizes (Tiny at size 0) a founder's thinnest feet can scale
  // away: draw it a size up until it stands (ADR-0047).
  while (fallback.size < 3 && creatureFaults(fallback, render, atlas).length > 0) {
    fallback.size = (fallback.size + 1) as CreatureGenome["size"];
    repairs.push(`size -> ${fallback.size}`);
    render = renderCreature(genomeToRecipe(fallback), atlas);
  }
  return { genome: fallback, render, repairs };
}

function structuredCloneGenome(g: CreatureGenome): CreatureGenome {
  return {
    ...g,
    palette: [...g.palette] as [string, string, string],
    mutations: [...g.mutations],
    ...(g.morph ? { morph: { ...g.morph, shape: { ...g.morph.shape } } } : {}),
    ...(g.features ? { features: { ...g.features } } : {}),
  };
}

/** The shape genes that reshape each slot (tried before swapping the part itself). */
const SHAPE_FOR_SLOT: Readonly<Partial<Record<string, readonly AnyShapeGene[]>>> = {
  frontLimbs: ["legs", "length", "girth"],
  backLimbs: ["legs", "length", "girth"],
  tail: ["curl", "tail", "legs", "length"],
  head: ["neck", "girth", "length"],
  crest: ["crest", "neck"],
  wings: ["span", "girth", "length"],
};

/** Softens the morph where it touches the faulty slot: posture first, then its genes. */
function softenMorph(genome: CreatureGenome, fault: Fault): string | null {
  const m = genome.morph;
  if (!m) return null;
  if (m.posture !== "standard") {
    genome.morph = { ...m, posture: "standard" };
    return "posture -> standard";
  }
  const genes =
    (fault.slot && SHAPE_FOR_SLOT[fault.slot]) ||
    (["legs", "neck", "tail", "girth", "crest", "length", "span", "curl"] as const);
  for (const gene of genes) {
    if ((m.shape[gene] ?? 0) !== 0) {
      genome.morph = { ...m, shape: { ...m.shape, [gene]: 0 } };
      return `${gene} -> 0`;
    }
  }
  if (m.extra) {
    genome.morph = { ...m, extra: null, extraSize: 0 };
    return "removed appendage";
  }
  return null;
}

function repairFault(
  genome: CreatureGenome,
  fault: Fault,
  tried: Map<GenomeSlot, Set<string | null>>,
): string {
  if (fault.slot?.startsWith("feature:")) {
    const slot = fault.slot.slice("feature:".length) as FeatureSlot;
    const kind = genome.features?.[slot]?.kind;
    setFeature(genome, slot, null);
    return `removed ${kind ?? slot}`;
  }
  if (fault.slot !== "extra") {
    const softened = softenMorph(genome, fault as Fault & { slot: PartSlot | null });
    if (softened) return softened;
  }
  if (fault.slot === "extra" || (fault.slot === null && genome.morph?.extra)) {
    if (genome.morph) genome.morph = { ...genome.morph, extra: null, extraSize: 0 };
    return "removed appendage";
  }
  if (fault.kind === "shape" || fault.slot === null || fault.slot === "body") {
    if (
      genome.morph &&
      (genome.morph.posture !== "standard" ||
        Object.values(genome.morph.shape).some((v) => v !== 0))
    ) {
      genome.morph = {
        ...genome.morph,
        posture: "standard",
        shape: { neck: 0, tail: 0, legs: 0, girth: 0, crest: 0, length: 0, span: 0, curl: 0 },
      };
      return "reset shape";
    }
    // A feature may be what spoils the silhouette: drop the newest one first.
    const featureSlot = [...FEATURE_SLOTS].reverse().find((f) => genome.features?.[f]);
    if (featureSlot) {
      const kind = genome.features?.[featureSlot]?.kind;
      setFeature(genome, featureSlot, null);
      return `removed ${kind}`;
    }
    // Swap the most foreign optional part.
    const slot = (["crest", "wings", "tail", "head"] as const).find(
      (s) => genome[s] !== null && genome[s] !== genome.body,
    );
    if (!slot) return "no repair";
    return swapPart(genome, slot, tried);
  }
  const swapped = swapPart(genome, fault.slot as GenomeSlot, tried);
  if (!swapped.startsWith("no part")) return swapped;
  // Nothing else fits that slot (a required limb only its own base has): swap
  // the most foreign other part instead, the usual partner of the fault.
  const other = (["head", "crest", "wings", "tail", "frontLimbs", "backLimbs"] as const).find(
    (s) => s !== fault.slot && genome[s] !== null && genome[s] !== genome.body,
  );
  if (other) return swapPart(genome, other, tried);
  // Nothing to swap: the body's own build is the last thing to try before founder parts.
  if (
    genome.morph &&
    (genome.morph.posture !== "standard" || Object.values(genome.morph.shape).some((v) => v !== 0))
  ) {
    genome.morph = {
      ...genome.morph,
      posture: "standard",
      shape: { neck: 0, tail: 0, legs: 0, girth: 0, crest: 0 },
    };
    return "reset shape";
  }
  return swapped;
}

function swapPart(
  genome: CreatureGenome,
  slot: GenomeSlot,
  tried: Map<GenomeSlot, Set<string | null>>,
): string {
  const seen = tried.get(slot) ?? new Set<string | null>();
  tried.set(slot, seen);
  const current = genome[slot];
  seen.add(current);
  const fits = (id: string | null) =>
    checkSlot(genome.body, slot, id, false, genome.head).ok &&
    (slot !== "backLimbs" || checkLimbPair(genome.frontLimbs, id).ok) &&
    (slot !== "frontLimbs" || checkLimbPair(id, genome.backLimbs).ok);
  const ownBase = slot === "crest" ? genome.head : genome.body;
  const own = getBase(ownBase).parts[slot] ? ownBase : null;
  const biome = current ? getBase(current).biome : getBase(genome.body).biome;
  const candidates: Array<string | null> = [own];
  if (!slotRequired(genome.body, slot) && slot !== "head") candidates.push(null);
  const options = compatibleParts(genome.body, slot, false, genome.head);
  candidates.push(
    ...options.filter((id) => getBase(id).biome === biome),
    ...options.filter((id) => getBase(id).biome !== biome),
  );
  const next = candidates.find((id) => !seen.has(id) && fits(id));
  if (next === undefined) return `no part for ${slot}`;
  (genome as Record<GenomeSlot, string | null>)[slot] = next;
  genome.mutations = genome.mutations.filter((m) => m !== `chimera-${slot}`);
  repairGenome(genome);
  return `${slot}: ${current ?? "none"} -> ${next ?? "none"}`;
}

/** Genome straight to pixels, through the quality gate. */
export function composeCreature(genome: CreatureGenome, atlas: RgbaImage): Uint8ClampedArray {
  return resolveGenome(genome, atlas).render.pixels;
}

// --- perceptual hashes ---------------------------------------------------------------------

export type SpriteHash = {
  /** 16x16 silhouette, normalised to the creature's bounds, as 256 bits. */
  shape: Uint8Array;
  /** Mean colour of each 4x4 region of the normalised sprite (RGB, 0 for empty). */
  colour: Float32Array;
};

const HASH_N = 16;

function normalisedMask(render: CreatureRender, n: number): Uint8Array {
  const [x0, y0, x1, y1] = render.bounds;
  const out = new Uint8Array(n * n);
  if (x1 < x0) return out;
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const sx = x0 + Math.floor(((x + 0.5) * w) / n);
      const sy = y0 + Math.floor(((y + 0.5) * h) / n);
      out[y * n + x] = (render.codes[sy * 48 + sx] as number) >= 0 ? 1 : 0;
    }
  }
  return out;
}

export function spriteHash(render: CreatureRender): SpriteHash {
  const shape = normalisedMask(render, HASH_N);
  const [x0, y0, x1, y1] = render.bounds;
  const colour = new Float32Array(4 * 4 * 3);
  const count = new Float32Array(16);
  const w = Math.max(1, x1 - x0 + 1);
  const h = Math.max(1, y1 - y0 + 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * 48 + x;
      if ((render.pixels[i * 4 + 3] as number) === 0 || (render.codes[i] as number) <= 0) continue;
      const cell =
        Math.min(3, Math.floor(((y - y0) * 4) / h)) * 4 +
        Math.min(3, Math.floor(((x - x0) * 4) / w));
      for (let k = 0; k < 3; k++) {
        colour[cell * 3 + k] =
          (colour[cell * 3 + k] as number) + (render.pixels[i * 4 + k] as number);
      }
      count[cell] = (count[cell] as number) + 1;
    }
  }
  for (let c = 0; c < 16; c++) {
    const n = count[c] as number;
    for (let k = 0; k < 3; k++) colour[c * 3 + k] = n > 0 ? (colour[c * 3 + k] as number) / n : 0;
  }
  return { shape, colour };
}

/** Bits that differ between two silhouettes (0..256). */
export function shapeDistance(a: SpriteHash, b: SpriteHash): number {
  let d = 0;
  for (let i = 0; i < a.shape.length; i++) if (a.shape[i] !== b.shape[i]) d++;
  return d;
}

/** Mean RGB distance between two colour signatures (0..441). */
export function colourDistance(a: SpriteHash, b: SpriteHash): number {
  let sum = 0;
  for (let c = 0; c < 16; c++) {
    sum += Math.hypot(
      (a.colour[c * 3] as number) - (b.colour[c * 3] as number),
      (a.colour[c * 3 + 1] as number) - (b.colour[c * 3 + 1] as number),
      (a.colour[c * 3 + 2] as number) - (b.colour[c * 3 + 2] as number),
    );
  }
  return sum / 16;
}

/** Near duplicates: silhouettes within 10 of 256 bits and colours within 24 RGB on average. */
export const NEAR_DUPLICATE = { shape: 10, colour: 24 } as const;

export function isNearDuplicate(a: SpriteHash, b: SpriteHash): boolean {
  return (
    shapeDistance(a, b) <= NEAR_DUPLICATE.shape && colourDistance(a, b) <= NEAR_DUPLICATE.colour
  );
}

/** Silhouette IoU (24x24, normalised to bounds) between two renders, 0..1. */
export function silhouetteIoU(a: CreatureRender, b: CreatureRender): number {
  const ma = normalisedMask(a, 24);
  const mb = normalisedMask(b, 24);
  let inter = 0;
  let union = 0;
  for (let i = 0; i < ma.length; i++) {
    if (ma[i] && mb[i]) inter++;
    if (ma[i] || mb[i]) union++;
  }
  return union === 0 ? 0 : inter / union;
}

/** A non-purebred may match a base's founder silhouette at most this closely. */
export const MAX_BASE_SIMILARITY = 0.95;

/** Every base's founder render (for the silhouette-match check). */
export function founderRenders(atlas: RgbaImage): Map<string, CreatureRender> {
  return new Map(
    CREATURE_PARTS.bases.map((b) => [
      b.id,
      renderCreature(genomeToRecipe(founderGenome(b.id)), atlas),
    ]),
  );
}

void GENOME_SLOTS;

// --- floating hips and box heads (ADR-0061) ------------------------------------------------

/** A bare leg-top run this long, joined to nothing at either end, is a fault. */
export const HIP_BAR_MIN_RUN = 5;
/** A foreign head whose flat underside and flat wall both reach this is cut square. */
export const BOX_HEAD_MIN_EDGE = 7;

/**
 * A limb slot whose top shows a bare horizontal bar: at least `HIP_BAR_MIN_RUN`
 * limb pixels in one row with two empty rows above them, whose ends meet
 * neither body nor head. A leg drawn from the body has its top under the
 * body; a thigh joins the body at its end. A bar like this is the hip of a
 * leg hanging in the air under a smaller head (a beetle on dragonfly legs).
 * Only the upper half of the legs is searched: toes and a kicked-back hoof lie flat.
 */
export function hipBar(render: CreatureRender): PartSlot | null {
  const front = PART_SLOTS.indexOf("frontLimbs");
  const back = PART_SLOTS.indexOf("backLimbs");
  const slotAt = (x: number, y: number) =>
    x < 0 || y < 0 || x >= 48 || y >= 48 ? -1 : (render.slots[y * 48 + x] as number);
  const solid = (x: number, y: number) => slotAt(x, y) >= 0;
  const limb = (x: number, y: number) => {
    const s = slotAt(x, y);
    return s === front || s === back;
  };
  const other = (x: number, y: number) => solid(x, y) && !limb(x, y);
  // Only the upper half of the legs, where the hips are: a lower leg kicked
  // back (a pony's hind hoof) lies flat by design.
  let top = 48;
  for (let i = 0; i < 48 * 48; i++)
    if (limb(i % 48, Math.floor(i / 48))) top = Math.min(top, Math.floor(i / 48));
  const hipLimit = top + Math.floor((render.ground - top) / 2);
  for (let y = 2; y < Math.min(render.ground - 2, hipLimit); y++) {
    let x0 = -1;
    for (let x = 0; x <= 48; x++) {
      const bare = x < 48 && limb(x, y) && !solid(x, y - 1) && !solid(x, y - 2);
      if (bare && x0 < 0) x0 = x;
      if (bare || x0 < 0) continue;
      const x1 = x - 1;
      const joined =
        other(x0 - 1, y) || other(x0 - 1, y - 1) || other(x1 + 1, y) || other(x1 + 1, y - 1);
      if (x1 - x0 + 1 >= HIP_BAR_MIN_RUN && !joined) {
        return slotAt(x0, y) === front ? "frontLimbs" : "backLimbs";
      }
      x0 = -1;
    }
  }
  return null;
}

/**
 * How square the head is cut: the shorter of its longest flat bare underside
 * (head pixels with nothing below) and its longest flat bare side wall (head
 * pixels with nothing beside them), in pixels.
 */
export function boxHead(render: CreatureRender): number {
  const head = PART_SLOTS.indexOf("head");
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= 48 || y >= 48 ? -1 : (render.slots[y * 48 + x] as number);
  const isHead = (x: number, y: number) => at(x, y) === head;
  let under = 0;
  for (let y = 0; y < 48; y++) {
    let run = 0;
    for (let x = 0; x < 48; x++) {
      run = isHead(x, y) && at(x, y + 1) < 0 ? run + 1 : 0;
      under = Math.max(under, run);
    }
  }
  let wall = 0;
  for (let x = 0; x < 48; x++) {
    let right = 0;
    let left = 0;
    for (let y = 0; y < 48; y++) {
      right = isHead(x, y) && at(x + 1, y) < 0 ? right + 1 : 0;
      left = isHead(x, y) && at(x - 1, y) < 0 ? left + 1 : 0;
      wall = Math.max(wall, right, left);
    }
  }
  return Math.min(under, wall);
}
