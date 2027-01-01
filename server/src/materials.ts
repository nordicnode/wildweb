import {
  BLIGHT_SHARDS,
  FORAGE,
  forageSeed,
  materialById,
  rollForageMaterial,
  seasonAt,
  utcDay,
  villageEventForageRolls,
  villageEventForPulse,
  villageSizeForDenKey,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import { noteQuest } from "./quests";
import type { GameRepository } from "./repository";
import { type DenTargets, denTargetError } from "./wild-sites";
import type { PulseSource } from "./world";

// Forage (ADR-0145): one material per site per UTC day. The client sends the
// site it is on (ADR-0043: verified, keyed and dropped, exactly like a catch);
// the Worker picks which of the biome's two materials using its own secret seed
// and Postgres (forage_material, migration 0046) owns the once-a-day rule, the
// daily cap and the inventory write.

export interface MaterialRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  resolveGameSeed: (env: AppEnv["Bindings"]) => string;
  denTargets: DenTargets;
  /** The stored World Pulse (C10 festivals); absent in older tests. */
  pulses?: PulseSource;
  now: () => number;
}

/** One material the player holds (GET /me, GET /materials; ADR-0145). */
export interface InventoryRecord {
  material: string;
  count: number;
}

export interface ForageInput {
  userId: string;
  /** The verified den key (curated domain or secret-peppered wild key). */
  denKey: string;
  /** Rolled by the Worker from the biome (shared rollForageMaterial). */
  material: string;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  dailyCap: number;
  now: number;
}

export type ForageOutcome = "foraged" | "already_foraged" | "daily_cap" | "invalid";

export type ForageResult =
  | { outcome: "foraged"; material: string; count: number; foragesToday: number }
  | { outcome: "already_foraged" | "daily_cap" | "invalid" | "profile_missing" };

export type GrantMaterialResult =
  | { outcome: "granted"; material: string; count: number }
  | { outcome: "invalid" | "profile_missing" };

export interface MaterialsRepository {
  /** One forage on a site: once per den key per UTC day, under the daily cap. */
  forageMaterial(input: ForageInput): Promise<ForageResult>;
  /** Adds a material the game granted (Blightshards from a cleanse, den yield). */
  grantMaterial(
    userId: string,
    material: string,
    count: number,
    now: number,
  ): Promise<GrantMaterialResult>;
  /** Materials the player holds with a positive count (held items have their own list). */
  listMaterials(userId: string): Promise<InventoryRecord[]>;
}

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

export function registerMaterialRoutes(app: Hono<AppEnv>, ctx: MaterialRouteContext): void {
  app.post("/forage", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const target = await ctx.denTargets.resolve(c.env, repository, body);
    if (!target.ok) {
      return denTargetError(c, target);
    }
    const den = target.den;
    const nowMs = ctx.now();
    const day = utcDay(nowMs);
    const gameSeed = ctx.resolveGameSeed(c.env);
    const material = rollForageMaterial(den.biome, forageSeed(gameSeed, userId, den.key, day));
    // A festival village (C10, ADR-0543/0544) adds one more forage roll.
    const pulse = ctx.pulses ? await ctx.pulses.current(repository, nowMs) : null;
    const event = pulse
      ? villageEventForPulse(pulse, {
          denKey: den.key,
          biome: den.biome,
          size: villageSizeForDenKey(den.key),
          season: seasonAt(nowMs).number,
        })
      : null;
    const rolls = villageEventForageRolls(event);
    const result = await repository.forageMaterial({
      userId,
      denKey: den.key,
      material,
      day,
      dailyCap: FORAGE.dailyCap,
      now: nowMs,
    });
    switch (result.outcome) {
      case "foraged": {
        await noteQuest(repository, userId, nowMs, {
          kind: "forage",
          material: result.material,
          biome: den.biome,
        });
        const bonus: Array<{ material: string; name: string }> = [];
        for (let roll = 1; roll < rolls; roll++) {
          const extra = rollForageMaterial(
            den.biome,
            `${forageSeed(gameSeed, userId, den.key, day)}:festival:${roll}`,
          );
          const granted = await repository.grantMaterial(userId, extra, 1, nowMs);
          if (granted.outcome === "granted") {
            bonus.push({
              material: granted.material,
              name: materialById(granted.material)?.name ?? granted.material,
            });
          }
        }
        return c.json({
          outcome: "foraged",
          material: result.material,
          name: materialById(result.material)?.name ?? result.material,
          biome: den.biome,
          denKey: den.key,
          count: result.count,
          foragesToday: result.foragesToday,
          dailyCap: FORAGE.dailyCap,
          event: event?.kind ?? null,
          bonus,
        });
      }
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "already_foraged":
        return errorResponse(
          c,
          409,
          "already_foraged",
          "You foraged here today; come back tomorrow",
        );
      case "daily_cap":
        return errorResponse(c, 409, "forage_cap", "You have foraged all you can today");
      case "invalid":
        return errorResponse(c, 400, "bad_request", "That forage could not be taken");
    }
  });

  app.get("/materials", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const inventory = await repository.listMaterials(userId);
    c.header("Cache-Control", "no-store");
    return c.json({
      inventory: inventory.map((entry) => ({
        material: entry.material,
        name: materialById(entry.material)?.name ?? entry.material,
        count: entry.count,
      })),
      rules: {
        dailyCap: FORAGE.dailyCap,
        perSitePerDay: FORAGE.perSitePerDay,
        shardsPerCleanse: BLIGHT_SHARDS.perCleanse,
        shardsPerHeartStrike: BLIGHT_SHARDS.perHeartStrike,
      },
    });
  });
}
