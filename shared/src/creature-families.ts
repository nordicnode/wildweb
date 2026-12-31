// Animal families for procedural creatures (ADR-0047). A hybrid must still read
// as ONE plausible animal: a toad body with an otter's head and cat's ears, or a
// pony on a hare's front legs and a drake's hind legs, reads as parts glued
// together. Every base belongs to one family (what its skin is: fur, scales,
// feathers, chitin, fish scales or stone), and its legs to one stance within
// it (paws or hooves, sprawled or pillar legs, ...). `familyCheck` is the one
// rule every place that chooses a part goes through (spawn, breeding, repair,
// mutations and the Chimera, via `checkSlot` and `checkLimbPair`).

import type { PartKind } from "./creature-skeleton";

export const FAMILIES = ["fur", "scale", "bird", "insect", "fish", "stone"] as const;
export type Family = (typeof FAMILIES)[number];

/** Family of every base, by id. A test checks that every base is listed. */
export const BASE_FAMILY: Readonly<Record<string, Family>> = {
  // Fur: mammals (the seal and the bat included).
  "marsh-otter": "fur",
  fennec: "fur",
  "dune-camel": "fur",
  "amber-tabby": "fur",
  "crystal-mole": "fur",
  "echo-bat": "fur",
  "canopy-howler": "fur",
  "jaguar-cub": "fur",
  "tapir-calf": "fur",
  "highland-ibex": "fur",
  "woolly-yak": "fur",
  "snow-hare": "fur",
  "crag-marmot": "fur",
  "thistle-hedgehog": "fur",
  "curl-ram": "fur",
  "heather-pony": "fur",
  "aurora-stag": "fur",
  "seal-pup": "fur",
  // Scale: reptiles and amphibians (eels, serpents and turtles included).
  bognewt: "scale",
  "mire-toad": "scale",
  "murk-eel": "scale",
  "mossback-turtle": "scale",
  gloomgator: "scale",
  "silk-gecko": "scale",
  "geode-tortoise": "scale",
  "cave-axolotl": "scale",
  "shale-wyrm": "scale",
  "leaf-chameleon": "scale",
  "ruby-treefrog": "scale",
  "vine-python": "scale",
  "kelp-serpent": "scale",
  "ember-drake": "scale",
  "tide-turtle": "scale",
  // Birds.
  "reed-heron": "bird",
  "gilded-magpie": "bird",
  "saffron-macaw": "bird",
  "jungle-toucan": "bird",
  "crag-eagle": "bird",
  // Insects and other arthropods.
  "fen-dragonfly": "insect",
  "brass-beetle": "insect",
  "coin-crab": "insect",
  glowmoth: "insect",
  "quartz-crawler": "insect",
  "shell-hermit": "insect",
  "bark-rhino-beetle": "insect",
  // Fish.
  "reef-puffer": "fish",
  "coral-seahorse": "fish",
  "lagoon-ray": "fish",
  "anemone-fish": "fish",
  // Stone.
  "pebble-golem": "stone",
};

/**
 * How a base's legs stand (and, for a legged body, which heads and tails suit
 * it: a horse takes a goat's head, never a cat's). Front and back legs share a stance, and it is the
 * body's own: hooves never go on a cat, a frog's splayed legs never on a
 * tortoise. Bases without legs are not listed.
 */
export const LIMB_STANCE: Readonly<Record<string, string>> = {
  "marsh-otter": "paw",
  fennec: "paw",
  "amber-tabby": "paw",
  "crystal-mole": "paw",
  "canopy-howler": "paw",
  "jaguar-cub": "paw",
  "snow-hare": "paw",
  "crag-marmot": "paw",
  "thistle-hedgehog": "paw",
  "dune-camel": "hoof",
  "tapir-calf": "hoof",
  "highland-ibex": "hoof",
  "woolly-yak": "hoof",
  "curl-ram": "hoof",
  "heather-pony": "hoof",
  "aurora-stag": "hoof",
  "echo-bat": "bat",
  bognewt: "sprawl",
  "mire-toad": "sprawl",
  gloomgator: "sprawl",
  "silk-gecko": "sprawl",
  "cave-axolotl": "sprawl",
  "leaf-chameleon": "sprawl",
  "ruby-treefrog": "sprawl",
  "mossback-turtle": "pillar",
  "geode-tortoise": "pillar",
  "ember-drake": "drake",
  "tide-turtle": "flipper",
  "reed-heron": "talon",
  "gilded-magpie": "talon",
  "saffron-macaw": "talon",
  "jungle-toucan": "talon",
  "crag-eagle": "talon",
  "fen-dragonfly": "arthropod",
  "brass-beetle": "arthropod",
  "coin-crab": "crab",
  glowmoth: "arthropod",
  "quartz-crawler": "arthropod",
  "shell-hermit": "crab",
  "bark-rhino-beetle": "arthropod",
  "reef-puffer": "fin",
  "anemone-fish": "fin",
  "pebble-golem": "stone",
};

export function familyOf(baseId: string): Family | undefined {
  return BASE_FAMILY[baseId];
}

/** Bat and drake membranes: the two leathery fliers may swap wings. */
const FLIER_WINGS: ReadonlySet<string> = new Set(["echo-bat", "ember-drake"]);

/** Tails only their own body wears: the seahorse stands on its curl. */
const NEVER_DONATED_TAILS: ReadonlySet<string> = new Set(["coral-seahorse"]);

/**
 * Heads only their own body wears (ADR-0048): the hedgehog's head is a round
 * ball of spines that reads as a second animal on any other paw body.
 */
const NEVER_DONATED_HEADS: ReadonlySet<string> = new Set(["thistle-hedgehog"]);

/**
 * Crests only their own head wears: the ram's curled horns are most of its
 * head, so on any other head they sit on top as a second head.
 */
const NEVER_DONATED_CRESTS: ReadonlySet<string> = new Set(["curl-ram"]);

export type FamilySlot = "head" | "crest" | "wings" | "tail" | "frontLimbs" | "backLimbs";

/**
 * Whether the part of `donorId` in `slot` belongs on this animal, judged by
 * family (ADR-0047). `parentId` is the body, or for a crest the head it sits on.
 * Heads and legs always come from the body's family, legs in the body's own
 * stance. Tails come from the body's family. Wings: insect wings and fish fins
 * only on their own family; bat and drake membranes and crystal spines on any
 * furred, scaled or stone back; a camel's hump only on fur. Crests: ears,
 * horns and antlers from the head's own family (and only on a beast's or a
 * bug's head), frills and gills shared between scaled and fish heads.
 * `chimera` lifts the rule for wings, tails and crests (the Chimera is two
 * animals fused on purpose), never for heads or legs.
 */
export function familyCheck(
  parentId: string,
  slot: FamilySlot,
  donorId: string,
  kind: PartKind | undefined,
  chimera = false,
  parentHeadKind?: PartKind,
  bodyType?: string,
): { ok: true } | { ok: false; reason: string } {
  if (donorId === parentId) return { ok: true };
  const parent = familyOf(parentId);
  const donor = familyOf(donorId);
  if (!parent || !donor) return { ok: true };
  const no = (why: string) => ({ ok: false as const, reason: why });
  const stanceOk = () => {
    const a = LIMB_STANCE[parentId];
    const b = LIMB_STANCE[donorId];
    // A legless body (a serpent, a seal, a fish) takes heads and tails from
    // legless bases of its family; a legged one only from its own stance.
    return a === b;
  };
  if (slot === "head" && NEVER_DONATED_HEADS.has(donorId)) {
    return no(`${donorId}'s head reads as a second animal`);
  }
  if (slot === "head" || slot === "frontLimbs" || slot === "backLimbs") {
    if (parent !== donor) return no(`${donor} ${slot} on a ${parent} body`);
    if (!stanceOk()) {
      return no(`${donorId} ${slot} on a ${LIMB_STANCE[parentId] ?? "legless"} body`);
    }
    return { ok: true };
  }
  if (slot === "tail" && NEVER_DONATED_TAILS.has(donorId)) {
    return no(`${donorId}'s tail is what it stands on`);
  }
  if (slot === "crest" && NEVER_DONATED_CRESTS.has(donorId)) {
    return no(`${donorId}'s crest is most of its head`);
  }
  if (chimera) return { ok: true };
  if (
    slot === "crest" &&
    parentHeadKind &&
    parentHeadKind !== "beast" &&
    parentHeadKind !== "bug"
  ) {
    // A seal's or a fish's head wears no foreign horns, antlers or ears.
    if (kind === "horns" || kind === "antlers" || kind === "ears") {
      return no(`${kind} on a ${parentHeadKind} head`);
    }
  }
  if (slot === "tail") {
    if (parent !== donor) return no(`${donor} tail on a ${parent} body`);
    if (bodyType === "avian" && kind !== "feather-tail") return no(`${kind} tail on a flier`);
    if (!stanceOk()) return no(`${donorId} tail on a ${LIMB_STANCE[parentId] ?? "legless"} body`);
    return { ok: true };
  }
  if (slot === "wings") {
    if (parent === donor) return { ok: true };
    // The two leathery fliers may swap wings; nothing else crosses families.
    if (FLIER_WINGS.has(parentId) && FLIER_WINGS.has(donorId)) return { ok: true };
    return no(`${donor} ${kind ?? "wings"} on a ${parent} back`);
  }
  // Crest, judged against its head: ears go on paws' heads, horns and antlers
  // on hooves' heads (each within its family and stance); only a frill or gills
  // cross between scaled and fish heads.
  if (parent === donor && stanceOk()) return { ok: true };
  if (kind === "frill" || kind === "gills") {
    if ((parent === "scale" || parent === "fish") && (donor === "scale" || donor === "fish")) {
      return { ok: true };
    }
  }
  return no(`${donor} ${kind ?? "crest"} on a ${parent} head`);
}

/** Front and back legs share family and stance (ADR-0047). */
export function limbStanceMatch(front: string, back: string): boolean {
  return familyOf(front) === familyOf(back) && LIMB_STANCE[front] === LIMB_STANCE[back];
}
