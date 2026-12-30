export type BiomeId = "swamp" | "bazaar" | "caverns" | "reef" | "jungle" | "highlands";

export type BiomeCategory =
  "news" | "shopping" | "dev-tech" | "social" | "video-entertainment" | "reference-education";

export type TribeId = "mossborn" | "emberclaw" | "tidewalkers";

export type SpeciesId =
  "bognewt" | "gilded-magpie" | "glowmoth" | "reef-puffer" | "canopy-howler" | "highland-ibex";

export type StatBlock = {
  vigor: number;
  bite: number;
  guard: number;
  wits: number;
};

export type StatKey = keyof StatBlock;

export type CreatureStatus = "home" | "posted" | "ko";

export type Biome = {
  id: BiomeId;
  name: string;
  category: BiomeCategory;
  categoryLabel: string;
  nativeSpecies: SpeciesId;
};

export type Tribe = {
  id: TribeId;
  name: string;
  colour: string;
};

export type ActionType = "scout" | "guard" | "challenge";

export type ScoutIntent = {
  type: "scout";
  domain: string;
};

export type GuardIntent = {
  type: "guard";
  domain: string;
  creatureId: string;
};

export type ChallengeIntent = {
  type: "challenge";
  domain: string;
};

export type Intent = ScoutIntent | GuardIntent | ChallengeIntent;
