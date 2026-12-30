import type { BiomeId, CreatureStatus, SpeciesId, StatBlock, TribeId } from "@wildweb/shared";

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

export interface DenRecord {
  domain: string;
  biome: BiomeId;
  ownerTribe: TribeId | null;
  strength: number;
  updatedAt: string;
}

export interface DenGuardRecord {
  denDomain: string;
  creatureId: string;
  playerId: string;
  speciesId: SpeciesId;
  guardStat: number;
  postedAt: string;
}

export interface DenSnapshotEntry {
  domain: string;
  ownerTribe: TribeId;
}

export type ScoutDenResult =
  | {
      outcome: "scouted";
      den: DenRecord;
      guards: DenGuardRecord[];
      egg: { speciesId: SpeciesId } | null;
      energy: number;
      energyUpdatedAt: string;
    }
  | { outcome: "insufficient_energy"; energy: number; energyUpdatedAt: string }
  | { outcome: "profile_missing" };

export type GuardDenResult =
  | {
      outcome: "guarded" | "refreshed";
      den: DenRecord;
      guard: DenGuardRecord;
      energy: number;
      energyUpdatedAt: string;
    }
  | { outcome: "insufficient_energy"; energy: number; energyUpdatedAt: string }
  | {
      outcome:
        | "profile_missing"
        | "tribe_required"
        | "creature_not_found"
        | "creature_ko"
        | "creature_posted"
        | "post_cap";
    };

export interface DecayResult {
  expiredGuards: number;
  densUpdated: number;
  densCleared: number;
  /** Wild dens with no owner and no guards, deleted so the table only holds live dens (ADR-0027). */
  densPruned: number;
}

export interface ScoutDenInput {
  userId: string;
  domain: string;
  biome: BiomeId;
  cost: number;
  now: number;
  eggSpeciesId: SpeciesId | null;
}

export interface GuardDenInput {
  userId: string;
  creatureId: string;
  domain: string;
  biome: BiomeId;
  cost: number;
  now: number;
}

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
  scoutDen(input: ScoutDenInput): Promise<ScoutDenResult>;
  guardDen(input: GuardDenInput): Promise<GuardDenResult>;
  listDenSnapshot(now: number): Promise<DenSnapshotEntry[]>;
  decayDens(now: number): Promise<DecayResult>;
}
