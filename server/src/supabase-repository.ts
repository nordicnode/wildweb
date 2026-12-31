import {
  type BattleSide,
  type BiomeId,
  blightGuardShiftMs,
  type CreatureSpeciesId,
  type CreatureStatus,
  effectiveLoadout,
  HOUR_MS,
  isCreatureGenome,
  isDenBlighted,
  isDenTier,
  levelForXp,
  normaliseTraining,
  type ProgressAward,
  parseOrders,
  parsePulse,
  type QuestPeriod,
  type QuestStreak,
  type StatBlock,
  type StoredBattleInput,
  type StoredBattleInputV2,
  TRIBE_IDS,
  type TribeId,
  type WorldPulse,
} from "@wildweb/shared";
import type { BlightHeartStatus, BlightStatusRecord, CleanseResult, HeartRecord } from "./blight";
import type { ServerEnv } from "./config";
import type { ClaimQuestResult, QuestStateRecord, RerollQuestResult } from "./quests";
import type {
  ApplyChallengeInput,
  ApplyChallengeResult,
  AttemptCatchResult,
  BattleRecord,
  BreedCreaturesInput,
  BreedCreaturesResult,
  BreedEggRecord,
  ChallengeRefusal,
  CreatureRecord,
  DecayResult,
  DenGuardRecord,
  DenRecord,
  DenSnapshotEntry,
  DexRecord,
  EggRecord,
  GameRepository,
  GuardDenResult,
  HatchEggInput,
  HatchEggResult,
  HatchResult,
  PickTribeResult,
  PrepareChallengeInput,
  PrepareChallengeResult,
  ProfileRecord,
  ScoutDenResult,
  TribeCounts,
} from "./repository";
import { supabaseServiceHeaders } from "./supabase-rpc";
import type { TendCreatureResult } from "./tend";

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
  shells?: number;
}

interface DbCreature {
  id: string;
  owner_id: string;
  species_id: CreatureSpeciesId;
  stats: StatBlock;
  care: number;
  care_day: string | null;
  status: CreatureStatus;
  ko_until: string | null;
  created_at: string;
  ko_tends?: number;
  last_tended_at?: string | null;
  genome?: unknown;
  genes?: string;
  temperament?: string;
  xp?: number;
  tp?: unknown;
  tp_unspent?: number;
  bred_at?: string | null;
  blighted_at?: string | null;
  cleansed_at?: string | null;
  blight_care_days?: number | null;
  loadout?: unknown;
  held_item?: string | null;
  orders?: unknown;
}

interface DbEgg {
  id: string;
  species_id: CreatureSpeciesId;
  hatch_at: string;
  genome?: unknown;
  training?: unknown;
  hatched_at?: string | null;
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
  flipped_at?: string | null;
}

interface DbBattle {
  id: string;
  attacker_id: string;
  attacker_tribe: TribeId;
  defender_tribe: TribeId;
  den_domain: string;
  winner: BattleSide;
  flipped: boolean;
  request_id: string;
  seed: string;
  input: StoredBattleInput | StoredBattleInputV2;
  knocked_out: string[] | null;
  created_at: string;
  version?: number;
  data_version?: string | null;
}

interface DbChallengeCreature {
  creature_id: string;
  species_id: CreatureSpeciesId;
  stats: StatBlock;
  player_id?: string;
  posted_at?: string;
  owner_created_at?: string;
}

interface DbChallengeResult {
  outcome: string;
  battle?: DbBattle;
  den?: DbDen;
  attacker_tribe?: TribeId;
  profile_created_at?: string;
  attackers?: DbChallengeCreature[];
  guards?: DbChallengeCreature[];
  creature_id?: string;
  ko_until?: string;
  retry_at?: string;
  energy?: number;
  energy_updated_at?: string;
}

function mapBattle(row: DbBattle): BattleRecord {
  return {
    id: row.id,
    attackerId: row.attacker_id,
    attackerTribe: row.attacker_tribe,
    defenderTribe: row.defender_tribe,
    denDomain: row.den_domain,
    winner: row.winner,
    flipped: row.flipped,
    requestId: row.request_id,
    seed: row.seed,
    input: row.input,
    knockedOut: row.knocked_out ?? [],
    createdAt: row.created_at,
    version: Number(row.version) === 2 ? 2 : 1,
    dataVersion: row.data_version ?? null,
  };
}

/** Maps the refusal outcomes shared by challenge_prepare and challenge_apply. */
function mapChallengeRefusal(result: DbChallengeResult, now: number): ChallengeRefusal {
  switch (result.outcome) {
    case "tribe_required":
    case "den_unowned":
    case "own_den":
    case "creature_not_found":
    case "creature_posted":
    case "post_cap":
      return { outcome: result.outcome };
    case "creature_ko":
      return {
        outcome: "creature_ko",
        creatureId: result.creature_id ?? "",
        koUntil: result.ko_until ?? iso(now),
      };
    case "den_cooldown":
    case "throttled":
      return { outcome: result.outcome, retryAt: result.retry_at ?? iso(now) };
    default:
      return { outcome: "profile_missing" };
  }
}

function challengeRuleParams(input: PrepareChallengeInput): Record<string, number> {
  return {
    p_max_attackers: input.rules.maxAttackers,
    p_cooldown_s: Math.round(input.rules.cooldownMs / 1000),
    p_min_interval_s: Math.round(input.rules.minIntervalMs / 1000),
  };
}

interface DbDenGuard {
  creature_id: string;
  player_id: string;
  den_domain?: string;
  species_id: CreatureSpeciesId;
  guard_stat: number | string;
  posted_at: string;
}

function mapDen(row: DbDen): DenRecord {
  const den: DenRecord = {
    domain: row.domain,
    biome: row.biome,
    ownerTribe: row.owner_tribe,
    strength: Number(row.strength),
    updatedAt: row.updated_at,
  };
  if (row.flipped_at !== undefined) {
    den.flippedAt = row.flipped_at;
  }
  return den;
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

interface DbHeart {
  id: number;
  cell: number;
  biome: BiomeId;
  hp: number;
  max_hp: number;
  defeated_at: string | null;
}

function mapHeart(row: DbHeart): HeartRecord {
  return {
    id: Number(row.id),
    cell: Number(row.cell),
    biome: row.biome,
    hp: Number(row.hp),
    maxHp: Number(row.max_hp),
    defeatedAt: row.defeated_at ?? null,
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
    ...(row.shells !== undefined ? { shells: Number(row.shells) } : {}),
  };
}

interface DbQuestReward {
  shells?: number;
  energy?: number;
  xp?: number;
  egg_species?: string | null;
}

interface DbStreak {
  current: number;
  best: number;
  last_day: number | null;
}

function mapQuestReward(row: DbQuestReward | null | undefined) {
  return {
    shells: Number(row?.shells ?? 0),
    energy: Number(row?.energy ?? 0),
    xp: Number(row?.xp ?? 0),
    eggSpecies: row?.egg_species ?? null,
  };
}

function mapStreak(row: DbStreak | null | undefined): QuestStreak | null {
  return row
    ? {
        current: Number(row.current),
        best: Number(row.best),
        lastDay: row.last_day === null ? null : Number(row.last_day),
      }
    : null;
}

function mapCounters(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof value === "object" && value !== null) {
    for (const [tag, count] of Object.entries(value as Record<string, unknown>)) {
      const n = Number(count);
      if (Number.isFinite(n)) {
        out[tag] = n;
      }
    }
  }
  return out;
}

function mapCreature(row: DbCreature): CreatureRecord {
  const parsedOrders = row.orders !== undefined ? parseOrders(row.orders) : null;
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
    // Only a genome that passes the shared validator is served; anything else
    // (impossible behind the 0012 check plus the Worker's validation) reads as founder.
    ...(row.genome !== undefined
      ? { genome: row.genome !== null && isCreatureGenome(row.genome) ? row.genome : null }
      : {}),
    ...(row.ko_tends !== undefined ? { koTends: Number(row.ko_tends) } : {}),
    ...(row.last_tended_at !== undefined ? { lastTendedAt: row.last_tended_at } : {}),
    ...(typeof row.genes === "string" ? { genes: row.genes } : {}),
    ...(typeof row.temperament === "string" ? { temperament: row.temperament } : {}),
    ...(row.xp !== undefined ? { xp: Number(row.xp) } : {}),
    ...(row.tp !== undefined ? { tp: normaliseTraining(row.tp) } : {}),
    ...(row.tp_unspent !== undefined ? { tpUnspent: Number(row.tp_unspent) } : {}),
    ...(row.bred_at !== undefined ? { bredAt: row.bred_at } : {}),
    ...(row.blighted_at !== undefined || row.cleansed_at !== undefined
      ? {
          blighted: row.blighted_at != null && row.cleansed_at == null,
          cleansed: row.cleansed_at != null,
        }
      : {}),
    ...(row.blight_care_days !== undefined
      ? { blightCareDays: Number(row.blight_care_days ?? 0) }
      : {}),
    ...(Array.isArray(row.loadout)
      ? { loadout: effectiveLoadout(row.loadout, row.species_id) }
      : {}),
    ...(row.held_item !== undefined ? { heldItem: row.held_item } : {}),
    ...(parsedOrders?.ok ? { orders: parsedOrders.orders } : {}),
  };
}

interface DbProgressRow {
  id: string;
  genes?: string;
  temperament?: string;
  xp?: number;
  tp?: unknown;
  tp_unspent?: number;
  /** genome->size, for the size lean (ADR-0040); null for a creature without a genome. */
  size?: unknown;
  /** Loadout, held item and saved orders for v2 challenge combatants (ADR-0118). */
  loadout?: unknown;
  held_item?: string | null;
  orders?: unknown;
}

function awardBody(award: ProgressAward): Record<string, unknown> {
  return "partner" in award.target
    ? { partner: true, xp: award.xp, tp: award.tp }
    : { creature_id: award.target.creatureId, xp: award.xp, tp: award.tp };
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

    async listEggs(userId): Promise<EggRecord[]> {
      const rows = await selectRows<DbEgg>(
        `eggs?owner_id=eq.${encodeURIComponent(userId)}&hatched_at=is.null&order=found_at.asc`,
      );
      return rows.map((row) => ({
        id: row.id,
        speciesId: row.species_id,
        hatchAt: row.hatch_at,
        bred: row.genome != null || row.training != null,
      }));
    },

    async getCreature(userId, creatureId): Promise<CreatureRecord | null> {
      const rows = await selectRows<DbCreature>(
        `creatures?id=eq.${encodeURIComponent(creatureId)}&owner_id=eq.${encodeURIComponent(userId)}&limit=1`,
      );
      return rows[0] ? mapCreature(rows[0]) : null;
    },

    async breedCreatures(input: BreedCreaturesInput): Promise<BreedCreaturesResult> {
      const result = await rpc<{
        outcome: string;
        egg?: { id: string; species_id: CreatureSpeciesId; hatch_at: string };
        retry_at?: string;
      }>("breed_creatures", {
        p_user_id: input.userId,
        p_parent_a: input.parentA,
        p_parent_b: input.parentB,
        p_request_id: input.requestId,
        p_genome: input.genome,
        p_training: input.training,
        p_now: iso(input.now),
        p_daily_cap: input.dailyCap,
        p_cooldown_hours: input.cooldownHours,
      });
      const mapEgg = (egg: NonNullable<typeof result.egg>): BreedEggRecord => ({
        id: egg.id,
        speciesId: egg.species_id,
        hatchAt: egg.hatch_at,
      });
      if ((result.outcome === "bred" || result.outcome === "already_bred") && result.egg) {
        return { outcome: result.outcome, egg: mapEgg(result.egg) };
      }
      if (result.outcome === "parent_cooldown") {
        return { outcome: "parent_cooldown", retryAt: result.retry_at ?? iso(input.now) };
      }
      switch (result.outcome) {
        case "profile_missing":
        case "invalid":
        case "same_parent":
        case "creature_not_found":
        case "parent_ko":
        case "daily_cap":
          return { outcome: result.outcome };
        default:
          return { outcome: "invalid" };
      }
    },

    async hatchEgg(input: HatchEggInput): Promise<HatchEggResult> {
      const result = await rpc<{
        outcome: string;
        creature?: DbCreature;
        hatch_at?: string | null;
      }>("hatch_egg", {
        p_user_id: input.userId,
        p_egg_id: input.eggId,
        p_now: iso(input.now),
        p_roster_cap: input.rosterCap,
      });
      if (result.outcome === "hatched" && result.creature) {
        return { outcome: "hatched", creature: mapCreature(result.creature) };
      }
      switch (result.outcome) {
        case "not_ready":
          return { outcome: "not_ready", hatchAt: result.hatch_at ?? null };
        case "egg_not_found":
        case "already_hatched":
        case "roster_full":
        case "profile_missing":
          return { outcome: result.outcome };
        default:
          return { outcome: "egg_not_found" };
      }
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

    async countWildAction(userId, day): Promise<number> {
      const count = await rpc<unknown>("wild_action_hit", { p_user_id: userId, p_day: day });
      const value = Number(count);
      if (!Number.isFinite(value)) {
        throw new Error("wild_action_hit returned no count");
      }
      return value;
    },

    async scoutDen(input): Promise<ScoutDenResult> {
      const result = await rpc<{
        outcome: string;
        den?: DbDen;
        guards?: DbDenGuard[];
        egg?: { species_id: CreatureSpeciesId } | null;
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
        owner_tribe?: TribeId;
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
      if (result.outcome === "enemy_den" && result.owner_tribe) {
        return { outcome: "enemy_den", ownerTribe: result.owner_tribe };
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
      const rows = await rpc<
        Array<{ domain: string; owner_tribe: TribeId; tier?: number | string }>
      >("den_snapshot", { p_now: iso(now) });
      return rows.map((row) => {
        const tier = Number(row.tier);
        return {
          domain: row.domain,
          ownerTribe: row.owner_tribe,
          tier: isDenTier(tier) ? tier : 0,
        };
      });
    },

    async prepareChallenge(input): Promise<PrepareChallengeResult> {
      const result = await rpc<DbChallengeResult>("challenge_prepare", {
        p_user_id: input.userId,
        p_den_domain: input.domain,
        p_creature_ids: input.creatureIds,
        p_request_id: input.requestId,
        p_now: iso(input.now),
        ...challengeRuleParams(input),
      });
      if (result.outcome === "duplicate" && result.battle) {
        return { outcome: "duplicate", battle: mapBattle(result.battle) };
      }
      if (result.outcome === "ok" && result.den && result.attacker_tribe) {
        // D2 fields for every combatant (ADR-0040) in one read: the Worker
        // turns them into v1 battle stats with the shared bridge.
        const ids = [
          ...(result.attackers ?? []).map((row) => row.creature_id),
          ...(result.guards ?? []).map((row) => row.creature_id),
        ];
        const progressRows =
          ids.length > 0
            ? await selectRows<DbProgressRow>(
                `creatures?id=in.(${ids.map(encodeURIComponent).join(",")})&select=id,genes,temperament,xp,tp,tp_unspent,size:genome->size,loadout,held_item,orders`,
              )
            : [];
        const progress = new Map(
          progressRows.map((row) => {
            const parsedOrders = row.orders !== undefined ? parseOrders(row.orders) : null;
            return [
              row.id,
              {
                progress: {
                  genes: row.genes ?? null,
                  temperament: row.temperament ?? null,
                  xp: row.xp ?? null,
                  tp: row.tp,
                  tpUnspent: row.tp_unspent ?? null,
                  size: typeof row.size === "number" ? row.size : null,
                },
                ...(Array.isArray(row.loadout)
                  ? { loadout: row.loadout.filter((id): id is string => typeof id === "string") }
                  : {}),
                ...(row.held_item !== undefined ? { heldItem: row.held_item } : {}),
                ...(parsedOrders?.ok ? { orders: parsedOrders.orders } : {}),
              },
            ] as const;
          }),
        );
        const withProgress = (id: string) => {
          const p = progress.get(id);
          return p ? p : {};
        };
        return {
          outcome: "ready",
          den: mapDen(result.den),
          attackerTribe: result.attacker_tribe,
          ...(result.profile_created_at !== undefined
            ? { accountCreatedAt: result.profile_created_at }
            : {}),
          attackers: (result.attackers ?? []).map((row) => ({
            creatureId: row.creature_id,
            speciesId: row.species_id,
            stats: row.stats,
            ...withProgress(row.creature_id),
          })),
          defenders: (result.guards ?? []).map((row) => ({
            creatureId: row.creature_id,
            speciesId: row.species_id,
            stats: row.stats,
            ...withProgress(row.creature_id),
            playerId: row.player_id ?? "",
            postedAt: row.posted_at ?? iso(input.now),
            ...(row.owner_created_at !== undefined ? { ownerCreatedAt: row.owner_created_at } : {}),
          })),
        };
      }
      return mapChallengeRefusal(result, input.now);
    },

    async applyChallenge(input: ApplyChallengeInput): Promise<ApplyChallengeResult> {
      const result = await rpc<DbChallengeResult>("challenge_apply", {
        p_user_id: input.userId,
        p_den_domain: input.domain,
        p_creature_ids: input.creatureIds,
        p_request_id: input.requestId,
        p_now: iso(input.now),
        p_expected_owner: input.expectedOwner,
        p_expected_guards: input.expectedGuards.map((guard) => ({
          creature_id: guard.creatureId,
          posted_at: guard.postedAt,
        })),
        p_winner: input.winner,
        p_knocked_out: input.knockedOut,
        p_seed: input.seed,
        p_input: input.input,
        p_cost: input.cost,
        p_ko_until: iso(input.koUntil),
        ...challengeRuleParams(input),
      });
      if (result.outcome === "resolved" && result.battle && result.den) {
        return {
          outcome: "resolved",
          battle: mapBattle(result.battle),
          den: mapDen(result.den),
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
        };
      }
      if (result.outcome === "duplicate" && result.battle) {
        return { outcome: "duplicate", battle: mapBattle(result.battle) };
      }
      if (result.outcome === "stale") {
        return { outcome: "stale" };
      }
      if (result.outcome === "invalid_result") {
        return { outcome: "invalid_result" };
      }
      if (result.outcome === "insufficient_energy") {
        return {
          outcome: "insufficient_energy",
          energy: Number(result.energy),
          energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
        };
      }
      return mapChallengeRefusal(result, input.now);
    },

    async latestDenBattle(denKey) {
      const rows = await selectRows<DbBattle>(
        `battles?den_domain=eq.${encodeURIComponent(denKey)}&select=id,attacker_id,attacker_tribe,defender_tribe,den_domain,winner,flipped,request_id,seed,input,knocked_out,created_at,version,data_version&order=created_at.desc&limit=1`,
      );
      return rows[0] ? mapBattle(rows[0]) : null;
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

    async ageBlightedGuards(now): Promise<number> {
      const pulse = parsePulse(
        await rpc<unknown>("world_pulse_at", { p_hour: iso(Math.floor(now / HOUR_MS) * HOUR_MS) }),
      );
      if (!pulse?.state.blight) {
        return 0;
      }
      const keys = await rpc<string[] | null>("den_guard_keys", {});
      const blighted = (keys ?? []).filter((key) => isDenBlighted(pulse, key));
      if (blighted.length === 0) {
        return 0;
      }
      const aged = await rpc<number>("age_den_guards", {
        p_den_keys: blighted,
        p_shift_s: Math.round(blightGuardShiftMs(HOUR_MS) / 1000),
      });
      return Number(aged) || 0;
    },

    async tendCreature(input): Promise<TendCreatureResult> {
      const result = await rpc<{
        outcome: string;
        creature?: DbCreature;
        tends_left?: number;
        retry_at?: string;
      }>("tend_creature", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_now: iso(input.now),
        p_cut_s: Math.round(input.cutMs / 1000),
        p_max_tends: input.maxTends,
        p_interval_s: Math.round(input.intervalMs / 1000),
        p_care_days: input.careDays,
      });
      switch (result.outcome) {
        case "tended":
          if (!result.creature) {
            break;
          }
          return {
            outcome: "tended",
            creature: mapCreature(result.creature),
            tendsLeft: Number(result.tends_left ?? 0),
          };
        case "tend_cooldown":
          return { outcome: "tend_cooldown", retryAt: result.retry_at ?? iso(input.now) };
        case "creature_not_found":
        case "not_ko":
        case "tend_cap":
          return { outcome: result.outcome };
      }
      return { outcome: "profile_missing" };
    },

    async awardProgress(userId, awards) {
      if (awards.length === 0) {
        return [];
      }
      const result = await rpc<{
        outcome: string;
        creatures?: Array<{ creature_id: string; xp: number; tp_unspent: number }>;
      }>("award_progress", {
        p_user_id: userId,
        p_awards: awards.map(awardBody),
      });
      if (result.outcome !== "ok") {
        throw new Error(`award_progress: ${result.outcome}`);
      }
      return (result.creatures ?? []).map((row) => ({
        creatureId: row.creature_id,
        xp: Number(row.xp),
        tpUnspent: Number(row.tp_unspent),
        level: levelForXp(Number(row.xp)),
      }));
    },

    async trainCreature(input) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>("train_creature", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_stat: input.stat,
        p_points: input.points,
      });
      switch (result.outcome) {
        case "trained":
          return result.creature
            ? { outcome: "trained", creature: mapCreature(result.creature) }
            : { outcome: "creature_not_found" };
        case "invalid_stat":
        case "invalid_points":
        case "no_points":
        case "stat_cap":
        case "total_cap":
          return { outcome: result.outcome };
        default:
          return { outcome: "creature_not_found" };
      }
    },

    async setCreatureLoadout(input) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>("set_creature_loadout", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_loadout: input.loadout,
      });
      if (result.outcome === "updated" && result.creature) {
        return { outcome: "updated", creature: mapCreature(result.creature) };
      }
      if (result.outcome === "invalid_loadout") {
        return { outcome: "invalid_loadout" };
      }
      return { outcome: "creature_not_found" };
    },

    async setCreatureItem(input) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>("set_creature_item", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_held_item: input.item,
      });
      if (result.outcome === "updated" && result.creature) {
        return { outcome: "updated", creature: mapCreature(result.creature) };
      }
      if (result.outcome === "invalid_item") {
        return { outcome: "invalid_item" };
      }
      return { outcome: "creature_not_found" };
    },

    async setCreatureOrders(input) {
      const result = await rpc<{ outcome: string; creature?: DbCreature }>("set_creature_orders", {
        p_user_id: input.userId,
        p_creature_id: input.creatureId,
        p_orders: input.orders,
      });
      if (result.outcome === "updated" && result.creature) {
        return { outcome: "updated", creature: mapCreature(result.creature) };
      }
      if (result.outcome === "invalid_orders") {
        return { outcome: "invalid_orders" };
      }
      return { outcome: "creature_not_found" };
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
        p_genome: input.genome,
        p_training: input.training ?? null,
        p_blighted: input.blighted === true,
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

    async cleanse(input): Promise<CleanseResult> {
      const result = await rpc<{
        outcome: string;
        cell?: number;
        points?: number | null;
        heart?: DbHeart | null;
        damage?: number;
        rewarded?: number;
        energy?: number;
        energy_updated_at?: string;
        retry_at?: string;
      }>("blight_cleanse", {
        p_user_id: input.userId,
        p_cell: input.cell,
        p_heart_id: input.heartId,
        p_cost: input.cost,
        p_now: iso(input.now),
        p_interval_ms: input.intervalMs,
        p_daily_cap: input.dailyCap,
        p_clear_points: input.clearPoints,
        p_heart_damage: input.heartDamage,
        p_reward_species: input.rewardSpecies,
      });
      switch (result.outcome) {
        case "cleansed":
        case "struck":
          return {
            outcome: result.outcome,
            cell: Number(result.cell),
            points:
              result.points === null || result.points === undefined ? null : Number(result.points),
            heart: result.heart ? mapHeart(result.heart) : null,
            damage: Number(result.damage ?? 0),
            rewarded: Number(result.rewarded ?? 0),
            energy: Number(result.energy),
            energyUpdatedAt: String(result.energy_updated_at),
          };
        case "insufficient_energy":
          return {
            outcome: "insufficient_energy",
            energy: Number(result.energy),
            energyUpdatedAt: String(result.energy_updated_at),
          };
        case "throttled":
          return { outcome: "throttled", retryAt: result.retry_at ?? iso(input.now) };
        case "cell_cleansing":
          return { outcome: "cell_cleansing", points: Number(result.points ?? 0) };
        case "profile_missing":
        case "daily_cap":
        case "heart_cell":
        case "heart_gone":
        case "not_blighted":
          return { outcome: result.outcome };
      }
      throw new Error(`blight_cleanse returned ${result.outcome}`);
    },

    async blightStatus(userId, now): Promise<BlightStatusRecord> {
      const result = await rpc<{
        week: number;
        hearts: Array<DbHeart & { contributors: number; my_damage: number; rewarded: boolean }>;
        me: { cleanses: number; cell_points: number; heart_damage: number; today: number };
      }>("blight_status", { p_user_id: userId, p_now: iso(now) });
      return {
        week: Number(result.week),
        hearts: (result.hearts ?? []).map(
          (row): BlightHeartStatus => ({
            ...mapHeart(row),
            contributors: Number(row.contributors),
            myDamage: Number(row.my_damage),
            rewarded: Boolean(row.rewarded),
          }),
        ),
        me: {
          cleanses: Number(result.me?.cleanses ?? 0),
          cellPoints: Number(result.me?.cell_points ?? 0),
          heartDamage: Number(result.me?.heart_damage ?? 0),
          today: Number(result.me?.today ?? 0),
        },
      };
    },

    async noteQuestActivity(userId, day, tags, now): Promise<void> {
      await rpc<unknown>("quest_note", {
        p_user_id: userId,
        p_day: day,
        p_tags: tags,
        p_now: iso(now),
      });
    },

    async questState(input): Promise<QuestStateRecord | null> {
      const result = await rpc<{
        outcome: string;
        week_seed?: string | null;
        shells?: number;
        reroll_slot?: number | null;
        day_counters?: unknown;
        week_counters?: unknown;
        claims?: Array<{
          period_kind: QuestPeriod;
          period: number;
          slot: number;
          template_id: string;
          reward: DbQuestReward;
          claimed_at: string;
        }>;
        streak?: DbStreak | null;
      }>("quest_state", {
        p_user_id: input.userId,
        p_day: input.day,
        p_week: input.week,
        p_week_start_day: input.weekStartDay,
        p_week_seed: input.weekSeed,
        p_now: iso(input.now),
      });
      if (result.outcome !== "ok") {
        return null;
      }
      return {
        weekSeed: result.week_seed ?? null,
        shells: Number(result.shells ?? 0),
        rerollSlot:
          result.reroll_slot === null || result.reroll_slot === undefined
            ? null
            : Number(result.reroll_slot),
        dayCounters: mapCounters(result.day_counters),
        weekCounters: mapCounters(result.week_counters),
        claims: (result.claims ?? []).map((row) => ({
          periodKind: row.period_kind,
          period: Number(row.period),
          slot: Number(row.slot),
          templateId: row.template_id,
          reward: mapQuestReward(row.reward),
          claimedAt: row.claimed_at,
        })),
        streak: mapStreak(result.streak),
      };
    },

    async rerollQuest(userId, day, slot, now): Promise<RerollQuestResult> {
      const result = await rpc<{ outcome: string }>("quest_reroll", {
        p_user_id: userId,
        p_day: day,
        p_slot: slot,
        p_now: iso(now),
      });
      switch (result.outcome) {
        case "rerolled":
        case "already_rerolled":
        case "claimed":
          return result.outcome;
        default:
          return "profile_missing";
      }
    },

    async claimQuest(input): Promise<ClaimQuestResult> {
      const result = await rpc<{
        outcome: string;
        reward?: DbQuestReward;
        bonus?: { days: number; shells: number; egg_species: string | null } | null;
        shells?: number;
        energy?: number;
        energy_updated_at?: string;
        streak?: DbStreak | null;
      }>("quest_claim", {
        p_user_id: input.userId,
        p_period_kind: input.periodKind,
        p_period: input.period,
        p_slot: input.slot,
        p_template_id: input.templateId,
        p_shells: input.shells,
        p_energy: input.energy,
        p_xp: input.xp,
        p_egg_species: input.eggSpecies,
        p_day: input.day,
        p_now: iso(input.now),
        p_bonus_shells: input.bonusShells,
        p_bonus_egg_species: input.bonusEggSpecies,
      });
      switch (result.outcome) {
        case "claimed":
        case "already_claimed":
          return {
            outcome: result.outcome,
            reward: mapQuestReward(result.reward),
            bonus: result.bonus
              ? {
                  days: Number(result.bonus.days),
                  shells: Number(result.bonus.shells),
                  eggSpecies: result.bonus.egg_species ?? null,
                }
              : null,
            shells: Number(result.shells ?? 0),
            energy: Number(result.energy ?? 0),
            energyUpdatedAt: result.energy_updated_at ?? iso(input.now),
            streak: mapStreak(result.streak),
          };
        case "invalid":
          return { outcome: "invalid" };
        default:
          return { outcome: "profile_missing" };
      }
    },

    async worldTick(now): Promise<WorldPulse | null> {
      return parsePulse(await rpc<unknown>("world_tick", { p_now: iso(now) }));
    },

    async getPulse(hour): Promise<WorldPulse | null> {
      return parsePulse(await rpc<unknown>("world_pulse_at", { p_hour: iso(hour * HOUR_MS) }));
    },

    async listDex(userId): Promise<DexRecord[]> {
      const rows = await rpc<
        Array<{
          species_id: CreatureSpeciesId;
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
