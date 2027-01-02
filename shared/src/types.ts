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

export type CreatureStatus = "home" | "posted" | "ko" | "escort";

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
  /** Den key: a curated domain or a `wilds:` key (ADR-0027). */
  denKey: string;
  /** 1 to 3 of the player's own healthy, unposted creatures (ADR-0031). */
  creatureIds: string[];
  /** Fresh random id per attempt; a resubmit with the same id replays the stored result. */
  requestId: string;
};

export type Intent = ScoutIntent | GuardIntent | ChallengeIntent;
