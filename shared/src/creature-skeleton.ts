// The part skeleton for procedural creatures (ADR-0033, docs/ART.md).
//
// Every base creature is a 48x48 sprite in the same fixed pose: side view facing
// right with a slight three-quarter turn, standing on a ground line near the
// bottom edge. A sprite is cut into part slots; each part records where it joins
// its parent (its anchor), and each parent records where its children join it
// (its sockets). Parts from different bases snap together by placing a child's
// anchor on the parent's socket.

export const CREATURE_SPRITE_SIZE = 48;

/** Part slots, in the order they are drawn (back to front). */
export const PART_SLOTS = [
  "wings",
  "tail",
  "backLimbs",
  "body",
  "frontLimbs",
  "head",
  "crest",
] as const;

export type PartSlot = (typeof PART_SLOTS)[number];

/** Slots that hang off the body; `crest` hangs off the head. */
export const BODY_CHILD_SLOTS = ["wings", "tail", "backLimbs", "frontLimbs", "head"] as const;
export type BodyChildSlot = (typeof BODY_CHILD_SLOTS)[number];

export const SLOT_PARENT: Readonly<Record<Exclude<PartSlot, "body">, "body" | "head">> = {
  wings: "body",
  tail: "body",
  backLimbs: "body",
  frontLimbs: "body",
  head: "body",
  crest: "head",
};

/**
 * Canonical anchor points of the skeleton in sprite pixels (x right, y down).
 * Measured sockets on each base override these; they are the fallback when a
 * body has no part of that slot of its own (for example wings on a fox), scaled
 * into the body's bounding box (see `defaultSocket`).
 */
export const SKELETON_ANCHORS = {
  groundY: 46,
  body: { x: 22, y: 28 },
  neck: { x: 33, y: 20 },
  tailRoot: { x: 12, y: 26 },
  frontHip: { x: 30, y: 36 },
  backHip: { x: 17, y: 36 },
  dorsal: { x: 22, y: 16 },
  crest: { x: 37, y: 9 },
  eye: { x: 39, y: 14 },
} as const;

/**
 * Where a missing socket sits, as a fraction of the parent's bounding box
 * (0,0 = top-left, 1,1 = bottom-right). Matches SKELETON_ANCHORS for a body that
 * fills the canonical box.
 */
export const DEFAULT_SOCKET_FRACTIONS: Readonly<
  Record<Exclude<PartSlot, "body">, { fx: number; fy: number }>
> = {
  wings: { fx: 0.45, fy: 0.05 },
  tail: { fx: 0.02, fy: 0.4 },
  backLimbs: { fx: 0.25, fy: 0.95 },
  frontLimbs: { fx: 0.75, fy: 0.95 },
  head: { fx: 0.95, fy: 0.15 },
  crest: { fx: 0.5, fy: 0.05 },
};

export type BodyType = "quadruped" | "biped" | "avian" | "aquatic" | "insectoid" | "serpent";

export const BODY_TYPES: readonly BodyType[] = [
  "quadruped",
  "biped",
  "avian",
  "aquatic",
  "insectoid",
  "serpent",
];

export type HeadKind = "beast" | "bird" | "fish" | "bug" | "serpent";
export type LimbKind = "leg" | "talon" | "fin" | "bug-leg" | "claw";
export type TailKind = "tail" | "feather-tail" | "fin-tail" | "abdomen";
export type WingKind = "insect" | "membrane" | "dorsal-fin" | "spines" | "hump";
export type CrestKind = "ears" | "horns" | "antlers" | "frill" | "gills" | "antennae";
export type PartKind = HeadKind | LimbKind | TailKind | WingKind | CrestKind;

/** Default part kinds for a base of each body type (a base may override them). */
export const DEFAULT_KINDS: Readonly<
  Record<BodyType, { head: HeadKind; limbs: LimbKind; tail: TailKind }>
> = {
  quadruped: { head: "beast", limbs: "leg", tail: "tail" },
  biped: { head: "beast", limbs: "leg", tail: "tail" },
  avian: { head: "bird", limbs: "talon", tail: "feather-tail" },
  aquatic: { head: "fish", limbs: "fin", tail: "fin-tail" },
  insectoid: { head: "bug", limbs: "bug-leg", tail: "abdomen" },
  serpent: { head: "serpent", limbs: "leg", tail: "tail" },
};

type SlotKinds = {
  head: readonly HeadKind[];
  limbs: readonly LimbKind[];
  tail: readonly TailKind[];
  wings: readonly WingKind[];
  crest: readonly CrestKind[];
};

/**
 * Body-type compatibility: which part kinds a body of each type accepts without
 * a mutation. Fins only go on aquatic bodies, insect wings on insects and birds,
 * and so on; a `chimera` mutation lifts the table for one slot.
 */
export const COMPATIBILITY: Readonly<Record<BodyType, SlotKinds>> = {
  quadruped: {
    head: ["beast"],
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
    head: ["fish"],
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
    head: ["serpent"],
    limbs: ["leg"],
    tail: ["tail", "fin-tail"],
    wings: ["dorsal-fin", "spines", "membrane"],
    crest: ["frill", "horns", "gills", "antlers"],
  },
};

/**
 * Which crests a head of each kind wears (ADR-0039): a crest snaps onto the
 * head, so it must suit the head, whatever the body is.
 */
export const CREST_BY_HEAD: Readonly<Record<HeadKind, readonly CrestKind[]>> = {
  beast: ["ears", "horns", "antlers", "frill", "gills"],
  bird: ["frill", "horns"],
  fish: ["frill", "gills", "horns"],
  bug: ["antennae", "horns"],
  serpent: ["frill", "horns", "gills"],
};

/**
 * Fit rule: a child part's seam (the pixels where it met its parent on its own
 * base) must be within this ratio of the target socket's seam, so a huge head
 * never lands on a tiny neck (tightened from 2.2 in ADR-0039).
 */
export const SEAM_FIT_RATIO = 1.8;
/** A head may be at most this many times the body's own head area, and at least 1/this. */
export const HEAD_AREA_RATIO = 1.9;
/** A head's width and height may each differ from the body's own head by at most this ratio. */
export const HEAD_BOX_RATIO = 1.5;
/** A crest may be at most this many times as wide as the head's own crest (or 0.9 of a bare head). */
export const CREST_WIDTH_RATIO = 1.6;
/** A foreign crest may have at most this many times the pixels of the head it sits on (ADR-0047). */
export const CREST_AREA_RATIO = 1.1;
/** A foreign tail or wings may have at most this many times (or 1/this) the pixels of the body's own (ADR-0047). */
export const PART_AREA_RATIO = 2.5;
/** Front and back legs must be within this height ratio, so one pair never dangles. */
export const LIMB_PAIR_RATIO = 1.5;
/** A limb may be at most this many times as tall as the body's own limb in that slot, and at least 1/this. */
export const LIMB_HEIGHT_RATIO = 1.8;
