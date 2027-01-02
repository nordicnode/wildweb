import { isRecipeId, type RecipeInput, type RecipeKind, recipeById } from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { InventoryRecord } from "./materials";
import type { GameRepository } from "./repository";
import { type DenTargets, denTargetError } from "./wild-sites";

// Crafting v0 (ADR-0146). The client names a recipe and its target; the Worker
// checks the recipe against data/recipes.json and the target (a verified site,
// one of the player's creatures or one of their eggs); Postgres craft_recipe
// (migration 0047) consumes the inputs under the profile row lock and applies
// the effect. Nothing is consumed when the effect is refused.

export type CraftEffect =
  | { kind: "lure"; denKey: string; tiers: Record<string, number>; expiresAt: string }
  | { kind: "fixture"; denKey: string; level: number; strength: number; expiresAt: string }
  | { kind: "purifier"; creatureId: string; blightCareDays: number }
  | { kind: "incubator"; eggId: string; hatchAt: string };

export interface CraftTarget {
  denKey?: string;
  biome?: string;
  tiers?: Record<string, number>;
  minutes?: number;
  tribe?: string;
  level?: number;
  strength?: number;
  hours?: number;
  creatureId?: string;
  eggId?: string;
  careDays?: number;
}

export interface CraftInput {
  userId: string;
  recipe: string;
  kind: RecipeKind;
  inputs: readonly RecipeInput[];
  target: CraftTarget;
  now: number;
}

export type CraftResult =
  | { outcome: "crafted"; effect: CraftEffect; inventory: InventoryRecord[] }
  | { outcome: "insufficient_materials"; missing: RecipeInput[] }
  | {
      outcome:
        | "den_not_owned"
        | "fixture_stronger"
        | "not_blighted"
        | "lure_active"
        | "egg_already_warmed"
        | "invalid"
        | "profile_missing"
        | "creature_not_found"
        | "egg_not_found";
    };

export interface CraftRepository {
  craftRecipe(input: CraftInput): Promise<CraftResult>;
  /** The lure standing on a den right now (ADRs 0145/0146), or null. */
  getLure(denKey: string, now: number): Promise<ActiveLureRecord | null>;
  /** Every lure still running, newest expiry first (bounded, for GET /me). */
  listLures(now: number): Promise<ActiveLureRecord[]>;
}

/** A lure that is still running on a den. */
export interface ActiveLureRecord {
  denKey: string;
  biome: string;
  tiers: Record<string, number>;
  expiresAt: string;
}

export interface CraftRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  denTargets: DenTargets;
  now: () => number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export function registerCraftRoutes(app: Hono<AppEnv>, ctx: CraftRouteContext): void {
  app.post("/craft", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const recipeId = body?.recipe;
    if (!isRecipeId(recipeId)) {
      return errorResponse(c, 400, "bad_request", "recipe must be a known recipe id");
    }
    const recipe = recipeById(recipeId);
    if (!recipe) {
      return errorResponse(c, 400, "bad_request", "recipe must be a known recipe id");
    }
    const nowMs = ctx.now();
    const target: CraftTarget = {};
    if (recipe.kind === "lure" || recipe.kind === "fixture") {
      const resolved = await ctx.denTargets.resolve(c.env, repository, body);
      if (!resolved.ok) {
        return denTargetError(c, resolved);
      }
      const den = resolved.den;
      target.denKey = den.key;
      target.biome = den.biome;
      if (recipe.kind === "lure") {
        target.tiers = { ...recipe.effect.tiers };
        target.minutes = recipe.effect.minutes;
      } else {
        target.level = recipe.effect.level;
        target.strength = recipe.effect.strength;
        target.hours = recipe.effect.hours;
        const profile = await repository.getProfile(userId);
        if (!profile) {
          return errorResponse(c, 409, "profile_required", "Complete signup first");
        }
        if (!profile.tribeId) {
          return errorResponse(c, 409, "tribe_required", "Pick a tribe first");
        }
        target.tribe = profile.tribeId;
      }
    } else if (recipe.kind === "purifier") {
      const creatureId = body?.creatureId;
      if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
        return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
      }
      target.creatureId = creatureId;
      target.careDays = recipe.effect.careDays;
    } else {
      const eggId = body?.eggId;
      if (typeof eggId !== "string" || !UUID_RE.test(eggId)) {
        return errorResponse(c, 400, "bad_request", "eggId must be an egg id");
      }
      target.eggId = eggId;
      target.hours = recipe.effect.hours;
    }

    const result = await repository.craftRecipe({
      userId,
      recipe: recipe.id,
      kind: recipe.kind,
      inputs: recipe.inputs,
      target,
      now: nowMs,
    });
    switch (result.outcome) {
      case "crafted":
        return c.json({
          outcome: "crafted",
          recipe: recipe.id,
          kind: recipe.kind,
          name: recipe.name,
          effect: result.effect,
          inventory: result.inventory,
        });
      case "insufficient_materials":
        return c.json(
          {
            error: {
              code: "insufficient_materials",
              message: "Not enough materials for that recipe",
              missing: result.missing,
            },
          },
          409,
        );
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "den_not_owned":
        return errorResponse(c, 409, "den_not_owned", "Your tribe must hold that den");
      case "fixture_stronger":
        return errorResponse(
          c,
          409,
          "fixture_stronger",
          "A stronger ward already stands on that den",
        );
      case "not_blighted":
        return errorResponse(
          c,
          409,
          "creature_not_blighted",
          "That creature is not Blighted, so it needs no purifier",
        );
      case "lure_active":
        return errorResponse(
          c,
          409,
          "lure_active",
          "A stronger lure is already drawing creatures to this site",
        );
      case "egg_already_warmed":
        return errorResponse(c, 409, "egg_already_warmed", "That egg has already had a warm nest");
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      case "egg_not_found":
        return errorResponse(c, 404, "egg_not_found", "Egg not found");
      case "invalid":
        return errorResponse(c, 400, "bad_request", "That recipe could not be crafted");
    }
  });
}
