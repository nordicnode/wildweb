import {
  type BiomeId,
  type CreatureStatus,
  type SpeciesId,
  type StatBlock,
  TRIBE_IDS,
  type TribeId,
} from "@wildweb/shared";
import type { ServerEnv } from "./config";
import type {
  AttemptCatchResult,
  CreatureRecord,
  DecayResult,
  DenGuardRecord,
  DenRecord,
  DenSnapshotEntry,
  DexRecord,
  GameRepository,
  GuardDenResult,
  HatchResult,
  PickTribeResult,
  ProfileRecord,
  ScoutDenResult,
  TribeCounts,
} from "./repository";
import { supabaseServiceHeaders } from "./supabase-rpc";

interface DbProfile {
  id: string;
  display_name: string;
  tribe_id: TribeId | null;
  tribe_picked_at: string | null;
  energy: number;
  energy_updated_at: string;
  hatched_at: string | null;
  created_at: string;
  smallest_tribe_bonus: boolean;
}

interface DbCreature {
  id: string;
  owner_id: string;
  species_id: SpeciesId;
  stats: StatBlock;
  care: number;
  care_day: string | null;
  status: CreatureStatus;
  ko_until: string | null;
  created_at: string;
}

interface DbTribeCount {
  tribe_id: TribeId;
  member_count: number;
}

interface DbDen {
  domain: string;
  biome: BiomeId;
  owner_tribe: TribeId | null;
  strength: number | string;
  updated_at: string;
}

interface DbDenGuard {
  creature_id: string;
  player_id: string;
  den_domain?: string;
  species_id: SpeciesId;
  guard_stat: number | string;
  posted_at: string;
}

function mapDen(row: DbDen): DenRecord {
  return {
    domain: row.domain,
    biome: row.biome,
    ownerTribe: row.owner_tribe,
    strength: Number(row.strength),
    updatedAt: row.updated_at,
  };
}

function mapGuard(row: DbDenGuard, denDomain: string): DenGuardRecord {
  return {
    denDomain: row.den_domain ?? denDomain,
    creatureId: row.creature_id,
    playerId: row.player_id,
    speciesId: row.species_id,
    guardStat: Number(row.guard_stat),
    postedAt: row.posted_at,
  };
}

function iso(now: number): string {
  return new Date(now).toISOString();
}

function mapProfile(row: DbProfile): ProfileRecord {
  return {
    id: row.id,
    displayName: row.display_name,
    tribeId: row.tribe_id,
    tribePickedAt: row.tribe_picked_at,
    energy: row.energy,
    energyUpdatedAt: row.energy_updated_at,
    hatchedAt: row.hatched_at,
    createdAt: row.created_at,
    smallestTribeBonus: row.smallest_tribe_bonus,
  };
}

function mapCreature(row: DbCreature): CreatureRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    speciesId: row.species_id,
    stats: row.stats,
    care: row.care,
    careDay: row.care_day,
    status: row.status,
    koUntil: row.ko_until,
    createdAt: row.created_at,
  };
}

type RequiredSupabaseEnv = Pick<ServerEnv, "SUPABASE_URL" | "SUPABASE_SERVICE_ROLE_KEY">;

export function createSupabaseRepository(
  env: RequiredSupabaseEnv,
  fetchImpl: typeof fetch = fetch,
): GameRepository {
  const baseUrl = env.SUPABASE_URL?.trim().replace(/\/$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!baseUrl || !serviceKey) {
    throw new Error("Supabase repository requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  }

  const headers = supabaseServiceHeaders(serviceKey);

  const selectRows = async <T>(path: string): Promise<T[]> => {
    const response = await fetchImpl(`${baseUrl}/rest/v1/${path}`, { headers });
    if (!response.ok) {
      throw new Error(`Supabase query failed with status ${response.status}`);
    }
    return (await response.json()) as T[];
  };

  const rpc = async <T>(name: string, body: Record<string, unknown>): Promise<T> => {
    const response = await fetchImpl(`${baseUrl}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`Supabase RPC ${name} failed with status ${response.status}`);
    }
    return (await response.json()) as T;
  };

  return {
    async getProfile(userId) {
      const rows = await selectRows<DbProfile>(
        `profiles?id=eq.${encodeURIComponent(userId)}&limit=1`,
      );
      return rows[0] ? mapProfile(rows[0]) : null;
    },

    async listCreatures(userId) {
      const rows = await selectRows<DbCreature>(
        `creatures?owner_id=eq.${encodeURIComponent(userId)}&order=created_at.asc`,
      );
      return rows.map(mapCreature);
    },

    async createProfileIfMissing(userId, displayName) {
      const result = await rpc<{ profile: DbProfile }>("signup_profile", {
        p_user_id: userId,
        p_display_name: displayName,
      });
      return mapProfile(result.profile);
    },

    async pickTribe(userId, tribeId) {
      const result = await rpc<{ outcome: string; profile?: DbProfile }>("pick_tribe", {
        p_user_id: userId,
        p_tribe_id: tribeId,
      });
      if (result.outcome === "picked" && result.profile) {
        return { outcome: "picked", profile: mapProfile(result.profile) };
      }
      if (result.outcome === "already_picked") {
        return { outcome: "already_picked" };
      }
      if (result.outcome === "profile_missing") {
        return { outcome: "profile_missing" };
      }
      return { outcome: "invalid_tribe" };
    },

    async getTribeCounts() {
      const rows = await rpc<DbTribeCount[]>("tribe_member_counts", {});
      const counts = Object.fromEntries(TRIBE_IDS.map((id) => [id, 0])) as TribeCounts;
      for (const row of rows) {
        if (row.tribe_id in counts) {
          counts[row.tribe_id] = Number(row.member_count);
        }
      }
      return counts;
    },

    async hatchStarter(userId, speciesId, stats, care) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>("hatch_starter", {
        p_user_id: userId,
        p_species_id: speciesId,
        p_stats: stats,
        p_care: care,
      });
      if (result.outcome === "hatched" && result.creature) {
        return { outcome: "hatched", creature: mapCreature(result.creature) } satisfies HatchResult;
      }
      if (result.outcome === "profile_missing") {
        return { outcome: "profile_missing" };
      }
      return { outcome: "already_hatched" };
    },

    async scoutDen(input): Promise<ScoutDenResult> {
      const result = await rpc<{
        outcome: string;
        den?: DbDen;
        guards?: DbDenGuard[];
        egg?: { species_id: SpeciesId } | null;
        energy?: number;
        energy_updated_at?: string;
      }>("scout_den", {
        p_user_id: input.userId,
        p_domain: input.domain,
        p_biome: input.biome,
        p_cost: input.cost,
        p_now: iso(input.now),
        p_egg_species_id: input.eggSpeciesId,
      });
      if (result.outcome === "scouted" && result.den) {
        return {
          outcome: "scouted",
          den: mapDen(result.den),
          guards: (result.guards ?? []).map((guard) => mapGuard(guard, input.domain)),
          egg: result.egg ? { speciesId: result.egg.species_id } : null,
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
        };
      }
      if (result.outcome === "insufficient_energy") {
        return {
          outcome: "insufficient_energy",
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
        };
      }
      return { outcome: "profile_missing" };
    },

    async guardDen(input): Promise<GuardDenResult> {
      const result = await rpc<{
        outcome: string;
        den?: DbDen;
        guard?: DbDenGuard;
        energy?: number;
        energy_updated_at?: string;
      }>("guard_den", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_domain: input.domain,
        p_biome: input.biome,
        p_cost: input.cost,
        p_now: iso(input.now),
      });
      if (
        (result.outcome === "guarded" || result.outcome === "refreshed") &&
        result.den &&
        result.guard
      ) {
        return {
          outcome: result.outcome,
          den: mapDen(result.den),
          guard: mapGuard(result.guard, input.domain),
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
        };
      }
      if (result.outcome === "insufficient_energy") {
        return {
          outcome: "insufficient_energy",
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
        };
      }
      switch (result.outcome) {
        case "tribe_required":
          return { outcome: "tribe_required" };
        case "creature_not_found":
          return { outcome: "creature_not_found" };
        case "creature_ko":
          return { outcome: "creature_ko" };
        case "creature_posted":
          return { outcome: "creature_posted" };
        case "post_cap":
          return { outcome: "post_cap" };
        default:
          return { outcome: "profile_missing" };
      }
    },

    async listDenSnapshot(now): Promise<DenSnapshotEntry[]> {
      const rows = await rpc<Array<{ domain: string; owner_tribe: TribeId }>>("den_snapshot", {
        p_now: iso(now),
      });
      return rows.map((row) => ({ domain: row.domain, ownerTribe: row.owner_tribe }));
    },

    async decayDens(now): Promise<DecayResult> {
      const result = await rpc<{
        expired_guards: number;
        dens_updated: number;
        dens_cleared: number;
        dens_pruned?: number;
      }>("decay_dens", { p_now: iso(now) });
      return {
        expiredGuards: Number(result.expired_guards),
        densUpdated: Number(result.dens_updated),
        densCleared: Number(result.dens_cleared),
        densPruned: Number(result.dens_pruned ?? 0),
      };
    },

    async attemptCatch(input): Promise<AttemptCatchResult> {
      const result = await rpc<{
        outcome: string;
        creature?: DbCreature | null;
        energy?: number;
        energy_updated_at?: string;
      }>("attempt_catch", {
        p_user_id: input.userId,
        p_den_key: input.denKey,
        p_slot_start: iso(input.slotStart),
        p_species_id: input.speciesId,
        p_rarity: input.rarity,
        p_caught: input.caught,
        p_stats: input.stats,
        p_cost: input.cost,
        p_now: iso(input.now),
        p_daily_cap: input.dailyCap,
        p_roster_cap: input.rosterCap,
      });
      switch (result.outcome) {
        case "caught":
        case "escaped":
          return {
            outcome: result.outcome,
            creature: result.creature ? mapCreature(result.creature) : null,
            energy: Number(result.energy),
            energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
          };
        case "insufficient_energy":
          return {
            outcome: "insufficient_energy",
            energy: Number(result.energy),
            energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
          };
        case "already_attempted":
        case "daily_cap":
        case "roster_full":
          return { outcome: result.outcome };
        default:
          return { outcome: "profile_missing" };
      }
    },

    async listDex(userId): Promise<DexRecord[]> {
      const rows = await rpc<
        Array<{
          species_id: SpeciesId;
          times_seen: number;
          times_caught: number;
          first_seen_at: string | null;
          first_caught_at: string | null;
          owned: number;
        }>
      >("player_dex_list", { p_user_id: userId });
      return rows.map((row) => ({
        speciesId: row.species_id,
        timesSeen: Number(row.times_seen),
        timesCaught: Number(row.times_caught),
        firstSeenAt: row.first_seen_at,
        firstCaughtAt: row.first_caught_at,
        owned: Number(row.owned),
      }));
    },
  };
}

export type { PickTribeResult };
