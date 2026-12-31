import fitJson from "../../data/creature-fit.json";
import { familyCheck, familyOf, LIMB_STANCE, limbStanceMatch } from "./creature-families";
import {
  type CreatureFeatures,
  EARED_HEADS,
  FEATURE_KINDS,
  FEATURE_RULES,
  FEATURE_SIZES,
  FEATURE_SLOTS,
  type Feature,
  type FeatureKind,
  type FeatureSlot,
  featureEnabled,
  featureKindsFor,
  isFeatureKind,
  LOW_HEADS,
} from "./creature-features";
import {
  ACCENT_SWATCHES,
  ALL_SWATCHES,
  BIOME_SWATCHES,
  hexToRgb,
  type Ramp,
  type Rgb,
  rgbToOklab,
  SHINY_SWATCHES,
  shiftRamp,
  swatchRamp,
} from "./creature-palette";
import { CREATURE_BASES, CREATURE_PARTS, type CreatureBase, getBase } from "./creature-parts";
import {
  COMPATIBILITY,
  CREST_AREA_RATIO,
  CREST_BY_HEAD,
  CREST_WIDTH_RATIO,
  type CrestKind,
  HEAD_AREA_RATIO,
  HEAD_BOX_RATIO,
  type HeadKind,
  LIMB_HEIGHT_RATIO,
  LIMB_PAIR_RATIO,
  PART_AREA_RATIO,
  type PartKind,
  type PartSlot,
  SEAM_FIT_RATIO,
} from "./creature-skeleton";
import {
  type CaptureContext,
  CREATURE_VARIANTS as CREATURE_VARIANTS_LIST,
  getVariant,
  inheritVariants,
  isStoredVariant,
  MAX_EXPRESSED_VARIANTS,
  normalizeVariants,
  rollWildVariants,
} from "./creature-variants";
import { createRng, type Rng } from "./rng";
import type { BiomeId } from "./types";

// Procedural creature genomes (ADR-0033). A genome names, per part slot, the
// base creature that part comes from, plus palette, pattern, eyes, size and
// mutation genes. It is small (about 200 bytes of JSON), pure data, and
// everything here is deterministic for a given seed.

export const EYE_STYLES = [
  "bead",
  "round",
  "iris",
  "happy",
  "glow",
  "wide",
  "big",
  "slit",
  "sleepy",
] as const;
export type EyeStyle = (typeof EYE_STYLES)[number];

export const PATTERNS = [
  "none",
  "spots",
  "stripes",
  "saddle",
  "belly",
  "mottled",
  "bands",
  "rosettes",
  "gradient",
  "scales",
  "runes",
  "twotone",
] as const;
export type Pattern = (typeof PATTERNS)[number];

/** Body plans a creature stands in (ADR-0039); each nudges the shape genes. */
export const POSTURES = ["standard", "crouched", "tall", "long"] as const;
export type Posture = (typeof POSTURES)[number];

/** Appendages drawn in code (not cut from a base), for silhouettes no base has. */
export const APPENDAGES = ["horns", "spikes", "frill", "antlers", "fin", "tuft"] as const;
export type Appendage = (typeof APPENDAGES)[number];

/** Shape genes: each a step from -2 to +2 (0 = as cut from the donor base). */
export const SHAPE_GENES = ["neck", "tail", "legs", "girth", "crest"] as const;
export type ShapeGene = (typeof SHAPE_GENES)[number];

/**
 * Shape genes added in ADR-0048, each a step from -2 to +2 like the others:
 * `length` stretches or shortens the trunk, `span` widens or narrows wings and
 * fins, `curl` bends the tail's far end up or down. Optional on a stored morph
 * (absent = 0), so every older genome stays valid and draws as before.
 */
export const EXTRA_SHAPE_GENES = ["length", "span", "curl"] as const;
export type ExtraShapeGene = (typeof EXTRA_SHAPE_GENES)[number];
export type AnyShapeGene = ShapeGene | ExtraShapeGene;

export type Morph = {
  posture: Posture;
  shape: Record<ShapeGene, number> & Partial<Record<ExtraShapeGene, number>>;
  extra: Appendage | null;
  /** 0 small, 1 medium, 2 large. */
  extraSize: number;
};

export const SIZES = [0, 1, 2, 3] as const;
export type SizeGene = (typeof SIZES)[number];

/** Hue mutation steps of 30 degrees (0 = none). */
export const HUE_STEPS = 12;

/** Child slots a genome fills (the body is always present). */
export const GENOME_SLOTS = ["head", "crest", "wings", "tail", "frontLimbs", "backLimbs"] as const;
export type GenomeSlot = (typeof GENOME_SLOTS)[number];

export type Mutation =
  | `chimera-${GenomeSlot}` // a part the body type would not normally accept
  | "part" // a part from a random base that the body accepts anyway
  | "hue" // a hue-shifted palette
  | "pattern"
  | "palette";

export type CreatureGenome = {
  v: 1;
  body: string;
  head: string;
  crest: string | null;
  wings: string | null;
  tail: string | null;
  frontLimbs: string | null;
  backLimbs: string | null;
  eyes: EyeStyle;
  /** Swatch ids for primary, secondary and accent: a biome or shiny swatch, or `<base>.p|s|a`. */
  palette: [string, string, string];
  hue: number;
  pattern: Pattern;
  size: SizeGene;
  shiny: boolean;
  mutations: Mutation[];
  /** Shape variation (ADR-0039). Absent on older genomes: drawn as cut. */
  morph?: Morph;
  /** Variants the creature shows (data/creature-variants.json), besides shiny and chimera. */
  variants?: string[];
  /** Hidden single copies of recessive variants. */
  carriers?: string[];
  /** Code-drawn body parts on fixed anchors (ADR-0045). Absent on older genomes: none. */
  features?: CreatureFeatures;
};

export const MUTATION_RATE = 0.02;
export const SHINY_RATE = 1 / 256;

// --- palette ids -------------------------------------------------------------

const NATURAL_KEYS = ["p", "s", "a"] as const;

export function isSwatchId(id: string): boolean {
  if (ALL_SWATCHES.some((s) => s.id === id)) {
    return true;
  }
  const dot = id.lastIndexOf(".");
  return (
    dot > 0 &&
    CREATURE_BASES.has(id.slice(0, dot)) &&
    (NATURAL_KEYS as readonly string[]).includes(id.slice(dot + 1))
  );
}

export function naturalPalette(baseId: string): [string, string, string] {
  return [`${baseId}.p`, `${baseId}.s`, `${baseId}.a`];
}

// --- palette harmony -----------------------------------------------------------------

/** The 8-shade ramp a palette id names (a swatch, or a base's natural ramp). */
export function rampForId(id: string): Ramp {
  const swatch = ALL_SWATCHES.find((s) => s.id === id);
  if (swatch) {
    return swatchRamp(swatch);
  }
  const dot = id.lastIndexOf(".");
  const base = getBase(id.slice(0, dot));
  const key = id.slice(dot + 1) as "p" | "s" | "a";
  return base.swatches[key].map(hexToRgb);
}

/**
 * Colour harmony of a palette, 0..1 (ADR-0039). Penalises markings that
 * vanish into the coat (primary and secondary mid-tones nearly equal) and
 * vibrating clashes (two saturated, near-complementary colours at the same
 * lightness).
 */
export function paletteHarmony(palette: readonly string[], hue = 0): number {
  const mid = palette.map((id) => {
    const ramp = shiftRamp(rampForId(id), hue * 30);
    return rgbToOklab(ramp[4] as Rgb);
  });
  const [p, s] = mid as unknown as [number[], number[]];
  const dE = Math.hypot(
    (p[0] as number) - (s[0] as number),
    (p[1] as number) - (s[1] as number),
    (p[2] as number) - (s[2] as number),
  );
  const muddy = dE < 0.03 ? 1 - dE / 0.03 : 0;
  const cp = Math.hypot(p[1] as number, p[2] as number);
  const cs = Math.hypot(s[1] as number, s[2] as number);
  const hp = Math.atan2(p[2] as number, p[1] as number);
  const hs = Math.atan2(s[2] as number, s[1] as number);
  const dh = Math.abs(((((hp - hs) * 180) / Math.PI + 540) % 360) - 180);
  const dl = Math.abs((p[0] as number) - (s[0] as number));
  const clash =
    cp > 0.1 && cs > 0.1 && dh > 110 && dh < 170 && dl < 0.1
      ? Math.min(1, (Math.min(cp, cs) - 0.1) / 0.06 + 0.5)
      : 0;
  return Math.max(0, 1 - 0.5 * muddy - 0.7 * clash);
}

/** Below this, a palette's secondary colour is swapped for a harmonious one. */
export const MIN_HARMONY = 0.5;

/** Swaps the secondary (then accent) swatch, deterministically, until the palette is harmonious. */
export function harmonizePalette(genome: CreatureGenome): void {
  if (paletteHarmony(genome.palette, genome.hue) >= MIN_HARMONY) return;
  const biome = getBase(genome.body).biome;
  const options = [
    ...BIOME_SWATCHES.filter((sw) => sw.biome === biome),
    ...BIOME_SWATCHES.filter((sw) => sw.biome !== biome),
  ].map((sw) => sw.id);
  let best = genome.palette[1];
  let bestScore = -1;
  for (const id of options) {
    const score = paletteHarmony([genome.palette[0], id, genome.palette[2]], genome.hue);
    if (score >= MIN_HARMONY) {
      genome.palette[1] = id;
      return;
    }
    if (score > bestScore) {
      bestScore = score;
      best = id;
    }
  }
  genome.palette[1] = best;
}

// --- compatibility -------------------------------------------------------------

/**
 * Combinations that fail the composer's quality gate, from the exhaustive fit
 * run (scripts/art/build-creature-fit.ts, data/creature-fit.json). Keys are
 * `body|slot|donor`.
 */
let FIT_BLOCKED: ReadonlySet<string> = new Set(
  Object.keys((fitJson as { blocked: Record<string, string> }).blocked),
);

/** Replaces the fit table (the fit build starts from an empty one). */
export function setFitTable(blocked: Record<string, string>): void {
  FIT_BLOCKED = new Set(Object.keys(blocked));
}

function kindAllowed(body: CreatureBase, slot: GenomeSlot, kind: PartKind | undefined): boolean {
  if (!kind) {
    return false;
  }
  const table = COMPATIBILITY[body.type];
  const list: readonly string[] =
    slot === "frontLimbs" || slot === "backLimbs"
      ? table.limbs
      : slot === "head"
        ? table.head
        : slot === "tail"
          ? table.tail
          : slot === "wings"
            ? table.wings
            : table.crest;
  return list.includes(kind);
}

/** Limbs are required where the body has its own legs and impossible where it has none. */
export function slotRequired(bodyId: string, slot: GenomeSlot): boolean {
  const body = getBase(bodyId);
  if (slot === "head") {
    return true;
  }
  // A seahorse needs its own tail curl and its own mane: without the mane
  // joining head to body it reads as a bare crescent (ADR-0039).
  if ((slot === "tail" || slot === "crest") && uprightBody(body)) return true;
  // A small body that is mostly its tail (a lagoon ray, a dragonfly) shrinks
  // to a speck without it, and a moth or a bat is mostly wings (ADR-0047).
  if (slot === "tail" && tailCarriesShape(body)) return true;
  if (slot === "wings" && wingsCarryShape(body)) return true;
  return (slot === "frontLimbs" || slot === "backLimbs") && hasOwn(body, slot);
}

/** Bodies under this many pixels whose own tail is at least half their size need a tail. */
export const TAIL_SHAPE_BODY_PX = 200;

function tailCarriesShape(body: CreatureBase): boolean {
  const tail = body.parts.tail;
  return (
    tail !== undefined &&
    body.parts.body.px < TAIL_SHAPE_BODY_PX &&
    tail.px >= body.parts.body.px * 0.5
  );
}

/** The body's own tail or wings carry its shape, so it never takes another's (ADR-0047). */
export function keepsOwnPart(bodyId: string, slot: GenomeSlot): boolean {
  const body = getBase(bodyId);
  return (slot === "tail" && tailCarriesShape(body)) || (slot === "wings" && wingsCarryShape(body));
}

/** Wings at least as big as the body they grow from are what the animal is (a moth, a bat). */
function wingsCarryShape(body: CreatureBase): boolean {
  const wings = body.parts.wings;
  return wings !== undefined && wings.px >= body.parts.body.px;
}

function hasOwn(body: CreatureBase, slot: PartSlot): boolean {
  return body.parts.body.own?.includes(slot) ?? false;
}

function withinRatio(a: number, b: number, ratio: number): boolean {
  return a <= b * ratio && b <= a * ratio;
}

export type SlotCheck = { ok: true } | { ok: false; reason: string };

/**
 * Whether the part of `partBaseId` may fill `slot` on a creature with body
 * `bodyId`. `chimera` lifts the kind table (a mutation), never the fit rules
 * or socket rules. A crest is judged against the head it sits on (`headId`,
 * the body's own head when omitted), every other slot against the body.
 */
export function checkSlot(
  bodyId: string,
  slot: GenomeSlot,
  partBaseId: string | null,
  chimera = false,
  headId: string = bodyId,
): SlotCheck {
  const body = getBase(bodyId);
  if (partBaseId === null) {
    return slotRequired(bodyId, slot) ? { ok: false, reason: `${slot} is required` } : { ok: true };
  }
  const donor = CREATURE_BASES.get(partBaseId);
  if (!donor) {
    return { ok: false, reason: `unknown base ${partBaseId}` };
  }
  const part = donor.parts[slot];
  if (!part) {
    return { ok: false, reason: `${partBaseId} has no ${slot}` };
  }
  // Crests are tried on the head they sit on, every other part on the body.
  const fitKey =
    slot === "crest" ? `${headId}|crest|${partBaseId}` : `${bodyId}|${slot}|${partBaseId}`;
  if (FIT_BLOCKED.has(fitKey) && partBaseId !== (slot === "crest" ? headId : bodyId)) {
    return { ok: false, reason: `${partBaseId} ${slot} does not draw cleanly on ${bodyId}` };
  }
  if (slot === "crest") {
    return checkCrest(headId, partBaseId, chimera);
  }
  // An upright legless body (a seahorse) stands on the curl of its own tail;
  // any other tail leaves a hollow crescent (ADR-0039). Chimera included.
  if (slot === "tail" && partBaseId !== bodyId && uprightBody(body)) {
    return { ok: false, reason: `${bodyId} stands on its own tail` };
  }
  // Parts that carry the animal's shape stay its own (ADR-0047): a lagoon ray
  // or a dragonfly without its long tail, a moth, bat or drake without its
  // wings, shrinks or turns into another animal stacked on the first.
  if (keepsOwnPart(bodyId, slot) && partBaseId !== bodyId) {
    // Shape-carrying wings may trade for another animal's of the same kind
    // (a moth's for a dragonfly's), never for a lesser part.
    const swap =
      slot === "wings" && keepsOwnPart(partBaseId, "wings") && body.parts.wings?.kind === part.kind;
    if (!swap) return { ok: false, reason: `${bodyId} keeps its own ${slot}` };
  }
  if ((slot === "frontLimbs" || slot === "backLimbs") && !hasOwn(body, slot)) {
    return { ok: false, reason: `${bodyId} has no ${slot} socket` };
  }
  // Wings, fins, spines and humps sit on a back that was drawn for them; on any
  // other body they would float off the default socket (ADR-0039), chimera or not.
  if (slot === "wings" && !hasOwn(body, "wings")) {
    return { ok: false, reason: `${bodyId} has no wings socket` };
  }
  if (!chimera && !kindAllowed(body, slot, part.kind)) {
    return { ok: false, reason: `${body.type} body does not take ${part.kind} ${slot}` };
  }
  // One animal (ADR-0047): heads and legs from the body's family and stance,
  // tails and wings from families that suit it.
  const family = familyCheck(bodyId, slot, partBaseId, part.kind, chimera, undefined, body.type);
  if (!family.ok) return family;
  const own = body.parts[slot];
  // Kin (ADR-0048): a donor of the body's own family and stance passed the
  // one-animal rule, so its fit is judged on the drawn sprite (the fit table
  // and the gate) more than by these up-front size ratios.
  const slack = isKin(bodyId, partBaseId) ? KIN_RATIO_SLACK : 1;
  if (own?.seam && part.seam && !withinRatio(own.seam, part.seam, SEAM_FIT_RATIO * slack)) {
    return { ok: false, reason: `${slot} seam does not fit` };
  }
  if (slot === "head") {
    const bodyHead = body.parts.head;
    if (!withinRatio(bodyHead.px, part.px, HEAD_AREA_RATIO * slack)) {
      return { ok: false, reason: "head is out of scale with the body" };
    }
    if (
      !withinRatio(bodyHead.w, part.w, HEAD_BOX_RATIO * slack) ||
      !withinRatio(bodyHead.h, part.h, HEAD_BOX_RATIO * slack)
    ) {
      return { ok: false, reason: "head shape does not fit the neck" };
    }
    if (bodyHead.seamDir && part.seamDir && bodyHead.seamDir !== part.seamDir) {
      return { ok: false, reason: "head joins the neck the other way" };
    }
  }
  // A foreign tail or wings in scale with the ones the body was drawn with
  // (ADR-0047): a lagoon ray that swaps its long tail and wide fins for a
  // puffer's stubs shrinks to a speck, a long tail on a small body drags.
  if (
    (slot === "tail" || slot === "wings") &&
    own &&
    !withinRatio(own.px, part.px, PART_AREA_RATIO)
  ) {
    return { ok: false, reason: `${slot} is out of scale with the body` };
  }
  if ((slot === "frontLimbs" || slot === "backLimbs") && own) {
    if (!withinRatio(own.h, part.h, LIMB_HEIGHT_RATIO * slack)) {
      return { ok: false, reason: `${slot} are out of scale with the body` };
    }
  }
  return { ok: true };
}

/** How much the up-front size ratios widen for a kin donor (ADR-0048). */
export const KIN_RATIO_SLACK = 1.5;

/** Same family and the same stance (or both legless): the same kind of animal. */
export function isKin(bodyId: string, donorId: string): boolean {
  return familyOf(bodyId) === familyOf(donorId) && LIMB_STANCE[bodyId] === LIMB_STANCE[donorId];
}

/** Taller than wide and legless (same rule as the composer's isUprightBody). */
function uprightBody(base: ReturnType<typeof getBase>): boolean {
  const b = base.parts.body;
  return !base.parts.frontLimbs && !base.parts.backLimbs && b.h > b.w * 1.2;
}

/**
 * Crests cut as a mane or frill running down the neck and back (ADR-0039).
 * On any other head they drape over the body as a post or flag, so they are
 * never donated (chimera included).
 */
const DRAPED_CRESTS: ReadonlySet<string> = new Set([
  "coral-seahorse",
  "kelp-serpent",
  "leaf-chameleon",
]);

/**
 * Narrow horns cut as a single curved post (ADR-0042). On a bug's head they
 * read as horns; on any other head they become a hair-thin stalk that reads
 * as noise at 48 px, so they are donated only to bug heads (chimera included).
 */
export const WIRY_CRESTS: ReadonlySet<string> = new Set([
  "brass-beetle",
  "bark-rhino-beetle",
  "ember-drake",
]);

/** Heads whose crest socket sits in or under their body's silhouette (a tilted snout, a spine dome). */
const OWN_CREST_ONLY_HEADS: ReadonlySet<string> = new Set(["coral-seahorse", "thistle-hedgehog"]);

/** Whether the crest of `crestBaseId` suits the head of `headId` (kind and width). */
export function checkCrest(headId: string, crestBaseId: string, chimera = false): SlotCheck {
  const head = CREATURE_BASES.get(headId)?.parts.head;
  const crest = CREATURE_BASES.get(crestBaseId)?.parts.crest;
  if (!head || !crest) {
    return { ok: false, reason: `${crestBaseId} has no crest` };
  }
  if (headId !== crestBaseId) {
    if (DRAPED_CRESTS.has(crestBaseId)) {
      return { ok: false, reason: `${crestBaseId}'s crest drapes over its back` };
    }
    if (OWN_CREST_ONLY_HEADS.has(headId)) {
      return { ok: false, reason: `${headId} wears only its own crest` };
    }
    if (WIRY_CRESTS.has(crestBaseId) && head.kind !== "bug") {
      return { ok: false, reason: `${crestBaseId}'s horn is a thin stalk off a bug's head` };
    }
  }
  const family = familyCheck(headId, "crest", crestBaseId, crest.kind, chimera, head.kind);
  if (!family.ok) return family;
  const headKind = (head.kind ?? "beast") as HeadKind;
  if (!chimera && !CREST_BY_HEAD[headKind].includes(crest.kind as CrestKind)) {
    return { ok: false, reason: `${headKind} head does not wear ${crest.kind}` };
  }
  const ownCrest = getBase(headId).parts.crest;
  const limit = ownCrest ? ownCrest.w * CREST_WIDTH_RATIO : head.w * 0.9;
  if (crest.w > Math.max(limit, 6)) {
    return { ok: false, reason: "crest is too wide for the head" };
  }
  // A foreign crest may not outweigh the head it sits on (ADR-0047): a ram's
  // curled horns on a stag's small head read as a box.
  if (headId !== crestBaseId && crest.px > head.px * CREST_AREA_RATIO) {
    return { ok: false, reason: "crest is too heavy for the head" };
  }
  return { ok: true };
}

/** Front and back legs must be of similar height so all feet reach one ground line. */
export function checkLimbPair(front: string | null, back: string | null): SlotCheck {
  if (front === null || back === null || front === back) {
    return { ok: true };
  }
  const f = CREATURE_BASES.get(front)?.parts.frontLimbs;
  const b = CREATURE_BASES.get(back)?.parts.backLimbs;
  if (f && b && !withinRatio(f.h, b.h, LIMB_PAIR_RATIO)) {
    return { ok: false, reason: "front and back legs differ too much in height" };
  }
  if (f && b && !limbStanceMatch(front, back)) {
    return { ok: false, reason: "front and back legs come from different kinds of animal" };
  }
  return { ok: true };
}

/** Every base whose part fits `slot` on this body, in base order. */
export function compatibleParts(
  bodyId: string,
  slot: GenomeSlot,
  chimera = false,
  headId: string = bodyId,
): string[] {
  return CREATURE_PARTS.bases
    .filter((base) => checkSlot(bodyId, slot, base.id, chimera, headId).ok)
    .map((base) => base.id);
}

/** The ADR-0033 body-type table, kept so genomes made under it stay valid. */
const LEGACY_COMPATIBILITY: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> =
  {
    quadruped: {
      head: ["beast", "serpent"],
      limbs: ["leg"],
      tail: ["tail", "feather-tail"],
      wings: ["membrane", "spines", "hump"],
      crest: ["ears", "horns", "antlers", "frill", "gills"],
    },
    biped: {
      head: ["beast"],
      limbs: ["leg"],
      tail: ["tail"],
      wings: ["spines", "membrane", "hump"],
      crest: ["ears", "horns", "antlers", "frill"],
    },
    avian: {
      head: ["bird"],
      limbs: ["talon"],
      tail: ["feather-tail", "tail"],
      wings: ["membrane", "insect"],
      crest: ["frill", "ears", "horns", "antlers"],
    },
    aquatic: {
      head: ["fish", "serpent"],
      limbs: ["fin"],
      tail: ["fin-tail"],
      wings: ["dorsal-fin", "spines"],
      crest: ["frill", "gills", "horns"],
    },
    insectoid: {
      head: ["bug"],
      limbs: ["bug-leg", "claw"],
      tail: ["abdomen"],
      wings: ["insect", "spines"],
      crest: ["antennae", "horns"],
    },
    serpent: {
      head: ["serpent", "beast", "fish"],
      limbs: ["leg"],
      tail: ["tail", "fin-tail"],
      wings: ["dorsal-fin", "spines", "membrane"],
      crest: ["frill", "horns", "gills", "antlers"],
    },
  };

/**
 * Whether a slot met the ADR-0033 rules (kind table, seam ratio 2.2, head area
 * 2.4). A part its donor no longer has (re-sliced in ADR-0039) is accepted:
 * the composer draws the creature without it.
 */
function legacySlotOk(
  bodyId: string,
  slot: GenomeSlot,
  partBaseId: string | null,
  chimera: boolean,
): boolean {
  const body = getBase(bodyId);
  if (partBaseId === null) return slot !== "head";
  const donor = CREATURE_BASES.get(partBaseId);
  if (!donor) return false;
  const part = donor.parts[slot];
  if (!part) return slot !== "head";
  const key =
    slot === "frontLimbs" || slot === "backLimbs" ? "limbs" : slot === "head" ? "head" : slot;
  if (!chimera && !(LEGACY_COMPATIBILITY[body.type]?.[key] ?? []).includes(part.kind ?? "")) {
    return false;
  }
  const own = body.parts[slot];
  if (slot !== "crest" && own?.seam && part.seam && !withinRatio(own.seam, part.seam, 2.2)) {
    return false;
  }
  return slot !== "head" || withinRatio(body.parts.head.px, part.px, 2.4);
}

export type ValidateOptions = {
  /**
   * Apply the current (ADR-0039) part rules only. Off by default: a genome
   * that met the ADR-0033 rules when it was made stays valid, so creatures
   * already stored on the server never become invalid; the composer repairs
   * any combination that no longer draws cleanly (resolveGenome).
   */
  strict?: boolean;
};

/**
 * Problems with a genome, empty when valid. Every slot must pass the current
 * part rules, or (unless `strict`) the ADR-0033 rules it was created under.
 */
export function validateGenome(genome: CreatureGenome, options: ValidateOptions = {}): string[] {
  const problems: string[] = [];
  if (genome.v !== 1) {
    problems.push("unknown genome version");
  }
  if (!CREATURE_BASES.has(genome.body)) {
    return [...problems, `unknown body ${genome.body}`];
  }
  if (!CREATURE_BASES.has(genome.head)) {
    return [...problems, `unknown base ${genome.head}`];
  }
  let strictOk = true;
  for (const slot of GENOME_SLOTS) {
    const chimera = genome.mutations.includes(`chimera-${slot}`);
    const check = checkSlot(genome.body, slot, genome[slot], chimera, genome.head);
    if (check.ok) continue;
    strictOk = false;
    if (options.strict || !legacySlotOk(genome.body, slot, genome[slot], chimera)) {
      problems.push(check.reason);
    }
  }
  const pair = checkLimbPair(genome.frontLimbs, genome.backLimbs);
  if (!pair.ok && (options.strict || strictOk)) {
    problems.push(pair.reason);
  }
  if (!EYE_STYLES.includes(genome.eyes)) problems.push("unknown eyes");
  if (!PATTERNS.includes(genome.pattern)) problems.push("unknown pattern");
  if (!SIZES.includes(genome.size)) problems.push("unknown size");
  if (!Number.isInteger(genome.hue) || genome.hue < 0 || genome.hue >= HUE_STEPS) {
    problems.push("hue out of range");
  }
  if (genome.palette.length !== 3 || !genome.palette.every(isSwatchId)) {
    problems.push("unknown palette swatch");
  }
  if (genome.morph !== undefined) {
    const m = genome.morph;
    if (!POSTURES.includes(m.posture)) problems.push("unknown posture");
    for (const gene of SHAPE_GENES) {
      const v = m.shape?.[gene];
      if (!Number.isInteger(v) || (v as number) < -2 || (v as number) > 2) {
        problems.push(`shape ${gene} out of range`);
      }
    }
    for (const gene of EXTRA_SHAPE_GENES) {
      const v = m.shape?.[gene];
      if (v === undefined) continue;
      if (!Number.isInteger(v) || v < -2 || v > 2) problems.push(`shape ${gene} out of range`);
    }
    if (m.extra !== null) {
      if (!APPENDAGES.includes(m.extra)) problems.push("unknown appendage");
      else if (CREATURE_BASES.has(genome.head) && !appendageAllowed(genome, m.extra)) {
        problems.push(`no room for ${m.extra}`);
      }
    }
    if (!Number.isInteger(m.extraSize) || m.extraSize < 0 || m.extraSize > 2) {
      problems.push("appendage size out of range");
    }
  }
  if (genome.features !== undefined) problems.push(...featureProblems(genome));
  for (const list of [genome.variants, genome.carriers]) {
    if (list !== undefined && (!Array.isArray(list) || !list.every(isStoredVariant))) {
      problems.push("unknown variant");
    }
  }
  if (genome.variants !== undefined) {
    const kept = normalizeVariants(genome.variants);
    if (kept.length !== genome.variants.length || genome.variants.length > MAX_EXPRESSED_VARIANTS) {
      problems.push("conflicting variants");
    }
  }
  return problems;
}

export function isCreatureGenome(value: unknown): value is CreatureGenome {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const g = value as Partial<CreatureGenome>;
  if (
    g.v !== 1 ||
    typeof g.body !== "string" ||
    typeof g.head !== "string" ||
    !Array.isArray(g.palette) ||
    !Array.isArray(g.mutations)
  ) {
    return false;
  }
  try {
    return validateGenome(g as CreatureGenome).length === 0;
  } catch {
    return false;
  }
}

/** Every part comes from one base, in its natural colours: the founder look. */
export function founderGenome(baseId: string): CreatureGenome {
  const base = getBase(baseId);
  const own = (slot: GenomeSlot) => (base.parts[slot] ? baseId : null);
  return {
    v: 1,
    body: baseId,
    head: baseId,
    crest: own("crest"),
    wings: own("wings"),
    tail: own("tail"),
    frontLimbs: own("frontLimbs"),
    backLimbs: own("backLimbs"),
    eyes: "round",
    palette: naturalPalette(baseId),
    hue: 0,
    pattern: "none",
    size: 2,
    shiny: false,
    mutations: [],
  };
}

// --- random wild genomes -------------------------------------------------------

/**
 * The RNG for genomes and eggs. ADR-0033 added its own avalanche here because
 * `createRng`'s old FNV-1a seed hash was weak for seeds differing only in their
 * last character; ADR-0038 fixed that in `createRng` itself, so this is now an
 * alias kept for callers and readability.
 */
export function creatureRng(seed: string): Rng {
  return createRng(seed);
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[rng.nextInt(0, items.length)] as T;
}

function weightedPick<T>(rng: Rng, items: ReadonlyArray<readonly [T, number]>): T {
  const total = items.reduce((sum, [, w]) => sum + w, 0);
  let roll = rng.nextFloat() * total;
  for (const [item, weight] of items) {
    roll -= weight;
    if (roll < 0) {
      return item;
    }
  }
  return (items[items.length - 1] as readonly [T, number])[0];
}

/** Chance an optional slot is filled, depending on whether the body's own base had one. */
const PRESENCE: Readonly<Record<"crest" | "wings" | "tail", { own: number; other: number }>> = {
  crest: { own: 0.85, other: 0.3 },
  wings: { own: 0.9, other: 0.08 },
  tail: { own: 0.95, other: 0.15 },
};

function choosePart(
  rng: Rng,
  body: CreatureBase,
  slot: GenomeSlot,
  biome: BiomeId,
  candidates: string[],
): string {
  const own = candidates.includes(body.id) ? body.id : null;
  if (own && rng.nextFloat() < 0.3) {
    return own;
  }
  const local = candidates.filter((id) => getBase(id).biome === biome);
  if (local.length > 0 && rng.nextFloat() < 0.55) {
    return pick(rng, local);
  }
  void slot;
  return pick(rng, candidates);
}

export type RandomGenomeOptions = {
  /** Biome the creature is native to: its body comes from there; parts and palette lean to it. */
  biome?: BiomeId;
  /** Chance of one mutation; defaults to MUTATION_RATE. */
  mutationRate?: number;
  /** Chance of a shiny; defaults to SHINY_RATE. */
  shinyRate?: number;
  /**
   * Weight of each candidate body (bases of the biome). Defaults to 1, or 0.15
   * for the two rare bases. Wild spawns (ADR-0038) shift it by rarity and by
   * the World Pulse's species multipliers.
   */
  bodyWeight?: (base: CreatureBase) => number;
  /** Where and when it was found: weather, phase and source unlock context variants. */
  context?: CaptureContext;
};

/** Chance a wild creature with fewer than two foreign parts wears a base's natural colours (others 0.3). */
export const NATURAL_PALETTE_FEW_PARTS = 0.08;
/** Chance a wild creature is a purebred: every part from its body's base. */
export const PUREBRED_RATE = 0.04;
/** Wild non-purebreds take at least this many slots from other bases (when the body allows). */
export const MIN_FOREIGN_SLOTS = 3;

/** Slots filled from a base other than the body's. */
export function foreignSlots(genome: CreatureGenome): number {
  return GENOME_SLOTS.filter((slot) => genome[slot] !== null && genome[slot] !== genome.body)
    .length;
}

/** Every part from the body's base (the founder's parts; colours and morph may still differ). */
export function isPurebred(genome: CreatureGenome): boolean {
  const body = getBase(genome.body);
  return GENOME_SLOTS.every((slot) => genome[slot] === (body.parts[slot] ? body.id : null));
}

function slotOptions(genome: CreatureGenome, slot: GenomeSlot): string[] {
  return compatibleParts(genome.body, slot, false, genome.head).filter(
    (id) =>
      (slot !== "backLimbs" || checkLimbPair(genome.frontLimbs, id).ok) &&
      (slot !== "frontLimbs" || checkLimbPair(id, genome.backLimbs).ok),
  );
}

/**
 * Raises the number of foreign slots to `target` (or as many as the body
 * allows) by swapping own or empty slots for parts from other bases, in a
 * shuffled slot order. Crest choices follow a changed head.
 */
function addForeignParts(genome: CreatureGenome, rng: Rng, target: number, biome: BiomeId): void {
  const order = GENOME_SLOTS.map((slot) => [slot, rng.nextFloat()] as const);
  order.sort((x, y) => x[1] - y[1]);
  for (const [slot] of order) {
    if (foreignSlots(genome) >= target) return;
    if (genome[slot] !== null && genome[slot] !== genome.body) continue;
    const options = slotOptions(genome, slot).filter((id) => id !== genome.body);
    if (options.length === 0) continue;
    // A slot with one or two foreign options would make every creature of this
    // body the same hybrid; some keep their own part instead (ADR-0047).
    if (options.length <= 2 && rng.nextFloat() < 0.6 / options.length) continue;
    const local = options.filter((id) => getBase(id).biome === biome);
    genome[slot] = pick(rng, local.length > 0 && rng.nextFloat() < 0.5 ? local : options);
    repairGenome(genome);
  }
}

const SHAPE_STEPS: ReadonlyArray<readonly [number, number]> = [
  [-2, 1],
  [-1, 2],
  [0, 3],
  [1, 2],
  [2, 1],
];

/** Appendages a genome can carry: head ones need a bare head, back ones a bare back. */
export function appendageAllowed(genome: CreatureGenome, extra: Appendage): boolean {
  if (appendageClashes(genome, extra)) return false;
  const type = getBase(genome.body).type;
  switch (extra) {
    case "horns":
    case "antlers":
      return genome.crest === null && getBase(genome.head).parts.head.kind !== "fish";
    case "frill":
      return genome.crest === null;
    case "spikes":
      return genome.wings === null;
    case "fin":
      return genome.wings === null && (type === "aquatic" || type === "serpent");
    case "tuft":
      return genome.tail !== null || genome.crest === null;
  }
}

/** A legacy appendage and a feature (ADR-0045) never fight over one anchor. */
function appendageClashes(genome: CreatureGenome, extra: Appendage): boolean {
  const f = genome.features;
  if (!f) return false;
  switch (extra) {
    case "horns":
    case "antlers":
    case "frill":
      return f.top !== undefined;
    case "spikes":
    case "fin":
      return f.back !== undefined;
    case "tuft":
      return genome.tail !== null ? f.tip !== undefined : f.top !== undefined;
  }
}

/** Chance a wild creature grows a code-drawn appendage (ADR-0039), and an upright or bare one (ADR-0042). */
export const APPENDAGE_CHANCE = 0.4;
export const UPRIGHT_APPENDAGE_CHANCE = 0.8;

function randomMorph(rng: Rng, genome: CreatureGenome): Morph {
  const posture = weightedPick<Posture>(rng, [
    ["standard", 5],
    ["crouched", 1],
    ["tall", 1],
    ["long", 1],
  ]);
  const shape = Object.fromEntries(
    SHAPE_GENES.map((gene) => [gene, weightedPick(rng, SHAPE_STEPS)]),
  ) as Morph["shape"];
  // ADR-0048: trunk length, wing span and tail curl. Bodies with few
  // compatible parts (a bat, a moth, a seal, a ray) get their variety here.
  for (const gene of EXTRA_SHAPE_GENES) shape[gene] = weightedPick(rng, SHAPE_STEPS);
  const allowed = APPENDAGES.filter((a) => appendageAllowed(genome, a));
  // An upright body (a seahorse) keeps its own head, crest and tail, so its
  // appendage (a dorsal fin, back spines, a tail tuft) is most of its shape
  // variety: it grows one more often (ADR-0042).
  // So does a bare creature, with neither crest nor tail (a bat): an
  // appendage is the shape it would otherwise lack.
  const bare = genome.crest === null && genome.tail === null;
  const chance =
    uprightBody(getBase(genome.body)) || bare ? UPRIGHT_APPENDAGE_CHANCE : APPENDAGE_CHANCE;
  const extra = allowed.length > 0 && rng.nextFloat() < chance ? pick(rng, allowed) : null;
  return { posture, shape, extra, extraSize: extra ? rng.nextInt(0, 3) : 0 };
}

// --- features (ADR-0045) -----------------------------------------------------------

/**
 * Whether a genome can wear a feature: it must suit the head, body or tail
 * kind, and its anchor must be free (top features need a bare head, back
 * features a bare back, tip features a tail, a code-drawn tail no tail part),
 * with no legacy appendage on the same anchor. Upright bodies (seahorses)
 * keep their own back, tail curl and outline (ADR-0042), so they take only
 * face and neck features.
 */
export function featureAllowed(genome: CreatureGenome, kind: FeatureKind): boolean {
  const rule = FEATURE_RULES[kind] as {
    slot: FeatureSlot;
    heads?: readonly string[];
    bodies?: readonly string[];
    tails?: readonly string[];
  };
  if (!CREATURE_BASES.has(genome.body) || !CREATURE_BASES.has(genome.head)) return false;
  const body = getBase(genome.body);
  const head = getBase(genome.head);
  const headKind = head.parts.head.kind ?? "beast";
  if (rule.heads && !rule.heads.includes(headKind)) return false;
  if (rule.bodies && !rule.bodies.includes(body.type)) return false;
  const extra = genome.morph?.extra ?? null;
  const upright = uprightBody(body);
  switch (rule.slot) {
    case "top":
      if (genome.crest !== null || LOW_HEADS.has(genome.head)) return false;
      if (kind.startsWith("ears") && EARED_HEADS.has(genome.head)) return false;
      if (extra === "horns" || extra === "antlers" || extra === "frill") return false;
      return !(extra === "tuft" && genome.tail === null);
    case "face":
      return !LOW_HEADS.has(genome.head) || kind === "whiskers-barbel";
    case "neck": {
      if (LOW_HEADS.has(genome.head)) return false;
      const crestKind = genome.crest ? getBase(genome.crest).parts.crest?.kind : undefined;
      return crestKind !== "frill" && crestKind !== "gills";
    }
    case "back":
      return genome.wings === null && !upright && extra !== "spikes" && extra !== "fin";
    case "side":
      return !upright;
    case "tip": {
      if (genome.tail === null || upright || extra === "tuft") return false;
      const tailKind = getBase(genome.tail).parts.tail?.kind ?? "tail";
      return rule.tails === undefined || rule.tails.includes(tailKind);
    }
    case "tail":
      return genome.tail === null && !upright && genome.frontLimbs !== null;
  }
}

/** Problems with a genome's features, empty when valid. */
export function featureProblems(genome: CreatureGenome): string[] {
  const f = genome.features as unknown;
  if (typeof f !== "object" || f === null || Array.isArray(f)) return ["unknown features"];
  const problems: string[] = [];
  for (const [slot, feature] of Object.entries(f as Record<string, unknown>)) {
    if (!(FEATURE_SLOTS as readonly string[]).includes(slot)) {
      problems.push(`unknown feature slot ${slot}`);
      continue;
    }
    const { kind, size } = (feature ?? {}) as Partial<Feature>;
    if (!isFeatureKind(kind)) {
      problems.push("unknown feature");
      continue;
    }
    if (FEATURE_RULES[kind].slot !== slot) problems.push(`${kind} is not a ${slot} feature`);
    else if (!featureAllowed(genome, kind)) problems.push(`no room for ${kind}`);
    if (!Number.isInteger(size) || (size as number) < 0 || (size as number) > 2) {
      problems.push("feature size out of range");
    }
  }
  return problems;
}

/** Drops features the genome can no longer wear (after a part changed). */
export function pruneFeatures(genome: CreatureGenome): void {
  const f = genome.features;
  if (!f) return;
  const kept: CreatureFeatures = {};
  for (const slot of FEATURE_SLOTS) {
    const feature = f[slot];
    if (
      feature &&
      FEATURE_RULES[feature.kind]?.slot === slot &&
      featureAllowed(genome, feature.kind)
    ) {
      kept[slot] = feature;
    }
  }
  if (Object.keys(kept).length > 0) genome.features = kept;
  else delete genome.features;
}

/** Sets or clears one feature, keeping `features` absent when empty. */
export function setFeature(
  genome: CreatureGenome,
  slot: FeatureSlot,
  feature: Feature | null,
): void {
  const next: CreatureFeatures = { ...(genome.features ?? {}) };
  if (feature) next[slot] = feature;
  else delete next[slot];
  if (Object.keys(next).length > 0) genome.features = next;
  else delete genome.features;
}

/** Chance a wild creature grows a feature on each anchor, when it can. */
export const FEATURE_CHANCE: Readonly<Record<FeatureSlot, number>> = {
  tail: 0.55,
  back: 0.3,
  neck: 0.16,
  top: 0.42,
  side: 0.35,
  tip: 0.25,
  face: 0.28,
};
/** At most this many features on a wild creature, so it still reads at 48 px. */
export const MAX_WILD_FEATURES = 2;

/** Grows up to MAX_WILD_FEATURES features on a wild genome, anchors in a shuffled order. */
export function randomFeatures(genome: CreatureGenome, rng: Rng): void {
  const order = FEATURE_SLOTS.map((slot) => [slot, rng.nextFloat()] as const).sort(
    (x, y) => x[1] - y[1],
  );
  let n = Object.keys(genome.features ?? {}).length;
  for (const [slot] of order) {
    const roll = rng.nextFloat();
    const kind = rng.nextFloat();
    const size = rng.nextInt(0, FEATURE_SIZES.length);
    if (n >= MAX_WILD_FEATURES || genome.features?.[slot]) continue;
    // Only switched-on kinds grow (ADR-0046); the rolls are drawn either way,
    // so re-enabling a kind changes no other anchor's roll.
    const kinds = featureKindsFor(slot).filter(
      (k) => featureEnabled(k) && featureAllowed(genome, k),
    );
    if (kinds.length === 0 || roll >= FEATURE_CHANCE[slot]) continue;
    setFeature(genome, slot, {
      kind: kinds[Math.floor(kind * kinds.length)] as FeatureKind,
      size,
    });
    n++;
  }
}

/** Chance a parent's feature passes to the child when only that parent has one there. */
export const FEATURE_INHERIT = 0.6;
/** Chance a child grows a brand-new feature (a feature mutation). */
export const FEATURE_MUTATION_RATE = 0.04;

/**
 * Features in breeding (ADR-0045): on each anchor where both parents have
 * one, the child takes either; where only one has one, it passes on 60% of
 * the time. Sizes sometimes drift a step. A feature the child's parts cannot
 * wear (its head has a crest, its back has wings) is dropped, and now and
 * then a new feature appears.
 */
function breedFeatures(
  a: CreatureGenome,
  b: CreatureGenome,
  child: CreatureGenome,
  rng: Rng,
): void {
  delete child.features;
  for (const slot of FEATURE_SLOTS) {
    const fa = a.features?.[slot];
    const fb = b.features?.[slot];
    const which = rng.nextInt(0, 2);
    const pass = rng.nextFloat();
    const drift = rng.nextFloat();
    const step = rng.nextInt(0, 2) === 0 ? -1 : 1;
    const from = fa && fb ? (which === 0 ? fa : fb) : (fa ?? fb);
    if (!from || (!(fa && fb) && pass >= FEATURE_INHERIT)) continue;
    // A switched-off kind (ADR-0046) is not passed on.
    if (!featureEnabled(from.kind) || !featureAllowed(child, from.kind)) continue;
    const size = drift < 0.15 ? Math.max(0, Math.min(2, from.size + step)) : from.size;
    setFeature(child, slot, { kind: from.kind, size });
  }
  if (rng.nextFloat() < FEATURE_MUTATION_RATE) {
    const free = FEATURE_KINDS.filter(
      (k) =>
        featureEnabled(k) && !child.features?.[FEATURE_RULES[k].slot] && featureAllowed(child, k),
    );
    if (free.length > 0) {
      const kind = pick(rng, free);
      setFeature(child, FEATURE_RULES[kind].slot, { kind, size: rng.nextInt(0, 3) });
    }
  }
}

/** A wild creature, deterministic for `seed`. */
export function randomGenome(
  seed: number | string,
  options: RandomGenomeOptions = {},
): CreatureGenome {
  const rng = creatureRng(`genome:${seed}`);
  const bases = CREATURE_PARTS.bases;
  const biome = options.biome ?? pick(rng, bases).biome;
  // Wild creatures grow on a body native to their biome; rare bodies are rarer.
  const body = weightedPick(
    rng,
    bases
      .filter((b) => b.biome === biome)
      .map((b) => [b, options.bodyWeight ? options.bodyWeight(b) : b.rare ? 0.15 : 1] as const),
  );
  const genome = founderGenome(body.id);
  const purebred = rng.nextFloat() < PUREBRED_RATE;
  if (!purebred) {
    for (const slot of GENOME_SLOTS) {
      const candidates = slotOptions(genome, slot);
      if (candidates.length === 0) {
        if (!slotRequired(body.id, slot))
          (genome as Record<GenomeSlot, string | null>)[slot] = null;
        continue;
      }
      if (slot === "head" || slotRequired(body.id, slot)) {
        genome[slot] = choosePart(rng, body, slot, biome, candidates);
        continue;
      }
      if (slot === "frontLimbs" || slot === "backLimbs") {
        genome[slot] = null; // body has no socket for it
        continue;
      }
      const presence = PRESENCE[slot];
      const chance = body.parts[slot] ? presence.own : presence.other;
      genome[slot] =
        rng.nextFloat() < chance ? choosePart(rng, body, slot, biome, candidates) : null;
    }
    // Front and back legs often come from the same animal.
    if (genome.frontLimbs && genome.backLimbs && rng.nextFloat() < 0.5) {
      if (
        checkSlot(body.id, "backLimbs", genome.frontLimbs).ok &&
        checkLimbPair(genome.frontLimbs, genome.frontLimbs).ok
      ) {
        genome.backLimbs = genome.frontLimbs;
      }
    }
    repairGenome(genome);
    addForeignParts(genome, rng, MIN_FOREIGN_SLOTS, biome);
  }
  genome.eyes = pick(rng, EYE_STYLES);
  // Few-part bodies show their markings more often (ADR-0048): a plain coat
  // leaves colour as their only difference.
  const plainWeight = foreignSlots(genome) < 2 ? 1 : 3;
  genome.pattern = weightedPick(
    rng,
    PATTERNS.map((p) => [p, p === "none" ? plainWeight : 1] as const),
  );
  genome.size = pick(rng, SIZES);
  // Natural or local colours make every few-part creature of a body a twin of
  // the next, so where the parts vary little the coat varies more (ADR-0047).
  const fewParts = foreignSlots(genome) < 2;
  const naturalChance = fewParts ? NATURAL_PALETTE_FEW_PARTS : 0.3;
  if (rng.nextFloat() < naturalChance) {
    const donor = pick(
      rng,
      [genome.body, genome.head, genome.tail].filter((id): id is string => id !== null),
    );
    genome.palette = naturalPalette(donor);
    if (rng.nextFloat() < 0.5) genome.palette[2] = pick(rng, ACCENT_SWATCHES).id;
  } else {
    const local = BIOME_SWATCHES.filter((s) => s.biome === biome);
    genome.palette = [
      pick(rng, rng.nextFloat() < (fewParts ? 0.3 : 0.7) ? local : BIOME_SWATCHES).id,
      pick(rng, rng.nextFloat() < 0.5 ? local : BIOME_SWATCHES).id,
      pick(rng, rng.nextFloat() < 0.5 ? ACCENT_SWATCHES : BIOME_SWATCHES).id,
    ];
  }
  genome.morph = randomMorph(rng, genome);
  // Features (ADR-0045) replace the legacy appendages on wild creatures. The
  // upright bodies' back fin and spines went too (ADR-0047): at 48 px they
  // break into crumbs along the seahorse's back (the gate's split check).
  if (genome.morph.extra) {
    genome.morph = { ...genome.morph, extra: null, extraSize: 0 };
  }
  if (rng.nextFloat() < (options.mutationRate ?? MUTATION_RATE)) {
    mutate(genome, rng);
  }
  if (rng.nextFloat() < (options.shinyRate ?? SHINY_RATE)) {
    makeShiny(genome, rng);
  }
  repairGenome(genome);
  harmonizePalette(genome);
  const context: CaptureContext = { biome, ...options.context };
  const genes = rollWildVariants(rng, context);
  if (rng.nextFloat() < (getVariant("chimera")?.odds ?? 0)) {
    addChimeraPart(genome, rng);
  }
  if (genes.variants.length > 0) genome.variants = genes.variants;
  if (genes.carriers.length > 0) genome.carriers = genes.carriers;
  // Own stream, so adding features left every other gene of a seed as it was.
  if (!purebred) randomFeatures(genome, creatureRng(`features:${seed}`));
  return genome;
}

/** How strongly the Chimera prefers each slot: parts that change the outline most (ADR-0042). */
const CHIMERA_SLOT_WEIGHT: Readonly<Record<GenomeSlot, number>> = {
  head: 0,
  crest: 3,
  wings: 4,
  tail: 4,
  // Never the legs: a Chimera keeps its own legs so it still reads as an
  // animal standing up (ADR-0045; a dragonfly abdomen on an otter read as a slug).
  frontLimbs: 0,
  backLimbs: 0,
};

/**
 * A Chimera donor must stay a feature of the animal, not swallow it: at most
 * CHIMERA_MAX_PART_SHARE of the body's own pixels, and no insect abdomen on a
 * legged body (it lies along the ground over the legs). ADR-0045.
 */
export const CHIMERA_MAX_PART_SHARE = 0.6;

function chimeraDonorOk(genome: CreatureGenome, slot: GenomeSlot, id: string): boolean {
  const part = getBase(id).parts[slot];
  if (!part) return false;
  const body = getBase(genome.body);
  if (slot !== "crest" && part.px > body.parts.body.px * CHIMERA_MAX_PART_SHARE) return false;
  if (slot === "tail" && part.kind === "abdomen" && body.parts.frontLimbs) return false;
  return true;
}

/**
 * The Chimera variant: one extra part of a kind the body would never take,
 * flagged `chimera-<slot>`. It prefers the slots that change the outline most
 * (wings, tail, crest), an empty slot doubly, so the foreign part is plain to
 * see; the fit table (built with chimera donors too) keeps it attached. The
 * composer paints it and the back half in a second coat (ADR-0042).
 */
export function addChimeraPart(genome: CreatureGenome, rng: Rng): boolean {
  const mismatched = (slot: GenomeSlot) =>
    compatibleParts(genome.body, slot, true, genome.head).filter(
      (id) =>
        !checkSlot(genome.body, slot, id, false, genome.head).ok &&
        chimeraDonorOk(genome, slot, id) &&
        (slot !== "backLimbs" || checkLimbPair(genome.frontLimbs, id).ok) &&
        (slot !== "frontLimbs" || checkLimbPair(id, genome.backLimbs).ok),
    );
  const weighted = GENOME_SLOTS.filter(
    (s) => CHIMERA_SLOT_WEIGHT[s] > 0 && mismatched(s).length > 0,
  ).map((s) => [s, CHIMERA_SLOT_WEIGHT[s] * (genome[s] === null ? 2 : 1)] as const);
  if (weighted.length === 0) return false;
  const slot = weightedPick(rng, weighted);
  genome[slot] = pick(rng, mismatched(slot));
  if (!genome.mutations.includes(`chimera-${slot}`)) genome.mutations.push(`chimera-${slot}`);
  if (genome.morph?.extra && !appendageAllowed(genome, genome.morph.extra)) {
    genome.morph = { ...genome.morph, extra: null, extraSize: 0 };
  }
  return true;
}

function makeShiny(genome: CreatureGenome, rng: Rng): void {
  genome.shiny = true;
  genome.palette = [pick(rng, SHINY_SWATCHES).id, genome.palette[1], genome.palette[2]];
}

/**
 * Applies one mutation in place: a chimera part (any base, even one the body
 * type would refuse), a hue step, a new pattern or a new swatch.
 */
export function mutate(genome: CreatureGenome, rng: Rng): Mutation {
  const kind = weightedPick<"chimera" | "hue" | "pattern" | "palette">(rng, [
    ["chimera", 40],
    ["hue", 25],
    ["pattern", 20],
    ["palette", 15],
  ]);
  if (kind === "chimera") {
    const options = (slot: GenomeSlot) =>
      compatibleParts(genome.body, slot, true, genome.head).filter(
        (id) =>
          (slot !== "backLimbs" || checkLimbPair(genome.frontLimbs, id).ok) &&
          (slot !== "frontLimbs" || checkLimbPair(id, genome.backLimbs).ok),
      );
    const slots = GENOME_SLOTS.filter((slot) => options(slot).length > 0);
    const slot = pick(rng, slots);
    const id = pick(rng, options(slot));
    genome[slot] = id;
    const flag: Mutation = `chimera-${slot}`;
    const needsFlag = !checkSlot(genome.body, slot, id, false, genome.head).ok;
    genome.mutations = genome.mutations.filter((m) => m !== flag);
    if (needsFlag) {
      genome.mutations.push(flag);
    }
    repairGenome(genome);
    if (needsFlag) {
      return flag;
    }
    return addFlag(genome, "part", () => {});
  }
  if (kind === "hue") {
    return addFlag(genome, "hue", () => {
      genome.hue = (genome.hue + rng.nextInt(1, HUE_STEPS)) % HUE_STEPS;
    });
  }
  if (kind === "pattern") {
    return addFlag(genome, "pattern", () => {
      genome.pattern = pick(
        rng,
        PATTERNS.filter((p) => p !== genome.pattern),
      );
    });
  }
  return addFlag(genome, "palette", () => {
    const channel = rng.nextInt(0, 3);
    genome.palette[channel] = pick(rng, BIOME_SWATCHES).id;
  });
}

/**
 * Makes cross-slot rules hold after a slot changed: a crest that no longer
 * suits the head falls back to the head's own crest or none, and legs that no
 * longer pair fall back to the body's own pair.
 */
export function repairGenome(genome: CreatureGenome): void {
  const crestChimera = genome.mutations.includes("chimera-crest");
  if (
    genome.crest !== null &&
    !checkSlot(genome.body, "crest", genome.crest, crestChimera, genome.head).ok
  ) {
    const own = getBase(genome.head).parts.crest ? genome.head : null;
    genome.crest = own;
    genome.mutations = genome.mutations.filter((m) => m !== "chimera-crest");
  }
  if (genome.morph?.extra && !appendageAllowed(genome, genome.morph.extra)) {
    genome.morph = { ...genome.morph, extra: null, extraSize: 0 };
  }
  pruneFeatures(genome);
  if (!checkLimbPair(genome.frontLimbs, genome.backLimbs).ok) {
    const body = getBase(genome.body);
    genome.frontLimbs = body.parts.frontLimbs ? body.id : null;
    genome.backLimbs = body.parts.backLimbs ? body.id : null;
    genome.mutations = genome.mutations.filter(
      (m) => m !== "chimera-frontLimbs" && m !== "chimera-backLimbs",
    );
    pruneFeatures(genome);
  }
}

function addFlag(genome: CreatureGenome, flag: Mutation, apply: () => void): Mutation {
  apply();
  if (!genome.mutations.includes(flag)) {
    genome.mutations.push(flag);
  }
  return flag;
}

// --- breeding ---------------------------------------------------------------------

export type BreedResult = {
  child: CreatureGenome;
  mutated: Mutation | null;
  /** Parents' bodies came from different biomes. */
  crossBiome: boolean;
};

/**
 * A child genome from two parents (ADR-0033, living-world design 3.1): each
 * slot comes from one parent (head and crest usually together), palette
 * channels mix, and there is a MUTATION_RATE chance of one mutation and a
 * SHINY_RATE chance of a shiny. Parts that do not fit the child's body fall
 * back to the other parent's, then to the body's own.
 */
/** Same parts, main colour and hue: the child would read as a copy of that parent. */
function looksLike(child: CreatureGenome, parent: CreatureGenome): boolean {
  return (
    sameParts(child, parent) && child.palette[0] === parent.palette[0] && child.hue === parent.hue
  );
}

/**
 * An egg never hatches as a look-alike of a parent (ADR-0039). A child that
 * took every part and its main colour from one parent takes a part from the
 * other (head first); if no part of the other fits, it wears a parent's
 * marking colour as its main colour, or failing that shifts its hue a step.
 */
function avoidParentLook(child: CreatureGenome, a: CreatureGenome, b: CreatureGenome): void {
  for (const [parent, other] of [
    [a, b],
    [b, a],
  ] as const) {
    if (!looksLike(child, parent)) continue;
    for (const slot of GENOME_SLOTS) {
      const value = other[slot];
      if (
        value === child[slot] ||
        !checkSlot(child.body, slot, value, false, child.head).ok ||
        (slot === "backLimbs" && !checkLimbPair(child.frontLimbs, value).ok) ||
        (slot === "frontLimbs" && !checkLimbPair(value, child.backLimbs).ok)
      ) {
        continue;
      }
      const before = child[slot];
      (child as Record<GenomeSlot, string | null>)[slot] = value;
      repairGenome(child);
      if (!looksLike(child, a) && !looksLike(child, b)) return;
      (child as Record<GenomeSlot, string | null>)[slot] = before;
      repairGenome(child);
    }
  }
  if (!looksLike(child, a) && !looksLike(child, b)) return;
  const mains = new Set([a, b].filter((p) => sameParts(child, p)).map((p) => p.palette[0]));
  const marking = [a.palette[1], b.palette[1], a.palette[2], b.palette[2]].find(
    (c) => !mains.has(c),
  );
  if (marking && !child.shiny) {
    child.palette[0] = marking;
    harmonizePalette(child);
  } else child.hue = (child.hue + 1) % HUE_STEPS;
}

/** Outline-changing slots a child may take from the parent that did not give its body, in order. */
const MIX_SLOTS: readonly GenomeSlot[] = ["tail", "wings", "crest", "frontLimbs", "backLimbs"];

/**
 * Visible mixing (ADR-0042): a child shows both parents. When the head came
 * from the body's parent (so the silhouette is that parent's), the child
 * takes at least one outline part (tail, wings, crest, then legs) from the
 * other parent where one fits, and wears the other parent's main colour and
 * pattern. Returns whether the outline still came from one parent alone, in
 * which case `breed` gives the child the other parent's build (morph). A
 * child whose head came from the other parent already mixes, and is left alone.
 */
function mixParentLooks(
  child: CreatureGenome,
  bodyParent: CreatureGenome,
  other: CreatureGenome,
): boolean {
  if (child.head !== bodyParent.head || child.head === other.head) return false;
  const fits = (slot: GenomeSlot, value: string | null) =>
    value !== null &&
    checkSlot(child.body, slot, value, false, child.head).ok &&
    (slot !== "backLimbs" || checkLimbPair(child.frontLimbs, value).ok) &&
    (slot !== "frontLimbs" || checkLimbPair(value, child.backLimbs).ok);
  let mixed = MIX_SLOTS.some(
    (slot) =>
      other[slot] !== null && other[slot] !== bodyParent[slot] && child[slot] === other[slot],
  );
  for (const slot of MIX_SLOTS) {
    if (mixed) break;
    const value = other[slot];
    if (value === bodyParent[slot] || child[slot] === value || !fits(slot, value)) continue;
    (child as Record<GenomeSlot, string | null>)[slot] = value;
    repairGenome(child);
    mixed = child[slot] === value;
  }
  if (!child.shiny) {
    if (other.palette[0] !== bodyParent.palette[0]) child.palette[0] = other.palette[0];
    else if (other.palette[1] !== bodyParent.palette[0]) child.palette[0] = other.palette[1];
  }
  if (other.pattern !== bodyParent.pattern) child.pattern = other.pattern;
  return !mixed;
}

function sameParts(x: CreatureGenome, y: CreatureGenome): boolean {
  return x.body === y.body && GENOME_SLOTS.every((slot) => x[slot] === y[slot]);
}

export function breed(a: CreatureGenome, b: CreatureGenome, seed: number | string): BreedResult {
  const rng = creatureRng(`breed:${seed}`);
  const parents = [a, b] as const;
  const bodyParent = rng.nextInt(0, 2);
  const child = founderGenome((parents[bodyParent] as CreatureGenome).body);
  child.mutations = [];
  const crossBiome = getBase(a.body).biome !== getBase(b.body).biome;
  let headParent = rng.nextInt(0, 2);
  for (const slot of GENOME_SLOTS) {
    let first = rng.nextInt(0, 2);
    if (slot === "head") headParent = first;
    if (slot === "crest" && rng.nextFloat() < 0.7) first = headParent;
    const order = [parents[first], parents[1 - first]] as CreatureGenome[];
    let chosen: string | null | undefined;
    for (const parent of order) {
      const value = parent[slot];
      const chimera = parent.mutations.includes(`chimera-${slot}`);
      if (
        checkSlot(child.body, slot, value, chimera, child.head).ok &&
        (slot !== "backLimbs" || checkLimbPair(child.frontLimbs, value).ok)
      ) {
        chosen = value;
        if (
          value !== null &&
          chimera &&
          !checkSlot(child.body, slot, value, false, child.head).ok
        ) {
          child.mutations.push(`chimera-${slot}`);
        }
        break;
      }
    }
    if (chosen === undefined) {
      const ownBase = slot === "crest" ? child.head : child.body;
      const own = getBase(ownBase).parts[slot] ? ownBase : null;
      const fits = (id: string | null) =>
        checkSlot(child.body, slot, id, false, child.head).ok &&
        (slot !== "backLimbs" || checkLimbPair(child.frontLimbs, id).ok);
      const options = compatibleParts(child.body, slot, false, child.head).filter(fits);
      chosen = fits(own) ? own : options.length > 0 ? pick(rng, options) : own;
    }
    (child as Record<GenomeSlot, string | null>)[slot] = chosen;
  }
  child.eyes = (parents[rng.nextInt(0, 2)] as CreatureGenome).eyes;
  child.pattern = (parents[rng.nextInt(0, 2)] as CreatureGenome).pattern;
  child.hue = (parents[rng.nextInt(0, 2)] as CreatureGenome).hue;
  child.palette = [0, 1, 2].map(
    (i) => (parents[rng.nextInt(0, 2)] as CreatureGenome).palette[i] as string,
  ) as [string, string, string];
  if (crossBiome && rng.nextFloat() < 0.25) {
    // Hybrids sometimes wear one parent's main colour as the other's markings.
    child.palette[1] = (parents[1 - bodyParent] as CreatureGenome).palette[0];
  }
  const mid = (a.size + b.size) / 2 + rng.nextInt(-1, 2) * 0.5;
  child.size = Math.min(3, Math.max(0, Math.round(mid))) as SizeGene;
  child.shiny = SHINY_SWATCHES.some((s) => s.id === child.palette[0]);
  for (const flag of ["hue", "pattern", "palette"] as const) {
    if (a.mutations.includes(flag) || b.mutations.includes(flag)) {
      child.mutations.push(flag);
    }
  }
  let mutated: Mutation | null = null;
  if (rng.nextFloat() < MUTATION_RATE) {
    mutated = mutate(child, rng);
  }
  if (rng.nextFloat() < SHINY_RATE) {
    makeShiny(child, rng);
  }
  repairGenome(child);
  const bodyOnly = mixParentLooks(
    child,
    parents[bodyParent] as CreatureGenome,
    parents[1 - bodyParent] as CreatureGenome,
  );
  harmonizePalette(child);
  avoidParentLook(child, a, b);
  child.mutations = [...new Set(child.mutations)];
  child.morph = breedMorph(a, b, child, rng);
  if (bodyOnly) {
    // No part of the other parent fits: its build (posture, shape genes) shows instead.
    const om = genomeMorph(parents[1 - bodyParent] as CreatureGenome);
    const extra = om.extra && appendageAllowed(child, om.extra) ? om.extra : child.morph.extra;
    child.morph = {
      posture: om.posture,
      shape: { ...om.shape },
      extra,
      extraSize: extra === om.extra ? om.extraSize : child.morph.extraSize,
    };
  }
  breedFeatures(a, b, child, creatureRng(`breed-features:${seed}`));
  const genes = inheritVariants(a, b, rng);
  if (genes.variants.length > 0) child.variants = genes.variants;
  if (genes.carriers.length > 0) child.carriers = genes.carriers;
  return { child, mutated, crossBiome };
}

// --- clutches (ADR-0045) -------------------------------------------------------------

/**
 * How different two siblings look, roughly in "visible changes": one per
 * part slot from a different base, per feature anchor that differs, for the
 * pattern, and for the hue; two for the main colour, one for the marking
 * colour and a half for the accent.
 */
export function siblingDistance(x: CreatureGenome, y: CreatureGenome): number {
  let d = x.body === y.body ? 0 : 2;
  for (const slot of GENOME_SLOTS) if (x[slot] !== y[slot]) d++;
  for (const slot of FEATURE_SLOTS) {
    const fx = x.features?.[slot];
    const fy = y.features?.[slot];
    if (fx?.kind !== fy?.kind) d++;
  }
  if (x.palette[0] !== y.palette[0]) d += 2;
  if (x.palette[1] !== y.palette[1]) d += 1;
  if (x.palette[2] !== y.palette[2]) d += 0.5;
  if (x.pattern !== y.pattern) d++;
  if (x.hue !== y.hue) d++;
  return d;
}

/** Siblings in one clutch should differ by at least this much (siblingDistance). */
export const CLUTCH_MIN_DISTANCE = 3;
/** Eggs re-rolled at most this many times to make a sibling stand apart. */
export const CLUTCH_TRIES = 8;

/**
 * A clutch of eggs from one pair (ADR-0045). Each egg is `breed` with its
 * own seed, but an egg that would look like an earlier sibling (closer than
 * CLUTCH_MIN_DISTANCE) is re-rolled with a derived seed, so which parent
 * donates each slot varies across the clutch; the most different roll wins.
 * An egg still close to a sibling then takes its parents' other colours,
 * patterns or hue, one change at a time, while each sets it further apart.
 */
export function breedClutch(
  a: CreatureGenome,
  b: CreatureGenome,
  seed: number | string,
  count: number,
): BreedResult[] {
  const clutch: BreedResult[] = [];
  for (let k = 0; k < count; k++) {
    let best: BreedResult | null = null;
    let bestScore = -1;
    for (let t = 0; t < CLUTCH_TRIES; t++) {
      const r = breed(a, b, t === 0 ? `${seed}:${k}` : `${seed}:${k}:r${t}`);
      const score = clutch.reduce(
        (m, s) => Math.min(m, siblingDistance(r.child, s.child)),
        Number.POSITIVE_INFINITY,
      );
      if (score > bestScore) {
        best = r;
        bestScore = score;
      }
      if (score >= CLUTCH_MIN_DISTANCE) break;
    }
    const chosen = best as BreedResult;
    const child = chosen.child;
    const nearest = () =>
      clutch.reduce(
        (m, sib) => Math.min(m, siblingDistance(child, sib.child)),
        Number.POSITIVE_INFINITY,
      );
    // Still close to a sibling: take the parents' other colours and markings,
    // one at a time, keeping each change only if it sets this egg further apart.
    const tweaks: Array<() => void> = [];
    const used = new Set(clutch.map((sib) => sib.child.palette[1]));
    for (const c of [...a.palette, ...b.palette]) {
      if (c !== child.palette[0] && !used.has(c)) tweaks.push(() => (child.palette[1] = c));
    }
    for (const pat of [a.pattern, b.pattern]) tweaks.push(() => (child.pattern = pat));
    for (const c of [a.palette[2], b.palette[2]]) tweaks.push(() => (child.palette[2] = c));
    for (const h of [a.hue, b.hue, (child.hue + 1) % HUE_STEPS]) tweaks.push(() => (child.hue = h));
    for (const tweak of tweaks) {
      if (child.shiny || nearest() >= CLUTCH_MIN_DISTANCE) break;
      const before = {
        palette: [...child.palette] as [string, string, string],
        pattern: child.pattern,
        hue: child.hue,
      };
      const was = nearest();
      tweak();
      harmonizePalette(child);
      if (nearest() <= was) {
        child.palette = before.palette;
        child.pattern = before.pattern;
        child.hue = before.hue;
      }
    }
    clutch.push(chosen);
  }
  return clutch;
}

const NEUTRAL_MORPH: Morph = {
  posture: "standard",
  shape: { neck: 0, tail: 0, legs: 0, girth: 0, crest: 0 },
  extra: null,
  extraSize: 0,
};

/** The genome's morph, or the neutral one for older genomes. */
export function genomeMorph(genome: CreatureGenome): Morph {
  return genome.morph ?? NEUTRAL_MORPH;
}

/** Each shape gene from either parent, sometimes drifting a step; posture and appendage likewise. */
function breedMorph(a: CreatureGenome, b: CreatureGenome, child: CreatureGenome, rng: Rng): Morph {
  const ma = genomeMorph(a);
  const mb = genomeMorph(b);
  const shape = Object.fromEntries(
    SHAPE_GENES.map((gene) => {
      let v = (rng.nextInt(0, 2) === 0 ? ma : mb).shape[gene];
      if (rng.nextFloat() < 0.15) v += rng.nextInt(0, 2) === 0 ? -1 : 1;
      return [gene, Math.max(-2, Math.min(2, v))];
    }),
  ) as Morph["shape"];
  for (const gene of EXTRA_SHAPE_GENES) {
    let v = (rng.nextInt(0, 2) === 0 ? ma : mb).shape[gene] ?? 0;
    if (rng.nextFloat() < 0.15) v += rng.nextInt(0, 2) === 0 ? -1 : 1;
    shape[gene] = Math.max(-2, Math.min(2, v));
  }
  const from = rng.nextInt(0, 2) === 0 ? ma : mb;
  const extra = from.extra && appendageAllowed(child, from.extra) ? from.extra : null;
  return {
    posture: (rng.nextInt(0, 2) === 0 ? ma : mb).posture,
    shape,
    extra,
    extraSize: extra ? from.extraSize : 0,
  };
}

/** Biomes the creature's parts come from; more than one makes it a hybrid. */
export function genomeBiomes(genome: CreatureGenome): BiomeId[] {
  const ids = [genome.body, ...GENOME_SLOTS.map((slot) => genome[slot])].filter(
    (id): id is string => id !== null,
  );
  return [...new Set(ids.map((id) => getBase(id).biome))].sort();
}

export function isHybrid(genome: CreatureGenome): boolean {
  return genomeBiomes(genome).length > 1;
}

// --- names ---------------------------------------------------------------------

/**
 * A species-style name from the parts: the head's first syllable, the body's
 * middle syllable and the tail's (or body's) last. A founder keeps its base name.
 */
export function creatureName(genome: CreatureGenome): string {
  const body = getBase(genome.body);
  const isFounder = GENOME_SLOTS.every(
    (slot) => genome[slot] === (body.parts[slot] ? body.id : null),
  );
  if (isFounder) {
    return body.name;
  }
  const head = getBase(genome.head);
  const tail = genome.tail ? getBase(genome.tail) : body;
  const raw = `${head.syll[0]}${body.syll[1]}${tail.syll[2]}`.toLowerCase();
  const tidy = raw.replace(/(.)\1\1+/g, "$1$1");
  return tidy.charAt(0).toUpperCase() + tidy.slice(1);
}

/** Every variant the creature shows, including shiny and chimera, in data order. */
export function creatureVariants(genome: CreatureGenome): string[] {
  const shown = new Set(genome.variants ?? []);
  if (genome.shiny) shown.add("shiny");
  if (genome.mutations.some((m) => m.startsWith("chimera-"))) shown.add("chimera");
  return CREATURE_VARIANT_ORDER.filter((id) => shown.has(id));
}

const CREATURE_VARIANT_ORDER: readonly string[] = CREATURE_VARIANTS_LIST.map((v) => v.id);

/**
 * The name with the rarest variant's prefix, e.g. "Spectral Mossjaw"; other
 * variants show as badges (`variantBadges`).
 */
export function creatureDisplayName(genome: CreatureGenome): string {
  const name = creatureName(genome);
  const ids = creatureVariants(genome);
  if (ids.length === 0) return name;
  const rarest = ids
    .map((id) => getVariant(id))
    .filter((v) => v !== undefined)
    .sort((x, y) => (x.odds || 0) - (y.odds || 0))[0];
  return rarest ? `${rarest.prefix} ${name}` : name;
}

/** Small badges for every shown variant: [{id, badge, prefix}]. */
export function variantBadges(
  genome: CreatureGenome,
): Array<{ id: string; badge: string; prefix: string }> {
  return creatureVariants(genome).flatMap((id) => {
    const v = getVariant(id);
    return v ? [{ id, badge: v.badge, prefix: v.prefix }] : [];
  });
}

// --- combinatorics -------------------------------------------------------------------

export type GenomeSpace = {
  bodies: number;
  /** Distinct part assemblies (body + every slot choice), ignoring colours. */
  partCombinations: number;
  /** Postures x shape genes x appendages (ADR-0039). */
  shapes: number;
  /** Feature combinations: per anchor none or any kind at three sizes (ADR-0045). */
  features: number;
  eyes: number;
  patterns: number;
  sizes: number;
  hues: number;
  /** Ordered (primary, secondary, accent) swatch triples. */
  paletteTriples: number;
  /** Everything multiplied: distinct genomes without mutations' chimera parts. */
  total: number;
};

export function genomeSpace(): GenomeSpace {
  let partCombinations = 0;
  const optional = (bodyId: string, slot: GenomeSlot) => (slotRequired(bodyId, slot) ? 0 : 1);
  for (const base of CREATURE_PARTS.bases) {
    // Crests follow the head; legs come in pairs of similar height.
    const headCrest = compatibleParts(base.id, "head").reduce(
      (sum, head) => sum + compatibleParts(base.id, "crest", false, head).length + 1,
      0,
    );
    const fronts: Array<string | null> = [...compatibleParts(base.id, "frontLimbs")];
    const backs: Array<string | null> = [...compatibleParts(base.id, "backLimbs")];
    if (optional(base.id, "frontLimbs")) fronts.push(null);
    if (optional(base.id, "backLimbs")) backs.push(null);
    let limbPairs = 0;
    for (const f of fronts) for (const b of backs) if (checkLimbPair(f, b).ok) limbPairs++;
    const wings = compatibleParts(base.id, "wings").length + optional(base.id, "wings");
    const tails = compatibleParts(base.id, "tail").length + optional(base.id, "tail");
    partCombinations += headCrest * wings * tails * limbPairs;
  }
  const swatches = ALL_SWATCHES.length + CREATURE_PARTS.bases.length * NATURAL_KEYS.length;
  const paletteTriples = swatches ** 3;
  const shapes =
    POSTURES.length *
    5 ** (SHAPE_GENES.length + EXTRA_SHAPE_GENES.length) *
    (1 + APPENDAGES.length * 3);
  const features = FEATURE_SLOTS.reduce(
    (product, slot) =>
      product * (1 + featureKindsFor(slot).filter(featureEnabled).length * FEATURE_SIZES.length),
    1,
  );
  const total =
    partCombinations *
    shapes *
    features *
    EYE_STYLES.length *
    PATTERNS.length *
    SIZES.length *
    HUE_STEPS *
    paletteTriples;
  return {
    bodies: CREATURE_PARTS.bases.length,
    partCombinations,
    shapes,
    features,
    eyes: EYE_STYLES.length,
    patterns: PATTERNS.length,
    sizes: SIZES.length,
    hues: HUE_STEPS,
    paletteTriples,
    total,
  };
}
