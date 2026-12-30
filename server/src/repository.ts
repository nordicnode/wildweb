import type { CreatureStatus, SpeciesId, StatBlock, TribeId } from "@wildweb/shared";

export interface ProfileRecord {
  id: string;
  displayName: string;
  tribeId: TribeId | null;
  tribePickedAt: string | null;
  energy: number;
  energyUpdatedAt: string;
  hatchedAt: string | null;
  createdAt: string;
  smallestTribeBonus: boolean;
}

export interface CreatureRecord {
  id: string;
  ownerId: string;
  speciesId: SpeciesId;
  stats: StatBlock;
  care: number;
  careDay: string | null;
  status: CreatureStatus;
  koUntil: string | null;
  createdAt: string;
}

export type PickTribeResult =
  | { outcome: "picked"; profile: ProfileRecord }
  | { outcome: "already_picked" }
  | { outcome: "profile_missing" }
  | { outcome: "invalid_tribe" };

export type HatchResult =
  | { outcome: "hatched"; creature: CreatureRecord }
  | { outcome: "already_hatched" }
  | { outcome: "profile_missing" };

export type TribeCounts = Record<TribeId, number>;

export interface GameRepository {
  getProfile(userId: string): Promise<ProfileRecord | null>;
  listCreatures(userId: string): Promise<CreatureRecord[]>;
  createProfileIfMissing(userId: string, displayName: string): Promise<ProfileRecord>;
  pickTribe(userId: string, tribeId: TribeId): Promise<PickTribeResult>;
  getTribeCounts(): Promise<TribeCounts>;
  hatchStarter(
    userId: string,
    speciesId: SpeciesId,
    stats: StatBlock,
    care: number,
  ): Promise<HatchResult>;
}
