import { createRng } from "./rng";

// Generated trainer names (board task #71, ADR-0586). A new profile is seeded
// with one of these curated two-word names, picked deterministically from the
// account id on the server — never from the Google/GitHub sign-in name, which
// used to become the public display name in clan rosters and the season
// top-10. The word lists follow the clan-name pattern (data/clan-names.json):
// fixed, plain, nature words, so a generated name can never be a real name, a
// site name or free text. Every combination fits the 20-character rename
// limit with room for the signup de-duplication suffix (" 2", " 3", ...).

export const TRAINER_NAME_FIRST_WORDS: readonly string[] = [
  "Amber",
  "Ash",
  "Aspen",
  "Birch",
  "Bramble",
  "Briar",
  "Cedar",
  "Cinder",
  "Cloud",
  "Clover",
  "Copper",
  "Dawn",
  "Dusk",
  "Ember",
  "Fern",
  "Flint",
  "Frost",
  "Gale",
  "Glade",
  "Hazel",
  "Heather",
  "Hollow",
  "Iron",
  "Ivy",
  "Jade",
  "Juniper",
  "Lunar",
  "Maple",
  "Marsh",
  "Mist",
  "Moss",
  "Oak",
  "Onyx",
  "Pebble",
  "Pine",
  "Quartz",
  "Reed",
  "River",
  "Rowan",
  "Sable",
  "Sage",
  "Salt",
  "Shade",
  "Shell",
  "Silver",
  "Slate",
  "Snow",
  "Solar",
  "Sorrel",
  "Stone",
  "Storm",
  "Thorn",
  "Tide",
  "Timber",
  "Velvet",
  "Willow",
  "Wind",
  "Wren",
  "Zephyr",
];

export const TRAINER_NAME_SECOND_WORDS: readonly string[] = [
  "Badger",
  "Bee",
  "Builder",
  "Caller",
  "Crab",
  "Cricket",
  "Deer",
  "Falcon",
  "Fox",
  "Frog",
  "Gull",
  "Hare",
  "Heron",
  "Hunter",
  "Ibex",
  "Keeper",
  "Lynx",
  "Mole",
  "Moth",
  "Newt",
  "Otter",
  "Prowler",
  "Raven",
  "Runner",
  "Seeker",
  "Snail",
  "Spider",
  "Strider",
  "Toad",
  "Wanderer",
  "Watcher",
  "Climber",
  "Dancer",
  "Diver",
  "Drifter",
  "Fisher",
  "Forager",
  "Grazer",
  "Guardian",
  "Paddler",
  "Planter",
  "Ranger",
  "Roamer",
  "Scout",
  "Shepherd",
  "Singer",
  "Swimmer",
  "Tender",
  "Tracker",
  "Warden",
  "Weaver",
  "Wolf",
  "Wren",
];

/**
 * The generated trainer name for a seed (the account id at signup). Pure and
 * deterministic: the same seed always seeds the same name, on every Worker.
 */
export function trainerNameFromSeed(seed: string): string {
  const rng = createRng(`trainer-name:v1:${seed}`);
  const first = TRAINER_NAME_FIRST_WORDS[rng.nextInt(0, TRAINER_NAME_FIRST_WORDS.length)];
  const second = TRAINER_NAME_SECOND_WORDS[rng.nextInt(0, TRAINER_NAME_SECOND_WORDS.length)];
  return `${first} ${second}`;
}

/** True when `name` is exactly one curated generated trainer name. */
export function isGeneratedTrainerName(name: unknown): name is string {
  if (typeof name !== "string") {
    return false;
  }
  const parts = name.split(" ");
  return (
    parts.length === 2 &&
    TRAINER_NAME_FIRST_WORDS.includes(parts[0] as string) &&
    TRAINER_NAME_SECOND_WORDS.includes(parts[1] as string)
  );
}
