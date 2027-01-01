import {
  BIOMES,
  type BiomeId,
  BLIGHT,
  BLIGHT_CELL_COUNT,
  BLIGHT_SHARDS,
  blightBounds,
  blightSurgeAt,
  cellBiome,
  type HeartLedger,
  HOUR_MS,
  landCellCount,
  pulseBlightGrid,
  type SpeciesId,
  worldHour,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { noteClan } from "./clans";
import { errorResponse } from "./errors";
import { noteQuest } from "./quests";
import type { GameRepository } from "./repository";
import { noteRenown } from "./seasons";
import { type DenTargets, denTargetError, type VerifiedDen } from "./wild-sites";
import type { PulseSource } from "./world";

// The Blight and Cleanse on the Worker (L3, ADR-0037). The grid moves inside
// Postgres `world_tick()` and reaches players in the pulse (`GET /world`).
// `POST /cleanse` is the one intent: a point on a Blighted cell (with a den key
// of that cell's biome, the "acted in this biome" proof the client already has
// from the current site) or a strike on a Blight Heart. The Worker checks the
// cell against the current pulse; Postgres (`blight_cleanse`, 0011) owns every
// other rule under the profile lock: the 3 s interval, the daily cap, heart
// cells, fully cleansed cells, energy, HP and rewards.

export interface CleanseInput {
  userId: string;
  /** Exactly one of cell and heartId. */
  cell: number | null;
  heartId: number | null;
  cost: number;
  now: number;
  intervalMs: number;
  dailyCap: number;
  clearPoints: number;
  heartDamage: number;
  /** Egg species per biome for a broken heart's contributors. */
  rewardSpecies: Readonly<Record<BiomeId, SpeciesId>>;
}

export interface HeartRecord {
  id: number;
  cell: number;
  biome: BiomeId;
  hp: number;
  maxHp: number;
  defeatedAt: string | null;
}

export interface BlightClanCredit {
  clanId: string;
  clanName: string;
  damage: number;
  contributors: number;
  activeMembers: number;
  memberCount: number;
  bracket: string;
  bracketRank: number;
  rank: number;
  rateBp: number;
}

export interface NamedRegion {
  name: string;
  cell: number;
  biome: BiomeId;
  clanId: string | null;
  clanName: string;
  heartId: number | null;
  week: number;
  createdAt?: string;
}

export type CleanseResult =
  | {
      outcome: "cleansed" | "struck";
      cell: number;
      points: number | null;
      heart: HeartRecord | null;
      damage: number;
      /** Contributors rewarded by this strike (it broke the heart), else 0. */
      rewarded: number;
      /** Contributing clans ranked per active member in size brackets (ADR-0119). */
      clanCredit?: BlightClanCredit[];
      /** Permanent region name when the heart broke, if one exists for its cell. */
      namedRegion?: NamedRegion | null;
      energy: number;
      energyUpdatedAt: string;
    }
  | { outcome: "insufficient_energy"; energy: number; energyUpdatedAt: string }
  | { outcome: "throttled"; retryAt: string }
  | { outcome: "cell_cleansing"; points: number }
  | {
      outcome: "profile_missing" | "daily_cap" | "heart_cell" | "heart_gone" | "not_blighted";
    };

export interface BlightHeartStatus extends HeartRecord {
  contributors: number;
  myDamage: number;
  rewarded: boolean;
  /** Clan credit for this heart, ranked per active member in size brackets. */
  clans?: BlightClanCredit[];
  /** Permanent region name once a clan has cleansed this heart's cell. */
  landmark?: NamedRegion | null;
}

export interface BlightStatusRecord {
  week: number;
  hearts: BlightHeartStatus[];
  me: { cleanses: number; cellPoints: number; heartDamage: number; today: number };
}

export interface BlightRepository {
  cleanse(input: CleanseInput): Promise<CleanseResult>;
  blightStatus(userId: string, now: number): Promise<BlightStatusRecord>;
  /** The Heart history ledger and season story chapters (ADR-0280). */
  blightHistory(userId: string, now: number): Promise<HeartLedger>;
}

export interface BlightRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  denTargets: DenTargets;
  pulses: PulseSource;
  now: () => number;
}

/** Each biome's native species: the egg a broken heart gives its contributors. */
export const HEART_REWARD_SPECIES = Object.fromEntries(
  Object.values(BIOMES).map((biome) => [biome.id, biome.nativeSpecies]),
) as Record<BiomeId, SpeciesId>;

async function readBody(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function registerBlightRoutes(app: Hono<AppEnv>, ctx: BlightRouteContext): void {
  app.post("/cleanse", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const rawCell = body?.cell;
    const rawHeart = body?.heart;
    const hasCell = rawCell !== undefined && rawCell !== null;
    const hasHeart = rawHeart !== undefined && rawHeart !== null;
    if (hasCell === hasHeart) {
      return errorResponse(c, 400, "bad_request", "Send exactly one of cell or heart");
    }
    if (
      hasCell &&
      (!Number.isSafeInteger(rawCell) ||
        (rawCell as number) < 0 ||
        (rawCell as number) >= BLIGHT_CELL_COUNT)
    ) {
      return errorResponse(c, 400, "bad_request", "cell must be a grid cell");
    }
    if (hasHeart && (!Number.isSafeInteger(rawHeart) || (rawHeart as number) <= 0)) {
      return errorResponse(c, 400, "bad_request", "heart must be a heart id");
    }
    // A cell cleanse names the site the player is on (ADR-0043: `site`, or a curated
    // `denKey`) to prove a biome; it is verified like any den action, then dropped.
    const namesDen =
      (body?.site !== undefined && body?.site !== null) ||
      (body?.denKey !== undefined && body?.denKey !== null);
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    let den: VerifiedDen | null = null;
    if (namesDen) {
      const target = await ctx.denTargets.resolve(c.env, repository, body);
      if (!target.ok) {
        return denTargetError(c, target);
      }
      den = target.den;
    }
    const nowMs = ctx.now();
    if (den) {
      await ctx.denTargets.rewardFactor(repository, userId, den, nowMs);
    }
    const cell = hasCell ? (rawCell as number) : null;

    if (cell !== null) {
      if (!den) {
        return errorResponse(
          c,
          400,
          "invalid_domain",
          "Cleansing a cell needs a site of its biome",
        );
      }
      const biome = cellBiome(cell);
      if (!biome) {
        return errorResponse(c, 409, "not_blighted", "That cell is not Blighted");
      }
      if (biome !== den.biome) {
        return errorResponse(c, 409, "wrong_biome", "Cleanse from a site of that biome");
      }
      const pulse = await ctx.pulses.current(repository, nowMs);
      if (!pulse) {
        return errorResponse(c, 503, "world_unavailable", "The world pulse is not ready yet");
      }
      const grid = pulseBlightGrid(pulse);
      if (grid?.[cell] !== 1) {
        return errorResponse(c, 409, "not_blighted", "That cell is not Blighted");
      }
    }

    const result = await repository.cleanse({
      userId,
      cell,
      heartId: hasHeart ? (rawHeart as number) : null,
      cost: BLIGHT.cleanseCost,
      now: nowMs,
      intervalMs: BLIGHT.cleanseIntervalMs,
      dailyCap: BLIGHT.dailyCleanseCap,
      clearPoints: BLIGHT.cellClearPoints,
      heartDamage: BLIGHT.heartDamage,
      rewardSpecies: HEART_REWARD_SPECIES,
    });
    const nextPulseAt = (Math.floor(nowMs / HOUR_MS) + 1) * HOUR_MS;

    switch (result.outcome) {
      case "cleansed":
      case "struck": {
        await noteQuest(repository, userId, nowMs, {
          kind: "cleanse",
          biome: cell !== null ? cellBiome(cell) : (result.heart?.biome ?? null),
          heart: result.outcome === "struck",
        });
        await noteClan(
          repository,
          userId,
          nowMs,
          result.outcome === "struck" ? "heart" : "cleanse",
        );
        await noteRenown(
          repository,
          userId,
          nowMs,
          result.outcome === "struck" ? "heartStrike" : "cleanse",
        );
        const reward =
          result.rewarded > 0 && result.heart
            ? { eggSpeciesId: HEART_REWARD_SPECIES[result.heart.biome], energyRefill: true }
            : null;
        if (result.rewarded > 0 && result.heart) {
          // The activity Log (ADR-0156) and the Chronicle (ADR-0185) record a broken Heart.
          try {
            await repository.activityEventAdd({
              playerId: null,
              kind: "heart_broken",
              tribe: null,
              data: { biome: result.heart.biome },
              now: nowMs,
            });
          } catch {
            // Best effort: a missing Log line never fails the strike.
          }
          try {
            await repository.chronicleAdd({
              kind: "heart_broken",
              text: `A Blight Heart in the ${BIOMES[result.heart.biome].name} broke.`,
              biome: result.heart.biome,
              tribe: null,
              now: nowMs,
            });
          } catch {
            // Best effort: a failed Chronicle line never drops the Log row either.
          }
        }
        // Blightshards (ADR-0145): cleansing is the one way to get them. Best
        // effort like the quest counters: a failed grant never undoes the cleanse.
        const shards =
          result.outcome === "struck" ? BLIGHT_SHARDS.perHeartStrike : BLIGHT_SHARDS.perCleanse;
        let materials: Array<{ material: string; granted: number; count: number }> = [];
        try {
          const granted = await repository.grantMaterial(userId, "blightshard", shards, nowMs);
          if (granted.outcome === "granted") {
            materials = [{ material: "blightshard", granted: shards, count: granted.count }];
          }
        } catch {
          console.error(JSON.stringify({ level: "error", event: "grant_material_failed" }));
        }
        if (result.namedRegion) {
          try {
            await repository.chronicleAdd({
              kind: "region_named",
              text: `The ${BIOMES[result.namedRegion.biome].name} has a name: ${result.namedRegion.name}.`,
              biome: result.namedRegion.biome,
              tribe: null,
              now: nowMs,
            });
          } catch {
            // Best effort: the naming itself already succeeded.
          }
        }
        return c.json({
          outcome: result.outcome,
          cell: result.cell,
          points: result.points,
          needed: BLIGHT.cellClearPoints,
          clearsAt: nextPulseAt,
          heart: result.heart,
          damage: result.damage,
          rewarded: result.rewarded,
          clanCredit: result.clanCredit ?? [],
          namedRegion: result.namedRegion ?? null,
          reward,
          materials,
          energy: result.energy,
          energyUpdatedAt: result.energyUpdatedAt,
        });
      }
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "insufficient_energy":
        return errorResponse(c, 409, "insufficient_energy", "Not enough energy");
      case "throttled":
        c.header(
          "Retry-After",
          String(Math.max(1, Math.ceil((Date.parse(result.retryAt) - nowMs) / 1000))),
        );
        return errorResponse(c, 429, "cleanse_throttled", "Cleansing again in a moment");
      case "daily_cap":
        return errorResponse(c, 409, "cleanse_cap", "Daily cleanses used up");
      case "heart_cell":
        return errorResponse(c, 409, "heart_cell", "A Blight Heart holds this cell");
      case "cell_cleansing":
        return errorResponse(c, 409, "cell_cleansing", "This cell clears at the next pulse");
      case "heart_gone":
        return errorResponse(c, 409, "heart_gone", "That heart is gone");
      case "not_blighted":
        return errorResponse(c, 409, "not_blighted", "That cell is not Blighted");
    }
  });

  // The Heart history ledger and the season story chapters (ADR-0280).
  app.get("/blight/history", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const history = await repository.blightHistory(userId, nowMs);
    c.header("Cache-Control", "no-store");
    return c.json(history);
  });

  app.get("/blight", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const status = await repository.blightStatus(userId, nowMs);
    const pulse = await ctx.pulses.current(repository, nowMs);
    const land = landCellCount();
    const cells = pulse?.state.blight?.cells ?? null;
    c.header("Cache-Control", "no-store");
    return c.json({
      week: status.week,
      hearts: status.hearts,
      me: status.me,
      surge: blightSurgeAt(worldHour(nowMs)),
      coverage:
        cells === null
          ? null
          : {
              cells,
              land,
              pct: Math.round((cells / land) * 1000) / 10,
              bounds: blightBounds(land),
            },
      rules: {
        cost: BLIGHT.cleanseCost,
        cellClearPoints: BLIGHT.cellClearPoints,
        heartDamage: BLIGHT.heartDamage,
        dailyCap: BLIGHT.dailyCleanseCap,
      },
    });
  });
}
