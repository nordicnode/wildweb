import {
  type CreatureStatus,
  type SpeciesId,
  type StatBlock,
  TRIBE_IDS,
  type TribeId,
} from "@wildweb/shared";
import type { ServerEnv } from "./config";
import type {
  CreatureRecord,
  GameRepository,
  HatchResult,
  PickTribeResult,
  ProfileRecord,
  TribeCounts,
} from "./repository";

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

  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };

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
  };
}

export type { PickTribeResult };
