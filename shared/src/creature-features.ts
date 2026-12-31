import type { BodyType, HeadKind, TailKind } from "./creature-skeleton";

// Creature features (ADR-0045): extra body parts drawn in code and snapped to a
// fixed anchor on the composed creature: horns, ears and antlers on the head
// top; tusks and whiskers at the muzzle; frills and gills behind the head;
// fins, plates, spines and stub wings along the back; a fin on the side;
// a club, spade, tuft or stinger on the tail tip; and a whole code-drawn tail
// for a body that has none. A genome carries at most one feature per anchor
// (`features`, optional: older genomes have none and draw exactly as before).

/** Where a feature attaches, back to front in drawing order. */
export const FEATURE_SLOTS = ["tail", "back", "neck", "top", "side", "tip", "face"] as const;
export type FeatureSlot = (typeof FEATURE_SLOTS)[number];

export type FeatureRule = {
  slot: FeatureSlot;
  /** Head kinds it suits (top, face and neck features). */
  heads?: readonly HeadKind[];
  /** Body types it suits. */
  bodies?: readonly BodyType[];
  /** Tail kinds it suits (tip features). */
  tails?: readonly TailKind[];
  /** Short label for sheets and tooltips. */
  label: string;
};

const LEGGED: readonly BodyType[] = ["quadruped", "biped", "serpent"];

/** Every feature kind, by id (`<kind>-<form>`), with where it goes and what it suits. */
export const FEATURE_RULES = {
  // Head top: replaces a crest (needs a bare head).
  "horns-ram": { slot: "top", heads: ["beast"], label: "Ram horns" },
  "horns-spike": { slot: "top", heads: ["beast", "serpent"], label: "Spike horns" },
  "horns-bull": { slot: "top", heads: ["beast", "serpent"], label: "Bull horns" },
  "horn-unicorn": { slot: "top", heads: ["beast", "bug"], label: "Unicorn horn" },
  "ears-pointed": { slot: "top", heads: ["beast"], label: "Pointed ears" },
  "ears-round": { slot: "top", heads: ["beast"], label: "Round ears" },
  "ears-long": { slot: "top", heads: ["beast"], label: "Long ears" },
  "antlers-stag": { slot: "top", heads: ["beast", "serpent"], label: "Stag antlers" },
  "antlers-moose": { slot: "top", heads: ["beast"], label: "Palm antlers" },
  // Muzzle.
  "tusks-boar": { slot: "face", heads: ["beast"], label: "Boar tusks" },
  "tusks-sabre": { slot: "face", heads: ["beast", "serpent"], label: "Sabre fangs" },
  "whiskers-cat": { slot: "face", heads: ["beast"], label: "Whiskers" },
  "whiskers-barbel": { slot: "face", heads: ["fish", "serpent", "beast"], label: "Barbels" },
  // Behind the head.
  "frill-fan": { slot: "neck", heads: ["beast", "serpent"], label: "Neck frill" },
  "frill-gills": { slot: "neck", heads: ["beast", "fish", "serpent"], label: "Feathery gills" },
  "frill-mane": { slot: "neck", heads: ["beast"], bodies: ["quadruped", "biped"], label: "Mane" },
  // Along the back: replaces wings (needs a bare back).
  "fin-sail": { slot: "back", bodies: ["quadruped", "serpent", "aquatic"], label: "Sail fin" },
  "fin-dorsal": { slot: "back", bodies: ["aquatic", "serpent", "quadruped"], label: "Dorsal fin" },
  plates: { slot: "back", bodies: ["quadruped", "biped", "serpent"], label: "Back plates" },
  "spines-row": {
    slot: "back",
    bodies: ["quadruped", "biped", "serpent", "insectoid", "aquatic"],
    label: "Back spines",
  },
  "wings-stub": { slot: "back", bodies: ["quadruped", "biped", "serpent"], label: "Stub wings" },
  // On the flank.
  "fin-side": { slot: "side", bodies: ["aquatic", "serpent"], label: "Side fin" },
  // On the tail tip.
  "tip-club": { slot: "tip", tails: ["tail"], label: "Tail club" },
  "tip-spade": { slot: "tip", tails: ["tail"], label: "Spade tip" },
  "tip-tuft": { slot: "tip", tails: ["tail"], label: "Tail tuft" },
  "tip-stinger": { slot: "tip", tails: ["tail", "abdomen"], label: "Stinger" },
  // A whole code-drawn tail, for a body that has no tail part.
  "tail-whip": { slot: "tail", bodies: LEGGED, label: "Whip tail" },
  "tail-bushy": { slot: "tail", bodies: ["quadruped", "biped"], label: "Bushy tail" },
  "tail-curl": { slot: "tail", bodies: ["quadruped", "biped"], label: "Curly tail" },
} as const satisfies Record<string, FeatureRule>;

export type FeatureKind = keyof typeof FEATURE_RULES;
export const FEATURE_KINDS = Object.keys(FEATURE_RULES) as FeatureKind[];

/** Feature sizes: 0 small, 1 medium, 2 large. */
export const FEATURE_SIZES = [0, 1, 2] as const;

export type Feature = { kind: FeatureKind; size: number };
export type CreatureFeatures = Partial<Record<FeatureSlot, Feature>>;

/**
 * Feature kinds that wild creatures may grow, breeding may pass on and the
 * composer draws (ADR-0046). Every ADR-0045 kind is switched off until it is
 * redrawn to the quality of the cut base parts and passes its own review
 * sheet; a kind is re-enabled by adding it here. Stored genomes that carry a
 * disabled kind stay valid and simply draw without it. Previews and tests can
 * still draw every kind (`genomeToRecipe(g, { features: "all" })`).
 */
export const ENABLED_FEATURE_KINDS: ReadonlySet<FeatureKind> = new Set<FeatureKind>([]);

/** Whether a feature kind is switched on (ADR-0046). */
export function featureEnabled(kind: string): boolean {
  return ENABLED_FEATURE_KINDS.has(kind as FeatureKind);
}

export function featureRule(kind: string): FeatureRule | undefined {
  return (FEATURE_RULES as Record<string, FeatureRule>)[kind];
}

export function isFeatureKind(kind: unknown): kind is FeatureKind {
  return typeof kind === "string" && Object.hasOwn(FEATURE_RULES, kind);
}

/** Kinds that go in one slot. */
export function featureKindsFor(slot: FeatureSlot): FeatureKind[] {
  return FEATURE_KINDS.filter((k) => FEATURE_RULES[k].slot === slot);
}

/**
 * Heads whose own sprite already has ears drawn in (no crest part): ears on
 * top would make a second pair.
 */
export const EARED_HEADS: ReadonlySet<string> = new Set([
  "marsh-otter",
  "dune-camel",
  "jaguar-cub",
  "heather-pony",
  "crag-marmot",
  "canopy-howler",
  "tapir-calf",
  "echo-bat",
  "crystal-mole",
]);

/** Heads too small or too flat for something on top (a turtle peeking out of its shell). */
export const LOW_HEADS: ReadonlySet<string> = new Set([
  "mossback-turtle",
  "geode-tortoise",
  "tide-turtle",
  "shell-hermit",
  "pebble-golem",
]);
