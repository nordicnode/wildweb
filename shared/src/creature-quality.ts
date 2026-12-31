import {
  CREST_MAX_OFF_HEAD,
  type CreatureRender,
  crestOffHead,
  EXTRA_SLOT_INDEX,
  effectiveShape,
  featureSlotOf,
  genomeToRecipe,
  headOnTop,
  islands,
  isUprightBody,
  type RgbaImage,
  renderCreature,
  SHELL_BODIES,
  SHELL_HEAD_MAX_ON_TOP,
} from "./creature-compose";
import { FEATURE_SLOTS, type FeatureSlot } from "./creature-features";
import {
  type CreatureGenome,
  checkLimbPair,
  checkSlot,
  compatibleParts,
  founderGenome,
  GENOME_SLOTS,
  type GenomeSlot,
  genomeMorph,
  harmonizePalette,
  paletteHarmony,
  repairGenome,
  type ShapeGene,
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
  | "tail-low"; // a foreign tail hanging to the ground among the legs, read as a leg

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
export function creatureFaults(genome: CreatureGenome, render: CreatureRender): Fault[] {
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
  if (render.overlap > QUALITY_THRESHOLDS.overlap) {
    faults.push({ kind: "overlap", slot: render.overlapSlot });
  }
  const score = qualityScore(genome, render);
  if (score.coherence < QUALITY_THRESHOLDS.coherence || score.total < QUALITY_THRESHOLDS.total) {
    faults.push({ kind: "shape", slot: null });
  }
  return faults;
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
    const faults = creatureFaults(genome, render);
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
  return { genome: fallback, render: renderCreature(genomeToRecipe(fallback), atlas), repairs };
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
const SHAPE_FOR_SLOT: Readonly<Partial<Record<string, readonly ShapeGene[]>>> = {
  frontLimbs: ["legs", "girth"],
  backLimbs: ["legs", "girth"],
  tail: ["tail", "legs"],
  head: ["neck", "girth"],
  crest: ["crest", "neck"],
  wings: ["girth"],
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
    (["legs", "neck", "tail", "girth", "crest"] as const);
  for (const gene of genes) {
    if (m.shape[gene] !== 0) {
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
        shape: { neck: 0, tail: 0, legs: 0, girth: 0, crest: 0 },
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
  return other ? swapPart(genome, other, tried) : swapped;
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
